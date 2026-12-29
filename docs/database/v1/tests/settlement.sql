-- 仅在专用恢复库提交。前三版只选同一份收款，第四版增加追溯、外币尾分、实退及独立调整。
BEGIN;
SET LOCAL search_path=tf,pg_catalog;
DO $$
DECLARE
  u uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); so uuid:=gen_random_uuid();
  ar uuid:=gen_random_uuid(); due uuid:=gen_random_uuid(); deposit uuid:=gen_random_uuid();
  fee uuid:=gen_random_uuid(); fx uuid:=gen_random_uuid(); tax uuid:=gen_random_uuid();
  cancelled uuid:=gen_random_uuid(); link uuid:=gen_random_uuid(); v uuid; first_version uuid;
  chosen numeric; expected numeric; error_expected text;
BEGIN
  IF current_database()<>'tf_ci_backup' OR current_user<>'tf_runtime'
     OR NOT EXISTS (SELECT FROM tf_control.target WHERE environment='ci' AND db_name=current_database())
     OR EXISTS (SELECT FROM app_user) THEN RAISE EXCEPTION '须使用专用空白恢复验收库'; END IF;
  INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES(u,'settlement','验收','test',u::text);
  INSERT INTO party(id,kind,code,name,owner_id,created_by) VALUES(buyer,'customer','C','客户',u,u);
  INSERT INTO document(id,kind,number,biz_date,status,created_by)
    VALUES(deposit,'receipt','IN',current_date,'posted',u);
  INSERT INTO cash_entry(id,kind,currency,rate,principal,party_name,unknown_reason,notes)
    VALUES(deposit,'receipt','CNY',1,2500,'来款方','待确认','项目线索');
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(so,'sale','S',current_date,'draft',u);
  INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
    VALUES(so,buyer,'客户','CNY',1,5000,u);
  UPDATE cash_entry SET party_id=buyer,claimed_by=u,claimed_at=now(),claim_reason='核实水单' WHERE id=deposit;
  FOR i IN 1..2 LOOP
    IF i=2 THEN
      INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
        VALUES(so,1,1,'submit',u,'{"version":1}');
    END IF;
    BEGIN
      INSERT INTO cash_share(entry_id,nature,sale_id,share_amount,created_by) VALUES(deposit,'receipt',so,2500,u);
      RAISE EXCEPTION '未批销售提前分配';
    EXCEPTION WHEN check_violation THEN IF position('销售订单未通过' IN SQLERRM)=0 THEN RAISE; END IF; END;
    IF (SELECT sum(income_cny) FROM v_company_cash) IS DISTINCT FROM 2500
       OR NOT EXISTS (SELECT FROM v_order_totals WHERE sale_id=so AND received_cny=0 AND contract_cny=0)
       THEN RAISE EXCEPTION '审批前定金或合同生效额不符'; END IF;
  END LOOP;
  BEGIN
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(ar,'receivable','AR',current_date,'draft',u);
    INSERT INTO receivable(id,customer_id,currency,rate) VALUES(ar,buyer,'CNY',1);
    INSERT INTO receivable_line(id,receivable_id,sale_id,customer_id,currency,source_kind,source_amount)
      VALUES(due,ar,so,buyer,'CNY','sale',5000);
    UPDATE receivable SET confirmed_by=u,confirmed_at=now() WHERE id=ar;
    UPDATE document SET status='posted' WHERE id=ar;
    RAISE EXCEPTION '待审销售可以确认应收';
  EXCEPTION WHEN check_violation THEN IF position('已审批' IN SQLERRM)=0 THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(ar,'shipment','SHIP',current_date,'posted',u);
    INSERT INTO shipment(id,customer_id,currency,rate) VALUES(ar,buyer,'CNY',1);
    INSERT INTO shipment_line(shipment_id,sale_id,customer_id,currency,mode,line_amount)
      VALUES(ar,so,buyer,'CNY','amount',5000);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION '待审销售可以出运';
  EXCEPTION WHEN check_violation THEN IF position('已审批销售' IN SQLERRM)=0 THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(ar,'settlement','PRE',current_date,'posted',u);
    INSERT INTO settlement(id,sale_id,version_no,finance_revision,scope,snapshot,result_cny)
      VALUES(ar,so,1,1,'full','{"version":1}',0);
    UPDATE settlement SET sealed_at=now() WHERE id=ar;
    RAISE EXCEPTION '待审销售可以结算';
  EXCEPTION WHEN check_violation THEN IF position('重新提取' IN SQLERRM)=0 THEN RAISE; END IF; END;
  INSERT INTO approval_event(document_id,round_no,revision,action,actor_id,basis)
    VALUES(so,1,2,'approve',u,'{"version":1}');
  IF EXISTS (SELECT FROM v_order_cash) OR (SELECT sum(income_cny) FROM v_company_cash) IS DISTINCT FROM 2500
    THEN RAISE EXCEPTION '审批自动归单或重复实收'; END IF;
  INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by) VALUES(deposit,deposit,'receipt',so,2500,u);
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES(ar,'receivable','AR',current_date,'draft',u);
  INSERT INTO receivable(id,customer_id,currency,rate) VALUES(ar,buyer,'CNY',1);
  INSERT INTO receivable_line(id,receivable_id,sale_id,customer_id,currency,source_kind,source_amount)
    VALUES(due,ar,so,buyer,'CNY','sale',5000);
  UPDATE receivable SET confirmed_by=u,confirmed_at=now() WHERE id=ar;
  UPDATE document SET status='posted' WHERE id=ar;
  INSERT INTO receipt_writeoff(id,share_id,receivable_line_id,applied_amount,created_by) VALUES(link,deposit,due,2000,u);

  FOR i IN 1..8 LOOP
    chosen := (ARRAY[2500,2000,2200,1999.99,2500.01,2200,2200,2500])[i];
    expected:=CASE WHEN i=6 THEN 2200.01 ELSE chosen END;
    error_expected:=CASE WHEN i IN (4,5) THEN '纳入金额' WHEN i=6 THEN '结算金额'
                         WHEN i IN (7,8) THEN '结算范围' END;
    BEGIN
      v:=gen_random_uuid();
      INSERT INTO document(id,kind,number,biz_date,status,created_by)
        VALUES(v,'settlement',next_doc_number('settlement'),current_date,'posted',u);
      INSERT INTO settlement(id,sale_id,version_no,finance_revision,scope,scope_reason,snapshot,result_cny)
        SELECT v,so,least(i,4),finance_revision,CASE WHEN i IN (1,7) THEN 'full' ELSE 'partial' END,'核对预收款',
               '{"version":1}',expected FROM sales_order WHERE id=so;
      INSERT INTO settlement_source(settlement_id,share_id,nature,currency,original_amount,amount_cny,
                                    included_amount,selection_reason,basis)
        VALUES(v,deposit,'receipt','CNY',2500,2500,chosen,'核销及指定预收款','{"version":1}');
      UPDATE settlement SET sealed_at=now() WHERE id=v;
      IF error_expected IS NOT NULL THEN RAISE EXCEPTION '无效的结算通过 %',i; END IF;
      IF i=1 THEN first_version:=v; END IF;
    EXCEPTION WHEN check_violation THEN
      IF error_expected IS NULL OR position(error_expected IN SQLERRM)=0 THEN RAISE; END IF;
    END;
    IF (SELECT sum(income_cny) FROM v_company_cash) IS DISTINCT FROM 2500
       OR (SELECT received_cny FROM v_order_totals WHERE sale_id=so) IS DISTINCT FROM 2500
       OR (SELECT count(*) FROM cash_share)<>1 OR (SELECT count(*) FROM receipt_writeoff)<>1
       OR NOT EXISTS (SELECT FROM receipt_writeoff WHERE id=link AND applied_amount=2000 AND reversed_at IS NULL)
       OR (SELECT result_cny FROM settlement WHERE id=first_version) IS DISTINCT FROM 2500
       THEN RAISE EXCEPTION '结算改变实收、核销或历史'; END IF;
  END LOOP;

  -- 第二段外币追溯留下 [2,3)，第一段撤销后加选 [0,1)，原汇率两段合计 0.16，整笔重算会少 0.01。
  INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
    (fee,'payment','PAY',current_date,'posted',u),(fx,'payment','FX',current_date,'posted',u),
    (tax,'tax_refund','TAX',current_date,'posted',u);
  INSERT INTO cash_entry(id,kind,currency,rate,principal,party_name,payment_method)
    VALUES(fee,'payment','CNY',1,500,'货代','转账'),(fx,'payment','USD',7.5,0.05,'货代','转账'),
          (tax,'tax_refund','CNY',1,30,NULL,NULL);
  INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by)
    VALUES(fee,fee,'direct',so,500,u),(fx,fx,'direct',so,0.05,u),(tax,tax,'tax_refund',so,30,u);
  INSERT INTO receipt_writeoff(id,share_id,receivable_line_id,link_kind,applied_amount,created_by)
    VALUES(cancelled,fx,due,'trace',0.02,u),(gen_random_uuid(),fx,due,'trace',0.01,u),
          (gen_random_uuid(),fee,due,'trace',300,u);
  UPDATE receipt_writeoff SET reversed_at=now(),reversed_by=u,reversal_reason='核对原分位' WHERE id=cancelled;
  v:=gen_random_uuid();
  INSERT INTO document(id,kind,number,biz_date,status,created_by)
    VALUES(v,'settlement',next_doc_number('settlement'),current_date,'posted',u);
  INSERT INTO settlement(id,sale_id,version_no,finance_revision,scope,scope_reason,snapshot,result_cny,adjustment_cny)
    SELECT v,so,4,finance_revision,'partial','部分预收和费用','{"version":1}',1869.84,-10 FROM sales_order WHERE id=so;
  BEGIN
    INSERT INTO settlement_source(settlement_id,share_id,nature,currency,original_amount,amount_cny,
                                  included_amount,selection_reason,basis)
      VALUES(v,fee,'direct','CNY',500,500,299.99,'漏计追溯','{"version":1}');
    RAISE EXCEPTION '允许少计付款追溯';
  EXCEPTION WHEN check_violation THEN IF position('纳入金额' IN SQLERRM)=0 THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO settlement_source(settlement_id,share_id,nature,currency,original_amount,amount_cny,
                                  included_amount,selection_reason,basis)
      VALUES(v,tax,'tax_refund','CNY',30,30,29.99,'少退','{"version":1}');
    RAISE EXCEPTION '允许少计实退';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO settlement_source(settlement_id,share_id,nature,currency,original_amount,amount_cny,
                                  included_amount,included_cny,selection_reason,basis)
      VALUES(v,fx,'direct','USD',0.05,0.38,0.02,0.15,'二次折算','{"version":1}');
    RAISE EXCEPTION '允许伪造尾分';
  EXCEPTION WHEN check_violation THEN IF position('原流水' IN SQLERRM)=0 THEN RAISE; END IF; END;
  INSERT INTO settlement_source(settlement_id,share_id,nature,currency,original_amount,amount_cny,
                                included_amount,selection_reason,basis)
    SELECT v,share_id,nature,currency,share_amount,share_cny,
           CASE share_id WHEN deposit THEN 2200 WHEN fee THEN 350 WHEN fx THEN 0.02 ELSE 30 END,
           '按有效核销、追溯、实退和本期范围','{"version":1}' FROM v_order_cash WHERE sale_id=so;
  INSERT INTO settlement_adjustment(settlement_id,reason,delta_cny) VALUES(v,'本版独立核算调整',-10);
  UPDATE settlement SET sealed_at=now() WHERE id=v;
  SET CONSTRAINTS ALL IMMEDIATE;
  IF NOT EXISTS (SELECT FROM settlement_source WHERE settlement_id=v AND share_id=fx
        AND included_ranges='{[0,1),[2,3)}' AND included_cny=0.16 AND amount_cny=0.38)
     OR EXISTS (SELECT FROM settlement_source x JOIN cash_share h ON h.id=x.share_id
                JOIN cash_entry e ON e.id=h.entry_id WHERE NOT x.included_ranges <@ h.cent_ranges
                OR x.included_amount+coalesce(cash_value(h.cent_ranges-x.included_ranges,1),0)<>h.share_amount
                OR x.included_cny+coalesce(cash_value(h.cent_ranges-x.included_ranges,e.rate),0)<>h.share_cny)
     OR (SELECT array_agg(result_cny::numeric ORDER BY version_no) FROM settlement WHERE sealed_at IS NOT NULL)
        IS DISTINCT FROM ARRAY[2500,2000,2200,1869.84]
     OR (SELECT outstanding_amount FROM v_receivable_balance WHERE id=due) IS DISTINCT FROM 3000
     THEN RAISE EXCEPTION '原币、人民币分位、结算版本或应收不守恒'; END IF;
  BEGIN
    UPDATE settlement SET sealed_at=clock_timestamp() WHERE id=v;
    RAISE EXCEPTION '允许改写封存时间';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO settlement_adjustment(settlement_id,reason,delta_cny) VALUES(v,'封存后追加',1);
    RAISE EXCEPTION '允许封存后追加';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
COMMIT;
