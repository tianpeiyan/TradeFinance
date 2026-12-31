"""F3.3 restricted HTTP regressions. Only the isolated fixture injects historical cash."""
import json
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


def key():
    return str(uuid4())


def line(amount, purchase="", sale="", **fields):
    return dict(amount=str(amount), nature="goods" if purchase else "direct" if sale else "indirect",
                purchase=purchase, sale=sale, notes="", **fields)


def account(identity=""):
    return dict(account=identity, holder="", bank_name="", account_number="", account_type="")


class Payments(ServiceCase):
    def setUp(self):
        self.db = self.enterContext(connect(os.environ["TF_DB_NAME"], APP))
        self.db.execute("SET search_path=pg_catalog,tf")
        self.actor = self.call("me")["id"]
        self.vendor = self.party()

    def call(self, path, data=None, status=200, *, cookie=None):
        return self.request(path, data, cookie or self.owner, status)[0]

    def party(self, name="合成供应商"):
        return self.call("parties", dict(kind="supplier", name=name, owner=self.actor, short_name="", categories=[],
                                         code="FK-"+key(), contact="", key=key()), 201)["id"]

    def bank(self, number, personal=False, default=False):
        path = "parties/"+self.vendor
        return self.call(path+"/accounts", dict(revision=self.call(path)["revision"], key=key(), is_default=default,
                         holder="合成个人" if personal else "合成工厂", account_type="personal" if personal else "corporate",
                         bank_name="合成支行", number=number), 201)["id"]

    def disable(self, identity):
        path = "parties/"+self.vendor
        self.call(path+"/accounts/"+identity+"/disable", dict(revision=self.call(path)["revision"], key=key()))

    def source_action(self, path, action, status=200, **data):
        return self.call(path+"/"+action, dict(revision=self.call(path)["revision"], key=key(), **data), status)

    def sale(self, approved=True):
        customer = self.call("customers", dict(key=key(), code="", owner=self.actor, contact="",
                                               name="合成委托方"+key()), 201)["id"]
        target = self.call("sales", dict(key=key(), owner=self.actor, customer=customer, date="2026-11-04",
                           currency="CNY", rate="1", amount="5000", description="合成货物"), 201)["id"]
        path = "sales/"+target
        if approved:
            self.source_action(path, "submit", opinion="", customer_revision=str(self.call(path)["customer_revision"]))
            self.source_action(path, "approve", opinion="同意")
        return self.call(path)

    def purchase(self, sale=None, approved=True, **changes):
        base = dict(key=key(), number="", supplier=self.vendor, date="2026-11-04", delivery_date="",
                    sale=sale["id"] if sale else "", sale_revision=str(sale["revision"]) if sale else "",
                    currency="CNY", rate="1", amount="3000", deposit_basis="", deposit_value="",
                    description="合成合同", delivery_place="", contact="", email="", coordinator="",
                    invoice_required=False, notes="")
        target = self.call("purchases", dict(base, **changes), 201)["id"]
        path = "purchases/"+target
        if approved:
            row = self.call(path)
            upload("attachments/purchase/"+target+"/contract", self.owner, "合同.png", image_sample("PNG"),
                   headers={"X-Purchase-Context": quote(row["supplier_id"]+":"+row["number"], safe="")})
            self.source_action(path, "submit", opinion="", supplier_revision=str(row["supplier_revision"]))
            if sale and sale["status"] != "approved":
                self.source_action(path, "early", opinion="", sale_revision=str(sale["revision"]), exception_reason="备料")
            else:
                self.source_action(path, "approve", opinion="")
        return target

    def form(self, *items, **extra):
        base = dict(key=key(), items=list(items), amount=str(sum(Decimal(i["amount"]) for i in items)),
                    date="2026-11-05", due_date="2026-12-01", currency="CNY", rate="1", payee=self.vendor,
                    payee_name="", method="cash", purpose="合成付款", notes="", **account())
        return dict(base, **extra)

    def create(self, *items, **extra):
        return "payment-requests/"+self.call("payment-requests", self.form(*items, **extra), 201)["id"]

    def command(self, path, action, **extra):
        row = self.call(path)
        data = dict(key=key(), revision=row["revision"])
        if action in ("submit", "approve"):
            data.update(confirmed=True, supplement="", preview=row["preview"], opinion="")
        if action in ("reject", "approve"):
            data.update(files=[])
        if action == "close":
            data.update(preview=row["close_preview"], reason="原户停用")
        return dict(data, **extra)

    def do(self, path, action, status=200, **extra):
        return self.call(path+"/"+action, self.command(path, action, **extra), status)

    def approve(self, path):
        self.do(path, "submit")
        self.do(path, "approve")

    def race(self, *commands):
        def run(path, data, status):
            try:
                return self.call(path, data, status)
            except UnexpectedStatus as error:
                return error.status

        return concurrent(self.db, [lambda args=args: run(*args) for args in commands])

    def test_numbers_cost_and_idempotency(self):
        expense = self.call("payment-requests/search", dict(query="", status=""))["company_expense_cny"]
        sale = self.sale()
        purchase = self.purchase(sale)
        order = "sales/"+sale["id"]
        self.source_action(order, "estimate", previous="0", revenue_cny="5000", purchase_cny="3000",
                           direct_cost_cny="300", assumption="合成试算")
        estimates = self.call(order)["estimates"]
        self.assertEqual(Decimal(estimates[0]["estimate_cny"]), 1700)
        form = self.form(line(900, purchase))
        create = ("payment-requests", form, 201)
        first, retry = self.race(create, create)
        self.assertEqual(first, retry)
        path = "payment-requests/"+first["id"]
        self.assertEqual(self.call(path)["number"], "FK-"+sale["number"]+"-01")
        self.call("payment-requests", dict(form, notes="不同请求"), 409)
        two = self.race(("payment-requests", dict(form, key=key()), 201), ("payment-requests", dict(form, key=key()), 201))
        self.assertEqual({self.call("payment-requests/"+r["id"])["number"] for r in two},
                         {"FK-"+sale["number"]+"-"+n for n in ("02", "03")})
        self.do(path, "submit")
        self.assertEqual(self.call(path)["status"], "pending")
        self.do(path, "approve")
        self.assertEqual(Decimal(self.call(path)["due"]), 900)
        self.assertEqual(Decimal(self.call("purchases/"+purchase)["unpaid_amount"]), 3000)
        self.assertEqual(Decimal(self.call(order)["amount"]), 5000)
        self.assertEqual(self.call(order)["estimates"], estimates)
        result = self.call("payment-requests/search", dict(query=sale["number"], status="due"))
        self.assertEqual([item["id"] for item in result["rows"]], [first["id"]])
        self.assertEqual(Decimal(result["due_cny"]), 900)
        self.assertEqual(Decimal(result["paid_cny"]), 0)
        self.assertEqual(result["company_expense_cny"], expense)
        self.do(path, "void", confirm=self.call(path)["number"], reason="误录")
        self.assertEqual(self.call(path)["status"], "void")
        other = "payment-requests/"+two[0]["id"]
        self.do(other, "delete")
        self.call(other, status=403)

    def test_source_split_negative_lines_and_late_binding(self):
        a, b = self.sale(), self.sale()
        x, y = self.purchase(a), self.purchase(b)
        first, second = line(800, x), line(1200, y)
        mixed = self.create(first, second)
        self.assertRegex(self.call(mixed)["number"], r"^FK-[0-9]{8}$")
        self.approve(mixed)
        for sale, expected in ((a, 800), (b, 1200)):
            own = self.call("sales/"+sale["id"]+"/payment-requests")
            self.assertEqual(Decimal(own["due_cny"]), expected)
            self.assertEqual(Decimal(own["rows"][0]["amount"]), expected)
        self.assertEqual(Decimal(self.call(mixed)["due"]), 2000)
        path = self.create(line(20, sale=a["id"]))
        self.approve(path)
        company = self.create(line(60), payee="", payee_name="临时收款方")
        self.approve(company)
        self.assertIsNone(self.call(company)["lines"][0]["sale_id"])
        self.assertEqual(Decimal(self.call("sales/"+a["id"]+"/payment-requests")["due_cny"]), 820)
        self.source_action("purchases/"+x, "void", 409, reason="误录", confirm=self.call("purchases/"+x)["number"])
        only = self.sale()
        direct = self.create(line(15, sale=only["id"]))
        self.approve(direct)
        self.source_action("sales/"+only["id"], "void", 409, reason="误录", confirm=only["number"])
        self.do(direct, "void", reason="误录", confirm=self.call(direct)["number"])
        self.source_action("sales/"+only["id"], "void", reason="误录", confirm=only["number"])
        self.call("payment-requests", self.form(first, second, amount="1999.99"), 400)
        for amount in ("0", "-1", "0.001"):
            self.call("payment-requests", self.form(first, line(amount, y)), 400)
        same_name = self.purchase(b, supplier=self.party())
        for options in ({}, dict(payee="", payee_name="合成供应商")):
            self.call("payment-requests", self.form(first, line(10, same_name), **options), 400)
        self.call("payment-requests", self.form(first, payee="", payee_name="非供货方"), 400)
        self.call("payment-requests", self.form(first, line(10, self.purchase(currency="USD", rate="7"))), 400)
        voided = self.purchase()
        self.source_action("purchases/"+voided, "void", confirm=self.call("purchases/"+voided)["number"], reason="误录")
        for item in (line(1, self.purchase(approved=False)), line(1, voided), line(1, sale=self.sale(False)["id"])):
            self.call("payment-requests", self.form(first, item), 409)
        early = self.purchase(self.sale(False))
        self.approve(self.create(line(100, early)))
        independent = self.purchase()
        po = "purchases/"+independent
        request = self.create(line(1200, independent))
        self.do(request, "submit")
        preview = po+"/binding/"+b["id"]
        data = dict(sale=b["id"], reason="补关联", preview=self.call(preview)["preview"])
        self.do(request, "approve")
        before = self.call(request)
        self.source_action(po, "bind", 409, **data)
        self.source_action(po, "bind", **dict(data, preview=self.call(preview)["preview"]))
        after = self.call(request)
        self.assertEqual((after["number"], after["events"]), (before["number"], before["events"]))
        self.assertEqual((after["lines"][0]["sale_id"], Decimal(after["due"])), (b["id"], 1200))
        self.assertEqual(Decimal(self.call("sales/"+b["id"]+"/payment-requests")["due_cny"]), 2400)

    def test_risk_currency_concurrency_and_stale_basis(self):
        po = self.purchase(currency="USD", rate="7", amount="1000")
        first, other = [self.create(line(n, po), currency="USD", rate="7.2") for n in (700, 300)]
        self.approve(first)
        self.do(other, "submit")
        last = self.create(line("0.01", po), currency="USD", rate="7.2")
        risk = self.call(last)["risks"][0]
        self.assertEqual([Decimal(risk[k]) for k in ("projected", "excess", "pending", "due", "paid")],
                         [Decimal("1000.01"), Decimal("0.01"), 300, 700, 0])
        self.assertEqual(Decimal(self.call("purchases/"+po)["unpaid_cny"]), 7000)
        self.assertEqual(Decimal(self.call("purchases/"+po+"/payment-requests")["due_cny"]), 5040)
        self.do(last, "submit", 400, confirmed=False)
        stale = self.command(last, "submit")
        self.do(other, "withdraw", opinion="调整")
        self.do(other, "submit")
        self.call(last+"/submit", stale, 409)
        self.do(last, "submit")
        self.assertEqual(Decimal(self.call(last)["risks"][0]["pending"]), 300)
        approval = self.command(last, "approve")
        self.source_action("purchases/"+po, "correct", amount="999", deposit_basis="", deposit_value="", reason="更正")
        self.call(last+"/approve", approval, 409)
        self.assertEqual(Decimal(self.call(last)["risks"][0]["excess"]), Decimal("1.01"))
        for step in ("approve", "submit"):
            if step == "approve":
                targets = [other, last]
            else:
                targets = [self.create(line(50, po), line(30, po), currency="USD") for _ in range(2)]
            results = self.race(*[(path+"/"+step, self.command(path, step), 200) for path in targets])
            self.assertEqual(results.count(409), 1)
            self.assertTrue(any(isinstance(r, dict) and "payment-requests/"+r["id"] in targets for r in results))
            blocked = self.call(targets[results.index(409)])
            self.assertTrue(blocked["risks"][0]["warning"])
            if step == "submit":
                self.assertEqual(Decimal(blocked["risks"][0]["current"]), 80)

    def test_masked_account_and_stopped_account(self):
        original = self.bank("110011002211", personal=True, default=True)
        po = self.purchase()
        path = self.create(line(200, po), account=original, method="bank")
        stale = self.command(path, "submit")
        self.bank("330033004411", default=True)
        self.assertEqual(self.call(path)["account"]["id"], original)
        self.call(path+"/submit", stale)
        approval = self.command(path, "approve")
        self.disable(original)
        self.call(path+"/approve", approval, 409)
        self.do(path, "reject", opinion="请核实新账户")
        number = "05001122003344"
        data = self.form(line(300, po), method="bank", account_number=number, holder="合成户",
                         account_type="personal", bank_name="合成银行")
        self.do(path, "edit", **data)
        self.assertNotIn(number, json.dumps(self.call(path)))
        self.assertEqual(self.call(path+"/reveal", {})["number"], number)
        self.do(path, "edit", 400, **self.form(line(250), payee="", payee_name="其他人", account="keep"))
        self.do(path, "edit", **self.form(line(250, po), method="bank", account="keep"))
        self.approve(path)
        self.assertEqual(self.call(path+"/reveal", {})["number"], number)
        for table in ("payment_request", "request_account", "audit_event", "request_dedup", "approval_event"):
            self.assertNotIn(number, str(self.db.execute(f"SELECT * FROM {table}").fetchall()))
        extra = self.bank("445566778811")
        draft = self.create(line(220), account=extra, method="bank")
        submit = self.command(draft, "submit")
        self.disable(extra)
        self.call(draft+"/submit", submit, 409)

    def paid(self, purchase, amount, request=None):
        entry, share, proof = uuid4(), uuid4(), uuid4()
        with self.db.transaction():
            self.db.execute("""
                INSERT INTO document(id,kind,number,biz_date,status,created_by)
                VALUES(%s,'payment',next_doc_number('payment'),current_date,'posted',%s)
            """, (entry, self.actor))
            self.db.execute("""
                INSERT INTO cash_entry(id,kind,currency,rate,principal,fee,party_id,party_name,payment_method,
                                       request_id,account_id,account_snapshot)
                SELECT %s,'payment','CNY',1,%s,3,a.id,a.name,'合成转账',r.id,r.account_id,r.account_snapshot
                FROM party a LEFT JOIN payment_request r ON r.id=%s WHERE a.id=%s
            """, (entry, amount, request and request["id"], self.vendor))
            self.db.execute("""
                INSERT INTO cash_share(id,entry_id,nature,purchase_id,share_amount,created_by)
                VALUES(%s,%s,'goods',%s,%s,%s)
            """, (share, entry, purchase, amount, self.actor))
            if request:
                self.db.execute("""
                    INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(%s,%s,%s,%s)
                """, (share, request["lines"][0]["id"], amount, self.actor))
            self.db.execute("""
                INSERT INTO attachment(id,storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
                VALUES(%s,%s,'合成付款依据.png','image/png',100,repeat('d',64),%s,'ready')
            """, (proof, proof.hex, self.actor))
            self.db.execute("""
                INSERT INTO attachment_link(attachment_id,document_id,purpose,created_by) VALUES(%s,%s,'proof',%s)
            """, (proof, entry, self.actor))
        return entry

    def voucher(self, entry):
        return self.db.execute("""
            SELECT c.id,c.principal,c.fee,c.account_snapshot,s.id,s.share_amount,m.id,m.matched_amount,
                   l.attachment_id,l.removed_at,d.status
            FROM cash_entry c JOIN document d USING(id) JOIN cash_share s ON s.entry_id=c.id
            LEFT JOIN payment_match m ON m.share_id=s.id JOIN attachment_link l ON l.document_id=c.id
            WHERE c.id=%s
        """, (entry,)).fetchone()

    def test_close_reissue_partial_full_and_roll_back(self):
        for paid in (0, 1000):
            po = self.purchase()
            old = self.bank("0011335566"+str(paid))
            new = self.bank("9911335566"+str(paid))
            path = self.create(line(1200, po), line(1800, po), account=old, method="bank")
            self.approve(path)
            before = self.call(path)
            stale = self.command(path, "close", **account(new))
            if paid:
                entry = self.paid(po, paid, before)
                original = self.voucher(entry)
                self.call(path+"/close", stale, 409)
                self.do(path, "void", 409, reason="不能作废实付", confirm=before["number"])
            self.disable(old)
            self.call(path+"/reveal", {}, 403)
            self.do(path, "edit", 409, **self.form(line(3000, po), account=new, method="bank"))
            original_count = self.db.execute("SELECT count(*) FROM payment_request").fetchone()
            # Same number under a different account ID fails after both writes inside the transaction.
            same_number = self.bank("0011335566"+str(paid))
            self.do(path, "close", 400, **account(same_number))
            self.assertEqual(self.db.execute("SELECT count(*) FROM payment_request").fetchone(), original_count)
            self.assertEqual(self.db.execute("""
                SELECT count(*) FROM audit_event WHERE document_id=%s AND action='payment.close'
            """, (before["id"],)).fetchone()[0], 0)
            self.assertEqual(Decimal(self.call(path)["due"]), 3000-paid)
            command = self.command(path, "close", **account(new))
            attempts = [command, dict(command, key=key())]
            race = self.race(*[(path+"/close", attempt, 200) for attempt in attempts])
            self.assertEqual(race.count(409), 1)
            winner = next(result for result in race if isinstance(result, dict))
            self.assertEqual(self.call(path+"/close", attempts[race.index(winner)]), winner)
            first = self.call(path)
            second_path = "payment-requests/"+winner["id"]
            second = self.call(second_path)
            self.assertEqual([Decimal(first[k]) for k in ("amount", "paid", "due", "closed")],
                             [3000, paid, 0, 3000-paid])
            self.assertEqual(first["events"], before["events"])
            self.assertEqual((second["status"], second["previous"]["id"], first["next"]["id"]),
                             ("draft", first["id"], second["id"]))
            self.assertNotEqual(second["number"], first["number"])
            self.assertEqual([Decimal(item["amount"]) for item in second["lines"]], [1200-paid, 1800])
            self.assertEqual(second["account"]["id"], new)
            self.assertEqual(Decimal(second["risks"][0]["projected"]), 3000)
            self.do(second_path, "delete", 409)
            self.approve(second_path)
            self.assertEqual(Decimal(self.call("purchases/"+po+"/payment-requests")["due_cny"]), 3000-paid)
            if paid:
                self.assertEqual(self.voucher(entry), original)
                self.assertEqual(Decimal(self.call(second_path)["risks"][0]["paid"]), paid)

    def test_unmatched_cash_and_confirmed_supplement(self):
        po = self.purchase()
        path = self.create(line("0.01", po))
        old = self.command(path, "submit")
        entry = self.paid(po, 3000)
        self.call(path+"/submit", old, 409)
        risk = self.call(path)["risks"][0]
        self.assertTrue(risk["full"])
        self.assertEqual([Decimal(risk[k]) for k in ("paid", "projected", "excess")],
                         [3000, Decimal("3000.01"), Decimal("0.01")])
        for stage in ("submit", "approve"):
            self.do(path, stage, 400, supplement=" ")
            self.do(path, stage, 400, confirmed=False, supplement="补差")
            self.do(path, stage, supplement="补差")
        self.assertEqual({e["basis"]["supplement"] for e in self.call(path)["events"]}, {"补差"})
        self.assertEqual(self.voucher(entry)[1:3], (3000, 3))

    def attach(self, path, name, review=False, *, row=None, status=201, **options):
        row = row or self.call(path)
        url = "attachments/payment/"+row["id"]+("/review" if review else "/application")
        return upload(url, self.owner, name+".png", image_sample("PNG"), expected=status,
                      headers={"X-Payment-Context": row["file_context"]}, **options)

    def test_round_file_history_and_conflicting_decisions(self):
        path = self.create(line(150))
        first = self.attach(path, "申请甲")
        self.do(path, "delete", 409)
        self.do(path, "submit")
        pending = self.call(path)
        decision = self.command(path, "approve")
        self.attach(path, "待审不能改件", status=409)
        declined = self.attach(path, "说明", True)
        abandoned = self.attach(path, "未采用", True)
        self.do(path, "reject", 400, opinion="", files=[declined])
        self.do(path, "reject", opinion="换件", files=[declined])
        self.attach(path, "申请乙", replace=first, reason="替换")
        self.do(path, "submit")
        self.call(path+"/approve", decision, 409)
        self.attach(path, "过时审批", True, row=pending, status=409)
        self.do(path, "approve", 409, files=[abandoned])
        proof = self.attach(path, "审批水单", True)
        other = self.create(line(201))
        self.do(other, "submit")
        self.do(other, "approve", 409, files=[proof])
        self.do(path, "approve", 409, files=[proof, proof])
        valid = self.command(path, "approve", files=[proof])
        decision = (path+"/approve", valid, 200)
        self.assertEqual(self.race(decision, decision), [{"id": pending["id"]}]*2)
        final = self.call(path)
        self.assertEqual(len(final["events"]), 4)
        expected = {(1, "submit"): "申请甲.png", (1, "reject"): "说明.png",
                    (2, "submit"): "申请乙.png", (2, "approve"): "审批水单.png"}
        url = "attachments/payment/"+final["id"]+"/application/round/"
        for event in final["events"]:
            file, = event["files"]
            self.assertEqual(file["name"], expected[(event["round_no"], event["action"])])
            self.assertEqual(file_request(url+event["id"]+"/"+file["id"], self.owner), image_sample("PNG"))
        file_request(url+final["events"][0]["id"]+"/"+final["events"][1]["files"][0]["id"],
                     self.owner, expected=404)
        self.assertEqual(self.db.execute("SELECT state FROM attachment WHERE id=%s", (abandoned,)).fetchone()[0],
                         "expired")
        self.assertFalse(self.db.execute("SELECT id FROM cash_entry WHERE request_id=%s", (final["id"],)).fetchall())

    def grant(self, action, scope, *targets, status=200):
        self.call("permissions", dict(revision=self.call("permissions")["revision"], kind="person",
                                     target=self.staff["id"], action=action, scope=scope, objects=list(targets)), status)

    def test_scope_revocation_rollup_and_approval_files(self):
        a, b = self.sale(), self.sale()
        x, y = self.purchase(a), self.purchase(b)
        bank = self.bank("000012345631", personal=True)
        mixed = self.create(line(319, x), line(1211, y), account=bank, method="bank")
        link = self.attach(mixed, "跨单原件")
        self.do(mixed, "submit")
        hidden = self.call(mixed)
        own = self.create(line(200, x))
        self.do(own, "submit")
        self.staff, _, session = employee(self.owner, "approve96", "finance")
        url = "attachments/payment/"+hidden["id"]+"/application"
        search = dict(query="", status="pending")
        self.call("payment-requests/search", search, 403, cookie=session)
        self.grant("sale.read", "granted", a["id"])
        for action in ("purchase.read", "purchase.amount", "party.read", "payee.select", "purchase.reference"):
            self.grant(action, "all")
        self.call(mixed, status=403, cookie=session)
        self.grant("payment.read", "granted", x, status=409)
        self.grant("payment.read", "granted", hidden["id"], self.call(own)["id"])
        summary = self.call("payment-requests/search", search, cookie=session)
        self.assertEqual([item["id"] for item in summary["rows"]], [self.call(own)["id"]])
        self.assertNotIn("due_cny", summary)
        self.assertNotIn("amount", summary["rows"][0]["lines"][0])
        for action in ("amount", "approve", "download", "manage", "reveal", "close"):
            self.grant("payment."+action, "all")
        self.call(mixed, status=403, cookie=session)
        self.call(mixed+"/reveal", {}, 403, cookie=session)
        file_request(url+"/current/"+link, session, expected=403)
        self.call(mixed+"/approve", self.command(mixed, "approve"), 403, cookie=session)
        self.call(own+"/approve", self.command(own, "approve"), 403, cookie=session)
        results = [self.call("payment-requests/search", search, cookie=session),
                   self.call("sales/"+a["id"]+"/payment-requests", cookie=session),
                   self.call("workbench/payment-requests", search, cookie=session), self.call(own, cookie=session)]
        for result in results:
            for text in (hidden["number"], b["number"], "跨单原件", "000012345631", "company_expense_cny"):
                self.assertNotIn(text, str(result))
        self.assertNotIn("risks", results[-1])
        self.assertEqual(self.call("payment-requests/search", dict(search, query=b["number"]), cookie=session)["count"], 0)
        self.grant("sale.read", "granted", a["id"], b["id"])
        review = self.call(mixed, cookie=session)
        self.assertEqual(review["operations"]["approve"], "")
        self.assertEqual(review["account"]["last_four"], "5631")
        self.call(mixed+"/reveal", {}, 403, cookie=session)
        self.grant("bank.read", "granted", self.vendor)
        self.assertEqual(self.call(mixed+"/reveal", {}, cookie=session)["number"], "000012345631")
        submission = review["events"][0]
        original = url+"/round/"+submission["id"]+"/"+submission["files"][0]["id"]
        self.assertEqual(file_request(original, session), image_sample("PNG"))
        stage = upload(url.replace("/application", "/review"), session, "审批依据.png", image_sample("PNG"),
                       headers={"X-Payment-Context": review["file_context"]})
        self.do(mixed, "approve", 409, files=[stage])
        self.grant("payment.approve", "deny")
        self.call(mixed+"/approve", self.command(mixed, "approve", preview=review["preview"], files=[stage]),
                  403, cookie=session)
        self.assertEqual(self.call(mixed)["status"], "pending")
        self.grant("payment.download", "deny")
        file_request(original, session, expected=403)
        self.assertNotIn("跨单原件", str(self.call(mixed, cookie=session)))
        self.do(mixed, "approve")
        self.grant("sale.read", "granted", a["id"])
        self.call(mixed+"/close", self.command(mixed, "close", **account(self.bank("000012345699"))),
                  403, cookie=session)
        due = self.call("workbench/payment-requests", dict(search, status="due"), cookie=session)
        self.assertEqual(due["count"], 0)
        self.assertNotIn("due_cny", due)
        self.assertNotIn(hidden["number"], str(self.call(own, cookie=session)))

    def test_history_scope_after_edit_and_file_replacement(self):
        a, b = self.sale(), self.sale()
        path = self.create(line(8, sale=a["id"]), line(66, sale=b["id"]))
        draft = self.call(path)
        files = "attachments/payment/"+draft["id"]+"/application"
        link = self.attach(path, "之前的原件")
        self.do(path, "submit")
        submit = self.call(path)["events"][0]
        self.do(path, "withdraw", opinion="改来源")
        self.do(path, "edit", 409, **self.form(line(8, sale=a["id"])))
        self.call(files+"/"+link+"/remove", dict(reason="更换来源", key=key()), status=409)
        # Removing an active original, just like uploading one, must bind the displayed subject.
        current = self.attach(path, "新原件", replace=link, reason="更换原件")
        self.do(path, "edit", **self.form(line(66, sale=b["id"], id=draft["lines"][1]["id"]),
                                         line(8, sale=a["id"], id=draft["lines"][0]["id"])))
        self.assertEqual([item["id"] for item in self.call(path)["lines"]],
                         [item["id"] for item in draft["lines"]][::-1])
        self.staff, _, session = employee(self.owner, "history96", "finance")
        for action in ("payment.read", "payment.amount", "payment.download", "payment.handle",
                       "party.read", "payee.select", "sale.read"):
            self.grant(action, "all")
        self.assertEqual(file_request(files+"/history/"+link, session), image_sample("PNG"))
        self.grant("sale.read", "granted", a["id"])
        self.call(path, status=403, cookie=session)
        self.call(files, status=403, cookie=session)
        file_request(files+"/history/"+link, session, expected=403)
        file_request(files+"/round/"+submit["id"]+"/"+submit["files"][0]["id"], session, expected=403)
        file_request(files+"/"+current+"/remove", self.owner, json.dumps(dict(reason="换单", key=key())).encode(),
                     **{"Content-Type": "application/json", "X-Payment-Context": self.call(path)["file_context"]})
        self.do(path, "edit", **self.form(line(8, sale=a["id"])))
        current = self.call(path, cookie=session)
        self.assertEqual(current["events"], [])
        self.assertEqual(self.call(files, cookie=session)["rows"], [])
        file_request(files+"/history/"+link, session, expected=404)
        file_request(files+"/round/"+submit["id"]+"/"+submit["files"][0]["id"], session, expected=403)
        self.call(path+"/submit", self.command(path, "submit", preview=current["preview"]), cookie=session)
        self.assertEqual(self.call(path)["applicant"], self.staff["display_name"])
        self.assertEqual([e["round_no"] for e in self.call(path, cookie=session)["events"]], [2])

    def test_number_does_not_disclose_previous_single_sale(self):
        a, b = self.sale(), self.sale()
        path = self.create(line(80, sale=b["id"]))
        original = self.call(path)["number"]
        self.assertIn(b["number"], original)
        self.do(path, "edit", **self.form(line(90, sale=a["id"])))
        self.assertEqual(self.call(path)["number"], original)
        self.staff, _, session = employee(self.owner, "number96", "finance")
        for action in ("payment.read", "payment.amount", "party.read", "payee.select"):
            self.grant(action, "all")
        self.grant("sale.read", "granted", a["id"])
        self.assertEqual(self.call("payment-requests/search", dict(query=b["number"], status=""), cookie=session)["count"], 0)
        self.assertNotIn(original, str(self.call("sales/"+a["id"]+"/payment-requests", cookie=session)))
        self.call(path, status=403, cookie=session)

    def test_known_numbers_stay_out_of_free_text_and_evidence(self):
        number = "00982300554123"
        separated = "00 9823-0055 4123"
        fields = dict(method="bank", account_type="personal", bank_name="测试银行", holder="合成出纳",
                      account_number=number)
        self.call("payment-requests", self.form(line(120), purpose="转至"+number, **fields), 400)
        path = self.create(line(120), **fields)
        for key_name in ("purpose", "notes"):
            edit = self.form(line(120), method="bank", account="keep")
            edit[key_name] = "转至"+separated
            self.do(path, "edit", 400, **edit)
        self.do(path, "edit", 400, **self.form(dict(line(120), notes=number)))
        self.do(path, "edit", **self.form(line(120), method="bank", account="keep", notes="只留尾号 4123"))
        self.attach(path, "附件"+number, status=400)
        original = self.attach(path, "不含号码")
        self.attach(path, "替换原件", replace=original, reason=number, status=400)
        self.do(path, "submit", 400, opinion=number)
        self.do(path, "submit", 400, supplement=number)
        self.do(path, "submit")
        self.attach(path, "水单"+separated, True, status=400)
        for action in ("withdraw", "reject", "approve"):
            self.do(path, action, 400, opinion="请核对 "+number)
        self.do(path, "approve", 400, supplement=separated)
        self.do(path, "approve", opinion="已核对尾号 4123")
        self.do(path, "void", 400, confirm=self.call(path)["number"], reason=number)
        registered = self.bank(number)
        self.call("payment-requests", self.form(line(180), method="bank", account=registered,
                                               purpose="汇至 "+number), 400)
        directory = self.create(line(180), method="bank", account=registered)
        self.do(directory, "submit", 400, opinion=separated)
        self.approve(directory)
        successor_number = "00982300554124"
        successor = self.bank(successor_number)
        for reason in (number, successor_number):
            self.do(directory, "close", 400, reason=reason, **account(successor))
        self.assertIsNone(self.call(directory)["closed_at"])
        self.staff, _, session = employee(self.owner, "observer96", "finance")
        self.grant("party.read", "all")
        self.grant("payment.read", "granted", self.call(path)["id"])
        listed = self.call("payment-requests/search", dict(query=self.call(path)["number"], status="approved"),
                           cookie=session)
        self.assertEqual(listed["count"], 1)
        self.assertNotIn(number, str(listed))
        for table in ("payment_request", "approval_event", "audit_event", "attachment", "attachment_link"):
            self.assertTrue(all(number not in str(row) and separated not in str(row)
                                for row in self.db.execute(f"SELECT * FROM {table}")))

    def test_reissue_advances_already_paid_source(self):
        a, b = self.sale(), self.sale()
        p, q = self.purchase(a), self.purchase(b)
        former, current = self.bank("11220903001"), self.bank("11220903002")
        path = self.create(line(1200, p), line(1800, q), method="bank", account=former)
        self.approve(path)
        entry = self.paid(p, 1200, self.call(path))
        voucher = self.voucher(entry)
        self.disable(former)

        def versions():
            return [self.db.execute("SELECT finance_revision FROM sales_order WHERE id=%s", (s["id"],)).fetchone()[0]
                    for s in (a, b)]

        before = versions()
        successor = self.do(path, "close", **account(current))
        after = versions()
        self.assertGreater(after[0], before[0])
        self.assertGreater(after[1], before[1])
        new = self.call("payment-requests/"+successor["id"])
        self.assertEqual([item["purchase_id"] for item in new["lines"]], [q])
        self.assertEqual((new["number"], Decimal(new["amount"])), ("FK-"+b["number"]+"-01", 1800))
        self.assertEqual(self.voucher(entry), voucher)
