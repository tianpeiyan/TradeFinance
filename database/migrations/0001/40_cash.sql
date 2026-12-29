SET search_path = tf, pg_catalog;

-- 实际资金、归属、核销。金额原币入账，人民币采用发生日汇率。
-- 以 document.id 为登记单身份。申请审批和关系表均不产生第二笔现金。
CREATE TABLE cash_entry (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('receipt','payment','tax_refund')),
    FOREIGN KEY (id,kind) REFERENCES document(id,kind),
    currency currency_code NOT NULL,
    rate fx_rate NOT NULL,
    principal amount NOT NULL CHECK (principal > 0),
    principal_cny amount GENERATED ALWAYS AS (round(principal * rate,2)) STORED,
    fee amount NOT NULL DEFAULT 0,
    fee_cny amount GENERATED ALWAYS AS (round(fee * rate,2)) STORED,
    CHECK (currency <> 'CNY' OR rate = 1),
    CHECK (kind = 'payment' OR fee = 0),
    CHECK (kind <> 'tax_refund' OR currency = 'CNY'),
    party_id uuid REFERENCES party(id),
    party_name text,                         -- 付款人原文或实际收款方名称，保留第三方代付
    unknown_reason text,
    claimed_by uuid REFERENCES app_user(id),
    claimed_at timestamptz,
    claim_reason text,
    CHECK (kind = 'tax_refund' OR nullif(btrim(party_name),'') IS NOT NULL),
    CHECK (kind <> 'receipt' OR party_id IS NOT NULL OR nullif(btrim(unknown_reason),'') IS NOT NULL),
    CHECK ((claimed_by IS NULL) = (claimed_at IS NULL)),
    CHECK (claimed_by IS NULL OR (party_id IS NOT NULL AND kind <> 'tax_refund')),
    request_id uuid REFERENCES payment_request(id),  -- 由获批申请直接办理。补录后匹配仍留空
    payment_method text,
    account_id uuid,
    account_snapshot jsonb,
    FOREIGN KEY (account_id,party_id) REFERENCES party_account(id,party_id),
    CHECK (account_id IS NULL OR (party_id IS NOT NULL AND account_snapshot IS NOT NULL)),
    CHECK (account_snapshot IS NULL OR (jsonb_typeof(account_snapshot)='object' AND account_snapshot<>'{}'::jsonb)),
    CHECK ((kind = 'payment' AND nullif(btrim(payment_method),'') IS NOT NULL)
        OR (kind <> 'payment' AND request_id IS NULL AND payment_method IS NULL
            AND account_id IS NULL AND account_snapshot IS NULL)),
    notes text,
    entry_reason text,                       -- 例外补录依据，独立于认领和预收线索
    company_account text,                    -- 本方收付账户，与对方收款账户不同
    bank_reference text,
    bank_occurrence integer NOT NULL DEFAULT 0 CHECK (bank_occurrence >= 0),
    distinct_from_id uuid REFERENCES cash_entry(id),
    distinct_reason text,
    CHECK ((bank_occurrence=0 AND distinct_from_id IS NULL AND distinct_reason IS NULL)
        OR (kind='payment' AND bank_occurrence>0 AND distinct_from_id IS NOT NULL
            AND distinct_from_id<>id AND nullif(btrim(distinct_reason),'') IS NOT NULL)),
    voided_at timestamptz                     -- 由单据作废动作释放银行身份
);
COMMENT ON COLUMN cash_entry.notes IS '预收项目线索、付款及退税说明，认领和分配不改原文';
COMMENT ON COLUMN cash_entry.request_id IS '按申请登记实付的发起来源。后补关联只写 payment_match';

-- 银行流水保留原文。入账跨收款与退税去重，出账独立。同日同额不构成银行身份。
CREATE FUNCTION cash_bank_key(raw text, is_account boolean)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = tf, pg_catalog AS $$
    SELECT nullif(upper(regexp_replace(normalize(raw,NFKC),
        CASE WHEN is_account THEN '[[:space:]]+' ELSE '^[[:space:]]+|[[:space:]]+$' END, '', 'g')), '')
$$;
CREATE UNIQUE INDEX cash_bank_identity ON cash_entry
    ((kind='payment'), cash_bank_key(company_account,true), cash_bank_key(bank_reference,false), bank_occurrence)
    WHERE voided_at IS NULL;

