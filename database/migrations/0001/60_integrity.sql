SET search_path=tf,pg_catalog;
-- 每个父表必须且只能有匹配种类的子单。单据删除统一走明确的业务动作。
CREATE FUNCTION check_document_body() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE valid boolean;
BEGIN
  SELECT CASE NEW.kind
    WHEN 'sale' THEN EXISTS(SELECT FROM sales_order WHERE id=NEW.id)
    WHEN 'purchase' THEN EXISTS(SELECT FROM purchase_contract WHERE id=NEW.id)
    WHEN 'payment_request' THEN EXISTS(SELECT FROM payment_request WHERE id=NEW.id)
    WHEN 'shipment' THEN EXISTS(SELECT FROM shipment WHERE id=NEW.id)
    WHEN 'receivable' THEN EXISTS(SELECT FROM receivable WHERE id=NEW.id)
    WHEN 'settlement' THEN EXISTS(SELECT FROM settlement WHERE id=NEW.id AND sealed_at IS NOT NULL)
    ELSE EXISTS(SELECT FROM cash_entry WHERE id=NEW.id)
  END INTO valid;
  IF NOT valid THEN RAISE EXCEPTION '缺少单据内容或结算未封存 %',NEW.kind USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER document_body AFTER INSERT ON document DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION check_document_body();
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['document','sales_order','purchase_contract','payment_request','shipment','receivable',
                           'cash_entry','settlement','party_account','attachment','attachment_link'] LOOP
   EXECUTE format('CREATE TRIGGER retain_identity BEFORE DELETE OR UPDATE OF id ON %I
                   FOR EACH ROW EXECUTE FUNCTION immutable_record()',t);
 END LOOP;
END $$;

CREATE FUNCTION guard_document() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE required_action text;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.replaced_by_id IS NOT NULL THEN
      RAISE EXCEPTION '不能直接新增已被更正的单据' USING ERRCODE='23514'; END IF;
    IF NEW.kind IN ('sale','purchase','payment_request') AND NEW.status<>'draft'
       OR NEW.kind='shipment' AND NEW.status<>'posted' THEN
       RAISE EXCEPTION '单据初始状态不正确' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (OLD.kind,OLD.created_by,OLD.created_at) IS DISTINCT FROM (NEW.kind,NEW.created_by,NEW.created_at)
     OR OLD.status='void' OR OLD.kind='settlement' THEN
    RAISE EXCEPTION '单据身份和历史不可覆盖' USING ERRCODE='23514'; END IF;
  IF OLD.status NOT IN ('draft','rejected') AND NEW.biz_date<>OLD.biz_date AND OLD.kind<>'shipment' THEN
    RAISE EXCEPTION '已提交的业务日不得直接覆盖' USING ERRCODE='23514'; END IF;
  IF NEW.number<>OLD.number AND OLD.status NOT IN ('draft','rejected') AND (
     OLD.status='pending' OR NEW.status<>OLD.status OR NOT EXISTS(
       SELECT FROM audit_event WHERE document_id=OLD.id AND action='document.renumber'
        AND nullif(btrim(reason),'') IS NOT NULL
        AND before_state @> jsonb_build_object('revision',OLD.revision,'number',OLD.number)
        AND after_state @> jsonb_build_object('number',NEW.number))) THEN
    RAISE EXCEPTION '更正单号须先登记原版本、前后编号和理由' USING ERRCODE='23514'; END IF;
  NEW.revision:=OLD.revision+1;
  IF NEW.kind IN ('sale','purchase','payment_request') AND NEW.status<>OLD.status AND NEW.status<>'void' THEN
    required_action:=CASE NEW.status WHEN 'pending' THEN 'submit' WHEN 'approved' THEN 'approve'
      WHEN 'rejected' THEN 'reject' ELSE 'withdraw' END;
    IF NOT EXISTS (SELECT FROM approval_event WHERE document_id=NEW.id AND action=required_action AND revision=OLD.revision) THEN
      RAISE EXCEPTION '请通过审批事件变更状态' USING ERRCODE='23514'; END IF;
  END IF;
  -- 先退出旧登记，再在同一事务插入新流水。后继不能指向已存在的其他交易。
  IF NEW.kind='payment' AND NEW.replaced_by_id IS NOT NULL AND current_user<>'tf_migrator' THEN
    RAISE EXCEPTION '付款更正须通过同笔更正操作' USING ERRCODE='23514'; END IF;
  IF NEW.replaced_by_id IS NOT NULL AND EXISTS (SELECT FROM document WHERE id=NEW.replaced_by_id) THEN
    RAISE EXCEPTION '更正须新建同类替代流水' USING ERRCODE='23514'; END IF;
  IF NEW.status='void' AND (
    (NEW.kind='sale' AND (EXISTS (SELECT FROM purchase_contract x JOIN document d ON d.id=x.id
           WHERE x.sale_id=NEW.id AND d.status<>'void')
       OR EXISTS (SELECT FROM shipment_line x JOIN document d ON d.id=x.shipment_id
           WHERE x.sale_id=NEW.id AND d.status<>'void')
       OR EXISTS (SELECT FROM receivable_line x JOIN document d ON d.id=x.receivable_id
           WHERE x.sale_id=NEW.id AND d.status<>'void')
       OR EXISTS (SELECT FROM payment_request_line x JOIN document d ON d.id=x.request_id
           WHERE x.sale_id=NEW.id AND d.status<>'void')
       OR EXISTS (SELECT FROM cash_share WHERE sale_id=NEW.id AND reversed_at IS NULL)
       OR EXISTS (SELECT FROM settlement WHERE sale_id=NEW.id)))
    OR (NEW.kind='purchase' AND (EXISTS (SELECT FROM payment_request_line x JOIN document d ON d.id=x.request_id
           WHERE x.purchase_id=NEW.id AND d.status<>'void')
       OR EXISTS (SELECT FROM cash_share WHERE purchase_id=NEW.id AND reversed_at IS NULL)))
    OR (NEW.kind='payment_request' AND EXISTS (
       SELECT FROM payment_match m JOIN payment_request_line l ON m.line_id=l.id
       WHERE l.request_id=NEW.id AND m.reversed_at IS NULL))
  ) THEN RAISE EXCEPTION '仍有下游业务，不能直接作废' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_document BEFORE INSERT OR UPDATE ON document FOR EACH ROW EXECUTE FUNCTION guard_document();

-- 保留历史外键，禁止新建关系引用已经作废的来源。与上游作废在同一行互斥。
CREATE FUNCTION require_live_source() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE source_id uuid;
BEGIN
  source_id:=NEW.sale_id;
  IF TG_TABLE_NAME='payment_request_line' THEN source_id:=coalesce(source_id,NEW.purchase_id); END IF;
  IF source_id IS NOT NULL AND NOT EXISTS(
     SELECT FROM document WHERE id=source_id AND status<>'void' FOR SHARE) THEN
    RAISE EXCEPTION '不可引用已作废的业务来源' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER live_purchase BEFORE INSERT OR UPDATE OF sale_id ON purchase_contract
 FOR EACH ROW EXECUTE FUNCTION require_live_source();
CREATE TRIGGER live_request BEFORE INSERT OR UPDATE OF sale_id,purchase_id ON payment_request_line
 FOR EACH ROW EXECUTE FUNCTION require_live_source();
CREATE TRIGGER live_shipment BEFORE INSERT OR UPDATE OF sale_id ON shipment_line
 FOR EACH ROW EXECUTE FUNCTION require_live_source();
CREATE TRIGGER live_receivable BEFORE INSERT OR UPDATE OF sale_id ON receivable_line
 FOR EACH ROW EXECUTE FUNCTION require_live_source();

CREATE FUNCTION apply_approval() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE d document%ROWTYPE; round_now integer;
BEGIN
  SELECT * INTO STRICT d FROM document WHERE id=NEW.document_id FOR UPDATE;
  SELECT coalesce(max(round_no),0) INTO round_now FROM approval_event
    WHERE document_id=d.id AND id<>NEW.id;
  IF d.kind NOT IN ('sale','purchase','payment_request') OR d.revision<>NEW.revision
    OR (NEW.action='submit' AND (d.status NOT IN ('draft','rejected') OR NEW.round_no<>round_now+1))
    OR (NEW.action<>'submit' AND (d.status<>'pending' OR NEW.round_no<>round_now))
    OR NOT EXISTS (SELECT FROM app_user WHERE id=NEW.actor_id AND disabled_at IS NULL) THEN
    RAISE EXCEPTION '审批身份、轮次、版本或原状态不符' USING ERRCODE='23514'; END IF;
  IF NEW.action IN ('submit','approve') THEN
    IF (d.kind='sale' AND NOT EXISTS (SELECT FROM sales_order WHERE id=d.id)) OR
       (d.kind='purchase' AND NOT EXISTS (SELECT FROM purchase_contract WHERE id=d.id)) THEN
      RAISE EXCEPTION '合同内容不完整' USING ERRCODE='23514'; END IF;
    IF d.kind='purchase' AND NOT EXISTS (
       SELECT FROM attachment_link l JOIN attachment f ON f.id=l.attachment_id
       WHERE l.document_id=d.id AND l.removed_at IS NULL AND l.purpose='contract' AND f.state='ready') THEN
      RAISE EXCEPTION '提交采购合同须附有效文件' USING ERRCODE='23514'; END IF;
    IF d.kind='purchase' AND NEW.action='approve' AND NEW.exception_reason IS NULL AND EXISTS (
       SELECT FROM purchase_contract p JOIN document s ON s.id=p.sale_id
        WHERE p.id=d.id AND s.status<>'approved') THEN
      RAISE EXCEPTION '请填写提前采购依据' USING ERRCODE='23514'; END IF;
    IF d.kind='payment_request' THEN
      IF NOT EXISTS (SELECT FROM payment_request WHERE id=d.id) THEN
         RAISE EXCEPTION '缺少付款申请' USING ERRCODE='23514'; END IF;
      PERFORM a.id FROM payment_request r JOIN party_account a ON a.id=r.account_id WHERE r.id=d.id FOR SHARE OF a;
      IF EXISTS(SELECT FROM payment_request r JOIN party_account a ON a.id=r.account_id
                WHERE r.id=d.id AND a.disabled_at IS NOT NULL) THEN
        RAISE EXCEPTION '收款账户已停用，请复核' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  UPDATE document SET status=CASE NEW.action WHEN 'submit' THEN 'pending' WHEN 'approve' THEN 'approved'
       WHEN 'reject' THEN 'rejected' ELSE 'draft' END WHERE id=d.id;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_transition AFTER INSERT ON approval_event FOR EACH ROW EXECUTE FUNCTION apply_approval();

CREATE FUNCTION guard_party_change() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='sales_order' THEN
    IF (OLD.customer_id,OLD.currency) IS DISTINCT FROM (NEW.customer_id,NEW.currency)
       AND (EXISTS (SELECT FROM purchase_contract WHERE sale_id=OLD.id)
       OR EXISTS (SELECT FROM payment_request_line WHERE sale_id=OLD.id)
       OR EXISTS (SELECT FROM shipment_line WHERE sale_id=OLD.id)
       OR EXISTS (SELECT FROM receivable_line WHERE sale_id=OLD.id)
       OR EXISTS (SELECT FROM settlement WHERE sale_id=OLD.id)
       OR EXISTS (SELECT FROM cash_share WHERE sale_id=OLD.id AND reversed_at IS NULL)) THEN
      RAISE EXCEPTION '订单已有引用，禁止直接换客或改币种' USING ERRCODE='23514'; END IF;
  ELSE
    IF (OLD.supplier_id,OLD.currency) IS DISTINCT FROM (NEW.supplier_id,NEW.currency)
       OR (OLD.sale_id IS NOT NULL AND NEW.sale_id IS DISTINCT FROM OLD.sale_id) THEN
      IF EXISTS (SELECT FROM payment_request_line WHERE purchase_id=OLD.id)
       OR EXISTS (SELECT FROM cash_share WHERE purchase_id=OLD.id AND reversed_at IS NULL) THEN
        RAISE EXCEPTION '采购已有付款关系，禁止覆盖归属' USING ERRCODE='23514'; END IF;
    END IF;
    IF OLD.sale_id IS NULL AND NEW.sale_id IS NOT NULL AND EXISTS
      (SELECT FROM document WHERE id=OLD.id AND status='approved') THEN
      IF NEW.bound_by IS NULL OR NOT EXISTS(SELECT FROM document WHERE id=NEW.sale_id AND status='approved') THEN
        RAISE EXCEPTION '请指定绑定人和已审批的订单' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_party BEFORE UPDATE ON sales_order FOR EACH ROW EXECUTE FUNCTION guard_party_change();
CREATE TRIGGER purchase_party BEFORE UPDATE ON purchase_contract FOR EACH ROW EXECUTE FUNCTION guard_party_change();

-- 为未被唯一键或组合索引左前缀覆盖的外键补索引。只在此版本建库阶段执行一次。
DO $$
DECLARE k record;
BEGIN
 FOR k IN
   SELECT c.conrelid::regclass AS rel, c.conname, c.conkey,
     (SELECT string_agg(quote_ident(a.attname),', ' ORDER BY x.n)
      FROM unnest(c.conkey) WITH ORDINALITY x(att,n)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=x.att) AS fields
   FROM pg_constraint c WHERE c.contype='f' AND c.connamespace='tf'::regnamespace ORDER BY 1,2
 LOOP
   IF NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=k.rel AND i.indpred IS NULL
     AND i.indisvalid AND ((i.indkey::smallint[])[0:cardinality(k.conkey)-1]=k.conkey
       OR (i.indisunique AND i.indnkeyatts=1 AND i.indkey[0]=k.conkey[1])))
   THEN EXECUTE format('CREATE INDEX %I ON %s (%s)','ix_'||k.conname,k.rel,k.fields); END IF;
 END LOOP;
