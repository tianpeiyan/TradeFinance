"""Payment evidence is versioned separately from cash. A decision never posts a payment."""
import json
from datetime import date

from flask import abort
from psycopg.types.json import Jsonb

from . import payment_form as form
from . import payment_query as query
from . import payment_risk as risk
from . import sale_flow, storage
from .accounts import Invalid
from .operations import record
from .permissions import identifier


def events(db, person, target, event=None):
    result = db.execute("""
        SELECT e.id,e.round_no,e.revision,e.action,e.occurred_at,u.display_name AS actor,e.opinion,e.basis,
               NOT EXISTS (
                   SELECT 1 FROM jsonb_array_elements(e.basis->'risks') risk
                   CROSS JOIN LATERAL jsonb_array_elements(risk->'others') other
                   WHERE NOT payment_visible(%(actor)s,(other->>'id')::uuid)
                      OR NOT permits(%(actor)s,'payment.amount',NULL,(other->>'id')::uuid)
               ) AS can_see_risks
        FROM approval_event e JOIN app_user u ON u.id=e.actor_id
        WHERE e.document_id=%(id)s AND (%(event)s::uuid IS NULL OR e.id=%(event)s)
          AND payment_scope_visible(%(actor)s,e.basis->'request')
        ORDER BY e.round_no DESC,e.revision
    """, dict(id=target, actor=person["id"], event=event)).fetchall()
    for item in result:
        if not item.pop("can_see_risks"):
            item["basis"]["risks"] = []
        item["basis"].pop("attachments", None)
    return result


def details(db, person, row):
    result = query.visible(row)
    result["payee_disabled"] = row["disabled"]
    if not row["complete"]:
        return result
    for key in ("account", "notes", "void_reason", "close_reason", "closed_by"):
        result[key] = row[key]
    result.update(previous=None, next=None, can_reveal=query.can_reveal(row))
    for link in db.execute("""
        SELECT d.id,d.number,d.id=x.previous_id AS previous FROM request_successor x JOIN document d
        ON d.id IN (x.previous_id,x.next_id) AND d.id<>%(id)s
        WHERE %(id)s IN (x.previous_id,x.next_id) AND payment_visible(%(actor)s,d.id)
    """, dict(id=row["id"], actor=person["id"])):
        result["previous" if link.pop("previous") else "next"] = link
    if result["approval_history"]:
        result["events"] = events(db, person, row["id"])
    if result["application_files"]:
        grouped = {}
        for file in db.execute("""
            SELECT l.id,l.approval_id,f.original_name AS name,f.byte_size AS size
            FROM attachment_link l JOIN attachment f ON f.id=l.attachment_id
            WHERE l.document_id=%s AND l.removed_at IS NULL AND f.state='ready'
              AND (l.purpose='approval' OR l.purpose='application' AND payment_scope_visible(%s,l.request_scope))
            ORDER BY l.created_at,l.id
        """, (row["id"], person["id"])):
            grouped.setdefault(file.pop("approval_id"), []).append(file)
        result["files"] = grouped.get(None, [])
        for event in result.get("events", []):
            event["files"] = grouped.get(event["id"], [])
    risks = risk.evaluate(db, person, row)
    if risks is None:
        for action in ("submit", "approve", "close"):
            if action in result["operations"]:
                result["operations"][action] = "当前权限不足以核对全部付款依据"
    else:
        preview = risk.preview(db, person, row, risks)
        result.update(risks=risks, preview=preview, close_preview=query.stamp("close", preview))
    return result