-- 一笔资金允许尚未分完。分配、核销和匹配关系只能撤销后重建。
CREATE TABLE cash_share (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entry_id uuid NOT NULL REFERENCES cash_entry(id),
    nature text NOT NULL CHECK (nature IN ('receipt','goods','direct','indirect','tax_refund')),
    sale_id uuid REFERENCES sales_order(id),
    purchase_id uuid REFERENCES purchase_contract(id),
    share_amount amount NOT NULL CHECK (share_amount>0),
    share_cny amount NOT NULL,
    cent_ranges int8multirange NOT NULL,
    split_from_id uuid,
    UNIQUE (id,entry_id),
    FOREIGN KEY (split_from_id,entry_id) REFERENCES cash_share(id,entry_id),
    CHECK (split_from_id IS DISTINCT FROM id),
    CHECK ((nature='indirect' AND sale_id IS NULL AND purchase_id IS NULL)
        OR (nature='goods' AND num_nonnulls(sale_id,purchase_id)=1)
        OR (nature IN ('direct','receipt','tax_refund') AND sale_id IS NOT NULL AND purchase_id IS NULL)),
    created_by uuid NOT NULL REFERENCES app_user(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    reason text,
    reversed_by uuid REFERENCES app_user(id),
    reversed_at timestamptz,
    reversal_reason text,
    CHECK ((reversed_by IS NULL) = (reversed_at IS NULL)),
    CHECK (reversed_at IS NULL OR (reversed_at >= created_at AND nullif(btrim(reversal_reason),'') IS NOT NULL))
);
COMMENT ON COLUMN cash_share.cent_ranges IS '原流水的分位区间，左闭右开。部分撤销后可继续使用释放的区间，原有份额不重新折算';
CREATE UNIQUE INDEX tax_refund_one_live_share ON cash_share(entry_id)
    WHERE nature='tax_refund' AND reversed_at IS NULL;

CREATE TABLE payment_match (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    share_id uuid NOT NULL REFERENCES cash_share(id),
    line_id uuid NOT NULL REFERENCES payment_request_line(id),
    matched_amount amount NOT NULL CHECK (matched_amount>0),
    created_by uuid NOT NULL REFERENCES app_user(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    reason text,
    reversed_by uuid REFERENCES app_user(id),
    reversed_at timestamptz,
    reversed_xid xid8,
    reversal_reason text,
    CHECK ((reversed_by IS NULL) = (reversed_at IS NULL)),
    CHECK ((reversed_xid IS NULL) = (reversed_at IS NULL)),
    CHECK (reversed_at IS NULL OR (reversed_at >= created_at AND nullif(btrim(reversal_reason),'') IS NOT NULL))
);
CREATE UNIQUE INDEX payment_share_match ON payment_match(share_id) WHERE reversed_at IS NULL;
COMMENT ON TABLE payment_match IS '一份有效份额对应一条申请明细。一次付款可拆成多份，一条明细可分次付';

CREATE TABLE receipt_writeoff (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    share_id uuid NOT NULL REFERENCES cash_share(id),
    receivable_line_id uuid NOT NULL REFERENCES receivable_line(id),
    link_kind text NOT NULL DEFAULT 'writeoff' CHECK (link_kind IN ('writeoff','trace')),
    applied_amount amount NOT NULL CHECK (applied_amount>0),
    applied_cny amount NOT NULL,
    cent_ranges int8multirange NOT NULL,
    created_by uuid NOT NULL REFERENCES app_user(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    reason text,
    reversed_by uuid REFERENCES app_user(id),
    reversed_at timestamptz,
    reversal_reason text,
    CHECK ((reversed_by IS NULL) = (reversed_at IS NULL)),
    CHECK (reversed_at IS NULL OR (reversed_at >= created_at AND nullif(btrim(reversal_reason),'') IS NOT NULL))
);
COMMENT ON COLUMN receipt_writeoff.link_kind IS 'writeoff 消耗应收原币余额。trace 仅追溯付款，金额和币种来自付款';

-- 空闲分位从小到大取。汇率按累计两端分别舍入取差，可同时覆盖多个不连续区间。
CREATE FUNCTION cash_take(pool int8multirange, wanted numeric)
RETURNS int8multirange LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = tf, pg_catalog AS $$
DECLARE
    r int8range;
    take_count bigint;
    needed bigint := (wanted*100)::bigint;
    slices int8multirange := '{}';
BEGIN
    FOR r IN SELECT unnest(pool) LOOP
        take_count := least(needed, upper(r)-lower(r));
        slices := slices + int8multirange(int8range(lower(r),lower(r)+take_count));
        needed := needed - take_count;
        IF needed=0 THEN RETURN slices; END IF;
    END LOOP;
    RAISE EXCEPTION '分配或核销金额超过可用余额' USING ERRCODE='23514';
END $$;

CREATE FUNCTION cash_value(slices int8multirange, rate_value numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE STRICT SET search_path = tf, pg_catalog AS $$
    SELECT sum(round(upper(r)*rate_value,0) - round(lower(r)*rate_value,0))/100
    FROM unnest(slices) AS r
$$;

CREATE FUNCTION cash_allocate() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    e cash_entry%ROWTYPE;
    used int8multirange;
    pool int8multirange;
    order_id uuid := NEW.sale_id;
BEGIN
    SELECT * INTO STRICT e FROM cash_entry WHERE id=NEW.entry_id FOR UPDATE;
    IF e.voided_at IS NOT NULL OR NEW.reversed_at IS NOT NULL
        OR e.kind <> (CASE WHEN NEW.nature IN ('receipt','tax_refund') THEN NEW.nature ELSE 'payment' END)
        OR (e.kind='tax_refund' AND NEW.share_amount<>e.principal) THEN
        RAISE EXCEPTION '资金状态、性质或退税金额不符' USING ERRCODE='23514';
    END IF;
    IF NEW.sale_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM sales_order s JOIN document d ON d.id=s.id
        WHERE s.id=NEW.sale_id AND d.status='approved'
          AND (e.kind<>'receipt' OR e.party_id IS NULL OR s.customer_id=e.party_id) FOR SHARE OF s,d
    ) THEN RAISE EXCEPTION '销售订单未通过或客户不符' USING ERRCODE='23514'; END IF;
    IF NEW.purchase_id IS NOT NULL THEN
        SELECT p.sale_id INTO order_id FROM purchase_contract p JOIN document d ON d.id=p.id
        WHERE p.id=NEW.purchase_id AND d.status='approved' AND p.currency=e.currency
          AND (e.party_id IS NULL OR p.supplier_id=e.party_id) FOR SHARE OF p,d;
        IF NOT FOUND THEN RAISE EXCEPTION '采购合同状态、收款方或币种不符' USING ERRCODE='23514'; END IF;
    END IF;
    SELECT coalesce(range_agg(cent_ranges),'{}'::int8multirange) INTO used
    FROM cash_share WHERE entry_id=e.id AND reversed_at IS NULL;
    pool := int8multirange(int8range(0,(e.principal*100)::bigint)) - used;
    IF NEW.split_from_id IS NOT NULL THEN
        SELECT pool * s.cent_ranges INTO pool FROM cash_share s
        LEFT JOIN purchase_contract p ON p.id=s.purchase_id
        WHERE s.id=NEW.split_from_id AND s.entry_id=e.id AND s.reversed_at IS NOT NULL
          AND s.nature=NEW.nature AND coalesce(s.sale_id,p.sale_id) IS NOT DISTINCT FROM order_id
          AND (order_id IS NOT NULL OR s.purchase_id IS NOT DISTINCT FROM NEW.purchase_id);
        IF NOT FOUND THEN RAISE EXCEPTION '拆分须保留原性质及订单，未绑定订单须保留原采购' USING ERRCODE='23514'; END IF;
    END IF;
    NEW.cent_ranges := cash_take(pool,NEW.share_amount);
    NEW.share_cny := cash_value(NEW.cent_ranges,e.rate);
    RETURN NEW;
END $$;
CREATE TRIGGER cash_allocate BEFORE INSERT ON cash_share
    FOR EACH ROW EXECUTE FUNCTION cash_allocate();

CREATE FUNCTION cash_match() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    e cash_entry%ROWTYPE;
    s cash_share%ROWTYPE;
    l payment_request_line%ROWTYPE;
    r payment_request%ROWTYPE;
    predecessor uuid;
    account_disabled boolean;
BEGIN
    SELECT * INTO STRICT s FROM cash_share WHERE id=NEW.share_id FOR UPDATE;
    SELECT * INTO STRICT l FROM payment_request_line WHERE id=NEW.line_id FOR UPDATE;
    SELECT * INTO STRICT r FROM payment_request WHERE id=l.request_id FOR UPDATE;
    SELECT * INTO STRICT e FROM cash_entry WHERE id=s.entry_id;
    SELECT id INTO predecessor FROM document WHERE kind='payment' AND replaced_by_id=e.id;
    IF r.closed_at IS NOT NULL AND NOT (current_user='tf_migrator' AND predecessor IS NOT NULL) THEN
        RAISE EXCEPTION '此申请已关闭余款，请核对新申请' USING ERRCODE='23514'; END IF;
    IF current_user<>'tf_migrator' THEN
        SELECT disabled_at IS NOT NULL INTO account_disabled FROM party_account
          WHERE id=e.account_id FOR SHARE;
        -- 原付款也须检查已解除的匹配。按原分位识别转挂，拆出新份额不改变其来源。
        -- 保留同笔付款未曾匹配的余额，以及正常账户、开放申请上的独立调整。
        IF (predecessor IS NOT NULL AND account_disabled) OR EXISTS (
            SELECT FROM cash_share h JOIN payment_match m ON m.share_id=h.id
            JOIN payment_request_line a ON a.id=m.line_id JOIN payment_request p ON p.id=a.request_id
            WHERE h.entry_id IN (predecessor,e.id)
              AND (predecessor IS NOT NULL OR (m.reversed_at IS NOT NULL AND h.cent_ranges && s.cent_ranges))
              AND (account_disabled OR p.closed_at IS NOT NULL OR
                   (h.entry_id=predecessor AND m.reversed_xid=pg_current_xact_id()
                    AND m.reversed_at=transaction_timestamp()))
        ) THEN RAISE EXCEPTION '历史付款不能另行匹配' USING ERRCODE='23514'; END IF;
    END IF;
    IF NEW.matched_amount<>s.share_amount THEN
        RAISE EXCEPTION '请先把实付拆成对应份额，再逐份匹配' USING ERRCODE='23514'; END IF;
    IF NEW.reversed_at IS NOT NULL OR s.reversed_at IS NOT NULL OR e.voided_at IS NOT NULL
        OR e.kind<>'payment' OR NOT EXISTS (SELECT FROM document WHERE id=r.id AND status='approved' FOR SHARE)
        OR (e.request_id IS NOT NULL AND e.request_id<>r.id)
        OR (r.payee_id IS NOT NULL AND r.payee_id IS DISTINCT FROM e.party_id)
        OR (r.payee_id IS NULL AND e.party_name IS DISTINCT FROM r.payee_name AND nullif(btrim(NEW.reason),'') IS NULL)
        OR (r.account_id IS NOT NULL AND r.account_id IS DISTINCT FROM e.account_id)
        OR (r.account_snapshot IS NOT NULL AND r.account_snapshot IS DISTINCT FROM e.account_snapshot)
        OR r.currency<>e.currency OR s.nature<>l.nature
        OR l.purchase_id IS DISTINCT FROM s.purchase_id
        OR (s.purchase_id IS NULL AND l.sale_id IS DISTINCT FROM s.sale_id)
    THEN RAISE EXCEPTION '实付与审批的状态、收款方、账户、币种或用途不匹配' USING ERRCODE='23514'; END IF;
    IF NEW.matched_amount + (SELECT coalesce(sum(matched_amount),0) FROM payment_match
            WHERE line_id=l.id AND reversed_at IS NULL)>l.line_amount THEN
        RAISE EXCEPTION '关联金额超过实付份额或审批明细余额' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER cash_match BEFORE INSERT ON payment_match
    FOR EACH ROW EXECUTE FUNCTION cash_match();

CREATE FUNCTION cash_apply() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    e cash_entry%ROWTYPE;
    s cash_share%ROWTYPE;
    target v_receivable_due%ROWTYPE;
    order_id uuid;
    used int8multirange;
BEGIN
    SELECT * INTO STRICT s FROM cash_share WHERE id=NEW.share_id FOR UPDATE;
    SELECT * INTO STRICT e FROM cash_entry WHERE id=s.entry_id;
    PERFORM id FROM receivable_line WHERE id=NEW.receivable_line_id FOR UPDATE;
    SELECT * INTO target FROM v_receivable_due WHERE id=NEW.receivable_line_id;
    IF NOT FOUND THEN RAISE EXCEPTION '请先确认应收' USING ERRCODE='23514'; END IF;
    order_id := coalesce(s.sale_id,(SELECT sale_id FROM purchase_contract WHERE id=s.purchase_id));
    IF NEW.reversed_at IS NOT NULL OR s.reversed_at IS NOT NULL OR e.voided_at IS NOT NULL
       OR order_id IS DISTINCT FROM target.sale_id OR e.kind='tax_refund'
       OR (e.kind='payment' AND NEW.link_kind<>'trace')
       OR (e.kind='receipt' AND (NEW.link_kind<>'writeoff'
           OR e.party_id IS DISTINCT FROM target.customer_id OR e.currency<>target.currency)) THEN
        RAISE EXCEPTION '核销或追溯的资金状态、类型、订单、客户或币种不符' USING ERRCODE='23514';
    END IF;
    IF NEW.link_kind='writeoff' AND NEW.applied_amount + (SELECT coalesce(sum(applied_amount),0)
        FROM receipt_writeoff WHERE receivable_line_id=target.id AND link_kind='writeoff'
        AND reversed_at IS NULL)>target.due_amount THEN
        RAISE EXCEPTION '核销金额超过本订单应收余额' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(range_agg(cent_ranges),'{}'::int8multirange) INTO used
    FROM receipt_writeoff WHERE share_id=s.id AND reversed_at IS NULL;
    NEW.cent_ranges := cash_take(s.cent_ranges - used, NEW.applied_amount);
    NEW.applied_cny := cash_value(NEW.cent_ranges,e.rate);
    RETURN NEW;
END $$;
CREATE TRIGGER cash_apply BEFORE INSERT ON receipt_writeoff
    FOR EACH ROW EXECUTE FUNCTION cash_apply();

CREATE FUNCTION cash_adjustment_check() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
BEGIN
    IF (SELECT coalesce(sum(applied_amount),0) FROM receipt_writeoff
        WHERE receivable_line_id=NEW.receivable_line_id AND link_kind='writeoff' AND reversed_at IS NULL)
       > (SELECT due_amount FROM v_receivable_due WHERE id=NEW.receivable_line_id) THEN
        RAISE EXCEPTION '调整后应收不得低于已核销金额' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER cash_adjustment_check AFTER INSERT ON receivable_adjustment
    FOR EACH ROW WHEN (NEW.phase='posted') EXECUTE FUNCTION cash_adjustment_check();

-- 允许补充明确的收付款主体，禁止通过更改金额或移走份额消除已发生的交易。
CREATE FUNCTION cash_protect() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    st text;
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION '请使用误录作废或撤销分配' USING ERRCODE='23514';
    END IF;
    IF TG_TABLE_NAME <> 'cash_entry' THEN
        IF TG_TABLE_NAME='payment_match' THEN
            -- 撤销与关闭也须串行，确保关闭快照记录当时实际占用。
            PERFORM r.id FROM payment_request r JOIN payment_request_line l ON l.request_id=r.id
              WHERE l.id=OLD.line_id FOR UPDATE OF r;
        END IF;
        IF OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL
           OR (to_jsonb(NEW)-ARRAY['reversed_at','reversal_reason','reversed_by'])
           IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['reversed_at','reversal_reason','reversed_by']) THEN
            RAISE EXCEPTION '只能撤销一条有效关系' USING ERRCODE='23514';
        END IF;
        IF TG_TABLE_NAME='cash_share' AND (
            EXISTS (SELECT FROM payment_match WHERE share_id=OLD.id AND reversed_at IS NULL)
            OR EXISTS (SELECT FROM receipt_writeoff WHERE share_id=OLD.id AND reversed_at IS NULL)
        ) THEN RAISE EXCEPTION '请先撤销付款匹配或结汇关系' USING ERRCODE='23514'; END IF;
        IF TG_TABLE_NAME='payment_match' THEN
            -- 事务号和时间均由数据库写入，子事务共享，恢复至另一集群后不单凭事务号判断。
            NEW.reversed_xid:=pg_current_xact_id();
            NEW.reversed_at:=transaction_timestamp();
        END IF;
        RETURN NEW;
    END IF;
    SELECT status INTO STRICT st FROM document WHERE id=NEW.id FOR UPDATE;
    IF NEW.kind='receipt' AND NEW.party_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM party WHERE id=NEW.party_id AND kind='customer'
    ) THEN RAISE EXCEPTION '收款认领须选择客户' USING ERRCODE='23514'; END IF;
    IF TG_OP='INSERT' THEN
        IF st<>'posted' OR NEW.voided_at IS NOT NULL THEN
            RAISE EXCEPTION '资金只接受已登记的单据' USING ERRCODE='23514';
        END IF;
        -- 仅受控函数以所有者身份在原登记退出后逐字段复制交易依据。
        IF NEW.kind='payment' AND current_user='tf_migrator' AND EXISTS (
            SELECT FROM document WHERE kind='payment' AND replaced_by_id=NEW.id
        ) THEN RETURN NEW; END IF;
        IF NEW.account_id IS NOT NULL THEN
            PERFORM id FROM party_account WHERE id=NEW.account_id AND party_id=NEW.party_id
                AND disabled_at IS NULL FOR SHARE;
            IF NOT FOUND THEN RAISE EXCEPTION '收款账户已停用或归属不符，请重新复核' USING ERRCODE='23514'; END IF;
        END IF;
        -- 初始登记作废后，若同银行身份仍有有效的例外付款，不允许当作全新身份使用。
        IF NEW.kind='payment' AND NEW.bank_occurrence=0 AND EXISTS (
            SELECT FROM cash_entry e WHERE e.kind='payment' AND e.voided_at IS NULL AND e.bank_occurrence>0
              AND cash_bank_key(e.bank_reference,false)=cash_bank_key(NEW.bank_reference,false)
              AND cash_bank_key(e.company_account,true)=cash_bank_key(NEW.company_account,true)
        ) THEN RAISE EXCEPTION '该银行身份已有付款，请先复核' USING ERRCODE='23505'; END IF;
        IF NEW.bank_occurrence>0 AND NOT EXISTS (
            SELECT FROM cash_entry e WHERE e.id=NEW.distinct_from_id AND e.kind='payment'
              AND e.voided_at IS NULL AND e.bank_occurrence<NEW.bank_occurrence
              AND cash_bank_key(e.bank_reference,false)=cash_bank_key(NEW.bank_reference,false)
              AND cash_bank_key(e.company_account,true)=cash_bank_key(NEW.company_account,true) FOR SHARE
        ) THEN RAISE EXCEPTION '请核对原付款流水和不同真实交易的依据' USING ERRCODE='23514'; END IF;
        RETURN NEW;
    END IF;
    -- BEFORE UPDATE 中新生成列未计算，比较时排除。
    IF OLD.voided_at IS NOT NULL OR
        (to_jsonb(NEW)-ARRAY['principal_cny','fee_cny','party_id','claimed_by','claimed_at','claim_reason','voided_at','unknown_reason'])
        IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['principal_cny','fee_cny','party_id','claimed_by','claimed_at','claim_reason','voided_at','unknown_reason']) THEN
        RAISE EXCEPTION '原始资金记录不可覆盖' USING ERRCODE='23514';
    END IF;
    IF OLD.kind='receipt' AND OLD.party_id IS NOT NULL AND NEW.party_id IS NULL
       AND NEW.voided_at IS NULL THEN
        IF num_nonnulls(NEW.claimed_by,NEW.claimed_at,NEW.claim_reason)<>0
          OR nullif(btrim(NEW.unknown_reason),'') IS NULL
          OR EXISTS (SELECT FROM cash_share WHERE entry_id=OLD.id AND reversed_at IS NULL)
          OR NOT EXISTS (SELECT FROM audit_event a JOIN document d ON d.id=a.document_id
             WHERE d.id=OLD.id AND a.action='receipt.unclaim' AND a.reason=NEW.unknown_reason
               AND a.before_state @> jsonb_build_object('party_id',OLD.party_id,'revision',d.revision)
               AND a.after_state @> '{"party_id":null}'::jsonb) THEN
          RAISE EXCEPTION '撤销认领前须解除分配并保存原客户与原因' USING ERRCODE='23514'; END IF;
        UPDATE document SET revision=revision+1 WHERE id=OLD.id;
        RETURN NEW;
    END IF;
    IF NEW.unknown_reason IS DISTINCT FROM OLD.unknown_reason THEN
        RAISE EXCEPTION '原待认领依据不可覆盖' USING ERRCODE='23514'; END IF;
    IF NEW.voided_at IS NOT NULL THEN
        IF st<>'void' OR EXISTS (SELECT FROM cash_share WHERE entry_id=NEW.id AND reversed_at IS NULL)
            OR ROW(NEW.party_id,NEW.claimed_by,NEW.claimed_at,NEW.claim_reason) IS DISTINCT FROM
               ROW(OLD.party_id,OLD.claimed_by,OLD.claimed_at,OLD.claim_reason) THEN
            RAISE EXCEPTION '请先撤销全部有效分配，再作废单据' USING ERRCODE='23514';
        END IF;
    ELSIF OLD.kind='receipt' AND OLD.party_id IS NOT NULL AND NEW.party_id IS DISTINCT FROM OLD.party_id THEN
        IF NEW.party_id IS NULL OR NEW.claimed_by IS NULL OR nullif(btrim(NEW.claim_reason),'') IS NULL
          OR EXISTS (SELECT FROM cash_share WHERE entry_id=OLD.id AND reversed_at IS NULL)
          OR NOT EXISTS (SELECT FROM audit_event a JOIN document d ON d.id=a.document_id
             WHERE a.document_id=OLD.id AND a.action='receipt.reclaim' AND a.actor_id=NEW.claimed_by
               AND a.reason=NEW.claim_reason
               AND a.before_state @> jsonb_build_object('party_id',OLD.party_id,'revision',d.revision)
               AND a.after_state @> jsonb_build_object('party_id',NEW.party_id))
        THEN RAISE EXCEPTION '请先解除原分配，登记认领更正依据' USING ERRCODE='23514'; END IF;
        UPDATE document SET revision=revision+1 WHERE id=OLD.id;
    ELSIF OLD.party_id IS NOT NULL OR NEW.party_id IS NULL OR NEW.claimed_by IS NULL OR EXISTS (
        SELECT FROM cash_share s LEFT JOIN sales_order so ON so.id=s.sale_id
            LEFT JOIN purchase_contract p ON p.id=s.purchase_id
        WHERE s.entry_id=NEW.id AND s.reversed_at IS NULL AND
            ((s.nature='receipt' AND so.customer_id<>NEW.party_id) OR p.supplier_id<>NEW.party_id)
    ) THEN RAISE EXCEPTION '认领对象或暂定分配有冲突' USING ERRCODE='23514'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER protect_entry BEFORE INSERT OR UPDATE OR DELETE ON cash_entry
    FOR EACH ROW EXECUTE FUNCTION cash_protect();
