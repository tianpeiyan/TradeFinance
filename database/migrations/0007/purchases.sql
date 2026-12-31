SET LOCAL search_path = pg_catalog, tf;

-- 不将旧系统里的同名记录解释为对采购业务的新授权。
DO $$
BEGIN
    IF EXISTS (SELECT FROM (SELECT action_key FROM role_permission UNION SELECT action_key FROM user_permission
                            UNION SELECT action_key FROM party_grant UNION SELECT action_key FROM document_grant) r
               WHERE action_key IN ('purchase.read','purchase.amount','purchase.create','purchase.edit',
                                    'purchase.delete','purchase.submit','purchase.withdraw','purchase.approve',
                                    'purchase.correct','purchase.void','purchase.download','purchase.manage')) THEN
        RAISE EXCEPTION '请先核实旧权限中的同名采购授权';
    END IF;
END $$;

-- 采购没有负责人。新增按操作开通，其余按单笔或全公司授权，不继承销售单的范围。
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
    ('purchase.manage','采购','维护采购合同附件','purchase');
