-- F0 结构基线。只在新数据库的单一事务内执行，见 README.md。
CREATE SCHEMA tf;
REVOKE ALL ON SCHEMA tf FROM PUBLIC;
SET search_path = tf, pg_catalog;
-- 使用无 typmod 的 numeric 先校验再存，避免三位小数在 CHECK 前已被四舍五入。
CREATE DOMAIN signed_amount AS numeric
  CHECK (abs(VALUE) < 10000000000000000 AND VALUE = round(VALUE,2));
CREATE DOMAIN amount AS signed_amount CHECK (VALUE >= 0);
CREATE DOMAIN quantity_value AS numeric
  CHECK (VALUE >= 0 AND VALUE < 1000000000000 AND VALUE = round(VALUE,6));
CREATE DOMAIN fx_rate AS quantity_value CHECK (VALUE > 0);
CREATE DOMAIN currency_code AS text CHECK (VALUE IN ('CNY','USD','EUR','HKD','GBP'));
CREATE DOMAIN required_text AS text CHECK (btrim(VALUE) <> '');

CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  login required_text NOT NULL, display_name required_text NOT NULL,
  identity_provider required_text NOT NULL, identity_subject required_text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), disabled_at timestamptz,
  UNIQUE (identity_provider,identity_subject)
);
CREATE UNIQUE INDEX login_key ON app_user(lower(btrim(login)));
COMMENT ON TABLE app_user IS '真实人员与认证主体绑定。停用后保留历史身份。此库不保存登录明文或会话令牌';
CREATE TABLE app_role (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code required_text NOT NULL UNIQUE,
  name required_text NOT NULL, disabled_at timestamptz
);
CREATE TABLE user_role (
  user_id uuid REFERENCES app_user, role_id uuid REFERENCES app_role,
  assigned_by uuid NOT NULL REFERENCES app_user, assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,role_id)
);
CREATE TABLE role_permission (
  role_id uuid REFERENCES app_role, action_key required_text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('own','granted','all')),
  PRIMARY KEY (role_id,action_key)
);
COMMENT ON COLUMN role_permission.action_key IS '如 payment.approve、bank.read、attachment.download、settlement.read。服务端按动作白名单校验，缺省拒绝';

CREATE TABLE party (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('customer','supplier','forwarder','other')),
  code required_text NOT NULL, name required_text NOT NULL, short_name text, contact text,
  owner_id uuid NOT NULL REFERENCES app_user, created_by uuid NOT NULL REFERENCES app_user,
  created_at timestamptz NOT NULL DEFAULT now(), disabled_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  UNIQUE (id,kind)
);
CREATE UNIQUE INDEX party_code_key ON party(lower(btrim(code)));
CREATE INDEX party_list ON party(kind,name,id) WHERE disabled_at IS NULL;
CREATE TABLE supply_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name required_text NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user, disabled_at timestamptz
);
CREATE UNIQUE INDEX category_key ON supply_category(lower(btrim(name)));
CREATE TABLE supplier_category (
  party_id uuid NOT NULL, kind text GENERATED ALWAYS AS ('supplier'::text) STORED,
  category_id uuid NOT NULL REFERENCES supply_category, PRIMARY KEY (party_id,category_id),
  FOREIGN KEY (party_id,kind) REFERENCES party(id,kind)
);
CREATE TABLE party_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), party_id uuid NOT NULL REFERENCES party,
  account_type text NOT NULL CHECK(account_type IN ('corporate','personal')),
  holder required_text NOT NULL, bank_name text,
  number_encrypted bytea NOT NULL CHECK(octet_length(number_encrypted)>0),
  key_ref required_text NOT NULL, last_four text NOT NULL CHECK (last_four ~ '^[0-9A-Za-z]{1,4}$'),
  is_default boolean NOT NULL DEFAULT false, disabled_at timestamptz,
  created_by uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,party_id), CHECK (disabled_at IS NULL OR NOT is_default)
);
COMMENT ON TABLE party_account IS '只含对方账户。改收款信息新增一行并停用原行，历史单据继续引用原账户。账户可不建';
CREATE UNIQUE INDEX party_one_default ON party_account(party_id) WHERE is_default AND disabled_at IS NULL;
CREATE FUNCTION account_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
BEGIN
  IF (to_jsonb(NEW)-'disabled_at'-'is_default') IS DISTINCT FROM
     (to_jsonb(OLD)-'disabled_at'-'is_default') OR OLD.disabled_at IS NOT NULL THEN
    RAISE EXCEPTION '账户身份不可覆盖，请新增账户并停用旧账户' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_guard BEFORE UPDATE ON party_account FOR EACH ROW EXECUTE FUNCTION account_guard();

