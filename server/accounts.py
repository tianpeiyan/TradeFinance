"""Local credentials, revocable sessions and access to the reviewed release."""
import hashlib
import os
import re
import secrets
from contextlib import contextmanager

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from psycopg.rows import dict_row

from database import manage

HASHER = PasswordHasher()
DUMMY = HASHER.hash(secrets.token_urlsafe(32))
LOGIN = re.compile(r"[a-z0-9][a-z0-9._-]{2,39}")
ROLES = ("owner", "finance", "purchase", "sales")


class Invalid(ValueError):
    pass


def username(value):
    name = value.strip().lower()
    if not LOGIN.fullmatch(name):
        raise Invalid("账号须为 3 至 40 位字母、数字或 . _ -，以字母或数字开头")
    return name


def display_name(value):
    name = value.strip()
    if not 1 <= len(name) <= 50 or not name.isprintable():
        raise Invalid("姓名须为 1 至 50 个可见字符")
    return name


def encode(password):
    if not 15 <= len(password) <= 128 or not password.strip() or "\0" in password:
        raise Invalid("密码须为 15 至 128 个字符，不能全为空格")
    return HASHER.hash(password)


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).digest()


def session_digest(token):
    # A database recovered under another name must not accept pre-restore cookies.
    return digest(f"{os.environ['TF_ORIGIN']}\0{os.environ['TF_DB_NAME']}\0{token}")


@contextmanager
def connection(*, operator=False, verify=False, write=False):
    db, env, role = manage.connection(operator, startup=True)
    with db:
        manage.verify_target(db, env, role)
        if verify:
            manage.apply(db, manage.release(), False)
        db.execute("SET LOCAL search_path=pg_catalog,tf")
        db.execute("SET LOCAL statement_timeout='10s'")
        # Check the session after waiting. Disabling a person must also invalidate
        # logins in flight. A role is never copied into the session.
        if write:
            db.execute("SELECT pg_advisory_xact_lock(73001)")
        else:
            db.execute("SELECT pg_advisory_xact_lock_shared(73001)")
        db.row_factory = dict_row
        yield db


def check_password(db, login, password):
    # The row lock also serializes failed attempts by other workers. Return
    # normally on mismatch so the failure counter commits with the request.
    key = digest(login)
    db.execute("DELETE FROM login_limit WHERE started_at <= clock_timestamp()-interval '10 minutes'")
    count = db.execute("""
        INSERT INTO login_limit(bucket) VALUES(%s) ON CONFLICT(bucket) DO UPDATE
        SET attempts=least(6,login_limit.attempts+1) RETURNING attempts
    """, (key,)).fetchone()["attempts"]
    if count > 5:
        return 429
    row = db.execute("""
        SELECT c.password_hash FROM account_directory a JOIN login_credential c ON a.id=c.user_id
        WHERE a.login=%s AND a.disabled_at IS NULL
          AND (c.temporary_until IS NULL OR c.temporary_until>clock_timestamp())
    """, (login,)).fetchone()
    try:
        HASHER.verify(row["password_hash"] if row else DUMMY, password)
    except VerifyMismatchError:
        return 401
    if not row:
        return 401
    clear_limit(db, login)
    return 200


def clear_limit(db, login):
    db.execute("DELETE FROM login_limit WHERE bucket=%s", (digest(login),))


def issue_session(db, login, previous):
    token = secrets.token_urlsafe(32)
    db.execute("DELETE FROM login_session WHERE expires_at<=clock_timestamp() OR digest=%s", (previous,))
    db.execute("""
        INSERT INTO login_session(digest,user_id,expires_at)
        SELECT %s,a.id,CASE WHEN a.must_change THEN least(c.temporary_until,clock_timestamp()+interval '15 minutes')
               ELSE clock_timestamp()+interval '8 hours' END
        FROM account_directory a JOIN login_credential c ON c.user_id=a.id WHERE a.login=%s
    """, (session_digest(token), login))
    return token


def current(db, session):
    return db.execute("""
        SELECT a.*,v.revision AS access_revision
        FROM login_session s JOIN account_directory a ON a.id=s.user_id
        JOIN login_credential c ON c.user_id=a.id CROSS JOIN permission_version v
        WHERE s.digest=%s AND s.expires_at>clock_timestamp() AND a.disabled_at IS NULL
          AND (c.temporary_until IS NULL OR c.temporary_until>clock_timestamp())
    """, (session,)).fetchone()


def create(db, session, login, name, role, password):
    if role not in ROLES:
        raise Invalid("请选择有效岗位")
    return db.execute("SELECT open_account(%s,%s,%s,%s,%s) AS id",
                      (session, username(login), display_name(name), role, encode(password))).fetchone()


def change(db, session, person, revision, action, value=None):
    db.execute("SELECT change_account(%s,%s,%s,%s,%s)", (session, person, revision, action, value))
    if action in ("reset", "recover"):
        login = db.execute("SELECT login FROM account_directory WHERE id=%s", (person,)).fetchone()
        clear_limit(db, login["login"])
