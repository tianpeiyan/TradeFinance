"""One command stores and links one authorized original. No independent file-ID endpoint."""
from contextlib import ExitStack
from urllib.parse import unquote

from flask import abort, jsonify, request, send_file
from psycopg.types.json import Jsonb

from . import (
    accounts,
    parties,
    payment_flow,
    payment_form,
    payment_query,
    payment_risk,
    purchase_flow,
    purchases,
    storage,
    trade,
)
from .operations import create_once, record
from .permissions import identifier

BASE = "/api/attachments/<kind>/<uuid:target>/<purpose>"
ACCOUNT = BASE + "/<uuid:account>"


def authorize(db, person, kind, target, purpose, account=None, *, writing=False, approval=False):
    if kind == "sale" and purpose == "contract" and account is None:
        row = trade.find_sale(db, person, target, lock=writing)
        if not row["contract_files"] or approval and not row["approval_history"]:
            abort(403)
        action = "contract.manage"
        active = row["status"] in ("draft", "rejected")
    elif kind == "purchase" and purpose == "contract" and account is None:
        row = purchases.find(db, person, target, lock=writing)
        if not row["contract_files"] or approval and not row["approval_history"]:
            abort(403)
        action = "purchase.manage"
        active = row["status"] in ("draft", "rejected")
    elif kind == "payment" and account is None and purpose in ("application", "review"):
        row = (payment_risk.lock if writing else payment_query.find)(db, person, target)
        access = payment_query.visible(row)
        if not access["application_files"] or approval and not access["approval_history"]:
            abort(403)
        if purpose == "review":
            if not writing or request.endpoint != "upload_file" or not access["review_files"]:
                abort(403)
            if "X-Replace-Id" in request.headers:
                abort(400)
            active = row["status"] == "pending"
        else:
            active = row["status"] in ("draft", "rejected")
        action = "payment.manage"
        if writing or "X-Payment-Context" in request.headers:
            if ("X-Payment-Context" not in request.headers or
                    decoded("X-Payment-Context") != row["file_context"]):
                abort(409, "申请或审批轮次已变更，请重新核对")
    elif kind == "party" and purpose in ("party_license", "bank_record", "mandate"):
        row = parties.find(db, person, target, lock=writing)
        active = not row["disabled"]
        if purpose == "party_license":
            if account or not row["license_files"]:
                abort(403)
            action = "license.manage"
        else:
            if not row["bank_files"]:
                abort(403)
            action = "bank_file.manage"
            if account:
                bank = db.execute("""
                    SELECT disabled_at FROM party_account WHERE party_id=%s AND id=%s
                """, (target, account)).fetchone()
                if not bank:
                    abort(403)
                active = active and bank["disabled_at"] is None
    else:
        abort(404)
    allowed = db.execute("SELECT permits(%s,%s,%s,%s) AS allowed",
                         (person["id"], action, row.get("owner_id"), target)).fetchone()["allowed"]
    if writing:
        if not allowed:
            abort(403)
        if not active:
            abort(409, "单位、账户或草稿状态已变更，请重新核对")
    # Bind every queued operation to the subject displayed by the dialog. The
    # document revision itself changes after each file in a multi-file upload.
    if kind == "sale" and ("X-Sale-Context" in request.headers or writing and "X-TradeFinance-Access" in request.headers):
        if "X-Sale-Context" not in request.headers or decoded("X-Sale-Context") != f"{row['customer_id']}:{row['number']}":
            abort(409, "客户或订单号已变更，请关闭并重新打开合同附件核对")
    if kind == "purchase" and (writing or "X-Purchase-Context" in request.headers):
        if ("X-Purchase-Context" not in request.headers or
                decoded("X-Purchase-Context") != f"{row['supplier_id']}:{row['number']}"):
            abort(409, "供应商或采购合同号已变更，请关闭并重新打开合同附件核对")
    return active and allowed


# Every read and retirement matches the complete relation, never just the UUID of a file.
MATCH = """
    l.party_id IS NOT DISTINCT FROM %(party)s::uuid AND l.document_id IS NOT DISTINCT FROM %(document)s::uuid
    AND l.account_id IS NOT DISTINCT FROM %(account)s::uuid AND l.purpose=%(purpose)s
"""


