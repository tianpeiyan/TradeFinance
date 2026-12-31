"""Bank numbers never enter a listing, audit snapshot or database parameter."""
import hashlib
import hmac
import os
import re
import stat
from pathlib import Path
from uuid import uuid4

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from flask import abort, jsonify
from werkzeug.exceptions import ServiceUnavailable

from .accounts import Invalid
from .operations import create_once, record


def key_material():
    try:
        path = Path(os.environ["TF_BANK_KEY_FILE"])
        if not path.is_absolute() or path.resolve().is_relative_to(Path(__file__).resolve().parents[1]):
            abort(503)
        with path.open("rb") as source:
            mode = os.fstat(source.fileno()).st_mode
            key = source.read(33)
        if not stat.S_ISREG(mode) or mode & 0o077 or len(key) != 32:
            abort(503)
    except (KeyError, OSError):
        abort(503)
    return key, "aesgcm-v1:" + hashlib.sha256(key).hexdigest()[:24]


def summaries(db, target, *, active_only=False):
    return db.execute("""
        SELECT id,account_type,holder,bank_name,last_four,is_default,disabled_at IS NOT NULL AS disabled
        FROM party_account WHERE party_id=%s AND (NOT %s OR disabled_at IS NULL)
        ORDER BY disabled_at NULLS FIRST,is_default DESC,created_at,id
    """, (target, active_only)).fetchall()


def validate_number(number, account_type, holder, bank_name):
    number = number.strip().replace(" ", "").replace("-", "")
    if not re.fullmatch("[0-9A-Za-z]{5,128}", number):
        raise Invalid("账号须含 5 至 128 位数字或字母，可用空格或短横线分组")
    if not holder or not bank_name or account_type not in ("corporate", "personal"):
        raise Invalid("请核对账户类型、户名和开户行")
    if any(number in value.replace(" ", "").replace("-", "") for value in (holder, bank_name)):
        raise Invalid("户名和开户行不能包含完整账号")
    return number


def encrypt(db, number, context, key, ref):
    # A changed key must not silently split the directory and temporary accounts.
    if db.execute("""
        SELECT 1 FROM (SELECT key_ref FROM party_account UNION ALL SELECT key_ref FROM request_account) keys
        WHERE starts_with(key_ref,'aesgcm-v1:') AND key_ref<>%s LIMIT 1
    """, (ref,)).fetchone():
        abort(503)
    nonce = os.urandom(12)
    return nonce + AESGCM(key).encrypt(nonce, number.encode("ascii"), context)


def decrypt(row, context):
    key, ref = key_material()
    if not row or ref != row["key_ref"]:
        abort(503)
    sealed = row["number_encrypted"]
    try:
        return AESGCM(key).decrypt(sealed[:12], sealed[12:], context).decode("ascii")
    except (InvalidTag, ValueError):
        abort(503)


def reveal(db, person, party, account):
    if not party["reveal"] or party["disabled"]:
        abort(403)
    row = db.execute("""
        SELECT key_ref,number_encrypted FROM party_account
        WHERE id=%s AND party_id=%s AND disabled_at IS NULL
    """, (account, party["id"])).fetchone()
    if not row:
        abort(403)
    number = decrypt(row, party["id"].bytes + account.bytes)
    record(db, person, "bank.reveal", account, None, {"party": str(party["id"])})
    return jsonify(number=number)


def change(db, person, party, account, action, fields):
    if not party["manage"]:
        abort(403)
    target = party["id"]
    inserting = action in ("add", "replace")
    if inserting:
        data = fields("key", "revision", "account_type", "holder", "bank_name", "number", "is_default")
        holder, bank_name = data["holder"].strip(), data["bank_name"].strip()
        number = validate_number(data["number"], data["account_type"], holder, bank_name)
        key, ref = key_material()
    elif action in ("default", "disable"):
        data = fields("key", "revision")
        key = None
    else:
        abort(404)
    operation = "bank." + action

    def save():
        if party["disabled"] or data["revision"] != party["revision"]:
            abort(409, "档案或账户已变更，请重新打开后核对")
        active = {row["id"]: row for row in summaries(db, target, active_only=True)}
        if account and account not in active:
            abort(409, "该账户不可用，请重新核对")
        old_default = next((k for k, row in active.items() if row["is_default"]), None)
        before = {"default": str(old_default) if old_default else None, "revision": party["revision"]}
        after = {"party": str(target), "revision": party["revision"] + 1}
        if action in ("replace", "disable"):
            db.execute("UPDATE party_account SET disabled_at=now(),is_default=false WHERE id=%s", (account,))
            before["account"] = str(account)
        if action == "default" or data.get("is_default"):
            db.execute("UPDATE party_account SET is_default=false WHERE party_id=%s AND is_default", (target,))
        result = account
        if inserting:
            result = uuid4()
            sealed = encrypt(db, number, target.bytes + result.bytes, key, ref)
            db.execute("""
                INSERT INTO party_account(id,party_id,account_type,holder,bank_name,number_encrypted,key_ref,
                                          last_four,is_default,created_by)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """, (result, target, data["account_type"], holder, bank_name, sealed, ref,
                  number[-4:], data["is_default"], person["id"]))
            after.update(last_four=number[-4:], is_default=data["is_default"])
        elif action == "default":
            db.execute("UPDATE party_account SET is_default=true WHERE id=%s", (account,))
        db.execute("UPDATE party SET revision=revision+1 WHERE id=%s", (target,))
        record(db, person, operation, result, before, after)
        return result

    payload = {**data, "party": str(target), "account": str(account) if account else None}
    digest_key = hmac.digest(key, b"bank.request.v1", "sha256") if key else None
    return jsonify(id=create_once(db, person, operation, payload, save, secret=digest_key)), 201 if inserting else 200


def verify(db):
    """Offline restore check. Authenticate each stored account without returning its number."""
    rows = db.execute("""
        SELECT id,party_id,key_ref,number_encrypted,false AS temporary FROM party_account
        UNION ALL SELECT id,request_id,key_ref,number_encrypted,true FROM request_account
    """).fetchall()
    if not rows:
        return
    try:
        key, ref = key_material()
        cipher = AESGCM(key)
        for row in rows:
            if row["key_ref"] != ref:
                raise Invalid("银行账号密钥与备份不符")
            sealed = row["number_encrypted"]
            prefix = b"payment:" if row["temporary"] else b""
            cipher.decrypt(sealed[:12], sealed[12:], prefix + row["party_id"].bytes + row["id"].bytes)
    except ServiceUnavailable:
        raise Invalid("请核对银行账号密钥文件及权限") from None
    except (InvalidTag, ValueError):
        raise Invalid("银行账号密钥或密文与备份不符") from None
