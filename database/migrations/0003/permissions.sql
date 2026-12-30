-- 一次只保存一个对象的一项操作。岗位不给所有同岗人员批量复制单笔授权。
SET LOCAL search_path = pg_catalog, tf;
REVOKE INSERT ON document_grant,party_grant FROM tf_runtime;

-- 原记录没有动作，升级时不推断它授予了哪种权利。
ALTER TABLE document_grant DROP CONSTRAINT document_grant_pkey,
    ADD COLUMN action_key required_text NOT NULL DEFAULT 'legacy',
    ADD PRIMARY KEY(document_id,user_id,action_key);
ALTER TABLE party_grant DROP CONSTRAINT party_grant_pkey,
    ADD COLUMN action_key required_text NOT NULL DEFAULT 'legacy',
    ADD PRIMARY KEY(party_id,user_id,action_key);
CREATE INDEX document_grantee ON document_grant(user_id,action_key);
CREATE INDEX party_grantee ON party_grant(user_id,action_key);

CREATE VIEW tf.permission_action(action_key,section,label,extent) AS VALUES
    ('customer.read','客户管理','查看客户和联系人','customer'),
    ('customer.create','客户管理','新增客户','own'),
    ('sale.read','销售订单','查看订单','sale'),
    ('sale.create','销售订单','新增草稿','own'),
    ('sale.edit','销售订单','编辑草稿','sale'),
    ('sale.delete','销售订单','删除草稿','sale'),
    ('sale.amount','销售订单','查看合同金额','sale'),
    ('purchase.delivery','采购','按订单查产品、数量和交期','sale'),
    ('sale.receipts','收款','按订单查到账份额','sale'),
    ('receipt.reconcile','收款','核对公司到账流水','all');

CREATE TABLE tf.user_permission (
    user_id uuid REFERENCES login_credential,
    action_key required_text NOT NULL,
    scope text NOT NULL CHECK (scope IN ('deny','own','granted','own_granted','all')),
    PRIMARY KEY(user_id,action_key)
);
-- 岗位、例外、人员变化都会影响预览。小团队用一个版本防止交叉覆盖。
CREATE TABLE tf.permission_version (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    revision integer NOT NULL DEFAULT 1 CHECK (revision>0)
);
INSERT INTO permission_version DEFAULT VALUES;

-- 审计快照同时保存稳定标识和当时的编号，能区分同样一笔授权的换单。
CREATE VIEW tf.permission_rule AS
    SELECT 'role' AS kind,role_id AS target,action_key,scope,
           '{}'::uuid[] AS objects,'{}'::text[] AS labels FROM role_permission
    UNION ALL
    SELECT 'person',u.user_id,u.action_key,u.scope,coalesce(g.objects,'{}'),coalesce(g.labels,'{}')
    FROM user_permission u LEFT JOIN (
        SELECT user_id,action_key,array_agg(id ORDER BY id) AS objects,array_agg(label ORDER BY id) AS labels
        FROM (
            SELECT g.user_id,g.action_key,p.id,p.code||' · '||p.name AS label
            FROM party_grant g JOIN party p ON g.party_id=p.id
            UNION ALL
            SELECT g.user_id,g.action_key,d.id,d.number FROM document_grant g JOIN document d ON g.document_id=d.id
        ) targets GROUP BY user_id,action_key
    ) g USING(user_id,action_key);

-- 首次改密完成后才有业务权限。只有白名单中的动作可以生效。
CREATE VIEW tf.effective_permission AS
    SELECT a.id AS user_id,k.action_key,
        CASE WHEN a.role='owner' THEN 'all' ELSE coalesce(u.scope,r.scope,'deny') END AS scope
    FROM account_directory a CROSS JOIN permission_action k
    JOIN app_role p ON p.code=a.role
    LEFT JOIN role_permission r ON r.role_id=p.id AND r.action_key=k.action_key
        AND (k.extent=r.scope OR k.extent IN ('customer','sale') AND r.scope IN ('own','all'))
    LEFT JOIN user_permission u ON u.user_id=a.id AND u.action_key=k.action_key
    WHERE a.disabled_at IS NULL AND NOT a.must_change;