def readable(kind):
    if kind == "payment":
        return MATCH + " AND (l.purpose='approval' OR payment_scope_visible(%(actor)s,l.request_scope))"
    return MATCH + (purchase_flow.FILE_HISTORY if kind == "purchase" else "")


def scope(kind, target, purpose, account=None):
    return {"party": None, "sale": None, kind: str(target), "purpose": purpose,
            "account": str(account) if account else None}


def link_params(where, **extra):
    # Keep the original command/audit keys for pre-existing sale and party requests.
    return dict(where, document=where.get("payment") or where.get("purchase") or where["sale"], **extra)


def explanation(value):
    if not value.strip() or len(value) > 128 or not value.isprintable():
        raise accounts.Invalid("请填写 1 至 128 字的操作原因")
    return value.strip()


def retire(db, actor, where, link, reason):
    if not db.execute("""
        UPDATE attachment_link l SET removed_at=clock_timestamp(),removed_by=%(actor)s,removal_reason=%(reason)s
        WHERE """ + MATCH + """ AND l.id=%(link)s AND l.removed_at IS NULL RETURNING l.id
    """, link_params(where, actor=actor, link=link, reason=reason)).fetchone():
        abort(409, "原关联已变更，本次操作未生效，请核对最新版本")


def advance(db, where):
    if where["sale"]:
        db.execute("UPDATE sales_order SET finance_revision=finance_revision+1 WHERE id=%s", (where["sale"],))
    elif where.get("purchase"):
        db.execute("""
            UPDATE sales_order s SET finance_revision=s.finance_revision+1
            FROM purchase_contract p WHERE p.id=%s AND s.id=p.sale_id
        """, (where["purchase"],))
    elif where.get("payment"):
        db.execute("""
            UPDATE sales_order SET finance_revision=finance_revision+1 WHERE id IN
            (SELECT effective_sale_id FROM v_request_line WHERE request_id=%s)
        """, (where["payment"],))
    else:
        return
    db.execute("UPDATE document SET revision=revision+1 WHERE id=%s", (link_params(where)["document"],))


def decoded(header):
    try:
        return unquote(request.headers[header], errors="strict")
    except (KeyError, UnicodeError):
        abort(400)


