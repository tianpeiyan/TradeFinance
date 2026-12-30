-- F0 复核。与其他用例一样，在空业务库同一连接先执行 helpers.sql。
BEGIN;
SET LOCAL search_path=tf,pg_catalog;
DO $$
DECLARE
  u uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); vendor uuid:=gen_random_uuid();
  so uuid:=gen_random_uuid(); po uuid:=gen_random_uuid(); att uuid:=gen_random_uuid();
  r uuid:=gen_random_uuid(); r2 uuid:=gen_random_uuid(); l uuid:=gen_random_uuid();
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); p uuid:=gen_random_uuid();
  q uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); sub uuid:=gen_random_uuid();
  deposit uuid:=gen_random_uuid(); replacement uuid:=gen_random_uuid();
  acct1 jsonb:='{"last_four":"1001"}'; acct2 jsonb:='{"last_four":"1002"}';
BEGIN
  INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES(u,'review','验收','test',u::text);
  INSERT INTO party(id,kind,code,name,owner_id,created_by)
    VALUES(buyer,'customer','C','客户',u,u),(vendor,'supplier','V','供货方',u,u);
  INSERT INTO party_account(id,party_id,account_type,holder,number_encrypted,key_ref,last_four,created_by)
    VALUES(a,vendor,'corporate','甲',decode('abcd','hex'),'test','1001',u),
          (b,vendor,'personal','乙',decode('bcde','hex'),'test','1002',u);

  -- 先验证有效依赖仍挡住作废，再按逆序解除。历史单据保留，不能重新引用已作废订单。
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
    (so,'sale','OLD-S',current_date,'draft',u),(po,'purchase','OLD-P',current_date,'draft',u),
    (r,'payment_request','OLD-R',current_date,'draft',u);
  INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
    VALUES(so,buyer,'客户','CNY',1,5000,u);
  INSERT INTO purchase_contract(id,supplier_id,supplier_name,currency,rate,contract_amount,sale_id)
    VALUES(po,vendor,'供货方','CNY',1,3000,so);
  INSERT INTO attachment(id,storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
    VALUES(att,att::text,'contract.pdf','application/pdf',100,repeat('a',64),u,'ready');
  INSERT INTO attachment_link(attachment_id,document_id,purpose,created_by) VALUES(att,po,'contract',u);
  PERFORM tf_test.approve_doc(so,u);
  PERFORM tf_test.approve_doc(po,u);
  INSERT INTO payment_request(id,payee_id,payee_name,currency,rate,requested_amount)
    VALUES(r,vendor,'供货方','CNY',1,3000);
  INSERT INTO payment_request_line(request_id,line_no,nature,purchase_id,line_amount)
    VALUES(r,1,'goods',po,3000);
  PERFORM tf_test.approve_doc(r,u);
  SET CONSTRAINTS ALL IMMEDIATE;
  BEGIN
    UPDATE document SET status='void',voided_by=u,voided_at=now(),void_reason='误建' WHERE id=po;
    RAISE EXCEPTION '有效申请仍在，采购却可作废';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE document SET status='void',voided_by=u,voided_at=now(),void_reason='误建' WHERE id=r;
  UPDATE document SET status='void',voided_by=u,voided_at=now(),void_reason='误建' WHERE id=po;
  UPDATE document SET status='void',voided_by=u,voided_at=now(),void_reason='误建' WHERE id=so;
  IF (SELECT count(*) FROM document WHERE status='void')<>3 THEN RAISE EXCEPTION '历史单据缺失'; END IF;
  SET CONSTRAINTS ALL DEFERRED;
  BEGIN
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(t,'purchase','X',current_date,'draft',u);
    INSERT INTO purchase_contract(id,supplier_id,supplier_name,currency,rate,contract_amount,sale_id)
      VALUES(t,vendor,'供货方','CNY',1,1,so);
    RAISE EXCEPTION '作废销售仍可新增采购';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- 销售待批，例外提前采购。申请 3000，实付 1000 后收款账户停用。
  so:=gen_random_uuid(); po:=gen_random_uuid(); r:=gen_random_uuid();
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
    (so,'sale','S',current_date,'draft',u),(po,'purchase','P',current_date,'draft',u),
    (r,'payment_request','R',current_date,'draft',u);
  INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
    VALUES(so,buyer,'客户','CNY',1,5000,u);
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
    VALUES(so,1,1,'submit',u,'{"number":"S"}');
  INSERT INTO purchase_contract(id,supplier_id,supplier_name,currency,rate,contract_amount,sale_id)
    VALUES(po,vendor,'供货方','CNY',1,3000,so);
  INSERT INTO attachment_link(attachment_id,document_id,purpose,created_by) VALUES(att,po,'contract',u);
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
    VALUES(po,1,1,'submit',u,'{"number":"P"}');
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis,exception_reason)
    VALUES(po,1,2,'approve',u,'{"number":"P"}','提前备料');
  INSERT INTO payment_request(id,payee_id,payee_name,account_id,account_snapshot,currency,rate,requested_amount)
    VALUES(r,vendor,'供货方',a,acct1,'CNY',1,3000);
  INSERT INTO payment_request_line(id,request_id,line_no,nature,purchase_id,line_amount)
    VALUES(l,r,1,'goods',po,3000);
  PERFORM tf_test.approve_doc(r,u);
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(p,'payment','P1',current_date,'posted',u);
  INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,payment_method,request_id,account_id,account_snapshot)
    VALUES(p,'payment','CNY',1,1000,vendor,'供货方','转账',r,a,acct1);
  INSERT INTO cash_share(id,entry_id,nature,purchase_id,share_amount,created_by) VALUES(p,p,'goods',po,1000,u);
  INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(p,l,1000,u);
  SET CONSTRAINTS ALL IMMEDIATE;
  IF NOT EXISTS (SELECT FROM v_order_totals WHERE sale_id=so AND sale_status='pending'
     AND contract_cny=0 AND goods_cny=1000) THEN RAISE EXCEPTION '待批订单漏记提前采购实付'; END IF;
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
    SELECT so,1,revision,'approve',u,'{"number":"S"}' FROM document WHERE id=so;
  IF NOT EXISTS (SELECT FROM v_order_totals WHERE sale_id=so AND sale_status='approved'
     AND contract_cny=5000 AND goods_cny=1000) OR (SELECT sum(expense_cny) FROM v_company_cash) IS DISTINCT FROM 1000
     THEN RAISE EXCEPTION '审批后提前采购实付被改变或重复计算'; END IF;
  UPDATE party_account SET disabled_at=now() WHERE id=a;
  BEGIN
    UPDATE payment_request SET account_id=b,account_snapshot=acct2,closed_by=u,closed_at=now(),close_reason='换户' WHERE id=r;
    RAISE EXCEPTION '关闭余款同时改写已批账户';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE payment_request SET closed_by=u,closed_at=now(),close_reason='原账户停用' WHERE id=r;
  IF NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=l AND paid_amount=1000
     AND payable_amount=0 AND closed_amount=2000) THEN RAISE EXCEPTION '余款没有正确关闭'; END IF;
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO document(id,kind,number,biz_date,status,created_by,created_at)
    VALUES(r2,'payment_request','R2',current_date,'draft',u,now()-interval '20 days');
  INSERT INTO payment_request(id,payee_id,payee_name,account_id,account_snapshot,currency,rate,requested_amount)
    VALUES(r2,vendor,'供货方',b,acct2,'CNY',1,2000);
  INSERT INTO payment_request_line(id,request_id,line_no,nature,purchase_id,line_amount)
    VALUES(q,r2,1,'goods',po,800),(t,r2,2,'goods',po,1200);
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis,occurred_at)
    VALUES(r2,1,1,'submit',u,'{"number":"R2"}',clock_timestamp());
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis,occurred_at)
    VALUES(r2,1,2,'approve',u,'{"number":"R2"}',clock_timestamp());
  IF (SELECT used_at FROM v_recent_payee WHERE user_id=u AND payee_id=vendor) IS DISTINCT FROM
     (SELECT max(occurred_at) FROM approval_event WHERE document_id IN (r,r2) AND action='submit') THEN
     RAISE EXCEPTION '最近使用未按实际提交时间统计'; END IF;
  IF (SELECT sum(payable_amount) FROM v_payment_line_balance) IS DISTINCT FROM 2000
    THEN RAISE EXCEPTION '换户后待付余额错误'; END IF;
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(sub,'payment','P2',current_date,'posted',u);
  INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,payment_method,account_id,account_snapshot)
    VALUES(sub,'payment','CNY',1,2000,vendor,'供货方','转账',b,acct2);
  INSERT INTO cash_share(id,entry_id,nature,purchase_id,share_amount,created_by) VALUES(sub,sub,'goods',po,2000,u);
  BEGIN
    INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(sub,l,2000,u);
    RAISE EXCEPTION '已关闭申请被再次占用';
  EXCEPTION WHEN check_violation THEN IF position('关闭余款' IN SQLERRM)=0 THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(sub,q,800,u);
    RAISE EXCEPTION '资金份额只匹配了一部分，追溯将失去行归属';
  EXCEPTION WHEN check_violation THEN IF position('拆成对应份额' IN SQLERRM)=0 THEN RAISE; END IF; END;
  UPDATE cash_share SET reversed_at=now(),reversed_by=u,reversal_reason='按申请行拆分' WHERE id=sub;
  INSERT INTO cash_share(id,entry_id,nature,purchase_id,share_amount,split_from_id,created_by)
    VALUES(q,sub,'goods',po,800,sub,u),(t,sub,'goods',po,1200,sub,u);
  INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(q,q,800,u),(t,t,1200,u);
  SET CONSTRAINTS ALL IMMEDIATE;
  IF (SELECT sum(expense_cny) FROM v_company_cash) IS DISTINCT FROM 3000
    OR (SELECT sum(payable_amount) FROM v_payment_line_balance) IS DISTINCT FROM 0
    OR NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=q AND paid_amount=800)
    OR NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=t AND paid_amount=1200)
    OR (SELECT goods_cny FROM v_order_totals WHERE sale_id=so) IS DISTINCT FROM 3000
    THEN RAISE EXCEPTION '拆分匹配后总额错误'; END IF;

  -- 款确实收到，但客户认领错误且暂不知是谁。然后更正误录的 110 为 100，保留银行身份。
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(deposit,'receipt','IN1',current_date,'posted',u);
  INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,company_account,bank_reference)
    VALUES(deposit,'receipt','CNY',1,110,buyer,'来款原文','AC','B1');
  BEGIN
    UPDATE cash_entry SET party_id=NULL,unknown_reason='客户否认' WHERE id=deposit;
    RAISE EXCEPTION '无审计记录也可退回待认领';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,before_state,after_state)
    VALUES(u,gen_random_uuid(),'receipt.unclaim','cash_entry',deposit,deposit,'客户否认',
        jsonb_build_object('party_id',buyer,'revision',1),'{"party_id":null}');
  UPDATE cash_entry SET party_id=NULL,unknown_reason='客户否认' WHERE id=deposit;
  IF NOT EXISTS(SELECT FROM cash_entry WHERE id=deposit AND party_id IS NULL AND principal=110)
    OR (SELECT sum(income_cny) FROM v_company_cash) IS DISTINCT FROM 110 THEN RAISE EXCEPTION '撤认改变实收'; END IF;
  BEGIN
    UPDATE document SET status='void',replaced_by_id=replacement,voided_by=u,voided_at=now(),void_reason='金额填错' WHERE id=deposit;
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION '更正缺少后继单仍然成功';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  IF (SELECT sum(income_cny) FROM v_company_cash) IS DISTINCT FROM 110 THEN RAISE EXCEPTION '更正失败没有回滚'; END IF;
  UPDATE document SET status='void',replaced_by_id=replacement,voided_by=u,voided_at=now(),void_reason='金额填错' WHERE id=deposit;
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(replacement,'receipt','IN2',current_date,'posted',u);
  INSERT INTO cash_entry(id,kind,currency,rate,principal,party_name,unknown_reason,company_account,bank_reference)
    VALUES(replacement,'receipt','CNY',1,100,'来款原文','客户否认','AC','B1');
  SET CONSTRAINTS ALL IMMEDIATE;
  IF (SELECT sum(income_cny) FROM v_company_cash) IS DISTINCT FROM 100 OR NOT EXISTS(
     SELECT FROM document d JOIN cash_entry e ON e.id=d.id WHERE d.id=deposit AND e.principal=110 AND d.replaced_by_id=replacement)
     THEN RAISE EXCEPTION '替代登记重复计算或原记录丢失'; END IF;
END $$;
ROLLBACK;
