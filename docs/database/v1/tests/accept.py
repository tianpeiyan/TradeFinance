"""Database acceptance. Always create a private, disposable PostgreSQL cluster."""
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path

import psycopg
from psycopg import sql

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[3]
DB = ROOT / "database"
ADMIN = "tf_ci_admin"
APP = "tf_runtime"
OWNER = "tf_migrator"
MANAGE = [sys.executable, str(DB / "manage.py")]


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def connect(name, user=ADMIN):
    return psycopg.connect(dbname=name, user=user, autocommit=True)


def psql(name, user, *args):
    run("psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", name, *args)


def provision(name, environment="ci", release=DB):
    run("createdb", "-U", ADMIN, "-T", "template0", name)
    psql(name, ADMIN, "-v", f"environment={environment}", "-f", release / "provision.sql")
    os.environ.update(TF_DB_NAME=name, TF_DB_ENV=environment)


def refuse(action, expected, program=MANAGE):
    result = subprocess.run([*program, action], check=False, text=True, capture_output=True)
    require(result.returncode != 0 and expected in result.stderr,
            f"expected {expected}: {result.stderr}")


def wait_for(query, db):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if db.execute(query).fetchone()[0]:
            return
        time.sleep(0.025)
    raise AssertionError("expected lock wait was not observed")


def history(db):
    return db.execute("SELECT version, checksum, installed_at FROM tf_release.history ORDER BY version").fetchall()


def schema(db):
    return db.execute("""
        SELECT c.relname, c.relkind, a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull
        FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
        WHERE c.relnamespace='tf'::regnamespace AND c.relkind IN ('r','p','v')
          AND a.attnum>0 AND NOT a.attisdropped
        ORDER BY c.relname,a.attname
    """).fetchall()


def rerun(db):
    installed = history(db)
    output = subprocess.check_output([*MANAGE, "migrate"], text=True)
    require("applied=0" in output.split() and history(db) == installed, "migration was not idempotent")


