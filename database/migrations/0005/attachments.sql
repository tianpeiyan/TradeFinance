SET LOCAL search_path = pg_catalog, tf;

DO $$
BEGIN
    IF EXISTS (SELECT FROM (SELECT action_key FROM role_permission UNION SELECT action_key FROM user_permission
                            UNION SELECT action_key FROM party_grant UNION SELECT action_key FROM document_grant) r
               WHERE action_key IN ('license.download','license.manage','bank_file.download','bank_file.manage',
                                    'contract.download','contract.manage')) THEN
        RAISE EXCEPTION '请先核实旧权限中的同名附件授权';
    END IF;
END $$;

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
    ('contract.manage','销售订单','维护销售合同','sale');

-- 与 save_permission 使用同一对象类型，不按操作名猜测授权表。
CREATE OR REPLACE FUNCTION tf.permits(person uuid, operation text, responsible uuid, object_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,tf AS $$
    SELECT EXISTS (
        SELECT FROM effective_permission p JOIN permission_action k USING(action_key)
        WHERE p.user_id=person AND p.action_key=operation AND
          (p.scope='all' OR (p.scope IN ('own','own_granted') AND responsible=person)
           OR (p.scope IN ('granted','own_granted') AND
              CASE WHEN k.extent IN ('customer','partner','party') THEN
                EXISTS (SELECT FROM party_grant WHERE user_id=person AND action_key=operation AND party_id=object_id)
              ELSE
                EXISTS (SELECT FROM document_grant WHERE user_id=person AND action_key=operation AND document_id=object_id)
              END))
    )
$$;

-- 负责人转交会影响基于“本人负责”的合同权限，通知在途页面重新核对。
CREATE TRIGGER sale_access AFTER UPDATE OF owner_id ON sales_order
    FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION party_access_changed();

CREATE FUNCTION tf.check_attachment_ready() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,tf AS $$
BEGIN
    PERFORM 1 FROM attachment WHERE id=NEW.attachment_id AND state='ready' FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION '只能关联已检查的可用附件' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION check_attachment_ready() FROM PUBLIC;
CREATE TRIGGER link_ready BEFORE INSERT ON attachment_link
    FOR EACH ROW EXECUTE FUNCTION check_attachment_ready();
CREATE INDEX party_files ON attachment_link(party_id,purpose,account_id) WHERE party_id IS NOT NULL;
CREATE INDEX document_files ON attachment_link(document_id,purpose) WHERE document_id IS NOT NULL;
