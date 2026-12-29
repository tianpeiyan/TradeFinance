SET search_path=tf,pg_catalog;
-- 约定定金仅保存原始输入，空表示未约定。比例采用 0 到 100 的百分数。
CREATE FUNCTION deposit_due(total numeric, basis text, val numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN basis='percent' THEN round(total * val / 100,2) ELSE val END
$$;

CREATE TABLE sales_order (
  id uuid PRIMARY KEY,
  kind text GENERATED ALWAYS AS ('sale'::text) STORED,
  FOREIGN KEY(id,kind) REFERENCES document(id,kind),
  customer_id uuid NOT NULL, customer_kind text GENERATED ALWAYS AS ('customer'::text) STORED,
  FOREIGN KEY(customer_id,customer_kind) REFERENCES party(id,kind),
  customer_name required_text NOT NULL, customer_contract_number text,
  currency currency_code NOT NULL, rate fx_rate NOT NULL CHECK(currency<>'CNY' OR rate=1),
  contract_amount amount NOT NULL CHECK(contract_amount>0),
  contract_cny amount GENERATED ALWAYS AS (round(contract_amount*rate,2)) STORED,
  deposit_basis text CHECK(deposit_basis IN ('percent','amount')), deposit_value amount,
  deposit_amount amount GENERATED ALWAYS AS (deposit_due(contract_amount,deposit_basis,deposit_value)) STORED,
  CHECK ((deposit_basis IS NULL)=(deposit_value IS NULL)),
  CHECK (deposit_value <= CASE WHEN deposit_basis='percent' THEN 100 ELSE contract_amount END),
  payment_terms text, description text, item_total_reason text,
  owner_id uuid NOT NULL REFERENCES app_user,
  UNIQUE(id,customer_id,currency)
);
CREATE TABLE sales_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid NOT NULL REFERENCES sales_order,
  sort_no integer NOT NULL CHECK(sort_no>0), name required_text NOT NULL,
  quantity quantity_value NOT NULL CHECK(quantity>0), line_amount amount NOT NULL,
  UNIQUE(id,sale_id), UNIQUE(sale_id,sort_no) DEFERRABLE INITIALLY DEFERRED
);
COMMENT ON TABLE sales_item IS '商品明细可选，可有零货值配件。排序只改 sort_no，不据此重建行 ID';

CREATE TABLE margin_estimate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid NOT NULL REFERENCES sales_order,
  version_no integer NOT NULL CHECK(version_no>0), sale_revision integer NOT NULL CHECK(sale_revision>0),
  revenue_cny amount NOT NULL, purchase_cny amount, direct_cost_cny amount,
  estimate_cny signed_amount GENERATED ALWAYS AS
    (revenue_cny - purchase_cny - direct_cost_cny) STORED,
  assumption required_text NOT NULL, created_by uuid NOT NULL REFERENCES app_user,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(sale_id,version_no)
);
COMMENT ON TABLE margin_estimate IS '仅管理试算，固定本次收入折算和成本口径，任一成本缺失时结果为空。独立于实际流水及出口结算';
CREATE TRIGGER estimate_history BEFORE UPDATE OR DELETE ON margin_estimate FOR EACH ROW EXECUTE FUNCTION immutable_record();

CREATE TABLE purchase_contract (
  id uuid PRIMARY KEY, kind text GENERATED ALWAYS AS ('purchase'::text) STORED,
  FOREIGN KEY(id,kind) REFERENCES document(id,kind),
  sale_id uuid REFERENCES sales_order, supplier_id uuid NOT NULL,
  supplier_kind text GENERATED ALWAYS AS ('supplier'::text) STORED,
  FOREIGN KEY(supplier_id,supplier_kind) REFERENCES party(id,kind),
  supplier_name required_text NOT NULL, currency currency_code NOT NULL,
  rate fx_rate NOT NULL CHECK(currency<>'CNY' OR rate=1),
  contract_amount amount NOT NULL CHECK(contract_amount>0),
  contract_cny amount GENERATED ALWAYS AS (round(contract_amount*rate,2)) STORED,
  deposit_basis text CHECK(deposit_basis IN ('percent','amount')), deposit_value amount,
  deposit_amount amount GENERATED ALWAYS AS (deposit_due(contract_amount,deposit_basis,deposit_value)) STORED,
  CHECK ((deposit_basis IS NULL)=(deposit_value IS NULL)),
  CHECK (deposit_value <= CASE WHEN deposit_basis='percent' THEN 100 ELSE contract_amount END),
  description text, contact text, email text, delivery_place text, delivery_date date,
  coordinator text, invoice_required boolean NOT NULL DEFAULT false, notes text,
  bound_by uuid REFERENCES app_user, bound_at timestamptz, binding_reason text,
  CHECK ((bound_by IS NULL)=(bound_at IS NULL) AND (bound_at IS NULL OR sale_id IS NOT NULL))
);
COMMENT ON COLUMN purchase_contract.sale_id IS '允许先采购。货款通过采购合同找当前订单，后绑定不产生新资金';

