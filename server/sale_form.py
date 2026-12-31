"""Sales form parsing and draft writes. Only the server assigns new line IDs."""
import re
from datetime import date
from decimal import Decimal

from flask import abort, request

from .accounts import Invalid
from .operations import record
from .permissions import identifier

BASIC = {"date", "customer", "currency", "rate", "amount", "description"}
EXTRA = {"number", "customer_contract_number", "payment_terms", "deposit_basis", "deposit_value",
         "item_total_reason", "items"}


def form(fields):
    data = request.get_json()
    if not isinstance(data, dict):
        abort(400)
    required = BASIC | {"owner", "key"}
    if not required <= data.keys() <= required | EXTRA:
        abort(400)
    fields(*data)
    return data


def decimal(value, *, quantity=False, zero=False):
    digits, places = (12, 6) if quantity else (16, 2)
    if not re.fullmatch(rf"[0-9]{{1,{digits}}}(\.[0-9]{{1,{places}}})?", value) or not zero and not Decimal(value):
        raise Invalid(f"请填写{'非负' if zero else '大于零的'}数值，最多 {places} 位小数")
    return Decimal(value)


def deposit(data, amount):
    basis, value = data.get("deposit_basis"), data.get("deposit_value")
    if not basis and not value:
        return None, None
    if basis not in ("percent", "amount") or not value:
        raise Invalid("请选择定金方式并填写定金比例或金额")
    value = decimal(value, zero=True)
    if value > (100 if basis == "percent" else amount):
        raise Invalid("定金比例不能超过 100%，定金金额不能超过合同金额")
    return basis, value


def terms(data):
    rate, amount = decimal(data["rate"], quantity=True), decimal(data["amount"])
    currency = data["currency"]
    if currency not in ("CNY", "USD", "EUR", "HKD", "GBP") or currency == "CNY" and rate != 1:
        raise Invalid("请核对币种，人民币汇率须为 1")
    basis, value = deposit(data, amount)
    return currency, rate, amount, basis, value


def contract(db, person, data):
    customer = db.execute("""
        SELECT id,name FROM party WHERE id=%s AND kind='customer' AND disabled_at IS NULL
          AND permits(%s,'customer.read',owner_id,id) FOR SHARE
    """, (identifier(data["customer"]), person["id"])).fetchone()
    if not customer:
        abort(403)
    try:
        day = date.fromisoformat(data["date"])
    except ValueError:
        raise Invalid("请核对合同日期") from None
    currency, rate, amount, basis, value = terms(data)
    return dict(customer=customer["id"], name=customer["name"], day=day, rate=rate, amount=amount,
                currency=currency, basis=basis, value=value, number=data.get("number", "").strip(),
                reference=data.get("customer_contract_number", "").strip(), terms=data.get("payment_terms", ""),
                description=data["description"], reason=data.get("item_total_reason", "").strip())


def items(db, target):
    return db.execute("""
        SELECT id,name,quantity,line_amount AS amount FROM sales_item WHERE sale_id=%s ORDER BY sort_no
    """, (target,)).fetchall()


def save_items(db, target, lines):
    remaining = {row["id"] for row in items(db, target)}
    for position, item in enumerate(lines, 1):
        if (not isinstance(item, dict) or item.keys() != {"id", "name", "quantity", "amount"}
                or any(not isinstance(v, str) or len(v) > 128 or "\0" in v for v in item.values())):
            abort(400)
        if not item["name"].strip():
            raise Invalid("请填写商品名称")
        values = (position, item["name"].strip(), decimal(item["quantity"], quantity=True),
                  decimal(item["amount"], zero=True), target)
        if item["id"]:
            identity = identifier(item["id"])
            if identity not in remaining:
                abort(409, "商品行已变更，请重新核对")
            remaining.remove(identity)
            db.execute("""
                UPDATE sales_item SET sort_no=%s,name=%s,quantity=%s,line_amount=%s WHERE sale_id=%s AND id=%s
            """, (*values, identity))
        else:
            db.execute("""
                INSERT INTO sales_item(sort_no,name,quantity,line_amount,sale_id) VALUES(%s,%s,%s,%s,%s)
            """, values)
    if remaining:
        db.execute("DELETE FROM sales_item WHERE sale_id=%s AND id=ANY(%s)", (target, list(remaining)))


