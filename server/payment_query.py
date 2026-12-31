"""One visibility rule for the directory, workbench, source totals, files and commands."""
import json
from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal, localcontext

from flask import abort, jsonify

from .accounts import digest
from .operations import authorize

HEADS = """
    SELECT d.id,d.number,d.biz_date::text AS date,d.revision,d.status,d.void_reason,
           coalesce(sub.applicant,u.display_name) AS applicant,sub.event_id,r.payee_id,r.payee_name,
           a.code AS payee_code,a.name AS live_name,a.disabled_at IS NOT NULL AS disabled,
           r.payment_method AS method,r.due_date::text,r.purpose,r.notes,r.currency,r.rate,
           r.account_snapshot AS account,r.account_id,b.disabled_at IS NOT NULL AS bank_disabled,
           r.closed_at,r.close_reason,c.display_name AS closed_by,
           r.payee_id IS NULL OR permits(%(actor)s,'payee.select',a.owner_id,a.id) AS selectable,
           r.payee_id IS NULL OR permits(%(actor)s,'bank.read',a.owner_id,a.id) AS bank_read,
           ARRAY(SELECT k.action_key FROM permission_action k WHERE k.extent='payment'
                 AND permits(%(actor)s,k.action_key,NULL,d.id)) AS rights,
           EXISTS(SELECT 1 FROM attachment_link WHERE document_id=d.id AND purpose='application'
                  AND removed_at IS NULL) AS has_files,
           (EXISTS(SELECT 1 FROM attachment_link WHERE document_id=d.id)
            OR EXISTS(SELECT 1 FROM request_successor WHERE next_id=d.id)) AS referenced
    FROM document d JOIN payment_request r USING(id) JOIN app_user u ON u.id=d.created_by
    LEFT JOIN party a ON a.id=r.payee_id LEFT JOIN party_account b ON b.id=r.account_id
    LEFT JOIN app_user c ON c.id=r.closed_by
    LEFT JOIN LATERAL (
        SELECT e.id AS event_id,t.display_name AS applicant FROM approval_event e JOIN app_user t ON t.id=e.actor_id
        WHERE e.document_id=r.id AND e.action='submit' ORDER BY e.round_no DESC LIMIT 1
    ) sub ON true
    WHERE payment_visible(%(actor)s,d.id)
"""

LINES = """
    SELECT l.request_id,l.id,l.nature,l.purchase_id,p.number AS purchase_number,p.revision AS purchase_revision,
           l.effective_sale_id AS sale_id,s.number AS sale_number,s.revision AS sale_revision,
           l.line_amount AS amount,l.notes,coalesce(b.paid_amount,0) AS paid,
           coalesce(b.payable_amount,0) AS due,coalesce(b.closed_amount,0) AS closed,
           l.purchase_id IS NULL OR permits(%(actor)s,'purchase.amount',NULL,l.purchase_id) AS priced,
           coalesce((SELECT sum(c.share_cny) FROM payment_match m JOIN cash_share c ON c.id=m.share_id
                     WHERE m.line_id=l.id AND m.reversed_at IS NULL AND c.reversed_at IS NULL),0) AS paid_cny
    FROM v_request_line l LEFT JOIN document p ON p.id=l.purchase_id
    LEFT JOIN document s ON s.id=l.effective_sale_id LEFT JOIN v_payment_line_balance b ON b.line_id=l.id
    WHERE l.request_id=ANY(%(targets)s) ORDER BY l.request_id,l.line_no
"""

ACTIONS = {"edit": "handle", "submit": "handle", "delete": "handle", "withdraw": "handle",
           "approve": "approve", "reject": "approve", "close": "close", "void": "void"}
MONEY = ("amount", "paid", "due", "closed")
SUMMARY = ("id", "number", "date", "status", "revision", "applicant", "payee_id", "payee_name", "payee_code",
           "method", "due_date", "purpose")
LINE = ("id", "nature", "purchase_id", "purchase_number", "sale_id", "sale_number")


def stamp(*values):
    return digest(json.dumps(values, default=str, sort_keys=True)).hex()


def prepare(row, lines):
    row["complete"] = row["selectable"] and all(line["priced"] for line in lines) and "payment.amount" in row["rights"]
    row["lines"] = lines
    for name in MONEY:
        row[name] = sum(line[name] for line in lines)
    if row["account"]:
        row["account"]["disabled"] = row["bank_disabled"]
    # A multi-file queue changes the document revision itself. Bind it instead to the
    # entire displayed form and latest submit, which stay fixed across those uploads.
    context = snapshot(row)
    del context["revision"]
    row["file_context"] = stamp(row["event_id"], context)
    return row


def rows(db, person, where, **params):
    args = dict(params, actor=person["id"])
    heads = db.execute(HEADS + where + " ORDER BY d.biz_date DESC,d.number DESC", args).fetchall()
    if heads:
        by_request = defaultdict(list)
        for line in db.execute(LINES, dict(args, targets=[h["id"] for h in heads])):
            by_request[line.pop("request_id")].append(line)
        for head in heads:
            yield prepare(head, by_request[head["id"]])


def find(db, person, target, *, deleted=False):
    row = next(rows(db, person, " AND d.id=%(id)s", id=target), None)
    if not row or not deleted and row["status"] == "void" and not row["event_id"]:
        abort(403)
    return row


