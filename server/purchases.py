"""Purchase contracts. Authorization follows the contract, never its creator."""
from decimal import Decimal

from flask import abort, jsonify, request

from . import purchase_flow, purchase_form, sale_flow
from .operations import authorize, create_once, record

# Supplier and sale are independently scoped. Search only the names and numbers
# that can be returned, including in the workbench and reverse order lookup.
PURCHASES = """
    SELECT d.id,d.number,d.status,d.biz_date::text AS date,d.revision,
           p.description,p.delivery_date::text,p.delivery_place,p.contact,p.email,p.coordinator,
           p.invoice_required,p.notes,p.currency,p.rate,p.contract_amount AS amount,p.contract_cny,
           p.deposit_basis,p.deposit_value,p.deposit_amount,
           a.id AS supplier_id,a.code AS supplier_code,a.revision AS supplier_revision,
           CASE WHEN a.id IS NOT NULL THEN p.supplier_name END AS supplier_name,a.name AS current_supplier_name,
           p.sale_id IS NOT NULL AS linked,t.id AS sale_id,t.number AS sale_number,
           t.status AS sale_status,t.revision AS sale_revision,
           u.display_name AS bound_by,p.bound_at,p.binding_reason,
           b.paid_amount,b.difference AS unpaid_amount,round(b.difference*p.rate,2) AS unpaid_cny,
           a.id IS NOT NULL AND a.disabled_at IS NULL AND permits(%(actor)s,'payee.select',a.owner_id,a.id)
             AS selectable,
           (SELECT coalesce(sum(c.share_cny),0) FROM cash_share c
            WHERE c.purchase_id=p.id AND c.reversed_at IS NULL) AS paid_cny,
           ARRAY(SELECT k.action_key FROM permission_action k
                 WHERE k.extent='purchase' AND permits(%(actor)s,k.action_key,NULL,p.id)) AS rights,
           EXISTS (SELECT FROM approval_event WHERE document_id=p.id) AS submitted,
           EXISTS (SELECT FROM attachment_link l JOIN attachment f ON f.id=l.attachment_id
                   WHERE l.document_id=p.id AND l.purpose='contract' AND l.removed_at IS NULL
                     AND f.state='ready') AS has_files,
           (EXISTS (SELECT FROM attachment_link WHERE document_id=p.id)
            OR EXISTS (SELECT FROM payment_request_line WHERE purchase_id=p.id)
            OR EXISTS (SELECT FROM cash_share WHERE purchase_id=p.id)) AS referenced
    FROM purchase_contract p JOIN document d USING(id)
    LEFT JOIN party a ON a.id=p.supplier_id AND permits(%(actor)s,'party.read',a.owner_id,a.id)
    LEFT JOIN sales_order s ON s.id=p.sale_id AND permits(%(actor)s,'sale.read',s.owner_id,s.id)
    LEFT JOIN document t ON t.id=s.id
    LEFT JOIN app_user u ON u.id=p.bound_by
    LEFT JOIN v_purchase_balance b ON b.purchase_id=p.id
    WHERE permits(%(actor)s,'purchase.read',NULL,p.id)
      AND (%(deleted)s OR d.status<>'void' OR EXISTS (
        SELECT FROM approval_event WHERE document_id=p.id AND action='approve'))
"""
SUPPLIER = ("supplier_id", "supplier_code", "supplier_revision", "supplier_name", "current_supplier_name")
SALE = ("sale_id", "sale_number", "sale_status", "sale_revision")
BINDING = ("bound_by", "bound_at", "binding_reason")
PRICES = (*purchase_form.TERMS, "deposit_amount", "contract_cny", "paid_amount", "unpaid_amount", "unpaid_cny", "paid_cny")


