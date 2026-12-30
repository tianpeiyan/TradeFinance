"""Customer and sales draft entry points. Filter before searching or aggregating."""
import hashlib
import json
import re
from datetime import date
from decimal import Decimal
from uuid import uuid4

from flask import abort, jsonify, request
from psycopg.types.json import Jsonb

from .accounts import Invalid
from .permissions import actions, identifier


def authorize(db, actor, action):
    if action not in actions(db, actor):
        abort(403)


def responsible(db, actor, value):
    target = identifier(value)
    if target != actor["id"]:
        if actor["role"] != "owner":
            abort(403)
        if not db.execute("SELECT id FROM account_directory WHERE id=%s AND disabled_at IS NULL", (target,)).fetchone():
            raise Invalid("请选择在用的负责人")
    return target


def positive(value, digits, places):
    if not re.fullmatch(rf"[0-9]{{1,{digits}}}(\.[0-9]{{1,{places}}})?", value) or Decimal(value) <= 0:
        raise Invalid(f"请填写大于零的数值，最多 {places} 位小数")
    return Decimal(value)


def create_once(db, actor, action, data, create):
    # The caller already checked this request's current permissions, including the customer.
    key = identifier(data["key"])
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    identity = (actor["id"], action, key)
    reserved = db.execute("""
        INSERT INTO request_dedup(actor_id,operation,client_key,payload_digest)
        VALUES(%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING actor_id
    """, (*identity, digest)).fetchone()
    if not reserved:
        prior = db.execute("""
            SELECT result_ref FROM request_dedup WHERE actor_id=%s AND operation=%s AND client_key=%s
              AND payload_digest=%s AND completed_at IS NOT NULL
        """, (*identity, digest)).fetchone()
        if not prior:
            abort(409, "该请求已经使用，请核对保存结果")
        return prior["result_ref"]
    target = create()
    db.execute("""
        UPDATE request_dedup SET result_ref=%s,completed_at=clock_timestamp()
        WHERE actor_id=%s AND operation=%s AND client_key=%s
    """, (target, *identity))
    return target


def record(db, actor, action, target, before, after):
    sale = action.startswith("sale.")
    db.execute("""
        INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,before_state,after_state)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s)
    """, (actor["id"], uuid4(), action, "sale" if sale else "customer", target, target if sale else None,
          Jsonb(before) if before else None, Jsonb(after)))


def customers(db, person, query):
    authorize(db, person, "customer.read")
    rows = db.execute("""
        SELECT p.id,p.code,p.name,p.contact,u.display_name AS owner
        FROM party p JOIN app_user u ON u.id=p.owner_id
        WHERE p.kind='customer' AND p.disabled_at IS NULL AND permits(%s,'customer.read',p.owner_id,p.id)
          AND strpos(lower(concat_ws(' ',p.code,p.name,p.contact)),lower(%s))>0
        ORDER BY p.name,p.id
    """, (person["id"], query)).fetchall()
    return jsonify(rows=rows, count=len(rows))


# A withdrawn submission is a draft again, but is no longer a never-submitted draft.
SALES = """
    SELECT d.id,d.number,d.biz_date::text AS date,d.status,d.revision,s.description,
           s.owner_id,u.display_name AS owner,
           CASE WHEN permits(%(actor)s,'customer.read',p.owner_id,p.id)
                THEN s.customer_name END AS customer_name,
           permits(%(actor)s,'sale.amount',s.owner_id,s.id) AS priced,
           s.currency,s.rate,s.contract_amount AS amount,s.contract_cny,
           permits(%(actor)s,'sale.edit',s.owner_id,s.id) AS edit,
           permits(%(actor)s,'sale.delete',s.owner_id,s.id) AS remove,
           EXISTS (SELECT FROM approval_event WHERE document_id=d.id) AS submitted,
           (EXISTS (SELECT FROM attachment_link WHERE document_id=d.id)
            OR EXISTS (SELECT FROM margin_estimate WHERE sale_id=d.id)
            OR EXISTS (SELECT FROM purchase_contract WHERE sale_id=d.id)
            OR EXISTS (SELECT FROM payment_request_line WHERE sale_id=d.id)
            OR EXISTS (SELECT FROM shipment_line WHERE sale_id=d.id)
            OR EXISTS (SELECT FROM receivable_line WHERE sale_id=d.id)
            OR EXISTS (SELECT FROM cash_share WHERE sale_id=d.id)
            OR EXISTS (SELECT FROM settlement WHERE sale_id=d.id)) AS referenced
    FROM document d JOIN sales_order s ON s.id=d.id JOIN party p ON p.id=s.customer_id
    JOIN app_user u ON u.id=s.owner_id
    WHERE d.status<>'void' AND permits(%(actor)s,'sale.read',s.owner_id,s.id)
"""


