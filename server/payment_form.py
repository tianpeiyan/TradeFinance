"""Validate the whole request before assigning one number. Never merge a typed payee by name."""
import hmac
import re
import unicodedata
from datetime import date
from uuid import uuid4

from flask import abort
from psycopg.types.json import Jsonb
from werkzeug.exceptions import ServiceUnavailable

from . import bank, payees, purchase_form, sale_form
from .accounts import Invalid
from .operations import record
from .permissions import identifier

ACCOUNT = ("account", "account_type", "holder", "bank_name", "account_number")
FORM = ("date", "due_date", "purpose", "method", "currency", "rate", "notes", "payee", "payee_name",
        "amount", "items", *ACCOUNT)


def secret(data):
    if data.get("account_number"):
        return hmac.digest(bank.key_material()[0], b"payment.request.v1", "sha256")
    return None


def lines(items):
    if not 1 <= len(items) <= 20:
        raise Invalid("每张付款申请须有 1 至 20 行")
    result = []
    for line in items:
        if (not isinstance(line, dict) or line.keys()-{"id"} != {"nature", "purchase", "sale", "amount", "notes"}
                or any(not isinstance(v, str) or len(v) > 128 or "\0" in v for v in line.values())):
            abort(400)
        nature = line["nature"]
        if (nature not in ("goods", "direct", "indirect") or bool(line["purchase"]) != (nature == "goods")
                or bool(line["sale"]) != (nature == "direct")):
            raise Invalid("货款只选采购，直接费用只选销售，间接费用不关联单据")
        result.append(dict(id=identifier(line["id"]) if line.get("id") else None,
                           nature=nature, purchase_id=identifier(line["purchase"]) if line["purchase"] else None,
                           sale_id=identifier(line["sale"]) if line["sale"] else None,
                           amount=sale_form.decimal(line["amount"]), notes=line["notes"].strip()))
    return result


def lock_sources(db, person, items):
    ids = sorted({item["purchase_id"] for item in items if item["purchase_id"]})
    purchases = {}
    if ids:
        # Binding and correction lock the purchase before its sale. Re-read after waiting.
        db.execute("""
            SELECT d.id FROM document d JOIN purchase_contract p USING(id)
            WHERE d.id=ANY(%s) ORDER BY d.id FOR UPDATE OF d,p
        """, (ids,))
        rows = db.execute("""
            SELECT d.id,d.status,p.sale_id,p.currency,p.supplier_id,a.name,a.disabled_at
            FROM document d JOIN purchase_contract p USING(id) JOIN party a ON a.id=p.supplier_id
            WHERE d.id=ANY(%(ids)s) AND permits(%(actor)s,'purchase.read',NULL,p.id)
              AND permits(%(actor)s,'purchase.amount',NULL,p.id) AND permits(%(actor)s,'party.read',a.owner_id,a.id)
            ORDER BY a.id FOR SHARE OF a
        """, {"ids": ids, "actor": person["id"]}).fetchall()
        if len(rows) != len(ids):
            abort(403)
        purchases = {row["id"]: row for row in rows}
    sales = purchase_form.lock_sales(db, person, *(r["sale_id"] for r in purchases.values()),
                                     *(line["sale_id"] for line in items))
    return purchases, sales


def form(db, person, data, items):
    purchases, sales = lock_sources(db, person, items)
    try:
        day = date.fromisoformat(data["date"])
        due = date.fromisoformat(data["due_date"]) if data["due_date"] else None
    except ValueError:
        raise Invalid("请核对申请日和应付日") from None
    if data["method"] not in ("bank", "cash", "other") or not data["purpose"].strip():
        raise Invalid("请填写用途并选择计划付款方式")
    currency, rate, amount, _, _ = sale_form.terms(data)
    if sum(item["amount"] for item in items) != amount:
        raise Invalid("申请合计与各行之和不符")
    payee = identifier(data["payee"]) if data["payee"] else None
    name = data["payee_name"].strip()
    if bool(payee) == bool(name):
        raise Invalid("请选择收款方或手填名称")
    if payee:
        party = db.execute(f"""
            SELECT p.name FROM party p WHERE p.id=%(id)s AND {payees.SELECTABLE} FOR SHARE
        """, {"id": payee, "actor": person["id"]}).fetchone()
        if not party:
            abort(403)
        name = party["name"]
    if len({p["supplier_id"] for p in purchases.values()}) > 1:
        raise Invalid("所有货款行必须为同一供应商")
    for purchase in purchases.values():
        if purchase["status"] != "approved" or purchase["disabled_at"]:
            abort(409, "请重新选择已批准的有效采购和在用供应商")
        if (purchase["currency"] != currency or (payee and payee != purchase["supplier_id"])
                or (not payee and name != purchase["name"])):
            raise Invalid("请核对每行采购的供应商全名和币种")
    for line in items:
        if line["sale_id"] and sales[line["sale_id"]]["status"] != "approved":
            abort(409, "直接费用须关联已批准的有效销售")
        if line["purchase_id"]:
            line["sale_id"] = purchases[line["purchase_id"]]["sale_id"]
    return dict(date=day, due_date=due, purpose=data["purpose"].strip(), method=data["method"],
                payee_id=payee, payee_name=name, currency=currency, rate=rate, amount=amount,
                notes=data["notes"].strip(), lines=items)


