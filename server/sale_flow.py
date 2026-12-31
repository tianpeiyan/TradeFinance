"""Append-only approval rounds, authorized corrections and independent margin estimates."""
from flask import abort
from psycopg.types.json import Jsonb

from .accounts import Invalid
from .operations import record
from .sale_form import decimal, deposit, items

APPROVAL = {"submit": "pending", "approve": "approved", "reject": "rejected", "withdraw": "draft"}
SNAPSHOT = ("number", "date", "customer_id", "customer_name", "customer_contract_number", "owner", "owner_id",
            "description", "currency", "rate", "amount", "contract_cny", "deposit_basis", "deposit_value",
            "deposit_amount", "payment_terms", "item_total_reason")


def dependencies(db, target):
    rows = db.execute("""
        SELECT DISTINCT category FROM (
            SELECT '采购合同' AS category, id FROM purchase_contract WHERE sale_id=%(id)s
            UNION ALL SELECT '付款申请', request_id FROM payment_request_line WHERE sale_id=%(id)s
            UNION ALL SELECT '出运单', shipment_id FROM shipment_line WHERE sale_id=%(id)s
            UNION ALL SELECT '应收', receivable_id FROM receivable_line WHERE sale_id=%(id)s
            UNION ALL SELECT '资金归属', entry_id FROM cash_share WHERE sale_id=%(id)s AND reversed_at IS NULL
            UNION ALL SELECT '出口结算', id FROM settlement WHERE sale_id=%(id)s
        ) x JOIN document d USING(id) WHERE d.status<>'void' ORDER BY category
    """, {"id": target})
    return [row["category"] for row in rows]


def details(db, person, row):
    target = row["id"]
    row["items"] = items(db, target)
    if "amount" not in row:
        for item in row["items"]:
            del item["amount"]
        return
    if row.pop("margin_read", False):
        row["estimates"] = db.execute("""
            SELECT m.version_no,m.sale_revision,m.revenue_cny,m.purchase_cny,m.direct_cost_cny,m.estimate_cny,
                   m.assumption,m.created_at,u.display_name AS actor
            FROM margin_estimate m JOIN app_user u ON u.id=m.created_by
            WHERE m.sale_id=%s ORDER BY m.version_no DESC
        """, (target,)).fetchall()
    if "customer_id" not in row:
        return
    if "void" in row["operations"] or "correct" in row["operations"]:
        row["dependencies"] = dependencies(db, target)
    # Historical customers can differ from today's selection. Check each round independently.
    if row["approval_history"]:
        row["events"] = db.execute("""
            SELECT e.id,e.round_no,e.revision,e.action,e.occurred_at,u.display_name AS actor,e.opinion,
                   e.basis->'contract' AS contract
            FROM approval_event e JOIN app_user u ON u.id=e.actor_id
            JOIN party p ON p.id::text=e.basis->'contract'->>'customer_id'
            WHERE e.document_id=%s AND permits(%s,'customer.read',p.owner_id,p.id)
            ORDER BY e.round_no DESC, e.revision
        """, (target, person["id"])).fetchall()
    originals_and_changes(db, row)


def originals_and_changes(db, row):
    # Both contract types pin originals to the submission. Only group files into
    # events that survived the caller's historical party and order scope checks.
    target = row["id"]
    if row["contract_files"]:
        files = db.execute("""
            SELECT l.id,l.approval_id,f.original_name AS name FROM attachment_link l
            JOIN attachment f ON f.id=l.attachment_id
            WHERE l.document_id=%s AND l.purpose IN ('contract','approval') AND l.removed_at IS NULL
              AND f.state='ready' ORDER BY l.created_at,l.id
        """, (target,)).fetchall()
        grouped = {}
        for file in files:
            grouped.setdefault(file.pop("approval_id"), []).append(file)
        row["files"] = grouped.get(None, [])
        for event in row.get("events", []):
            if event["action"] == "submit":
                event["files"] = grouped.get(event["id"], [])
    row["corrections"] = db.execute("""
        SELECT a.action,a.reason,a.occurred_at,u.display_name AS actor,
               a.before_state->>'number' AS old_number,a.after_state->>'number' AS new_number,
               a.before_state->>'contract_amount' AS old_amount,a.after_state->>'contract_amount' AS new_amount,
               a.before_state->>'deposit_basis' AS old_basis,a.after_state->>'deposit_basis' AS new_basis,
               a.before_state->>'deposit_value' AS old_value,a.after_state->>'deposit_value' AS new_value,
               a.before_state->>'revision' AS revision
        FROM audit_event a JOIN app_user u ON u.id=a.actor_id
        WHERE a.document_id=%s AND a.action IN ('document.renumber','contract.correct','sale.void','purchase.void')
        ORDER BY a.occurred_at DESC
    """, (target,)).fetchall()