def create(db, person, owner, data, values):
    header = db.execute("""
        INSERT INTO document(kind,number,biz_date,status,created_by)
        VALUES('sale',coalesce(nullif(%s,''),next_doc_number('sale')),%s,'draft',%s) RETURNING id,number
    """, (values["number"], values["day"], person["id"])).fetchone()
    db.execute("""
        INSERT INTO sales_order(id,customer_id,customer_name,owner_id,currency,rate,contract_amount,description,
                                customer_contract_number,payment_terms,deposit_basis,deposit_value,item_total_reason)
        VALUES(%(id)s,%(customer)s,%(name)s,%(owner)s,%(currency)s,%(rate)s,%(amount)s,%(description)s,
               %(reference)s,%(terms)s,%(basis)s,%(value)s,%(reason)s)
    """, dict(values, id=header["id"], owner=owner))
    save_items(db, header["id"], data.get("items", []))
    record(db, person, "sale.create", header["id"], None,
           {**{k: v for k, v in data.items() if k != "key"}, "number": header["number"], "revision": 1})
    return header["id"]


def edit(db, person, row, data):
    target = row["id"]
    previous = {"revision": row["revision"], "description": row["description"]}
    if "customer" in data:
        values = contract(db, person, data)
        if values["customer"] != row["customer_id"] and db.execute("""
            SELECT id FROM attachment_link WHERE document_id=%s LIMIT 1
        """, (target,)).fetchone():
            abort(409, "已有合同资料，不能直接换客，请保留原单并另建正确订单")
        previous.update({key: str(row[key]) for key in (
            "date", "customer_id", "number", "currency", "rate", "amount", "deposit_basis", "deposit_value",
            "customer_contract_number", "payment_terms", "item_total_reason")})
        previous["items"] = [{k: str(v) for k, v in line.items()} for line in items(db, target)]
        # Expand unchanged lines from this locked revision before validation and audit.
        prior = {line["id"]: line for line in previous["items"]}
        for index, line in enumerate(data["items"]):
            if isinstance(line, str):
                if line not in prior:
                    abort(409, "商品行已变更，请重新核对")
                data["items"][index] = prior[line]
        db.execute("""
            UPDATE sales_order SET customer_id=%(customer)s,
                customer_name=CASE WHEN customer_id=%(customer)s THEN customer_name ELSE %(name)s END,
                currency=%(currency)s,rate=%(rate)s,contract_amount=%(amount)s,description=%(description)s,
                payment_terms=%(terms)s,deposit_basis=%(basis)s,deposit_value=%(value)s,
                customer_contract_number=%(reference)s,item_total_reason=%(reason)s,
                finance_revision=finance_revision+1 WHERE id=%(id)s
        """, dict(values, id=target))
        save_items(db, target, data["items"])
        db.execute("UPDATE document SET biz_date=%s,number=coalesce(nullif(%s,''),number) WHERE id=%s",
                   (values["day"], values["number"], target))
    else:
        # Retain the original, restricted description-only and priced editor contracts.
        amount = None
        if "amount" in data:
            amount = decimal(data["amount"])
            previous["amount"] = str(row["amount"])
        db.execute("""
            UPDATE sales_order SET description=%s,contract_amount=coalesce(%s,contract_amount),
                finance_revision=finance_revision+1 WHERE id=%s
        """, (data["description"], amount, target))
        db.execute("UPDATE document SET revision=revision+1 WHERE id=%s", (target,))
    record(db, person, "sale.edit", target, previous,
           {**{k: v for k, v in data.items() if k != "key"}, "revision": row["revision"]+1})