def directory_account(db, party, account):
    row = db.execute("""
        SELECT id,account_type,holder,bank_name,last_four FROM party_account
        WHERE party_id=%s AND id=%s AND disabled_at IS NULL FOR SHARE
    """, (party, account)).fetchone()
    if not row:
        abort(409, "所选账户已停用或不属于收款方，请重新选择")
    return dict(row, id=str(account), temporary=False)


def choose_account(db, data, values, previous=None):
    chosen = data["account"]
    manual = any(data[k] for k in ACCOUNT[1:])
    if manual and chosen:
        abort(400)
    if chosen == "keep":
        old = previous and previous.get("account")
        if (not old or not old["temporary"] or values["payee_id"] != previous["payee_id"]
                or values["payee_name"] != previous["payee_name"]
                or not values["payee_id"] and origins(values) != origins(previous)):
            raise Invalid("收款方已改变，请重新核对临时账户")
        return {k: v for k, v in old.items() if k != "disabled"}
    if chosen:
        return directory_account(db, values["payee_id"], identifier(chosen))
    if manual:
        holder, name = data["holder"].strip(), data["bank_name"].strip()
        number = bank.validate_number(data["account_number"], data["account_type"], holder, name)
        return dict(id=str(uuid4()), temporary=True, holder=holder, bank_name=name,
                    account_type=data["account_type"], last_four=number[-4:])
    if values["method"] == "bank":
        raise Invalid("银行转账须选择或手填账户")
    return None


def number(db, request):
    target, account = request.get("id"), request["account"]
    identity = identifier(account["id"])
    if account["temporary"]:
        row = db.execute("""
            SELECT key_ref,number_encrypted FROM request_account WHERE request_id=%s AND id=%s
        """, (target, identity)).fetchone()
        context = b"payment:" + target.bytes + identity.bytes
    else:
        # Existing requests must still match the immutable account reference in
        # the header. New selections have already passed directory_account().
        if target and request["account_id"] != identity:
            abort(409, "账户与申请不符，请重新核对")
        row = db.execute("""
            SELECT party_id,key_ref,number_encrypted FROM party_account WHERE id=%s AND party_id=%s
        """, (identity, request["payee_id"])).fetchone()
        if not row:
            abort(409, "账户资料不完整，请重新核对")
        context = row["party_id"].bytes + identity.bytes
    return bank.decrypt(row, context)


def protect_text(db, request, *fields, typed=""):
    """Check only the chosen account, after scope checks. Never send a candidate to SQL."""
    account = request.get("account")
    if not account:
        return

    def compact(value):
        return re.sub("[^a-z0-9]", "", unicodedata.normalize("NFKC", value or "").casefold())

    # The tail alone is displayable. A normal withdrawal or rejection must also
    # work with a retired account or while the offline bank key is unavailable.
    tail = compact(account["last_four"])
    texts = [compact(field) for field in fields]
    if not any(tail in text[1:] for text in texts):
        return
    try:
        expected = compact(typed or number(db, request))
    except ServiceUnavailable:
        raise Invalid("暂时无法核对收款账号，请从文字或文件名移除疑似账号后重试") from None
    if any(expected in text for text in texts):
        raise Invalid("请勿在文字或文件名中填写完整收款账号，请只保留尾号")


def advance(db, *requests):
    sales = sorted({line["sale_id"] for row in requests for line in row["lines"] if line["sale_id"]})
    if sales:
        db.execute("UPDATE sales_order SET finance_revision=finance_revision+1 WHERE id=ANY(%s)", (sales,))


def origins(row):
    return {(item["purchase_id"], item["sale_id"]) for item in row["lines"]}


