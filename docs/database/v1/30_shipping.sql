-- 出运记录履约，结汇确认应收。现金及核销见资金模块。
SET search_path = tf, pg_catalog;

CREATE TABLE shipment (
    id uuid PRIMARY KEY,
    kind text GENERATED ALWAYS AS ('shipment'::text) STORED,
    customer_id uuid NOT NULL REFERENCES party(id),
    currency currency_code NOT NULL,
    rate fx_rate NOT NULL CHECK (currency <> 'CNY' OR rate = 1),
    invoice_number text,
    origin text,
    destination text,
    country text,
    transport text,
    vessel text,
    voyage text,
    trade_term text,
    payment_terms text,
    packaging text,
    description text,
    notes text,
    UNIQUE (id, customer_id, currency),
    FOREIGN KEY (id, kind) REFERENCES document(id, kind)
);

CREATE TABLE shipment_line (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shipment_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    currency currency_code NOT NULL,
    basis_revision integer NOT NULL DEFAULT 1 CHECK (basis_revision > 0),
    mode text NOT NULL CHECK (mode IN ('amount','quantity')),
    line_amount amount NOT NULL,
    item_id uuid,
    item_name text,
    quantity quantity_value,
    contract_quantity quantity_value,
    contract_amount amount,
    prior_quantity quantity_value,
    prior_amount amount,
    UNIQUE (id, sale_id),
    FOREIGN KEY (shipment_id, customer_id, currency) REFERENCES shipment(id, customer_id, currency),
    FOREIGN KEY (sale_id, customer_id, currency) REFERENCES sales_order(id, customer_id, currency),
    FOREIGN KEY (item_id, sale_id) REFERENCES sales_item(id, sale_id),
    CHECK (
        (mode = 'amount' AND line_amount > 0
         AND num_nonnulls(item_id, item_name, quantity, contract_quantity, contract_amount, prior_quantity, prior_amount) = 0)
        OR
        (mode = 'quantity'
         AND num_nonnulls(item_id, item_name, quantity, contract_quantity, contract_amount, prior_quantity, prior_amount) = 7
         AND btrim(item_name) <> '' AND quantity > 0 AND prior_quantity + quantity <= contract_quantity
         AND round(contract_amount * (prior_quantity + quantity) / nullif(contract_quantity,0), 2) = prior_amount + line_amount)
    )
);
COMMENT ON COLUMN shipment_line.basis_revision IS '此行及出运公共财务字段的版本，船名、备注等变化不递增';
COMMENT ON COLUMN shipment_line.prior_amount IS '计算本批货值时，这项商品此前已分出的原币货值';

-- 同一批的人民币尾分按稳定行 ID 分配。履约折算与应收、实收的折算各自独立。
CREATE VIEW v_shipment_value AS
SELECT id, shipment_id, sale_id, currency, line_amount,
       round(cumulative * rate, 2) - round((cumulative - line_amount) * rate, 2) AS line_cny
FROM (
    SELECT l.*, h.rate, sum(l.line_amount) OVER (PARTITION BY h.id ORDER BY l.id) AS cumulative
    FROM shipment_line l JOIN shipment h ON h.id = l.shipment_id
    JOIN document d ON d.id = h.id AND d.status = 'posted'
) AS lines;

CREATE TABLE receivable (
    id uuid PRIMARY KEY,
    kind text GENERATED ALWAYS AS ('receivable'::text) STORED,
    customer_id uuid NOT NULL REFERENCES party(id),
    currency currency_code NOT NULL,
    rate fx_rate NOT NULL CHECK (currency <> 'CNY' OR rate = 1),
    expected_receipt_date date,
    notes text,
    confirmed_by uuid REFERENCES app_user(id),
    confirmed_at timestamptz,
    CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
    UNIQUE (id, customer_id, currency),
    FOREIGN KEY (id, kind) REFERENCES document(id, kind)
);
COMMENT ON TABLE receivable IS '结汇单，确认客户应付金额；确认本身不产生到账';

