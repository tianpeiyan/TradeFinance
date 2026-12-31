"""Purchase-specific sources, approval evidence and assignment of independent purchases."""
import json

from flask import abort

from . import purchase_form, sale_flow, storage
from .accounts import Invalid, digest
from .permissions import identifier


def dependencies(db, target):
    rows = db.execute("""
        SELECT DISTINCT category FROM (
            SELECT '付款申请' AS category,request_id AS id FROM payment_request_line WHERE purchase_id=%(id)s
            UNION ALL SELECT '实际付款',entry_id FROM cash_share
                      WHERE purchase_id=%(id)s AND reversed_at IS NULL
        ) x JOIN document d USING(id) WHERE d.status<>'void' ORDER BY category
    """, {"id": target})
    return [row["category"] for row in rows]


ROUND_SOURCES = """
    EXISTS (SELECT FROM party a WHERE a.id::text=e.basis->'contract'->>'supplier_id'
            AND permits(%(actor)s,'party.read',a.owner_id,a.id))
    AND (e.basis->'contract'->>'sale_id' IS NULL OR
         EXISTS (SELECT FROM sales_order s WHERE s.id::text=e.basis->'contract'->>'sale_id'
                 AND permits(%(actor)s,'sale.read',s.owner_id,s.id)))
"""

# Replaced originals can also appear under the ordinary attachment history.
# That route must not bypass the source scope of the original submission.
FILE_HISTORY = """
    AND (l.removed_at IS NULL OR NOT EXISTS (
        SELECT FROM attachment_link old JOIN approval_event e ON e.id=old.approval_id
        WHERE old.document_id=l.document_id AND old.attachment_id=l.attachment_id
          AND old.purpose='approval' AND NOT (""" + ROUND_SOURCES + """)))
"""


def events(db, person, target, event=None):
    # A withdrawn draft may select another source. Never use access to today's
    # supplier or sale as evidence of access to an earlier submission.
    return db.execute("""
        SELECT e.id,e.round_no,e.revision,e.action,e.occurred_at,u.display_name AS actor,e.opinion,
               e.exception_reason,e.basis->'contract' AS contract,
               e.basis->>'sale_number' AS sale_number,e.basis->>'sale_status' AS sale_status
        FROM approval_event e JOIN app_user u ON u.id=e.actor_id
        WHERE e.document_id=%(id)s AND """ + ROUND_SOURCES + """
          AND (%(event)s::uuid IS NULL OR (e.id=%(event)s AND e.action='submit'))
        ORDER BY e.round_no DESC,e.revision
    """, {"actor": person["id"], "id": target, "event": event}).fetchall()


def details(db, person, row):
    if "amount" not in row or "supplier_id" not in row or row["linked"] and "sale_id" not in row:
        return
    if "void" in row["operations"] or "correct" in row["operations"]:
        row["dependencies"] = dependencies(db, row["id"])
    if row["approval_history"]:
        row["events"] = events(db, person, row["id"])
    sale_flow.originals_and_changes(db, row)


def originals(db, target, submission=None):
    # Ready metadata alone cannot stand in for an original missing on disk.
    files = db.execute("""
        SELECT l.id,l.attachment_id,f.storage_key,f.byte_size,f.sha256_hex
        FROM attachment_link l JOIN attachment f ON f.id=l.attachment_id
        WHERE l.document_id=%s AND l.purpose='contract' AND l.removed_at IS NULL AND f.state='ready'
        ORDER BY l.attachment_id FOR SHARE OF l,f
    """, (target,)).fetchall()
    if not files:
        abort(409, "请先补齐本单有效的采购合同原件")
    links = [str(f["id"]) for f in files]
    if submission:
        frozen = db.execute("""
            SELECT attachment_id FROM attachment_link
            WHERE document_id=%s AND purpose='approval' AND approval_id=%s AND removed_at IS NULL
            ORDER BY attachment_id FOR SHARE
        """, (target, submission["id"])).fetchall()
        if (links != submission["basis"].get("links")
                or [f["attachment_id"] for f in files] != [f["attachment_id"] for f in frozen]):
            abort(409, "合同原件与当前申请不一致，请先撤回核对")
    for file in files:
        storage.original(file).close()
    return links


