SET search_path=tf,pg_catalog;
-- 结算版本按订单保存。既有结算不因新增退税、凭证或更正而变化。
ALTER TABLE sales_order ADD COLUMN finance_revision bigint NOT NULL DEFAULT 1 CHECK(finance_revision>0);
COMMENT ON COLUMN sales_order.finance_revision IS '业务服务在同事务内递增受影响订单的财务版本。结算预览必须带回原版本';
CREATE TABLE settlement (
  id uuid PRIMARY KEY, kind text GENERATED ALWAYS AS ('settlement'::text) STORED,
  FOREIGN KEY(id,kind) REFERENCES document(id,kind),
  sale_id uuid NOT NULL REFERENCES sales_order, version_no integer NOT NULL CHECK(version_no>0),
  finance_revision bigint NOT NULL CHECK(finance_revision>0),
  scope text NOT NULL CHECK(scope IN ('full','partial')), scope_reason text,
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND snapshot<>'{}'::jsonb),
  adjustment_cny signed_amount NOT NULL DEFAULT 0, result_cny signed_amount NOT NULL,
  sealed_at timestamptz, UNIQUE(sale_id,version_no),
  CHECK(scope='full' OR nullif(btrim(scope_reason),'') IS NOT NULL)
);
CREATE TABLE settlement_source (
  settlement_id uuid REFERENCES settlement, share_id uuid REFERENCES cash_share,
  included boolean NOT NULL, nature text NOT NULL CHECK(nature IN ('goods','direct','receipt','tax_refund')),
  currency currency_code NOT NULL, original_amount amount NOT NULL, amount_cny amount NOT NULL,
  basis jsonb NOT NULL CHECK(jsonb_typeof(basis)='object' AND basis<>'{}'::jsonb),
  PRIMARY KEY(settlement_id,share_id),
  CHECK (included OR nature<>'tax_refund')
);
COMMENT ON COLUMN settlement_source.basis IS '此份额在保存时的单号、业务日、对方、汇率、分配与核销依据、凭证版本引用';
CREATE TABLE settlement_adjustment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_id uuid NOT NULL REFERENCES settlement,
  reason required_text NOT NULL, delta_cny signed_amount NOT NULL CHECK(delta_cny<>0),
  UNIQUE(id,settlement_id)
);
COMMENT ON TABLE settlement_adjustment IS '独立核算增减项，已作为资金扣过的售后款不得再录入，不写资金表';

CREATE TABLE attachment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), storage_key required_text NOT NULL UNIQUE,
  original_name required_text NOT NULL, mime_type required_text NOT NULL,
  byte_size bigint NOT NULL CHECK(byte_size>0), sha256_hex text NOT NULL CHECK(sha256_hex ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK(state IN ('pending','ready','quarantined','expired'))
);
COMMENT ON TABLE attachment IS '文件保存在私有存储，键不可复用。此表仅存元数据，无公开链接';
CREATE TABLE attachment_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attachment_id uuid NOT NULL REFERENCES attachment,
  document_id uuid REFERENCES document, party_id uuid REFERENCES party,
  approval_id uuid, adjustment_id uuid, account_id uuid,
  purpose text NOT NULL CHECK(purpose IN ('contract','application','approval','proof','shipping',
                  'receivable','adjustment','party_license','bank_record','mandate','supplement')),
  created_by uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now(),
  removed_by uuid REFERENCES app_user, removed_at timestamptz, removal_reason required_text,
  FOREIGN KEY(approval_id,document_id) REFERENCES approval_event(id,document_id),
  FOREIGN KEY(adjustment_id,document_id) REFERENCES settlement_adjustment(id,settlement_id),
  FOREIGN KEY(account_id,party_id) REFERENCES party_account(id,party_id),
  CHECK (num_nonnulls(document_id,party_id)=1),
  CHECK ((purpose IN ('party_license','bank_record','mandate'))=(party_id IS NOT NULL)),
  CHECK ((purpose='approval')=(approval_id IS NOT NULL)),
  CHECK ((purpose='adjustment')=(adjustment_id IS NOT NULL)),
  CHECK (account_id IS NULL OR purpose IN ('bank_record','mandate')),
  CHECK (num_nonnulls(removed_by,removed_at,removal_reason) IN (0,3))
);
CREATE UNIQUE INDEX link_once ON attachment_link(attachment_id,document_id,party_id,purpose,approval_id,adjustment_id,account_id)
  NULLS NOT DISTINCT WHERE removed_at IS NULL;

-- 上传成功后文件内容与对象键只读。重新上传另建一条，解除关联保留原因。
CREATE FUNCTION attachment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='attachment' THEN
    IF (to_jsonb(NEW)-'state') IS DISTINCT FROM (to_jsonb(OLD)-'state') OR OLD.state='expired' THEN
      RAISE EXCEPTION '附件内容不可覆盖' USING ERRCODE='23514'; END IF;
  ELSE
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL OR
      (to_jsonb(NEW)-ARRAY['removed_at','removed_by','removal_reason']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['removed_at','removed_by','removal_reason']) THEN
      RAISE EXCEPTION '仅允许解绑有效附件' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER file_immutable BEFORE UPDATE ON attachment FOR EACH ROW EXECUTE FUNCTION attachment_guard();
CREATE TRIGGER link_immutable BEFORE UPDATE ON attachment_link FOR EACH ROW EXECUTE FUNCTION attachment_guard();

