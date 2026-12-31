"""F3.1. Exercise the real service, including racing decisions and old links."""
import os
from decimal import Decimal
from urllib.parse import quote
from uuid import uuid4

from standalone import ServiceCase
from test_accounts import (
    APP,
    UnexpectedStatus,
    concurrent,
    connect,
    employee,
    file_request,
    image_sample,
    upload,
)


def token():
    return str(uuid4())


class Sales(ServiceCase):
    def setUp(self):
        self.db = self.enterContext(connect(os.environ["TF_DB_NAME"], APP))
        self.db.execute("SET search_path=pg_catalog,tf")
        self.actor = self.read("me")["id"]
        self.customer = self.client()
        self.number = "XS-" + token()
        self.form = {"customer": self.customer, "owner": self.actor, "number": self.number,
                     "date": "2026-12-17", "currency": "CNY", "rate": "1", "amount": "100000",
                     "deposit_basis": "percent", "deposit_value": "30", "payment_terms": "分期",
                     "description": "阀门", "customer_contract_number": "KH-" + token(), "item_total_reason": "样品",
                     "items": [{"id": "", "name": name, "quantity": "2.5", "amount": price}
                               for name, price in (("主机", "98000"), ("附件", "0"))]}
        self.sale = self.post("sales", dict(self.form, key=token()), expected=201)["id"]
        self.path = "sales/" + self.sale
        self.files = "attachments/sale/" + self.sale + "/contract"

    def read(self, path=None, cookie=None, expected=200):
        return self.request(path or self.path, cookie=cookie or self.owner, expected=expected)[0]

    def post(self, path, data, cookie=None, expected=200):
        return self.request(path, data, cookie or self.owner, expected)[0]

    def client(self):
        return self.post("customers", {"key": token(), "owner": self.actor, "name": "客户"+token(),
                                       "code": "", "contact": ""}, expected=201)["id"]

    def do(self, action, expected=200, cookie=None, **args):
        row = self.read()
        if action == "submit":
            args.setdefault("customer_revision", str(row["customer_revision"]))
        data = {"key": token(), "revision": row["revision"], **args}
        return self.post(self.path+"/"+action, data, cookie, expected)

    def search(self, query, cookie=None):
        return self.post("sales/search", {"query": query, "status": ""}, cookie)

    def grant(self, action, scope, *targets):
        self.post("permissions", {"revision": self.read("permissions")["revision"], "kind": "person",
                                  "target": self.staff["id"], "action": action, "scope": scope, "objects": list(targets)})

    def assert_no_posting(self):
        self.assertEqual(self.db.execute("""
            SELECT (SELECT count(*) FROM cash_entry), (SELECT count(*) FROM receivable),
                   (SELECT count(*) FROM settlement)
        """).fetchone(), (0, 0, 0))

    def test_rounds_and_race(self):
        first = image_sample("PNG")
        link = upload(self.files, self.owner, "原件.png", first)
        self.do("submit", opinion="初次提交")
        first_round = self.read()
        self.assertEqual(Decimal(first_round["deposit_amount"]), 30000)
        self.assertEqual(Decimal(self.search(self.number)["effective_cny"]), 0)
        upload(self.files, self.owner, "迟到.png", first, expected=409)
        self.do("reject", opinion=" ", expected=400)
        self.do("reject", opinion="请补签")
        upload(self.files, self.owner, "补签.jpg", image_sample("JPEG"), replace=link, reason="签章")
        self.do("edit", description="补件完毕")
        self.do("submit", opinion="已签章")
        pending = self.read()
        for action in ("approve", "reject"):
            self.post(self.path+"/"+action, {"revision": first_round["revision"], "opinion": "旧页", "key": token()},
                      expected=409)
        self.assertEqual(self.read()["events"], pending["events"])
        self.assertEqual([r["id"] for r in self.post("workbench/search", {"query": self.number})["rows"]], [self.sale])
        self.assertEqual(self.read(self.files)["manage"], False)

        def decide(action):
            try:
                self.post(self.path+"/"+action, {"revision": pending["revision"], "opinion": "已核对", "key": token()})
            except UnexpectedStatus as error:
                return error.status
            return 200

        self.assertEqual(sorted(concurrent(self.db, [lambda: decide("approve"), lambda: decide("approve")])), [200, 409])
        self.assertEqual(decide("reject"), 409)
        approved = self.read()
        self.assertEqual(approved["status"], "approved")
        self.assertEqual(Decimal(self.search(self.number)["effective_cny"]), 100000)
        self.assertEqual(self.post("workbench/search", {"query": self.number})["count"], 0)
        events = approved["events"]
        self.assertEqual({(e["round_no"], e["action"]) for e in events},
                         {(1, "submit"), (1, "reject"), (2, "submit"), (2, "approve")})
        self.assertEqual(len(events), 4)
        self.assertIn("请补签", [e["opinion"] for e in events])
        rounds = {e["round_no"]: e for e in events if e["action"] == "submit"}
        self.assertEqual([f["name"] for f in rounds[2]["files"]], ["补签.jpg"])
        old, = rounds[1]["files"]
        self.assertEqual(old["name"], "原件.png")
        path = self.files+"/round/"+rounds[1]["id"]+"/"+old["id"]
        self.assertEqual(file_request(path, self.owner), first)
        file_request(path.replace(rounds[1]["id"], rounds[2]["id"]), self.owner, expected=404)
        self.assert_no_posting()

    def test_contract_dialog_keeps_original_customer_and_number(self):
        def context(row):
            return {"X-Sale-Context": quote(f"{row['customer_id']}:{row['number']}")}

        data = image_sample("PNG")
        original = self.read()
        form = dict(self.form, items=original["items"], customer=self.client())
        del form["owner"]
        self.do("edit", **form)
        upload(self.files, self.owner, "原客户.png", data, headers=context(original), expected=409)
        changed = self.read()
        form["number"] = "新号-%-" + token()
        self.do("edit", **form)
        upload(self.files, self.owner, "旧单号.png", data, headers=context(changed), expected=409)
        self.assertEqual(self.read(self.files)["rows"], [])
        current = context(self.read())
        key = token()
        link = upload(self.files, self.owner, "新合同.png", data, headers=current, key=key)
        self.assertEqual(upload(self.files, self.owner, "新合同.png", data, headers=current, key=key), link)
        upload(self.files, self.owner, "附页.png", data, headers=current)
        self.assertEqual(len(self.read(self.files)["rows"]), 2)

    def test_correction_and_dependencies(self):
        rows = self.read()["items"]
        form = dict(self.form, items=list(reversed(rows)), customer=self.client(), number="NEW-"+token())
        del form["owner"]
        self.do("edit", **form)
        self.assertEqual(self.read()["items"], form["items"])
        self.assertEqual(self.read()["customer_id"], form["customer"])
        self.assertEqual(self.search(form["customer_contract_number"])["rows"][0]["id"], self.sale)
        self.post("sales", dict(self.form, number=" "+form["number"].lower(), key=token()), expected=409)
        self.do("submit", opinion="")
        self.do("withdraw", opinion="", expected=400)
        self.do("withdraw", opinion="重核")
        self.do("delete", expected=409)
        self.do("edit", description="重核无误")
        self.do("submit", opinion="")
        self.do("approve", opinion="确认")
        original = self.read()
        self.do("edit", **form, expected=409)
        number = "CHANGE-"+token()
        self.do("renumber", number=number, reason="笔误")
        self.do("correct", amount="95000", deposit_basis="amount", deposit_value="25000", reason="核对签字版")
        after = self.read()
        self.assertEqual(after["events"], original["events"])
        self.assertEqual((after["number"], after["amount"], after["deposit_amount"]), (number, "95000", "25000"))
        self.assertEqual(Decimal(self.search(number)["effective_cny"]), 95000)
        self.assertEqual({c["reason"] for c in after["corrections"]}, {"笔误", "核对签字版"})
        with self.db.transaction():
            supplier = self.db.execute("""
                INSERT INTO party(kind,code,name,owner_id,created_by) VALUES('supplier',%s,'工厂',%s,%s) RETURNING id
            """, (token(), self.actor, self.actor)).fetchone()[0]
            purchase = self.db.execute("""
                INSERT INTO document(kind,number,biz_date,status,created_by)
                VALUES('purchase',%s,current_date,'draft',%s) RETURNING id
            """, (token(), self.actor)).fetchone()[0]
            self.db.execute("""
                INSERT INTO purchase_contract(id,sale_id,supplier_id,supplier_name,currency,rate,contract_amount)
                VALUES(%s,%s,%s,'工厂','CNY',1,200)
            """, (purchase, self.sale, supplier))
        self.assertIn("采购合同", self.read()["dependencies"])
        self.assertIn("采购合同", self.do("void", confirm=number, reason="选错客户", expected=409)["error"])
        self.assertEqual(self.read()["status"], "approved")
        self.db.execute("""
            UPDATE document SET status='void',voided_by=%s,voided_at=now(),void_reason='误录' WHERE id=%s
        """, (self.actor, purchase))
        self.do("void", confirm=number, reason="选错客户")
        self.assertEqual(self.read()["status"], "void")
        self.assertEqual(self.read()["events"], original["events"])
        self.assertEqual(Decimal(self.search(number)["effective_cny"]), 0)
        self.assert_no_posting()

    def test_projection_and_estimates(self):
        for version, value in enumerate(("", "0", "300")):
            self.do("estimate", previous=str(version), revenue_cny="5000", purchase_cny="3000",
                    direct_cost_cny=value, assumption="内部试算")
        estimates = self.read()["estimates"]
        self.assertEqual({r["version_no"]: r["estimate_cny"] for r in estimates}, {1: None, 2: "2000", 3: "1700"})
        link = upload(self.files, self.owner, "私有合同.png", image_sample("PNG"))
        self.do("submit", opinion="审批说明")
        self.staff, _, session = employee(self.owner, "staff94", "finance")
        for action in ("sale.read", "sale.amount", "contract.download", "sale.approve", "margin.read", "margin.manage"):
            self.grant(action, "granted", self.sale)
        self.grant("customer.read", "granted", self.customer)
        row = self.read(cookie=session)
        event, = row["events"]
        original = self.files+"/round/"+event["id"]+"/"+event["files"][0]["id"]
        self.assertEqual(row["estimates"], estimates)
        self.assertIn("approve", row["operations"])
        self.grant("sale.approve", "deny")
        self.do("approve", cookie=session, opinion="通过", expected=403)
        limited = self.read(cookie=session)
        self.assertNotIn("approve", limited["operations"])
        self.assertNotIn("events", limited)
        file_request(original, session, expected=403)
        self.grant("sale.approve", "granted", self.sale)
        self.grant("margin.read", "deny")
        self.assertNotIn("estimates", self.read(cookie=session))
        self.assertNotIn("内部试算", str(self.search(self.number, session)))
        self.do("estimate", cookie=session, previous="3", revenue_cny="1", purchase_cny="", direct_cost_cny="",
                assumption="旧页", expected=403)
        self.grant("sale.amount", "deny")
        limited = self.read(cookie=session)
        self.assertFalse(limited.keys() & {"amount", "deposit_value", "deposit_amount", "events", "files", "corrections"})
        self.assertNotIn("amount", limited["items"][0])
        self.assertNotIn("effective_cny", self.search(self.number, session))
        self.do("approve", cookie=session, opinion="通过", expected=403)
        file_request(original, session, expected=403)
        self.grant("sale.amount", "granted", self.sale)
        self.grant("contract.download", "deny")
        self.assertNotIn("私有合同", str(self.read(cookie=session)))
        self.do("approve", cookie=session, opinion="通过", expected=403)
        file_request(original, session, expected=403)
        file_request(self.files+"/current/"+link, session, expected=403)
        self.assertEqual(self.read()["events"], row["events"])
        self.assertEqual(self.read()["estimates"], estimates)
        self.assert_no_posting()

    def test_name_change_and_opposing_decisions(self):
        pending = self.read()
        submit = {"key": token(), "opinion": "核准名称", "revision": pending["revision"],
                  "customer_revision": str(pending["customer_revision"])}

        def rename(name):
            profile = self.read("parties/" + self.customer)
            self.post("parties/" + self.customer + "/edit", {
                "key": token(), "kind": "customer", "name": name, "code": profile["code"],
                "contact": "", "short_name": "", "owner": self.actor,
                "categories": [], "revision": profile["revision"]})

        rename("档案更名甲")
        self.assertEqual(self.read()["customer_name"], pending["customer_name"])
        self.post(self.path+"/submit", submit, expected=409)
        self.assertEqual(self.read()["events"], [])
        submit["customer_revision"] = str(self.read()["customer_revision"])
        self.post(self.path+"/submit", submit)
        self.post(self.path+"/submit", submit)
        self.post(self.path+"/submit", dict(submit, opinion="改变同一请求"), expected=409)
        rename("档案更名乙")
        submitted = self.read()
        event, = submitted["events"]
        self.assertEqual(submitted["customer_name"], pending["customer_name"])
        self.assertEqual(event["contract"]["customer_name"], "档案更名甲")
        self.assertEqual(submitted["current_customer_name"], "档案更名乙")

        def decide(action):
            try:
                self.post(self.path+"/"+action, {"revision": submitted["revision"], "key": token(), "opinion": "已核实"})
            except UnexpectedStatus as error:
                return error.status
            return 200

        self.assertEqual(sorted(concurrent(self.db, [lambda: decide("approve"), lambda: decide("reject")])), [200, 409])
        decided = self.read()
        self.assertEqual(len(decided["events"]), 2)
        self.assertIn(event, decided["events"])
        winner, = [e for e in decided["events"] if e["action"] != "submit"]
        self.assertEqual(decided["status"], {"approve": "approved", "reject": "rejected"}[winner["action"]])
        self.assertEqual(self.db.execute("""
            SELECT count(*) FROM audit_event WHERE document_id=%s AND action IN ('sale.approve','sale.reject')
        """, (self.sale,)).fetchone()[0], 1)
        self.assert_no_posting()

    def test_unchanged_items_belong_to_this_order(self):
        original = self.read()
        another = self.post("sales", dict(self.form, key=token(), number=token(), customer_contract_number=""),
                            expected=201)
        foreign = self.read("sales/" + another["id"])["items"][0]["id"]
        first, second = original["items"]
        form = self.form.copy()
        del form["owner"]
        for invalid in (foreign, first["id"]):
            self.do("edit", **dict(form, items=[first["id"], invalid]), expected=409)
        self.assertEqual(self.read()["revision"], original["revision"])
        self.do("edit", **dict(form, items=[second["id"], first["id"]]))
        self.assertEqual(self.read()["items"], [second, first])
        self.assertEqual(self.db.execute("""
            SELECT after_state->'items' FROM audit_event WHERE document_id=%s AND action='sale.edit'
        """, (self.sale,)).fetchall(), [([second, first],)])