def snapshot(db, row, customer_name):
    contract = {key: str(row[key]) if row[key] is not None else None for key in SNAPSHOT}
    # A round freezes the directory name at submission. Neither a later rename nor
    # a decision changes this value or the original name kept on the order.
    contract["customer_name"] = customer_name
    contract["items"] = [{k: str(v) for k, v in item.items()} for item in items(db, row["id"])]
    return contract


def approval(db, person, row, action, data):
    target = row["id"]
    opinion = data["opinion"].strip()
    if not opinion and action in ("reject", "withdraw"):
        raise Invalid("请填写驳回或撤回原因")
    last = db.execute("""
        SELECT id,revision,round_no,basis FROM approval_event
        WHERE document_id=%s AND action='submit' ORDER BY round_no DESC LIMIT 1
    """, (target,)).fetchone()
    number = last["round_no"] if last else 0
    if action == "submit":
        customer = db.execute("""
            SELECT name,revision FROM party WHERE id=%s AND disabled_at IS NULL FOR SHARE
        """, (row["customer_id"],)).fetchone()
        if not customer or str(customer["revision"]) != data["customer_revision"]:
            abort(409, "客户资料已变更或已停用，请重新打开后核对")
        number += 1
        basis = {"contract": snapshot(db, row, customer["name"])}
    else:
        original = last and last["basis"].get("contract")
        if (not original or last["revision"] + 1 != row["revision"]
                or original != snapshot(db, row, original.get("customer_name"))):
            abort(409, "当前合同与申请版本不一致，请核对")
        basis = last["basis"]
    decide(db, person, row, action, opinion, number, basis)


def advance(db, sale):
    if sale is not None:
        db.execute("UPDATE sales_order SET finance_revision=finance_revision+1 WHERE id=%s", (sale,))


def decide(db, person, row, action, opinion, number, basis, *, purchase=False, exception=None):
    target = row["id"]
    event = db.execute("""
        INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,opinion,basis,exception_reason)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id
    """, (target, number, row["revision"], action, person["id"], opinion, Jsonb(basis), exception)).fetchone()
    if action == "submit":
        # A purchase pins exactly the links verified for this round. A new
        # submission must not pin a quarantined copy from an earlier round.
        links = basis["links"] if purchase else None
        db.execute("""
            INSERT INTO attachment_link(attachment_id,document_id,purpose,approval_id,created_by)
            SELECT attachment_id,document_id,'approval',%s,%s FROM attachment_link
            WHERE document_id=%s AND purpose='contract' AND removed_at IS NULL
              AND (%s::uuid[] IS NULL OR id=ANY(%s::uuid[]))
        """, (event["id"], person["id"], target, links, links))
    advance(db, row.get("sale_id") if purchase else target)
    record(db, person, ("purchase." if purchase else "sale.")+action, target,
           {"revision": row["revision"], "status": row["status"]},
           {"revision": row["revision"]+1, "status": APPROVAL[action], "round": number, "event": str(event["id"])})