CREATE TRIGGER protect_share BEFORE UPDATE OR DELETE ON cash_share
    FOR EACH ROW EXECUTE FUNCTION cash_protect();
CREATE TRIGGER protect_match BEFORE UPDATE OR DELETE ON payment_match
    FOR EACH ROW EXECUTE FUNCTION cash_protect();
CREATE TRIGGER protect_writeoff BEFORE UPDATE OR DELETE ON receipt_writeoff
    FOR EACH ROW EXECUTE FUNCTION cash_protect();

CREATE FUNCTION cash_void() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
BEGIN
    IF OLD.status='posted' AND NEW.status='void' THEN
        UPDATE cash_entry SET voided_at=NEW.voided_at WHERE id=OLD.id;
    ELSIF EXISTS (SELECT FROM cash_entry WHERE id=OLD.id) THEN
        RAISE EXCEPTION '资金只允许已登记转为作废' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER cash_void AFTER UPDATE OF status ON document
    FOR EACH ROW WHEN (NEW.kind IN ('payment','receipt','tax_refund') AND OLD.status<>NEW.status)
    EXECUTE FUNCTION cash_void();

-- 按申请直接付款与实际退税须一次事务入齐。撤销匹配或分配也要检查提交后的结果。
CREATE FUNCTION cash_complete() RETURNS trigger LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    eid uuid;
    e cash_entry%ROWTYPE;
    allocated numeric;