CREATE TABLE receivable_line (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    receivable_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    currency currency_code NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN ('sale','shipment')),
    source_amount amount NOT NULL CHECK (source_amount > 0),
    sale_revision integer CHECK (sale_revision > 0),
    UNIQUE (receivable_id, sale_id),
    UNIQUE (id, sale_id),
    UNIQUE (id, sale_id, currency),
    FOREIGN KEY (receivable_id, customer_id, currency) REFERENCES receivable(id, customer_id, currency),
    FOREIGN KEY (sale_id, customer_id, currency) REFERENCES sales_order(id, customer_id, currency),
    CHECK ((source_kind = 'sale') = (sale_revision IS NOT NULL))
);
COMMENT ON COLUMN receivable_line.source_amount IS '确认前原币依据。直接确认取整单合同，按出运确认取所选行合计';

CREATE TABLE receivable_source (
    receivable_line_id uuid NOT NULL,
    shipment_line_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    basis_revision integer NOT NULL CHECK (basis_revision > 0),
    source_amount amount NOT NULL CHECK (source_amount > 0),
    PRIMARY KEY (receivable_line_id, shipment_line_id),
    FOREIGN KEY (receivable_line_id, sale_id) REFERENCES receivable_line(id, sale_id),
    FOREIGN KEY (shipment_line_id, sale_id) REFERENCES shipment_line(id, sale_id)
);
COMMENT ON TABLE receivable_source IS '每一条被引用的出运行及当时的货值和版本。多个草稿可引用同一来源，只有一份可确认';

CREATE TABLE receivable_adjustment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    receivable_line_id uuid NOT NULL REFERENCES receivable_line(id),
    phase text NOT NULL CHECK (phase IN ('draft','posted')),
    delta signed_amount NOT NULL CHECK (delta <> 0),
    reason text NOT NULL CHECK (btrim(reason) <> ''),
    created_by uuid NOT NULL REFERENCES app_user(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    operation_id uuid UNIQUE,
    reverses_id uuid UNIQUE REFERENCES receivable_adjustment(id),
    CHECK ((phase = 'draft' AND operation_id IS NULL AND reverses_id IS NULL)
        OR (phase = 'posted' AND operation_id IS NOT NULL))
);
COMMENT ON COLUMN receivable_adjustment.delta IS '原币应收增减。确认后只可追加，不改变实际收款';

CREATE VIEW v_receivable_due AS
SELECT l.id, l.receivable_id, l.sale_id, l.customer_id, l.currency,
       l.source_amount + coalesce(a.total,0) AS due_amount,
       round((l.source_amount + coalesce(a.total,0)) * h.rate,2) AS due_cny
FROM receivable_line l JOIN receivable h ON h.id = l.receivable_id
JOIN document d ON d.id = h.id AND d.status = 'posted'
LEFT JOIN (
    SELECT receivable_line_id, sum(delta) AS total
    FROM receivable_adjustment GROUP BY receivable_line_id
) a ON a.receivable_line_id = l.id;
COMMENT ON VIEW v_receivable_due IS '已确认订单行含调整后的应收额。尚未扣除客户核销，绝不扣减付款关联';

-- 仅支持草稿修改和已确认后的追加调整。所有编辑先与确认串行。
CREATE FUNCTION guard_receivable_detail() RETURNS trigger
LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    header_id uuid;
    row_id uuid;
    current_status text;
