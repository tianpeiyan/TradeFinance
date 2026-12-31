"""F3.2. Real HTTP requests, synthetic downstream payments on a disposable database."""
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


class Purchases(ServiceCase):
    def setUp(self):
        self.db = self.enterContext(connect(os.environ["TF_DB_NAME"], APP))
        self.db.execute("SET search_path=pg_catalog,tf")
        self.actor = self.get("me")["id"]
        self.vendor = self.supplier()
        self.customer = self.post("customers", {"name": "合成客户"+key(), "contact": "", "owner": self.actor,
                                                "code": "", "key": key()}, 201)["id"]

    def get(self, path, expected=200, cookie=None):
        return self.request(path, cookie=cookie or self.owner, expected=expected)[0]

    def post(self, path, data, expected=200, cookie=None):
        return self.request(path, data, cookie or self.owner, expected)[0]

    def supplier(self):
        return self.post("parties", {"kind": "supplier", "code": "PO-"+key(), "name": "合成工厂", "contact": "",
                                     "categories": [], "short_name": "", "owner": self.actor, "key": key()}, 201)["id"]

    def sale(self, status="approved", number=""):
        identity = self.post("sales", {"number": number, "customer": self.customer, "owner": self.actor,
                                      "currency": "CNY", "date": "2026-10-03", "rate": "1", "amount": "5000",
                                      "description": "配件", "key": key()}, 201)["id"]
        path = "sales/"+identity
        if status != "draft":
            self.do(path, "submit", opinion="", customer_revision=str(self.get(path)["customer_revision"]))
        if status == "approved":
            self.do(path, "approve", opinion="批准销售")
        return self.get(path)

    def form(self, sale=None, **extra):
        data = dict(number="", date="2026-10-04", supplier=self.vendor, currency="CNY", rate="1", amount="3000",
                    deposit_basis="percent", deposit_value="30", description="合成采购", delivery_place="甲库",
                    contact="王", email="vendor@example.test", delivery_date="2026-11-04", coordinator="甲",
                    invoice_required=True, notes="单独装箱", sale=sale["id"] if sale else "",
                    sale_revision=str(sale["revision"]) if sale else "")
        return dict(data, **extra)

    def create(self, sale=None, **extra):
        return "purchases/"+self.post("purchases", self.form(sale, key=key(), **extra), 201)["id"]

    def do(self, path, action, expected=200, cookie=None, **data):
        row = self.get(path)
        if action == "submit" and path.startswith("purchases/"):
            data.setdefault("supplier_revision", str(row["supplier_revision"]))
        payload = dict({"revision": row["revision"], "key": key()}, **data)
        return self.post(path+"/"+action, payload, expected, cookie)

    def race(self, *commands):
        def run(path, data):
            try:
                self.post(path, data)
            except UnexpectedStatus as error:
                return error.status
            return 200

        return sorted(concurrent(self.db, [lambda p=path, d=data: run(p, d) for path, data in commands]))

    @staticmethod
    def files(row):
        return "attachments/purchase/"+row["id"]+"/contract"

    def attach(self, row, name="采购原件.png", expected=201, **options):
        context = {"X-Purchase-Context": quote(row["supplier_id"]+":"+row["number"], safe="")}
        return upload(self.files(row), self.owner, name, image_sample("PNG"), headers=context,
                      expected=expected, **options)

    def submit(self, path):
        link = self.attach(self.get(path))
        self.do(path, "submit", opinion="请核对")
        return link

    def approved(self, sale=None, **extra):
        path = self.create(sale, **extra)
        self.submit(path)
        self.do(path, "approve", opinion="确认")
        return path

    def finance(self, sale):
        return self.db.execute("SELECT finance_revision FROM sales_order WHERE id=%s", (sale["id"],)).fetchone()[0]

    def grant(self, action, scope, *targets):
        self.post("permissions", dict(revision=self.get("permissions")["revision"], kind="person",
                                      target=self.staff["id"], action=action, scope=scope, objects=list(targets)))

    def test_sale_reverse_lookup_and_numbers(self):
        sale = self.sale(number="XS001")
        order = "sales/"+sale["id"]
        self.do(order, "estimate", previous="0", assumption="预算", revenue_cny="5000",
                purchase_cny="3000", direct_cost_cny="0")
        estimates = self.get(order)["estimates"]
        rev = self.finance(sale)
        first = self.create(sale)
        self.assertGreater(self.finance(sale), rev)
        payload = self.form(sale, key=key(), amount="2000")

        def save():
            return self.post("purchases", payload, 201)["id"]

        one, two = concurrent(self.db, [save, save])
        self.assertEqual(one, two)
        second = "purchases/"+one
        self.assertEqual((self.get(first)["number"], self.get(second)["number"]), ("CG-XS001-01", "CG-XS001-02"))
        self.post("purchases", dict(payload, amount="1999"), 409)
        self.post("purchases", dict(payload, key=key(), number=" cg-xs001-01 "), 409)
        rev = self.finance(sale)
        self.attach(self.get(first))
        self.assertGreater(self.finance(sale), rev)
        self.do(first, "submit", opinion="采购申请")
        rev = self.finance(sale)
        self.do(first, "approve", opinion="")
        self.assertGreater(self.finance(sale), rev)
        visible = self.get(order+"/purchases")
        self.assertEqual(visible["count"], 2)
        self.assertEqual({item["id"] for item in visible["rows"]}, {self.get(first)["id"], one})
        self.assertEqual(Decimal(visible["effective_cny"]), 3000)
        self.assertEqual(Decimal(self.get(first)["deposit_amount"]), 900)
        self.submit(second)
        self.do(second, "approve", opinion="")
        totals = self.get(order+"/purchases")
        self.assertEqual((Decimal(totals["effective_cny"]), Decimal(totals["paid_cny"])), (5000, 0))
        self.assertEqual(Decimal(totals["effective_by_currency"]["CNY"]), 5000)
        extras = concurrent(self.db, [lambda: self.create(sale), lambda: self.create(sale)])
        self.assertEqual({self.get(p)["number"] for p in extras}, {"CG-XS001-03", "CG-XS001-04"})
        number = "新销售号-"+key()
        self.do(order, "renumber", number=number, reason="合同号笔误")
        self.assertEqual(self.get(first)["number"], "CG-XS001-01")
        self.assertEqual(self.get(first)["sale_number"], number)
        self.assertEqual(self.post("purchases/search", dict(query=number, status="approved"))["count"], 2)
        self.assertEqual(self.get(order)["estimates"], estimates)

    def test_upload_context_and_supplier_change(self):
        path = self.create()
        before = self.get(path)
        vendor = self.supplier()
        form = self.form(supplier=vendor, currency_confirm="")
        self.do(path, "edit", **form)
        self.attach(before, expected=409)
        changed = self.get(path)
        self.do(path, "edit", **dict(form, number="合同-%-"+key()))
        self.attach(changed, expected=409)
        current = self.get(path)
        self.assertEqual(self.get(self.files(current))["rows"], [])
        upload(self.files(current), self.owner, "无上下文.png", image_sample("PNG"), expected=409)
        request_id = key()
        link = self.attach(current, key=request_id)
        self.assertEqual(self.attach(current, key=request_id), link)
        self.do(path, "edit", 409, **dict(form, supplier=self.vendor))
        self.do(path, "delete", 409)
        self.assertEqual(self.get(path)["supplier_id"], vendor)
        self.assertEqual(file_request(self.files(current)+"/current/"+link, self.owner), image_sample("PNG"))

    def binding(self, path, sale):
        preview = self.get(path+"/binding/"+sale["id"])
        return dict(key=key(), sale=sale["id"], revision=preview["revision"],
                    preview=preview["preview"], reason="核对归属")

    def test_binding_conflicts(self):
        sale, other, pending = self.sale(), self.sale(), self.sale("pending")
        path = self.approved()
        original = self.get(path)
        self.get(path+"/binding/"+pending["id"], 409)
        payload = self.binding(path, sale)
        self.post(path+"/bind", dict(payload, sale=pending["id"]), 409)
        self.post(path+"/bind", dict(payload, sale=other["id"]), 409)
        self.post(path+"/bind", dict(payload, reason=" "), 400)
        self.do("sales/"+sale["id"], "renumber", number="改-"+key(), reason="合同更新")
        self.post(path+"/bind", payload, 409)
        void = self.sale()
        void_path = "sales/"+void["id"]
        invalid = self.binding(path, void)
        self.do(void_path, "void", confirm=void["number"], reason="选错客户")
        self.post(path+"/bind", invalid, 409)
        self.assertEqual(original, self.get(path))
        options = {s["id"]: self.binding(path, s) for s in (sale, other)}
        self.assertEqual(self.race(*[(path+"/bind", data) for data in options.values()]), [200, 409])
        bound = self.get(path)
        self.assertEqual(bound["number"], original["number"])
        self.assertEqual(bound["events"], original["events"])
        self.assertEqual(bound["files"], original["files"])
        self.assertTrue(bound["bound_at"] and bound["bound_by"])
        self.assertEqual(bound["binding_reason"], "核对归属")
        self.post(path+"/bind", options[bound["sale_id"]])
        self.post(path+"/bind", dict(options[bound["sale_id"]], key=key()), 409)
        for target in options:
            expected = [bound["id"]] if target == bound["sale_id"] else []
            self.assertEqual([r["id"] for r in self.get("sales/"+target+"/purchases")["rows"]], expected)
        self.assertEqual(self.db.execute("""
            SELECT count(*) FROM audit_event WHERE document_id=%s AND action='purchase.bind'
        """, (bound["id"],)).fetchone()[0], 1)

    def paid_purchase(self, purchase):
        # Synthetic pre-existing obligations only. No payment command in the application.
        req, line, entries = uuid4(), uuid4(), [uuid4(), uuid4()]
        with self.db.transaction():
            self.db.execute("""
                INSERT INTO document(id,kind,number,biz_date,status,created_by)
                VALUES(%s,'payment_request',next_doc_number('payment_request'),current_date,'draft',%s)
            """, (req, self.actor))
            self.db.execute("""
                INSERT INTO payment_request(id,payee_id,payee_name,currency,rate,requested_amount)
                VALUES(%s,%s,'合成工厂','CNY',1,3000)
            """, (req, self.vendor))
            self.db.execute("""
                INSERT INTO payment_request_line(id,request_id,line_no,nature,purchase_id,line_amount)
                VALUES(%s,%s,1,'goods',%s,3000)
            """, (line, req, purchase))
            for revision, action in enumerate(("submit", "approve"), 1):
                self.db.execute("""
                    INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
                    VALUES(%s,1,%s,%s,%s,'{"fixture":true}')
                """, (req, revision, action, self.actor))
            for entry, amount, fee, request in ((entries[0], 1000, 5, req), (entries[1], 2000, 0, None)):
                self.db.execute("""
                    INSERT INTO document(id,kind,number,biz_date,status,created_by)
                    VALUES(%s,'payment',next_doc_number('payment'),current_date,'posted',%s)
                """, (entry, self.actor))
                self.db.execute("""
                    INSERT INTO cash_entry(id,kind,currency,rate,principal,fee,party_id,party_name,payment_method,request_id)
                    VALUES(%s,'payment','CNY',1,%s,%s,%s,'合成工厂','转账',%s)
                """, (entry, amount, fee, self.vendor, request))
                share = self.db.execute("""
                    INSERT INTO cash_share(entry_id,nature,purchase_id,share_amount,created_by)
                    VALUES(%s,'goods',%s,%s,%s) RETURNING id
                """, (entry, purchase, amount, self.actor)).fetchone()[0]
                self.db.execute("""
                    INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(%s,%s,%s,%s)
                """, (share, line, amount, self.actor))
                self.db.execute("""
                    INSERT INTO attachment_link(document_id,attachment_id,purpose,created_by)
                    SELECT %s,attachment_id,'proof',%s FROM attachment_link
                    WHERE document_id=%s AND purpose='contract' AND removed_at IS NULL
                """, (entry, self.actor, purchase))
        return entries, line

    def test_payment_attribution_and_atomic_rollback(self):
        sale, path = self.sale(), self.approved()
        original = self.get(path)
        po = original["id"]
        stale = self.binding(path, sale)
        entries, line = self.paid_purchase(po)

        def balances():
            return self.db.execute("""
                SELECT (SELECT sum(expense_cny) FROM v_company_cash WHERE entry_id=ANY(%s)),
                       (SELECT difference FROM v_purchase_balance WHERE purchase_id=%s),
                       (SELECT payable_amount FROM v_payment_line_balance WHERE line_id=%s),
                       (SELECT goods_cny FROM v_order_totals WHERE sale_id=%s),
                       (SELECT effective_sale_id::text FROM v_request_line WHERE id=%s)
            """, (entries, po, line, sale["id"], line)).fetchone()

        def history():
            return self.db.execute("""
                SELECT to_jsonb(e),to_jsonb(c),to_jsonb(m),to_jsonb(l),to_jsonb(r),to_jsonb(a),to_jsonb(f),
                       (SELECT count(*) FROM cash_entry),(SELECT sum(expense_cny) FROM v_company_cash)
                FROM cash_entry e JOIN cash_share c ON c.entry_id=e.id JOIN payment_match m ON m.share_id=c.id
                JOIN payment_request_line l ON l.id=m.line_id JOIN payment_request r ON r.id=l.request_id
                JOIN attachment_link a ON a.document_id=e.id JOIN attachment f ON f.id=a.attachment_id
                WHERE e.id=ANY(%s) ORDER BY e.id
            """, (entries,)).fetchall()

        before = history()
        self.assertEqual(len(before), 2)
        self.assertEqual(balances(), (3005, 0, 0, 0, None))
        self.post(path+"/bind", stale, 409)
        self.do(path, "void", 409, confirm=original["number"], reason="错误作废")
        self.assertEqual(set(self.get(path)["dependencies"]), {"实际付款", "付款申请"})
        preview = self.get(path+"/binding/"+sale["id"])
        self.assertEqual((preview["payment_count"], preview["request_count"]), (2, 1))
        self.assertEqual([Decimal(preview[k]) for k in ("paid_cny", "unpaid_amount", "request_due")], [3000, 0, 0])
        payload = self.binding(path, sale)
        revision = self.finance(sale)
        # Inject a failure after both business writes and audit, at dedup completion.
        # Only the disposable cluster's administrator installs/removes the fault.
        with connect(os.environ["TF_DB_NAME"]) as admin:
            admin.execute("""
                CREATE FUNCTION tf_control.stop_bind() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'interrupt synthetic purchase'; END $$;
                CREATE TRIGGER fail_bind AFTER UPDATE ON tf.request_dedup
                FOR EACH ROW WHEN (NEW.operation='purchase.bind') EXECUTE FUNCTION tf_control.stop_bind()
            """)
            try:
                self.post(path+"/bind", payload, 503)
            finally:
                admin.execute("DROP TRIGGER fail_bind ON tf.request_dedup")
        self.assertEqual(balances(), (3005, 0, 0, 0, None))
        self.assertEqual(history(), before)
        self.assertEqual(self.finance(sale), revision)
        self.assertEqual(self.get(path)["revision"], original["revision"])
        self.assertEqual(self.db.execute("""
            SELECT (SELECT count(*) FROM request_dedup WHERE client_key=%s),
                   (SELECT count(*) FROM audit_event WHERE action='purchase.bind' AND document_id=%s)
        """, (payload["key"], po)).fetchone(), (0, 0))
        self.post(path+"/bind", payload)
        self.post(path+"/bind", payload)
        self.assertEqual(balances(), (3005, 0, 0, 3000, sale["id"]))
        self.assertEqual(history(), before)
        self.assertGreater(self.finance(sale), revision)
        self.assertEqual(Decimal(self.get("sales/"+sale["id"]+"/purchases")["paid_cny"]), 3000)
        self.assertEqual(self.get(path)["events"], original["events"])

    def test_currency_and_both_finance_versions(self):
        old, sale = self.sale(), self.sale()
        path = self.create(old, amount="7200", deposit_basis="amount", deposit_value="720")
        versions = (self.finance(old), self.finance(sale))
        form = self.form(sale, amount="7200", deposit_basis="amount", deposit_value="720", currency_confirm="")
        self.do(path, "edit", **form)
        self.assertGreater(self.finance(old), versions[0])
        self.assertGreater(self.finance(sale), versions[1])
        self.assertEqual(self.get("sales/"+old["id"]+"/purchases")["count"], 0)
        previous = self.get(path)
        self.assertEqual((previous["currency"], previous["amount"], previous["deposit_amount"]), ("CNY", "7200", "720"))
        form.update(currency="USD", rate="7.25", amount="1000", deposit_value="100")
        self.do(path, "edit", 400, **form)
        form["currency_confirm"] = json.dumps(["USD", "7.25", "1000", "amount", "100"], separators=(",", ":"))
        for change in ({"amount": "1001"}, {"rate": "7.28"}, {"deposit_value": "120"}, {"deposit_basis": "percent"}):
            self.do(path, "edit", 400, **dict(form, **change))
        self.assertEqual(self.get(path), previous)
        self.do(path, "edit", **form)
        self.submit(path)
        self.do(path, "approve", opinion="")
        self.assertEqual(Decimal(self.get(path)["contract_cny"]), 7250)
        self.approved(sale)
        figures = self.get("sales/"+sale["id"]+"/purchases")
        self.assertEqual(Decimal(figures["effective_cny"]), 10250)
        self.assertEqual({k: Decimal(v) for k, v in figures["effective_by_currency"].items()}, {"USD": 1000, "CNY": 3000})

    def test_early_purchase_requires_owner_and_current_sale(self):
        sale = self.sale("pending")
        path = self.create(sale, amount="2000")
        self.submit(path)
        original = self.get(path)
        self.do(path, "approve", 409, opinion="仅有说明")
        self.do(path, "approve", 400, opinion="", exception_reason="未选择提前采购")
        early = dict(opinion="核对交期", exception_reason=" ", sale_revision=str(sale["revision"]))
        self.do(path, "early", 400, **early)
        early.update(exception_reason="工厂排期")
        self.staff, _, staff = employee(self.owner, "staff-"+key()[:8], "purchase")
        for right in ("purchase.read", "purchase.amount", "purchase.download", "purchase.approve"):
            self.grant(right, "granted", original["id"])
        self.grant("party.read", "granted", self.vendor)
        self.grant("sale.read", "granted", sale["id"])
        self.assertNotIn("early", self.get(path, cookie=staff)["operations"])
        self.do(path, "early", 403, staff, **early)
        self.assertEqual(original, self.get(path))
        self.do(path, "early", **early)
        order = "sales/"+sale["id"]
        self.assertEqual(Decimal(self.get(order+"/purchases")["effective_cny"]), 2000)
        self.assertEqual(self.db.execute("""
            SELECT contract_cny,goods_cny,cash_difference_cny FROM v_order_totals WHERE sale_id=%s
        """, (sale["id"],)).fetchone(), (0, 0, 0))
        another = self.create(sale)
        self.submit(another)
        pending = self.get(another)
        self.do(order, "approve", opinion="")
        self.do(another, "early", 409, **early)
        self.assertEqual(self.get(another)["revision"], pending["revision"])
        self.do(another, "approve", opinion="")
        event, = [e for e in self.get(path)["events"] if e["action"] == "approve"]
        self.assertEqual((event["exception_reason"], event["sale_status"], event["sale_number"]),
                         ("工厂排期", "pending", sale["number"]))
        self.assertEqual(self.get(path)["sale_status"], "approved")
        self.assertEqual(self.get(order)["amount"], "5000")

    def test_round_identity_and_originals(self):
        path = self.create()
        current = self.get(path)
        other = self.create()
        other_link = self.attach(self.get(other))
        self.do(path, "submit", 409, opinion="")
        self.do(path, "submit", 400, opinion="", file=other_link)
        old = self.attach(current, "A.png")
        self.do(path, "submit", opinion="甲")
        first = self.get(path)
        self.attach(first, expected=409)
        self.do(path, "edit", 409, **self.form(currency_confirm=""))
        self.do(path, "reject", 400, opinion=" ")
        self.do(path, "reject", opinion="补签")
        # Only a removed working copy and its submission snapshot remain.
        file_request(self.files(first)+"/"+old+"/remove", self.owner, json.dumps(dict(key=key(), reason="补签")),
                     **{"Content-Type": "application/json", "X-Purchase-Context": quote(
                         first["supplier_id"]+":"+first["number"])})
        self.do(path, "submit", 409, opinion="")
        self.do(path, "edit", **self.form(currency_confirm="", number=key(), amount="3200"))
        active = self.attach(self.get(path), "B.png")
        self.do(path, "submit", opinion="乙")
        second = self.get(path)
        for action in ("approve", "reject", "withdraw"):
            self.do(path, action, 409, opinion="第一轮", revision=first["revision"])
        self.db.execute("UPDATE attachment SET state='quarantined' WHERE id=(SELECT attachment_id FROM attachment_link WHERE id=%s)",
                        (active,))
        self.do(path, "approve", 409, opinion="仅历史原件可用")
        self.db.execute("UPDATE attachment SET state='ready' WHERE id=(SELECT attachment_id FROM attachment_link WHERE id=%s)",
                        (active,))
        self.assertEqual(self.get(path), second)
        payload = dict(key=key(), revision=second["revision"], opinion="已核对")
        self.assertEqual(self.race((path+"/approve", payload), (path+"/approve", dict(payload, key=key()))), [200, 409])
        events = self.get(path)["events"]
        self.assertEqual(len(events), 4)
        rounds = {e["round_no"]: e for e in events if e["action"] == "submit"}
        for no, filename, amount in ((1, "A.png", "3000"), (2, "B.png", "3200")):
            event = rounds[no]
            file, = event["files"]
            self.assertEqual((file["name"], event["contract"]["amount"]), (filename, amount))
            link = self.files(first)+"/round/"+event["id"]+"/"+file["id"]
            self.assertEqual(file_request(link, self.owner), image_sample("PNG"))
            file_request(link.replace(event["id"], rounds[3-no]["id"]), self.owner, expected=404)

    def test_correction_void_and_draft_delete(self):
        sale = self.sale()
        order = "sales/"+sale["id"]
        draft = self.create(sale)
        rev = self.finance(sale)
        self.do(draft, "delete")
        self.get(draft, 403)
        self.assertGreater(self.finance(sale), rev)
        path = self.approved(sale)
        original = self.get(path)
        self.assertIn("采购合同", self.get(order)["dependencies"])
        self.do(order, "void", 409, reason="误录", confirm=sale["number"])
        self.do(path, "correct", 400, amount="3200", deposit_basis="percent", deposit_value="30", reason="")
        self.do(path, "edit", 409, **self.form(currency_confirm="", supplier=self.supplier()))
        rev = self.finance(sale)
        self.do(path, "correct", amount="3200", deposit_basis="percent", deposit_value="30", reason="核对原件")
        self.assertGreater(self.finance(sale), rev)
        new_number = "CG-"+key()
        rev = self.finance(sale)
        self.do(path, "renumber", number=new_number, reason="单号误录")
        self.assertGreater(self.finance(sale), rev)
        current = self.get(path)
        self.assertEqual(Decimal(current["deposit_amount"]), 960)
        self.assertEqual({c["reason"] for c in current["corrections"]}, {"核对原件", "单号误录"})
        self.assertEqual(current["events"], original["events"])
        for event in current["events"]:
            self.assertEqual(Decimal(event["contract"]["deposit_amount"]), 900)
            self.assertEqual(Decimal(event["contract"]["amount"]), 3000)
            self.assertEqual(event["contract"]["number"], original["number"])
        self.do(path, "void", 400, confirm=original["number"], reason="已改号")
        self.do(path, "void", confirm=new_number, reason="重复录入")
        self.assertEqual(Decimal(self.get(order+"/purchases")["effective_cny"]), 0)
        self.assertEqual(self.get(path)["files"], original["files"])
        self.do(path, "submit", 409, opinion="")
        self.post("payees/search", dict(query="", scene="goods", purchase=original["id"], cursor=""), 403)
        self.do(order, "void", reason="错客", confirm=sale["number"])
        self.assertEqual(self.get(order)["status"], "void")
        self.assertEqual(self.get(path)["events"], original["events"])

    def test_permissions_and_rechecks(self):
        sale = self.sale()
        order = "sales/"+sale["id"]
        path = self.create(sale, number="采购-"+key())
        link = self.submit(path)
        original = self.get(path)
        po = original["id"]
        other = self.approved(sale)
        query = dict(query=original["number"], status="")
        self.staff, _, staff = employee(self.owner, "buyer-"+key()[:8], "purchase")
        self.grant("purchase.reference", "granted", po)
        self.grant("purchase.delivery", "granted", sale["id"])
        self.post("purchases/search", query, 403, staff)
        self.post("workbench/purchases", {"query": ""}, 403, staff)
        self.get(path, 403, staff)
        self.get(self.files(original), 403, staff)
        self.get(order+"/purchases", 403, staff)
        self.get(order, 403, staff)
        delivery = self.get(order+"/delivery", cookie=staff)
        self.assertEqual(delivery, dict(products=[], deliveries=[{"delivery_date": "2026-11-04"}]))
        self.grant("party.read", "granted", self.vendor)
        self.grant("purchase.create", "all")
        # Creating a purchase gives the actor no implicit read scope.
        own = self.post("purchases", self.form(key=key()), 201, staff)
        self.get("purchases/"+own["id"], 403, staff)
        self.post("permissions", dict(revision=self.get("permissions")["revision"], kind="person",
                                      target=self.staff["id"], action="purchase.read", scope="own", objects=[]), 409)
        for right in ("purchase.read", "purchase.amount", "purchase.approve", "purchase.download"):
            self.grant(right, "granted", po)
        self.get(other, 403, staff)
        self.assertNotIn("sale_id", self.get(path, cookie=staff))
        self.assertEqual(self.post("purchases/search", dict(query=sale["number"], status=""), cookie=staff)["count"], 0)
        self.get(order+"/purchases", 403, staff)
        self.grant("sale.read", "granted", sale["id"])
        self.assertFalse({"amount", "customer_id", "customer_name", "estimates"} & self.get(order, cookie=staff).keys())
        visible = self.get(order+"/purchases", cookie=staff)
        self.assertEqual([r["id"] for r in visible["rows"]], [po])
        self.assertEqual(Decimal(visible["effective_cny"]), 0)
        active = self.get(path, cookie=staff)
        event, = active["events"]
        base = self.files(active)
        round_file = base+"/round/"+event["id"]+"/"+event["files"][0]["id"]
        self.assertEqual(file_request(round_file, staff), image_sample("PNG"))
        self.assertEqual(self.post("workbench/purchases", {"query": ""}, cookie=staff)["count"], 1)
        upload(base, staff, "无权办理.png", image_sample("PNG"), expected=403)
        self.grant("purchase.approve", "deny")
        self.do(path, "approve", 403, staff, opinion="撤权后审批")
        self.post("workbench/purchases", {"query": ""}, 403, staff)
        self.assertNotIn("events", self.get(path, cookie=staff))
        file_request(round_file, staff, expected=403)
        self.grant("purchase.approve", "granted", po)
        for right in ("purchase.amount", "purchase.download", "party.read"):
            self.grant(right, "deny")
            self.do(path, "approve", 403, staff, opinion="旧页")
            self.get(base, 403, staff)
            file_request(round_file, staff, expected=403)
            file_request(base+"/current/"+link, staff, expected=403)
            limited = self.get(path, cookie=staff)
            self.assertFalse({"events", "files"} & limited.keys())
            self.assertNotIn("approve", limited["operations"])
            self.assertEqual(self.post("workbench/purchases", {"query": ""}, cookie=staff)["count"], 0)
            if right == "purchase.amount":
                for listing in (self.post("purchases/search", query, cookie=staff),
                                self.get(order+"/purchases", cookie=staff)):
                    self.assertFalse({"effective_cny", "effective_by_currency", "paid_cny"} & listing.keys())
                    for row in [limited, *listing["rows"]]:
                        self.assertFalse({"amount", "contract_cny", "rate", "deposit_value", "paid_amount",
                                          "paid_cny", "deposit_amount", "unpaid_amount", "corrections"} & row.keys())
            if right == "party.read":
                self.assertNotIn("supplier_id", limited)
                self.assertEqual(self.post("purchases/search", dict(query=original["supplier_code"], status=""),
                                           cookie=staff)["count"], 0)
            self.grant(right, "granted", self.vendor if right == "party.read" else po)
        self.assertEqual(self.get(path), original)
        self.do(path, "approve", cookie=staff, opinion="核对无误")
        self.assertEqual(self.get(path)["status"], "approved")

    def test_prior_sale_scope_on_withdrawn_round(self):
        first, second = self.sale(), self.sale()
        path = self.create(first, number="独立编号-"+key())
        old = self.attach(self.get(path), "旧销售专属原件.png")
        self.do(path, "submit", opinion="仅旧单可查")
        original = self.get(path)
        event, = original["events"]
        self.do(path, "withdraw", 400, opinion="")
        self.do(path, "withdraw", opinion="销售来源有误")
        self.do(path, "delete", 409)
        self.do(path, "edit", **self.form(second, currency_confirm=""))
        self.staff, _, staff = employee(self.owner, "review-"+key()[:8], "finance")
        for right in ("purchase.read", "purchase.amount", "purchase.download", "purchase.approve"):
            self.grant(right, "granted", original["id"])
        self.grant("party.read", "granted", self.vendor)
        self.grant("sale.read", "granted", second["id"])
        # The same original is still live on this purchase. Its old sale's
        # submission is private, but the authorized current contract stays readable.
        files = self.files(original)
        view = self.get(path, cookie=staff)
        self.assertEqual(view["events"], [])
        self.assertEqual([f["id"] for f in view["files"]], [old])
        self.assertEqual(file_request(files+"/current/"+old, staff), image_sample("PNG"))
        self.do(path, "submit", opinion="沿用原件")
        current = self.get(path, cookie=staff)
        second_round, = current["events"]
        self.assertEqual(current["operations"]["approve"], "")
        second_link = files+"/round/"+second_round["id"]+"/"+second_round["files"][0]["id"]
        self.assertEqual(file_request(second_link, staff), image_sample("PNG"))
        self.do(path, "reject", cookie=staff, opinion="补签")
        self.attach(self.get(path), "新销售原件.png", replace=old, reason="换件")
        self.do(path, "submit", opinion="仅新单可查")
        view = self.get(path, cookie=staff)
        self.assertEqual({e["opinion"] for e in view["events"]}, {"仅新单可查", "沿用原件", "补签"})
        self.assertNotIn(first["number"], str(view))
        original_link = files+"/round/"+event["id"]+"/"+event["files"][0]["id"]
        file_request(original_link, staff, expected=403)
        self.assertNotIn("旧销售专属原件.png", str(self.get(files, cookie=staff)))
        file_request(files+"/history/"+old, staff, expected=404)
        self.assertEqual(file_request(second_link, staff), image_sample("PNG"))
        self.do(path, "approve", cookie=staff, opinion="已核")
        self.grant("sale.read", "granted", first["id"], second["id"])
        self.assertEqual({e["round_no"] for e in self.get(path, cookie=staff)["events"]}, {1, 2, 3})
        self.assertEqual(file_request(original_link, staff), image_sample("PNG"))
        self.assertEqual(file_request(files+"/history/"+old, staff), image_sample("PNG"))

    def test_supplement_after_original_is_quarantined(self):
        path = self.create()
        initial = self.submit(path)
        self.db.execute("""
            UPDATE attachment SET state='quarantined'
            WHERE id=(SELECT attachment_id FROM attachment_link WHERE id=%s)
        """, (initial,))
        self.do(path, "approve", 409, opinion="无可用文件")
        self.do(path, "withdraw", opinion="补有效原件")
        self.do(path, "submit", 409, opinion="不能沿用已隔离原件")
        self.attach(self.get(path), "补交.png")
        self.do(path, "submit", opinion="已补件")
        self.do(path, "approve", opinion="核对通过")
        submitted = {event["round_no"]: event for event in self.get(path)["events"] if event["action"] == "submit"}
        self.assertEqual(submitted[1]["files"], [])
        self.assertEqual([f["name"] for f in submitted[2]["files"]], ["补交.png"])