BEGIN
    IF TG_TABLE_NAME='cash_entry' THEN eid := NEW.id;
    ELSIF TG_TABLE_NAME='cash_share' THEN eid := NEW.entry_id;
    ELSE SELECT entry_id INTO eid FROM cash_share WHERE id=NEW.share_id;
    END IF;
    SELECT * INTO STRICT e FROM cash_entry WHERE id=eid;
    IF e.voided_at IS NOT NULL OR (e.kind<>'tax_refund' AND e.request_id IS NULL) THEN RETURN NULL; END IF;
    IF e.kind='tax_refund' THEN
        SELECT sum(share_amount) INTO allocated FROM cash_share WHERE entry_id=eid AND reversed_at IS NULL;
    ELSE
        SELECT sum(m.matched_amount) INTO allocated FROM payment_match m JOIN cash_share s ON s.id=m.share_id
        WHERE s.entry_id=eid AND s.reversed_at IS NULL AND m.reversed_at IS NULL;
    END IF;
    IF e.principal IS DISTINCT FROM allocated THEN
        RAISE EXCEPTION '申请内实付必须匹配全部本金，退税必须全额归属订单' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cash_complete_entry AFTER INSERT ON cash_entry
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cash_complete();
CREATE CONSTRAINT TRIGGER cash_complete_share AFTER UPDATE ON cash_share
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cash_complete();
CREATE CONSTRAINT TRIGGER cash_complete_match AFTER UPDATE ON payment_match
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cash_complete();