def operations(row):
    status = row["status"]
    draft, pending, approved = status in ("draft", "rejected"), status == "pending", status == "approved"
    blocked = "收款方或账户已停用，请重新选择" if row["disabled"] or row["bank_disabled"] else ""
    delete = "仅可删除从未提交且无引用的草稿" if row["event_id"] or row["referenced"] else ""
    if not row["complete"]:
        return {}
    result = {}
    for action, enabled, reason in (
        ("edit", draft, ""), ("delete", draft, delete), ("submit", draft, blocked),
        ("withdraw", pending, ""), ("approve", pending, blocked), ("reject", pending, ""),
        ("close", approved and row["due"] > 0, "收款方已停用" if row["disabled"] else ""),
        ("void", (approved or draft and row["event_id"]) and not row["closed_at"],
         "已有实付，不能作废" if row["paid"] else ""),
    ):
        if not enabled or "payment."+ACTIONS[action] not in row["rights"]:
            continue
        if action in ("submit", "approve") and row["has_files"] and "payment.download" not in row["rights"]:
            continue
        result[action] = reason
    return result


def can_reveal(row):
    return bool(row["complete"] and row["account"] and row["bank_read"] and not row["bank_disabled"]
                and not row["disabled"] and "payment.reveal" in row["rights"])


def snapshot(row):
    result = {name: row[name] for name in (*SUMMARY, "currency", "rate", "closed_at", "notes", "account", *MONEY)}
    result["lines"] = [{key: line[key] for key in (*LINE, *MONEY, "notes", "purchase_revision", "sale_revision")}
                       for line in row["lines"]]
    return json.loads(json.dumps(result, default=str))


def scope(row):
    return dict(payee_id=str(row["payee_id"]) if row["payee_id"] else None,
                lines=[{k: str(line[k]) if line[k] else None for k in ("purchase_id", "sale_id")}
                       for line in row["lines"]])


def visible(row, items=None):
    result = {name: row[name] for name in SUMMARY}
    priced = "payment.amount" in row["rights"]
    items = items if items is not None else row["lines"]
    fields = (*LINE, *MONEY, "notes") if priced else LINE
    result["lines"] = [{key: line[key] for key in fields} for line in items]
    if priced:
        result.update(currency=row["currency"], rate=row["rate"], closed_at=row["closed_at"])
        for name in MONEY:
            result[name] = sum(line[name] for line in items)
    files = row["complete"] and "payment.download" in row["rights"]
    result.update(operations=operations(row), application_files=files,
                  review_files=files and "payment.approve" in row["rights"] and "payment.manage" in row["rights"],
                  approval_history=row["complete"] and bool({"payment.handle", "payment.approve",
                                                             "payment.close", "payment.void"}.intersection(row["rights"])))
    if files:
        result["file_context"] = row["file_context"]
    return result


def search(db, person, query="", status="", *, sale=None, purchase=None, inbox=False):
    authorize(db, person, "payment.read")
    if inbox and status not in ("pending", "due"):
        abort(400)
    if sale and not db.execute("SELECT 1 FROM sales_order WHERE id=%s AND permits(%s,'sale.read',owner_id,id)",
                               (sale, person["id"])).fetchone():
        abort(403)
    if purchase and not db.execute("SELECT 1 FROM purchase_contract WHERE id=%s AND permits(%s,'purchase.read',NULL,id)",
                                   (purchase, person["id"])).fetchone():
        abort(403)
    where = """
        AND (d.status<>'void' OR sub.event_id IS NOT NULL) AND (%(status)s='' OR d.status=%(status)s)
        AND (%(sale)s::uuid IS NULL OR EXISTS(SELECT 1 FROM v_request_line WHERE request_id=d.id
             AND effective_sale_id=%(sale)s))
        AND (%(purchase)s::uuid IS NULL OR EXISTS(SELECT 1 FROM payment_request_line WHERE request_id=d.id
             AND purchase_id=%(purchase)s))
        AND (strpos(lower(concat_ws(' ',d.number,a.code,a.name,r.payee_name)),lower(%(q)s))>0
             OR EXISTS (SELECT 1 FROM v_request_line l JOIN document t ON t.id IN (l.purchase_id,l.effective_sale_id)
                        WHERE l.request_id=d.id AND strpos(lower(t.number),lower(%(q)s))>0))
    """
    result = []
    paid = due = Decimal("0.00")
    priced = 0
    state = "approved" if status in ("due", "closed") else status
    with localcontext() as ctx:
        ctx.prec = 48
        for row in rows(db, person, where, status=state, q=query.strip(), sale=sale, purchase=purchase):
            cumulative = allocated = Decimal("0.00")
            for line in row["lines"]:
                cumulative += line["due"]
                end = (cumulative * row["rate"]).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                line["due_cny"], allocated = end - allocated, end
            items = [line for line in row["lines"] if (not sale or line["sale_id"] == sale)
                     and (not purchase or line["purchase_id"] == purchase)]
            record = visible(row, items)
            if (status == "due" and not record.get("due") or status == "closed" and not record.get("closed_at")
                    or inbox and status == "pending" and "approve" not in record["operations"]):
                continue
            if "amount" in record:
                priced += 1
                paid += sum(line["paid_cny"] for line in items)
                due += sum(line["due_cny"] for line in items)
            result.append(record)
    totals = dict(paid_cny=paid, due_cny=due) if priced else {}
    if person["role"] == "owner" and not (inbox or sale or purchase):
        totals["company_expense_cny"] = db.execute("""
            SELECT coalesce(sum(expense_cny),0) AS total FROM v_company_cash
        """).fetchone()["total"]
    return jsonify(rows=result, count=len(result), priced_count=priced, **totals)