def validate(db, row, *, replacing=False):
    renamed = row["payee_id"] and row["payee_name"] != row["live_name"]
    if row["disabled"] or not replacing and (row["bank_disabled"] or renamed):
        abort(409, "收款方或账户已变更，请重新选择")
    if db.execute("""
        SELECT 1 FROM payment_request_line l LEFT JOIN document d ON d.id=coalesce(l.purchase_id,l.sale_id)
        LEFT JOIN purchase_contract p ON p.id=l.purchase_id LEFT JOIN party a ON a.id=p.supplier_id
        JOIN payment_request r ON r.id=l.request_id
        WHERE l.request_id=%s AND (d.status<>'approved' OR p.currency<>r.currency
          OR a.disabled_at IS NOT NULL OR p.supplier_id<>r.payee_id
          OR r.payee_id IS NULL AND a.name<>r.payee_name)
    """, (row["id"],)).fetchone():
        abort(409, "来源单据或供应商已变更，请重新选择")
    if replacing:
        return
    if row["account_id"]:
        current = form.directory_account(db, row["payee_id"], row["account_id"])
        if dict(current, disabled=False) != row["account"]:
            abort(409, "账户与申请不符，请重新选择")
    elif row["account"]:
        form.number(db, row)
    elif row["method"] == "bank":
        abort(409, "请先选择收款账户")


def originals(db, person, row, submission=None):
    files = db.execute("""
        SELECT l.attachment_id,f.storage_key,f.byte_size,f.sha256_hex,f.state,
               payment_scope_visible(%s,l.request_scope) AS allowed
        FROM attachment_link l JOIN attachment f ON f.id=l.attachment_id
        WHERE l.document_id=%s AND l.purpose='application' AND l.removed_at IS NULL
        ORDER BY l.attachment_id FOR SHARE OF l,f
    """, (person["id"], row["id"])).fetchall()
    if any(not f["allowed"] for f in files):
        abort(403)
    if any(f["state"] != "ready" for f in files):
        abort(409, "申请原件不可用，请先核对附件")
    ids = [f["attachment_id"] for f in files]
    if submission:
        frozen = db.execute("""
            SELECT attachment_id FROM attachment_link WHERE document_id=%s AND purpose='approval'
              AND approval_id=%s AND removed_at IS NULL ORDER BY attachment_id FOR SHARE
        """, (row["id"], submission["id"])).fetchall()
        if (ids != [f["attachment_id"] for f in frozen]
                or list(map(str, ids)) != submission["basis"].get("attachments")):
            abort(409, "原件与提交版本不一致，请先撤回核对")
    for file in files:
        storage.original(file).close()
    return ids


def review_files(db, person, row, selected):
    if not selected:
        return []
    if not query.visible(row)["review_files"]:
        abort(403)
    ids = [identifier(value) for value in selected]
    files = db.execute("""
        SELECT f.id,f.storage_key,f.byte_size,f.sha256_hex FROM request_review_file t
        JOIN attachment f ON f.id=t.attachment_id
        WHERE t.request_id=%s AND t.revision=%s AND f.created_by=%s AND f.id=ANY(%s)
          AND f.state='pending' AND f.created_at>clock_timestamp()-interval '24 hours'
        ORDER BY f.id FOR UPDATE OF f
    """, (row["id"], row["revision"], person["id"], ids)).fetchall()
    if len(files) != len(ids):
        abort(409, "审批附件已变更或过期，请重新上传本轮原件")
    for file in files:
        storage.original(file).close()
    db.execute("UPDATE attachment SET state='ready' WHERE id=ANY(%s)", (ids,))
    return ids