BEGIN
    IF TG_TABLE_NAME = 'receivable' THEN
        IF TG_OP = 'UPDATE' AND NEW.id <> OLD.id THEN RAISE EXCEPTION '不能更换结汇身份' USING ERRCODE = '23514'; END IF;
        header_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    ELSIF TG_TABLE_NAME = 'receivable_line' THEN
        IF TG_OP = 'UPDATE' AND (NEW.id, NEW.receivable_id, NEW.sale_id) IS DISTINCT FROM (OLD.id, OLD.receivable_id, OLD.sale_id)
            THEN RAISE EXCEPTION '不能移动结汇订单行' USING ERRCODE = '23514'; END IF;
        header_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.receivable_id ELSE NEW.receivable_id END;
        IF TG_OP <> 'DELETE' AND NEW.source_kind = 'sale' AND NEW.sale_revision IS NULL THEN
            NEW.sale_revision := (SELECT revision FROM document WHERE id = NEW.sale_id);
        END IF;
    ELSE
        IF TG_OP = 'UPDATE' AND NEW.receivable_line_id <> OLD.receivable_line_id THEN
            RAISE EXCEPTION '不能移动关联或调整记录' USING ERRCODE = '23514';
        END IF;
        row_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.receivable_line_id ELSE NEW.receivable_line_id END;
        SELECT receivable_id INTO STRICT header_id FROM receivable_line WHERE id = row_id;
    END IF;
    SELECT status INTO STRICT current_status FROM document WHERE id = header_id FOR NO KEY UPDATE;
    IF TG_TABLE_NAME = 'receivable_adjustment' AND TG_OP <> 'DELETE' THEN
        IF NEW.phase <> current_status THEN RAISE EXCEPTION '调整阶段与结汇状态不匹配' USING ERRCODE = '23514'; END IF;
        IF TG_OP = 'INSERT' AND current_status = 'posted' THEN
            PERFORM 1 FROM receivable_line WHERE id = row_id FOR UPDATE;
            IF NEW.reverses_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM receivable_adjustment WHERE id = NEW.reverses_id
                AND receivable_line_id = row_id AND phase = 'posted' AND delta = -NEW.delta
            ) THEN RAISE EXCEPTION '反向调整须与原调整同一订单行、金额相反' USING ERRCODE = '23514'; END IF;
            IF (SELECT due_amount FROM v_receivable_due WHERE id = row_id) + NEW.delta < 0 THEN
                RAISE EXCEPTION '应收不能调整至负数' USING ERRCODE = '23514';
            END IF;
            RETURN NEW;
        END IF;
    END IF;
    IF current_status <> 'draft' THEN RAISE EXCEPTION '仅结汇草稿可改，确认后请追加调整' USING ERRCODE = '23514'; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER receivable_draft BEFORE INSERT OR UPDATE OR DELETE ON receivable
FOR EACH ROW EXECUTE FUNCTION guard_receivable_detail();
CREATE TRIGGER receivable_line_draft BEFORE INSERT OR UPDATE OR DELETE ON receivable_line
FOR EACH ROW EXECUTE FUNCTION guard_receivable_detail();
CREATE TRIGGER receivable_source_draft BEFORE INSERT OR UPDATE OR DELETE ON receivable_source
FOR EACH ROW EXECUTE FUNCTION guard_receivable_detail();
CREATE TRIGGER receivable_adjustment_guard BEFORE INSERT OR UPDATE OR DELETE ON receivable_adjustment
FOR EACH ROW EXECUTE FUNCTION guard_receivable_detail();

