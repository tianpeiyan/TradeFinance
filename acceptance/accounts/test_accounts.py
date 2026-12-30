"""Run against the built site, real loopback service and a disposable PG16 cluster."""
import http.client
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "docs/database/v1/tests"))
from accept import (  # noqa: E402
    APP,
    MANAGE,
    connect,
    isolated_cluster,
    provision,
    require,
    restricted,
    run,
    wait_for,
)

SERVER = [sys.executable, "-B", "-m", "server"]
SUMMARY = os.getenv("GITHUB_STEP_SUMMARY")
OWNER = "director"


def report(text):
    print(text, flush=True)
    if SUMMARY:
        with open(SUMMARY, "a") as summary:
            print(text, file=summary)


def secret():
    return secrets.token_urlsafe(24)


def operator(password, *args):
    result = subprocess.run([*SERVER, *args], input=password + "\n", text=True,
                            capture_output=True, timeout=20, check=False)
    require(password not in result.stdout + result.stderr, "operator command exposed credentials")
    return result.returncode


class UnexpectedStatus(AssertionError):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def request(path, data=None, cookie="", expected=200, origin=None):
    target = os.environ["TF_ORIGIN"]
    client = http.client.HTTPConnection(target.removeprefix("http://"), timeout=15)
    try:
        headers = {"Cookie": cookie, "Origin": origin or target, "X-TradeFinance": "1",
                   "Content-Type": "application/json"}
        client.request("POST" if data is not None else "GET", "/api/" + path,
                       json.dumps(data) if data is not None else None, headers)
        response = client.getresponse()
        if response.status != expected:
            raise UnexpectedStatus(response.status, f"{path} expected {expected}, got {response.status}")
        require(response.getheader("Cache-Control") == "no-store", "cacheable response")
        raw = response.read()
        require(b"password_hash" not in raw and b"$argon2" not in raw, "credential leaked")
        header = response.getheader("Set-Cookie", "")
        if header:
            require("HttpOnly" in header and "SameSite=Strict" in header, "unsafe cookie")
        return json.loads(raw), header.split(";")[0]
    finally:
        client.close()


def login(name, password, status=200):
    cookie = request("login", {"login": name, "password": password}, expected=status)[1]
    require(bool(cookie) == (status == 200), "unexpected session state")
    return cookie


def create(manager, name, role):
    initial = secret()
    data = {"name": name, "login": name, "role": role, "password": initial}
    identity = request("people", data, manager, 201)[0]["id"]
    return identity, initial


def employee(manager, name, role):
    identity, initial = create(manager, name, role)
    first = login(name, initial)
    require(request("me", cookie=first)[0]["must_change"], "missing first-login requirement")
    final = secret()
    request("password", {"current": initial, "password": final}, first)
    request("me", cookie=first, expected=401)
    cookie = login(name, final)
    person = request("me", cookie=cookie)[0]
    require(person["id"] == identity and person["role"] == role and not person["must_change"],
            "wrong login or role")
    return person, final, cookie


def update(manager, person, action, status=200, **data):
    return request(f"people/{person['id']}/{action}", {"revision": person["revision"], **data}, manager, status)


@contextmanager
def serving():
    port = os.environ["TF_ORIGIN"].split(":")[-1]
    process = subprocess.Popen([*SERVER, "serve", "--port", port], stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, text=True)
    try:
        for _ in range(150):
            require(process.poll() is None, "service stopped during startup")
            try:
                request("me", expected=401)
                break
            except OSError:
                time.sleep(0.05)
        else:
            raise AssertionError("service startup timeout")
        yield
    finally:
        process.terminate()
        logs = process.communicate(timeout=8)[0]
        require(not re.search(r"(?i)session=|password|argon2|[A-Za-z0-9_-]{32,}", logs), "unsafe service log")


def concurrent(db, callbacks):
    # Force both real clients to wait in the database before releasing either.
    with ThreadPoolExecutor(2) as pool:
        db.execute("SELECT pg_advisory_lock(73001)")
        try:
            futures = [pool.submit(callback) for callback in callbacks]
            wait_for("SELECT count(*)>=2 FROM pg_locks WHERE locktype='advisory' AND objid=73001 AND NOT granted", db)
        finally:
            db.execute("SELECT pg_advisory_unlock(73001)")
    return [future.result() for future in futures]


def local_origin():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        os.environ["TF_ORIGIN"] = f"http://127.0.0.1:{sock.getsockname()[1]}"