def approval(db, person, row, action, data):
    target, opinion = row["id"], data["opinion"].strip()
    form.protect_text(db, row, opinion, data.get("supplement"))
    if action in ("withdraw", "reject") and not opinion:
        raise Invalid("请填写撤回或驳回原因")
    submission = db.execute("""
        SELECT id,round_no,revision,basis FROM approval_event WHERE document_id=%s AND action='submit'
        ORDER BY round_no DESC LIMIT 1
    """, (target,)).fetchone()
    round_no = submission["round_no"] if submission else 0
    if action == "submit":
        round_no += 1
    elif not submission or submission["revision"]+1 != row["revision"]:
        abort(409, "提交版本已失效，请核对当前轮次")
    risks = []
    if action in ("submit", "approve"):
        validate(db, row)
        risks = risk.verify(db, person, row, data)
        if action == "submit":
            row["applicant"] = person["display_name"]
        evidence = originals(db, person, row, submission if action == "approve" else None)
    if action != "submit":
        evidence = review_files(db, person, row, data.get("files", []))
    basis = dict(request=query.snapshot(row), risks=risks, supplement=data.get("supplement", "").strip(),
                 confirmed=data.get("confirmed", False), attachments=evidence)
    event = db.execute("""
        INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,opinion,basis,occurred_at)
        VALUES(%s,%s,%s,%s,%s,%s,%s,clock_timestamp()) RETURNING id
    """, (target, round_no, row["revision"], action, person["id"], opinion,
          Jsonb(json.loads(json.dumps(basis, default=str))))).fetchone()["id"]
    if evidence:
        db.execute("""
            INSERT INTO attachment_link(attachment_id,document_id,purpose,approval_id,created_by)
            SELECT unnest(%s::uuid[]),%s,'approval',%s,%s
        """, (evidence, target, event, person["id"]))
    if action != "submit":
        db.execute("""
            UPDATE attachment f SET state='expired' FROM request_review_file t
            WHERE f.id=t.attachment_id AND t.request_id=%s AND t.revision=%s AND f.state='pending'
        """, (target, row["revision"]))
    form.advance(db, row)
    record(db, person, "payment."+action, target, dict(revision=row["revision"], status=row["status"]),
           dict(revision=row["revision"]+1, status=sale_flow.APPROVAL[action], round=round_no, event=str(event)))


def close(db, person, row, data):
    reason, target = data["reason"].strip(), row["id"]
    if not reason:
        raise Invalid("请填写关闭余款和换户原因")
    if row["closed_at"] or row["status"] != "approved" or not row["due"]:
        abort(409, "原申请已关闭或没有待付余额")
    validate(db, row, replacing=True)
    risk.verify(db, person, row, data, close=True)
    values = {k: row[k] for k in ("payee_id", "payee_name", "purpose", "method", "notes", "currency", "rate", "due_date")}
    if row["payee_id"]:
        values["payee_name"] = row["live_name"]
    values.update(date=date.today(), amount=row["due"],
                  lines=[dict(item, id=None, amount=item["due"]) for item in row["lines"] if item["due"]])
    if not (data["account_number"] or data["account"]) or data["account"] == "keep":
        raise Invalid("请核对并选择新账户")
    successor = form.save(db, person, data, values, predecessor=row)
    db.execute("""
        UPDATE payment_request SET closed_by=%s,closed_at=clock_timestamp(),close_reason=%s WHERE id=%s
    """, (person["id"], reason, target))
    if row["account"]:
        replacement = db.execute("""
            SELECT id,payee_id,account_id,account_snapshot AS account FROM payment_request WHERE id=%s
        """, (successor,)).fetchone()
        if form.number(db, replacement) == form.number(db, row):
            raise Invalid("新账户与原账号相同，请重新选择")
    db.execute("INSERT INTO request_successor(previous_id,next_id) VALUES(%s,%s)", (target, successor))
    record(db, person, "payment.reissue", target, dict(revision=row["revision"], due=str(row["due"])),
           dict(revision=row["revision"]+1, successor=str(successor), reason=reason))
    return successor


def retire(db, person, row, action, data):
    target = row["id"]
    if action == "void":
        reason = data["reason"].strip()
        form.protect_text(db, row, reason)
        if not reason or data["confirm"] != row["number"]:
            raise Invalid("请核对申请号并填写作废原因")
    else:
        reason = "删除未提交草稿"
    if row["closed_at"] or row["paid"] or db.execute("""
        SELECT 1 FROM cash_entry c JOIN document d USING(id) WHERE c.request_id=%s AND d.status<>'void'
    """, (target,)).fetchone():
        abort(409, "已关闭或存在实付，不能作废")
    db.execute("""
        UPDATE document SET status='void',voided_by=%s,voided_at=clock_timestamp(),void_reason=%s WHERE id=%s
    """, (person["id"], reason, target))
    form.advance(db, row)
    record(db, person, "payment."+action, target, dict(revision=row["revision"], status=row["status"]),
           dict(revision=row["revision"]+1, status="void", reason=reason))
