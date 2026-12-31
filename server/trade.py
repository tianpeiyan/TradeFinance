"""Filter before searching or aggregating. Recheck sales permissions under lock on every write."""
from decimal import Decimal

from flask import abort, jsonify, request

from . import sale_flow, sale_form
from .accounts import Invalid
from .operations import authorize, create_once, record, responsible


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


# Never expose deleted drafts. An approved order voided for a wrong customer remains searchable.
SALES = """
    SELECT d.id,d.number,d.biz_date::text AS date,d.status,d.revision,s.description,
           s.owner_id,u.display_name AS owner,
           CASE WHEN permits(%(actor)s,'customer.read',p.owner_id,p.id) THEN
                CASE WHEN d.status IN ('draft','rejected') THEN p.name ELSE s.customer_name END
           END AS customer_name,p.name AS current_customer_name,p.revision AS customer_revision,
           s.customer_id,s.customer_contract_number,s.payment_terms,s.deposit_basis,s.deposit_value,
           s.deposit_amount,s.item_total_reason,s.currency,s.rate,s.contract_amount AS amount,s.contract_cny,
           ARRAY(SELECT k.action_key FROM permission_action k
                 WHERE k.extent='sale' AND permits(%(actor)s,k.action_key,s.owner_id,s.id)) AS rights,
           EXISTS (SELECT FROM approval_event WHERE document_id=d.id) AS submitted,
           EXISTS (SELECT FROM attachment_link WHERE document_id=d.id AND purpose='contract'
                   AND removed_at IS NULL) AS has_files,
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
    WHERE (d.status<>'void' OR EXISTS (SELECT FROM approval_event WHERE document_id=d.id AND action='approve'))
      AND permits(%(actor)s,'sale.read',s.owner_id,s.id)
"""


def sale_row(row, person, *, detail=False, commands=False):
    rights, status = row.pop("rights"), row["status"]
    if "sale.amount" not in rights:
        for key in ("currency", "rate", "amount", "contract_cny", "payment_terms", "deposit_basis",
                    "deposit_value", "deposit_amount", "item_total_reason"):
            del row[key]
    if row["customer_name"] is None:
        for key in ("customer_name", "customer_id", "customer_contract_number", "current_customer_name", "customer_revision"):
            del row[key]
    complete = "customer_id" in row and "amount" in row
    row["contract_files"] = complete and "contract.download" in rights
    row["approval_history"] = complete and bool({"sale.submit", "sale.withdraw", "sale.approve"}.intersection(rights))
    has_files = row.pop("has_files")
    basis_visible = complete and (row["contract_files"] or not has_files)
    editable = status in ("draft", "rejected")
    submitted, referenced = row.pop("submitted"), row.pop("referenced")
    operations = row["operations"] = {}
    if "sale.edit" in rights:
        operations["edit"] = "" if editable else "仅可编辑草稿或已驳回的订单"
    never = "" if status == "draft" and not submitted else "仅可操作从未提交的草稿"
    if "sale.delete" in rights:
        operations["delete"] = never or ("已有引用，不能删除" if referenced else "")
    if person["role"] == "owner":
        operations["transfer"] = never
    # Keep state conflicts distinct from revocation. A duplicate can fetch its receipt
    # only if the actor still has the necessary fields, action and record scope.
    for action, right, visible, allowed in (
        ("submit", "sale.submit", basis_visible, editable),
        ("approve", "sale.approve", basis_visible, status == "pending"),
        ("reject", "sale.approve", basis_visible, status == "pending"),
        ("withdraw", "sale.withdraw", basis_visible, status == "pending"),
        ("renumber", "sale.correct", complete, status == "approved"),
        ("correct", "sale.correct", complete, status == "approved"),
        ("void", "sale.void", complete, status == "approved"),
    ):
        if visible and right in rights and (allowed or commands):
            operations[action] = "" if allowed else "订单状态已变化，本次未生效，请重新打开核对"
    if "amount" in row and "margin.read" in rights:
        if detail:
            row["margin_read"] = True
        if "margin.manage" in rights and status != "void":
            operations["estimate"] = ""
    return row


def sales(db, person, query, status, inbox=False):
    authorize(db, person, "sale.read")
    if inbox:
        authorize(db, person, "sale.approve")
    rows = db.execute("""
        SELECT * FROM (""" + SALES + """) visible
        WHERE strpos(lower(concat_ws(' ',number,customer_name,description,
                     CASE WHEN customer_name IS NOT NULL THEN customer_contract_number END,
                     CASE WHEN customer_name IS NOT NULL THEN current_customer_name END)),lower(%(query)s))>0
          AND (%(status)s='' OR status=%(status)s) ORDER BY date DESC,number DESC
    """, {"actor": person["id"], "query": query, "status": status}).fetchall()
    data = [sale_row(row, person) for row in rows]
    if inbox:
        data = [row for row in data if "approve" in row["operations"]]
    priced = [row for row in data if "contract_cny" in row]
    totals = {}
    if priced:
        totals = dict(total_cny=sum(row["contract_cny"] for row in priced),
                      effective_cny=sum((row["contract_cny"] for row in priced if row["status"] == "approved"),
                                        Decimal("0.00")))
    return jsonify(rows=data, count=len(data), priced_count=len(priced), **totals)


