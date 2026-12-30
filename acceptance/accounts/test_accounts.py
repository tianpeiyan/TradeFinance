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
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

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

    def test_owner_alone(self):
        boss, = request("people", cookie=self.owner)[0]
        customer = request("customers", {"code": "C01", "name": "海湾", "contact": "林",
                                         "owner": boss["id"], "key": str(uuid4())}, self.owner, 201)[0]
        sale = request("sales", {"customer": customer["id"], "date": "2026-10-01", "currency": "CNY",
                                 "rate": "1", "amount": "1234.56", "description": "配件",
                                 "owner": boss["id"], "key": str(uuid4())}, self.owner, 201)[0]
        self.assertEqual(request("customers", cookie=self.owner)[0]["rows"][0]["contact"], "林")
        draft = request("sales/" + sale["id"], cookie=self.owner)[0]
        self.assertEqual((draft["owner_id"], draft["customer_name"], draft["amount"], draft["status"]),
                         (boss["id"], "海湾", "1234.56", "draft"))
        settings = request("permissions", cookie=self.owner)[0]
        self.assertEqual((settings["people"], settings["rules"]), ([], []))

    def test_restricted_grants(self):
        actor = request("me", cookie=self.owner)[0]["id"]
        with connect(self.db.info.dbname, APP) as db, db.transaction():
            party = db.execute("""
                INSERT INTO tf.party(kind,code,name,owner_id,created_by)
                VALUES('customer','C01','客户',%s,%s) RETURNING id
            """, (actor, actor)).fetchone()[0]
            doc = db.execute("""
                INSERT INTO tf.document(kind,number,biz_date,status,created_by)
                VALUES('sale','S01',current_date,'draft',%s) RETURNING id
            """, (actor,)).fetchone()[0]
            db.execute("""
                INSERT INTO tf.sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
                VALUES(%s,%s,'客户','CNY',1,100,%s)
            """, (doc, party, actor))
            for relation, target in [("party", party), ("document", doc)]:
                with self.subTest(relation=relation), self.assertRaises(psycopg.errors.InsufficientPrivilege), db.transaction():
                    db.execute(f"INSERT INTO tf.{relation}_grant({relation}_id,user_id,granted_by) VALUES(%s,%s,%s)",
                               (target, actor, actor))

    def rule(self, subject, action, scope, *objects, status=200, settings=None, actor=None):
        settings = settings or request("permissions", cookie=self.owner)[0]
        if isinstance(subject, str):
            kind, target = "role", next(row["id"] for row in settings["roles"] if row["code"] == subject)
        else:
            kind, target = "person", subject["id"]
        return request("permissions", {
            "kind": kind, "target": target, "action": action, "scope": scope, "objects": list(objects),
            "revision": settings["revision"],
        }, actor or self.owner, status)[0]

    def client(self, person, code):
        return request("customers", {"code": code, "name": "客户" + code, "contact": "联系人" + code,
                                     "key": str(uuid4()), "owner": person["id"]}, self.owner, 201)[0]["id"]

    def draft(self, customer, person, amount="100", **kwargs):
        return request("sales", {"customer": customer, "date": "2026-11-01", "currency": "CNY", "rate": "1",
                                 "amount": amount, "description": "备货", "owner": person["id"],
                                 "key": str(uuid4()), **kwargs}, self.owner, 201)[0]["id"]

    def test_permission_guards(self):
        identity, initial = create(self.owner, "temporary", "owner")
        cookie = login("temporary", initial)
        for path in ("permissions", "permissions/history", "permissions/objects/customer", "sales", "customers", "receipts"):
            request(path, cookie=cookie, expected=403)
        request("customers", {}, cookie, 403)
        request("sales", {}, cookie, 403)
        actor = request("me", cookie=self.owner)[0]
        self.rule(actor, "sale.edit", "deny", status=409)
        self.rule("purchase", "sale.read", "all", actor=cookie, status=403)
        self.rule("finance", "receipt.reconcile", "own", status=409)
        self.rule("purchase", "customer.create", "all", status=409)
        with connect(self.db.info.dbname, APP) as db:
            for statement in [
                "UPDATE tf.permission_version SET revision=1",
                "INSERT INTO tf.user_permission DEFAULT VALUES",
                "DELETE FROM tf.document_grant",
                "SELECT tf.save_permission(NULL,1,'role',gen_random_uuid(),'sale.read','all','{}')",
                "INSERT INTO tf.audit_event(actor_id,operation_id,entity_type,entity_id,action,after_state) "
                f"VALUES ('{identity}',gen_random_uuid(),'permission_role',gen_random_uuid(),'permission.sale.read','{{}}')",
            ]:
                with self.subTest(sql=statement), self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    db.execute(statement)
        self.assertEqual(request("permissions/history", cookie=self.owner)[0], [])
        self.assertEqual(request("permissions", cookie=self.owner)[0]["rules"], [])

    def test_rules_and_revocation(self):
        a, _, first = employee(self.owner, "staff-a", "purchase")
        b, _, second = employee(self.owner, "staff-b", "purchase")
        one = self.draft(self.client(a, "A"), a)
        two = self.draft(self.client(b, "B"), b)
        edit = {"revision": 1, "description": "更新"}
        for path in ("permissions", "permissions/history", "permissions/objects/sale", "sales", "customers"):
            request(path, cookie=first, expected=403)
        self.rule(a, "sale.edit", "all", actor=first, status=403)
        self.rule("purchase", "system.configure", "all", status=409)
        self.rule("purchase", "sale.read", "own")
        self.rule("purchase", "sale.edit", "own")
        self.rule(a, "sale.edit", "deny")
        self.rule(a, "sale.delete", "own")
        self.assertEqual(request("sales/" + one, cookie=first)[0]["operations"], {"delete": ""})
        self.assertEqual(request("sales/" + two, cookie=second)[0]["operations"], {"edit": ""})
        for ident, cookie in [(one, second), (two, first)]:
            request(f"sales/{ident}/edit", edit, cookie, 403)
            request(f"sales/{ident}/delete", {"revision": 1}, cookie, 403)
        request(f"sales/{one}/edit", edit, first, 403)
        request(f"sales/{two}/delete", {"revision": 1}, second, 403)
        request(f"sales/{two}/edit", {**edit, "amount": "10"}, second, 403)
        request(f"sales/{two}/edit", edit, second)
        request(f"sales/{two}/edit", edit, second, 409)
        self.rule("purchase", "sale.edit", "all")
        request(f"sales/{one}/edit", edit, first, 403)
        self.rule(a, "sale.edit", "follow")
        self.assertIn("edit", request(f"sales/{one}", cookie=first)[0]["operations"])
        before = request(f"sales/{one}", cookie=self.owner)[0]
        self.rule("purchase", "sale.edit", "deny")
        request(f"sales/{one}/edit", edit, first, 403)
        self.assertEqual(request(f"sales/{one}", cookie=self.owner)[0], before)
        self.assertNotIn("edit", request(f"sales/{one}", cookie=first)[0]["operations"])
        self.assertEqual(self.db.execute("SELECT action FROM tf.audit_event WHERE entity_id=%s", (one,)).fetchall(),
                         [("sale.create",)])
        request(f"sales/{one}/delete", {"revision": 1}, first)
        self.assertEqual(request("sales", cookie=first)[0]["count"], 0)
        self.assertEqual(self.db.execute("""
            SELECT d.status,a.actor_id::text,a.before_state->>'status',a.after_state->>'status'
            FROM tf.document d JOIN tf.audit_event a ON a.document_id=d.id
            WHERE d.id=%s AND a.action='sale.delete'
        """, (one,)).fetchone(), ("void", a["id"], "draft", "void"))
        event = request("permissions/history", cookie=self.owner)[0][0]
        self.assertEqual((event["action"], event["login"], event["before_state"]["scope"], event["after_state"]),
                         ("permission.sale.edit", OWNER, "all", None))
        self.assertTrue(event["occurred_at"])

    def test_object_scope(self):
        a, _, first = employee(self.owner, "first", "finance")
        b, _, second = employee(self.owner, "second", "finance")
        ca, cb = self.client(a, "HIDDEN"), self.client(b, "VISIBLE")
        one, two, other = self.draft(ca, a, "777"), self.draft(cb, b, "321"), self.draft(ca, a)
        for operation in ("customer.read", "sale.read", "sale.edit", "sale.amount", "sale.create"):
            self.rule("finance", operation, "own")
        self.rule(b, "sale.read", "granted", ca, status=409)
        self.rule(b, "sale.read", "granted", status=409)
        self.rule(b, "sale.read", "own_granted", one)
        result = request("sales", cookie=second)[0]
        self.assertEqual(({r["id"] for r in result["rows"]}, result["count"], result["total_cny"], result["priced_count"]),
                         ({one, two}, 2, "321.00", 1))
        self.assertNotIn("HIDDEN", str(result))
        shared = request("sales/" + one, cookie=second)[0]
        self.assertFalse(shared.keys() & {"customer_name", "customer_id", "amount", "contract_cny", "rate", "currency"})
        self.assertEqual(shared["operations"], {})
        self.rule(b, "sale.read", "own_granted", other)
        change = request("permissions/history", cookie=self.owner)[0][0]
        self.assertEqual(change["before_state"]["objects"], [one])
        self.assertEqual(change["before_state"]["labels"], [shared["number"]])
        self.assertEqual(change["after_state"]["objects"], [other])
        request("sales/" + one, cookie=second, expected=403)
        self.rule(b, "sale.read", "own_granted", one)
        request("sales/" + other, cookie=second, expected=403)
        request(f"sales/{one}/edit", {"revision": 1, "description": "改写"}, second, 403)
        request(f"sales/{two}/edit", {"revision": 1, "description": "自有", "amount": "101"}, second)
        for path, data in [("sales", {"status": ""}), ("customers", {})]:
            found = request(path + "/search", {"query": "HIDDEN", **data}, second)[0]
            self.assertEqual((found["rows"], found["count"]), ([], 0))
        payload = {"owner": b["id"], "customer": ca, "date": "2026-08-01", "currency": "CNY",
                   "rate": "1", "amount": "100.01", "description": "备货", "key": str(uuid4())}
        request("sales", payload, second, 403)
        self.rule(b, "customer.read", "granted", ca)
        self.assertEqual([r["contact"] for r in request("customers", cookie=second)[0]["rows"]], ["联系人HIDDEN"])
        request("sales", {**payload, "owner": a["id"]}, second, 403)
        created = request("sales", payload, second, 201)[0]
        self.assertEqual(request("sales", payload, second, 201)[0], created)
        request("sales", {**payload, "amount": "200"}, second, 409)
        self.rule(b, "customer.read", "follow")
        self.rule(b, "sale.read", "follow")
        request("sales/" + one, cookie=second, expected=403)
        request("sales", payload, second, 403)
        self.assertNotIn("HIDDEN", str(request("customers", cookie=second)[0]))
        request(f"sales/{one}/transfer", {"revision": 1, "owner": b["id"]}, first, 403)
        request(f"sales/{one}/transfer", {"revision": 1, "owner": b["id"]}, self.owner)
        request("sales/" + one, cookie=first, expected=403)
        self.assertEqual(request("sales/" + one, cookie=second)[0]["owner_id"], b["id"])
        self.assertEqual([r["id"] for r in request("sales", cookie=first)[0]["rows"]], [other])
        self.assertNotIn("HIDDEN", str(request("sales", cookie=second)[0]))
        self.assertEqual(self.db.execute("""
            SELECT u.login,p.owner_id::text FROM tf.document d JOIN tf.app_user u ON u.id=d.created_by
            JOIN tf.sales_order s ON s.id=d.id JOIN tf.party p ON p.id=s.customer_id WHERE d.id=%s
        """, (one,)).fetchone(), (OWNER, a["id"]))

    def test_role_change_and_grant_conflicts(self):
        a, _, session = employee(self.owner, "member", "purchase")
        _, _, partner = employee(self.owner, "partner", "owner")
        customer = self.client(a, "A")
        one = self.draft(customer, a)
        self.rule(a, "sale.edit", "all")
        self.rule(a, "sale.read", "granted", one)
        self.rule(a, "customer.read", "granted", customer)
        self.rule(a, "sale.delete", "deny")
        snapshot = request("permissions", cookie=self.owner)[0]
        request("sales/" + one, cookie=session)
        update(self.owner, a, "role", role="finance")
        update(self.owner, request("me", cookie=session)[0], "role", role="purchase")
        request("sales/" + one, cookie=session, expected=403)
        request("customers", cookie=session, expected=403)
        self.rule(a, "sale.read", "all", settings=snapshot, status=409)
        self.assertEqual(request("me", cookie=session)[0]["access"], [])
        audit = request("permissions/history", cookie=self.owner)[0]
        self.assertEqual({r["before_state"]["action_key"] for r in audit if r["reason"]},
                         {"sale.read", "sale.edit", "customer.read"})
        snapshot = request("permissions", cookie=self.owner)[0]
        self.assertEqual([r["scope"] for r in snapshot["rules"]], ["deny"])

        def submit(actor, scope):
            try:
                self.rule("purchase", "sale.read", scope, settings=snapshot, actor=actor)
                return 200
            except UnexpectedStatus as error:
                return error.status

        results = concurrent(self.db, [lambda: submit(self.owner, "all"), lambda: submit(partner, "own")])
        self.assertEqual(sorted(results), [200, 409])
        events = request("permissions/history", cookie=self.owner)[0]
        self.assertEqual(len(events), len(audit)+1)
        self.assertEqual(events[0]["after_state"]["scope"], "all" if results[0] == 200 else "own")
        before = request("permissions", cookie=self.owner)[0]
        self.db.execute("""
            CREATE FUNCTION tf_control.stop_rule() RETURNS trigger
            LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt'; END$$;
            CREATE TRIGGER stop_rule AFTER INSERT ON tf.audit_event
              FOR EACH ROW EXECUTE FUNCTION tf_control.stop_rule()
        """)
        self.rule(a, "sale.read", "granted", one, status=503)
        self.assertEqual(request("permissions", cookie=self.owner)[0], before)
        self.assertEqual(request("permissions/history", cookie=self.owner)[0], events)

    def test_limited_projections_and_history(self):
        boss = request("me", cookie=self.owner)[0]
        a, _, first = employee(self.owner, "one", "sales")
        b, _, second = employee(self.owner, "two", "sales")
        _, _, finance = employee(self.owner, "cashier", "finance")
        buyer, _, purchase = employee(self.owner, "buyer", "purchase")
        customer = self.client(boss, "EXPORT")
        one, two = self.draft(customer, a, "1700"), self.draft(customer, b, "2500")
        attached, withdrawn = self.draft(customer, a), self.draft(customer, a)
        transfer = self.draft(customer, a)
        actor = boss["id"]
        with connect(self.db.info.dbname, APP) as db, db.transaction():
            db.execute("SET LOCAL search_path=tf,pg_catalog")

            def approval(doc, outcome="approve"):
                for action in ("submit", outcome):
                    db.execute("""
                        INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,opinion,basis)
                        SELECT id,1,revision,%s,%s,'复核',jsonb_build_object('number',number) FROM document WHERE id=%s
                    """, (action, actor, doc))

            def attach(doc):
                db.execute("""
                    WITH file AS (
                        INSERT INTO attachment(storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
                        VALUES(gen_random_uuid()::text,'proof.pdf','application/pdf',10,repeat('a',64),%s,'ready')
                        RETURNING id)
                    INSERT INTO attachment_link(attachment_id,document_id,purpose,created_by)
                    SELECT id,%s,'contract',%s FROM file
                """, (actor, doc, actor))

            attach(attached)
            approval(withdrawn, "withdraw")
            supplier = db.execute("""
                INSERT INTO party(kind,code,name,owner_id,created_by) VALUES('supplier','V','同厂',%s,%s) RETURNING id
            """, (actor, actor)).fetchone()[0]
            for i, sale in enumerate((one, two), 1):
                db.execute("""
                    INSERT INTO sales_item(sale_id,sort_no,name,quantity,line_amount)
                    VALUES(%s,1,%s,10,1230)
                """, (sale, "产品"+str(i)))
                approval(sale)
                po = db.execute("""
                    INSERT INTO document(kind,number,biz_date,status,created_by)
                    VALUES('purchase',next_doc_number('purchase'),current_date,'draft',%s) RETURNING id
                """, (actor,)).fetchone()[0]
                db.execute("""
                    INSERT INTO purchase_contract(id,sale_id,supplier_id,supplier_name,currency,rate,contract_amount,delivery_date)
                    VALUES(%s,%s,%s,'同厂','CNY',1,711,'2027-02-10')
                """, (po, sale, supplier))
                attach(po)
                approval(po)
            receipt = db.execute("""
                INSERT INTO document(kind,number,biz_date,status,created_by)
                VALUES('receipt','REC-01',current_date,'posted',%s) RETURNING id
            """, (actor,)).fetchone()[0]
            db.execute("""
                INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,bank_reference)
                VALUES(%s,'receipt','CNY',1,1000,%s,'合成来款','保密回单')
            """, (receipt, customer))
            db.execute("""
                INSERT INTO cash_share(entry_id,sale_id,nature,share_amount,created_by)
                VALUES(%s,%s,'receipt',600,%s),(%s,%s,'receipt',400,%s)
            """, (receipt, one, actor, receipt, two, actor))
        self.rule(a, "sale.receipts", "granted", one)
        self.rule(b, "sale.receipts", "granted", two)
        self.rule("finance", "receipt.reconcile", "all")
        self.rule(buyer, "purchase.delivery", "granted", one)
        self.rule("sales", "sale.read", "own")
        self.rule("sales", "sale.delete", "own")
        request(f"sales/{transfer}/transfer", {"revision": 1, "owner": b["id"]}, self.owner)
        request(f"sales/{transfer}", cookie=first, expected=403)
        request(f"sales/{transfer}", cookie=second)
        for own, other, cookie, amount in [(one, two, first, 600), (two, one, second, 400)]:
            result = request(f"sales/{own}/receipts", cookie=cookie)[0]
            self.assertEqual(result.keys(), {"received_cny"})
            self.assertEqual(Decimal(result["received_cny"]), amount)
            request(f"sales/{other}/receipts", cookie=cookie, expected=403)
            request(f"sales/{other}", cookie=cookie, expected=403)
            request("receipts", cookie=cookie, expected=403)
            request(f"sales/{own}/delivery", cookie=cookie, expected=403)
        self.assertEqual(request(f"sales/{one}/delivery", cookie=purchase)[0], {
            "products": [{"name": "产品1", "quantity": "10"}], "deliveries": [{"delivery_date": "2027-02-10"}],
        })
        for path in ("receipts", "sales", f"sales/{one}", f"sales/{one}/receipts", f"sales/{two}/delivery"):
            request(path, cookie=purchase, expected=403)
        entry, = request("receipts", cookie=finance)[0]
        self.assertEqual((entry["entry_id"], Decimal(entry["income_cny"])), (str(receipt), 1000))
        self.assertFalse(entry.keys() & {"bank_reference", "party_name", "notes"})
        self.rule(a, "sale.receipts", "follow")
        request(f"sales/{one}/receipts", cookie=first, expected=403)
        for doc in (one, attached, withdrawn):
            state = request(f"sales/{doc}", cookie=self.owner)[0]
            self.assertTrue(state["operations"]["delete"])
            for cookie in (self.owner, first):
                request(f"sales/{doc}/delete", {"revision": state["revision"]}, cookie, 409)
            self.assertEqual(request(f"sales/{doc}", cookie=self.owner)[0], state)
        request(f"sales/{one}/transfer", {"revision": 3, "owner": b["id"]}, self.owner, 409)
        for cookie in (self.owner, first):
            request(f"sales/{receipt}/delete", {"revision": 1}, cookie, 403)
        self.assertEqual(request("receipts", cookie=finance)[0], [entry])
        self.assertEqual(self.db.execute("""
            SELECT (SELECT count(*) FROM tf.attachment_link), (SELECT count(*) FROM tf.approval_event),
                   (SELECT count(*) FROM tf.audit_event WHERE action='sale.delete'),
                   (SELECT sum(income_cny) FROM tf.v_company_cash)
        """).fetchone(), (3, 10, 0, 1000))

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
