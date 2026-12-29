BEGIN;
SET LOCAL search_path = tf, pg_catalog;

DO $receipts$
DECLARE
    actor uuid := gen_random_uuid();
    buyer uuid := gen_random_uuid();
    sales uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
    lines uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
    shares uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
    ar uuid;
    first_in uuid := gen_random_uuid();
    next_in uuid := gen_random_uuid();
    euro_in uuid := gen_random_uuid();
    duplicate_in uuid := gen_random_uuid();
    extra_share uuid := gen_random_uuid();
    euro_share uuid := gen_random_uuid();
    other_buyer uuid:=gen_random_uuid();
    violated text;
BEGIN
    INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES (actor,'receipt-test','收款经办','test',actor::text);
    INSERT INTO party(id,kind,code,name,owner_id,created_by)
    VALUES (buyer,'customer','RC-BUYER','收款客户',actor,actor);

    -- 先到账，客户与订单都可以暂缺。同日同额的两笔美元交易，流水号不同。
    INSERT INTO document(id,kind,number,biz_date,status,created_by)
    SELECT x,'receipt',x::text,current_date,'posted',actor FROM unnest(ARRAY[first_in,next_in,euro_in]) AS x;
    INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,unknown_reason,company_account,bank_reference)
    VALUES (first_in,'receipt','USD',7.5,200.02,NULL,'代付方','待核对水单','RC 01','IN-A'),
           (next_in,'receipt','USD',7.5,200.02,buyer,'收款客户',NULL,'RC 01','IN-B'),
           (euro_in,'receipt','EUR',8,1,buyer,'收款客户',NULL,NULL,NULL);
    IF (SELECT sum(income_cny) FROM v_company_cash WHERE entry_id IN (first_in,next_in)) IS DISTINCT FROM 3000.30
       OR EXISTS (SELECT FROM v_order_cash WHERE entry_id=first_in)
    THEN RAISE EXCEPTION '待认领款应计入公司实收，同日同额不得合并'; END IF;
    BEGIN
        INSERT INTO document(id,kind,number,biz_date,status,created_by)
        VALUES (duplicate_in,'receipt',duplicate_in::text,current_date,'posted',actor);
        INSERT INTO cash_entry(id,kind,currency,rate,principal,party_id,party_name,company_account,bank_reference)
        VALUES (duplicate_in,'receipt','USD',7.5,1,buyer,'收款客户','rc01',' in-a ');
        RAISE EXCEPTION '同一银行身份即便金额不同也应拒绝';
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS violated = CONSTRAINT_NAME;
        IF violated IS DISTINCT FROM 'cash_bank_identity' THEN RAISE; END IF;
    END;

    -- 两份整单结汇各自确认，保存审批后的版本。
    FOR i IN 1..2 LOOP
        INSERT INTO document(id,kind,number,biz_date,status,created_by)
        VALUES (sales[i],'sale',sales[i]::text,current_date,'draft',actor);
        INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id)
        VALUES (sales[i],buyer,'收款客户','USD',7.5,100.01,actor);
        PERFORM tf_test.approve_doc(sales[i],actor);
        ar := gen_random_uuid();
        INSERT INTO document(id,kind,number,biz_date,status,created_by)
        VALUES (ar,'receivable',ar::text,current_date,'draft',actor);
        INSERT INTO receivable(id,customer_id,currency,rate) VALUES (ar,buyer,'USD',7.5);
        INSERT INTO receivable_line(id,receivable_id,sale_id,customer_id,currency,source_kind,source_amount,sale_revision)
        SELECT lines[i],ar,id,buyer,'USD','sale',100.01,revision FROM document WHERE id=sales[i];
        UPDATE receivable SET confirmed_by=actor,confirmed_at=now() WHERE id=ar;
        UPDATE document SET status='posted' WHERE id=ar;
    END LOOP;
    SET CONSTRAINTS ALL IMMEDIATE;

    INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by)
    VALUES (shares[1],first_in,'receipt',sales[1],100.01,actor);
    IF EXISTS (SELECT FROM v_order_cash WHERE entry_id=first_in)
    THEN RAISE EXCEPTION '暂定分配不得计入订单已收'; END IF;
    BEGIN
        INSERT INTO receipt_writeoff(share_id,receivable_line_id,applied_amount,created_by)
        VALUES (shares[1],lines[1],0.01,actor);
        RAISE EXCEPTION '未认领不能核销';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE cash_entry SET party_id=buyer,claimed_by=actor,claimed_at=now(),claim_reason='已核实委托关系'
    WHERE id=first_in;
    IF (SELECT sum(share_amount) FROM v_order_cash WHERE entry_id=first_in) IS DISTINCT FROM 100.01
    THEN RAISE EXCEPTION '认领后应有一半仍待分配'; END IF;
    INSERT INTO cash_share(id,entry_id,nature,sale_id,share_amount,created_by)
    VALUES (shares[2],first_in,'receipt',sales[2],100.01,actor),
           (extra_share,next_in,'receipt',sales[1],0.01,actor),
           (euro_share,euro_in,'receipt',sales[1],1,actor);
    IF (SELECT share_cny FROM v_order_cash WHERE share_id=shares[1]) IS DISTINCT FROM 750.08
       OR (SELECT share_cny FROM v_order_cash WHERE share_id=shares[2]) IS DISTINCT FROM 750.07
    THEN RAISE EXCEPTION '两单必须分尽 1500.15 元，不能多出一分'; END IF;
    BEGIN
        INSERT INTO cash_share(entry_id,nature,sale_id,share_amount,created_by)
        VALUES (first_in,'receipt',sales[1],0.01,actor);
        RAISE EXCEPTION '分配超出流水本金';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO receipt_writeoff(share_id,receivable_line_id,applied_amount,created_by)
        VALUES (euro_share,lines[1],0.01,actor);
        RAISE EXCEPTION '欧元不能直接核销美元应收';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO receipt_writeoff(share_id,receivable_line_id,applied_amount,created_by)
        VALUES (extra_share,lines[1],0.02,actor);
        RAISE EXCEPTION '核销超出来源份额';
    EXCEPTION WHEN check_violation THEN NULL; END;

    INSERT INTO receipt_writeoff(share_id,receivable_line_id,applied_amount,created_by)
    VALUES (shares[1],lines[1],100.01,actor),(shares[2],lines[2],100.01,actor);
    IF (SELECT count(*) FROM v_receivable_balance WHERE id=ANY(lines) AND outstanding_amount=0) <> 2
       OR (SELECT sum(applied_cny) FROM receipt_writeoff WHERE share_id=ANY(shares)) IS DISTINCT FROM 1500.15
       OR (SELECT income_cny FROM v_company_cash WHERE entry_id=first_in) IS DISTINCT FROM 1500.15
    THEN RAISE EXCEPTION '原币应收须结清，核销不改变实际收入'; END IF;
    BEGIN
        INSERT INTO receipt_writeoff(share_id,receivable_line_id,applied_amount,created_by)
        VALUES (extra_share,lines[1],0.01,actor);
        RAISE EXCEPTION '其他流水不能重复核销已结清的应收';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE cash_share SET reversed_by=actor,reversed_at=now(),reversal_reason='改分配' WHERE id=shares[1];
        RAISE EXCEPTION '已核销份额不能直接撤销';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE receipt_writeoff SET reversed_by=actor,reversed_at=now(),reversal_reason='改分配' WHERE share_id=shares[1];
    UPDATE cash_share SET reversed_by=actor,reversed_at=now(),reversal_reason='改分配' WHERE id=shares[1];
    IF (SELECT outstanding_amount FROM v_receivable_balance WHERE id=lines[1]) IS DISTINCT FROM 100.01
       OR (SELECT share_cny FROM v_order_cash WHERE entry_id=first_in) IS DISTINCT FROM 750.07
    THEN RAISE EXCEPTION '撤销应恢复原应收且保留另一单的尾分'; END IF;
    INSERT INTO cash_share(entry_id,nature,sale_id,share_amount,created_by)
    VALUES (first_in,'receipt',sales[1],100.01,actor);
    IF (SELECT sum(share_cny) FROM v_order_cash WHERE entry_id=first_in) IS DISTINCT FROM 1500.15
    THEN RAISE EXCEPTION '重分配须复用原流水释放的分位'; END IF;
    INSERT INTO party(id,kind,code,name,owner_id,created_by)
    VALUES(other_buyer,'customer','RC-OTHER','另一客户',actor,actor);
    BEGIN
      UPDATE cash_entry SET party_id=other_buyer,claimed_by=actor,claimed_at=now(),claim_reason='改认领'
        WHERE id=next_in;
      RAISE EXCEPTION '允许绕过历史认领记录';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE cash_share SET reversed_by=actor,reversed_at=now(),reversal_reason='改认领'
      WHERE entry_id=next_in AND reversed_at IS NULL;
    INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,before_state,after_state)
    SELECT actor,gen_random_uuid(),'receipt.reclaim','cash_entry',next_in,next_in,'改认领',
      jsonb_build_object('revision',revision,'party_id',buyer),jsonb_build_object('party_id',other_buyer)
    FROM document WHERE id=next_in;
    UPDATE cash_entry SET party_id=other_buyer,claimed_by=actor,claimed_at=now(),claim_reason='改认领'
      WHERE id=next_in;
    IF (SELECT party_id FROM cash_entry WHERE id=next_in) IS DISTINCT FROM other_buyer OR
       (SELECT income_cny FROM v_company_cash WHERE entry_id=next_in) IS DISTINCT FROM 1500.15
      THEN RAISE EXCEPTION '认领更正改变了公司实收'; END IF;
END;
$receipts$;

SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
