"""Purchases have their own denomination, even when changing the source sale."""
import json
from datetime import date

from flask import abort

from . import sale_flow, sale_form
from .accounts import Invalid
from .operations import record
from .permissions import identifier

TERMS = ("currency", "rate", "amount", "deposit_basis", "deposit_value")
EXTRA = ("delivery_place", "contact", "email", "coordinator", "invoice_required", "notes")
FORM = ("number", "date", "supplier", "sale", "sale_revision", "description", "delivery_date", *TERMS, *EXTRA)


def lock_sales(db, person, *targets):
    ids = sorted({sale for sale in targets if sale})
    if not ids:
        return {}
    # Take both sides of a draft transfer in a deterministic order. Lock the
    # sale body as well as its document before checking its owner and status.
    db.execute("""
        SELECT d.id FROM document d JOIN sales_order s USING(id)
        WHERE d.id=ANY(%s) ORDER BY d.id FOR UPDATE OF d,s
    """, (ids,))
    rows = db.execute("""
        SELECT d.id,d.number,d.status,d.revision,s.finance_revision
        FROM document d JOIN sales_order s USING(id)
        WHERE d.id=ANY(%s) AND permits(%s,'sale.read',s.owner_id,s.id)
    """, (ids, person["id"])).fetchall()
    if len(rows) != len(ids):
        abort(403)
    return {row["id"]: row for row in rows}


def contract(db, person, data, previous=None):
    selected = identifier(data["sale"]) if data["sale"] else None
    sales = lock_sales(db, person, selected, previous and previous.get("sale_id"))
    if selected:
        sale = sales[selected]
        if sale["status"] == "void" or data["sale_revision"] != str(sale["revision"]):
            abort(409, "销售订单已变更或作废，请重新选择")
    elif data["sale_revision"]:
        abort(400)
    supplier = db.execute("""
        SELECT id,name FROM party WHERE id=%s AND kind='supplier' AND disabled_at IS NULL
          AND permits(%s,'party.read',owner_id,id) FOR SHARE
    """, (identifier(data["supplier"]), person["id"])).fetchone()
    if not supplier:
        abort(403)
    try:
        day = date.fromisoformat(data["date"])
        delivery = date.fromisoformat(data["delivery_date"]) if data["delivery_date"] else None
    except ValueError:
        raise Invalid("请核对签约日期和交期") from None
    currency, rate, amount, basis, value = sale_form.terms(data)
    if previous and previous["currency"] != currency:
        confirmed = json.dumps([data[k] for k in TERMS], separators=(",", ":"))
        if data["currency_confirm"] != confirmed:
            raise Invalid("采购币种已变化，请重新核对币种、汇率、合同金额和定金")
    return dict(data, supplier=supplier["id"], name=supplier["name"], sale=selected, date=day,
                delivery_date=delivery, number=data["number"].strip(), currency=currency, rate=rate,
                amount=amount, deposit_basis=basis, deposit_value=value)


def create(db, person, data, values):
    header = db.execute("""
        INSERT INTO document(kind,number,biz_date,status,created_by)
        VALUES('purchase',coalesce(nullif(%(number)s,''),next_doc_number('purchase',%(sale)s)),
               %(date)s,'draft',%(actor)s) RETURNING id,number
    """, dict(values, actor=person["id"])).fetchone()
    db.execute("""
        INSERT INTO purchase_contract(id,sale_id,supplier_id,supplier_name,currency,rate,contract_amount,
            deposit_basis,deposit_value,description,delivery_date,delivery_place,contact,email,coordinator,
            invoice_required,notes)
        VALUES(%(id)s,%(sale)s,%(supplier)s,%(name)s,%(currency)s,%(rate)s,%(amount)s,%(deposit_basis)s,
            %(deposit_value)s,%(description)s,%(delivery_date)s,%(delivery_place)s,%(contact)s,%(email)s,
            %(coordinator)s,%(invoice_required)s,%(notes)s)
    """, dict(values, id=header["id"]))
    sale_flow.advance(db, values["sale"])
    record(db, person, "purchase.create", header["id"], None,
           dict({k: data[k] for k in FORM}, number=header["number"], revision=1))
    return header["id"]


def edit(db, person, row, data):
    target = row["id"]
    values = contract(db, person, data, row)
    if values["supplier"] != row["supplier_id"] and db.execute("""
        SELECT id FROM attachment_link WHERE document_id=%s LIMIT 1
    """, (target,)).fetchone():
        abort(409, "已有合同原件或历史，不能直接换供应商，请另建正确采购")
    db.execute("""
        UPDATE purchase_contract SET sale_id=%(sale)s,supplier_id=%(supplier)s,
            supplier_name=CASE WHEN supplier_id=%(supplier)s THEN supplier_name ELSE %(name)s END,
            currency=%(currency)s,rate=%(rate)s,contract_amount=%(amount)s,deposit_basis=%(deposit_basis)s,
            deposit_value=%(deposit_value)s,description=%(description)s,delivery_date=%(delivery_date)s,
            delivery_place=%(delivery_place)s,contact=%(contact)s,email=%(email)s,coordinator=%(coordinator)s,
            invoice_required=%(invoice_required)s,notes=%(notes)s WHERE id=%(id)s
    """, dict(values, id=target))
    number = values["number"] or row["number"]
    db.execute("UPDATE document SET biz_date=%s,number=%s WHERE id=%s", (values["date"], number, target))
    # purchase_revision advances the new sale. Losing this purchase also changes the previous order.
    if row.get("sale_id") != values["sale"]:
        sale_flow.advance(db, row.get("sale_id"))
    before = {k: row.get(k) for k in FORM}
    before.update(sale=str(row.get("sale_id", "")), supplier=str(row["supplier_id"]), revision=row["revision"])
    for name in TERMS:
        if before[name] is not None:
            before[name] = str(before[name])
    record(db, person, "purchase.edit", target, before,
           dict({k: data[k] for k in FORM}, number=number, revision=row["revision"]+1))