-- 公司看单头，不连接一对多关系。支出含手续费，单独展示手续费时不再次扣减。
CREATE VIEW v_company_cash AS
SELECT e.id AS entry_id,d.biz_date,e.kind,e.currency,e.principal,e.fee,
       CASE WHEN e.kind='payment' THEN 0 ELSE e.principal_cny END AS income_cny,
       CASE WHEN e.kind='payment' THEN e.principal_cny+e.fee_cny ELSE 0 END AS expense_cny,
       e.fee_cny
FROM cash_entry e JOIN document d ON d.id=e.id WHERE d.status='posted' AND e.voided_at IS NULL;

-- 采购后绑定销售时，通过采购合同取得当前订单，不重写原来没有销售归属的付款。
CREATE VIEW v_order_cash AS
SELECT s.id AS share_id,e.id AS entry_id,coalesce(s.sale_id,p.sale_id) AS sale_id,
       s.nature,e.currency,s.share_amount,s.share_cny
FROM cash_share s JOIN cash_entry e ON e.id=s.entry_id
JOIN document d ON d.id=e.id LEFT JOIN purchase_contract p ON p.id=s.purchase_id
WHERE s.reversed_at IS NULL AND e.voided_at IS NULL AND d.status='posted'
    AND coalesce(s.sale_id,p.sale_id) IS NOT NULL AND (e.kind<>'receipt' OR e.party_id IS NOT NULL);

