-- 每种状态均从一份 3000 的原申请和一笔 1000 的实付开始。后三轮用补录后匹配的两行。
BEGIN;
SET LOCAL search_path=tf,pg_catalog;
DO $$
DECLARE
  u uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); vendor uuid:=gen_random_uuid();
  so uuid; req uuid; next_req uuid; line1 uuid; line2 uuid; acct uuid; p uuid; s uuid; s2 uuid;
  corrected uuid; other uuid; file_id uuid; version_id uuid; ar uuid; due uuid; trace_id uuid;
  snap jsonb; allocations jsonb; closed boolean; disabled boolean; old_time timestamptz;
  moving uuid; audit_count bigint; prior_close jsonb;
BEGIN
  INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES(u,'correction','验收','test','correction');
  INSERT INTO party(id,kind,code,name,owner_id,created_by)
    VALUES(buyer,'customer','C','客户',u,u),(vendor,'supplier','V','收款方',u,u);
  FOR i IN 1..6 LOOP
    disabled:=i NOT IN (2,5); closed:=i NOT IN (1,6);
    so:=gen_random_uuid(); req:=gen_random_uuid(); next_req:=gen_random_uuid(); acct:=gen_random_uuid();
    p:=gen_random_uuid(); s:=gen_random_uuid(); s2:=gen_random_uuid(); line1:=gen_random_uuid(); line2:=gen_random_uuid();
    file_id:=gen_random_uuid(); version_id:=gen_random_uuid(); ar:=gen_random_uuid(); due:=gen_random_uuid();
    trace_id:=gen_random_uuid(); other:=gen_random_uuid();
    snap:=jsonb_build_object('account_id',acct,'last_four','1234');
    SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO party_account(id,party_id,account_type,holder,number_encrypted,key_ref,last_four,created_by)
      VALUES(acct,vendor,'corporate','收款方',decode('abcd','hex'),'test','1234',u);
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
      (so,'sale',so::text,current_date,'draft',u),(req,'payment_request',req::text,current_date,'draft',u),
      (ar,'receivable',ar::text,current_date,'draft',u),(p,'payment',p::text,current_date-1,'posted',u);
    INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
      VALUES(so,buyer,'客户','CNY',1,5000,u);
    PERFORM tf_test.approve_doc(so,u);
    INSERT INTO receivable(id,customer_id,currency,rate) VALUES(ar,buyer,'CNY',1);
    INSERT INTO receivable_line(id,receivable_id,sale_id,customer_id,currency,source_kind,source_amount)
      VALUES(due,ar,so,buyer,'CNY','sale',5000);
    UPDATE receivable SET confirmed_by=u,confirmed_at=now() WHERE id=ar;
    UPDATE document SET status='posted' WHERE id=ar;
    INSERT INTO payment_request(id,payee_id,payee_name,account_id,account_snapshot,currency,rate,requested_amount)
      VALUES(req,vendor,'收款方',acct,snap,'CNY',1,3000);
    INSERT INTO payment_request_line(id,request_id,line_no,nature,sale_id,line_amount)
      VALUES(line1,req,1,'direct',so,CASE WHEN i>=4 THEN 1500 ELSE 3000 END);
    IF i>=4 THEN
      INSERT INTO payment_request_line(id,request_id,line_no,nature,sale_id,line_amount)
        VALUES(line2,req,2,'direct',so,1500);
    END IF;
    PERFORM tf_test.approve_doc(req,u);
    INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,payment_method,
                           request_id,account_id,account_snapshot,company_account,bank_reference,entry_reason)
      VALUES(p,'payment','CNY',1,1000,vendor,'收款方','转账',CASE WHEN i<4 THEN req END,acct,snap,'corp-ref',p::text,'核对回单');
    INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by)
      VALUES(s,p,'direct',so,CASE WHEN i>=4 THEN 600 ELSE 1000 END,u);
    INSERT INTO payment_match(share_id,line_id,matched_amount,created_by)
      VALUES(s,line1,CASE WHEN i>=4 THEN 600 ELSE 1000 END,u);
    IF i>=4 THEN
      INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by) VALUES(s2,p,'direct',so,400,u);
      INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(s2,line2,400,u);
    END IF;
    INSERT INTO receipt_writeoff(id,share_id,receivable_line_id,link_kind,applied_amount,created_by)
      VALUES(trace_id,s,due,'trace',500,u);
    INSERT INTO attachment(id,storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
      VALUES(file_id,file_id::text,'proof.pdf','application/pdf',100,repeat('a',64),u,'ready');
    INSERT INTO attachment_link(attachment_id,document_id,purpose,created_by) VALUES(file_id,p,'proof',u);
    INSERT INTO document(id,kind,number,biz_date,status,created_by)
      VALUES(version_id,'settlement',version_id::text,current_date,'posted',u);
    INSERT INTO settlement(id,sale_id,version_no,finance_revision,scope,snapshot,result_cny)
      SELECT version_id,so,1,finance_revision,'full','{"version":1}',-1000 FROM sales_order WHERE id=so;
    INSERT INTO settlement_source(settlement_id,share_id,nature,currency,original_amount,amount_cny,
                                  included_amount,selection_reason,basis)
      SELECT version_id,share_id,nature,currency,share_amount,share_cny,share_amount,'全单',jsonb_build_object('proof',file_id)
      FROM v_order_cash WHERE sale_id=so;
    UPDATE settlement SET sealed_at=now() WHERE id=version_id;
    IF i=6 THEN
      -- 账户和申请都正常。单独解除、重配合法，但同一事务不能拿新归属作更正依据。
      BEGIN
        UPDATE payment_match SET reversed_at=clock_timestamp(),reversed_by=u,reversal_reason='普通归属调整'
          WHERE share_id=s2 AND line_id=line2 AND reversed_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION '普通撤销未生效'; END IF;
        INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(s2,line1,400,u);
        IF NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=line1 AND paid_amount=1000)
           OR NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=line2 AND paid_amount=0)
           OR NOT EXISTS (SELECT FROM v_company_cash WHERE entry_id=p AND expense_cny=1000)
           THEN RAISE EXCEPTION '正常归属调整失败'; END IF;
        PERFORM correct_payment(p,900,u,'混入本次更正',jsonb_build_object(s,500));
        SET CONSTRAINTS ALL IMMEDIATE;
        RAISE EXCEPTION '普通调整与更正混办扩大了原行';
      EXCEPTION WHEN check_violation THEN
        IF position('同笔更正不能另行匹配' IN SQLERRM)=0 THEN RAISE; END IF;
      END;
    END IF;
    IF disabled THEN UPDATE party_account SET disabled_at=now() WHERE id=acct; END IF;
    IF closed THEN
      UPDATE payment_request SET closed_by=u,closed_at=clock_timestamp(),close_reason='关闭余款'
        WHERE id=req RETURNING closed_at INTO old_time;
      INSERT INTO document(id,kind,number,biz_date,status,created_by)
        VALUES(next_req,'payment_request',next_req::text,current_date,'draft',u);
      INSERT INTO payment_request(id,payee_id,payee_name,currency,rate,requested_amount)
        VALUES(next_req,vendor,'收款方','CNY',1,2000);
      INSERT INTO payment_request_line(request_id,line_no,nature,sale_id,line_amount)
        VALUES(next_req,1,'direct',so,2000);
      PERFORM tf_test.approve_doc(next_req,u);
    END IF;
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS ALL DEFERRED;

    BEGIN
      INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(other,'payment',other::text,current_date,'posted',u);
      INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,payment_method,request_id,account_id,account_snapshot)
        VALUES(other,'payment','CNY',1,1,vendor,'收款方','转账',req,acct,snap);
      INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by) VALUES(other,other,'direct',so,1,u);
      INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(other,line1,1,u);
      RAISE EXCEPTION '普通新增绕过停用或关闭';
    EXCEPTION WHEN check_violation THEN
      IF position(CASE WHEN disabled THEN '停用' ELSE '关闭余款' END IN SQLERRM)=0 THEN RAISE; END IF;
    END;
    BEGIN
      UPDATE document SET status='void',voided_at=now(),voided_by=u,void_reason='冒用更正',replaced_by_id=other WHERE id=p;
      RAISE EXCEPTION '客户端可以伪造原单关系';
    EXCEPTION WHEN check_violation THEN IF position('同笔更正' IN SQLERRM)=0 THEN RAISE; END IF; END;
    BEGIN
      PERFORM correct_payment(p,1001,u,'超额','{}');
      RAISE EXCEPTION '扩大原支付';
    EXCEPTION WHEN check_violation THEN IF position('增加' IN SQLERRM)=0 THEN RAISE; END IF; END;
    IF i>=4 THEN
      BEGIN
        PERFORM correct_payment(p,900,u,'把第二行扩大到500',jsonb_build_object(s,400,s2,500),jsonb_build_object(trace_id,400));
        RAISE EXCEPTION '跨行挪额度';
      EXCEPTION WHEN check_violation THEN IF position('扩大原份额' IN SQLERRM)=0 THEN RAISE; END IF; END;
    END IF;
    allocations:=jsonb_build_object(s,CASE WHEN i>=4 THEN 500 ELSE 900 END);
    IF i>=4 THEN
      SELECT count(*) INTO audit_count FROM audit_event;
      SELECT after_state INTO prior_close FROM audit_event WHERE document_id=req AND action='payment.close';
      -- 1 先转挂再更正，2 先更正再转挂，3 撤销原份额、换份额 ID 转挂同一笔钱。
      FOR step IN 1..3 LOOP
        BEGIN
          moving:=s2;
          IF step=2 THEN
            corrected:=correct_payment(p,900,u,'先更正后转挂',allocations);
            SELECT h.id INTO STRICT moving FROM cash_share h JOIN payment_match m ON m.share_id=h.id
              WHERE h.entry_id=corrected AND m.line_id=line2 AND m.reversed_at IS NULL;
          END IF;
          UPDATE payment_match SET reversed_at=clock_timestamp(),reversed_by=u,reversal_reason='转挂复核'
            WHERE share_id=moving AND line_id=line2 AND reversed_at IS NULL;
          IF NOT FOUND THEN RAISE EXCEPTION '缺少原匹配'; END IF;
          IF step=3 THEN
            UPDATE cash_share SET reversed_at=now(),reversed_by=u,reversal_reason='重新分配' WHERE id=s2;
            INSERT INTO cash_share(entry_id,nature,sale_id,share_amount,created_by)
              VALUES(p,'direct',so,400,u) RETURNING id INTO moving;
          END IF;
          INSERT INTO payment_match(share_id,line_id,matched_amount,created_by)
            SELECT moving,id,400,u FROM payment_request_line
            WHERE (closed AND request_id=next_req) OR (NOT closed AND id=line1);
          IF NOT FOUND THEN RAISE EXCEPTION '缺少目标行'; END IF;
          IF step=1 THEN PERFORM correct_payment(p,900,u,'先转挂后更正',allocations); END IF;
          SET CONSTRAINTS ALL IMMEDIATE;
          RAISE EXCEPTION '转挂和更正混办未被拦截 i=%, 顺序=%, 原第一行已付=%, 重申待付=%',i,step,
            (SELECT paid_amount FROM v_payment_line_balance WHERE line_id=line1),
            (SELECT sum(payable_amount) FROM v_payment_line_balance WHERE request_id=next_req);
        EXCEPTION WHEN check_violation THEN
          IF position('不能另行匹配' IN SQLERRM)=0 THEN RAISE; END IF;
        END;
        IF NOT EXISTS (SELECT FROM payment_match WHERE share_id=s AND line_id=line1 AND matched_amount=600 AND reversed_at IS NULL)
          OR NOT EXISTS (SELECT FROM payment_match WHERE share_id=s2 AND line_id=line2 AND matched_amount=400 AND reversed_at IS NULL)
          OR NOT EXISTS (SELECT FROM v_company_cash WHERE entry_id=p AND principal=1000)
          OR NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=line1 AND paid_amount=600)
          OR NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=line2 AND paid_amount=400)
          OR NOT EXISTS (SELECT FROM document WHERE id=p AND status='posted' AND replaced_by_id IS NULL)
          OR NOT EXISTS (SELECT FROM receipt_writeoff WHERE id=trace_id AND share_id=s AND applied_amount=500 AND reversed_at IS NULL)
          OR NOT EXISTS (SELECT FROM v_order_totals WHERE sale_id=so AND latest_settlement_id=version_id
                         AND result_cny=-1000 AND direct_cny=1000 AND NOT needs_review)
          OR (SELECT count(*) FROM audit_event)<>audit_count
          OR (SELECT after_state FROM audit_event WHERE document_id=req AND action='payment.close') IS DISTINCT FROM prior_close
          OR (closed AND (prior_close IS NULL OR NOT EXISTS (SELECT FROM payment_request WHERE id=req AND closed_at=old_time)
             OR (SELECT sum(closed_amount) FROM v_payment_line_balance WHERE request_id=req) IS DISTINCT FROM 2000
             OR NOT EXISTS (SELECT FROM v_payment_line_balance WHERE request_id=next_req AND paid_amount=0 AND payable_amount=2000)))
          THEN RAISE EXCEPTION '拒绝后原交易、匹配、关闭、重申、追溯、结算或审计变化 i=%, 顺序=%',i,step; END IF;
      END LOOP;
    END IF;
    BEGIN
      PERFORM correct_payment(p,900,u,'夹带其他申请行',allocations||jsonb_build_object(other,1));
      RAISE EXCEPTION '允许跨单或跨行';
    EXCEPTION WHEN check_violation THEN IF position('非原单' IN SQLERRM)=0 THEN RAISE; END IF; END;
    IF NOT EXISTS(SELECT FROM v_company_cash WHERE entry_id=p AND expense_cny=1000)
       OR (SELECT sum(paid_amount) FROM v_payment_line_balance WHERE request_id=req) IS DISTINCT FROM 1000
       OR NOT EXISTS(SELECT FROM receipt_writeoff WHERE id=trace_id AND reversed_at IS NULL)
       OR EXISTS(SELECT FROM document WHERE (replaced_by_id IS NOT NULL AND id=p) OR id=other)
       OR EXISTS(SELECT FROM audit_event WHERE document_id=p AND action='payment.correct')
       OR (SELECT needs_review FROM v_order_totals WHERE sale_id=so) IS DISTINCT FROM false THEN
      RAISE EXCEPTION '更正失败未整笔回滚'; END IF;

    corrected:=correct_payment(p,900,u,'核对原回单',allocations);
    SET CONSTRAINTS ALL IMMEDIATE;
    IF (SELECT sum(paid_amount)=900 AND sum(payable_amount)=CASE WHEN closed THEN 0 ELSE 2100 END
        AND sum(closed_amount)=CASE WHEN closed THEN 2100 ELSE 0 END
        FROM v_payment_line_balance WHERE request_id=req) IS DISTINCT FROM true
       OR (i>=4 AND NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=line2 AND paid_amount=400))
       OR (i>=4 AND NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=line1 AND paid_amount=500))
       OR (SELECT sum(expense_cny) FROM v_company_cash) IS DISTINCT FROM i*900
       OR NOT EXISTS(SELECT FROM v_order_totals WHERE sale_id=so AND direct_cny=900 AND result_cny=-1000 AND needs_review)
       OR NOT EXISTS(SELECT FROM settlement_source WHERE settlement_id=version_id AND share_id=s
                      AND basis->>'proof'=file_id::text AND basis->'link_ids' ? trace_id::text)
       OR NOT EXISTS(SELECT FROM attachment_link WHERE document_id=p AND attachment_id=file_id AND removed_at IS NULL)
       OR NOT EXISTS(SELECT FROM receipt_writeoff w JOIN cash_share h ON h.id=w.share_id
                     WHERE h.entry_id=corrected AND w.receivable_line_id=due AND w.applied_amount=500 AND w.reversed_at IS NULL)
       OR NOT EXISTS(SELECT FROM document d JOIN document n ON n.id=d.replaced_by_id JOIN cash_entry e ON n.id=e.id
          WHERE d.id=p AND d.status='void' AND n.id=corrected AND n.biz_date=d.biz_date AND n.number<>d.number
          AND e.principal=900 AND e.party_id=vendor AND e.account_id=acct AND e.account_snapshot=snap
          AND e.bank_reference=p::text AND e.entry_reason='核对回单' AND e.currency='CNY'
          AND e.request_id IS NOT DISTINCT FROM CASE WHEN i<4 THEN req END)
       OR NOT EXISTS(SELECT FROM audit_event WHERE action='payment.correct' AND document_id=p
          AND before_state->>'principal'='1000' AND after_state->>'entry_id'=corrected::text)
       OR NOT EXISTS(SELECT FROM party_account WHERE id=acct AND (disabled_at IS NOT NULL)=disabled)
    THEN RAISE EXCEPTION '更正后的金额、原交易、追溯、凭证或历史结算异常 %',i; END IF;
    IF closed AND (NOT EXISTS(SELECT FROM payment_request WHERE id=req AND closed_at=old_time AND close_reason='关闭余款')
      OR NOT EXISTS(SELECT FROM v_payment_line_balance WHERE request_id=next_req AND payable_amount=2000)
      OR (SELECT sum((x->>'closed')::numeric) FROM audit_event a, jsonb_array_elements(a.after_state->'lines') x
          WHERE a.action='payment.close' AND a.document_id=req) IS DISTINCT FROM 2000) THEN
      RAISE EXCEPTION '原关闭依据或重申金额变化'; END IF;
    BEGIN
      PERFORM correct_payment(p,900,u,'重复',allocations);
      RAISE EXCEPTION '允许再次更正原付款';
    EXCEPTION WHEN check_violation THEN IF position('有效原付款' IN SQLERRM)=0 THEN RAISE; END IF; END;
    IF i>=4 THEN
      BEGIN
        UPDATE payment_match m SET reversed_at=now(),reversed_by=u,reversal_reason='改挂新申请'
          FROM cash_share h WHERE m.share_id=h.id AND h.entry_id=corrected AND m.line_id=line2
          RETURNING m.share_id INTO other;
        INSERT INTO payment_match(share_id,line_id,matched_amount,created_by)
          SELECT other,id,400,u FROM payment_request_line
           WHERE (closed AND request_id=next_req) OR (NOT closed AND id=line1);
        RAISE EXCEPTION '补录后匹配的更正款被转挂到新申请';
      EXCEPTION WHEN check_violation THEN IF position('不能另行匹配' IN SQLERRM)=0 THEN RAISE; END IF; END;
    END IF;
  END LOOP;
END $$;
ROLLBACK;
