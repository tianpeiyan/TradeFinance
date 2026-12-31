# 表和字段字典

[返回设计总览](README.md) · PostgreSQL 16 · `tf` · 44 张表，14 个视图

按空库实际建表结果整理。字段右侧的“必填”指数据库不接受空值，默认值或计算列由数据库生成。业务上还需结合状态校验。视图只列输出口径。约束列出主键、唯一约束及外键，条件唯一索引、触发器、枚举范围和跨行规则以[版本化迁移](../../../database/migrations/)为准。环境标记 `tf_control.target` 与版本记录 `tf_release.history` 位于独立模式，不计入 44 张表。

| 模块 | 对象 |
| --- | --- |
| 身份权限 | [app_user](#app_user) · [app_role](#app_role) · [user_role](#user_role) · [role_permission](#role_permission) · [登录与会话](#登录与会话) · [权限设置](#权限设置) |
| 往来档案 | [party](#party) · [supply_category](#supply_category) · [supplier_category](#supplier_category) · [party_account](#party_account) |
| 单据和审计 | [document](#document) · [document_grant](#document_grant) · [party_grant](#party_grant) · [approval_event](#approval_event) · [request_dedup](#request_dedup) · [audit_event](#audit_event) |
| 销售、采购与申请 | [sales_order](#sales_order) · [sales_item](#sales_item) · [margin_estimate](#margin_estimate) · [purchase_contract](#purchase_contract) · [payment_request](#payment_request) · [payment_request_line](#payment_request_line) · [request_account](#request_account) · [request_successor](#request_successor) · [request_review_file](#request_review_file) · [number_counter](#number_counter) |
| 出运与结汇 | [shipment](#shipment) · [shipment_line](#shipment_line) · [receivable](#receivable) · [receivable_line](#receivable_line) · [receivable_source](#receivable_source) · [receivable_adjustment](#receivable_adjustment) |
| 资金和归属 | [cash_entry](#cash_entry) · [cash_share](#cash_share) · [payment_match](#payment_match) · [receipt_writeoff](#receipt_writeoff) |
| 结算与附件 | [settlement](#settlement) · [settlement_source](#settlement_source) · [settlement_adjustment](#settlement_adjustment) · [attachment](#attachment) · [attachment_link](#attachment_link) |
| 查询视图 | [v_request_line](#v_request_line) · [v_recent_payee](#v_recent_payee) · [v_shipment_value](#v_shipment_value) · [v_receivable_due](#v_receivable_due) · [v_company_cash](#v_company_cash) · [v_order_cash](#v_order_cash) · [v_purchase_balance](#v_purchase_balance) · [v_payment_line_balance](#v_payment_line_balance) · [v_receivable_balance](#v_receivable_balance) · [v_order_totals](#v_order_totals) |

`amount` 为非负金额，`signed_amount` 可带正负号，均精确到分。`quantity_value` 为非负数量，`fx_rate` 为正汇率，最多 6 位小数。`required_text` 要求非空白字符串，允许空值的字段仍可不填。`currency_code` 限 CNY、USD、EUR、HKD、GBP。

## app_user

**人员与登录身份**　真实人员与认证主体绑定。停用后保留历史身份。此库不保存登录明文或会话令牌

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `login` | 登录名 | `required_text` | 必填 | — |
| `display_name` | 显示名 | `required_text` | 必填 | — |
| `identity_provider` | 认证来源 | `required_text` | 必填 | — |
| `identity_subject` | 认证主体 | `required_text` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `disabled_at` | 停用时间 | `timestamp with time zone` | 可空 | — |

- `PRIMARY KEY (id)`
- `UNIQUE (identity_provider, identity_subject)`

## 登录与会话

[0002](../../../database/migrations/0002/accounts.sql) 仅为新开通的 `local` 账号建立凭据。旧人员及其原始引用保留。人员操作通过 `open_account`、`change_account` 写入，沿用 `audit_event` 记录可公开的变更字段。

| 对象 | 字段与约束 |
| --- | --- |
| `login_credential` | `user_id uuid` 主键，引用 `app_user`。必填 `password_hash text` 保存 Argon2id 编码。临时密码到期时间 `temporary_until timestamptz` 为空即已设置本人密码。必填 `revision integer` 从 1 起，人员变更时递增 |
| `login_session` | `digest bytea` 为 32 字节摘要主键。必填 `user_id uuid` 引用凭据，`expires_at timestamptz` 为失效时间。允许多设备分别登录，无岗位副本 |
| `login_limit` | `bucket bytea` 为规范化账号的 32 字节摘要主键。`started_at timestamptz` 和 `attempts integer` 记录计数窗口与正整数次数，成功登录清除 |
| `account_directory` 视图 | `id`、`login`、`display_name`、当前 `role`、`disabled_at`、`must_change` 和 `revision`。仅含已开通账号，含停用人员，不返回哈希或会话 |

## app_role

**业务角色**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `code` | 业务代码 | `required_text` | 必填 | — |
| `name` | 名称 | `required_text` | 必填 | — |
| `disabled_at` | 停用时间 | `timestamp with time zone` | 可空 | — |

- `PRIMARY KEY (id)`
- `UNIQUE (code)`

## user_role

**人员角色分配**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `user_id` | 人员 | `uuid` | 必填 | — |
| `role_id` | 角色 | `uuid` | 必填 | — |
| `assigned_by` | 分配人 | `uuid` | 必填 | — |
| `assigned_at` | 分配时间 | `timestamp with time zone` | 必填 | `now()` |

- `FOREIGN KEY (assigned_by) REFERENCES app_user(id)`
- `FOREIGN KEY (role_id) REFERENCES app_role(id)`
- `FOREIGN KEY (user_id) REFERENCES app_user(id)`
- `PRIMARY KEY (user_id, role_id)`

## role_permission

**角色动作及数据范围**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `role_id` | 角色 | `uuid` | 必填 | — |
| `action_key` | 如 payment.approve、bank.read、attachment.download、settlement.read。服务端按动作白名单校验，缺省拒绝 | `required_text` | 必填 | — |
| `scope` | 适用范围 | `text` | 必填 | — |

- `FOREIGN KEY (role_id) REFERENCES app_role(id)`
- `PRIMARY KEY (role_id, action_key)`

## 权限设置

[0003](../../../database/migrations/0003/permissions.sql) 只允许在用且已完成首次改密的老板通过 `save_permission` 调整一项操作。岗位或个人未配置时按现行岗位或默认禁止处理。

| 对象 | 字段与约束 |
| --- | --- |
| `user_permission` | `user_id uuid` 引用 `login_credential`，与 `action_key required_text` 组成主键。必填 `scope text` 为禁止、本人负责、仅明确授权、本人负责及明确授权、全公司之一。恢复跟随时删除该例外及对应授权对象 |
| `permission_version` | 唯一行，主键 `singleton boolean` 固定为真。`revision integer` 从 1 起，保存权限、开通账号、改岗及停启用时递增 |
| `permission_action` 视图 | 操作键、模块、名称和可用范围。新增限本人，整笔到账核对限全公司。客户及订单的单笔范围在个人设置中指定 |
| `permission_rule` 视图 | 授权对象类型和 ID、操作、范围、具体记录的 ID 及名称或单号。审计保留变更前后快照 |
| `effective_permission` 视图 | 在用且完成改密的人员按动作取最终范围。老板有全部权限，其他人按个人、岗位、禁止的顺序取值。具体对象另由 `permits` 校验 |

## party

**客户、供应商、货代和其他单位**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `kind` | 类别 | `text` | 必填 | — |
| `code` | 业务代码 | `required_text` | 必填 | — |
| `name` | 名称 | `required_text` | 必填 | — |
| `short_name` | 简称 | `text` | 可空 | — |
| `contact` | 联系方式或联系人 | `text` | 可空 | — |
| `owner_id` | 负责人 | `uuid` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `disabled_at` | 停用时间 | `timestamp with time zone` | 可空 | — |
| `revision` | 记录版本 | `integer` | 必填 | `1` |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (owner_id) REFERENCES app_user(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, kind)`

## supply_category

**自定义供货类别**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `name` | 名称 | `required_text` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `disabled_at` | 停用时间 | `timestamp with time zone` | 可空 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `PRIMARY KEY (id)`

## supplier_category

**供应商与供货类别对应**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `party_id` | 往来单位 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'supplier'::text` |
| `category_id` | 供货类别 | `uuid` | 必填 | — |

- `FOREIGN KEY (category_id) REFERENCES supply_category(id)`
- `FOREIGN KEY (party_id, kind) REFERENCES party(id, kind)`
- `PRIMARY KEY (party_id, category_id)`

## party_account

**对方收款账户版本**　只含对方账户。改收款信息新增一行并停用原行，历史单据继续引用原账户。账户可不建

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `party_id` | 往来单位 | `uuid` | 必填 | — |
| `account_type` | 账户类型 | `text` | 必填 | — |
| `holder` | 户名 | `required_text` | 必填 | — |
| `bank_name` | 开户行 | `text` | 可空 | — |
| `number_encrypted` | 账号密文 | `bytea` | 必填 | — |
| `key_ref` | 密钥版本引用 | `required_text` | 必填 | — |
| `last_four` | 账号尾号 | `text` | 必填 | — |
| `is_default` | 是否默认 | `boolean` | 必填 | `false` |
| `disabled_at` | 停用时间 | `timestamp with time zone` | 可空 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (party_id) REFERENCES party(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, party_id)`

## document

**单据身份、状态和业务编号**　共用身份、编号、业务日、状态和版本。不同单据只通过 UUID 关联，审批状态与付款余额分开

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `kind` | 类别 | `text` | 必填 | — |
| `number` | 单据号 | `required_text` | 必填 | — |
| `biz_date` | 业务日期 | `date` | 必填 | — |
| `status` | 单据状态 | `text` | 必填 | — |
| `revision` | 记录版本 | `integer` | 必填 | `1` |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `voided_by` | 作废人 | `uuid` | 可空 | — |
| `voided_at` | 作废时间 | `timestamp with time zone` | 可空 | — |
| `void_reason` | 误录作废或原登记失效原因 | `required_text` | 可空 | — |
| `replaced_by_id` | 更正后取代本登记的新资金单，非空时原单显示已更正 | `uuid` | 可空 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (voided_by) REFERENCES app_user(id)`
- `FOREIGN KEY (replaced_by_id, kind) REFERENCES document(id, kind) DEFERRABLE INITIALLY DEFERRED`
- `UNIQUE (replaced_by_id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, kind)`

## document_grant

**单据可见范围的显式授权**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `document_id` | 单据 | `uuid` | 必填 | — |
| `user_id` | 人员 | `uuid` | 必填 | — |
| `action_key` | 允许的操作，旧记录不生效 | `required_text` | 必填 | `legacy` |
| `granted_by` | 授权人 | `uuid` | 必填 | — |
| `granted_at` | 授权时间 | `timestamp with time zone` | 必填 | `now()` |

- `FOREIGN KEY (document_id) REFERENCES document(id)`
- `FOREIGN KEY (granted_by) REFERENCES app_user(id)`
- `FOREIGN KEY (user_id) REFERENCES app_user(id)`
- `PRIMARY KEY (document_id, user_id, action_key)`

## party_grant

**往来单位可见范围的显式授权**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `party_id` | 往来单位 | `uuid` | 必填 | — |
| `user_id` | 人员 | `uuid` | 必填 | — |
| `action_key` | 允许的操作，旧记录不生效 | `required_text` | 必填 | `legacy` |
| `granted_by` | 授权人 | `uuid` | 必填 | — |
| `granted_at` | 授权时间 | `timestamp with time zone` | 必填 | `now()` |

- `FOREIGN KEY (granted_by) REFERENCES app_user(id)`
- `FOREIGN KEY (party_id) REFERENCES party(id)`
- `FOREIGN KEY (user_id) REFERENCES app_user(id)`
- `PRIMARY KEY (party_id, user_id, action_key)`

## approval_event

**逐轮提交、撤回及审批历史**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `document_id` | 单据 | `uuid` | 必填 | — |
| `round_no` | 审批轮次 | `integer` | 必填 | — |
| `revision` | 审批动作发生前的单据版本 | `integer` | 必填 | — |
| `action` | 动作 | `text` | 必填 | — |
| `actor_id` | 经办人 | `uuid` | 必填 | — |
| `occurred_at` | 操作时间 | `timestamp with time zone` | 必填 | `now()` |
| `opinion` | 意见 | `text` | 可空 | — |
| `exception_reason` | 例外依据 | `required_text` | 可空 | — |
| `basis` | 审批当时的单号、金额、行、收款信息和依据引用快照，敏感字段不保存明文 | `jsonb` | 必填 | — |

- `FOREIGN KEY (actor_id) REFERENCES app_user(id)`
- `FOREIGN KEY (document_id) REFERENCES document(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (document_id, round_no, action)`
- `UNIQUE (id, document_id)`

## request_dedup

**重复提交控制**　同一操作者、命令、请求键仅授予一次执行资格。相同内容返回原结果，不同内容拒绝

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `actor_id` | 经办人 | `uuid` | 必填 | — |
| `operation` | 命令名称 | `required_text` | 必填 | — |
| `client_key` | 客户端请求键 | `uuid` | 必填 | — |
| `payload_digest` | 请求内容摘要 | `required_text` | 必填 | — |
| `result_ref` | 处理结果标识 | `uuid` | 可空 | — |
| `received_at` | 收到请求时间 | `timestamp with time zone` | 必填 | `now()` |
| `completed_at` | 完成时间 | `timestamp with time zone` | 可空 | — |

- `FOREIGN KEY (actor_id) REFERENCES app_user(id)`
- `PRIMARY KEY (actor_id, operation, client_key)`

## audit_event

**变更和授权操作记录**　含更正前后值、解除关联、作废、授权等。仅在审计中允许实体标识脱离现存行

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `actor_id` | 经办人 | `uuid` | 必填 | — |
| `operation_id` | 本次操作标识 | `uuid` | 必填 | — |
| `action` | 动作 | `required_text` | 必填 | — |
| `entity_type` | 对象类型 | `required_text` | 必填 | — |
| `entity_id` | 对象标识 | `uuid` | 必填 | — |
| `document_id` | 单据 | `uuid` | 可空 | — |
| `occurred_at` | 操作时间 | `timestamp with time zone` | 必填 | `clock_timestamp()` |
| `reason` | 原因 | `text` | 可空 | — |
| `before_state` | 操作前值 | `jsonb` | 可空 | — |
| `after_state` | 操作后值 | `jsonb` | 可空 | — |

- `FOREIGN KEY (actor_id) REFERENCES app_user(id)`
- `FOREIGN KEY (document_id) REFERENCES document(id)`
- `PRIMARY KEY (id)`

## sales_order

**销售合同**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'sale'::text` |
| `customer_id` | 客户 | `uuid` | 必填 | — |
| `customer_kind` | 客户类型约束 | `text` | 可空 | 计算 `'customer'::text` |
| `customer_name` | 客户名称快照 | `required_text` | 必填 | — |
| `customer_contract_number` | 客户侧合同号 | `text` | 可空 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `rate` | 每单位原币折人民币 | `fx_rate` | 必填 | — |
| `contract_amount` | 合同或商品原币金额 | `amount` | 必填 | — |
| `contract_cny` | 合同折合人民币 | `amount` | 可空 | 计算 `round(((contract_amount)::numeric * (rate)::numeric), 2)` |
| `deposit_basis` | 定金输入方式 | `text` | 可空 | — |
| `deposit_value` | 定金比例或金额 | `amount` | 可空 | — |
| `deposit_amount` | 计算所得原币定金 | `amount` | 可空 | 计算 `deposit_due((contract_amount)::numeric, deposit_basis, (deposit_value)::numeric)` |
| `payment_terms` | 付款约定 | `text` | 可空 | — |
| `description` | 说明 | `text` | 可空 | — |
| `item_total_reason` | 商品合计差异原因 | `text` | 可空 | — |
| `owner_id` | 负责人 | `uuid` | 必填 | — |
| `finance_revision` | 业务服务在同事务内递增受影响订单的财务版本。结算预览必须带回原版本 | `bigint` | 必填 | `1` |

- `FOREIGN KEY (customer_id, customer_kind) REFERENCES party(id, kind)`
- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `FOREIGN KEY (owner_id) REFERENCES app_user(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, customer_id, currency)`

## sales_item

**销售商品行**　商品明细可选，可有零货值配件。排序只改 sort_no，不据此重建行 ID

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `sale_id` | 销售订单 | `uuid` | 必填 | — |
| `sort_no` | 明细顺序 | `integer` | 必填 | — |
| `name` | 名称 | `required_text` | 必填 | — |
| `quantity` | 数量 | `quantity_value` | 必填 | — |
| `line_amount` | 明细原币金额 | `amount` | 必填 | — |

- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, sale_id)`
- `UNIQUE (sale_id, sort_no) DEFERRABLE INITIALLY DEFERRED`

## margin_estimate

**预计毛利试算版本**　仅管理试算，固定本次收入折算和成本口径，任一成本缺失时结果为空。独立于实际流水及出口结算

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `sale_id` | 销售订单 | `uuid` | 必填 | — |
| `version_no` | 保存版次 | `integer` | 必填 | — |
| `sale_revision` | 销售单版本 | `integer` | 必填 | — |
| `revenue_cny` | 预计收入人民币 | `amount` | 必填 | — |
| `purchase_cny` | 预计采购人民币 | `amount` | 可空 | — |
| `direct_cost_cny` | 预计直接费用人民币 | `amount` | 可空 | — |
| `estimate_cny` | 预计毛利人民币 | `signed_amount` | 可空 | 计算 `(((revenue_cny)::numeric - (purchase_cny)::numeric) - (direct_cost_cny)::numeric)` |
| `assumption` | 估算依据 | `required_text` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (sale_id, version_no)`

## purchase_contract

**采购合同与订单归属**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'purchase'::text` |
| `sale_id` | 允许先采购。货款通过采购合同找当前订单，后绑定不产生新资金 | `uuid` | 可空 | — |
| `supplier_id` | 供应商 | `uuid` | 必填 | — |
| `supplier_kind` | 供应商类型约束 | `text` | 可空 | 计算 `'supplier'::text` |
| `supplier_name` | 供应商名称快照 | `required_text` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `rate` | 每单位原币折人民币 | `fx_rate` | 必填 | — |
| `contract_amount` | 合同或商品原币金额 | `amount` | 必填 | — |
| `contract_cny` | 合同折合人民币 | `amount` | 可空 | 计算 `round(((contract_amount)::numeric * (rate)::numeric), 2)` |
| `deposit_basis` | 定金输入方式 | `text` | 可空 | — |
| `deposit_value` | 定金比例或金额 | `amount` | 可空 | — |
| `deposit_amount` | 计算所得原币定金 | `amount` | 可空 | 计算 `deposit_due((contract_amount)::numeric, deposit_basis, (deposit_value)::numeric)` |
| `description` | 说明 | `text` | 可空 | — |
| `contact` | 联系方式或联系人 | `text` | 可空 | — |
| `email` | 邮箱 | `text` | 可空 | — |
| `delivery_place` | 交付地点 | `text` | 可空 | — |
| `delivery_date` | 交付日期 | `date` | 可空 | — |
| `coordinator` | 跟单人 | `text` | 可空 | — |
| `invoice_required` | 是否要求开票 | `boolean` | 必填 | `false` |
| `notes` | 备注 | `text` | 可空 | — |
| `bound_by` | 后绑定人 | `uuid` | 可空 | — |
| `bound_at` | 绑定时间 | `timestamp with time zone` | 可空 | — |
| `binding_reason` | 绑定原因 | `text` | 可空 | — |

- `FOREIGN KEY (bound_by) REFERENCES app_user(id)`
- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `FOREIGN KEY (supplier_id, supplier_kind) REFERENCES party(id, kind)`
- `PRIMARY KEY (id)`

## payment_request

关闭时的各行已付及关闭金额保存在 `payment.close` 审计。更正后以 `v_payment_line_balance` 读取当前已付、待付与关闭金额，原关闭时间和依据不变。

**付款申请及收款信息快照**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'payment_request'::text` |
| `payee_id` | 收款方 | `uuid` | 可空 | — |
| `payee_name` | 收款方名称快照 | `required_text` | 必填 | — |
| `account_id` | 对方收款账户 | `uuid` | 可空 | — |
| `account_snapshot` | 留存申请时确认的账户引用和脱敏信息，临时账号仅留密文引用，允许无银行资料的收款方式 | `jsonb` | 可空 | — |
| `payment_method` | 实际或约定支付方式 | `text` | 可空 | — |
| `due_date` | 计划付款日期 | `date` | 可空 | — |
| `purpose` | 用途 | `text` | 可空 | — |
| `notes` | 备注 | `text` | 可空 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `rate` | 每单位原币折人民币 | `fx_rate` | 必填 | — |
| `requested_amount` | 申请原币总额 | `amount` | 必填 | — |
| `closed_by` | 关闭未付余额的经办人 | `uuid` | 可空 | — |
| `closed_at` | 关闭时间 | `timestamp with time zone` | 可空 | — |
| `close_reason` | 关闭原因 | `required_text` | 可空 | — |
| `number_sale_id` | 原申请号所含的销售订单，取号后固定，当前归属另查申请行 | `uuid` | 可空 | — |

- `FOREIGN KEY (number_sale_id) REFERENCES sales_order(id)`
- `FOREIGN KEY (account_id, payee_id) REFERENCES party_account(id, party_id)`
- `FOREIGN KEY (closed_by) REFERENCES app_user(id)`
- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `FOREIGN KEY (payee_id) REFERENCES party(id)`
- `PRIMARY KEY (id)`

## payment_request_line

**逐项付款用途与申请额度**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `request_id` | 付款申请 | `uuid` | 必填 | — |
| `line_no` | 行号 | `integer` | 必填 | — |
| `nature` | 收付性质 | `text` | 必填 | — |
| `sale_id` | 销售订单 | `uuid` | 可空 | — |
| `purchase_id` | 采购合同 | `uuid` | 可空 | — |
| `line_amount` | 明细原币金额 | `amount` | 必填 | — |
| `notes` | 备注 | `text` | 可空 | — |

- `FOREIGN KEY (purchase_id) REFERENCES purchase_contract(id)`
- `FOREIGN KEY (request_id) REFERENCES payment_request(id)`
- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, request_id)`
- `UNIQUE (request_id, line_no) DEFERRABLE INITIALLY DEFERRED`

## request_account

手填账户独立加密。旧版本保留，申请或审批快照只引用 `id` 和脱敏摘要。

| 字段 | 业务含义 | 类型 | 空值要求 |
| --- | --- | --- | --- |
| `id` | 本次账户版本，主键 | `uuid` | 必填 |
| `request_id` | 关联 `payment_request.id`，参与密文认证 | `uuid` | 必填 |
| `number_encrypted` | 随机数、密文和认证标签 | `bytea` | 必填 |
| `key_ref` | 密钥标识 | `required_text` | 必填 |

## request_successor

换户前后单一对一关联，均引用 `payment_request.id`。旧单的实付和审批不变。

| 字段 | 业务含义 | 类型 | 空值要求 |
| --- | --- | --- | --- |
| `previous_id` | 原申请，主键 | `uuid` | 必填 |
| `next_id` | 新申请，唯一 | `uuid` | 必填 |

## request_review_file

审批待用件按提交版本隔离，上传人、时间及状态见 `attachment`。生效原件从 `attachment_link.approval_id` 查回。

| 字段 | 业务含义 | 类型 | 空值要求 |
| --- | --- | --- | --- |
| `attachment_id` | 引用 `attachment.id`，主键 | `uuid` | 必填 |
| `request_id` | 所属申请，引用 `payment_request.id` | `uuid` | 必填 |
| `revision` | 待审批的单据版本 | `integer` | 必填 |

## number_counter

**单据种类及订单范围内的序号**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `kind` | 类别 | `text` | 必填 | — |
| `sale_id` | 销售订单 | `uuid` | 可空 | — |
| `last_value` | 上次发号序值 | `bigint` | 必填 | — |

- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `UNIQUE NULLS NOT DISTINCT (kind, sale_id)`

## shipment

**同客户同币种的出运批次**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'shipment'::text` |
| `customer_id` | 客户 | `uuid` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `rate` | 每单位原币折人民币 | `fx_rate` | 必填 | — |
| `invoice_number` | 发票号 | `text` | 可空 | — |
| `origin` | 起运地 | `text` | 可空 | — |
| `destination` | 目的地 | `text` | 可空 | — |
| `country` | 国家或地区 | `text` | 可空 | — |
| `transport` | 运输方式 | `text` | 可空 | — |
| `vessel` | 船名 | `text` | 可空 | — |
| `voyage` | 航次 | `text` | 可空 | — |
| `trade_term` | 贸易条款 | `text` | 可空 | — |
| `payment_terms` | 付款约定 | `text` | 可空 | — |
| `packaging` | 包装 | `text` | 可空 | — |
| `description` | 说明 | `text` | 可空 | — |
| `notes` | 备注 | `text` | 可空 | — |

- `FOREIGN KEY (customer_id) REFERENCES party(id)`
- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, customer_id, currency)`

## shipment_line

**出运商品或金额明细**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `shipment_id` | 出运批次 | `uuid` | 必填 | — |
| `sale_id` | 销售订单 | `uuid` | 必填 | — |
| `customer_id` | 客户 | `uuid` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `basis_revision` | 此行及出运公共财务字段的版本，船名、备注等变化不递增 | `integer` | 必填 | `1` |
| `mode` | 出运登记方式 | `text` | 必填 | — |
| `line_amount` | 明细原币金额 | `amount` | 必填 | — |
| `item_id` | 商品行 | `uuid` | 可空 | — |
| `item_name` | 商品名快照 | `text` | 可空 | — |
| `quantity` | 数量 | `quantity_value` | 可空 | — |
| `contract_quantity` | 合同商品数量 | `quantity_value` | 可空 | — |
| `contract_amount` | 合同或商品原币金额 | `amount` | 可空 | — |
| `prior_quantity` | 此前累计出运数量 | `quantity_value` | 可空 | — |
| `prior_amount` | 计算本批货值时，这项商品此前已分出的原币货值 | `amount` | 可空 | — |

- `FOREIGN KEY (item_id, sale_id) REFERENCES sales_item(id, sale_id)`
- `FOREIGN KEY (sale_id, customer_id, currency) REFERENCES sales_order(id, customer_id, currency)`
- `FOREIGN KEY (shipment_id, customer_id, currency) REFERENCES shipment(id, customer_id, currency)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, sale_id)`

## receivable

**结汇单及确认人**　结汇单，确认客户应付金额；确认本身不产生到账

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'receivable'::text` |
| `customer_id` | 客户 | `uuid` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `rate` | 每单位原币折人民币 | `fx_rate` | 必填 | — |
| `expected_receipt_date` | 预计收款日期 | `date` | 可空 | — |
| `notes` | 备注 | `text` | 可空 | — |
| `confirmed_by` | 确认人 | `uuid` | 可空 | — |
| `confirmed_at` | 确认时间 | `timestamp with time zone` | 可空 | — |

- `FOREIGN KEY (confirmed_by) REFERENCES app_user(id)`
- `FOREIGN KEY (customer_id) REFERENCES party(id)`
- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, customer_id, currency)`

## receivable_line

**每张结汇单中的订单应收**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `receivable_id` | 结汇单 | `uuid` | 必填 | — |
| `sale_id` | 销售订单 | `uuid` | 必填 | — |
| `customer_id` | 客户 | `uuid` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `source_kind` | 来源类型 | `text` | 必填 | — |
| `source_amount` | 确认前原币依据。直接确认取整单合同，按出运确认取所选行合计 | `amount` | 必填 | — |
| `sale_revision` | 销售单版本 | `integer` | 可空 | — |

- `FOREIGN KEY (receivable_id, customer_id, currency) REFERENCES receivable(id, customer_id, currency)`
- `FOREIGN KEY (sale_id, customer_id, currency) REFERENCES sales_order(id, customer_id, currency)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, sale_id, currency)`
- `UNIQUE (id, sale_id)`
- `UNIQUE (receivable_id, sale_id)`

## receivable_source

**按出运确认时的来源行版本**　每一条被引用的出运行及当时的货值和版本。多个草稿可引用同一来源，只有一份可确认

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `receivable_line_id` | 结汇订单行 | `uuid` | 必填 | — |
| `shipment_line_id` | 出运行 | `uuid` | 必填 | — |
| `sale_id` | 销售订单 | `uuid` | 必填 | — |
| `basis_revision` | 来源依据版本 | `integer` | 必填 | — |
| `source_amount` | 来源原币金额 | `amount` | 必填 | — |

- `FOREIGN KEY (receivable_line_id, sale_id) REFERENCES receivable_line(id, sale_id)`
- `FOREIGN KEY (shipment_line_id, sale_id) REFERENCES shipment_line(id, sale_id)`
- `PRIMARY KEY (receivable_line_id, shipment_line_id)`

## receivable_adjustment

**应收增减和依据**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `receivable_line_id` | 结汇订单行 | `uuid` | 必填 | — |
| `phase` | 调整阶段 | `text` | 必填 | — |
| `delta` | 原币应收增减。确认后只可追加，不改变实际收款 | `signed_amount` | 必填 | — |
| `reason` | 原因 | `text` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `operation_id` | 本次操作标识 | `uuid` | 可空 | — |
| `reverses_id` | 被冲回的记录 | `uuid` | 可空 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (receivable_line_id) REFERENCES receivable_line(id)`
- `FOREIGN KEY (reverses_id) REFERENCES receivable_adjustment(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (operation_id)`
- `UNIQUE (reverses_id)`

## cash_entry

**一次真实资金收付或退税**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `rate` | 每单位原币折人民币 | `fx_rate` | 必填 | — |
| `principal` | 原币本金 | `amount` | 必填 | — |
| `principal_cny` | 人民币本金 | `amount` | 可空 | 计算 `round(((principal)::numeric * (rate)::numeric), 2)` |
| `fee` | 原币手续费 | `amount` | 必填 | `0` |
| `fee_cny` | 人民币手续费 | `amount` | 可空 | 计算 `round(((fee)::numeric * (rate)::numeric), 2)` |
| `party_id` | 往来单位 | `uuid` | 可空 | — |
| `party_name` | 对方名称原文 | `text` | 可空 | — |
| `unknown_reason` | 待认领原因 | `text` | 可空 | — |
| `claimed_by` | 认领人 | `uuid` | 可空 | — |
| `claimed_at` | 认领时间 | `timestamp with time zone` | 可空 | — |
| `claim_reason` | 认领依据 | `text` | 可空 | — |
| `request_id` | 按申请登记实付的发起来源。后补关联只写 payment_match | `uuid` | 可空 | — |
| `payment_method` | 实际或约定支付方式 | `text` | 可空 | — |
| `account_id` | 对方收款账户 | `uuid` | 可空 | — |
| `account_snapshot` | 脱敏收款信息与账户版本引用 | `jsonb` | 可空 | — |
| `notes` | 预收项目线索、付款及退税说明，认领和分配不改原文 | `text` | 可空 | — |
| `entry_reason` | 补录依据 | `text` | 可空 | — |
| `company_account` | 本方账户标识 | `text` | 可空 | — |
| `bank_reference` | 银行流水号 | `text` | 可空 | — |
| `bank_occurrence` | 区分真实交易的序号 | `integer` | 必填 | `0` |
| `distinct_from_id` | 已有同流水付款 | `uuid` | 可空 | — |
| `distinct_reason` | 区分依据 | `text` | 可空 | — |
| `voided_at` | 作废时间 | `timestamp with time zone` | 可空 | — |

- `FOREIGN KEY (account_id, party_id) REFERENCES party_account(id, party_id)`
- `FOREIGN KEY (claimed_by) REFERENCES app_user(id)`
- `FOREIGN KEY (distinct_from_id) REFERENCES cash_entry(id)`
- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `FOREIGN KEY (party_id) REFERENCES party(id)`
- `FOREIGN KEY (request_id) REFERENCES payment_request(id)`
- `PRIMARY KEY (id)`

## cash_share

**流水分配及撤销**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `entry_id` | 资金流水 | `uuid` | 必填 | — |
| `nature` | 收付性质 | `text` | 必填 | — |
| `sale_id` | 销售订单 | `uuid` | 可空 | — |
| `purchase_id` | 采购合同 | `uuid` | 可空 | — |
| `share_amount` | 原币份额 | `amount` | 必填 | — |
| `share_cny` | 份额折合人民币 | `amount` | 必填 | — |
| `cent_ranges` | 原流水的分位区间，左闭右开。部分撤销后可继续使用释放的区间，原有份额不重新折算 | `int8multirange` | 必填 | — |
| `split_from_id` | 原拆分份额 | `uuid` | 可空 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `reason` | 原因 | `text` | 可空 | — |
| `reversed_by` | 撤销人 | `uuid` | 可空 | — |
| `reversed_at` | 撤销时间 | `timestamp with time zone` | 可空 | — |
| `reversal_reason` | 撤销原因 | `text` | 可空 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (entry_id) REFERENCES cash_entry(id)`
- `FOREIGN KEY (purchase_id) REFERENCES purchase_contract(id)`
- `FOREIGN KEY (reversed_by) REFERENCES app_user(id)`
- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `FOREIGN KEY (split_from_id, entry_id) REFERENCES cash_share(id, entry_id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, entry_id)`

## payment_match

停用或关闭后的同笔更正从原有效匹配重建，不可挪用其他行。原付款以 `document.replaced_by_id` 指向后继，`payment.correct` 审计记录前后 ID 和本金。普通归属调整与同笔更正分事务办理。

**已付份额与付款申请明细的匹配**　一份有效份额对应一条申请明细。一次付款可拆成多份，一条明细可分次付

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `share_id` | 资金份额 | `uuid` | 必填 | — |
| `line_id` | 申请明细 | `uuid` | 必填 | — |
| `matched_amount` | 已匹配原币金额 | `amount` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `reason` | 原因 | `text` | 可空 | — |
| `reversed_by` | 撤销人 | `uuid` | 可空 | — |
| `reversed_at` | 撤销事务开始时间 | `timestamp with time zone` | 可空 | 撤销时由数据库写入 |
| `reversed_xid` | 撤销事务号，与撤销时间共同识别同一事务 | `xid8` | 可空 | 撤销时由数据库写入 |
| `reversal_reason` | 撤销原因 | `text` | 可空 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (line_id) REFERENCES payment_request_line(id)`
- `FOREIGN KEY (reversed_by) REFERENCES app_user(id)`
- `FOREIGN KEY (share_id) REFERENCES cash_share(id)`
- `PRIMARY KEY (id)`

## receipt_writeoff

**收款核销及付款追溯**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `share_id` | 资金份额 | `uuid` | 必填 | — |
| `receivable_line_id` | 结汇订单行 | `uuid` | 必填 | — |
| `link_kind` | writeoff 消耗应收原币余额。trace 仅追溯付款，金额和币种来自付款 | `text` | 必填 | `'writeoff'::text` |
| `applied_amount` | 关联原币金额 | `amount` | 必填 | — |
| `applied_cny` | 关联人民币金额 | `amount` | 必填 | — |
| `cent_ranges` | 原币分位区间 | `int8multirange` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `reason` | 原因 | `text` | 可空 | — |
| `reversed_by` | 撤销人 | `uuid` | 可空 | — |
| `reversed_at` | 撤销时间 | `timestamp with time zone` | 可空 | — |
| `reversal_reason` | 撤销原因 | `text` | 可空 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (receivable_line_id) REFERENCES receivable_line(id)`
- `FOREIGN KEY (reversed_by) REFERENCES app_user(id)`
- `FOREIGN KEY (share_id) REFERENCES cash_share(id)`
- `PRIMARY KEY (id)`

## settlement

**出口结算封存版本**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | — |
| `kind` | 类别 | `text` | 可空 | 计算 `'settlement'::text` |
| `sale_id` | 销售订单 | `uuid` | 必填 | — |
| `version_no` | 保存版次 | `integer` | 必填 | — |
| `finance_revision` | 提取时的订单财务版本 | `bigint` | 必填 | — |
| `scope` | 适用范围 | `text` | 必填 | — |
| `scope_reason` | 部分结算原因 | `text` | 可空 | — |
| `snapshot` | 当时核算快照 | `jsonb` | 必填 | — |
| `adjustment_cny` | 独立调整人民币 | `signed_amount` | 必填 | `0` |
| `result_cny` | 本版结算人民币 | `signed_amount` | 必填 | — |
| `sealed_at` | 封存时间 | `timestamp with time zone` | 可空 | — |

- `FOREIGN KEY (id, kind) REFERENCES document(id, kind)`
- `FOREIGN KEY (sale_id) REFERENCES sales_order(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (sale_id, version_no)`

## settlement_source

**本版每份资金的选择**　每个有效订单份额保留一行。原币及人民币排除金额分别用份额全额减纳入额。触发器保留当时的资金 ID、汇率及有效核销或追溯 ID。

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `settlement_id` | 结算版本 | `uuid` | 必填 | — |
| `share_id` | 资金份额 | `uuid` | 必填 | — |
| `nature` | 收付性质 | `text` | 必填 | — |
| `currency` | 原币币种 | `currency_code` | 必填 | — |
| `original_amount` | 份额原币全额 | `amount` | 必填 | — |
| `amount_cny` | 份额人民币全额 | `amount` | 必填 | — |
| `included_amount` | 本版纳入原币金额，允许零，须覆盖有效核销或追溯，退税全额 | `amount` | 必填 | — |
| `included_cny` | 纳入分位按原汇率折合的人民币 | `amount` | 必填 | 触发器计算 |
| `included_ranges` | 本版选中的原流水分位区间 | `int8multirange` | 必填 | 触发器计算 |
| `selection_reason` | 本版对该份额的选择依据 | `required_text` | 必填 | — |
| `basis` | 此份额在保存时的单号、业务日、对方、汇率、分配与核销依据、凭证版本引用 | `jsonb` | 必填 | — |

- `FOREIGN KEY (settlement_id) REFERENCES settlement(id)`
- `FOREIGN KEY (share_id) REFERENCES cash_share(id)`
- `PRIMARY KEY (settlement_id, share_id)`

## settlement_adjustment

**只计入本版的独立核算调整**　独立核算增减项，已作为资金扣过的售后款不得再录入，不写资金表

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `settlement_id` | 结算版本 | `uuid` | 必填 | — |
| `reason` | 原因 | `required_text` | 必填 | — |
| `delta_cny` | 本次人民币增减额 | `signed_amount` | 必填 | — |

- `FOREIGN KEY (settlement_id) REFERENCES settlement(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (id, settlement_id)`

## attachment

**私有存储文件元数据**　文件保存在私有存储，键不可复用。此表仅存元数据，无公开链接

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `storage_key` | 私有存储键 | `required_text` | 必填 | — |
| `original_name` | 原文件名 | `required_text` | 必填 | — |
| `mime_type` | 文件类型 | `required_text` | 必填 | — |
| `byte_size` | 字节数 | `bigint` | 必填 | — |
| `sha256_hex` | 文件摘要 | `text` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `state` | 处理状态 | `text` | 必填 | — |

- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `PRIMARY KEY (id)`
- `UNIQUE (storage_key)`

## attachment_link

**附件用途、引用和解除记录**

| 字段 | 业务含义 | 类型 | 空值要求 | 默认或生成规则 |
| --- | --- | --- | --- | --- |
| `id` | 稳定标识 | `uuid` | 必填 | `gen_random_uuid()` |
| `attachment_id` | 文件 | `uuid` | 必填 | — |
| `document_id` | 单据 | `uuid` | 可空 | — |
| `party_id` | 往来单位 | `uuid` | 可空 | — |
| `approval_id` | 审批事件 | `uuid` | 可空 | — |
| `adjustment_id` | 结算调整 | `uuid` | 可空 | — |
| `account_id` | 对方收款账户 | `uuid` | 可空 | — |
| `purpose` | 用途 | `text` | 必填 | — |
| `created_by` | 创建人 | `uuid` | 必填 | — |
| `created_at` | 创建时间 | `timestamp with time zone` | 必填 | `now()` |
| `removed_by` | 解除人 | `uuid` | 可空 | — |
| `removed_at` | 解除时间 | `timestamp with time zone` | 可空 | — |
| `removal_reason` | 解除原因 | `required_text` | 可空 | — |
| `request_scope` | 付款申请附件上传时的收款方、采购及销售 ID，供复核当时来源的访问权 | `jsonb` | 可空 | — |

- `FOREIGN KEY (account_id, party_id) REFERENCES party_account(id, party_id)`
- `FOREIGN KEY (adjustment_id, document_id) REFERENCES settlement_adjustment(id, settlement_id)`
- `FOREIGN KEY (approval_id, document_id) REFERENCES approval_event(id, document_id)`
- `FOREIGN KEY (attachment_id) REFERENCES attachment(id)`
- `FOREIGN KEY (created_by) REFERENCES app_user(id)`
- `FOREIGN KEY (document_id) REFERENCES document(id)`
- `FOREIGN KEY (party_id) REFERENCES party(id)`
- `FOREIGN KEY (removed_by) REFERENCES app_user(id)`
- `PRIMARY KEY (id)`

## v_request_line

**付款申请明细的当前订单归属**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `id` | 稳定标识 | `uuid` |
| `request_id` | 付款申请 | `uuid` |
| `line_no` | 行号 | `integer` |
| `nature` | 收付性质 | `text` |
| `sale_id` | 销售订单 | `uuid` |
| `purchase_id` | 采购合同 | `uuid` |
| `line_amount` | 明细原币金额 | `amount` |
| `notes` | 备注 | `text` |
| `effective_sale_id` | 当前归属订单 | `uuid` |

## v_recent_payee

**每人对每个单位的最近使用时间**　服务端先按当前人和可见单位过滤，再按 used_at DESC,payee_id 排序取最近 5 家

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `user_id` | 人员 | `uuid` |
| `payee_id` | 收款方 | `uuid` |
| `used_at` | 有效申请最近提交时间 | `timestamp with time zone` |

## v_shipment_value

**出运行原币货值及人民币折算**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `id` | 稳定标识 | `uuid` |
| `shipment_id` | 出运批次 | `uuid` |
| `sale_id` | 销售订单 | `uuid` |
| `currency` | 原币币种 | `currency_code` |
| `line_amount` | 明细原币金额 | `amount` |
| `line_cny` | 本行人民币货值 | `numeric` |

## v_receivable_due

**已确认的应收和调整**　已确认订单行含调整后的应收额。尚未扣除客户核销，绝不扣减付款关联

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `id` | 稳定标识 | `uuid` |
| `receivable_id` | 结汇单 | `uuid` |
| `sale_id` | 销售订单 | `uuid` |
| `customer_id` | 客户 | `uuid` |
| `currency` | 原币币种 | `currency_code` |
| `due_amount` | 应收原币 | `numeric` |
| `due_cny` | 应收人民币 | `numeric` |

## v_company_cash

**每笔公司实际收入与支出**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `entry_id` | 资金流水 | `uuid` |
| `biz_date` | 业务日期 | `date` |
| `kind` | 类别 | `text` |
| `currency` | 原币币种 | `currency_code` |
| `principal` | 原币本金 | `amount` |
| `fee` | 原币手续费 | `amount` |
| `income_cny` | 公司收入人民币 | `numeric` |
| `expense_cny` | 公司支出人民币 | `numeric` |
| `fee_cny` | 人民币手续费 | `amount` |

## v_order_cash

**计入各订单的有效资金份额**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `share_id` | 资金份额 | `uuid` |
| `entry_id` | 资金流水 | `uuid` |
| `sale_id` | 销售订单 | `uuid` |
| `nature` | 收付性质 | `text` |
| `currency` | 原币币种 | `currency_code` |
| `share_amount` | 原币份额 | `amount` |
| `share_cny` | 份额折合人民币 | `amount` |

## v_purchase_balance

**采购合同原币金额与已付差额**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `purchase_id` | 采购合同 | `uuid` |
| `sale_id` | 销售订单 | `uuid` |
| `currency` | 原币币种 | `currency_code` |
| `contract_amount` | 合同或商品原币金额 | `amount` |
| `paid_amount` | 原币已付 | `numeric` |
| `difference` | 合同原币差额 | `numeric` |

## v_payment_line_balance

**申请获批明细的已付、待付及已关闭余额**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `request_id` | 付款申请 | `uuid` |
| `line_id` | 申请明细 | `uuid` |
| `line_amount` | 明细原币金额 | `amount` |
| `paid_amount` | 原币已付 | `numeric` |
| `payable_amount` | 申请原币待付 | `numeric` |
| `closed_amount` | 关闭申请后不再允许支付的原币金额 | `numeric` |

## v_receivable_balance

**每条应收的已核销和未核销**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `id` | 稳定标识 | `uuid` |
| `receivable_id` | 结汇单 | `uuid` |
| `sale_id` | 销售订单 | `uuid` |
| `customer_id` | 客户 | `uuid` |
| `currency` | 原币币种 | `currency_code` |
| `due_amount` | 应收原币 | `numeric` |
| `due_cny` | 应收人民币 | `numeric` |
| `written_off` | 已核销原币 | `numeric` |
| `outstanding_amount` | 未核销原币 | `numeric` |

## v_order_totals

**订单累计收支与最近结算时效**

| 输出 | 业务含义 | 类型 |
| --- | --- | --- |
| `sale_id` | 销售订单 | `uuid` |
| `sale_status` | 销售单状态 | `text` |
| `contract_cny` | 已生效合同折合人民币，未获批为零 | `numeric` |
| `received_cny` | 本单实收人民币 | `numeric` |
| `refund_cny` | 实际退税人民币 | `numeric` |
| `goods_cny` | 已付货款人民币 | `numeric` |
| `direct_cny` | 已付直接费用人民币 | `numeric` |
| `cash_difference_cny` | 本单收支差额人民币 | `numeric` |
| `latest_settlement_id` | 最新已封存结算 | `uuid` |
| `result_cny` | 本版结算人民币 | `signed_amount` |
| `needs_review` | 结算是否需复核 | `boolean` |