END $$;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA tf FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA tf FROM PUBLIC;

-- 运行角色只有业务 DML。行锁所需的 UPDATE 限于可编辑列，取号不开放计数表写入。
GRANT USAGE ON SCHEMA tf TO tf_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA tf TO tf_runtime;
GRANT EXECUTE ON FUNCTION deposit_due(numeric,text,numeric), next_doc_number(text,uuid),
  cash_bank_key(text,boolean), cash_take(int8multirange,numeric), cash_value(int8multirange,numeric),
  correct_payment(uuid,amount,uuid,required_text,jsonb,jsonb) TO tf_runtime;
GRANT INSERT ON app_user,app_role,user_role,role_permission,party,supply_category,supplier_category,
  party_account,document,document_grant,party_grant,approval_event,request_dedup,audit_event,sales_order,
  sales_item,margin_estimate,purchase_contract,payment_request,payment_request_line,shipment,shipment_line,
  receivable,receivable_line,receivable_source,receivable_adjustment,cash_entry,cash_share,payment_match,
  receipt_writeoff,settlement,settlement_source,settlement_adjustment,attachment,attachment_link TO tf_runtime;
GRANT UPDATE ON party,document,sales_order,sales_item,purchase_contract,payment_request,payment_request_line,
  shipment,shipment_line,receivable,receivable_line,receivable_source,receivable_adjustment TO tf_runtime;
GRANT UPDATE(disabled_at,is_default) ON party_account TO tf_runtime;
GRANT UPDATE(completed_at,result_ref) ON request_dedup TO tf_runtime;
GRANT UPDATE(party_id,claimed_by,claimed_at,claim_reason,unknown_reason,voided_at) ON cash_entry TO tf_runtime;
GRANT UPDATE(reversed_at,reversed_by,reversal_reason) ON cash_share,payment_match,receipt_writeoff TO tf_runtime;
GRANT UPDATE(sealed_at) ON settlement TO tf_runtime;
GRANT UPDATE(state) ON attachment TO tf_runtime;
GRANT UPDATE(removed_at,removed_by,removal_reason) ON attachment_link TO tf_runtime;
GRANT DELETE ON sales_item,payment_request_line,shipment_line,receivable_line,receivable_source,
  receivable_adjustment TO tf_runtime;