CREATE TABLE payment_request (
  id uuid PRIMARY KEY, kind text GENERATED ALWAYS AS ('payment_request'::text) STORED,
  FOREIGN KEY(id,kind) REFERENCES document(id,kind),
  payee_id uuid REFERENCES party, payee_name required_text NOT NULL, account_id uuid,
  account_snapshot jsonb, payment_method text, due_date date, purpose text, notes text,
  currency currency_code NOT NULL, rate fx_rate NOT NULL CHECK(currency<>'CNY' OR rate=1),
  requested_amount amount NOT NULL CHECK(requested_amount>0),
  closed_by uuid REFERENCES app_user, closed_at timestamptz, close_reason required_text,
  CHECK (num_nonnulls(closed_by,closed_at,close_reason) IN (0,3)),
  FOREIGN KEY(account_id,payee_id) REFERENCES party_account(id,party_id),
  CHECK (account_id IS NULL OR (payee_id IS NOT NULL AND account_snapshot IS NOT NULL)),
  CHECK (account_snapshot IS NULL OR (jsonb_typeof(account_snapshot)='object' AND account_snapshot <> '{}'::jsonb))
);
COMMENT ON COLUMN payment_request.account_snapshot IS '留存申请时确认的账户引用和脱敏信息，临时账号仅留密文引用，允许无银行资料的收款方式';
CREATE TABLE payment_request_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid NOT NULL REFERENCES payment_request,
  line_no integer NOT NULL CHECK(line_no>0), nature text NOT NULL,
  sale_id uuid REFERENCES sales_order, purchase_id uuid REFERENCES purchase_contract,
  line_amount amount NOT NULL CHECK(line_amount>0), notes text,
  UNIQUE (request_id,line_no) DEFERRABLE INITIALLY DEFERRED, UNIQUE(id,request_id),
  CHECK ((nature='goods' AND purchase_id IS NOT NULL AND sale_id IS NULL)
      OR (nature='direct' AND purchase_id IS NULL AND sale_id IS NOT NULL)
      OR (nature='indirect' AND purchase_id IS NULL AND sale_id IS NULL))
);
CREATE VIEW v_request_line AS
SELECT l.*,coalesce(p.sale_id,l.sale_id) AS effective_sale_id
FROM payment_request_line l LEFT JOIN purchase_contract p ON p.id=l.purchase_id;
CREATE VIEW v_recent_payee AS
SELECT e.actor_id AS user_id, r.payee_id, max(e.occurred_at) AS used_at
FROM payment_request r JOIN document d ON d.id=r.id JOIN party p ON p.id=r.payee_id
JOIN approval_event e ON e.document_id=d.id AND e.action='submit'
WHERE d.status IN ('pending','approved') AND p.disabled_at IS NULL
  AND e.round_no=(SELECT max(t.round_no) FROM approval_event t WHERE t.document_id=d.id)
GROUP BY e.actor_id,r.payee_id;
COMMENT ON VIEW v_recent_payee IS '服务端先按当前人和可见单位过滤，再按 used_at DESC,payee_id 排序取最近 5 家';

CREATE FUNCTION check_request_total() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE rid uuid; r payment_request%ROWTYPE; n numeric;
BEGIN
  IF TG_TABLE_NAME='payment_request_line' THEN
    IF TG_OP='UPDATE' AND (OLD.id,OLD.request_id) IS DISTINCT FROM (NEW.id,NEW.request_id) THEN
      RAISE EXCEPTION '不允许移动申请行' USING ERRCODE='23514'; END IF;
    rid:=CASE WHEN TG_OP='DELETE' THEN OLD.request_id ELSE NEW.request_id END;
  ELSE rid:=NEW.id; END IF;
  IF EXISTS (SELECT FROM document WHERE id=rid AND status='void') THEN RETURN NULL; END IF;
  SELECT * INTO r FROM payment_request WHERE id=rid FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(sum(l.line_amount),0) INTO n FROM payment_request_line l WHERE l.request_id=rid;
  IF n<>r.requested_amount THEN RAISE EXCEPTION '申请合计和明细不符' USING ERRCODE='23514'; END IF;
  IF EXISTS (
    SELECT 1 FROM payment_request_line l JOIN purchase_contract p ON p.id=l.purchase_id
      JOIN document d ON d.id=p.id WHERE l.request_id=rid
       AND (d.status<>'approved' OR p.currency<>r.currency OR (r.payee_id IS NOT NULL AND p.supplier_id<>r.payee_id))
  ) OR (SELECT count(DISTINCT p.supplier_id) FROM payment_request_line l
          JOIN purchase_contract p ON p.id=l.purchase_id WHERE l.request_id=rid)>1 THEN
    RAISE EXCEPTION '申请的采购、币种或收款方不匹配' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER request_total AFTER INSERT OR UPDATE ON payment_request
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_request_total();
CREATE CONSTRAINT TRIGGER request_detail_total AFTER INSERT OR UPDATE OR DELETE ON payment_request_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_request_total();