def sale_row(row, person):
    if not row.pop("priced"):
        for key in ("currency", "rate", "amount", "contract_cny"):
            del row[key]
    if row["customer_name"] is None:
        del row["customer_name"]
    submitted, referenced = row.pop("submitted"), row.pop("referenced")
    blocked = "仅可操作从未提交的草稿" if row["status"] != "draft" or submitted else ""
    row["operations"] = {}
    for name, allowed in [("edit", row.pop("edit")), ("delete", row.pop("remove")),
                          ("transfer", person["role"] == "owner")]:
        if allowed:
            row["operations"][name] = blocked or ("已有引用，不能删除" if name == "delete" and referenced else "")
    return row


def sales(db, person, query, status):
    authorize(db, person, "sale.read")
    rows = db.execute("""
        SELECT * FROM (""" + SALES + """) visible
        WHERE strpos(lower(concat_ws(' ',number,customer_name,description)),lower(%(query)s))>0
          AND (%(status)s='' OR status=%(status)s) ORDER BY date DESC,number DESC
    """, {"actor": person["id"], "query": query, "status": status}).fetchall()
    data = [sale_row(row, person) for row in rows]
    amounts = [row["contract_cny"] for row in data if "contract_cny" in row]
    return jsonify(rows=data, count=len(data), total_cny=sum(amounts) if amounts else None, priced_count=len(amounts))


def find_sale(db, person, target, *, lock=False):
    query = SALES + " AND d.id=%(id)s" + (" FOR UPDATE OF d,s" if lock else "")
    row = db.execute(query, {"actor": person["id"], "id": target}).fetchone()
    if not row:
        abort(403)
    return sale_row(row, person)