def migration_tests(temp, expected):
    refuse("check", "missing TF_DB")
    rogue = temp / "release"
    shutil.copytree(DB, rogue)
    program = [sys.executable, str(rogue / "manage.py")]
    seed = rogue / "init-test.sql"
    seed.write_text("SELECT 1;")
    for action in ("release", "migrate", "check"):
        refuse(action, "unexpected file", program)
    seed.unlink()
    (rogue / "migrations/0001/10_core.sql").write_text("SELECT 1;")
    refuse("release", "checksum mismatch", program)
    run(*MANAGE, "release")

    name = "tf_stage_gate"
    provision(name, "staging")
    refuse("check", "migration missing")
    with connect(name) as admin:
        # Only this cluster has event triggers. Abort after the first business tables.
        admin.execute("""
            CREATE FUNCTION tf_control.interrupt() RETURNS event_trigger
            LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'stop at first view'; END$$;
            CREATE EVENT TRIGGER interrupt_ddl ON ddl_command_end
              WHEN TAG IN ('CREATE VIEW') EXECUTE FUNCTION tf_control.interrupt();
        """)
        refuse("migrate", "P0001")
        require(admin.execute("""
            SELECT to_regnamespace('tf') IS NULL AND to_regnamespace('tf_release') IS NULL
        """).fetchone()[0], "failed migration left partial schema/history")
        admin.execute("DROP EVENT TRIGGER interrupt_ddl")
        print("Injected failure at CREATE VIEW rolled back schema and history.")

        # Hold the first process inside DDL, then observe the second waiting on its advisory lock.
        admin.execute("""
            CREATE FUNCTION tf_control.pause() RETURNS event_trigger
            LANGUAGE plpgsql AS $$BEGIN PERFORM pg_advisory_xact_lock(670017); END$$;
            CREATE EVENT TRIGGER pause_ddl ON ddl_command_start
              WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION tf_control.pause();
            SELECT pg_advisory_lock(670017)
        """)
        first = subprocess.Popen([*MANAGE, "migrate"], stdout=subprocess.PIPE, text=True)
        wait_for("SELECT EXISTS (SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid)))", admin)
        second = subprocess.Popen([*MANAGE, "migrate"], stdout=subprocess.PIPE, text=True)
        wait_for("""SELECT EXISTS (SELECT FROM pg_locks l
                      WHERE locktype='advisory' AND NOT granted AND objid=670016
                        AND cardinality(pg_blocking_pids(pid))>0)""", admin)
        admin.execute("SELECT pg_advisory_unlock(670017)")
        for process, count in [(first, len(expected)), (second, 0)]:
            output = process.communicate(timeout=40)[0]
            require(process.returncode == 0 and f"applied={count}" in output.split(), output)
        admin.execute("DROP EVENT TRIGGER pause_ddl")
        print("Two migration processes serialized. Applied once, second skipped.")
        rerun(admin)
        run(*MANAGE, "check")
        # Empty books exclude identities and business data, not system configuration.
        for table in ("app_user", "party", "document", "cash_entry", "settlement", "attachment", "audit_event"):
            require(not admin.execute(sql.SQL("SELECT EXISTS (SELECT FROM tf.{})").format(
                sql.Identifier(table))).fetchone()[0], f"unexpected initialization: {table}")
        require([row[:2] for row in history(admin)] == expected, "migration history differs from release")
        require(admin.execute("SELECT code,name FROM tf.app_role ORDER BY code").fetchall() ==
                [('finance', '财务'), ('owner', '老板'), ('purchase', '采购'), ('sales', '业务员')],
                "unexpected role definitions")
        for table in ("login_credential", "login_session", "login_limit", "user_role", "role_permission"):
            require(not admin.execute(sql.SQL("SELECT FROM tf.{}").format(sql.Identifier(table))).fetchall(),
                    f"unexpected identity data: {table}")
        fresh = schema(admin)
        admin.execute("GRANT INSERT ON tf.document_grant TO tf_runtime")
        refuse("check", "unsafe permission configuration")
        admin.execute("REVOKE INSERT ON tf.document_grant FROM tf_runtime")
        admin.execute("GRANT INSERT ON tf.user_role TO tf_runtime")
        refuse("check", "unexpected identity roles")
        admin.execute("REVOKE INSERT ON tf.user_role FROM tf_runtime")
        admin.execute("ALTER TABLE tf.payment_match DISABLE TRIGGER cash_match")
        refuse("check", "missing critical business structure")
        admin.execute("ALTER TABLE tf.payment_match ENABLE TRIGGER cash_match")
        admin.execute("GRANT UPDATE ON tf.audit_event TO tf_runtime")
        refuse("check", "unsafe runtime grants")
        admin.execute("REVOKE UPDATE ON tf.audit_event FROM tf_runtime")
        admin.execute("UPDATE tf_release.history SET checksum='bad'")
        for action in ("migrate", "check"):
            refuse(action, "unexpected version or checksum")
        admin.execute("DELETE FROM tf_release.history")
        refuse("check", "migration incomplete")
        admin.execute("ALTER TABLE tf_control.target DROP CONSTRAINT environment_prefix")
        admin.execute("UPDATE tf_control.target SET environment='ci'")
        refuse("check", "unexpected database")
    print("Release, startup, target, version, checksum and empty initialization checks passed.")
    return fresh


