SET LOCAL search_path = pg_catalog, tf;

-- 只解除关联，保留类别、账户和业务档案本身。
GRANT DELETE ON supplier_category TO tf_runtime;
GRANT UPDATE(disabled_at) ON supply_category TO tf_runtime;

-- 早期自定义动作不能在本次扩展后静默生效。
DO $$
BEGIN
    IF EXISTS (SELECT FROM (SELECT action_key FROM role_permission UNION SELECT action_key FROM user_permission) r
               WHERE action_key IN ('party.read','party.create','party.edit','party.disable','category.manage',
                                    'payee.select','bank.manage','bank.read','purchase.reference')) THEN
        RAISE EXCEPTION '请先核实旧权限中同名的往来或银行授权';
    END IF;
END $$;

-- 保留原有客户范围。采购合同没有负责人，引用权只接受单笔或全公司授权。
CREATE OR REPLACE VIEW tf.permission_action(action_key,section,label,extent) AS VALUES
    ('customer.read','客户管理','查看客户和联系人','customer'),
    ('customer.create','客户管理','新增客户','own'),
    ('party.read','客户管理','查看供应商、货代和其他单位','partner'),
    ('party.create','客户管理','新增供应商、货代和其他单位','own'),
    ('party.edit','客户管理','编辑往来档案及供货类别关联','party'),
    ('party.disable','客户管理','停用往来单位','party'),
    ('category.manage','客户管理','新增和停用供货类别','all'),
    ('payee.select','客户管理','选择收款方及查看账户摘要','party'),
    ('bank.manage','客户管理','维护收款账户','party'),
    ('bank.read','客户管理','查看完整银行账号','party'),
    ('purchase.reference','采购','引用采购合同推荐供应商','purchase'),
    ('sale.read','销售订单','查看订单','sale'),
    ('sale.create','销售订单','新增草稿','own'),
    ('sale.edit','销售订单','编辑草稿','sale'),
    ('sale.delete','销售订单','删除草稿','sale'),
    ('sale.amount','销售订单','查看合同金额','sale'),
    ('purchase.delivery','采购','按订单查产品、数量和交期','sale'),
    ('sale.receipts','收款','按订单查到账份额','sale'),
    ('receipt.reconcile','收款','核对公司到账流水','all');

CREATE OR REPLACE VIEW tf.effective_permission AS
    SELECT a.id AS user_id,k.action_key,
        CASE WHEN a.role='owner' THEN 'all' ELSE coalesce(u.scope,r.scope,'deny') END AS scope
    FROM account_directory a CROSS JOIN permission_action k
    JOIN app_role p ON p.code=a.role
    LEFT JOIN role_permission r ON r.role_id=p.id AND r.action_key=k.action_key
        AND (k.extent=r.scope OR k.extent IN ('customer','partner','party','sale') AND r.scope IN ('own','all')
             OR k.extent='purchase' AND r.scope='all')
    LEFT JOIN user_permission u ON u.user_id=a.id AND u.action_key=k.action_key
    WHERE a.disabled_at IS NULL AND NOT a.must_change;