def snapshot(row, name, code):
    keys = ("number", "date", "supplier_id", "sale_id", "description", "delivery_date",
            "contract_cny", "deposit_amount", *purchase_form.TERMS, *purchase_form.EXTRA)
    contract = {k: str(row[k]) if row.get(k) is not None else None for k in keys}
    contract.update(supplier_name=name, supplier_code=code, invoice_required=row["invoice_required"])
    return contract


def approval(db, person, row, action, data, sale):
    target, opinion = row["id"], data["opinion"].strip()
    if action in ("withdraw", "reject") and not opinion:
        raise Invalid("请填写撤回或驳回原因")
    exception = None
    if action == "early":
        exception = data["exception_reason"].strip()
        if not exception:
            raise Invalid("请填写提前采购原因")
        if not sale or sale["status"] not in ("draft", "pending", "rejected") or (
                str(sale["revision"]) != data["sale_revision"]):
            abort(409, "销售订单已变更，请重新核对审批方式")
        action = "approve"
    elif action == "approve" and sale and sale["status"] != "approved":
        abort(409, "销售尚未批准，仅老板可选择提前采购")
    last = db.execute("""
        SELECT id,revision,round_no,basis FROM approval_event
        WHERE document_id=%s AND action='submit' ORDER BY round_no DESC LIMIT 1
    """, (target,)).fetchone()
    number = last["round_no"] if last else 0
    if action == "submit":
        supplier = db.execute("""
            SELECT name,code,revision FROM party WHERE id=%s AND kind='supplier' AND disabled_at IS NULL
              AND permits(%s,'party.read',owner_id,id) FOR SHARE
        """, (row["supplier_id"], person["id"])).fetchone()
        if not supplier or str(supplier["revision"]) != data["supplier_revision"]:
            abort(409, "供应商已变更或停用，请重新核对")
        number += 1
        basis = {"contract": snapshot(row, supplier["name"], supplier["code"]), "links": originals(db, target)}
    else:
        original = last and last["basis"].get("contract")
        if (not original or last["revision"]+1 != row["revision"] or
                original != snapshot(row, original.get("supplier_name"), original.get("supplier_code"))):
            abort(409, "当前采购与提交版本不一致，请重新核对")
        if action == "approve":
            originals(db, target, last)
        basis = last["basis"]
    # Keep the submitted purchase immutable. Capture the live sale independently
    # at each decision, including an early approval just before the sale passed.
    if sale:
        basis.update(sale_number=sale["number"], sale_status=sale["status"], sale_revision=sale["revision"])
    sale_flow.decide(db, person, row, action, opinion, number, basis, purchase=True, exception=exception)


