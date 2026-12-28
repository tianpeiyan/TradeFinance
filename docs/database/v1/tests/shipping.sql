BEGIN;
SET LOCAL search_path = tf, pg_catalog;

DO $$
DECLARE
    actor uuid := gen_random_uuid();
    customer uuid := gen_random_uuid();
    a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
    item uuid := gen_random_uuid();
    first_batch uuid := gen_random_uuid(); second_batch uuid := gen_random_uuid();
    merged uuid := gen_random_uuid(); whole uuid := gen_random_uuid();
    ar_a uuid := gen_random_uuid(); ar_b uuid := gen_random_uuid();
BEGIN
    INSERT INTO app_user(id,login,display_name,identity_provider,identity_subject)
    VALUES (actor,'shipping','出运验收','test','shipping');
    INSERT INTO party(id,kind,code,name,owner_id,created_by)
    VALUES (customer,'customer','SHIP-C','出运客户',actor,actor);
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
      (a,'sale','SHIP-A',current_date,'draft',actor),
      (b,'sale','SHIP-B',current_date,'draft',actor);
    INSERT INTO sales_order(id,customer_id,customer_name,currency,rate,contract_amount,owner_id) VALUES
      (a,customer,'出运客户','USD',7.5,100.01,actor),
      (b,customer,'出运客户','USD',7.5,200,actor);
    INSERT INTO sales_item(id,sale_id,sort_no,name,quantity,line_amount) VALUES (item,a,1,'货品',2,100.01);
    PERFORM pg_temp.approve_doc(a,actor);
    PERFORM pg_temp.approve_doc(b,actor);

    -- A 按数量分两批，最后一件取剩余货值。B 在同两批中按金额出运。
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
      (first_batch,'shipment','SHIP-1',current_date,'posted',actor),
      (second_batch,'shipment','SHIP-2',current_date,'posted',actor);
    INSERT INTO shipment(id,customer_id,currency,rate) VALUES
      (first_batch,customer,'USD',7.5),(second_batch,customer,'USD',7.5);
    INSERT INTO shipment_line(shipment_id,sale_id,customer_id,currency,mode,line_amount,
        item_id,item_name,quantity,contract_quantity,contract_amount,prior_quantity,prior_amount) VALUES
      (first_batch,a,customer,'USD','quantity',50.01,item,'货品',1,2,100.01,0,0),
      (second_batch,a,customer,'USD','quantity',50.00,item,'货品',1,2,100.01,1,50.01);
    INSERT INTO shipment_line(shipment_id,sale_id,customer_id,currency,mode,line_amount) VALUES
      (first_batch,b,customer,'USD','amount',100.01),(second_batch,b,customer,'USD','amount',50);
    SET CONSTRAINTS ALL IMMEDIATE;
    IF (SELECT sum(line_cny) FROM v_shipment_value WHERE shipment_id=first_batch) IS DISTINCT FROM 1125.15
       OR (SELECT sum(line_amount) FROM v_shipment_value WHERE sale_id=a) IS DISTINCT FROM 100.01 THEN
        RAISE EXCEPTION '分批货值或同批人民币尾差有误';
    END IF;
    BEGIN
        UPDATE shipment_line SET line_amount=100 WHERE shipment_id=second_batch AND sale_id=b;
        RAISE EXCEPTION '累计超运 0.01 未被拦截';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    SET CONSTRAINTS ALL DEFERRED;

    -- 三条出运行合成两条应收。另存一张 A 整合同草稿，以验证确认时的互斥。
    INSERT INTO document(id,kind,number,biz_date,status,created_by) VALUES
      (merged,'receivable','SHIP-M',current_date,'draft',actor),
      (whole,'receivable','SHIP-W',current_date,'draft',actor);
    INSERT INTO receivable(id,customer_id,currency,rate) VALUES
      (merged,customer,'USD',7.5),(whole,customer,'USD',7.5);
    INSERT INTO receivable_line(id,receivable_id,sale_id,customer_id,currency,source_kind,source_amount) VALUES
      (ar_a,merged,a,customer,'USD','shipment',100.01),
      (ar_b,merged,b,customer,'USD','shipment',100.01),
      (gen_random_uuid(),whole,a,customer,'USD','sale',100.01);
    INSERT INTO receivable_source(receivable_line_id,shipment_line_id,sale_id,basis_revision,source_amount)
    SELECT CASE WHEN sale_id=a THEN ar_a ELSE ar_b END,id,sale_id,basis_revision,line_amount
    FROM shipment_line WHERE sale_id=a OR (sale_id=b AND shipment_id=first_batch);
    IF EXISTS (SELECT FROM v_receivable_due WHERE receivable_id IN (merged,whole)) THEN
        RAISE EXCEPTION '草稿提前计入应收';
    END IF;
    UPDATE receivable SET confirmed_by=actor,confirmed_at=now() WHERE id=merged;
    UPDATE document SET status='posted' WHERE id=merged;
    SET CONSTRAINTS ALL IMMEDIATE;
    IF (SELECT sum(due_cny) FROM v_receivable_balance WHERE receivable_id=merged) IS DISTINCT FROM 1500.16
       OR (SELECT sum(outstanding_amount) FROM v_receivable_balance WHERE receivable_id=merged) IS DISTINCT FROM 200.02 THEN
        RAISE EXCEPTION '合并结汇须逐订单折算，确认本身不产生到账';
    END IF;
    BEGIN
        UPDATE receivable SET confirmed_by=actor,confirmed_at=now() WHERE id=whole;
        UPDATE document SET status='posted' WHERE id=whole;
        RAISE EXCEPTION '已按出运确认的订单又按整合同确认';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE shipment_line SET line_amount=99 WHERE sale_id=b AND shipment_id=first_batch;
        RAISE EXCEPTION '已确认来源允许被改写';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE shipment SET rate=7 WHERE id=second_batch;
        RAISE EXCEPTION '已确认来源所在批次允许修改汇率';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    -- B 第二批未确认，仍可单独更正。A 的确认后调整不得影响 B。
    UPDATE shipment_line SET line_amount=51 WHERE sale_id=b AND shipment_id=second_batch;
    INSERT INTO receivable_adjustment(receivable_line_id,phase,delta,reason,created_by,operation_id)
    VALUES (ar_a,'posted',-0.01,'尾差',actor,gen_random_uuid());
    IF (SELECT outstanding_amount FROM v_receivable_balance WHERE id=ar_a) IS DISTINCT FROM 100
       OR (SELECT outstanding_amount FROM v_receivable_balance WHERE id=ar_b) IS DISTINCT FROM 100.01 THEN
        RAISE EXCEPTION '调整未准确归属订单';
    END IF;
END;
$$;

SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
