"""在一次性 PostgreSQL 验收库执行。只允许 tf_ci_ 前缀的空业务库。"""
import os
import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg


def require(ok, message):
    if not ok:
        raise AssertionError(message)


def seed(db):
    with db.transaction():
        db.execute("""
          INSERT INTO app_user(login,display_name,identity_provider,identity_subject)
          VALUES ('race','并发验收','test','race')
        """)
        actor = db.execute("SELECT id FROM app_user").fetchone()[0]
        req, line = uuid4(), uuid4()
        db.execute("""INSERT INTO document(id,kind,number,biz_date,status,created_by)
          VALUES (%s,'payment_request','RACE',current_date,'draft',%s)""", (req, actor))
        db.execute("""INSERT INTO payment_request(id,payee_name,currency,rate,requested_amount)
          VALUES (%s,'同一收款方','CNY',1,100)""", (req,))
        db.execute("""INSERT INTO payment_request_line(id,request_id,line_no,nature,line_amount)
          VALUES (%s,%s,1,'indirect',100)""", (line, req))
        db.execute("SELECT tf_test.approve_doc(%s,%s)", (req, actor))
        shares = []
        for i in range(2):
            payment, share = uuid4(), uuid4()
            db.execute("""INSERT INTO document(id,kind,number,biz_date,status,created_by)
              VALUES (%s,'payment',%s,current_date,'posted',%s)""", (payment, f'PAY-{i}', actor))
            db.execute("""INSERT INTO cash_entry(id,kind,currency,rate,principal,party_name,payment_method)
              VALUES (%s,'payment','CNY',1,70,'同一收款方','银行转账')""", (payment,))
            db.execute("""INSERT INTO cash_share(id,entry_id,nature,share_amount,created_by)
              VALUES (%s,%s,'indirect',70,%s)""", (share, payment, actor))
            shares.append(share)
    return [(share, line, actor) for share in shares]


def run_pair(a, b, observer, sql, args, competing_sql=None):
    # 让 A 持锁，确认 B 确实阻塞，再提交 A。不能以 sleep 代替阻塞断言。
    with ThreadPoolExecutor(max_workers=1) as pool:
        with a.transaction():
            first = a.execute(sql, args[0]).fetchone()[0]
            future = pool.submit(b.execute, competing_sql or sql, args[1])
            limit = time.monotonic() + 6
            while True:
                blockers = observer.execute("SELECT pg_blocking_pids(%s)",
                                            (b.info.backend_pid,)).fetchone()[0]
                if a.info.backend_pid in blockers:
                    break
                require(time.monotonic() < limit and not future.done(), "未观察到预期的并发锁等待")
                time.sleep(0.02)
        return first, future


def main():
    dsn = os.environ['TF_TEST_DSN']
    def connect():
        return psycopg.connect(dsn, autocommit=True)

    with connect() as a, connect() as b, connect() as observer:
        for conn in (a, b, observer):
            require(conn.info.dbname.startswith('tf_ci_'), '只能在一次性验收库中运行')
            require(conn.execute("""SELECT EXISTS (SELECT FROM tf_control.target WHERE environment='ci'
                       AND db_name=current_database() AND current_user='tf_runtime')""").fetchone()[0],
                    '需要验收环境和受限运行账号')
            conn.execute("SET search_path=tf,pg_catalog")
            conn.execute("SET statement_timeout='12s'")
            conn.execute("SET default_transaction_isolation='read committed'")
        require(a.execute("SELECT NOT EXISTS (SELECT FROM app_user)").fetchone()[0],
                '需要全新验收库')
        pair = seed(a)
        sql = """INSERT INTO payment_match(share_id,line_id,matched_amount,created_by)
                 VALUES (%s,%s,70,%s) RETURNING id"""
        _, second = run_pair(a, b, observer, sql, pair)
        try:
            second.result()
        except psycopg.errors.CheckViolation as err:
            require("关联金额超过" in str(err), str(err))
        else:
            raise AssertionError('第二笔超额关联未被阻止')
        totals = a.execute("""SELECT paid_amount,payable_amount,
                    (SELECT sum(expense_cny) FROM v_company_cash) FROM v_payment_line_balance""").fetchone()
        require(totals == (70, 30, 140), str(totals))
        print("并发匹配通过。申请已付 70，剩余 30，两笔既有支出合计 140。")
        first, second = run_pair(a, b, observer, "SELECT next_doc_number('payment_request')", [(), ()])
        result = (first, second.result().fetchone()[0])
        require(result == ('FK-00000001','FK-00000002'), str(result))
        print("并发取号通过。", *result)

        # 将未匹配的 70 拆出能合法占用余额的 30，关闭先获得锁，竞争方随后核对最新状态。
        other, line, actor = pair[1]
        with a.transaction():
            entry = a.execute("""UPDATE cash_share SET reversed_at=now(),reversed_by=%s,
                reversal_reason='拆分' WHERE id=%s RETURNING entry_id""", (actor, other)).fetchone()[0]
            share = uuid4()
            a.execute("""INSERT INTO cash_share(id,entry_id,nature,share_amount,created_by,split_from_id)
                VALUES (%s,%s,'indirect',30,%s,%s),(gen_random_uuid(),%s,'indirect',40,%s,%s)""",
                (share,entry,actor,other,entry,actor,other))
        close = """UPDATE payment_request SET closed_at=now(),closed_by=%s,close_reason='账户变更'
                   WHERE id=(SELECT request_id FROM payment_request_line WHERE id=%s) RETURNING id"""
        match = """INSERT INTO payment_match(share_id,line_id,matched_amount,created_by)
                   VALUES (%s,%s,30,%s) RETURNING id"""
        _, second = run_pair(a, b, observer, close, [(actor,line),(share,line,actor)], match)
        try:
            second.result()
        except psycopg.errors.CheckViolation as err:
            require("关闭余款" in str(err), str(err))
        else:
            raise AssertionError('等待期间申请已关闭，仍被关联')
        amounts = a.execute("""SELECT paid_amount,payable_amount,closed_amount,
                    (SELECT sum(expense_cny) FROM v_company_cash) FROM v_payment_line_balance""").fetchone()
        require(amounts == (70, 0, 30, 140), str(amounts))
        print("并发关闭与匹配通过。已付 70，待付 0，关闭 30。")


if __name__ == '__main__':
    main()
