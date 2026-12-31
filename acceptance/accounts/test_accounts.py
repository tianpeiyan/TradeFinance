"""Run against the built site, real loopback service and a disposable PG16 cluster."""
import argparse
import hashlib
import http.client
import json
import os
import random
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

import psycopg
from PIL import Image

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


LIMIT = 16 * 1024 * 1024


def image_sample(fmt, large=False):
    out = BytesIO()
    if large:
        # A real JPEG-compressed synthetic scan. Fixed pixels for reproducibility.
        pixels = random.Random(79).randbytes(3600 * 3200 * 3)
        picture = Image.frombytes("RGB", (3600, 3200), pixels)
    else:
        picture = Image.new("RGB", (128, 96), "teal")
    picture.save(out, fmt, quality=92)
    return out.getvalue()


def office_sample(extension):
    """A minimal synthetic OOXML document or spreadsheet, including package relationships."""
    doc = extension == "docx"
    main = "word/document.xml" if doc else "xl/workbook.xml"
    kind = "wordprocessingml.document" if doc else "spreadsheetml.sheet"
    package = "http://schemas.openxmlformats.org/package/2006"
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    mime = "application/vnd.openxmlformats-officedocument."

    def rel(target, role):
        return (f'<Relationships xmlns="{package}/relationships">'
                f'<Relationship Id="r1" Type="{office}/{role}" Target="{target}"/></Relationships>')

    buf = BytesIO()
    with ZipFile(buf, "w", ZIP_DEFLATED) as archive:
        types = (f'<Types xmlns="{package}/content-types">'
                 '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                 '<Default Extension="xml" ContentType="application/xml"/>'
                 f'<Override PartName="/{main}" ContentType="{mime}{kind}.main+xml"/>')
        if not doc:
            types += (f'<Override PartName="/xl/worksheets/sheet1.xml" '
                      f'ContentType="{mime}spreadsheetml.worksheet+xml"/>')
        archive.writestr("[Content_Types].xml", types + "</Types>")
        archive.writestr("_rels/.rels", rel(main, "officeDocument"))
        if doc:
            archive.writestr(main, '<document xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                             '<body><p><r><t>合成合同</t></r></p></body></document>')
        else:
            archive.writestr(main, f'<workbook xmlns="{sheet}" xmlns:r="{office}">'
                             '<sheets><sheet name="合成明细" sheetId="1" r:id="r1"/></sheets></workbook>')
            archive.writestr("xl/_rels/workbook.xml.rels", rel("worksheets/sheet1.xml", "worksheet"))
            archive.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{sheet}">'
                             '<sheetData><row r="1"><c r="A1"><v>123</v></c></row></sheetData></worksheet>')
    return buf.getvalue()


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


def file_request(path, cookie, body=None, *, expected=200, **extra):
    origin = os.environ["TF_ORIGIN"]
    headers = {"Origin": origin, "Cookie": cookie, "X-TradeFinance": "1",
               "Content-Type": "application/octet-stream", **extra}
    client = http.client.HTTPConnection(origin.removeprefix("http://"), timeout=20)
    try:
        client.request("GET" if body is None else "POST", "/api/" + path, body, headers)
        response = client.getresponse()
        data = response.read()
        if response.status != expected:
            raise UnexpectedStatus(response.status, f"{path} expected {expected}, got {response.status}")
        if expected != 413 or response.getheader("Content-Type") == "application/json":
            require(response.getheader("Cache-Control") == "no-store", "cacheable file response")
        if body is None and expected == 200:
            require(response.getheader("Content-Disposition", "").startswith("attachment;")
                    and response.getheader("X-Content-Type-Options") == "nosniff"
                    and response.getheader("X-TradeFinance-Access")
                    and response.getheader("Content-Type") == "application/octet-stream", "unsafe original response")
            return data
        return json.loads(data) if expected != 413 else data
    finally:
        client.close()