-- 合同差额和申请余额不可相加。合同超付时保留负差额，交给业务人员核对。
CREATE VIEW v_purchase_balance AS
SELECT p.id AS purchase_id,p.sale_id,p.currency,p.contract_amount,
       coalesce(q.paid,0) AS paid_amount,p.contract_amount-coalesce(q.paid,0) AS difference
FROM purchase_contract p JOIN document d ON d.id=p.id AND d.status='approved'
LEFT JOIN (SELECT purchase_id,sum(share_amount) AS paid FROM cash_share
           WHERE purchase_id IS NOT NULL AND reversed_at IS NULL GROUP BY purchase_id) q ON q.purchase_id=p.id;
CREATE VIEW v_payment_line_balance AS
SELECT l.request_id,l.id AS line_id,l.line_amount,coalesce(m.paid,0) AS paid_amount,
       CASE WHEN r.closed_at IS NULL THEN l.line_amount-coalesce(m.paid,0) ELSE 0 END AS payable_amount,
       CASE WHEN r.closed_at IS NOT NULL THEN l.line_amount-coalesce(m.paid,0) ELSE 0 END AS closed_amount
FROM payment_request_line l JOIN payment_request r ON r.id=l.request_id
JOIN document d ON d.id=l.request_id AND d.status='approved'
LEFT JOIN (SELECT line_id,sum(matched_amount) AS paid FROM payment_match
           WHERE reversed_at IS NULL GROUP BY line_id) m ON m.line_id=l.id;