def register(app, signed_in, fields):
    @app.get("/api/customers")
    @app.post("/api/customers/search")
    @signed_in(business=True, read_only=True)
    def list_customers(db, key, person):
        return customers(db, person, fields("query")["query"].strip() if request.method == "POST" else "")

    @app.post("/api/customers")
    @signed_in(business=True)
    def new_customer(db, key, person):
        authorize(db, person, "customer.create")
        data = fields("code", "name", "contact", "owner", "key")
        owner = responsible(db, person, data["owner"])
        code, name, contact = (data[k].strip() for k in ("code", "name", "contact"))
        if not code or not name:
            raise Invalid("客户编码和名称不能为空")

        def create():
            target = db.execute("""
                INSERT INTO party(kind,code,name,contact,owner_id,created_by)
                VALUES('customer',%s,%s,%s,%s,%s) RETURNING id
            """, (code, name, contact or None, owner, person["id"])).fetchone()["id"]
            record(db, person, "customer.create", target, None, {"code": code, "name": name, "owner": str(owner)})
            return target

        return jsonify(id=create_once(db, person, "customer.create", data, create)), 201

    @app.get("/api/sales")
    @app.post("/api/sales/search")
    @signed_in(business=True, read_only=True)
    def list_sales(db, key, person):
        filters = fields("query", "status") if request.method == "POST" else {"query": "", "status": ""}
        return sales(db, person, filters["query"].strip(), filters["status"])

    @app.get("/api/sales/<uuid:target>")
    @signed_in(business=True)
    def get_sale(db, key, person, target):
        return jsonify(find_sale(db, person, target))

    @app.post("/api/sales")
    @signed_in(business=True)
    def new_sale(db, key, person):
        authorize(db, person, "sale.create")
        data = fields("customer", "owner", "date", "currency", "rate", "amount", "description", "key")
        owner = responsible(db, person, data["owner"])
        customer = db.execute("""
            SELECT id,name FROM party WHERE id=%s AND kind='customer' AND disabled_at IS NULL
              AND permits(%s,'customer.read',owner_id,id) FOR SHARE
        """, (identifier(data["customer"]), person["id"])).fetchone()
        if not customer:
            abort(403)
        try:
            business_day = date.fromisoformat(data["date"])
        except ValueError:
            raise Invalid("请核对合同日期") from None
        rate, amount = positive(data["rate"], 12, 6), positive(data["amount"], 16, 2)
        currency = data["currency"]
        if currency not in ("CNY", "USD", "EUR", "HKD", "GBP") or currency == "CNY" and rate != 1:
            raise Invalid("请核对币种，人民币汇率须为 1")

        def create():
            header = db.execute("""
                INSERT INTO document(kind,number,biz_date,status,created_by)
                VALUES('sale',next_doc_number('sale'),%s,'draft',%s) RETURNING id,number
            """, (business_day, person["id"])).fetchone()
            db.execute("""
                INSERT INTO sales_order(id,customer_id,customer_name,owner_id,currency,rate,contract_amount,description)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s)
            """, (header["id"], customer["id"], customer["name"], owner, currency, rate, amount, data["description"]))
            record(db, person, "sale.create", header["id"], None,
                   {"number": header["number"], "revision": 1, **{k: v for k, v in data.items() if k != "key"}})
            return header["id"]

        return jsonify(id=create_once(db, person, "sale.create", data, create)), 201

    @app.post("/api/sales/<uuid:target>/<action>")
    @signed_in(business=True)
    def change_sale(db, key, person, target, action):
        row = find_sale(db, person, target, lock=True)
        if action not in row["operations"]:
            abort(403)
        if row["operations"][action]:
            abort(409, row["operations"][action])
        if action == "edit":
            payload = request.get_json()
            if isinstance(payload, dict) and "amount" in payload:
                if "amount" not in row:
                    abort(403)
                data = fields("revision", "description", "amount")
            else:
                data = fields("revision", "description")
        elif action == "transfer":
            data = fields("revision", "owner")
        else:
            data = fields("revision")
        if data["revision"] != row["revision"]:
            abort(409, "订单已变更，请重新打开后核对")
        previous = {"revision": row["revision"]}
        changed = {"revision": row["revision"]+1}
        if action == "delete":
            db.execute("""
                UPDATE document SET status='void',voided_by=%s,voided_at=clock_timestamp(),void_reason='删除未提交草稿'
                WHERE id=%s
            """, (person["id"], target))
            previous["status"], changed["status"] = "draft", "void"
        else:
            if action == "transfer":
                owner = responsible(db, person, data["owner"])
                if owner == row["owner_id"]:
                    raise Invalid("请选择新的负责人")
                db.execute("UPDATE sales_order SET owner_id=%s WHERE id=%s", (owner, target))
                previous["owner"], changed["owner"] = str(row["owner_id"]), str(owner)
            else:
                amount = None
                if "amount" in data:
                    amount = positive(data["amount"], 16, 2)
                    previous["amount"], changed["amount"] = str(row["amount"]), str(amount)
                previous["description"], changed["description"] = row["description"], data["description"]
                db.execute("""
                    UPDATE sales_order SET description=%s,contract_amount=coalesce(%s,contract_amount) WHERE id=%s
                """, (data["description"], amount, target))
            db.execute("UPDATE document SET revision=revision+1 WHERE id=%s", (target,))
        record(db, person, "sale."+action, target, previous, changed)
        return jsonify(ok=True)

    @app.get("/api/sales/<uuid:target>/receipts")
    @signed_in(business=True)
    def shares(db, key, person, target):
        row = db.execute("""
            SELECT coalesce(sum(c.share_cny),0) AS received_cny FROM sales_order s
            JOIN document d ON d.id=s.id LEFT JOIN v_order_cash c ON c.sale_id=s.id AND c.nature='receipt'
            WHERE s.id=%s AND d.status='approved' AND permits(%s,'sale.receipts',s.owner_id,s.id)
            GROUP BY s.id
        """, (target, person["id"])).fetchone()
        if not row:
            abort(403)
        return jsonify(row)

    @app.get("/api/receipts")
    @signed_in(business=True)
    def reconcile(db, key, person):
        authorize(db, person, "receipt.reconcile")
        return jsonify(db.execute("""
            SELECT entry_id,biz_date::text,currency,principal,income_cny
            FROM v_company_cash WHERE kind='receipt' ORDER BY biz_date,entry_id
        """).fetchall())

    @app.get("/api/sales/<uuid:target>/delivery")
    @signed_in(business=True)
    def delivery(db, key, person, target):
        if not db.execute("""
            SELECT s.id FROM sales_order s JOIN document d ON s.id=d.id
            WHERE s.id=%s AND d.status='approved' AND permits(%s,'purchase.delivery',s.owner_id,s.id)
        """, (target, person["id"])).fetchone():
            abort(403)
        items = db.execute("SELECT name,quantity FROM sales_item WHERE sale_id=%s ORDER BY sort_no", (target,))
        dates = db.execute("""
            SELECT p.delivery_date::text FROM purchase_contract p JOIN document d ON d.id=p.id
            WHERE p.sale_id=%s AND d.status='approved' ORDER BY p.delivery_date
        """, (target,))
        return jsonify(products=items.fetchall(), deliveries=dates.fetchall())