-- 提交后冻结金额、付款对象、收款账户和行。需要变化时先撤回或重走审批。
CREATE FUNCTION lock_request_basis() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE rid uuid; state text;
BEGIN
  IF TG_TABLE_NAME='payment_request_line' THEN
    rid:=CASE WHEN TG_OP='INSERT' THEN NEW.request_id ELSE OLD.request_id END;
  ELSE rid:=OLD.id; END IF;
  SELECT status INTO state FROM document WHERE id=rid FOR NO KEY UPDATE;
  IF TG_TABLE_NAME='payment_request' AND TG_OP='UPDATE' THEN
    IF NEW.closed_at IS NOT NULL THEN
      IF state<>'approved' OR OLD.closed_at IS NOT NULL OR
         (to_jsonb(NEW)-ARRAY['kind','closed_at','closed_by','close_reason'])
          IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['kind','closed_at','closed_by','close_reason']) THEN
        RAISE EXCEPTION '只能单独关闭已获批申请的剩余额度' USING ERRCODE='23514'; END IF;
      UPDATE document SET revision=revision+1 WHERE id=rid;
      RETURN NEW;
    END IF;
  END IF;
  IF state NOT IN ('draft','rejected') THEN
    RAISE EXCEPTION '已提交的申请资料不可直接覆盖' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER request_open BEFORE INSERT ON payment_request
  FOR EACH ROW WHEN (NEW.closed_at IS NOT NULL) EXECUTE FUNCTION immutable_record();
CREATE TRIGGER request_lock BEFORE UPDATE OR DELETE ON payment_request FOR EACH ROW EXECUTE FUNCTION lock_request_basis();
CREATE TRIGGER request_line_lock BEFORE INSERT OR UPDATE OR DELETE ON payment_request_line FOR EACH ROW EXECUTE FUNCTION lock_request_basis();

-- 业务单号取号与插单同事务。单订单按稳定 ID 分组，其他按单据种类分组。
CREATE TABLE number_counter (
  kind text NOT NULL, sale_id uuid REFERENCES sales_order,
  last_value bigint NOT NULL CHECK(last_value>0),
  CHECK(kind IN ('sale','purchase','payment_request','shipment','receivable','receipt','payment','tax_refund','settlement')),
  CHECK(sale_id IS NULL OR kind IN ('purchase','payment_request')),
  UNIQUE NULLS NOT DISTINCT (kind,sale_id)
);
CREATE FUNCTION next_doc_number(k text, s uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
DECLARE prefix text; order_code text; seq bigint; candidate text;
BEGIN
  prefix:=CASE k WHEN 'sale' THEN 'XS' WHEN 'purchase' THEN 'CG' WHEN 'payment_request' THEN 'FK'
    WHEN 'shipment' THEN 'CY' WHEN 'receivable' THEN 'JH' WHEN 'receipt' THEN 'SK'
    WHEN 'payment' THEN 'ZF' WHEN 'tax_refund' THEN 'TS' WHEN 'settlement' THEN 'JS' END;
  IF s IS NOT NULL THEN
    SELECT number INTO STRICT order_code FROM document WHERE kind='sale' AND id=s FOR SHARE;
    IF length(order_code)>130 THEN order_code:=left(order_code,119)||'-'||left(s::text,10); END IF;
  END IF;
  LOOP
    INSERT INTO number_counter AS c(kind,sale_id,last_value) VALUES(k,s,1)
      ON CONFLICT (kind,sale_id) DO UPDATE SET last_value=c.last_value+1 RETURNING last_value INTO seq;
    candidate:=concat_ws('-',prefix,order_code,lpad(seq::text,greatest(length(seq::text),CASE WHEN s IS NULL THEN 8 ELSE 2 END),'0'));
    EXIT WHEN NOT EXISTS(SELECT FROM document WHERE kind=k AND lower(btrim(number))=lower(candidate));
  END LOOP;
  RETURN candidate;
END $$;