CREATE TABLE document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('sale','purchase','payment_request','shipment','receivable',
                                     'receipt','payment','tax_refund','settlement')),
  number required_text NOT NULL CHECK (length(number)<=160),
  biz_date date NOT NULL CHECK (isfinite(biz_date)),
  status text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_by uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now(),
  voided_by uuid REFERENCES app_user, voided_at timestamptz, void_reason required_text,
  CHECK (CASE WHEN kind IN ('sale','purchase','payment_request')
          THEN status IN ('draft','pending','approved','rejected','void')
          WHEN kind='receivable' THEN status IN ('draft','posted','void')
          WHEN kind='settlement' THEN status='posted'
          ELSE status IN ('posted','void') END),
  CHECK (num_nonnulls(voided_by,voided_at,void_reason)=CASE WHEN status='void' THEN 3 ELSE 0 END),
  UNIQUE (id,kind)
);
CREATE UNIQUE INDEX document_number_key ON document(kind,lower(btrim(number)));
CREATE INDEX document_inbox ON document(kind,status,biz_date DESC,id);
CREATE INDEX document_mine ON document(created_by,kind,biz_date DESC,id);
COMMENT ON TABLE document IS '共用身份、编号、业务日、状态和版本。不同单据只通过 UUID 关联，审批状态与付款余额分开';
CREATE TABLE document_grant (
  document_id uuid REFERENCES document, user_id uuid REFERENCES app_user,
  granted_by uuid NOT NULL REFERENCES app_user, granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(document_id,user_id)
);
CREATE TABLE party_grant (
  party_id uuid REFERENCES party, user_id uuid REFERENCES app_user,
  granted_by uuid NOT NULL REFERENCES app_user, granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(party_id,user_id)
);
CREATE TABLE approval_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), document_id uuid NOT NULL REFERENCES document,
  round_no integer NOT NULL CHECK(round_no>0), revision integer NOT NULL CHECK(revision>0),
  action text NOT NULL CHECK(action IN ('submit','approve','reject','withdraw')),
  actor_id uuid NOT NULL REFERENCES app_user, occurred_at timestamptz NOT NULL DEFAULT now(),
  opinion text, exception_reason required_text, basis jsonb NOT NULL CHECK(jsonb_typeof(basis)='object'),
  CHECK(action NOT IN ('reject','withdraw') OR nullif(btrim(opinion),'') IS NOT NULL),
  UNIQUE(id,document_id), UNIQUE(document_id,round_no,action)
);
CREATE UNIQUE INDEX one_decision ON approval_event(document_id,round_no) WHERE action<>'submit';
COMMENT ON COLUMN approval_event.basis IS '审批当时的单号、金额、行、收款信息和依据引用快照，敏感字段不保存明文';

CREATE TABLE request_dedup (
  actor_id uuid REFERENCES app_user, operation required_text, client_key uuid,
  payload_digest required_text NOT NULL, result_ref uuid,
  received_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  PRIMARY KEY(actor_id,operation,client_key),
  CHECK ((completed_at IS NULL)=(result_ref IS NULL))
);
COMMENT ON TABLE request_dedup IS '同一操作者、命令、请求键仅授予一次执行资格。相同内容返回原结果，不同内容拒绝';
CREATE TABLE audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES app_user,
  operation_id uuid NOT NULL, action required_text NOT NULL,
  entity_type required_text NOT NULL, entity_id uuid NOT NULL,
  document_id uuid REFERENCES document, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text, before_state jsonb, after_state jsonb,
  CHECK (before_state IS NOT NULL OR after_state IS NOT NULL)
);
CREATE INDEX audit_object ON audit_event(entity_type,entity_id,occurred_at);
CREATE INDEX audit_operation ON audit_event(operation_id);
COMMENT ON TABLE audit_event IS '含更正前后值、解除关联、作废、授权等。仅在审计中允许实体标识脱离现存行';
CREATE FUNCTION immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '只允许追加记录 %',TG_TABLE_NAME USING ERRCODE='23514'; END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_event FOR EACH ROW EXECUTE FUNCTION immutable_record();
CREATE TRIGGER approval_immutable BEFORE UPDATE OR DELETE ON approval_event FOR EACH ROW EXECUTE FUNCTION immutable_record();

CREATE TABLE import_batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_book required_text NOT NULL,
  format_version smallint NOT NULL CHECK(format_version BETWEEN 1 AND 5),
  backup_digest required_text NOT NULL, backup_ref required_text NOT NULL,
  state text NOT NULL CHECK(state IN ('checking','blocked','verified','committed','failed')),
  started_by uuid NOT NULL REFERENCES app_user, started_at timestamptz NOT NULL DEFAULT now(),
  report jsonb, finished_at timestamptz,
  UNIQUE(id,source_book), UNIQUE(source_book,backup_digest)
);
CREATE TABLE import_map (
  batch_id uuid NOT NULL, source_book required_text NOT NULL, source_kind required_text NOT NULL,
  legacy_id required_text NOT NULL, target_kind required_text NOT NULL, target_id uuid NOT NULL,
  source_revision integer CHECK(source_revision>=0), source_digest required_text NOT NULL,
  PRIMARY KEY(source_book,source_kind,legacy_id),
  FOREIGN KEY(batch_id,source_book) REFERENCES import_batch(id,source_book)
);
CREATE INDEX import_target ON import_map(target_kind,target_id);