-- 列表、搜索、详情与写操作使用同一范围。显式授权只匹配同一类对象和同一动作。
CREATE OR REPLACE FUNCTION tf.permits(person uuid, operation text, responsible uuid, object_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,tf AS $$
    SELECT EXISTS (
        SELECT FROM effective_permission p
        WHERE p.user_id=person AND p.action_key=operation AND
          (p.scope='all' OR (p.scope IN ('own','own_granted') AND responsible=person)
           OR (p.scope IN ('granted','own_granted') AND
              CASE WHEN operation IN ('customer.read','party.read','party.edit','party.disable',
                                      'payee.select','bank.manage','bank.read') THEN
                EXISTS (SELECT FROM party_grant WHERE user_id=person AND action_key=operation AND party_id=object_id)
              ELSE
                EXISTS (SELECT FROM document_grant WHERE user_id=person AND action_key=operation AND document_id=object_id)
              END))
    )
$$;

CREATE OR REPLACE FUNCTION tf.save_permission(session_key bytea, expected integer, subject text, subject_id uuid,
                                   operation text, choice text, targets uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
DECLARE
    actor uuid;
    area text;
    prior jsonb;
    saved jsonb;
BEGIN
    PERFORM pg_advisory_xact_lock(73001);
    SELECT a.id INTO actor FROM login_session s JOIN account_directory a ON s.user_id=a.id
      WHERE s.digest=session_key AND s.expires_at>clock_timestamp() AND a.role='owner'
        AND a.disabled_at IS NULL AND NOT a.must_change;
    IF NOT FOUND THEN RAISE EXCEPTION '需要老板身份' USING ERRCODE='42501'; END IF;
    UPDATE permission_version SET revision=revision+1 WHERE revision=expected;
    IF NOT FOUND THEN RAISE EXCEPTION '权限或人员已变更' USING ERRCODE='40001'; END IF;
    SELECT extent INTO area FROM permission_action WHERE action_key=operation;
    IF NOT FOUND OR subject IS NULL OR subject NOT IN ('person','role') OR choice IS NULL
       OR targets IS NULL OR cardinality(targets)<>(SELECT count(DISTINCT id) FROM unnest(targets) AS ids(id))
       OR (CASE WHEN subject='role' THEN
           NOT EXISTS (SELECT FROM app_role WHERE id=subject_id AND disabled_at IS NULL
                       AND code IN ('finance','purchase','sales'))
          ELSE NOT EXISTS (SELECT FROM account_directory WHERE id=subject_id AND role<>'owner'
                           AND disabled_at IS NULL) END)
       OR NOT (choice='deny' OR choice='follow' AND subject='person'
               OR choice=area AND area IN ('own','all')
               OR area='purchase' AND (choice='all' OR subject='person' AND choice='granted')
               OR area IN ('customer','partner','party','sale') AND (choice IN ('own','all')
                  OR subject='person' AND choice IN ('granted','own_granted')))
       OR (choice IN ('granted','own_granted'))<>(cardinality(targets)>0) THEN
        RAISE EXCEPTION '不支持的权限设置' USING ERRCODE='23514';
    END IF;
    IF cardinality(targets)>0 AND cardinality(targets)<>(CASE WHEN area IN ('customer','partner','party') THEN
        -- 停用单位只可保留原人、原动作已有的单笔授权，撤回后不可再授。
        (SELECT count(*) FROM party p WHERE p.id=ANY(targets)
           AND (area='party' OR (area='customer')=(p.kind='customer'))
           AND (p.disabled_at IS NULL OR EXISTS (
               SELECT FROM party_grant g
               WHERE g.party_id=p.id AND g.user_id=subject_id AND g.action_key=operation)))
        ELSE (SELECT count(*) FROM document WHERE kind=area AND status<>'void' AND id=ANY(targets)) END) THEN
        RAISE EXCEPTION '授权对象无效' USING ERRCODE='23514';
    END IF;

    SELECT to_jsonb(r) INTO prior FROM permission_rule r
      WHERE r.kind=subject AND r.target=subject_id AND r.action_key=operation;
    IF subject='role' THEN
        DELETE FROM role_permission WHERE role_id=subject_id AND action_key=operation;
        IF choice<>'deny' THEN
            INSERT INTO role_permission VALUES(subject_id,operation,choice);
        END IF;
    ELSE
        DELETE FROM user_permission WHERE user_id=subject_id AND action_key=operation;
        -- 保留未撤回条目的原授权人和时间。
        DELETE FROM party_grant WHERE user_id=subject_id AND action_key=operation AND NOT (party_id=ANY(targets));
        DELETE FROM document_grant WHERE user_id=subject_id AND action_key=operation;
        IF choice<>'follow' THEN
            INSERT INTO user_permission VALUES(subject_id,operation,choice);
            IF area IN ('customer','partner','party') THEN
                INSERT INTO party_grant(party_id,user_id,action_key,granted_by)
                    SELECT unnest(targets),subject_id,operation,actor
                    ON CONFLICT (party_id,user_id,action_key) DO NOTHING;
            ELSE
                INSERT INTO document_grant(document_id,user_id,action_key,granted_by)
                    SELECT unnest(targets),subject_id,operation,actor;
            END IF;
        END IF;
    END IF;
    SELECT to_jsonb(r) INTO saved FROM permission_rule r
      WHERE r.kind=subject AND r.target=subject_id AND r.action_key=operation;
    IF prior IS NOT DISTINCT FROM saved THEN
        RAISE EXCEPTION '权限未变化' USING ERRCODE='23514';
    END IF;
    INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,before_state,after_state)
    VALUES(actor,gen_random_uuid(),'permission.'||operation,'permission_'||subject,subject_id,prior,saved);
END $$;

-- 变更负责人可能收回本人范围内的银行权限，也要使旧页面失效。
CREATE FUNCTION tf.party_access_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tf,pg_temp AS $$
BEGIN
    UPDATE permission_version SET revision=revision+1;
    RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION party_access_changed() FROM PUBLIC;
CREATE TRIGGER party_access AFTER UPDATE ON party
    FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id OR OLD.disabled_at IS DISTINCT FROM NEW.disabled_at)
    EXECUTE FUNCTION party_access_changed();