def upgrade_test(base, expected, fresh):
    # Install the trusted base as shipped, including its own manifest and provisioning.
    name = "tf_ci_upgrade"
    provision(name, release=base)
    run(sys.executable, str(base / "manage.py"), "migrate")
    psql(name, ADMIN, "-f", TESTS / "helpers.sql")
    with connect(name, APP) as db, db.transaction():
        actor = db.execute("""
            SELECT tf_test.actor(gen_random_uuid(),'upgrade','验收','upgrade')
        """).fetchone()[0]
        receipt = db.execute("""
            INSERT INTO tf.document(kind,number,biz_date,status,created_by)
            VALUES ('receipt','UPGRADE',current_date,'posted',%s) RETURNING id
        """, (actor,)).fetchone()[0]
        db.execute("""
            INSERT INTO tf.cash_entry(id,kind,currency,rate,principal,party_name,unknown_reason)
            VALUES (%s,'receipt','CNY',1,1250.50,'合成来款','待认领')
        """, (receipt,))
    with connect(name) as admin:
        old = history(admin)
        require(old and [row[:2] for row in old] == expected[:len(old)], "published migration rewritten")
        if old[-1][0] == "0004":
            admin.execute("""
                CREATE FUNCTION tf_control.stop_files() RETURNS event_trigger
                LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt upgrade'; END$$;
                CREATE EVENT TRIGGER stop_files ON ddl_command_end
                  WHEN TAG IN ('CREATE INDEX') EXECUTE FUNCTION tf_control.stop_files()
            """)
            refuse("migrate", "P0001")
            require(history(admin) == old and admin.execute("""
                SELECT NOT EXISTS (SELECT FROM tf.permission_action WHERE action_key='license.download')
                   AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='tf.attachment_link'::regclass
                                   AND tgname='link_ready')
            """).fetchone()[0], "interrupted attachment migration left grants or triggers")
            admin.execute("DROP EVENT TRIGGER stop_files")
            print("0004 → 0005 rolled back after attachment permissions and triggers, retrying.")
        if old[-1][0] == "0003":
            with connect(name, APP) as db, db.transaction():
                supplier = db.execute("""
                    INSERT INTO tf.party(kind,code,name,owner_id,created_by)
                    VALUES('supplier','V01','原供应商',%s,%s) RETURNING id
                """, (actor, actor)).fetchone()[0]
                category = db.execute("""
                    INSERT INTO tf.supply_category(name,created_by) VALUES('配件',%s) RETURNING id
                """, (actor,)).fetchone()[0]
                db.execute("INSERT INTO tf.supplier_category(party_id,category_id) VALUES(%s,%s)", (supplier, category))
                account = db.execute("""
                    INSERT INTO tf.party_account(party_id,account_type,holder,number_encrypted,key_ref,last_four,
                                                 is_default,created_by)
                    VALUES(%s,'corporate','原供应商',decode('abcd','hex'),'test','1234',true,%s) RETURNING id
                """, (supplier, actor)).fetchone()[0]
            admin.execute("""
                CREATE FUNCTION tf_control.stop_parties() RETURNS event_trigger
                LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt upgrade'; END$$;
                CREATE EVENT TRIGGER stop_parties ON ddl_command_end
                  WHEN TAG IN ('CREATE TRIGGER') EXECUTE FUNCTION tf_control.stop_parties()
            """)
            refuse("migrate", "P0001")
            require(history(admin) == old and admin.execute("""
                SELECT NOT has_table_privilege('tf_runtime','tf.supplier_category','DELETE')
                  AND NOT has_column_privilege('tf_runtime','tf.supply_category','disabled_at','UPDATE')
                  AND NOT EXISTS (SELECT FROM tf.permission_action WHERE action_key='bank.read')
            """).fetchone()[0], "party migration leaked privileges after rollback")
            admin.execute("DROP EVENT TRIGGER stop_parties")
            print("0003 → 0004 interrupted after grants and permission changes. Rollback confirmed, retrying.")
        if old[-1][0] == "0002":
            with connect(name, APP) as db, db.transaction():
                customer = db.execute("""
                    INSERT INTO tf.party(kind,code,name,owner_id,created_by)
                    VALUES('customer','OLD','原客户',%s,%s) RETURNING id
                """, (actor, actor)).fetchone()[0]
                db.execute("INSERT INTO tf.party_grant(party_id,user_id,granted_by) VALUES(%s,%s,%s)",
                           (customer, actor, actor))
                db.execute("INSERT INTO tf.document_grant(document_id,user_id,granted_by) VALUES(%s,%s,%s)",
                           (receipt, actor, actor))
            admin.execute("""
                CREATE FUNCTION tf_control.stop_permissions() RETURNS event_trigger
                LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt upgrade'; END$$;
                CREATE EVENT TRIGGER stop_permissions ON ddl_command_end
                  WHEN TAG IN ('CREATE VIEW') EXECUTE FUNCTION tf_control.stop_permissions()
            """)
            refuse("migrate", "P0001")
            require(history(admin) == old and admin.execute("""
                SELECT to_regclass('tf.permission_action') IS NULL
                  AND has_table_privilege('tf_runtime','tf.document_grant','INSERT')
                  AND has_table_privilege('tf_runtime','tf.party_grant','INSERT')
                  AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='tf.party_grant'::regclass
                                  AND attname='action_key')
            """).fetchone()[0], "permission migration left partial schema or privileges")
            admin.execute("DROP EVENT TRIGGER stop_permissions")
        if old[-1][0] == "0001":
            with connect(name, APP) as db, db.transaction():
                role = db.execute("""
                    INSERT INTO tf.app_role(code,name) VALUES ('legacy','原岗位') RETURNING id
                """).fetchone()[0]
                db.execute("INSERT INTO tf.user_role(user_id,role_id,assigned_by) VALUES (%s,%s,%s)",
                           (actor, role, actor))
                db.execute("INSERT INTO tf.role_permission VALUES(%s,'sale.read','own')", (role,))
                event = db.execute("""
                    INSERT INTO tf.audit_event(actor_id,operation_id,action,entity_type,entity_id,after_state)
                    VALUES (%s,gen_random_uuid(),'legacy','app_user',%s,'{}') RETURNING *
                """, (actor, actor)).fetchone()
            admin.execute("""
                CREATE FUNCTION tf_control.stop_upgrade() RETURNS event_trigger
                LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt upgrade'; END$$;
                CREATE EVENT TRIGGER stop_upgrade ON ddl_command_end
                  WHEN TAG IN ('CREATE VIEW') EXECUTE FUNCTION tf_control.stop_upgrade()
            """)
            refuse("migrate", "P0001")
            require(history(admin) == old and admin.execute("""
                SELECT to_regclass('tf.login_credential') IS NULL
                  AND has_table_privilege('tf_runtime','tf.app_user','INSERT')
                  AND (SELECT count(*) FROM tf.app_role)=1
            """).fetchone()[0], "interrupted account upgrade left schema, roles or grants")
            admin.execute("DROP EVENT TRIGGER stop_upgrade")
        run(*MANAGE, "migrate")
        run(*MANAGE, "verify")
        rerun(admin)
        installed = history(admin)
        require(installed[:len(old)] == old and [row[:2] for row in installed] == expected,
                "upgrade did not append to existing history")
        require(schema(admin) == fresh, "upgrade and fresh install have different columns")
    with connect(name, APP) as db:
        require(db.execute("""
            SELECT c.entry_id,d.created_by,c.income_cny FROM tf.v_company_cash c
            JOIN tf.document d ON d.id=c.entry_id
        """).fetchall() == [(receipt, actor, Decimal("1250.50"))], "historical receipt changed")
        require(db.execute("""
            SELECT id,login,identity_provider,identity_subject FROM tf.app_user
        """).fetchall() == [(actor, 'upgrade', 'test', 'upgrade')], "operator changed")
        require(not db.execute("SELECT FROM tf.account_directory").fetchall(), "legacy identity can log in")
        if old[-1][0] == "0003":
            require(db.execute("""
                SELECT p.id,p.owner_id,p.code,c.category_id,a.id,a.key_ref,a.number_encrypted,a.last_four,a.is_default
                FROM tf.party p JOIN tf.supplier_category c ON p.id=c.party_id
                JOIN tf.party_account a ON p.id=a.party_id
            """).fetchall() == [(supplier, actor, 'V01', category, account, 'test', bytes.fromhex('abcd'), '1234', True)],
                    "supplier, categories or existing bank details changed")
            require(not db.execute("SELECT FROM tf.permission_rule").fetchall(), "implicit party grants")
            db.execute("DELETE FROM tf.supplier_category WHERE party_id=%s", (supplier,))
            db.execute("UPDATE tf.supply_category SET disabled_at=now() WHERE id=%s", (category,))
            for statement in ("DELETE FROM tf.party_account", "DELETE FROM tf.supply_category",
                              "UPDATE tf.party_account SET last_four='4321'", "UPDATE tf.supply_category SET name='x'"):
                try:
                    db.execute(statement)
                except psycopg.errors.InsufficientPrivilege:
                    continue
                raise AssertionError(f"unsafe party privilege: {statement}")
        if old[-1][0] == "0002":
            require(db.execute("""
                SELECT p.party_id,d.document_id,p.user_id,p.granted_by,d.granted_by,p.action_key,d.action_key
                FROM tf.party_grant p JOIN tf.document_grant d USING(user_id)
            """).fetchall() == [(customer, receipt, actor, actor, actor, 'legacy', 'legacy')],
                    "legacy grants were altered or assigned a new action")
            require(not db.execute("SELECT FROM tf.permission_rule").fetchall(), "implicit permission after upgrade")
        if old[-1][0] == "0001":
            require(db.execute("""
                SELECT r.id,r.code,ur.user_id,ur.assigned_by,p.action_key,p.scope
                FROM tf.app_role r JOIN tf.user_role ur ON ur.role_id=r.id
                JOIN tf.role_permission p ON p.role_id=r.id
            """).fetchall() == [(role, 'legacy', actor, actor, 'sale.read', 'own')], "legacy assignment changed")
            require(db.execute("SELECT * FROM tf.audit_event").fetchall() == [event], "old audit changed")
    restricted(name)
    print(f"Verified upgrade {old[-1][0]} -> {expected[-1][0]}, preserving receipt and operator.")


