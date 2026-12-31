"""Shared write rules for authorized business operations."""
import hashlib
import hmac
import json
from uuid import uuid4

from flask import abort
from psycopg.types.json import Jsonb

from .accounts import Invalid
from .permissions import actions, identifier


def authorize(db, actor, action):
    if action not in actions(db, actor):
        abort(403)


def responsible(db, actor, value):
    target = identifier(value)
    if target != actor["id"]:
        if actor["role"] != "owner":
            abort(403)
        if not db.execute("SELECT id FROM account_directory WHERE id=%s AND disabled_at IS NULL", (target,)).fetchone():
            raise Invalid("请选择在用的负责人")
    return target


def create_once(db, actor, action, data, create, *, secret=None):
    # The caller already checked this request's current permissions, including the customer.
    key = identifier(data["key"])
    payload = json.dumps(data, sort_keys=True).encode()
    digest = hmac.digest(secret, payload, "sha256").hex() if secret else hashlib.sha256(payload).hexdigest()
    identity = (actor["id"], action, key)
    reserved = db.execute("""
        INSERT INTO request_dedup(actor_id,operation,client_key,payload_digest)
        VALUES(%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING actor_id
    """, (*identity, digest)).fetchone()
    if not reserved:
        prior = db.execute("""
            SELECT result_ref FROM request_dedup WHERE actor_id=%s AND operation=%s AND client_key=%s
              AND payload_digest=%s AND completed_at IS NOT NULL
        """, (*identity, digest)).fetchone()
        if not prior:
            abort(409, "该请求已经使用，请核对保存结果")
        return prior["result_ref"]
    target = create()
    db.execute("""
        UPDATE request_dedup SET result_ref=%s,completed_at=clock_timestamp()
        WHERE actor_id=%s AND operation=%s AND client_key=%s
    """, (target, *identity))
    return target


def record(db, actor, action, target, before, after):
    kind = action.split(".")[0]
    if kind == "payment":
        kind = "payment_request"
    db.execute("""
        INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,before_state,after_state)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s)
    """, (actor["id"], uuid4(), action, kind, target, target if kind in ("sale", "purchase", "payment_request") else None,
          Jsonb(before) if before else None, Jsonb(after)))