CREATE FUNCTION check_settlement() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
DECLARE s settlement%ROWTYPE; subtotal numeric; adjustments numeric; rev bigint;
BEGIN
  IF TG_TABLE_NAME<>'settlement' THEN
    SELECT * INTO STRICT s FROM settlement WHERE id=NEW.settlement_id FOR UPDATE;
    IF s.sealed_at IS NOT NULL THEN RAISE EXCEPTION '结算已封存' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.sealed_at IS NOT NULL THEN RAISE EXCEPTION '先写结算明细，再封存' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.sealed_at IS NOT NULL OR NEW.sealed_at IS NULL OR
    (to_jsonb(NEW)-'sealed_at'-'kind')<>(to_jsonb(OLD)-'sealed_at'-'kind') THEN
    RAISE EXCEPTION '已保存的结算仅可另存新版' USING ERRCODE='23514'; END IF;
  SELECT o.finance_revision INTO rev FROM sales_order o JOIN document d ON d.id=o.id
    WHERE o.id=NEW.sale_id AND d.status='approved' FOR NO KEY UPDATE OF o;
  IF rev IS DISTINCT FROM NEW.finance_revision THEN RAISE EXCEPTION '请重新提取结算' USING ERRCODE='23514'; END IF;
  IF NEW.version_no<>(SELECT coalesce(max(version_no),0)+1 FROM settlement
                      WHERE sale_id=NEW.sale_id AND sealed_at IS NOT NULL) THEN
    RAISE EXCEPTION '结算须按订单依次保存新版' USING ERRCODE='23514'; END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT * FROM v_order_cash WHERE sale_id=NEW.sale_id) v
    FULL JOIN (SELECT * FROM settlement_source WHERE settlement_id=NEW.id) l USING (share_id)
    WHERE v.share_id IS NULL OR l.share_id IS NULL
      OR (v.nature,v.currency,v.share_amount,v.share_cny) IS DISTINCT FROM
         (l.nature,l.currency,l.original_amount,l.amount_cny)
      OR (NOT l.included AND (NEW.scope='full' OR EXISTS
           (SELECT FROM receipt_writeoff w WHERE w.share_id=l.share_id AND w.reversed_at IS NULL)))
  ) OR (NEW.scope='partial' AND NOT EXISTS
      (SELECT FROM settlement_source WHERE settlement_id=NEW.id AND NOT included)) THEN
    RAISE EXCEPTION '结算范围与有效份额不一致，或排除了必须纳入的金额' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(CASE WHEN nature IN ('goods','direct') THEN -amount_cny ELSE amount_cny END),0)
    INTO subtotal FROM settlement_source WHERE settlement_id=NEW.id AND included;
  SELECT coalesce(sum(delta_cny),0) INTO adjustments FROM settlement_adjustment WHERE settlement_id=NEW.id;
  IF NEW.adjustment_cny<>adjustments OR NEW.result_cny<>subtotal+adjustments THEN
    RAISE EXCEPTION '结算金额与来源或调整不符' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER settlement_save BEFORE INSERT OR UPDATE ON settlement FOR EACH ROW EXECUTE FUNCTION check_settlement();
CREATE TRIGGER settlement_no_delete BEFORE DELETE ON settlement FOR EACH ROW EXECUTE FUNCTION immutable_record();
CREATE TRIGGER source_add BEFORE INSERT ON settlement_source FOR EACH ROW EXECUTE FUNCTION check_settlement();
CREATE TRIGGER adjustment_add BEFORE INSERT ON settlement_adjustment FOR EACH ROW EXECUTE FUNCTION check_settlement();
CREATE TRIGGER source_frozen BEFORE UPDATE OR DELETE ON settlement_source FOR EACH ROW EXECUTE FUNCTION immutable_record();
CREATE TRIGGER adjustment_frozen BEFORE UPDATE OR DELETE ON settlement_adjustment FOR EACH ROW EXECUTE FUNCTION immutable_record();

CREATE VIEW v_order_totals AS
SELECT s.id AS sale_id, d.status AS sale_status,
       CASE WHEN d.status='approved' THEN s.contract_cny ELSE 0 END AS contract_cny,
       coalesce(c.received,0) AS received_cny, coalesce(c.tax,0) AS refund_cny,
       coalesce(c.goods,0) AS goods_cny, coalesce(c.direct,0) AS direct_cny,
       coalesce(c.balance,0) AS cash_difference_cny,
       latest.id AS latest_settlement_id, latest.result_cny,
       latest.finance_revision<>s.finance_revision AS needs_review
FROM sales_order s JOIN document d ON d.id=s.id AND d.status<>'void'
LEFT JOIN (
  SELECT sale_id, sum(share_cny) FILTER (WHERE nature='receipt') AS received,
         sum(share_cny) FILTER (WHERE nature='tax_refund') AS tax,
         sum(share_cny) FILTER (WHERE nature='goods') AS goods,
         sum(share_cny) FILTER (WHERE nature='direct') AS direct,
         sum(CASE WHEN nature IN ('goods','direct') THEN -share_cny ELSE share_cny END) AS balance
  FROM v_order_cash GROUP BY sale_id
) c ON c.sale_id=s.id
LEFT JOIN LATERAL (
 SELECT id,finance_revision,result_cny FROM settlement
 WHERE sale_id=s.id AND sealed_at IS NOT NULL ORDER BY version_no DESC LIMIT 1
) latest ON true;