def visible(row, person, *, detail=False, commands=False):
    rights, status = row.pop("rights"), row["status"]
    row["reference"] = row["selectable"] and "purchase.reference" in rights
    files, submitted, referenced = row.pop("has_files"), row.pop("submitted"), row.pop("referenced")
    if "purchase.amount" not in rights:
        for key in PRICES:
            del row[key]
    if not row["supplier_id"]:
        for key in SUPPLIER:
            del row[key]
    if not row["sale_id"]:
        for key in SALE:
            del row[key]
    source = not row["linked"] or "sale_id" in row
    complete = source and "supplier_id" in row and "amount" in row
    if not detail or "supplier_id" not in row:
        for key in purchase_form.EXTRA:
            del row[key]
    if not detail or not complete or not row["bound_at"]:
        for key in BINDING:
            del row[key]
    originals = row["contract_files"] = complete and "purchase.download" in rights
    row["approval_history"] = originals and bool(
        {"purchase.submit", "purchase.withdraw", "purchase.approve"}.intersection(rights))
    operations = row["operations"] = {}
    draft, pending, approved = status in ("draft", "rejected"), status == "pending", status == "approved"
    if source and "purchase.delete" in rights:
        reason = "" if status == "draft" and not submitted else "仅可删除从未提交的草稿"
        operations["delete"] = reason or ("已有引用，不能删除" if referenced else "")
    if not complete:
        return row
    early = row["linked"] and row["sale_status"] != "approved"
    missing = "" if files else "请先上传本单有效的采购合同原件"
    for action, right, enabled, reason in (
        ("edit", "edit", draft, ""),
        ("submit", "submit", draft, missing),
        ("approve", "approve", pending, missing or ("销售尚未批准，仅老板可选择提前采购" if early else "")),
        ("reject", "approve", pending, ""),
        ("withdraw", "withdraw", pending, ""),
        ("early", "approve", pending and early, missing),
        ("renumber", "correct", approved, ""),
        ("correct", "correct", approved, ""),
        ("void", "void", approved, ""),
        ("bind", None, approved and not row["linked"], ""),
    ):
        if action in ("early", "bind") and person["role"] != "owner":
            continue
        if (action in sale_flow.APPROVAL or action == "early") and not originals:
            continue
        if (not right or "purchase."+right in rights) and (enabled or commands):
            operations[action] = reason if enabled else "采购或销售状态已变更，请重新打开核对"
    return row


def find(db, person, target, *, lock=False, deleted=False):
    args = {"id": target, "actor": person["id"], "deleted": deleted}
    if lock:
        # Only after waiting for the contract, re-read rights, links and dependencies.
        db.execute("""
            SELECT d.id FROM document d JOIN purchase_contract p USING(id)
            WHERE d.id=%(id)s AND permits(%(actor)s,'purchase.read',NULL,p.id) FOR UPDATE OF d,p
        """, args)
    row = db.execute(PURCHASES + " AND d.id=%(id)s", args).fetchone()
    if not row:
        abort(403)
    return visible(row, person, detail=True, commands=lock)


def search(db, person, query="", status="", *, inbox=False, sale=None):
    authorize(db, person, "purchase.read")
    if inbox:
        authorize(db, person, "purchase.approve")
    if sale and not db.execute("""
        SELECT id FROM sales_order WHERE id=%s AND permits(%s,'sale.read',owner_id,id)
    """, (sale, person["id"])).fetchone():
        abort(403)
    result = db.execute("""
        SELECT * FROM (""" + PURCHASES + """) visible
        WHERE strpos(lower(concat_ws(' ',number,sale_number,supplier_code,supplier_name,current_supplier_name)),
                     lower(%(query)s))>0
          AND (%(status)s='' OR status=%(status)s) AND (%(sale)s::uuid IS NULL OR sale_id=%(sale)s)
        ORDER BY date DESC,number DESC
    """, {"actor": person["id"], "deleted": False, "query": query.strip(), "status": status, "sale": sale})
    rows = [visible(row, person) for row in result]
    if inbox:
        rows = [row for row in rows if "approve" in row["operations"]]
    priced = [row for row in rows if "amount" in row]
    totals = {}
    if priced:
        active = [row for row in priced if row["status"] == "approved"]
        currencies = {}
        for row in active:
            code = row["currency"]
            currencies[code] = currencies.get(code, Decimal("0.00")) + row["amount"]
        totals = dict(effective_by_currency=currencies,
                      effective_cny=sum((r["contract_cny"] for r in active), Decimal("0.00")),
                      paid_cny=sum((r["paid_cny"] for r in active), Decimal("0.00")))
    return jsonify(rows=rows, count=len(rows), priced_count=len(priced), **totals)