class Accounts(unittest.TestCase):
    def setUp(self):
        name = "tf_stage_" + self._testMethodName
        local_origin()
        if self._testMethodName == "test_upgrade":
            base = Path(os.environ["TF_BASE_DATABASE"])
            provision(name, "staging", release=base)
            run(sys.executable, str(base / "manage.py"), "migrate")
        else:
            provision(name, "staging")
        self.db = self.enterContext(connect(name))
        self.owner_password = secret()
        if self._testMethodName == "test_startup":
            return
        run(*MANAGE, "migrate")
        if self._testMethodName != "test_initialization":
            self.assertEqual(operator(self.owner_password, "init-owner", OWNER, "负责人"), 0)
            self.service = self.enterContext(ExitStack())
            self.service.enter_context(serving())
            self.owner = login(OWNER, self.owner_password)

    def test_upgrade(self):
        restricted(self.db.info.dbname)
        person, password, session = employee(self.owner, "buyer", "purchase")
        update(self.owner, person, "role", role="sales")
        changed = request("me", cookie=session)[0]
        self.assertEqual((changed["id"], changed["role"]), (person["id"], "sales"))
        update(self.owner, changed, "disable")
        request("me", cookie=session, expected=401)
        login("buyer", password, 401)
        run(*MANAGE, "migrate")
        login("buyer", password, 401)
        self.assertEqual(len(request("people", cookie=self.owner)[0]), 2)

    def test_initialization(self):
        with serving():
            request("init-owner", {}, expected=404)
            request("people", expected=401)
            login(OWNER, self.owner_password, 401)
            with connect(self.db.info.dbname, APP) as db, self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("SELECT tf.open_account(NULL,'creator','首位','owner',NULL)")
            other = secret()
            results = concurrent(self.db, [
                lambda: operator(self.owner_password, "init-owner", OWNER, "负责人"),
                lambda: operator(other, "init-owner", "second", "负责人乙"),
            ])
            self.assertEqual(sorted(results), [0, 1])
            self.assertNotEqual(operator(secret(), "init-owner", "extra", "丙"), 0)
            manager = login(OWNER, self.owner_password) if results[0] == 0 else login("second", other)
            people = request("people", cookie=manager)[0]
            self.assertEqual(len(people), 1)
            update(manager, people[0], "disable", 409)
            update(manager, people[0], "role", 409, role="sales")
            self.assertEqual(request("people", cookie=manager)[0], people)
            self.assertEqual(self.db.execute("SELECT count(*) FROM tf.audit_event").fetchone(), (1,))

    def test_startup(self):
        def refused(reason, **env):
            result = subprocess.run([*SERVER, "serve"], env={**os.environ, **env},
                                    text=True, capture_output=True, check=False, timeout=8)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(reason, result.stderr)

        refused("missing TF_DB", TF_DB_HOST="")
        refused("name/environment mismatch", TF_DB_ENV="production")
        refused("migration missing")
        run(*MANAGE, "migrate")
        refused("TF_ORIGIN", TF_ORIGIN="")
        refused("TF_ORIGIN", TF_ORIGIN="http://external.invalid")
        for port in ("bad", "70000", "0", ""):
            with self.subTest(port=port):
                refused("TF_ORIGIN", TF_ORIGIN=f"https://example.invalid:{port}")
        self.db.execute("UPDATE tf_release.history SET checksum='unexpected' WHERE version='0002'")
        refused("unexpected version")

    def test_roles_and_impersonation(self):
        people = []
        for login_name, role in [("cashier", "finance"), ("buyer", "purchase"), ("sale-a", "sales"), ("sale-b", "sales")]:
            person, _, cookie = employee(self.owner, login_name, role)
            people.append(person)
            request("people", cookie=cookie, expected=403)
            request("people", {}, cookie, 403)
            update(cookie, person, "role", 403, role="owner")
            request("people/" + person["id"] + "/history", cookie=cookie, expected=403)
            request("password", {"current": secret(), "password": secret(), "actor_id": person["id"]}, cookie, 400)
            self.assertEqual(request("me", cookie=cookie)[0], person)
        self.assertEqual(len({p["id"] for p in people}), 4)
        update(self.owner, people[1], "disable", 400, actor_id=people[0]["id"])
        request("people", {"name": "重复", "login": "SALE-A", "role": "owner", "password": secret()}, self.owner, 409)
        request("people", {}, self.owner, 403, origin="https://other.invalid")
        request("login", {}, expected=403, origin="https://other.invalid")
        request("payments", {}, self.owner, 404)
        self.assertEqual(len(request("people", cookie=self.owner)[0]), 5)
        self.service.close()
        with serving():
            self.assertEqual(len(request("people", cookie=login(OWNER, self.owner_password))[0]), 5)
            self.assertEqual(request("me", cookie=cookie)[0], people[-1])

    def test_disable_audit_and_history(self):
        buyer, _, buyer_cookie = employee(self.owner, "buyer", "purchase")
        person, password, first = employee(self.owner, "sally", "sales")
        second = login("sally", password)
        self.assertTrue(first != second)
        with connect(self.db.info.dbname, APP) as db, db.transaction():
            receipt = db.execute("""
                INSERT INTO tf.document(kind,number,biz_date,status,created_by)
                VALUES('receipt','ARCHIVE',current_date,'posted',%s) RETURNING id
            """, (person["id"],)).fetchone()[0]
            db.execute("""
                INSERT INTO tf.cash_entry(id,kind,currency,rate,principal,party_name,unknown_reason)
                VALUES(%s,'receipt','CNY',1,1250.50,'来款','待认领')
            """, (receipt,))
        existing = self.db.execute("SELECT * FROM tf.audit_event ORDER BY id").fetchall()
        update(self.owner, buyer, "role", role="finance")
        self.assertEqual(request("me", cookie=buyer_cookie)[0]["role"], "finance")
        update(self.owner, buyer, "role", 409, role="owner")
        update(self.owner, person, "disable")
        for cookie in (first, second):
            request("me", cookie=cookie, expected=401)
        login("sally", password, 401)
        gone = next(p for p in request("people", cookie=self.owner)[0] if p["id"] == person["id"])
        update(self.owner, gone, "enable")
        for cookie in (first, second):
            request("me", cookie=cookie, expected=401)
        self.assertEqual(request("me", cookie=login("sally", password))[0]["id"], person["id"])
        manager = request("me", cookie=self.owner)[0]
        for target, op in [(buyer, "role"), (person, "disable")]:
            history = request("people/" + target["id"] + "/history", cookie=self.owner)[0]
            event = next(row for row in history if row["action"] == "account." + op)
            self.assertEqual((event["actor_id"], event["entity_id"]), (manager["id"], target["id"]))
            self.assertTrue(event["occurred_at"])
            if op == "role":
                self.assertEqual((event["before_state"]["role"], event["after_state"]["role"]), ("purchase", "finance"))
            else:
                self.assertIsNone(event["before_state"]["disabled_at"])
                self.assertTrue(event["after_state"]["disabled_at"])
        self.assertEqual(self.db.execute("SELECT * FROM tf.audit_event WHERE id=ANY(%s) ORDER BY id",
                                         ([r[0] for r in existing],)).fetchall(), existing)
        self.assertEqual(self.db.execute("SELECT created_by::text FROM tf.document WHERE id=%s",
                                         (receipt,)).fetchone(), (person["id"],))
        events = str(self.db.execute("SELECT * FROM tf.audit_event").fetchall())
        for sensitive in [password, self.owner_password, self.owner.split("=")[1], "$argon2"]:
            self.assertFalse(sensitive in events, "sensitive audit information")

    def test_interrupted_audit(self):
        person, _, session = employee(self.owner, "employee", "sales")
        before = self.db.execute("SELECT * FROM tf.audit_event ORDER BY id").fetchall()
        self.db.execute("""
            CREATE FUNCTION tf_control.stop_audit() RETURNS trigger
            LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt'; END$$;
            CREATE TRIGGER fail_audit AFTER INSERT ON tf.audit_event
            FOR EACH ROW EXECUTE FUNCTION tf_control.stop_audit()
        """)
        update(self.owner, person, "disable", 503)
        update(self.owner, person, "role", 503, role="owner")
        self.assertEqual(request("me", cookie=session)[0], person)
        self.assertEqual(self.db.execute("SELECT * FROM tf.audit_event ORDER BY id").fetchall(), before)

    def test_last_owner_concurrent(self):
        me = request("me", cookie=self.owner)[0]
        identity, initial = create(self.owner, "partner", "owner")
        session = login("partner", initial)
        request("people", cookie=session, expected=403)
        update(self.owner, me, "disable", 409)
        password = secret()
        request("password", {"current": initial, "password": password}, session)
        other = login("partner", password)
        peer = request("me", cookie=other)[0]
        self.assertEqual(peer["id"], identity)

        def demote(cookie, person):
            try:
                update(cookie, person, "role", role="finance")
                return True
            except UnexpectedStatus as error:
                self.assertEqual(error.status, 409)
                return False

        results = concurrent(self.db, [lambda: demote(self.owner, me), lambda: demote(other, peer)])
        self.assertEqual(sum(results), 1)
        for cookie, demoted in zip((self.owner, other), results, strict=True):
            request("people", cookie=cookie, expected=403 if demoted else 200)

    def test_rate_and_recovery(self):
        person, password, old = employee(self.owner, "salesman", "sales")
        for _ in range(5):
            login("SALESMAN", secret(), 401)
        login("salesman", password, 429)
        self.db.execute("UPDATE tf.login_limit SET started_at=now()-interval '11 minutes'")
        other = login("salesman", password)
        initial = secret()
        update(self.owner, person, "reset", password=initial)
        for cookie in [old, other]:
            request("me", cookie=cookie, expected=401)
        login("salesman", password, 401)
        first = login("salesman", initial)
        request("password", {"current": initial, "password": initial}, first, 400)
        request("password", {"current": initial, "password": "short"}, first, 400)
        self.db.execute("UPDATE tf.login_credential SET temporary_until=now()-interval '1 second' WHERE user_id=%s",
                        (person["id"],))
        request("me", cookie=first, expected=401)
        login("salesman", initial, 401)
        temporary = secret()
        current = request("people", cookie=self.owner)[0]
        update(self.owner, next(p for p in current if p["id"] == person["id"]), "reset", password=temporary)
        fresh = secret()
        request("password", {"current": temporary, "password": fresh}, login("salesman", temporary))
        self.assertEqual(request("me", cookie=login("salesman", fresh))[0]["id"], person["id"])
        self.assertNotEqual(operator(secret(), "recover-owner", "salesman"), 0)
        new_password = secret()
        self.assertEqual(operator(new_password, "recover-owner", OWNER), 0)
        request("me", cookie=self.owner, expected=401)
        login(OWNER, self.owner_password, 401)
        login(OWNER, new_password)

    def test_restored_session_is_not_revived(self):
        # Even an older full backup with a then-valid session cannot authorize
        # the same browser after restore into a separate recovery database.
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "before.dump"
            run("pg_dump", "-U", "tf_migrator", "-d", self.db.info.dbname, "-Fc",
                "-n", "tf", "-n", "tf_release", "-f", archive)
            request("logout", {}, self.owner)
            request("me", cookie=self.owner, expected=401)
            self.service.close()
            provision("tf_stage_recovered", "staging")
            run("pg_restore", "-U", "tf_migrator", "-d", "tf_stage_recovered", "--no-owner",
                "--single-transaction", "--exit-on-error", archive)
        with serving():
            request("me", cookie=self.owner, expected=401)
            session = login(OWNER, self.owner_password)
            self.assertEqual(len(request("people", cookie=session)[0]), 1)

    def test_revocation_and_expiry(self):
        request("logout", {}, self.owner)
        request("people", cookie=self.owner, expected=401)
        session = login(OWNER, self.owner_password)
        self.db.execute("UPDATE tf.login_session SET expires_at=now()-interval '1 second'")
        request("me", cookie=session, expected=401)
        a, b = login(OWNER, self.owner_password), login(OWNER, self.owner_password)
        request("password", {"current": secret(), "password": secret()}, a, 400)
        request("password", {"current": self.owner_password, "password": secret()}, a)
        request("people", cookie=a, expected=401)
        request("people", cookie=b, expected=401)


