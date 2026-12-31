"""PostgreSQL 16 release gate and forward-only transactional migrations."""
import argparse
import hashlib
import os
import re
import sys
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parent
# Append a version, never rewrite a released one. Names and bytes are both hashed.
VERSIONS = [
    ("0001", "7090bd5dd3b5b8787dbff49819aa4c4d381ac4c7790b1f91dc0366b38a099288",
     ("10_core.sql", "20_trade.sql", "30_shipping.sql", "40_cash.sql",
      "50_settlement.sql", "55_changes.sql", "60_integrity.sql")),
    ("0002", "7b93516a4613d381a040bd57a7398afe97c5da82b859bc806d5dd965c74d9ae3", ("accounts.sql",)),
    ("0003", "a317fd92d2ceaff18d18b3a1c77e4bbff914900490bb3de2298af9b61d4350dd", ("permissions.sql",)),
    ("0004", "c8803b939eb1762fcb217fc62320332feb7dbe1c9311228b090b16c37231998e", ("parties.sql",)),
    ("0005", "e711bb336627983d4bfe3ec093febe85553f9697927787f05180906af91c526b", ("attachments.sql",)),
    ("0006", "9bb85649ced3ef5757503e64f8709ef6b6ceb9574b433227d8016498a7eba38a", ("sales.sql",)),
    ("0007", "b393f3c7b21610c664524c49522261f415296bdd8e0908558bd14ff4b7d71e13", ("purchases.sql",)),
    ("0008", "3cf7b053e4947b8e139ab8e55136ac9b3dc6262106aba8e457c8ee31e587ac3b", ("permissions.sql", "payments.sql")),
]
LOCK = 670016