def business_tests():
    name = "tf_ci_business"
    provision(name)
    refuse("check", "startup refuses test")
    os.environ["TF_DB_ENV"] = "production"
    refuse("migrate", "name/environment mismatch")
    os.environ["TF_DB_ENV"] = "ci"
    run(*MANAGE, "migrate")
    run(*MANAGE, "verify")
    psql(name, ADMIN, "-f", TESTS / "helpers.sql")
    for suite in ("shipping", "receipts", "payments", "review", "correction"):
        psql(name, APP, "-f", TESTS / f"{suite}.sql")
        print(f"{APP}: {suite} passed")
    os.environ["TF_TEST_DSN"] = f"dbname={name} user={APP}"
    run(sys.executable, TESTS / "concurrency.py")


def snapshot(name):
    # Full backup comparison must not require broadening application permissions.
    with connect(name, OWNER) as db:
        counts = {}
        rows = {}
        for table, in db.execute("SELECT tablename FROM pg_tables WHERE schemaname='tf' ORDER BY tablename"):
            rows[table] = db.execute(sql.SQL(
                "SELECT to_jsonb(t)::text FROM tf.{} t ORDER BY 1").format(sql.Identifier(table))).fetchall()
            counts[table] = len(rows[table])
        require(counts["settlement"] == 4 and counts["settlement_source"] == 7
                and counts["settlement_adjustment"] == 1, "incomplete committed dataset")
    with connect(name, APP) as db:
        db.execute("SET search_path=tf,pg_catalog")
        summary = db.execute("""
            SELECT v.version_no,v.result_cny,v.adjustment_cny,count(*)
            FROM settlement v JOIN settlement_source x ON x.settlement_id=v.id
            JOIN cash_share s ON s.id=x.share_id JOIN cash_entry e ON e.id=s.entry_id
            WHERE v.sealed_at IS NOT NULL AND e.id=(x.basis->>'entry_id')::uuid
              AND x.original_amount=s.share_amount AND x.amount_cny=s.share_cny
            GROUP BY v.id ORDER BY v.version_no
        """).fetchall()
        require(summary == [(1, 2500, 0, 1), (2, 2000, 0, 1), (3, 2200, 0, 1),
                            (4, Decimal("1869.84"), -10, 4)], "invalid versions or sources")
        require(db.execute("""
            SELECT count(*) FROM settlement_adjustment a JOIN settlement v ON v.id=a.settlement_id
            WHERE v.version_no=4 AND v.sealed_at IS NOT NULL AND a.delta_cny=v.adjustment_cny
        """).fetchone() == (1,), "missing linked adjustment")
        totals = db.execute("""
            SELECT currency,sum(principal),sum(income_cny),sum(expense_cny)
            FROM v_company_cash GROUP BY currency ORDER BY currency
        """).fetchall()
        require(totals == [("CNY", 3030, 2530, 500), ("USD", Decimal("0.05"), 0, Decimal("0.38"))],
                "currency mismatch")
        require(db.execute("""
            SELECT count(*) FROM pg_constraint
            WHERE connamespace='tf'::regnamespace AND NOT convalidated
        """).fetchone() == (0,), "unvalidated constraints")
        print(f"{name}: {sum(counts.values())} rows, 4 sealed, 7 sources, 1 adjustment. "
              "CNY in 2530/out 500, USD 0.05 out = CNY 0.38, V4 1869.84.")
        return rows, summary, totals