def browser():
    local_origin()
    provision("tf_stage_browser", "staging")
    run(*MANAGE, "migrate")
    password = secret()
    require(operator(password, "init-owner", OWNER, "负责人") == 0, "browser owner initialization")
    with serving():
        result = subprocess.run(["node", "--test-reporter=tap", "acceptance/accounts/browser.mjs"],
                                input=password, text=True, capture_output=True, timeout=100, check=False)
        require(password not in result.stdout + result.stderr, "credential exposed in browser output")
        # Never echo generated inputs from a failed locator call or an HTTP header.
        print(re.sub(r"[A-Za-z0-9_-]{32,}", "[redacted]", result.stdout + result.stderr), flush=True)
        require(result.returncode == 0, "browser failed")
        counts = dict(re.findall(r"^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$", result.stdout, re.M))
        require(int(counts["tests"]) > 0 and counts["pass"] == counts["tests"]
                and all(counts[key] == "0" for key in ("fail", "cancelled", "skipped", "todo")), "missing browser tests")
        report(f"Release + Chromium · {counts['pass']}/{counts['tests']} passed")


if __name__ == "__main__":
    require("TF_BASE_DATABASE" in os.environ, "provide the accepted baseline in TF_BASE_DATABASE")
    with isolated_cluster():
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(Accounts)
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        require(result.wasSuccessful() and not result.skipped and result.testsRun > 0, "service suite incomplete")
        report(f"Accounts · {result.testsRun}/{result.testsRun} passed")
        browser()