def find_sale(db, person, target, *, lock=False, detail=False):
    args = {"actor": person["id"], "id": target}
    if lock:
        # Re-read links, dependencies and rights in a fresh statement after waiting for the order.
        db.execute("""
            SELECT d.id FROM document d JOIN sales_order s USING(id)
            WHERE d.id=%(id)s AND permits(%(actor)s,'sale.read',s.owner_id,s.id) FOR UPDATE OF d,s
        """, args)
    row = db.execute(SALES + " AND d.id=%(id)s", args).fetchone()
    if not row:
        abort(403)
    return sale_row(row, person, detail=detail, commands=lock)


def command(fields, row, action):
    payload = request.get_json()
    if not isinstance(payload, dict):
        abort(400)
    if action == "edit":
        if "amount" in payload and "amount" not in row:
            abort(403)
        if "customer" in payload:
            if "customer_id" not in row or "amount" not in row:
                abort(403)
            return fields(*sale_form.BASIC, *sale_form.EXTRA, "key", "revision")
        names = ["description"] + (["amount"] if "amount" in payload else [])
    elif action == "transfer":
        names = ["owner"]
    elif action == "delete":
        names = []
    else:
        args = {"submit": ("opinion", "customer_revision"),
                "correct": ("amount", "deposit_basis", "deposit_value", "reason"),
                "renumber": ("number", "reason"), "void": ("confirm", "reason"),
                "estimate": ("previous", "revenue_cny", "purchase_cny", "direct_cost_cny", "assumption")}
        return fields("revision", "key", *args.get(action, ("opinion",)))
    return fields("revision", *names, *(["key"] if "key" in payload else []))


def change(db, person, row, action, data):
    target = row["id"]
    if data["revision"] != row["revision"]:
        abort(409, "订单已变更，请重新打开后核对")
    if row["operations"][action]:
        abort(409, row["operations"][action])
    if action == "edit":
        sale_form.edit(db, person, row, data)
    elif action in sale_flow.APPROVAL:
        sale_flow.approval(db, person, row, action, data)
    elif action == "estimate":
        sale_flow.estimate(db, person, row, data)
    elif action in ("void", "correct", "renumber"):
        sale_flow.correct(db, person, row, action, data)
    else:
        previous = {"revision": row["revision"]}
        changed = {"revision": row["revision"]+1}
        if action == "delete":
            db.execute("""
                UPDATE document SET status='void',voided_by=%s,voided_at=clock_timestamp(),void_reason='删除未提交草稿'
                WHERE id=%s
            """, (person["id"], target))
            previous["status"], changed["status"] = "draft", "void"
        else:
            owner = responsible(db, person, data["owner"])
            if owner == row["owner_id"]:
                raise Invalid("请选择新的负责人")
            db.execute("UPDATE sales_order SET owner_id=%s WHERE id=%s", (owner, target))
            db.execute("UPDATE document SET revision=revision+1 WHERE id=%s", (target,))
            previous["owner"], changed["owner"] = str(row["owner_id"]), str(owner)
        record(db, person, "sale."+action, target, previous, changed)
    return target


def register(app, signed_in, fields):
    @app.get("/api/customers")
    @app.post("/api/customers/search")
    @signed_in(business=True, read_only=True)
    def list_customers(db, key, person):
        return customers(db, person, fields("query")["query"].strip() if request.method == "POST" else "")

    @app.get("/api/sales")
    @app.post("/api/sales/search")
    @app.post("/api/workbench/search")
    @signed_in(business=True, read_only=True)
    def list_sales(db, key, person):
        if request.path == "/api/workbench/search":
            return sales(db, person, fields("query")["query"].strip(), "pending", inbox=True)
        filters = fields("query", "status") if request.method == "POST" else {"query": "", "status": ""}
        return sales(db, person, filters["query"].strip(), filters["status"])

    @app.get("/api/sales/<uuid:target>")
    @signed_in(business=True)
    def get_sale(db, key, person, target):
        row = find_sale(db, person, target, detail=True)
        sale_flow.details(db, person, row)
        return jsonify(row)

    @app.post("/api/sales")
    @signed_in(business=True)
    def new_sale(db, key, person):
        authorize(db, person, "sale.create")
        data = sale_form.form(fields)
        owner = responsible(db, person, data["owner"])
        values = sale_form.contract(db, person, data)

        def create():
            return sale_form.create(db, person, owner, data, values)

        return jsonify(id=create_once(db, person, "sale.create", data, create)), 201

    @app.post("/api/sales/<uuid:target>/<action>")
    @signed_in(business=True)
    def change_sale(db, key, person, target, action):
        row = find_sale(db, person, target, lock=True)
        if action not in row["operations"]:
            abort(403)
        data = command(fields, row, action)

        def save():
            return change(db, person, row, action, data)

        if "key" in data:
            create_once(db, person, "sale."+action, dict(data, id=str(target)), save)
        else:
            save()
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