-- 列表、搜索、详情与写操作使用同一范围。显式授权只匹配同一类对象和同一动作。
CREATE FUNCTION tf.permits(person uuid, operation text, responsible uuid, object_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,tf AS $$
    SELECT EXISTS (
        SELECT FROM effective_permission p
        WHERE p.user_id=person AND p.action_key=operation AND
          (p.scope='all' OR (p.scope IN ('own','own_granted') AND responsible=person)
           OR (p.scope IN ('granted','own_granted') AND
              CASE WHEN operation='customer.read' THEN
                EXISTS (SELECT FROM party_grant WHERE user_id=person AND action_key=operation AND party_id=object_id)
              ELSE
                EXISTS (SELECT FROM document_grant WHERE user_id=person AND action_key=operation AND document_id=object_id)
              END))
    )
$$;

CREATE FUNCTION tf.save_permission(session_key bytea, expected integer, subject text, subject_id uuid,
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
               OR area IN ('customer','sale') AND (choice IN ('own','all')
                  OR subject='person' AND choice IN ('granted','own_granted')))
       OR (choice IN ('granted','own_granted'))<>(cardinality(targets)>0) THEN
        RAISE EXCEPTION '不支持的权限设置' USING ERRCODE='23514';
    END IF;
    IF cardinality(targets)>0 AND cardinality(targets)<>(CASE WHEN area='customer' THEN
        (SELECT count(*) FROM party WHERE kind='customer' AND disabled_at IS NULL AND id=ANY(targets))
        ELSE (SELECT count(*) FROM document WHERE kind='sale' AND status<>'void' AND id=ANY(targets)) END) THEN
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
        DELETE FROM party_grant WHERE user_id=subject_id AND action_key=operation;
        DELETE FROM document_grant WHERE user_id=subject_id AND action_key=operation;
        IF choice<>'follow' THEN
            INSERT INTO user_permission VALUES(subject_id,operation,choice);
            IF area='customer' THEN
                INSERT INTO party_grant(party_id,user_id,action_key,granted_by)
                    SELECT unnest(targets),subject_id,operation,actor;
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

-- 只有受控函数能记授权审计。改岗与撤销原单笔授权同事务，保留显式禁止。
CREATE FUNCTION tf.permission_audit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,tf,pg_temp AS $$
DECLARE
    prior record;
BEGIN
    IF (starts_with(NEW.action,'permission.') OR starts_with(NEW.entity_type,'permission_'))
       AND current_user<>'tf_migrator' THEN
        RAISE EXCEPTION '须通过权限操作记录审计' USING ERRCODE='42501';
    END IF;
    IF NEW.action IN ('account.create','account.role','account.disable','account.enable') THEN
        UPDATE permission_version SET revision=revision+1;
    END IF;
    IF NEW.action='account.role' THEN
        FOR prior IN SELECT * FROM permission_rule WHERE kind='person'
                      AND target=NEW.entity_id AND scope<>'deny' LOOP
            INSERT INTO audit_event(actor_id,operation_id,action,entity_type,entity_id,before_state,reason)
                VALUES(NEW.actor_id,NEW.operation_id,'permission.'||prior.action_key,
                       'permission_person',NEW.entity_id,to_jsonb(prior),'改岗收回个人授权');
        END LOOP;
        DELETE FROM user_permission WHERE user_id=NEW.entity_id AND scope<>'deny';
        DELETE FROM party_grant WHERE user_id=NEW.entity_id AND action_key<>'legacy';
        DELETE FROM document_grant WHERE user_id=NEW.entity_id AND action_key<>'legacy';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER permission_audit BEFORE INSERT ON audit_event
    FOR EACH ROW EXECUTE FUNCTION permission_audit_guard();

REVOKE EXECUTE ON FUNCTION permission_audit_guard(),permits(uuid,text,uuid,uuid),
    save_permission(bytea,integer,text,uuid,text,text,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION permits(uuid,text,uuid,uuid),
    save_permission(bytea,integer,text,uuid,text,text,uuid[]) TO tf_runtime;
GRANT SELECT ON permission_action,permission_version,permission_rule,effective_permission TO tf_runtime;