def upload(path, cookie, name, data, *, key=None, replace=None, reason="", expected=201, headers=None):
    fields = {"X-Request-Id": key or str(uuid4()), "X-File-Name": quote(name, safe="")}
    if replace:
        fields.update({"X-Replace-Id": replace, "X-Reason": quote(reason, safe="")})
    fields.update(headers or {})
    result = file_request(path + "/upload", cookie, data, expected=expected, **fields)
    if expected == 201:
        return result["id"]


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
def serving(*, directory=None, bank_key=None):
    port = os.environ["TF_ORIGIN"].split(":")[-1]
    material = tempfile.NamedTemporaryFile()
    material.write(bank_key if bank_key is not None else secrets.token_bytes(32))
    material.flush()
    storage = tempfile.TemporaryDirectory()
    process = subprocess.Popen([*SERVER, "serve", "--port", port], stdout=subprocess.PIPE,
                               env={**os.environ, "TF_BANK_KEY_FILE": material.name,
                                    "TF_ATTACHMENT_DIR": str(directory or storage.name),
                                    "TF_ATTACHMENT_MAX_BYTES": str(LIMIT)},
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
        yield Path(material.name)
    finally:
        material.close()
        process.terminate()
        logs = process.communicate(timeout=8)[0]
        storage.cleanup()
        require(not re.search(r"(?i)session=|password|argon2|[0-9]{12,}|[A-Za-z0-9_-]{32,}", logs), "unsafe service log")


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
            self.files = Path(self.enterContext(tempfile.TemporaryDirectory()))
            self.bank_key = self.service.enter_context(serving(directory=self.files))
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

    def partner(self, **kwargs):
        owner = request("me", cookie=self.owner)[0]["id"]
        data = {"kind": "supplier", "name": "远山工厂", "short_name": "远山", "owner": owner, "contact": "钱先生",
                "code": "", "categories": [], "key": str(uuid4()), **kwargs}
        response = request("parties", data, self.owner, 201)[0]
        self.assertEqual(request("parties", data, self.owner, 201)[0], response)
        return response["id"], data

    def test_party_directory(self):
        def category(name):
            return request("categories", {"name": name, "key": str(uuid4())}, self.owner, 201)[0]["id"]

        a, b = category("五金"), category("线缆")
        first, data = self.partner(code="  FA-1 ", categories=[a, b])
        second, _ = self.partner(categories=[b])
        path = f"parties/{first}"
        original = request(path, cookie=self.owner)[0]
        self.assertEqual((original["code"], original["accounts"]), ("FA-1", []))
        self.assertTrue(request(f"parties/{second}", cookie=self.owner)[0]["code"])
        request("parties", dict(data, code=" fa-1 ", key=str(uuid4())), self.owner, 409)
        request("parties", dict(data, name="冲突内容"), self.owner, 409)
        request("parties", dict(data, kind="forwarder", code="F", key=str(uuid4())), self.owner, 400)

        def matches(term):
            payload = {"query": term, "kind": "", "status": "active", "cursor": ""}
            return {r["id"] for r in request("parties/search", payload, self.owner)[0]["rows"]}

        self.assertEqual(matches("线缆"), {first, second})
        edit = dict(data, short_name="山海", categories=[a], revision=1, key=str(uuid4()))
        request(path+"/edit", edit, self.owner)
        request(path+"/edit", edit, self.owner)
        self.assertEqual(matches("线缆"), {second})
        self.assertEqual(matches("山海"), matches("FA-1"))
        self.assertEqual(matches("山海"), {first})
        self.assertEqual(matches("远山工厂"), {first, second})
        request(f"categories/{a}/disable", {"key": str(uuid4())}, self.owner)
        self.assertFalse(matches("五金"))
        payee = {"query": "五金", "cursor": "", "scene": "goods", "purchase": ""}
        self.assertEqual(request("payees/search", payee, self.owner)[0]["count"], 0)
        payee["query"] = "线缆"
        self.assertEqual(request("payees/search", payee, self.owner)[0]["rows"][0]["categories"], ["线缆"])
        self.assertTrue(request(path, cookie=self.owner)[0]["categories"][0]["disabled"])
        request(path+"/edit", dict(edit, revision=2, key=str(uuid4())), self.owner, 409)
        self.assertEqual(request(path, cookie=self.owner)[0]["revision"], 2)
        boss = request("me", cookie=self.owner)[0]
        customer = self.client(boss, "C-STOP")
        sale = self.draft(customer, boss)
        payload = dict(data, kind="customer", name="新客户名称", categories=[], code="C-2", revision=1)
        request(f"parties/{customer}/edit", payload, self.owner)
        request(f"parties/{customer}/disable", {"key": str(uuid4()), "revision": 2}, self.owner)
        self.assertFalse(matches("C-2"))
        self.assertEqual(request(f"sales/{sale}", cookie=self.owner)[0]["customer_name"], "客户C-STOP")
        self.assertTrue(request(f"parties/{customer}", cookie=self.owner)[0]["disabled"])

    def bank_data(self, revision, number, **kwargs):
        return {"account_type": "corporate", "holder": "远山工厂", "bank_name": "城南支行", "number": number,
                "is_default": False, "key": str(uuid4()), "revision": revision, **kwargs}

    def test_bank_scope(self):
        buyer, _, purchase = employee(self.owner, "buyer", "purchase")
        clerk, _, finance = employee(self.owner, "clerk", "finance")
        target, profile = self.partner(owner=buyer["id"], code="FOR-BUYER")
        hidden, _ = self.partner()
        path = "parties/" + target
        accounts = path + "/accounts"
        data = self.bank_data(1, "0033445566778899")
        added = request(accounts, data, self.owner, 201)[0]
        self.assertEqual(request(accounts, data, self.owner, 201)[0], added)
        request(accounts, dict(data, number="123451234512345"), self.owner, 409)
        reveal = accounts + "/" + added["id"] + "/reveal"
        self.rule(buyer, "customer.read", "all")
        request(path, cookie=purchase, expected=403)
        self.rule(buyer, "customer.read", "granted", target, status=409)
        self.rule("purchase", "party.read", "own")
        self.rule("purchase", "party.edit", "own")
        self.rule(buyer, "payee.select", "granted", target)
        request(path + "/edit", dict(profile, revision=2, contact="采购"), purchase)
        request(path + "/edit", dict(profile, revision=3, owner=clerk["id"], key=str(uuid4())), purchase, 403)
        request(path + "/disable", {"revision": 3, "key": str(uuid4())}, purchase, 403)
        request("categories", {"name": "零件", "key": str(uuid4())}, purchase, 403)
        request(accounts, data, purchase, 403)
        request(reveal, {}, purchase, 403)
        request(f"payees/{hidden}/accounts", cookie=purchase, expected=403)
        self.rule(clerk, "party.read", "all")
        self.assertNotIn("accounts", request(path, cookie=finance)[0])
        self.rule(clerk, "bank.read", "granted", target)
        self.assertEqual(request(reveal, {}, finance)[0], {"number": data["number"]})
        request(reveal.replace(target, hidden), {}, finance, 403)
        request(accounts, data, finance, 403)
        for res in [request(f"payees/{target}/accounts", cookie=purchase)[0]["rows"],
                    request(path, cookie=finance)[0]["accounts"], request(path, cookie=purchase)[0]["accounts"]]:
            self.assertEqual(res, [{"id": added["id"], "holder": "远山工厂", "account_type": "corporate",
                                    "bank_name": "城南支行", "last_four": "8899", "disabled": False, "is_default": False}])
        self.rule(clerk, "bank.read", "deny")
        request(reveal, {}, finance, 403)
        self.assertNotIn("accounts", request(path, cookie=finance)[0])
        self.rule(clerk, "bank.manage", "all")
        opening = self.bank_data(3, "1111222233334444")
        request(accounts, opening, finance, 201)
        request(reveal, {}, finance, 403)
        self.rule(clerk, "bank.manage", "deny")
        request(accounts, opening, finance, 403)
        request(accounts, self.bank_data(4, "1111222233335555"), finance, 403)
        request(path, {"reveal": True}, finance, 405)
        request("parties/search", {"query": "", "kind": "", "status": "", "cursor": "", "reveal": True},
                finance, 400)
        request(reveal, {"ids": [added["id"]]}, self.owner, 400)
        cipher, = self.db.execute("SELECT number_encrypted FROM tf.party_account WHERE id=%s",
                                  (added["id"],)).fetchone()
        self.assertNotIn(data["number"].encode(), cipher)
        for table in ("audit_event", "request_dedup", "party_account"):
            self.assertNotIn(data["number"], str(self.db.execute(f"SELECT * FROM tf.{table}").fetchall()))
        material = self.bank_key.read_bytes()
        for invalid in [b"", secrets.token_bytes(32)]:
            self.bank_key.write_bytes(invalid)
            request(reveal, {}, self.owner, 503)
            request(accounts, self.bank_data(4, "1111222233336666"), self.owner, 503)
        self.bank_key.write_bytes(material)
        self.assertEqual(request(reveal, {}, self.owner)[0]["number"], data["number"])
        self.assertEqual(request(path, cookie=self.owner)[0]["revision"], 4)
        self.rule(buyer, "bank.read", "own")
        self.assertEqual(request(reveal, {}, purchase)[0]["number"], data["number"])
        boss = request("me", cookie=self.owner)[0]
        moved = dict(profile, key=str(uuid4()), revision=4, owner=boss["id"])
        request(path + "/edit", moved, self.owner)
        request(reveal, {}, purchase, 403)
        request(path, cookie=purchase, expected=403)
        request(f"payees/{target}/accounts", cookie=purchase, expected=403)

    def application_line(self, db, actor, target, account=None):
        doc = db.execute("""
            INSERT INTO document(kind,number,biz_date,status,created_by)
            VALUES('payment_request',next_doc_number('payment_request'),current_date,'draft',%s) RETURNING id
        """, (actor,)).fetchone()[0]
        db.execute("""
            INSERT INTO payment_request(id,payee_id,payee_name,account_id,account_snapshot,currency,rate,requested_amount)
            SELECT %s,p.id,p.name,a.id,CASE WHEN a.id IS NOT NULL THEN jsonb_build_object('last_four',a.last_four) END,
                   'CNY',1,1000 FROM party p LEFT JOIN party_account a ON a.party_id=p.id AND a.id=%s WHERE p.id=%s
        """, (doc, account, target))
        line = db.execute("""
            INSERT INTO payment_request_line(request_id,line_no,nature,line_amount)
            VALUES(%s,1,'indirect',1000) RETURNING id
        """, (doc,)).fetchone()[0]
        return doc, line

    def decision(self, db, doc, actor, outcome, minute=1, turn=1):
        for step in (["submit", outcome] if outcome else ["submit"]):
            db.execute("""
                INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,opinion,basis,occurred_at)
                SELECT id,%s,revision,%s,%s,'复核',jsonb_build_object('number',number),
                       timestamptz '2026-10-01' + %s * interval '1 minute' FROM document WHERE id=%s
            """, (turn, step, actor, minute, doc))

    def test_bank_replacement(self):
        party, data = self.partner()
        actor = data["owner"]
        path = f"parties/{party}/accounts"
        first = request(path, self.bank_data(1, "0000111122223333"), self.owner, 201)[0]["id"]
        second = request(path, self.bank_data(2, "0000333322221111", account_type="personal",
                                              holder="李先生"), self.owner, 201)[0]["id"]
        other = login(OWNER, self.owner_password)

        def select(account, session):
            try:
                request(f"{path}/{account}/default", {"revision": 3, "key": str(uuid4())}, session)
                return 200
            except UnexpectedStatus as exc:
                return exc.status

        self.assertEqual(sorted(concurrent(self.db, [lambda: select(first, self.owner),
                                                     lambda: select(second, other)])), [200, 409])
        candidates = f"payees/{party}/accounts"
        active = request(candidates, cookie=self.owner)[0]["rows"]
        old, = [r for r in active if r["is_default"]]
        with connect(self.db.info.dbname, APP) as db, db.transaction():
            db.execute("SET LOCAL search_path=tf,pg_catalog")
            doc, line = self.application_line(db, actor, party, old["id"])
            self.decision(db, doc, actor, "approve")
            payment = db.execute("""
                INSERT INTO document(kind,number,biz_date,status,created_by)
                VALUES('payment','P1',current_date,'posted',%s) RETURNING id
            """, (actor,)).fetchone()[0]
            db.execute("""
                INSERT INTO cash_entry(id,kind,currency,rate,principal,fee,party_id,party_name,payment_method,
                                       request_id,account_id,account_snapshot)
                SELECT %s,'payment','CNY',1,600,5,payee_id,payee_name,'转账',id,account_id,account_snapshot
                FROM payment_request WHERE id=%s
            """, (payment, doc))
            db.execute("""
                WITH portion AS (
                    INSERT INTO cash_share(entry_id,nature,share_amount,created_by)
                    VALUES(%s,'indirect',600,%s) RETURNING id)
                INSERT INTO payment_match(share_id,line_id,matched_amount,created_by)
                SELECT id,%s,600,%s FROM portion
            """, (payment, actor, line, actor))

        def history():
            return self.db.execute("""
                SELECT r.account_id::text,r.account_snapshot,e.account_id::text,e.account_snapshot,c.expense_cny,
                       v.paid_amount,v.payable_amount,a.number_encrypted,a.holder,a.bank_name,a.account_type
                FROM tf.payment_request r JOIN tf.cash_entry e ON e.request_id=r.id
                JOIN tf.v_company_cash c ON c.entry_id=e.id JOIN tf.v_payment_line_balance v ON v.request_id=r.id
                JOIN tf.party_account a ON a.id=r.account_id
            """).fetchall()

        before = history()
        snapshot = {"last_four": old["last_four"]}
        self.assertEqual(before[0][:7], (old["id"], snapshot, old["id"], snapshot, 605, 600, 400))
        self.db.execute("""
            CREATE FUNCTION tf_control.stop_bank() RETURNS trigger LANGUAGE plpgsql AS
                $$BEGIN RAISE EXCEPTION 'interrupt'; END$$;
            CREATE TRIGGER fail_bank AFTER INSERT ON tf.audit_event
                FOR EACH ROW WHEN (NEW.action='bank.replace') EXECUTE FUNCTION tf_control.stop_bank()
        """)
        change = self.bank_data(4, "1234567809876543", is_default=True)
        replace = path + "/" + old["id"] + "/replace"
        request(replace, change, self.owner, 503)
        self.assertEqual(request(candidates, cookie=self.owner)[0]["rows"], active)
        self.assertEqual(history(), before)
        self.db.execute("DROP TRIGGER fail_bank ON tf.audit_event")
        new = request(replace, change, self.owner, 201)[0]
        self.assertEqual(request(replace, change, self.owner, 201)[0], new)
        rows = request(candidates, cookie=self.owner)[0]["rows"]
        self.assertEqual({r["id"] for r in rows}, {new["id"], first, second} - {old["id"]})
        self.assertEqual([r["id"] for r in rows if r["is_default"]], [new["id"]])
        self.assertEqual(history(), before)
        request(path + "/" + old["id"] + "/reveal", {}, self.owner, 403)
        self.assertEqual(self.db.execute("SELECT count(*) FROM tf.party_account").fetchone(), (3,))

    def test_payee_search(self):
        buyer, _, first = employee(self.owner, "buyer", "purchase")
        peer, _, second = employee(self.owner, "peer", "purchase")
        a, b = buyer["id"], peer["id"]
        with connect(self.db.info.dbname, APP) as db, db.transaction():
            db.execute("SET LOCAL search_path=tf,pg_catalog")
            rows = db.execute("""
                INSERT INTO party(kind,code,name,short_name,contact,owner_id,created_by)
                SELECT CASE WHEN n<=10 THEN 'supplier' WHEN n<=60 THEN 'forwarder' ELSE 'other' END,
                       'P-'||n,'海湾贸易','蓝港','仅档案可见',
                       CASE WHEN n>110 OR n=6 THEN %s::uuid ELSE %s::uuid END,%s
                FROM generate_series(1,125) n RETURNING code,id
            """, (b, a, b)).fetchall()
            ids = {int(code[2:]): str(ident) for code, ident in rows}
            for n in range(1, 8):
                doc, _ = self.application_line(db, a, ids[n])
                self.decision(db, doc, a, "approve" if n % 2 else None, n if n <= 5 else 20 + n)
            for n, state in [(8, "reject"), (9, "withdraw"), (10, "draft"), (11, "approve")]:
                doc, _ = self.application_line(db, a, ids[n])
                if state != "draft":
                    self.decision(db, doc, b if n == 11 else a, state, n)
            # A's earlier submission of the same request must not count after B resubmits.
            doc, _ = self.application_line(db, a, ids[12])
            self.decision(db, doc, a, "withdraw", 12)
            self.decision(db, doc, b, None, 13, 2)
            doc, _ = self.application_line(db, a, ids[3])
            self.decision(db, doc, a, "reject", 14)
            self.decision(db, doc, a, None, 15, 2)
            po = str(db.execute("""
                INSERT INTO document(kind,number,biz_date,status,created_by)
                VALUES('purchase','CG1',current_date,'draft',%s) RETURNING id
            """, (a,)).fetchone()[0])
            db.execute("""
                INSERT INTO purchase_contract(id,supplier_id,supplier_name,currency,rate,contract_amount)
                VALUES(%s,%s,'海湾贸易','CNY',1,3000)
            """, (po, ids[8]))
        self.rule("purchase", "payee.select", "all")
        self.rule("purchase", "party.read", "own")
        self.rule(buyer, "party.read", "own_granted", ids[6])

        def page(session=first, status=200, **kw):
            data = {"query": "蓝港", "scene": "goods", "purchase": "", "cursor": "", **kw}
            return request("payees/search", data, session, status)[0]

        def recent(result):
            return [r["id"] for r in result["rows"] if r["source"] == "recent"]

        self.assertEqual(recent(page()), [ids[n] for n in (7, 6, 3, 5, 4)])
        request(f"parties/{ids[7]}/disable", {"revision": 1, "key": str(uuid4())}, self.owner)
        self.rule(buyer, "party.read", "follow")
        self.assertEqual(recent(page()), [ids[n] for n in (3, 5, 4, 2, 1)])
        self.assertEqual(recent(page(second)), [])
        self.assertEqual(recent(page(self.owner)), [])
        self.assertEqual(page(query="P-115")["count"], 0)
        page(cursor=ids[6], status=409)
        page(purchase=po, status=403)
        self.rule(buyer, "purchase.reference", "granted", ids[8], status=409)
        self.rule(buyer, "purchase.reference", "granted", po)
        self.assertEqual(page(purchase=po)["rows"][0]["id"], ids[8])
        self.assertEqual(page(scene="freight")["rows"][5]["kind"], "forwarder")
        self.assertEqual(page()["rows"][5]["kind"], "supplier")
        for extras in ({"scene": "goods"}, {"scene": "freight"}, {"purchase": po}):
            cursor, seen = "", []
            while True:
                result = page(cursor=cursor, **extras)
                self.assertEqual(result["count"], 108)
                self.assertLessEqual(len(result["rows"]), 20)
                self.assertNotIn("仅档案可见", str(result))
                self.assertNotIn("account", str(result))
                seen.extend(row["id"] for row in result["rows"])
                cursor = result["next"]
                if not cursor:
                    break
                self.assertLess(len(seen), 108)
            self.assertCountEqual(seen, [ids[i] for i in range(1, 111) if i not in (6, 7)])
        self.rule(buyer, "payee.select", "granted", ids[2])
        self.assertEqual(page()["count"], 1)
        page(purchase=po, status=403)
        self.rule(buyer, "payee.select", "deny")
        page(status=403)

    def test_party_owner_change(self):
        editor, _, session = employee(self.owner, "editor", "finance")
        colleague, _, _ = employee(self.owner, "colleague", "purchase")
        for action in ("party.read", "customer.read", "party.edit"):
            self.rule(editor, action, "all")
        for action in ("bank.read", "bank.manage", "party.create", "customer.create"):
            self.rule(editor, action, "own")
        for kind in ("customer", "supplier", "forwarder", "other"):
            with self.subTest(kind=kind):
                target, profile = self.partner(owner=colleague["id"], kind=kind, code=kind)
                path = f"parties/{target}"
                bank = self.bank_data(1, "0011777788889999")
                account = request(path + "/accounts", bank, self.owner, 201)[0]["id"]
                reveal = f"{path}/accounts/{account}/reveal"
                before = request(path, cookie=session)[0]
                self.assertEqual((before["owner_id"], before["revision"], before["manage"], before["reveal"]),
                                 (colleague["id"], 2, False, False))
                version = request("permissions", cookie=self.owner)[0]["revision"]
                transfer = dict(profile, owner=editor["id"], revision=2, key=str(uuid4()))
                request(path + "/edit", transfer, session, 403)
                self.assertEqual(request(path, cookie=session)[0], before)
                self.assertEqual(request("permissions", cookie=self.owner)[0]["revision"], version)
                request(reveal, {}, session, 403)
                request(path + "/accounts", self.bank_data(2, "998877665544"), session, 403)
                self.assertEqual(self.db.execute("""
                    SELECT count(*) FROM tf.audit_event WHERE entity_id=%s AND action='party.edit'
                """, (target,)).fetchone(), (0,))

                request(path + "/edit", dict(profile, revision=2, key=str(uuid4()), contact="陈先生"), session)
                changed = request(path, cookie=session)[0]
                self.assertEqual((changed["owner_id"], changed["contact"]), (colleague["id"], "陈先生"))
                own = dict(profile, code="SELF-" + kind, owner=editor["id"], key=str(uuid4()))
                created = request("parties", own, session, 201)[0]["id"]
                self.assertEqual(request("parties/" + created, cookie=session)[0]["owner_id"], editor["id"])
                request(path + "/edit", dict(transfer, revision=3), self.owner)
                assigned = request(path, cookie=session)[0]
                self.assertEqual((assigned["owner_id"], assigned["manage"], assigned["reveal"]),
                                 (editor["id"], True, True))
                self.assertEqual(request(reveal, {}, session)[0]["number"], bank["number"])

    def test_retired_party_grants(self):
        reader, _, staff = employee(self.owner, "reader", "finance")
        other, _, _ = employee(self.owner, "peer", "purchase")
        self.rule(reader, "sale.read", "all")
        self.rule(reader, "payee.select", "all")

        def grants(action, ids):
            return self.db.execute("""
                SELECT party_id,granted_by,granted_at FROM tf.party_grant
                WHERE user_id=%s AND action_key=%s AND party_id=ANY(%s::uuid[]) ORDER BY party_id
            """, (reader["id"], action, ids)).fetchall()

        for kind in ("customer", "supplier", "forwarder", "other"):
            with self.subTest(kind=kind):
                action = "customer.read" if kind == "customer" else "party.read"
                a, b, c = [self.partner(kind=kind, code=kind + suffix, name=kind + suffix)[0] for suffix in "ABC"]
                self.rule(reader, action, "granted", a, b)
                original = grants(action, [a, b])
                self.assertEqual(len(original), 2)
                old = request("permissions", cookie=self.owner)[0]
                if kind == "customer":
                    sale = "sales/" + self.draft(a, reader)
                path = "parties/" + a
                request(path + "/disable", {"revision": 1, "key": str(uuid4())}, self.owner)
                self.assertTrue(request(path, cookie=staff)[0]["disabled"])
                self.rule(reader, action, "granted", b, c, settings=old, status=409)
                self.rule(other, action, "granted", a, status=409)
                self.rule(reader, "party.edit", "granted", a, status=409)
                self.rule(reader, action, "granted", a, b, c)
                self.assertEqual(grants(action, [a, b]), original)
                for target in (a, b, c):
                    request("parties/" + target, cookie=staff)
                result = request("payees/search", {"query": kind, "purchase": "", "scene": "", "cursor": ""}, staff)[0]
                self.assertCountEqual([row["id"] for row in result["rows"]], [b, c])
                request(f"payees/{a}/accounts", cookie=staff, expected=403)
                if kind == "customer":
                    self.assertEqual(request(sale, cookie=staff)[0]["customer_name"], "customerA")
                    self.assertCountEqual([r["id"] for r in request("customers", cookie=staff)[0]["rows"]], [b, c])
                self.rule(reader, action, "granted", b, c)
                request(path, cookie=staff, expected=403)
                self.rule(reader, action, "granted", a, b, c, status=409)
                if kind == "customer":
                    self.assertNotIn("customer_name", request(sale, cookie=staff)[0])

    def test_changed_party_cursor(self):
        reader, _, staff = employee(self.owner, "reader", "purchase")
        self.rule(reader, "party.read", "all")
        self.rule(reader, "payee.select", "all")
        owner = request("me", cookie=self.owner)[0]["id"]
        with connect(self.db.info.dbname, APP) as db:
            db.execute("""
                INSERT INTO tf.party(kind,name,code,owner_id,created_by)
                SELECT 'supplier','A'||lpad((n*10)::text,4,'0'),'P'||n,%s,%s FROM generate_series(1,42) n
            """, (owner, owner))
        filters = {"parties/search": {"kind": "", "status": "active"}, "payees/search": {"scene": "goods", "purchase": ""}}

        def first_pages():
            return {path: request(path, dict(params, query="A", cursor=""), staff)[0]
                    for path, params in filters.items()}

        for moved in ("A0295", "A0015"):
            pages = first_pages()
            anchor = pages["parties/search"]["rows"][-1]
            self.assertEqual(anchor["name"], "A0200")
            self.assertEqual(pages["payees/search"]["rows"][-1]["id"], anchor["id"])
            path = "parties/" + anchor["id"]
            edit = dict(kind="supplier", owner=owner, code=anchor["code"], short_name="", contact="", categories=[])
            version = request(path, cookie=self.owner)[0]["revision"]
            request(path + "/edit", dict(edit, name=moved, revision=version, key=str(uuid4())), self.owner)
            for endpoint, params in filters.items():
                with self.subTest(endpoint=endpoint, moved=moved):
                    request(endpoint, dict(params, query="A", cursor=pages[endpoint]["next"]), staff, 409)
            request(path + "/edit", dict(edit, name="A0200", revision=version + 1, key=str(uuid4())), self.owner)
        pages = first_pages()
        for endpoint, result in pages.items():
            query = dict(filters[endpoint], query="A", cursor=result["next"])
            page = request(endpoint, query, staff)[0]
            self.assertEqual(page["rows"][0]["name"], "A0210")
            with self.subTest(endpoint=endpoint, changed="filters"):
                request(endpoint, dict(query, query="A02"), staff, 409)
            with self.subTest(endpoint=endpoint, changed="actor"):
                request(endpoint, query, self.owner, 409)
            if endpoint == "payees/search":
                with self.subTest(endpoint=endpoint, changed="scene"):
                    request(endpoint, dict(query, scene="freight"), staff, 409)

        # Removing an earlier row shifts the boundary even if its own name did not change.
        for index in (0, 19):
            row = pages["parties/search"]["rows"][index]
            path = "parties/" + row["id"]
            revision = request(path, cookie=self.owner)[0]["revision"]
            request(path + "/disable", dict(revision=revision, key=str(uuid4())), self.owner)
            for endpoint, params in filters.items():
                with self.subTest(endpoint=endpoint, disabled=index):
                    request(endpoint, dict(params, query="A", cursor=pages[endpoint]["next"]), staff, 409)
            pages = first_pages()

    def test_file_transport(self):
        party = self.partner()[0]
        path = f"attachments/party/{party}/party_license"
        self.assertEqual(request(path, cookie=self.owner)[0], {"manage": True, "rows": [], "limit": LIMIT})
        jpeg = image_sample("JPEG")
        pdf = image_sample("PDF", large=True)
        self.assertTrue(8 * 1024 * 1024 < len(pdf) <= LIMIT)
        report(f"Synthetic scan PDF · {len(pdf)} bytes / configured {LIMIT} bytes")
        for name, data in [("执照.docx", office_sample("docx")), ("明细.xlsx", office_sample("xlsx")),
                           ("扫描.pdf", pdf), ("截图.png", image_sample("PNG")), ("照片.JPEG", jpeg)]:
            with self.subTest(name=name):
                key = str(uuid4())
                link = upload(path, self.owner, name, data, key=key)
                self.assertEqual(upload(path, self.owner, name, data, key=key), link)
                self.assertEqual(file_request(f"{path}/current/{link}", self.owner), data)
                row = next(r for r in request(path, cookie=self.owner)[0]["rows"] if r["id"] == link)
                self.assertEqual((row["name"], row["size"], row["sha256"], row["actor"]),
                                 (name, len(data), hashlib.sha256(data).hexdigest(), "负责人"))
                self.assertFalse(row.keys() & {"storage_key", "attachment_id", "path"})
        upload(path, self.owner, "不同.jpg", jpeg, key=key, expected=409)
        for name, data in [("空.pdf", b""), ("伪装.docx", office_sample("xlsx")), ("伪装.xlsx", b"PK"),
                           ("伪装.pdf", b"%PDF-1.4\n%%EOF"), ("伪装.jpg", image_sample("PNG")),
                           ("损坏.png", image_sample("PNG")[:-2]), ("../路径.jpg", jpeg), ("不支持.exe", jpeg)]:
            with self.subTest(invalid=name):
                upload(path, self.owner, name, data, expected=400)
        for field, value in [("Content-Type", "application/json"), ("Origin", "https://other.invalid"),
                             ("X-TradeFinance", "0"), ("X-TradeFinance-Access", "stale")]:
            upload(path, self.owner, "照片.jpg", jpeg, headers={field: value}, expected=403)
        upload(path, "", "照片.jpg", jpeg, expected=401)
        file_request("people", self.owner, jpeg, expected=403)
        request("people", {"extra": "a" * 8192}, self.owner, 413)
        # Send only headers at Waitress's cutoff, so no client-side broken pipe masks a wrong response.
        origin = os.environ["TF_ORIGIN"]
        for endpoint, size, mime in [(path + "/upload", LIMIT+1, "application/octet-stream"),
                                     ("people", 16384, "application/json")]:
            client = http.client.HTTPConnection(origin.removeprefix("http://"), timeout=5)
            try:
                client.request("POST", "/api/" + endpoint, headers={"Content-Length": str(size), "Content-Type": mime})
                self.assertEqual(client.getresponse().status, 413)
            finally:
                client.close()
        token = str(uuid4())
        client = http.client.HTTPConnection(origin.removeprefix("http://"), timeout=5)
        client.request("POST", "/api/" + path + "/upload", pdf[:32768], {
            "Origin": origin, "Cookie": self.owner, "X-TradeFinance": "1", "Content-Type": "application/octet-stream",
            "Content-Length": str(len(pdf)), "X-Request-Id": token, "X-File-Name": "retry.pdf"})
        client.close()
        self.assertEqual(len(list(self.files.iterdir())), 5)
        self.assertEqual(len(request(path, cookie=self.owner)[0]["rows"]), 5)
        retry = upload(path, self.owner, "retry.pdf", pdf, key=token)
        self.assertEqual(file_request(f"{path}/current/{retry}", self.owner), pdf)
        self.assertEqual(len(list(self.files.iterdir())), 6)

    def test_file_scope(self):
        staff, _, session = employee(self.owner, "files", "finance")
        party, other = self.partner(owner=staff["id"])[0], self.partner()[0]
        accounts = f"parties/{party}/accounts"
        account = request(accounts, self.bank_data(1, "001122334455"), self.owner, 201)[0]["id"]
        base = f"attachments/party/{party}"
        license_path, bank = base + "/party_license", base + "/bank_record/" + account
        proof = image_sample("PNG")
        self.rule(staff, "party.read", "all")
        request(license_path, cookie=session, expected=403)
        self.rule(staff, "license.download", "own")
        license_id = upload(license_path, self.owner, "证照.png", proof)
        current = f"{license_path}/current/{license_id}"
        self.assertEqual(file_request(current, session), proof)
        upload(license_path, session, "副本.png", proof, expected=403)
        request(f"{license_path}/{license_id}/remove", {"reason": "撤销", "key": str(uuid4())}, session, 403)
        self.rule(staff, "bank_file.manage", "all")
        self.rule(staff, "bank_file.download", "granted", party)
        request(bank, cookie=session, expected=403)
        self.rule(staff, "bank.read", "granted", party)
        link = upload(bank, session, "敏感资料.png", proof)
        secret_path = bank + "/current/" + link
        self.assertEqual(file_request(secret_path, session), proof)
        foreign = f"attachments/party/{other}/bank_record/{account}"
        request(foreign, cookie=self.owner, expected=403)
        upload(foreign, self.owner, "串户.png", proof, expected=403)
        for wrong in (base + "/bank_record", base + "/mandate/" + account, license_path):
            request(wrong + "/current/" + link, cookie=self.owner, expected=404)
            upload(wrong, self.owner, "串户.png", proof, replace=link, reason="错误关联", expected=409)
            request(wrong + "/" + link + "/remove", {"reason": "测试", "key": str(uuid4())}, self.owner, 409)
        file_id = self.db.execute("SELECT attachment_id FROM tf.attachment_link WHERE id=%s", (link,)).fetchone()[0]
        request(f"{bank}/current/{file_id}", cookie=self.owner, expected=404)
        self.rule(staff, "bank_file.download", "deny")
        for path in [bank, secret_path]:
            response = request(path, cookie=session, expected=403)[0]
            self.assertNotIn("敏感资料", str(response))
        self.assertEqual(file_request(current, session), proof)
        upload(bank, session, "重试.png", proof, expected=403)
        self.rule(staff, "bank_file.download", "all")
        self.rule(staff, "bank.read", "deny")
        request(secret_path, cookie=session, expected=403)
        self.rule(staff, "bank.read", "all")
        new = request(accounts + "/" + account + "/replace", self.bank_data(2, "000011112233"), self.owner, 201)[0]
        self.assertFalse(request(bank, cookie=session)[0]["manage"])
        upload(bank, session, "旧户.png", proof, expected=409)
        self.assertEqual(file_request(secret_path, session), proof)
        request(secret_path.replace(account, new["id"]), cookie=session, expected=404)
        self.rule(staff, "party.read", "deny")
        request(secret_path, cookie=session, expected=403)
        update(self.owner, staff, "disable")
        request(current, cookie=session, expected=401)

    def test_file_replacement(self):
        actor = request("me", cookie=self.owner)[0]
        customer = self.client(actor, "FILES")
        sale = self.draft(customer, actor)
        other = self.draft(customer, actor)
        path = f"attachments/sale/{sale}/contract"
        original, changed = image_sample("PNG"), image_sample("JPEG")
        first = upload(path, self.owner, "合同.png", original)
        duplicate = upload(path, self.owner, "合同.png", original)
        self.assertNotEqual(first, duplicate)
        staff, _, session = employee(self.owner, "files", "finance")
        for action in ("sale.read", "contract.download", "contract.manage"):
            self.rule(staff, action, "granted", sale)
        request(path, cookie=session, expected=403)
        self.rule(staff, "sale.amount", "all")
        request(path, cookie=session, expected=403)
        self.rule(staff, "customer.read", "granted", customer)
        request(path.replace(sale, other), cookie=session, expected=403)
        current, history = path + "/current/", path + "/history/"
        request(current.replace(sale, other) + first, cookie=self.owner, expected=404)
        request(history + first, cookie=session, expected=404)
        options = dict(replace=first, key=str(uuid4()), reason="重新签章")
        upload(path, session, "合同.png", changed, expected=400, **options)
        new_bytes = BytesIO()
        Image.new("RGB", (13, 14), "red").save(new_bytes, "PNG")
        data = new_bytes.getvalue()
        self.db.execute("""
            CREATE FUNCTION tf_control.stop_attachment() RETURNS trigger
            LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'interrupt'; END$$;
            CREATE TRIGGER fail_save AFTER INSERT ON tf.audit_event
            FOR EACH ROW WHEN (NEW.action='attachment.replace') EXECUTE FUNCTION tf_control.stop_attachment()
        """)
        before = set(self.files.iterdir())
        upload(path, session, "合同.png", data, expected=503, **options)
        self.assertEqual(set(self.files.iterdir()), before)
        self.assertEqual(file_request(current + first, session), original)
        self.db.execute("DROP TRIGGER fail_save ON tf.audit_event")
        # The binding succeeded but completion of the idempotency record can still fail.
        self.db.execute("""
            CREATE TRIGGER fail_ack AFTER UPDATE ON tf.request_dedup
            FOR EACH ROW WHEN (NEW.operation='attachment.upload') EXECUTE FUNCTION tf_control.stop_attachment()
        """)
        upload(path, session, "合同.png", data, expected=503, **options)
        self.assertEqual(set(self.files.iterdir()), before)
        self.assertEqual(file_request(current + first, session), original)
        self.db.execute("DROP TRIGGER fail_ack ON tf.request_dedup")
        new = upload(path, session, "合同.png", data, **options)
        self.assertEqual(upload(path, session, "合同.png", data, **options), new)
        self.assertEqual(file_request(current + duplicate, session), original)
        self.assertEqual(file_request(current + new, session), data)
        request(current + first, cookie=session, expected=404)
        self.assertEqual(file_request(history + first, session), original)
        remove = path + "/" + new + "/remove"
        payload = {"key": str(uuid4()), "reason": "合同撤回"}
        request(remove, dict(payload, reason=" "), session, 400)
        self.assertEqual(request(remove, payload, session)[0], request(remove, payload, session)[0])
        request(current + new, cookie=session, expected=404)
        self.assertEqual(file_request(history + new, session), data)
        rows = {r["id"]: r for r in request(path, cookie=session)[0]["rows"]}
        self.assertEqual(len(rows), 3)
        self.assertEqual((rows[first]["reason"], rows[new]["reason"]), ("重新签章", "合同撤回"))
        self.assertTrue(rows[first]["removed_at"] and rows[new]["removed_by"] == staff["display_name"])
        self.assertEqual(self.db.execute("""
            SELECT revision,finance_revision FROM tf.document JOIN tf.sales_order USING(id) WHERE id=%s
        """, (sale,)).fetchone(), (5, 5))
        request(f"sales/{sale}/delete", {"revision": 5}, self.owner, 409)
        self.rule(staff, "sale.amount", "deny")
        request(history + new, cookie=session, expected=403)
        self.assertEqual(len(list(self.files.iterdir())), 3)

    def test_file_recovery(self):
        party, _ = self.partner()
        bank = f"parties/{party}/accounts"
        account = request(bank, self.bank_data(1, "000012349876"), self.owner, 201)[0]["id"]
        path = f"attachments/party/{party}/mandate/{account}"
        original, current = image_sample("PDF", large=True), office_sample("docx")
        old = upload(path, self.owner, "授权书.pdf", original)
        active = upload(path, self.owner, "更新.docx", current, replace=old, reason="更新授权范围")
        history, latest = f"{path}/history/{old}", f"{path}/current/{active}"
        before = request(path, cookie=self.owner)[0]
        self.assertEqual(len(before["rows"]), 2)
        key = self.bank_key.read_bytes()
        self.service.close()
        with serving(directory=self.files, bank_key=key):
            session = login(OWNER, self.owner_password)
            self.assertEqual(file_request(history, session), original)
            self.assertEqual(file_request(latest, session), current)
            staff, password, _ = employee(session, "auditor", "finance")
            self.owner = session
            self.rule(staff, "party.read", "all")
            self.rule(staff, "bank.read", "all")
            self.rule(staff, "bank_file.download", "deny")
        source = self.db.info.dbname
        target = "tf_stage_copy_files"
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        archive, backup, restored = folder / "saved.dump", folder / "backup", folder / "restored"
        run("pg_dump", "-U", "tf_migrator", "-d", source, "-Fc", "-n", "tf", "-n", "tf_release",
            "--exclude-table-data=tf.login_session", "-f", archive)
        shutil.copytree(self.files, backup)
        provision(target, "staging")
        run("pg_restore", "-U", "tf_migrator", "-d", target, "--no-owner", "--single-transaction",
            "--exit-on-error", archive)
        shutil.copytree(backup, restored)
        key_file = folder / "bank.key"
        key_file.write_bytes(key)
        key_file.chmod(0o600)

        def verify(success):
            result = subprocess.run([*SERVER, "verify-files"], capture_output=True, text=True, timeout=10,
                                    env={**os.environ, "TF_BANK_KEY_FILE": str(key_file),
                                         "TF_ATTACHMENT_DIR": str(restored)}, check=False)
            self.assertEqual(result.returncode == 0, success)
            self.assertNotIn("授权书.pdf", result.stdout + result.stderr)
            self.assertNotIn("Traceback", result.stderr)
            if success:
                self.assertIn("原件 2 份", result.stdout)

        verify(True)
        key_file.unlink()
        verify(False)
        key_file.touch(mode=0o600)
        key_file.write_bytes(secrets.token_bytes(32))
        verify(False)
        key_file.write_bytes(key)
        with serving(directory=restored, bank_key=key_file.read_bytes()):
            request(history, cookie=session, expected=401)
            boss = login(OWNER, self.owner_password)
            limited = login("auditor", password)
            request("parties/" + party, cookie=limited)
            request(latest, cookie=limited, expected=403)
            request(history, cookie=limited, expected=403)
            self.assertEqual(request(path, cookie=boss)[0], before)
            self.assertEqual(file_request(latest, boss), current)
            self.assertEqual(file_request(history, boss), original)
            self.assertEqual(request(f"{bank}/{account}/reveal", {}, boss)[0]["number"], "000012349876")
            name = self.db.execute("""
                SELECT f.storage_key FROM tf.attachment f JOIN tf.attachment_link l ON f.id=l.attachment_id WHERE l.id=%s
            """, (old,)).fetchone()[0]
            (restored / name).unlink()
            verify(False)
            request(history, cookie=boss, expected=503)
            shutil.copy2(backup / name, restored / name)
            with (restored / name).open("r+b") as changed:
                changed.write(b"X")
            verify(False)
            request(history, cookie=boss, expected=503)
            self.assertEqual(file_request(latest, boss), current)
            self.assertEqual((self.files / name).read_bytes(), original)
            shutil.copy2(backup / name, restored / name)
            verify(True)
            self.assertEqual(file_request(history, boss), original)
        report("Restored database, private files and bank key into a separate environment. "
               "Current + historical bytes and grants matched. Wrong key, missing and altered originals rejected.")

    def test_unchecked_file_cannot_bind(self):
        party = self.partner()[0]
        actor = request("me", cookie=self.owner)[0]["id"]
        with connect(self.db.info.dbname, APP) as db:
            for state in ("pending", "quarantined", "expired"):
                item = db.execute("""
                    INSERT INTO tf.attachment(storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
                    VALUES(gen_random_uuid()::text,'test.pdf','application/pdf',10,repeat('a',64),%s,%s) RETURNING id
                """, (actor, state)).fetchone()[0]
                with self.subTest(state=state), self.assertRaises(psycopg.errors.CheckViolation):
                    db.execute("""
                        INSERT INTO tf.attachment_link(attachment_id,party_id,purpose,created_by)
                        VALUES(%s,%s,'party_license',%s)
                    """, (item, party, actor))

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


# This is a subset of the original suite, never a separate copy of its tests.
# Match each title exactly and require the same titles in the TAP report.
PARTIES = (
    "发布物只包含正式入口及其资源",
    "老板区分同名供应商、保留冲突输入、调整供货类别并换号",
    "私有附件 · 老板从单位拖入证照、粘贴截图、多选文件，丢失响应只重试失败项",
    "完整账号单独授权，撤权后单位详情仍返回 200，旧页和迟到响应均不再显示完整账号",
    "首屏迟到不能把旧游标带进新筛选，翻页时末行改名会回到首屏",
    "私有附件 · 单独撤销银行资料下载权，旧页面和迟到的清单不再显示敏感文件名",
    "私有附件 · 多选保存时关闭、返回和 Esc 均须等待，重开后每份只保存一次",
    "私有附件 · 保存时权限版本刷新或换人先清空队列，提示核对且不跨账号续传",
    "私有附件 · 拖入未松手、切换落点、拖出、取消和放下只作用于当前区域",
)


def browser_progress(output, *, timed_out=False):
    """Use only static test titles and timings. TAP failures can contain page data."""
    source = (ROOT / "acceptance/accounts/browser.mjs").read_text()
    titles = set(re.findall(r"^(?:(?:scenario|test)\(|  \['[a-z]+', )'([\u4e00-\u9fffA-Za-z0-9 ·、，]+)'", source, re.M))
    starts = {name: int(stamp) for stamp, name in re.findall(r"^TF_BROWSER_START ([0-9]{13}) (.+)$", output, re.M)
              if name in titles}
    command = "python -B -u acceptance/accounts/test_accounts.py --suite browser --case"
    results = re.findall(r"^(ok|not ok) [0-9]+ - (.+)\n  ---\n  duration_ms: ([0-9]+(?:\.[0-9]+)?)$", output, re.M)
    lines = []
    for status, name, duration in results:
        starts.pop(name, None)
        if name in titles:
            lines.append(f"{status} · {name} · {duration} ms")
            if status == "not ok":
                lines.append(f"{command} '^{name}$'")
    if timed_out:
        lines.append(f"浏览器套件 100 秒超时，已结束 {len(results)} 项。未完成的场景仅供定位，原因待核实。")
        for name, stamp in starts.items():
            lines.append(f"未完成 · {name} · {max(0, round(time.time() * 1000) - stamp)} ms")
            lines.append(f"{command} '^{name}$'")
        if not starts:
            lines.append("无可核对的未完成场景")
    return "\n".join(lines)


def browser(*, parties=False, pattern=None):
    command = ["node", "--test-reporter=tap"]
    if parties:
        pattern = "^(?:" + "|".join(map(re.escape, PARTIES)) + ")$"
    if pattern:
        command.append("--test-name-pattern=" + pattern)
    local_origin()
    provision("tf_stage_browser", "staging")
    run(*MANAGE, "migrate")
    password = secret()
    require(operator(password, "init-owner", OWNER, "负责人") == 0, "browser owner initialization")
    with serving(), tempfile.TemporaryDirectory() as folder:
        for name, sample in (("doc.docx", office_sample("docx")), ("sheet.xlsx", office_sample("xlsx")),
                             ("scan.pdf", image_sample("PDF"))):
            (Path(folder) / name).write_bytes(sample)
        try:
            result = subprocess.run([*command, "acceptance/accounts/browser.mjs"],
                                    env={**os.environ, "TF_BROWSER_FILES": folder, "NODE_OPTIONS": ""},
                                    input=password, text=True, capture_output=True, timeout=100, check=False)
        except subprocess.TimeoutExpired as error:
            # TimeoutExpired.stdout is bytes even in text mode and may end mid-character.
            partial = (error.stdout or b"").decode("utf-8", errors="replace")
            raise AssertionError(browser_progress(partial, timed_out=True)) from None
        require(password not in result.stdout + result.stderr, "credential exposed in browser output")
        print(browser_progress(result.stdout), flush=True)
        require(result.returncode == 0, "browser failed")
        counts = dict(re.findall(r"^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$", result.stdout, re.M))
        require(int(counts["tests"]) > 0 and counts["pass"] == counts["tests"]
                and all(counts[key] == "0" for key in ("fail", "cancelled", "skipped", "todo")), "missing browser tests")
        if parties:
            names = re.findall(r"^ok \d+ - (.+)$", result.stdout, re.M)
            require(sorted(names) == sorted(PARTIES), "missing or unexpected party scenarios")
        elif not pattern:
            require(int(counts["tests"]) >= 26, "missing release or browser coverage")
        label = "Party page" if parties else "Local browser selection" if pattern else "Release + Chromium"
        report(f"{label} · {counts['pass']}/{counts['tests']} passed")
        return int(counts["pass"])


def services(case=None):
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(Accounts)
    if case:
        suite = unittest.TestSuite(test for test in suite if test.id().split(".")[-1] == case)
    expected = suite.countTestCases()
    require(expected >= (1 if case else 29), "missing service coverage or unknown test name")
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    require(result.wasSuccessful() and not result.skipped and result.testsRun == expected, "service suite incomplete")
    report(f"Accounts · {result.testsRun}/{expected} passed")
    return result.testsRun


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=["all", "service", "browser", "parties"], default="all")
    parser.add_argument("--case", help="local only: service method name or browser title regex")
    args = parser.parse_args()
    if args.case is not None and (not args.case or args.suite not in ("service", "browser") or os.getenv("CI")):
        parser.error("--case requires a local service or browser selection")
    if args.suite in ("all", "service") and args.case in (None, "test_upgrade"):
        require("TF_BASE_DATABASE" in os.environ, "provide the accepted baseline in TF_BASE_DATABASE")
    with isolated_cluster():
        if args.suite in ("all", "service"):
            count = services(args.case)
        if args.suite != "service":
            count = browser(parties=args.suite == "parties", pattern=args.case)
    if "GITHUB_OUTPUT" in os.environ and args.suite != "all" and not args.case:
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print(f"count={count}", file=output)


if __name__ == "__main__":
    main()