-- 确认时先按稳定顺序锁定订单，避免同一订单的整单确认和出运确认并行占用。
CREATE FUNCTION confirm_receivable_sources() RETURNS trigger
LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    l receivable_line%ROWTYPE;
    contract_value amount;
    contract_revision integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'draft' THEN RAISE EXCEPTION '请先保存结汇草稿' USING ERRCODE = '23514'; END IF;
        RETURN NEW;
    END IF;
    IF OLD.status <> 'draft' THEN
        IF (NEW.status,NEW.biz_date) IS DISTINCT FROM (OLD.status,OLD.biz_date)
            THEN RAISE EXCEPTION '已确认或作废的结汇不可直接变更' USING ERRCODE = '23514'; END IF;
        RETURN NEW;
    END IF;
    IF NEW.status IN ('draft','void') THEN RETURN NEW; END IF;
    IF NEW.status <> 'posted' OR NOT EXISTS (SELECT 1 FROM receivable WHERE id = NEW.id AND confirmed_by IS NOT NULL)
       OR NOT EXISTS (SELECT 1 FROM receivable_line WHERE receivable_id = NEW.id)
        THEN RAISE EXCEPTION '确认结汇须有订单来源、确认人及确认时间' USING ERRCODE = '23514'; END IF;
    FOR l IN SELECT * FROM receivable_line WHERE receivable_id = NEW.id ORDER BY sale_id LOOP
        SELECT o.contract_amount,d.revision INTO contract_value,contract_revision
        FROM sales_order o JOIN document d ON d.id = o.id
        WHERE o.id = l.sale_id AND d.status = 'approved' FOR NO KEY UPDATE OF o,d;
        IF NOT FOUND THEN RAISE EXCEPTION '结汇需要已审批的销售订单' USING ERRCODE = '23514'; END IF;
        IF EXISTS (
            SELECT 1 FROM receivable_line x JOIN document d ON d.id = x.receivable_id
            WHERE x.sale_id = l.sale_id AND d.status = 'posted' AND
                (x.source_kind = 'sale' OR l.source_kind = 'sale' OR EXISTS (
                    SELECT 1 FROM receivable_source a JOIN receivable_source b USING(shipment_line_id)
                    WHERE a.receivable_line_id = x.id AND b.receivable_line_id = l.id
                ))
        ) THEN RAISE EXCEPTION '该订单或出运行已经确认应收' USING ERRCODE = '23514'; END IF;
        IF l.source_kind = 'sale' THEN
            IF l.source_amount <> contract_value OR l.sale_revision <> contract_revision
                OR EXISTS (SELECT 1 FROM receivable_line WHERE receivable_id = NEW.id AND id <> l.id)
                OR EXISTS (SELECT 1 FROM receivable_source WHERE receivable_line_id = l.id)
                THEN RAISE EXCEPTION '整合同应收须单独确认并复核合同原值及版本' USING ERRCODE = '23514'; END IF;
        ELSE
            PERFORM 1 FROM receivable_source rs
                JOIN shipment_line sl ON sl.id = rs.shipment_line_id
                WHERE rs.receivable_line_id = l.id ORDER BY sl.id FOR NO KEY UPDATE OF sl;
            IF l.source_amount IS DISTINCT FROM (
                SELECT sum(rs.source_amount) FROM receivable_source rs WHERE rs.receivable_line_id = l.id
            ) OR EXISTS (
                SELECT 1 FROM receivable_source rs JOIN shipment_line sl ON sl.id = rs.shipment_line_id
                JOIN document d ON d.id = sl.shipment_id
                WHERE rs.receivable_line_id = l.id AND (rs.basis_revision <> sl.basis_revision
                    OR rs.source_amount <> sl.line_amount OR d.status <> 'posted')
            ) THEN RAISE EXCEPTION '出运来源已变化或合计不符，请重新核对' USING ERRCODE = '23514'; END IF;
        END IF;
        IF l.source_amount + (SELECT coalesce(sum(delta),0) FROM receivable_adjustment
            WHERE receivable_line_id = l.id) < 0 THEN RAISE EXCEPTION '订单行应收不能为负' USING ERRCODE = '23514'; END IF;
    END LOOP;
    RETURN NEW;
END;
$$;
CREATE TRIGGER confirm_ar BEFORE INSERT OR UPDATE ON document
FOR EACH ROW WHEN (NEW.kind = 'receivable') EXECUTE FUNCTION confirm_receivable_sources();

-- 锁住已确认行。出运公共财务字段改变时逐行推进版本，防止改回原值后旧草稿被误确认。
CREATE FUNCTION guard_shipment_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    header_id uuid;
BEGIN
    header_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.shipment_id ELSE NEW.shipment_id END;
    PERFORM 1 FROM document WHERE id = header_id AND status = 'posted' FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '只能编辑有效出运' USING ERRCODE = '23514'; END IF;
    IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF (OLD.id,OLD.shipment_id) IS DISTINCT FROM (NEW.id,NEW.shipment_id)
            THEN RAISE EXCEPTION '出运行身份及所属单据不可变更' USING ERRCODE = '23514'; END IF;
        IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
        NEW.basis_revision := OLD.basis_revision + 1;
    END IF;
    IF EXISTS (
        SELECT 1 FROM receivable_source s JOIN receivable_line l ON l.id = s.receivable_line_id
        JOIN document d ON d.id = l.receivable_id
        WHERE s.shipment_line_id = OLD.id AND d.status = 'posted'
    ) THEN RAISE EXCEPTION '已确认应收引用该行，不可变更出运依据' USING ERRCODE = '23514'; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER shipment_line_guard BEFORE INSERT OR UPDATE OR DELETE ON shipment_line
FOR EACH ROW EXECUTE FUNCTION guard_shipment_line();

CREATE FUNCTION bump_shipment_basis() RETURNS trigger
LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
BEGIN
    UPDATE shipment_line SET basis_revision = basis_revision + 1 WHERE shipment_id = OLD.id;
    RETURN NEW;
END;
$$;