CREATE VIEW v_receivable_balance AS
SELECT r.*,coalesce(w.paid,0) AS written_off,r.due_amount-coalesce(w.paid,0) AS outstanding_amount
FROM v_receivable_due r LEFT JOIN (
    SELECT receivable_line_id,sum(applied_amount) AS paid FROM receipt_writeoff
    WHERE link_kind='writeoff' AND reversed_at IS NULL GROUP BY receivable_line_id
) w ON w.receivable_line_id=r.id;

-- 关闭时的行余额与后来更正后的当前余额是两份不同的事实。
CREATE FUNCTION record_closure() RETURNS trigger LANGUAGE plpgsql SET search_path=tf,pg_catalog AS $$
BEGIN
    INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,after_state)
    SELECT NEW.closed_by,gen_random_uuid(),'payment.close','payment_request',NEW.id,NEW.id,NEW.close_reason,
           jsonb_build_object('closed_at',NEW.closed_at,'lines',
              jsonb_agg(jsonb_build_object('line_id',line_id,'paid',paid_amount,'closed',closed_amount)
                        ORDER BY line_id))
    FROM v_payment_line_balance WHERE request_id=NEW.id;
    RETURN NULL;
END $$;
CREATE TRIGGER payment_closed AFTER UPDATE OF closed_at ON payment_request
    FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL) EXECUTE FUNCTION record_closure();

-- 同笔实付更正。只接收原份额/追溯 ID 对应的新原币金额，未指定的沿用原额。
-- 不接收账户、申请行、业务日、银行身份、收款方或跳过校验的标志。
CREATE FUNCTION correct_payment(original uuid, corrected amount, actor uuid, reason_text required_text,
                                shares jsonb, traces jsonb DEFAULT '{}')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
DECLARE
    old_doc document%ROWTYPE; e cash_entry%ROWTYPE;
    successor uuid:=gen_random_uuid(); new_share uuid; part record; link record;
    prior_shares uuid[]; prior_matches uuid[]; prior_links uuid[];
    portion amount; traced amount; unallocated numeric; remaining numeric:=corrected;