class Refused(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refused(message)


def release():
    allowed = {"manage.py", "requirements.txt", "provision.sql", "migrations"}
    scripts = []
    require(VERSIONS, "empty migration manifest")
    for position, (version, checksum, files) in enumerate(VERSIONS, start=1):
        require(version == f"{position:04d}" and files and len(files) == len(set(files)),
                "missing, duplicate or unordered migration")
        directory = f"migrations/{version}"
        allowed.add(directory)
        digest = hashlib.sha256()
        steps = []
        for name in files:
            path = f"{directory}/{name}"
            allowed.add(path)
            data = (ROOT / path).read_bytes()
            digest.update(name.encode() + b"\0" + data + b"\0")
            steps.append(data.decode("utf-8"))
        require(digest.hexdigest() == checksum, f"{version} migration checksum mismatch")
        scripts.append((version, checksum, steps))
    paths = list(ROOT.rglob("*"))
    require(not any(path.is_symlink() for path in paths)
            and {path.relative_to(ROOT).as_posix() for path in paths} == allowed,
            "missing or unexpected file, directory or link in database release")
    return scripts


def connection(migrate, startup):
    env, host, port, name = (os.getenv("TF_DB_" + key, "").strip()
                             for key in ("ENV", "HOST", "PORT", "NAME"))
    require(env and host and port and name, "missing TF_DB configuration")
    prefixes = {"production": "tf_prod_", "staging": "tf_stage_", "ci": "tf_ci_"}
    require(env in prefixes and re.fullmatch(prefixes[env] + "[a-z0-9_]+", name),
            "database name/environment mismatch")
    require(not startup or env != "ci", "startup refuses test databases")
    require(not (os.getenv("PGHOSTADDR") or os.getenv("PGSERVICE")), "ambiguous libpq endpoint")
    require(port.isdecimal() and 0 < int(port) <= 65535 and "," not in host, "invalid host/port")
    role = "tf_migrator" if migrate else "tf_runtime"
    # Single explicit endpoint. Passwords come from a protected libpq passfile.
    db = psycopg.connect(host=host, port=port, dbname=name, user=role, connect_timeout=8,
                         sslmode="disable" if host.startswith("/") else "verify-full",
                         options=r"-c search_path=pg_catalog -c default_transaction_isolation=read\ committed",
                         application_name="tf-migrate" if migrate else "tf-check")
    return db, env, role


def verify_target(db, env, role):
    require(db.info.server_version // 10000 == 16 and db.info.encoding == "utf-8"
            and db.info.parameter_status("server_encoding") == "UTF8",
            "PostgreSQL 16 UTF8 required")
    target = db.execute("""
        SELECT environment, db_name, current_user FROM tf_control.target
        WHERE db_name=current_database()
    """).fetchall()
    require(target == [(env, db.info.dbname, role)], "unexpected database, identity or environment")
    safe = db.execute("""
        SELECT count(*)=2 AND bool_and(
            NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
            AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
            AND NOT has_table_privilege(oid,'tf_control.target','INSERT,UPDATE,DELETE,TRUNCATE')
            AND NOT has_database_privilege(oid,current_database(),'TEMP')
            AND has_database_privilege(oid,current_database(),'CREATE')=(rolname='tf_migrator'))
        FROM pg_roles r WHERE rolname IN ('tf_runtime','tf_migrator')
    """).fetchone()[0]
    require(safe, "unsafe database roles")


def apply(db, scripts, migrate):
    if migrate:
        db.execute("SET LOCAL lock_timeout='30s'")
        db.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK,))
    if db.execute("SELECT to_regclass('tf_release.history')").fetchone()[0] is None:
        require(migrate, "migration missing")
        db.execute("""
            CREATE SCHEMA tf_release;
            CREATE TABLE tf_release.history (
                version text PRIMARY KEY, checksum text NOT NULL,
                installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
            );
            GRANT USAGE ON SCHEMA tf_release TO tf_runtime;
            GRANT SELECT ON tf_release.history TO tf_runtime;
        """)
    actual = db.execute("SELECT version, checksum FROM tf_release.history ORDER BY version").fetchall()
    expected = [(v, digest) for v, digest, _ in scripts]
    require(actual == expected[:len(actual)], "unexpected version or checksum in history")
    require(migrate or actual == expected, "migration incomplete")
    for version, checksum, steps in scripts[len(actual):]:
        for statement in steps:
            db.execute(statement)
        db.execute("SET LOCAL search_path=pg_catalog")
        db.execute("INSERT INTO tf_release.history(version,checksum) VALUES(%s,%s)", (version, checksum))
    # A matching table count cannot detect a disabled guard or a lost unique index.
    protected = db.execute("""
        SELECT NOT EXISTS (
          SELECT FROM (VALUES ('tf.app_user','tf.login_key'), ('tf.cash_entry','tf.cash_bank_identity'),
                             ('tf.party','tf.party_code_key'), ('tf.party_account','tf.party_one_default'),
                             ('tf.approval_event','tf.one_decision')) AS required(tbl,idx)
          WHERE NOT EXISTS (SELECT FROM pg_index WHERE indrelid=to_regclass(tbl)
                            AND indexrelid=to_regclass(idx) AND indisvalid AND indisunique)
        ) AND NOT EXISTS (
          SELECT FROM (VALUES ('tf.audit_event','permission_audit'),
                             ('tf.attachment','file_immutable'), ('tf.attachment_link','link_immutable'),
                             ('tf.attachment_link','link_ready'), ('tf.sales_order','sale_access'),
                             ('tf.party','party_access'), ('tf.party_account','account_guard'),
                             ('tf.audit_event','identity_audit'), ('tf.document','document_body'),
                             ('tf.payment_match','cash_match'), ('tf.attachment_link','preserve_approval_file'),
                             ('tf.payment_request','request_number_source'), ('tf.payment_request','request_lock'),
                             ('tf.payment_request_line','request_line_lock'), ('tf.payment_request','payment_closed'),
                             ('tf.approval_event','approval_transition'), ('tf.purchase_contract','live_purchase'),
                             ('tf.purchase_contract','guard_purchase_basis'), ('tf.purchase_contract','purchase_revision'),
                             ('tf.audit_event','audit_immutable'), ('tf.approval_event','approval_immutable'),
                             ('tf.settlement','settlement_save'), ('tf.settlement_source','source_frozen'),
                             ('tf.settlement_adjustment','adjustment_frozen')) AS required(tbl,guard)
          WHERE NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass(tbl)
                            AND tgname=guard AND tgenabled IN ('O','A'))
        ) AND NOT EXISTS (
          SELECT FROM (VALUES ('tf.permission_rule'), ('tf.effective_permission'),
                             ('tf.account_directory'), ('tf.v_recent_payee'), ('tf.v_order_totals'), ('tf.v_company_cash'),
                             ('tf.v_payment_line_balance'), ('tf.v_receivable_balance')) AS required(view_name)
          WHERE NOT EXISTS (SELECT FROM pg_class WHERE oid=to_regclass(view_name) AND relkind='v')
        )
    """).fetchone()[0]
    require(protected, "missing critical business structure")
    safe = db.execute("""
        SELECT NOT EXISTS (
          SELECT FROM pg_namespace WHERE has_schema_privilege('tf_runtime',oid,'CREATE')
        ) AND NOT EXISTS (
          SELECT FROM pg_class WHERE relnamespace IN ('tf'::regnamespace,'tf_release'::regnamespace)
            AND relkind='r' AND has_table_privilege('tf_runtime',oid,'TRUNCATE')
        ) AND NOT EXISTS (
          SELECT FROM pg_class WHERE relnamespace='tf'::regnamespace
            AND relname IN ('audit_event','approval_event','settlement_source','settlement_adjustment',
                            'request_account','request_successor','request_review_file')
            AND (has_any_column_privilege('tf_runtime',oid,'UPDATE')
                 OR has_table_privilege('tf_runtime',oid,'DELETE'))
        ) AND has_table_privilege('tf_runtime','tf.supplier_category','DELETE')
          AND has_table_privilege('tf_runtime','tf.request_account','SELECT')
          AND has_table_privilege('tf_runtime','tf.request_successor','SELECT')
          AND has_table_privilege('tf_runtime','tf.request_review_file','SELECT')
          AND has_column_privilege('tf_runtime','tf.supply_category','disabled_at','UPDATE')
          AND NOT has_column_privilege('tf_runtime','tf.supply_category','name','UPDATE')
          AND NOT has_table_privilege('tf_runtime','tf.supply_category','DELETE')
          AND NOT has_table_privilege('tf_runtime','tf.attachment','DELETE')
          AND NOT has_column_privilege('tf_runtime','tf.attachment','storage_key','UPDATE')
          AND NOT has_table_privilege('tf_runtime','tf.attachment_link','DELETE')
          AND NOT has_column_privilege('tf_runtime','tf.attachment_link','attachment_id','UPDATE')
          AND NOT has_table_privilege('tf_runtime','tf.party_account','DELETE')
          AND NOT has_column_privilege('tf_runtime','tf.party_account','number_encrypted','UPDATE')
          AND NOT has_table_privilege('tf_runtime','tf.settlement','DELETE')
          AND NOT has_column_privilege('tf_runtime','tf.settlement','result_cny','UPDATE')
          AND NOT has_table_privilege('tf_runtime','tf_release.history','INSERT,UPDATE,DELETE')
    """).fetchone()[0]
    require(safe, "unsafe runtime grants")
    accounts = db.execute("""
        SELECT (SELECT count(*)=4 FROM tf.app_role WHERE disabled_at IS NULL AND (code,name) IN
                (('owner','老板'),('finance','财务'),('purchase','采购'),('sales','业务员')))
          AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='tf'::regnamespace
            AND relname IN ('app_user','app_role','user_role','role_permission','login_credential')
            AND (has_any_column_privilege('tf_runtime',oid,'INSERT,UPDATE')
                 OR has_table_privilege('tf_runtime',oid,'DELETE')))
          AND has_table_privilege('tf_runtime','tf.login_credential','SELECT')
          AND has_table_privilege('tf_runtime','tf.login_session','INSERT')
          AND has_table_privilege('tf_runtime','tf.login_limit','INSERT')
          AND has_function_privilege('tf_runtime','tf.open_account(bytea,text,text,text,text)','EXECUTE')
          AND has_function_privilege('tf_runtime','tf.change_account(bytea,uuid,integer,text,text)','EXECUTE')
    """).fetchone()[0]
    require(accounts, "unexpected identity roles or runtime permissions")
    permissions = db.execute("""
        SELECT (SELECT count(*)=1 FROM tf.permission_version)
          AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='tf'::regnamespace
            AND relname IN ('permission_version','user_permission','document_grant','party_grant')
            AND (has_any_column_privilege('tf_runtime',oid,'INSERT,UPDATE')
                 OR has_table_privilege('tf_runtime',oid,'DELETE')))
          AND has_function_privilege('tf_runtime','tf.permits(uuid,text,uuid,uuid)','EXECUTE')
          AND has_function_privilege('tf_runtime','tf.payment_visible(uuid,uuid)','EXECUTE')
          AND has_function_privilege('tf_runtime','tf.payment_scope_visible(uuid,jsonb)','EXECUTE')
          AND has_function_privilege('tf_runtime',
              'tf.save_permission(bytea,integer,text,uuid,text,text,uuid[])','EXECUTE')
    """).fetchone()[0]
    require(permissions, "unsafe permission configuration")
    return len(expected) - len(actual)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["migrate", "verify", "check", "release"])
    action = parser.parse_args().action
    scripts = release()
    if action == "release":
        print("Database release manifest and migration checksums OK")
        return
    migrate = action == "migrate"
    db, env, role = connection(migrate, action == "check")
    with db:
        if not migrate:
            db.execute("SET TRANSACTION READ ONLY")
        verify_target(db, env, role)
        applied = apply(db, scripts, migrate)
    print(f"{env} {role} version={scripts[-1][0]} applied={applied}")


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        sys.exit(f"Refused: {error}")
    except (psycopg.Error, OSError, UnicodeError) as error:
        # Do not leak a DSN, business row, server error detail or SQL parameters.
        sys.exit(f"Database operation failed: {type(error).__name__} {getattr(error, 'sqlstate', '') or ''}")