COMMANDS = {
    "delete": (), "edit": (*purchase_form.FORM, "currency_confirm"),
    "submit": ("opinion", "supplier_revision"), "withdraw": ("opinion",), "reject": ("opinion",),
    "approve": ("opinion",), "early": ("opinion", "exception_reason", "sale_revision"),
    "renumber": ("number", "reason"), "correct": ("amount", "deposit_basis", "deposit_value", "reason"),
    "void": ("confirm", "reason"), "bind": ("sale", "reason", "preview"),
}


def change(db, person, row, action, data):
    target = row["id"]
    if row["revision"] != data["revision"]:
        abort(409, "采购合同已变更，请重新打开核对")
    if row["operations"][action]:
        abort(409, row["operations"][action])
    if action == "edit":
        purchase_form.edit(db, person, row, data)
    elif action == "bind":
        purchase_flow.bind(db, person, row, data)
    else:
        sales = purchase_form.lock_sales(db, person, row.get("sale_id"))
        if action == "delete":
            db.execute("""
                UPDATE document SET status='void',voided_by=%s,voided_at=clock_timestamp(),void_reason='删除未提交草稿'
                WHERE id=%s
            """, (person["id"], target))
            sale_flow.advance(db, row.get("sale_id"))
            record(db, person, "purchase.delete", target, {"status": "draft", "revision": row["revision"]},
                   {"status": "void", "revision": row["revision"]+1})
        elif action in ("renumber", "correct", "void"):
            sale_flow.correct(db, person, row, action, data,
                              purchase_dependencies=purchase_flow.dependencies(db, target))
        else:
            purchase_flow.approval(db, person, row, action, data, sales.get(row.get("sale_id")))
    return target


def register(app, signed_in, fields):
    @app.post("/api/purchases/search")
    @app.post("/api/workbench/purchases")
    @app.get("/api/sales/<uuid:sale>/purchases")
    @signed_in(business=True, read_only=True)
    def list_purchases(db, key, person, sale=None):
        if sale:
            return search(db, person, sale=sale)
        if request.path == "/api/workbench/purchases":
            return search(db, person, fields("query")["query"], "pending", inbox=True)
        return search(db, person, **fields("query", "status"))

    @app.post("/api/purchases/sales")
    @signed_in(business=True, read_only=True)
    def purchase_sales(db, key, person):
        authorize(db, person, "sale.read")
        data = fields("query", "status")
        rows = db.execute("""
            SELECT d.id,d.number,d.status,d.revision FROM document d JOIN sales_order s USING(id)
            WHERE d.status<>'void' AND permits(%s,'sale.read',s.owner_id,s.id)
              AND strpos(lower(d.number),lower(%s))>0 AND (%s='' OR d.status=%s)
            ORDER BY d.biz_date DESC,d.number DESC
        """, (person["id"], data["query"].strip(), data["status"], data["status"])).fetchall()
        return jsonify(rows=rows, count=len(rows))

    @app.get("/api/purchases/<uuid:target>")
    @signed_in(business=True)
    def get_purchase(db, key, person, target):
        row = find(db, person, target)
        purchase_flow.details(db, person, row)
        return jsonify(row)

    @app.get("/api/purchases/<uuid:target>/binding/<uuid:sale>")
    @signed_in(business=True)
    def binding(db, key, person, target, sale):
        if person["role"] != "owner":
            abort(403)
        row = find(db, person, target)
        if "bind" not in row["operations"]:
            abort(409, "只能补关联已批准且未关联的采购合同")
        return jsonify(purchase_flow.preview(db, person, row, sale))

    @app.post("/api/purchases")
    @signed_in(business=True)
    def new_purchase(db, key, person):
        authorize(db, person, "purchase.create")
        data = fields("key", *purchase_form.FORM)
        values = purchase_form.contract(db, person, data)

        def create():
            return purchase_form.create(db, person, data, values)

        return jsonify(id=create_once(db, person, "purchase.create", data, create)), 201

    @app.post("/api/purchases/<uuid:target>/<action>")
    @signed_in(business=True)
    def change_purchase(db, key, person, target, action):
        row = find(db, person, target, lock=True, deleted=action == "delete")
        if action not in row["operations"]:
            abort(403)
        data = fields("revision", "key", *COMMANDS[action])

        def save():
            return change(db, person, row, action, data)

        create_once(db, person, "purchase."+action, dict(data, id=str(target)), save)
        return jsonify(ok=True)