BEGIN
    SELECT * INTO old_doc FROM document WHERE id=original AND kind='payment' AND status='posted' FOR UPDATE;
    IF NOT FOUND OR reason_text IS NULL OR jsonb_typeof(shares) IS DISTINCT FROM 'object'
       OR jsonb_typeof(traces) IS DISTINCT FROM 'object'
       OR NOT EXISTS (SELECT FROM app_user WHERE id=actor AND disabled_at IS NULL) THEN
        RAISE EXCEPTION '须指定有效原付款、经办人、更正原因和金额依据' USING ERRCODE='23514'; END IF;
    SELECT * INTO STRICT e FROM cash_entry WHERE id=original FOR UPDATE;
    IF corrected IS NULL OR corrected<=0 OR corrected>e.principal THEN
        RAISE EXCEPTION '同笔更正不能增加已付额度或清零' USING ERRCODE='23514'; END IF;
    -- 锁定后只记住本次有效关系。更早撤销的匹配和追溯绝不能复活。
    PERFORM id FROM cash_share WHERE entry_id=original AND reversed_at IS NULL ORDER BY id FOR UPDATE;
    -- 不能把本事务中已改挂的关系当作更正依据。检查全部历史份额，含刚刚撤掉的份额。
    IF EXISTS (SELECT FROM cash_share s JOIN payment_match m ON m.share_id=s.id
               WHERE s.entry_id=original AND m.reversed_xid=pg_current_xact_id()
                 AND m.reversed_at=transaction_timestamp()) THEN
        RAISE EXCEPTION '同笔更正不能另行匹配，请将归属调整单独办理' USING ERRCODE='23514';
    END IF;
    SELECT array_agg(id),e.principal-coalesce(sum(share_amount),0) INTO prior_shares,unallocated
      FROM cash_share WHERE entry_id=original AND reversed_at IS NULL;
    WITH revoked AS (
        UPDATE receipt_writeoff SET reversed_by=actor,reversed_at=now(),reversal_reason=reason_text
        WHERE share_id=ANY(prior_shares) AND reversed_at IS NULL RETURNING id
    ) SELECT array_agg(id) INTO prior_links FROM revoked;
    WITH revoked AS (
        UPDATE payment_match SET reversed_by=actor,reversed_at=now(),reversal_reason=reason_text
        WHERE share_id=ANY(prior_shares) AND reversed_at IS NULL RETURNING id
    ) SELECT array_agg(id) INTO prior_matches FROM revoked;
    UPDATE cash_share SET reversed_by=actor,reversed_at=now(),reversal_reason=reason_text
        WHERE id=ANY(prior_shares);
    UPDATE document SET status='void',voided_by=actor,voided_at=now(),void_reason=reason_text,
        replaced_by_id=successor WHERE id=original;
    INSERT INTO document(id,kind,number,biz_date,status,created_by)
        VALUES(successor,'payment',next_doc_number('payment'),old_doc.biz_date,'posted',actor);
    INSERT INTO cash_entry(id,kind,currency,rate,principal,fee,party_id,party_name,
        claimed_by,claimed_at,claim_reason,request_id,payment_method,account_id,account_snapshot,
        notes,entry_reason,company_account,bank_reference,bank_occurrence,distinct_from_id,distinct_reason)
    VALUES(successor,'payment',e.currency,e.rate,corrected,e.fee,e.party_id,e.party_name,
        e.claimed_by,e.claimed_at,e.claim_reason,e.request_id,e.payment_method,e.account_id,e.account_snapshot,
        e.notes,e.entry_reason,e.company_account,e.bank_reference,e.bank_occurrence,e.distinct_from_id,e.distinct_reason);
    FOR part IN SELECT s.*,m.line_id FROM cash_share s LEFT JOIN payment_match m
        ON m.share_id=s.id AND m.id=ANY(prior_matches)
        WHERE s.id=ANY(prior_shares) ORDER BY lower(s.cent_ranges),s.id LOOP
        portion:=coalesce((shares->>part.id::text)::amount,part.share_amount);
        shares:=shares-part.id::text;
        IF portion>part.share_amount THEN
            RAISE EXCEPTION '不得扩大原份额或申请行已匹配额' USING ERRCODE='23514'; END IF;
        remaining:=remaining-portion;
        new_share:=NULL;
        IF portion>0 THEN
            INSERT INTO cash_share(entry_id,nature,sale_id,purchase_id,share_amount,created_by,reason)
                VALUES(successor,part.nature,part.sale_id,part.purchase_id,portion,actor,reason_text)
                RETURNING id INTO new_share;
            IF part.line_id IS NOT NULL THEN
                INSERT INTO payment_match(share_id,line_id,matched_amount,created_by,reason)
                    VALUES(new_share,part.line_id,portion,actor,reason_text);
            END IF;
        END IF;
        FOR link IN SELECT * FROM receipt_writeoff WHERE share_id=part.id AND id=ANY(prior_links)
                    ORDER BY lower(cent_ranges),id LOOP
            traced:=coalesce((traces->>link.id::text)::amount,link.applied_amount);
            traces:=traces-link.id::text;
            IF traced>link.applied_amount OR traced>portion THEN
                RAISE EXCEPTION '请核对原付款追溯金额' USING ERRCODE='23514'; END IF;
            IF traced>0 THEN
                INSERT INTO receipt_writeoff(share_id,receivable_line_id,link_kind,applied_amount,created_by,reason)
                    VALUES(new_share,link.receivable_line_id,'trace',traced,actor,reason_text);
            END IF;
        END LOOP;
    END LOOP;
    IF shares<>'{}' OR traces<>'{}' OR remaining NOT BETWEEN 0 AND unallocated THEN
        RAISE EXCEPTION '更正存在非原单关系或未分配额扩大' USING ERRCODE='23514'; END IF;
    INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,document_id,reason,before_state,after_state)
    VALUES(actor,gen_random_uuid(),'payment.correct','cash_entry',original,original,reason_text,
           jsonb_build_object('entry_id',original,'principal',e.principal,'revision',old_doc.revision),
           jsonb_build_object('entry_id',successor,'principal',corrected));
    RETURN successor;
END $$;