def restricted(name):
    with connect(name, APP) as db:
        db.execute("SET search_path=tf,pg_catalog")
        require(db.execute("SELECT current_user,session_user").fetchone() == (APP, APP), "wrong role")
        for query in (
            "CREATE TABLE tf.illegal(i int)", "CREATE TABLE public.illegal(i int)",
            "CREATE TEMP TABLE illegal(i int)", "CREATE SCHEMA illegal", "SET ROLE tf_migrator",
            "ALTER TABLE tf.document DISABLE TRIGGER ALL", "TRUNCATE tf.audit_event",
            "UPDATE audit_event SET reason='x'", "DELETE FROM audit_event",
            "UPDATE settlement SET result_cny=0", "DELETE FROM settlement",
            "UPDATE settlement_source SET included_cny=0", "DELETE FROM settlement_adjustment",
            "UPDATE number_counter SET last_value=1", "DELETE FROM tf_release.history",
            "INSERT INTO app_user DEFAULT VALUES", "UPDATE app_user SET disabled_at=now()",
            "INSERT INTO app_role DEFAULT VALUES", "INSERT INTO user_role DEFAULT VALUES",
            "DELETE FROM user_role", "INSERT INTO role_permission DEFAULT VALUES",
            "UPDATE login_credential SET revision=1", "INSERT INTO login_credential DEFAULT VALUES",
            "UPDATE tf_control.target SET environment='production'",
        ):
            try:
                db.execute(query)
            except psycopg.errors.InsufficientPrivilege:
                continue
            raise AssertionError(f"unexpected permission: {query}")


