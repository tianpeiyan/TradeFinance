SET LOCAL search_path = pg_catalog, tf;

DO $$
BEGIN
    IF EXISTS (SELECT FROM (SELECT action_key FROM role_permission UNION SELECT action_key FROM user_permission
                            UNION SELECT action_key FROM party_grant UNION SELECT action_key FROM document_grant) r
               WHERE action_key IN ('payment.create','payment.read','payment.amount','payment.handle',
                                    'payment.approve','payment.close','payment.void','payment.download',
                                    'payment.manage','payment.reveal')) THEN
        RAISE EXCEPTION '请先核实旧权限中的同名付款申请授权';
    END IF;
END $$;

-- 付款申请与实际付款分开授权。无负责人，不因录入、提交或审核自动继承权限。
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
    ('receipt.reconcile','收款','核对公司到账流水','all'),
    ('license.download','客户管理','下载单位证照','party'),
    ('license.manage','客户管理','维护单位证照','party'),
    ('bank_file.download','客户管理','下载银行资料及授权书','party'),
    ('bank_file.manage','客户管理','维护银行资料及授权书','party'),
    ('contract.download','销售订单','下载销售合同','sale'),
    ('contract.manage','销售订单','维护销售合同','sale'),
    ('sale.submit','销售订单','提交销售审批','sale'),
    ('sale.withdraw','销售订单','撤回销售申请','sale'),
    ('sale.approve','销售订单','审批销售订单','sale'),
    ('sale.correct','销售订单','更正已批单号、金额与定金','sale'),
    ('sale.void','销售订单','作废错客订单','sale'),
    ('margin.read','销售订单','查看预计毛利','sale'),
    ('margin.manage','销售订单','维护预计毛利','sale'),
    ('purchase.read','采购','查看采购合同','purchase'),
    ('purchase.amount','采购','查看采购金额与定金','purchase'),
    ('purchase.create','采购','新增采购草稿','all'),
    ('purchase.edit','采购','编辑采购草稿','purchase'),
    ('purchase.delete','采购','删除采购草稿','purchase'),
    ('purchase.submit','采购','提交采购审批','purchase'),
    ('purchase.withdraw','采购','撤回采购申请','purchase'),
    ('purchase.approve','采购','审批采购合同','purchase'),
    ('purchase.correct','采购','更正已批采购号、金额与定金','purchase'),
    ('purchase.void','采购','作废误录采购','purchase'),
    ('purchase.download','采购','下载采购合同','purchase'),
    ('purchase.manage','采购','维护采购合同附件','purchase'),
    ('payment.create','付款管理','新增付款申请','all'),
    ('payment.read','付款管理','查看付款申请','payment'),
    ('payment.amount','付款管理','查看申请金额和付款进度','payment'),
    ('payment.handle','付款管理','编辑、删除草稿及提交、撤回申请','payment'),
    ('payment.approve','付款管理','审批付款申请','payment'),
    ('payment.close','付款管理','换户关闭余款并另建申请','payment'),
    ('payment.void','付款管理','作废误录申请','payment'),
    ('payment.download','付款管理','查阅申请原件及审批附件','payment'),
    ('payment.manage','付款管理','维护申请附件及上传审批依据','payment'),
    ('payment.reveal','付款管理','查看申请完整收款账号','payment');

CREATE OR REPLACE VIEW tf.effective_permission AS
    SELECT a.id AS user_id,k.action_key,
        CASE WHEN a.role='owner' THEN 'all' ELSE coalesce(u.scope,r.scope,'deny') END AS scope
    FROM account_directory a CROSS JOIN permission_action k
    JOIN app_role p ON p.code=a.role
    LEFT JOIN role_permission r ON r.role_id=p.id AND r.action_key=k.action_key
        AND (k.extent=r.scope OR k.extent IN ('customer','partner','party','sale') AND r.scope IN ('own','all')
             OR k.extent IN ('purchase','payment') AND r.scope='all')
    LEFT JOIN user_permission u ON u.user_id=a.id AND u.action_key=k.action_key
    WHERE a.disabled_at IS NULL AND NOT a.must_change;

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
               OR area IN ('purchase','payment') AND (choice='all' OR subject='person' AND choice='granted')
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
        ELSE (SELECT count(*) FROM document WHERE kind=CASE WHEN area='payment' THEN 'payment_request' ELSE area END
             AND status<>'void' AND id=ANY(targets)) END) THEN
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
