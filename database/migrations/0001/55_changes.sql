SET search_path=tf,pg_catalog;
-- 合同改价或更正定金，须先登记原版本及前后值，再执行同一事务内的受控写入。
-- 实际审批人、可见范围及更正权限由服务在锁定单据后校验。
CREATE FUNCTION contract_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE doc document%ROWTYPE; prev jsonb; nextval jsonb; ignore text[];
BEGIN
  IF TG_TABLE_NAME='sales_item' THEN
    IF TG_OP='UPDATE' AND (NEW.id,NEW.sale_id) IS DISTINCT FROM (OLD.id,OLD.sale_id) THEN
      RAISE EXCEPTION '商品行身份不可移动' USING ERRCODE='23514'; END IF;
    SELECT * INTO STRICT doc FROM document WHERE id=CASE WHEN TG_OP='DELETE' THEN OLD.sale_id ELSE NEW.sale_id END
      FOR NO KEY UPDATE;
    IF doc.status NOT IN ('draft','rejected') THEN
      RAISE EXCEPTION '请先撤回审批，已批准的商品依据不能覆盖' USING ERRCODE='23514'; END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO STRICT doc FROM document WHERE id=OLD.id FOR NO KEY UPDATE;
  IF TG_TABLE_NAME='sales_order' THEN
    IF NEW.finance_revision<OLD.finance_revision THEN
      RAISE EXCEPTION '财务版本不可倒退' USING ERRCODE='23514'; END IF;
    ignore:=ARRAY['kind','customer_kind','contract_cny','deposit_amount','finance_revision'];
  ELSE
    ignore:=ARRAY['kind','supplier_kind','contract_cny','deposit_amount'];
    IF doc.status='approved' AND OLD.sale_id IS NULL AND NEW.sale_id IS NOT NULL
       AND nullif(btrim(NEW.binding_reason),'') IS NOT NULL THEN
      ignore:=ignore||ARRAY['sale_id','bound_by','bound_at','binding_reason'];
    END IF;
  END IF;
  IF doc.status IN ('draft','rejected') OR to_jsonb(OLD)-ignore=to_jsonb(NEW)-ignore THEN RETURN NEW; END IF;
  prev:=jsonb_build_object('contract_amount',OLD.contract_amount,'deposit_basis',OLD.deposit_basis,'deposit_value',OLD.deposit_value);
  nextval:=jsonb_build_object('contract_amount',NEW.contract_amount,'deposit_basis',NEW.deposit_basis,'deposit_value',NEW.deposit_value);
  IF doc.status<>'approved' OR to_jsonb(OLD)-ignore-ARRAY['contract_amount','deposit_basis','deposit_value']<>to_jsonb(NEW)-ignore-ARRAY['contract_amount','deposit_basis','deposit_value']
    OR NOT EXISTS (SELECT FROM audit_event WHERE document_id=doc.id AND action='contract.correct'
        AND nullif(btrim(reason),'') IS NOT NULL
        AND before_state @> (prev || jsonb_build_object('revision',doc.revision))
        AND after_state @> nextval) THEN
    RAISE EXCEPTION '已提交合同不可覆盖，请走受控更正' USING ERRCODE='23514'; END IF;
  UPDATE document SET revision=revision+1 WHERE id=doc.id;
  IF TG_TABLE_NAME='sales_order' THEN NEW.finance_revision:=OLD.finance_revision+1; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_sale_basis BEFORE UPDATE ON sales_order FOR EACH ROW EXECUTE FUNCTION contract_guard();
CREATE TRIGGER guard_purchase_basis BEFORE UPDATE ON purchase_contract FOR EACH ROW EXECUTE FUNCTION contract_guard();
CREATE TRIGGER guard_item_basis BEFORE INSERT OR UPDATE OR DELETE ON sales_item FOR EACH ROW EXECUTE FUNCTION contract_guard();

-- 已登记资金的归属、核销、实付匹配、认领、后绑采购与应收调整能直接改变结算依据。
-- 版本号是作废旧预览的标记，一次业务动作可递增多次。
CREATE FUNCTION touch_finance() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE target uuid; sid uuid;
BEGIN
  IF TG_TABLE_NAME='purchase_contract' THEN target:=NEW.sale_id;
  ELSIF TG_TABLE_NAME='receivable_adjustment' THEN
    SELECT sale_id INTO target FROM receivable_line WHERE id=NEW.receivable_line_id;
  ELSIF TG_TABLE_NAME='cash_entry' THEN
    FOR target IN SELECT DISTINCT coalesce(s.sale_id,p.sale_id) AS order_id
                   FROM cash_share s LEFT JOIN purchase_contract p ON p.id=s.purchase_id
                   WHERE s.entry_id=NEW.id AND s.reversed_at IS NULL ORDER BY order_id LOOP
      UPDATE sales_order SET finance_revision=finance_revision+1 WHERE id=target;
    END LOOP;
    RETURN NULL;
  ELSE
    IF TG_TABLE_NAME='cash_share' THEN sid:=NEW.id; ELSE sid:=NEW.share_id; END IF;
    SELECT coalesce(s.sale_id,p.sale_id) INTO target
      FROM cash_share s LEFT JOIN purchase_contract p ON p.id=s.purchase_id WHERE s.id=sid;
  END IF;
  IF target IS NOT NULL THEN
    UPDATE sales_order SET finance_revision=finance_revision+1 WHERE id=target;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER share_revision AFTER INSERT OR UPDATE ON cash_share FOR EACH ROW EXECUTE FUNCTION touch_finance();
CREATE TRIGGER match_revision AFTER INSERT OR UPDATE ON payment_match FOR EACH ROW EXECUTE FUNCTION touch_finance();
CREATE TRIGGER writeoff_revision AFTER INSERT OR UPDATE ON receipt_writeoff FOR EACH ROW EXECUTE FUNCTION touch_finance();
CREATE TRIGGER claim_revision AFTER UPDATE OF party_id ON cash_entry FOR EACH ROW
 WHEN (NEW.party_id IS DISTINCT FROM OLD.party_id) EXECUTE FUNCTION touch_finance();
CREATE TRIGGER purchase_revision AFTER UPDATE ON purchase_contract FOR EACH ROW EXECUTE FUNCTION touch_finance();
CREATE TRIGGER adjustment_revision AFTER INSERT ON receivable_adjustment FOR EACH ROW
 WHEN (NEW.phase='posted') EXECUTE FUNCTION touch_finance();