def register(app, signed_in, fields):
    @app.get(BASE)
    @app.get(ACCOUNT)
    @signed_in(business=True)
    def list_files(db, key, person, **params):
        manage = authorize(db, person, **params)
        rows = db.execute("""
            SELECT l.id,f.original_name AS name,f.byte_size AS size,f.mime_type AS mime,f.sha256_hex AS sha256,
                   u.display_name AS actor,l.created_at,l.removed_at,r.display_name AS removed_by,l.removal_reason AS reason
            FROM attachment_link l JOIN attachment f ON f.id=l.attachment_id
            JOIN app_user u ON u.id=l.created_by LEFT JOIN app_user r ON r.id=l.removed_by
            WHERE """ + readable(params["kind"]) + """ AND f.state='ready' ORDER BY l.created_at,l.id
        """, link_params(scope(**params), actor=person["id"])).fetchall()
        return jsonify(limit=app.config["FILE_LIMIT"], manage=manage, rows=rows)

    @app.get(BASE + "/round/<uuid:event>/<uuid:link>")
    @app.get(BASE + "/<any(current,history):view>/<uuid:link>")
    @app.get(ACCOUNT + "/<any(current,history):view>/<uuid:link>")
    @signed_in(business=True)
    def download_file(db, key, person, link, view="round", event=None, **params):
        authorize(db, person, **params, approval=event is not None)
        where = scope(**params)
        if event:
            if params["kind"] == "payment":
                if not payment_flow.events(db, person, params["target"], event):
                    abort(403)
            elif params["kind"] == "purchase":
                if not purchase_flow.events(db, person, params["target"], event):
                    abort(403)
            elif params["kind"] != "sale" or not db.execute("""
                SELECT e.id FROM approval_event e JOIN party p ON p.id::text=e.basis->'contract'->>'customer_id'
                WHERE e.document_id=%s AND e.id=%s AND e.action='submit' AND permits(%s,'customer.read',p.owner_id,p.id)
            """, (params["target"], event, person["id"])).fetchone():
                abort(403)
            where.update(purpose="approval", event=str(event))
        row = db.execute("""
            SELECT f.storage_key,f.byte_size,f.sha256_hex,f.original_name FROM attachment_link l
            JOIN attachment f ON f.id=l.attachment_id
            WHERE """ + readable(params["kind"]) + """ AND l.id=%(id)s AND f.state='ready'
            AND l.approval_id IS NOT DISTINCT FROM %(approval)s::uuid
            AND (l.removed_at IS NOT NULL)=%(history)s
        """, link_params(where, id=link, actor=person["id"], approval=event, history=view == "history")).fetchone()
        if not row:
            abort(404)
        stream = storage.original(row)
        try:
            record(db, person, "attachment.download", link, None, dict(where, view=view))
            response = send_file(stream, mimetype="application/octet-stream", as_attachment=True,
                                 download_name=row["original_name"], conditional=False, etag=False)
            response.content_length = row["byte_size"]
            return response
        except BaseException:
            stream.close()
            raise

    @app.post(BASE + "/upload")
    @app.post(ACCOUNT + "/upload")
    @signed_in(business=True)
    def upload_file(db, key, person, **params):
        authorize(db, person, **params, writing=True)
        where = scope(**params)
        review = params["kind"] == "payment" and params["purpose"] == "review"
        context = None
        if params["kind"] == "payment":
            payment = payment_query.find(db, person, params["target"])
            where["context"] = payment["file_context"]
            context = Jsonb(payment_query.scope(payment))
        replace = request.headers.get("X-Replace-Id")
        reason = None
        if replace is not None:
            replace = str(identifier(replace))
            reason = explanation(decoded("X-Reason"))
        elif "X-Reason" in request.headers:
            abort(400)
        token = str(identifier(request.headers.get("X-Request-Id")))
        actor = person["id"]
        name = decoded("X-File-Name")
        if params["kind"] == "payment":
            payment_form.protect_text(db, payment, name, reason)
        with ExitStack() as pending:
            temp, file = pending.enter_context(
                storage.staged(name, request.stream, request.content_length))

            def bind():
                if replace:
                    retire(db, actor, where, replace, reason)
                # Keep cleanup armed until the idempotency result is written too.
                storage_key = pending.enter_context(storage.publish(temp))
                item = db.execute("""
                    INSERT INTO attachment(storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
                    VALUES(%(storage)s,%(name)s,%(mime)s,%(size)s,%(sha256)s,%(actor)s,%(state)s) RETURNING id
                """, dict(file, storage=storage_key, actor=actor,
                          state="pending" if review else "ready")).fetchone()["id"]
                if review:
                    db.execute("""
                        INSERT INTO request_review_file(attachment_id,request_id,revision) VALUES(%s,%s,%s)
                    """, (item, payment["id"], payment["revision"]))
                    record(db, person, "attachment.stage", item, None, where)
                    return item
                link = db.execute("""
                    INSERT INTO attachment_link(attachment_id,document_id,party_id,purpose,account_id,created_by,
                                                request_scope)
                    VALUES(%(item)s,%(document)s,%(party)s,%(purpose)s,%(account)s,%(actor)s,%(source)s) RETURNING id
                """, link_params(where, item=item, actor=actor, source=context)).fetchone()["id"]
                advance(db, where)
                record(db, person, "attachment.replace" if replace else "attachment.add", link,
                       {"link": replace} if replace else None, where)
                return link

            data = dict(where, **file, key=token, replace=replace, reason=reason)
            return jsonify(id=create_once(db, person, "attachment.upload", data, bind)), 201

    @app.post(BASE + "/<uuid:link>/remove")
    @app.post(ACCOUNT + "/<uuid:link>/remove")
    @signed_in(business=True)
    def remove_file(db, key, person, link, **params):
        authorize(db, person, **params, writing=True)
        where = scope(**params)
        data = fields("key", "reason")
        reason = explanation(data["reason"])
        if params["kind"] == "payment":
            payment_form.protect_text(db, payment_query.find(db, person, params["target"]), reason)

        def remove():
            retire(db, person["id"], where, link, reason)
            advance(db, where)
            record(db, person, "attachment.remove", link, where, {"removed": True})
            return link

        payload = dict(data, **where, link=str(link))
        return jsonify(id=create_once(db, person, "attachment.remove", payload, remove))
