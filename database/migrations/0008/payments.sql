SET LOCAL search_path = pg_catalog,tf;

-- FK-销售号-序号会直接显示取号时的销售单。改草稿来源后仍需有权查看该销售。
ALTER TABLE tf.payment_request ADD COLUMN number_sale_id uuid REFERENCES sales_order;
CREATE INDEX request_number_sale ON tf.payment_request(number_sale_id) WHERE number_sale_id IS NOT NULL;
CREATE TRIGGER request_number_source BEFORE UPDATE OF number_sale_id ON tf.payment_request
    FOR EACH ROW WHEN (OLD.number_sale_id IS DISTINCT FROM NEW.number_sale_id) EXECUTE FUNCTION tf.immutable_record();

-- 每次手填生成新的密文版本。包括被替换的版本，均独立于往来档案。
CREATE TABLE tf.request_account (
    id uuid PRIMARY KEY,
    request_id uuid NOT NULL REFERENCES payment_request,
    number_encrypted bytea NOT NULL CHECK(octet_length(number_encrypted)>28),
    key_ref required_text NOT NULL
);
CREATE INDEX request_accounts ON tf.request_account(request_id);

-- 换户关闭不是更正实付，原申请仍为已批准。每笔旧单、每笔新单分别只出现一次。
CREATE TABLE tf.request_successor (
    previous_id uuid PRIMARY KEY REFERENCES payment_request,
    next_id uuid NOT NULL UNIQUE REFERENCES payment_request,
    CHECK (previous_id<>next_id)
);

-- 暂存文件没有业务链接，只有绑定本次决定后才成为该轮审批原件。
CREATE TABLE tf.request_review_file (
    attachment_id uuid PRIMARY KEY REFERENCES attachment,
    request_id uuid NOT NULL REFERENCES payment_request,
    revision integer NOT NULL CHECK (revision>0)
);
CREATE INDEX request_review_round ON tf.request_review_file(request_id,revision);
ALTER TABLE tf.attachment_link ADD COLUMN request_scope jsonb;
GRANT SELECT,INSERT ON tf.request_account,tf.request_successor,tf.request_review_file TO tf_runtime;

-- 读取须覆盖当前全部来源。关联采购后，销售范围随采购实时变化。
CREATE FUNCTION tf.payment_visible(person uuid, target uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,tf AS $$
    SELECT permits(person,'payment.read',NULL,target)
       AND EXISTS (
           SELECT FROM payment_request r LEFT JOIN party a ON a.id=r.payee_id
           LEFT JOIN sales_order origin ON origin.id=r.number_sale_id
           WHERE r.id=target AND (origin.id IS NULL OR permits(person,'sale.read',origin.owner_id,origin.id))
             AND (r.payee_id IS NULL OR
               permits(person,CASE WHEN a.kind='customer' THEN 'customer.read' ELSE 'party.read' END,a.owner_id,a.id)))
       AND NOT EXISTS (
           SELECT FROM v_request_line l LEFT JOIN sales_order s ON s.id=l.effective_sale_id
           LEFT JOIN purchase_contract p ON p.id=l.purchase_id LEFT JOIN party a ON a.id=p.supplier_id
           WHERE l.request_id=target AND (
               (s.id IS NOT NULL AND NOT permits(person,'sale.read',s.owner_id,s.id))
               OR (p.id IS NOT NULL AND (NOT permits(person,'purchase.read',NULL,p.id)
                   OR NOT permits(person,'party.read',a.owner_id,a.id)))))
$$;

-- 撤回后可以更换来源。查询历史快照及下载已替换附件时，重新核准当时的每一行。
CREATE FUNCTION tf.payment_scope_visible(person uuid, scope jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,tf AS $$
    SELECT scope IS NOT NULL AND jsonb_typeof(scope->'lines')='array'
      AND (scope->>'payee_id' IS NULL OR EXISTS (
          SELECT FROM party a WHERE a.id=(scope->>'payee_id')::uuid
          AND permits(person,CASE WHEN a.kind='customer' THEN 'customer.read' ELSE 'party.read' END,a.owner_id,a.id)
          AND permits(person,'payee.select',a.owner_id,a.id)))
      AND NOT EXISTS (
          SELECT FROM jsonb_to_recordset(scope->'lines') l(purchase_id uuid,sale_id uuid)
          LEFT JOIN purchase_contract p ON p.id=l.purchase_id
          LEFT JOIN party a ON a.id=p.supplier_id
          LEFT JOIN sales_order s ON s.id=l.sale_id LEFT JOIN sales_order now_sale ON now_sale.id=p.sale_id
          WHERE (l.sale_id IS NOT NULL AND NOT permits(person,'sale.read',s.owner_id,s.id))
             OR (l.purchase_id IS NOT NULL AND (
                 NOT permits(person,'purchase.read',NULL,p.id) OR NOT permits(person,'purchase.amount',NULL,p.id)
                 OR NOT permits(person,'party.read',a.owner_id,a.id)
                 OR (p.sale_id IS NOT NULL AND NOT permits(person,'sale.read',now_sale.owner_id,now_sale.id)))))
$$;
REVOKE EXECUTE ON FUNCTION tf.payment_visible(uuid,uuid),tf.payment_scope_visible(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tf.payment_visible(uuid,uuid),tf.payment_scope_visible(uuid,jsonb) TO tf_runtime;