def save(db, person, data, values, previous=None, *, predecessor=None):
    account = choose_account(db, data, values, previous)
    texts = [values["payee_name"], values["purpose"], values["notes"], data.get("reason"),
             *(line["notes"] for line in values["lines"])]
    if account:
        texts.extend((account.get("holder"), account.get("bank_name")))
    prior = previous or predecessor
    if prior:
        protect_text(db, prior, *texts)
    if account and data["account"] != "keep":
        protect_text(db, dict(values, account=account), *texts, typed=data["account_number"])
    args = dict(values, actor=person["id"], account_id=account["id"] if account and not account["temporary"] else None,
                snapshot=Jsonb(account) if account else None)
    if previous:
        target = previous["id"]
        keep = [line["id"] for line in values["lines"] if line.get("id")]
        if len(set(keep)) != len(keep) or not set(keep).issubset(line["id"] for line in previous["lines"]):
            raise Invalid("付款申请明细已变更，请重新核对")
        if ((previous["payee_id"], previous["payee_name"], origins(previous)) !=
                (values["payee_id"], values["payee_name"], origins(values)) and db.execute("""
                SELECT 1 FROM attachment_link WHERE document_id=%s AND purpose='application' AND removed_at IS NULL
            """, (target,)).fetchone()):
            abort(409, "请先移除当前申请附件，再更换收款方或来源")
        db.execute("""
            UPDATE payment_request SET payee_id=%(payee_id)s,payee_name=%(payee_name)s,account_id=%(account_id)s,
                account_snapshot=%(snapshot)s,payment_method=%(method)s,due_date=%(due_date)s,purpose=%(purpose)s,
                notes=%(notes)s,currency=%(currency)s,rate=%(rate)s,requested_amount=%(amount)s WHERE id=%(id)s
        """, dict(args, id=target))
        db.execute("DELETE FROM payment_request_line WHERE request_id=%s AND NOT id=ANY(%s::uuid[])", (target, keep))
        db.execute("UPDATE document SET biz_date=%s WHERE id=%s", (values["date"], target))
    else:
        if any(line.get("id") for line in values["lines"]):
            abort(400)
        sales = {line["sale_id"] for line in values["lines"]}
        sale = next(iter(sales)) if len(sales) == 1 else None
        target = db.execute("""
            INSERT INTO document(kind,number,biz_date,status,created_by)
            VALUES('payment_request',next_doc_number('payment_request',%s),%s,'draft',%s) RETURNING id
        """, (sale, values["date"], person["id"])).fetchone()["id"]
        db.execute("""
            INSERT INTO payment_request(id,number_sale_id,payee_id,payee_name,account_id,account_snapshot,payment_method,
                                        due_date,purpose,notes,currency,rate,requested_amount)
            VALUES(%(id)s,%(number_sale)s,%(payee_id)s,%(payee_name)s,%(account_id)s,%(snapshot)s,%(method)s,
                   %(due_date)s,%(purpose)s,%(notes)s,%(currency)s,%(rate)s,%(amount)s)
        """, dict(args, id=target, number_sale=sale))
    if data["account_number"]:
        identity = identifier(account["id"])
        key, ref = bank.key_material()
        clear = data["account_number"].strip().replace(" ", "").replace("-", "")
        sealed = bank.encrypt(db, clear, b"payment:" + target.bytes + identity.bytes, key, ref)
        db.execute("""
            INSERT INTO request_account(id,request_id,number_encrypted,key_ref) VALUES(%s,%s,%s,%s)
        """, (identity, target, sealed, ref))
    for index, line in enumerate(values["lines"], 1):
        fields = (index, line["nature"], line["sale_id"] if not line["purchase_id"] else None,
                  line["purchase_id"], line["amount"], line["notes"], target)
        if line.get("id"):
            db.execute("""
                UPDATE payment_request_line SET line_no=%s,nature=%s,sale_id=%s,purchase_id=%s,line_amount=%s,notes=%s
                WHERE request_id=%s AND id=%s
            """, (*fields, line["id"]))
        else:
            db.execute("""
                INSERT INTO payment_request_line(line_no,nature,sale_id,purchase_id,line_amount,notes,request_id)
                VALUES(%s,%s,%s,%s,%s,%s,%s)
            """, fields)
    # Closing changes the original request on every source, including a fully
    # paid sale with no remaining line in the successor.
    advance(db, prior or values, values)
    before = {"revision": previous["revision"], "amount": str(previous["amount"])} if previous else None
    record(db, person, "payment.edit" if previous else "payment.create", target, before,
           dict(revision=previous["revision"]+1 if previous else 1, amount=str(values["amount"]),
                payee=str(values["payee_id"]) if values["payee_id"] else None, account=account))
    return target
