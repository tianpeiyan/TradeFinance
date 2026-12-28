"""在一次性 PostgreSQL 验收库执行。只允许 tf_ci_ 前缀的空业务库。"""
import os
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import psycopg


def require(ok, message):
    if not ok:
        raise AssertionError(message)


def seed(db):
    with db.transaction():
        db.execute(Path(__file__).with_name("helpers.sql").read_text(encoding="utf-8"))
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
        db.execute("SELECT pg_temp.approve_doc(%s,%s)", (req, actor))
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


def run_pair(a, b, observer, sql, args):
    # 让 A 持锁，确认 B 确实阻塞，再提交 A。不能以 sleep 代替阻塞断言。
    with ThreadPoolExecutor(max_workers=1) as pool:
        with a.transaction():
            first = a.execute(sql, args[0]).fetchone()[0]
            future = pool.submit(b.execute, sql, args[1])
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


if __name__ == '__main__':
    main()
