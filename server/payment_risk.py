"""Lock and reprice exposure in each contract's own currency. Matching never adds principal."""
from collections import defaultdict
from decimal import Decimal

from flask import abort

from . import payment_form
from . import payment_query as query
from .accounts import Invalid


def lock(db, person, target, extra=()):
    # Lock parents first, consistent with purchase binding. Other requests for those purchases
    # and their lines are locked before reading balances, so a second submit sees the first.
    initial = query.find(db, person, target, deleted=True)
    if not initial["complete"]:
        abort(403)
    items = [*initial["lines"], *extra]
    purchases, _ = payment_form.lock_sources(db, person, items)
    ids = list(purchases)
    if ids:
        db.execute("""
            SELECT d.id FROM document d JOIN cash_share c ON c.entry_id=d.id
            WHERE c.purchase_id=ANY(%s) ORDER BY d.id,c.id FOR UPDATE OF d,c
        """, (ids,))
    args = dict(id=target, purchases=ids)
    db.execute("""
        SELECT d.id FROM document d JOIN payment_request r ON d.id=r.id
        WHERE d.id=%(id)s OR EXISTS (SELECT 1 FROM payment_request_line l WHERE l.request_id=r.id
              AND l.purchase_id=ANY(%(purchases)s::uuid[]))
        ORDER BY d.id FOR UPDATE OF d,r
    """, args)
    db.execute("""
        SELECT id FROM payment_request_line WHERE request_id=%(id)s OR purchase_id=ANY(%(purchases)s::uuid[])
        ORDER BY request_id,id FOR UPDATE
    """, args)
    db.execute("""
        SELECT a.id FROM party a JOIN payment_request r ON r.payee_id=a.id WHERE r.id=%s FOR SHARE OF a
    """, (target,))
    db.execute("""
        SELECT b.id FROM party_account b JOIN payment_request r ON r.account_id=b.id WHERE r.id=%s FOR SHARE OF b
    """, (target,))
    row = query.find(db, person, target, deleted=True)
    if not row["complete"]:
        abort(403)
    if (row["revision"] != initial["revision"] or payment_form.origins(initial) != payment_form.origins(row)):
        abort(409, "付款申请或来源已变更，请重新核对")
    return row


def evaluate(db, person, row):
    amounts = defaultdict(Decimal)
    for line in row["lines"]:
        if line["purchase_id"]:
            amounts[line["purchase_id"]] += line["due"] if row["status"] == "approved" else line["amount"]
    if not amounts:
        return []
    args = {"actor": person["id"], "id": row["id"], "purchases": list(amounts)}
    others = defaultdict(list)
    for other in db.execute("""
        SELECT l.purchase_id,d.id,d.number,d.status,d.revision,
               payment_visible(%(actor)s,d.id) AND permits(%(actor)s,'payment.amount',NULL,d.id) AS visible,
               sum(CASE WHEN d.status='pending' THEN l.line_amount ELSE b.payable_amount END) AS amount
        FROM payment_request_line l JOIN document d ON d.id=l.request_id
        LEFT JOIN v_payment_line_balance b ON b.line_id=l.id
        WHERE l.purchase_id=ANY(%(purchases)s) AND d.id<>%(id)s AND d.status IN ('pending','approved')
          AND (d.status='pending' OR b.payable_amount>0)
        GROUP BY l.purchase_id,d.id ORDER BY d.id
    """, args):
        # Even an aggregate could disclose another order by subtraction.
        if not other.pop("visible"):
            return None
        others[other.pop("purchase_id")].append(other)
    risks = []
    for risk in db.execute("""
        SELECT b.purchase_id,d.number,b.currency,b.contract_amount AS contract,b.paid_amount AS paid
        FROM v_purchase_balance b JOIN document d ON d.id=b.purchase_id
        WHERE b.purchase_id=ANY(%(purchases)s) ORDER BY b.purchase_id
    """, args):
        target = risk["purchase_id"]
        linked = others[target]
        pending = sum(r["amount"] for r in linked if r["status"] == "pending")
        due = sum(r["amount"] for r in linked if r["status"] == "approved")
        total = risk["paid"] + pending + due + amounts[target]
        excess = max(Decimal("0.00"), total - risk["contract"])
        risk.update(others=linked, pending=str(pending), due=str(due), current=amounts[target], projected=total,
                    excess=excess, full=risk["paid"] >= risk["contract"], warning=bool(linked or excess or risk["paid"]))
        risks.append(risk)
    if len(risks) != len(amounts):
        return None
    return risks


def preview(db, person, row, risks):
    paid = db.execute("""
        SELECT c.id,c.share_amount,m.id AS match FROM cash_share c
        LEFT JOIN payment_match m ON c.id=m.share_id AND m.reversed_at IS NULL
        LEFT JOIN payment_request_line l ON l.id=m.line_id
        WHERE c.reversed_at IS NULL AND (l.request_id=%s OR c.purchase_id=ANY(%s::uuid[])) ORDER BY c.id
    """, (row["id"], [line["purchase_id"] for line in row["lines"] if line["purchase_id"]])).fetchall()
    return query.stamp(person["id"], query.snapshot(row), row["live_name"], row["disabled"], paid, risks)


def verify(db, person, row, data, *, close=False):
    risks = evaluate(db, person, row)
    if risks is None:
        abort(403)
    current = preview(db, person, row, risks)
    if data["preview"] != (query.stamp("close", current) if close else current):
        abort(409, "付款依据或风险已变更，请重新打开并核对")
    if not close:
        if any(r["warning"] for r in risks) and not data["confirmed"]:
            raise Invalid("请先核对已付、其他申请和预计超额，再明确确认")
        if any(r["full"] for r in risks) and not data["supplement"].strip():
            raise Invalid("合同已付足，请说明补差原因")
    return risks
