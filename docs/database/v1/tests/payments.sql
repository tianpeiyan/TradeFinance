BEGIN;
SET LOCAL search_path=tf,pg_catalog;
DO $$
DECLARE
 u uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); vendor uuid:=gen_random_uuid();
 so uuid:=gen_random_uuid(); po uuid:=gen_random_uuid(); req uuid:=gen_random_uuid();
 acct uuid:=gen_random_uuid(); att uuid:=gen_random_uuid(); item uuid:=gen_random_uuid();
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); x uuid:=gen_random_uuid(); y uuid:=gen_random_uuid();
 extra_payment uuid:=gen_random_uuid(); extra_share uuid:=gen_random_uuid();
 snap jsonb:='{"last_four":"0011"}'; js uuid:=gen_random_uuid(); k uuid:=gen_random_uuid();
BEGIN
 INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
 VALUES(u,'pay-test','经办','test',u::text);
 INSERT INTO party(id,kind,code,name,owner_id,created_by)
 VALUES(buyer,'customer','PAY-C','客户',u,u),(vendor,'supplier','PAY-V','工厂',u,u);
 INSERT INTO party_account(id,party_id,account_type,holder,number_encrypted,key_ref,last_four,is_default,created_by)
 VALUES(acct,vendor,'corporate','工厂',decode('abcd','hex'),'test','0011',true,u);
 BEGIN
   INSERT INTO party_account(party_id,account_type,holder,number_encrypted,key_ref,last_four,is_default,created_by)
   VALUES(vendor,'personal','个人',decode('aabb','hex'),'test','1122',true,u);
   RAISE EXCEPTION '默认账户重复';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
   PERFORM 1.001::amount;
   RAISE EXCEPTION '金额被静默舍入';
 EXCEPTION WHEN check_violation THEN NULL; END;
 INSERT INTO request_dedup(actor_id,operation,client_key,payload_digest) VALUES(u,'pay',k,'test');
 BEGIN
   INSERT INTO request_dedup(actor_id,operation,client_key,payload_digest) VALUES(u,'pay',k,'test');
   RAISE EXCEPTION '请求键重复';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
 (so,'sale','PAY-A',current_date,'draft',u),(po,'purchase',next_doc_number('purchase'),current_date,'draft',u);
 INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
 VALUES(so,buyer,'客户','CNY',1,5000,u);
 PERFORM tf_test.approve_doc(so,u);
 IF next_doc_number('purchase',so)<>'CG-PAY-A-01' OR next_doc_number('payment_request',so)<>'FK-PAY-A-01'
   THEN RAISE EXCEPTION '订单取号不符'; END IF;
 INSERT INTO margin_estimate(sale_id,version_no,sale_revision,revenue_cny,purchase_cny,direct_cost_cny,assumption,created_by)
 VALUES(so,1,3,5000,3000,NULL,'未填费用',u),(so,2,3,5000,3000,0,'已确认无费用',u);
 IF EXISTS(SELECT FROM margin_estimate WHERE sale_id=so AND version_no=1 AND estimate_cny IS NOT NULL)
   OR (SELECT estimate_cny FROM margin_estimate WHERE sale_id=so AND version_no=2) IS DISTINCT FROM 2000
   THEN RAISE EXCEPTION '未填成本被当成零'; END IF;
 INSERT INTO purchase_contract(id,supplier_id,supplier_name,currency,rate,contract_amount)
 VALUES(po,vendor,'工厂','CNY',1,3000);
 BEGIN
   PERFORM tf_test.approve_doc(po,u);
   RAISE EXCEPTION '无合同附件却通过审批';
 EXCEPTION WHEN check_violation THEN NULL; END;
 INSERT INTO attachment(id,storage_key,original_name,mime_type,byte_size,sha256_hex,created_by,state)
 VALUES(att,att::text,'contract.pdf','application/pdf',100,repeat('a',64),u,'ready');
 INSERT INTO attachment_link(attachment_id,document_id,purpose,created_by) VALUES(att,po,'contract',u);
 PERFORM tf_test.approve_doc(po,u);
 INSERT INTO document(id,kind,number,biz_date,status,created_by)
 VALUES(req,'payment_request',next_doc_number('payment_request'),current_date,'draft',u);
 INSERT INTO payment_request(id,payee_id,payee_name,account_id,account_snapshot,currency,rate,requested_amount)
 VALUES(req,vendor,'工厂',acct,snap,'CNY',1,3000);
 INSERT INTO payment_request_line(id,request_id,line_no,nature,purchase_id,line_amount)
 VALUES(item,req,1,'goods',po,3000);
 BEGIN
   UPDATE payment_request_line SET line_amount=2999.99 WHERE id=item;
   SET CONSTRAINTS ALL IMMEDIATE;
   RAISE EXCEPTION '申请与明细金额不一致';
 EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM tf_test.approve_doc(req,u);
 SET CONSTRAINTS ALL IMMEDIATE;
 IF (SELECT paid_amount FROM v_payment_line_balance WHERE line_id=item) IS DISTINCT FROM 0
    OR EXISTS(SELECT FROM v_company_cash) THEN RAISE EXCEPTION '审批即支出'; END IF;
 BEGIN
    UPDATE payment_request SET account_snapshot=NULL,account_id=NULL WHERE id=req;
    RAISE EXCEPTION '已获批的账户被覆盖';
 EXCEPTION WHEN check_violation THEN NULL; END;
 SET CONSTRAINTS ALL DEFERRED;
 INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
 (a,'payment',next_doc_number('payment'),current_date,'posted',u),
 (b,'payment',next_doc_number('payment'),current_date,'posted',u);
 INSERT INTO cash_entry(id,kind,currency,rate,principal,fee,party_id,party_name,payment_method,request_id,account_id,account_snapshot)
 VALUES(a,'payment','CNY',1,1000,5,vendor,'工厂','转账',req,acct,snap),
 (b,'payment','CNY',1,2000,0,vendor,'工厂','转账',NULL,acct,snap);
 INSERT INTO cash_share(id,entry_id,nature,purchase_id,share_amount,created_by)
 VALUES(x,a,'goods',po,1000,u),(y,b,'goods',po,2000,u);
 INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(x,item,1000,u);
 SET CONSTRAINTS ALL IMMEDIATE;
 IF (SELECT payable_amount FROM v_payment_line_balance WHERE line_id=item) IS DISTINCT FROM 2000
   OR (SELECT sum(expense_cny) FROM v_company_cash) IS DISTINCT FROM 3005
   THEN RAISE EXCEPTION '分次付款或手续费错误'; END IF;
 INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(y,item,2000,u);
 IF (SELECT payable_amount FROM v_payment_line_balance WHERE line_id=item) IS DISTINCT FROM 0
   OR EXISTS(SELECT FROM v_order_cash) THEN RAISE EXCEPTION '关联已付款或待归属采购有误'; END IF;
 -- 单独登记一分钱并整份匹配。拒绝时该子事务回滚，不影响后续采购补绑。
 BEGIN
   SET CONSTRAINTS ALL DEFERRED;
   INSERT INTO document(id,kind,number,biz_date,status,created_by)
   VALUES(extra_payment,'payment',next_doc_number('payment'),current_date,'posted',u);
   INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,payment_method,account_id,account_snapshot)
   VALUES(extra_payment,'payment','CNY',1,0.01,vendor,'工厂','转账',acct,snap);
   INSERT INTO cash_share(id,entry_id,nature,purchase_id,share_amount,created_by)
   VALUES(extra_share,extra_payment,'goods',po,0.01,u);
   SET CONSTRAINTS ALL IMMEDIATE;
   INSERT INTO payment_match(share_id,line_id,matched_amount,created_by) VALUES(extra_share,item,0.01,u);
   RAISE EXCEPTION '超付未被拦截';
 EXCEPTION WHEN check_violation THEN
   IF position('审批明细余额' IN SQLERRM)=0 THEN RAISE; END IF;
 END;
 IF NOT EXISTS (SELECT FROM v_payment_line_balance WHERE line_id=item AND paid_amount=3000 AND payable_amount=0)
   THEN RAISE EXCEPTION '超额匹配失败后原付款余额改变'; END IF;
 UPDATE purchase_contract SET sale_id=so,bound_by=u,bound_at=now(),binding_reason='补绑' WHERE id=po;
 IF (SELECT sum(expense_cny) FROM v_company_cash) IS DISTINCT FROM 3005
    OR (SELECT difference FROM v_purchase_balance WHERE purchase_id=po) IS DISTINCT FROM 0
    OR (SELECT goods_cny FROM v_order_totals WHERE sale_id=so) IS DISTINCT FROM 3000
    OR (SELECT effective_sale_id FROM v_request_line WHERE id=item) IS DISTINCT FROM so
    THEN RAISE EXCEPTION '关联、补绑或手续费导致重复计入'; END IF;
 BEGIN
   UPDATE attachment SET storage_key='replaced' WHERE id=att;
   RAISE EXCEPTION '允许覆盖原凭证';
 EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL; END;
 UPDATE party_account SET is_default=false,disabled_at=now() WHERE id=acct;
 IF (SELECT account_snapshot FROM payment_request WHERE id=req) IS DISTINCT FROM snap
    THEN RAISE EXCEPTION '停用账户改变历史'; END IF;
 SET CONSTRAINTS ALL DEFERRED;
 INSERT INTO document(id,kind,number,biz_date,status,created_by)
 VALUES(js,'settlement',next_doc_number('settlement'),current_date,'posted',u);
 INSERT INTO settlement(id,sale_id,version_no,finance_revision,scope,snapshot,result_cny,adjustment_cny)
 SELECT js,so,1,finance_revision,'full','{"version":1}',-3010,-10 FROM sales_order WHERE id=so;
 INSERT INTO settlement_source(settlement_id,share_id,included_amount,selection_reason,nature,currency,original_amount,amount_cny,basis)
 SELECT js,share_id,share_amount,'全单',nature,currency,share_amount,share_cny,jsonb_build_object('entry',entry_id)
 FROM v_order_cash WHERE sale_id=so;
 INSERT INTO settlement_adjustment(settlement_id,reason,delta_cny) VALUES(js,'核算调整',-10);
 UPDATE settlement SET sealed_at=now() WHERE id=js;
 SET CONSTRAINTS ALL IMMEDIATE;
 BEGIN
   UPDATE settlement SET result_cny=0 WHERE id=js;
   RAISE EXCEPTION '历史结算被直接覆盖';
 EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL; END;
 BEGIN
   UPDATE sales_order SET contract_amount=5100 WHERE id=so;
   RAISE EXCEPTION '合同可绕过审批直接覆盖';
 EXCEPTION WHEN check_violation THEN NULL; END;
 SET CONSTRAINTS ALL DEFERRED;
 k:=gen_random_uuid();
 INSERT INTO document(id,kind,number,biz_date,status,created_by)
 VALUES(k,'tax_refund',next_doc_number('tax_refund'),current_date,'posted',u);
 INSERT INTO cash_entry(id,kind,currency,rate,principal) VALUES(k,'tax_refund','CNY',1,30);
 INSERT INTO cash_share(entry_id,nature,sale_id,share_amount,created_by) VALUES(k,'tax_refund',so,30,u);
 SET CONSTRAINTS ALL IMMEDIATE;
 IF (SELECT needs_review FROM v_order_totals WHERE sale_id=so) IS DISTINCT FROM true
    OR (SELECT result_cny FROM v_order_totals WHERE sale_id=so) IS DISTINCT FROM -3010
    OR (SELECT sum(expense_cny) FROM v_company_cash) IS DISTINCT FROM 3005
    THEN RAISE EXCEPTION '结算时效或历史金额错误'; END IF;
 INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,before_state,after_state)
 SELECT u,gen_random_uuid(),'contract.correct','sales_order',so,so,'补充协议',
   jsonb_build_object('revision',revision,'contract_amount',5000,'deposit_basis',NULL,'deposit_value',NULL),
   jsonb_build_object('contract_amount',5100,'deposit_basis',NULL,'deposit_value',NULL)
 FROM document WHERE id=so;
 UPDATE sales_order SET contract_amount=5100 WHERE id=so;
 IF (SELECT contract_cny FROM sales_order WHERE id=so) IS DISTINCT FROM 5100
   OR (SELECT result_cny FROM settlement WHERE id=js) IS DISTINCT FROM -3010 THEN
   RAISE EXCEPTION '合同更正失效或历史金额改变'; END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