def recovery_test(temp):
    source, target = "tf_ci_backup", "tf_ci_restored"
    provision(source)
    run(*MANAGE, "migrate")
    psql(source, ADMIN, "-f", TESTS / "helpers.sql")
    psql(source, APP, "-f", TESTS / "settlement.sql")
    restricted(source)
    before = snapshot(source)
    archive = temp / "db.dump"
    run("pg_dump", "-U", OWNER, "-d", source, "-Fc", "-n", "tf", "-n", "tf_release",
        "--exclude-table-data=tf.login_session", "-f", archive)
    provision(target)
    run("pg_restore", "-U", OWNER, "-d", target, "--no-owner", "--single-transaction",
        "--exit-on-error", archive)
    run(*MANAGE, "verify")
    restricted(target)
    require(snapshot(target) == before, "restored business rows differ from backup")
    print("Restricted DML, amount selection, privileges and isolated restore passed.")


@contextmanager
def isolated_cluster():
    require(subprocess.check_output(["initdb", "--version"], text=True).split()[2].startswith("16."),
            "use PostgreSQL 16 tools")
    for key in list(os.environ):
        if key.startswith(("PG", "TF_DB_", "TF_TEST_")):
            del os.environ[key]
    with tempfile.TemporaryDirectory(prefix="tf67-", dir="/tmp") as directory:
        temp = Path(directory)
        data = temp / "cluster"
        os.environ.update(PGHOST=directory, PGPORT="5432", TF_DB_HOST=directory, TF_DB_PORT="5432")
        run("initdb", "-D", data, "-U", ADMIN, "--no-locale", "-E", "UTF8",
            "--auth-local=trust", "--auth-host=reject", stdout=subprocess.DEVNULL)
        run("pg_ctl", "-D", data, "-l", temp / "server.log", "-o",
            f"-c listen_addresses='' -c unix_socket_directories={directory}", "-w", "start")
        try:
            with connect("postgres") as db:
                db.execute("CREATE ROLE tf_migrator LOGIN; CREATE ROLE tf_runtime LOGIN")
            yield temp
        finally:
            run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


def main():
    with isolated_cluster() as temp:
        expected = [(v, digest) for v, digest, _ in runpy.run_path(MANAGE[1])["VERSIONS"]]
        fresh = migration_tests(temp, expected)
        if "TF_BASE_DATABASE" in os.environ:
            upgrade_test(Path(os.environ["TF_BASE_DATABASE"]), expected, fresh)
        else:
            print("No TF_BASE_DATABASE supplied. Published-base upgrade not tested.")
        business_tests()
        recovery_test(temp)


if __name__ == "__main__":
    main()