def preview(db, person, row, target):
    sale = purchase_form.lock_sales(db, person, target)[target]
    if sale["status"] != "approved":
        abort(409, "只能补关联已批准的销售订单")
    facts = db.execute("""
        WITH lines AS (
            SELECT l.id,l.request_id,d.revision,d.status,l.line_amount,b.payable_amount
            FROM payment_request_line l JOIN document d ON d.id=l.request_id
            LEFT JOIN v_payment_line_balance b ON b.line_id=l.id
            WHERE l.purchase_id=%(id)s AND d.status<>'void'
        ), paid AS (
            SELECT c.id,c.entry_id,c.share_amount,c.share_cny,m.id AS match_id
            FROM cash_share c JOIN document d ON d.id=c.entry_id
            LEFT JOIN payment_match m ON m.share_id=c.id AND m.reversed_at IS NULL
            WHERE c.purchase_id=%(id)s AND c.reversed_at IS NULL AND d.status='posted'
        )
        SELECT (SELECT count(DISTINCT request_id) FROM lines) AS request_count,
               (SELECT coalesce(sum(payable_amount),0) FROM lines) AS request_due,
               (SELECT count(DISTINCT entry_id) FROM paid) AS payment_count,
               (SELECT coalesce(sum(share_cny),0) FROM paid) AS paid_cny,
               (SELECT jsonb_agg(l ORDER BY l.id)::text FROM lines l) AS requests,
               (SELECT jsonb_agg(p ORDER BY p.id)::text FROM paid p) AS shares,
               b.paid_amount,b.difference AS unpaid_amount,t.goods_cny AS goods_before_cny
        FROM v_purchase_balance b CROSS JOIN v_order_totals t
        WHERE b.purchase_id=%(id)s AND t.sale_id=%(sale)s
    """, {"id": row["id"], "sale": target}).fetchone()
    if not facts:
        abort(409, "采购或销售状态已发生变化")
    result = {k: row[k] for k in ("revision", "number", "amount", "contract_cny", "currency")}
    result.update(sale_id=target, sale_number=sale["number"], sale_status=sale["status"],
                  sale_revision=sale["revision"], goods_after_cny=facts["goods_before_cny"]+facts["paid_cny"])
    # This digest detects changed inputs, not identity. Authorization is always
    # checked again on submission, before looking up an idempotency receipt.
    state = [person["id"], row["id"], row["supplier_revision"], sale["finance_revision"], result, facts]
    result["preview"] = digest(json.dumps(state, default=str, sort_keys=True)).hex()
    del facts["requests"], facts["shares"]
    return dict(result, **facts)


def bind(db, person, row, data):
    reason = data["reason"].strip()
    if not reason:
        raise Invalid("请填写补关联原因")
    target = identifier(data["sale"])
    # The locked purchase prevents new references. Stabilize existing request
    # lines and payment allocations before rebuilding the business preview.
    db.execute("""
        SELECT d.id FROM document d JOIN payment_request r ON r.id=d.id
        JOIN payment_request_line l ON l.request_id=r.id
        WHERE l.purchase_id=%s ORDER BY d.id,l.id FOR UPDATE OF d,r,l
    """, (row["id"],))
    db.execute("""
        SELECT d.id FROM document d JOIN cash_share c ON c.entry_id=d.id
        WHERE c.purchase_id=%s ORDER BY d.id,c.id FOR UPDATE OF d,c
    """, (row["id"],))
    db.execute("""
        SELECT m.id FROM payment_match m JOIN cash_share c ON m.share_id=c.id
        WHERE c.purchase_id=%s ORDER BY m.id FOR UPDATE OF m
    """, (row["id"],))
    current = preview(db, person, row, target)
    if data["preview"] != current["preview"]:
        abort(409, "订单或已有付款归属已变更，请重新核对影响")
    # v_request_line and v_order_cash resolve through the purchase. Moving the
    # source once preserves every payment, fee, allocation, match and proof.
    args = dict(id=row["id"], actor=person["id"], sale=target, reason=reason, revision=row["revision"])
    db.execute("""
        UPDATE purchase_contract SET sale_id=%(sale)s,bound_by=%(actor)s,bound_at=clock_timestamp(),
            binding_reason=%(reason)s WHERE id=%(id)s
    """, args)
    db.execute("UPDATE document SET revision=revision+1 WHERE id=%(id)s", args)
    db.execute("""
        INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,
                                before_state,after_state)
        SELECT %(actor)s,gen_random_uuid(),'purchase.bind','purchase',id,id,%(reason)s,
               jsonb_build_object('revision',%(revision)s::int,'sale_id',NULL),
               jsonb_build_object('revision',revision,'sale_id',%(sale)s::uuid,'sale_number',%(number)s::text,
                                  'paid_cny',%(paid)s::numeric,'request_count',%(requests)s::int)
        FROM document WHERE id=%(id)s
    """, dict(args, number=current["sale_number"], paid=current["paid_cny"], requests=current["request_count"]))