-- 作废在表头状态落库前验证，锁住的出运行会使整笔作废失败。
CREATE TRIGGER shipment_header_guard BEFORE UPDATE ON document
FOR EACH ROW WHEN (OLD.kind = 'shipment' AND
    (OLD.number,OLD.biz_date,OLD.status) IS DISTINCT FROM (NEW.number,NEW.biz_date,NEW.status))
EXECUTE FUNCTION bump_shipment_basis();
CREATE TRIGGER shipment_rate_guard BEFORE UPDATE ON shipment
FOR EACH ROW WHEN (OLD.rate IS DISTINCT FROM NEW.rate)
EXECUTE FUNCTION bump_shipment_basis();

-- 允许一笔事务完整替换多个出运行，中间状态不作最终判断。
CREATE FUNCTION check_shipment_capacity() RETURNS trigger
LANGUAGE plpgsql SET search_path = tf, pg_catalog AS $$
DECLARE
    target_shipment uuid;
    target_sale uuid;
    max_amount amount;
BEGIN
    CASE TG_TABLE_NAME
        WHEN 'shipment' THEN target_shipment := NEW.id;
        WHEN 'shipment_line' THEN
            target_shipment := CASE WHEN TG_OP = 'DELETE' THEN OLD.shipment_id ELSE NEW.shipment_id END;
            target_sale := CASE WHEN TG_OP = 'DELETE' THEN OLD.sale_id ELSE NEW.sale_id END;
        WHEN 'sales_order' THEN target_sale := NEW.id;
        WHEN 'sales_item' THEN target_sale := NEW.sale_id;
    END CASE;
    IF target_shipment IS NOT NULL AND EXISTS (
        SELECT 1 FROM document WHERE id = target_shipment AND status = 'posted'
    ) AND NOT EXISTS (
        SELECT 1 FROM shipment_line WHERE shipment_id = target_shipment AND line_amount > 0
    ) THEN RAISE EXCEPTION '出运至少需要一条正货值来源' USING ERRCODE = '23514'; END IF;
    IF target_sale IS NULL THEN RETURN NULL; END IF;
    SELECT contract_amount INTO max_amount FROM sales_order WHERE id = target_sale FOR NO KEY UPDATE;
    IF NOT EXISTS (SELECT 1 FROM shipment_line l JOIN document d ON d.id = l.shipment_id
                   WHERE l.sale_id = target_sale AND d.status = 'posted') THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM document WHERE id = target_sale AND status = 'approved')
        THEN RAISE EXCEPTION '出运须关联已审批销售订单' USING ERRCODE = '23514'; END IF;
    IF EXISTS (
        SELECT 1 FROM shipment_line l JOIN document d ON d.id = l.shipment_id
        WHERE l.sale_id = target_sale AND d.status = 'posted'
        HAVING count(DISTINCT l.mode) > 1 OR sum(l.line_amount) > max_amount
    ) THEN RAISE EXCEPTION '同一订单不能混用出运方式或超过合同余额' USING ERRCODE = '23514'; END IF;
    IF EXISTS (
        SELECT 1 FROM shipment_line l JOIN document d ON d.id = l.shipment_id
        JOIN sales_item i ON i.id = l.item_id
        WHERE l.sale_id = target_sale AND d.status = 'posted'
        GROUP BY i.id,i.quantity,i.line_amount
        HAVING bool_or((l.contract_quantity,l.contract_amount) IS DISTINCT FROM (i.quantity,i.line_amount))
            OR sum(l.quantity) > i.quantity OR sum(l.line_amount) > i.line_amount
            OR (sum(l.quantity) = i.quantity AND sum(l.line_amount) <> i.line_amount)
    ) THEN RAISE EXCEPTION '商品出运数量、累计货值或计价依据有误' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shipment_positive AFTER INSERT ON shipment
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_shipment_capacity();
CREATE CONSTRAINT TRIGGER shipment_capacity AFTER INSERT OR UPDATE OR DELETE ON shipment_line
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_shipment_capacity();
CREATE CONSTRAINT TRIGGER sale_shipped_limit AFTER UPDATE ON sales_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_shipment_capacity();
CREATE CONSTRAINT TRIGGER item_shipped_limit AFTER UPDATE ON sales_item
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_shipment_capacity();