def correct(db, person, row, action, data, *, purchase_dependencies=None):
    purchase = purchase_dependencies is not None
    target, reason = row["id"], data["reason"].strip()
    if not reason:
        raise Invalid("请填写更正或作废原因")
    args = dict(id=target, actor=person["id"], reason=reason, revision=row["revision"],
                kind="purchase" if purchase else "sale")
    if action == "void":
        if data["confirm"] != row["number"]:
            raise Invalid("请核对并输入误录采购合同号" if purchase else "请核对并输入误录订单号")
        blocked = purchase_dependencies if purchase else dependencies(db, target)
        if blocked:
            abort(409, "不能作废，仍有" + "、".join(blocked))
        db.execute("""
            INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,
                                    before_state,after_state)
            SELECT %(actor)s,gen_random_uuid(),%(kind)s::text||'.void',%(kind)s,id,id,%(reason)s,
                   jsonb_build_object('number',number,'revision',revision,'status',status),'{"status":"void"}'
            FROM document WHERE id=%(id)s
        """, args)
        db.execute("""
            UPDATE document SET status='void',voided_at=clock_timestamp(),voided_by=%(actor)s,void_reason=%(reason)s
            WHERE id=%(id)s
        """, args)
    elif action == "renumber":
        number = data["number"].strip()
        if not number or number == row["number"]:
            raise Invalid("请填写新的采购合同号" if purchase else "请填写新的订单号")
        args["number"] = number
        db.execute("""
            INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,
                                    before_state,after_state)
            SELECT %(actor)s,gen_random_uuid(),'document.renumber',%(kind)s,id,id,%(reason)s,
                   jsonb_build_object('number',number,'revision',revision),
                   jsonb_build_object('number',%(number)s::text) FROM document WHERE id=%(id)s
        """, args)
        db.execute("UPDATE document SET number=%s WHERE id=%s", (number, target))
    else:
        amount = decimal(data["amount"])
        basis, value = deposit(data, amount)
        if (amount, basis, value) == (row["amount"], row["deposit_basis"], row["deposit_value"]):
            raise Invalid("合同金额和定金没有变化")
        args.update(amount=amount, basis=basis, value=value)
        # The existing guard checks numeric JSON, including nulls, and advances both revisions.
        table = "purchase_contract" if purchase else "sales_order"
        db.execute(f"""
            INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,
                                    before_state,after_state)
            SELECT %(actor)s,gen_random_uuid(),'contract.correct',%(kind)s,id,id,%(reason)s,
                   jsonb_build_object('revision',%(revision)s::int,'contract_amount',contract_amount,
                                      'deposit_basis',deposit_basis,'deposit_value',deposit_value),
                   jsonb_build_object('contract_amount',%(amount)s::numeric,'deposit_basis',%(basis)s::text,
                                      'deposit_value',%(value)s::numeric)
            FROM {table} WHERE id=%(id)s
        """, args)
        db.execute(f"""
            UPDATE {table} SET contract_amount=%(amount)s,deposit_basis=%(basis)s,deposit_value=%(value)s
            WHERE id=%(id)s
        """, args)
        return
    advance(db, row.get("sale_id") if purchase else target)


def estimate(db, person, row, data):
    version = db.execute("SELECT coalesce(max(version_no),0) AS v FROM margin_estimate WHERE sale_id=%s",
                         (row["id"],)).fetchone()["v"]
    if data["previous"] != str(version):
        abort(409, "试算已有新版，请重新打开后核对")
    assumption = data["assumption"].strip()
    if not assumption:
        raise Invalid("请填写本次收入与成本的试算依据")
    revenue = decimal(data["revenue_cny"], zero=True)
    costs = [decimal(data[k], zero=True) if data[k] else None for k in ("purchase_cny", "direct_cost_cny")]
    result = db.execute("""
        INSERT INTO margin_estimate(sale_id,version_no,sale_revision,revenue_cny,purchase_cny,direct_cost_cny,
                                    assumption,created_by) VALUES(%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id
    """, (row["id"], version+1, row["revision"], revenue, *costs, assumption, person["id"])).fetchone()
    record(db, person, "sale.estimate", row["id"], None, {"version": version+1, "estimate": str(result["id"])})
