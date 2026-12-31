# TradeFinance 正式版数据库设计 v1

**F3.3 付款申请 · 单公司、多人协作 · PostgreSQL 16**

这份设计覆盖从销售、采购、出运、结汇到收付款、出口结算的业务。[版本 0001](../../../database/migrations/0001/) 是七份 SQL 的唯一执行来源，建立 36 张业务和支撑表、10 个视图。[版本 0002](../../../database/migrations/0002/accounts.sql) 新增 3 张登录表和 1 个人员视图，收回对身份及岗位的直接写权限。[版本 0003](../../../database/migrations/0003/permissions.sql) 新增个人例外、授权版本及 3 个权限视图，按操作限定单笔授权。[版本 0004](../../../database/migrations/0004/parties.sql) 复用往来与账户表，扩展分类和银行权限。[版本 0005](../../../database/migrations/0005/attachments.sql) 接入附件权限和关联前的可用状态检查。[版本 0006](../../../database/migrations/0006/sales.sql) 增加销售流程和毛利权限，保护按审批事件留存的原件关联。[版本 0007](../../../database/migrations/0007/purchases.sql) 增加采购合同、审批、更正和原件权限。[版本 0008](../../../database/migrations/0008/) 新增付款申请授权、临时账户密文、审批待用件和换户关联。正式版从空账启用。见[安装、升级与回退](#operations)及[隔离验收](#verification)。

[字段字典](dictionary.md) · [出运与结汇](30_shipping.md) · [资金与核销](40_cash.md) · [现行业务口径](../../business-model.md)

## 1. 看一笔采购款怎么走

一份 3,000 元采购合同暂时没有销售订单。申请获批后，财务新付 1,000 元并付手续费 5 元，另有 2,000 元已在银行支付并登记。之后找到对应销售订单。

| 操作完成后 | 申请剩余额度 | 公司累计支出 | 本订单已付货款 |
| --- | ---: | ---: | ---: |
| 申请获批 | 3,000 | 0 | 0 |
| 新付 1,000，另付手续费 5 | 2,000 | 1,005 | 0 |
| 查到另一笔已登记的 2,000，尚未匹配申请 | 2,000 | 3,005 | 0 |
| 把 2,000 关联到申请 | 0 | 3,005 | 0 |
| 采购后补关联销售订单 | 0 | 3,005 | 3,000 |

这笔钱有三个查询入口。公司收支看实际流水，付款进度看获批明细和匹配，订单成本看有效归属。合同未付和申请待付可能指向同一笔支出，分开呈现。手续费留在公司层。[对应验收](tests/payments.sql)

```mermaid
flowchart TD
  S[销售订单] -->|允许后补关联| P[采购合同]
  P -->|货款| L[付款申请明细]
  S -->|直接费用| L
  A[付款申请] --> L
  E[实际流水] -->|只统计一次| C[公司收支]
  E -->|可以分批分配| H[资金份额]
  H -->|实付匹配| L
  H -->|销售或采购归属| O[订单收支]
  O -->|人工提取和封存| V[出口结算版本]
  S -->|分批交付| D[出运行]
  D -->|多批合并| R[结汇订单行]
  S -->|也可整份合同确认| R
  H -->|收款核销或付款追溯| R
```

## 2. 日常操作如何落库

| 经办人遇到的情况 | 数据和操作约定 |
| --- | --- |
| 附件需要拖入、粘贴、多选 | 三个入口共用一次上传流程。文件进私有存储，附件表记录原名、大小、类型、摘要和存储键。审核通过后绑定单据。替换时新增文件，旧凭证保留。微信拖入能否取得文件要在目标电脑实测。 |
| 付款时收款方太多 | 选采购合同后优先带出供应商供核对，不能静默切换已选账户。无合同时，先按权限过滤，按当前人最近提交的待审或已批申请，展示最近使用的 5 家和同类业务候选，去重。名称、简称、编码及供货类别按需查询，首屏最多 20 条，后续按游标翻页。允许手填，不能按相似名称自动合并。 |
| 供货品类会变 | 类别由业务人员维护，一个供应商可选多个类别。停用后新单不再推荐，历史保留。货款优先供应商，运费可优先货代。推荐只影响排序。 |
| 同一单位有对公、个人多个账号 | 每个单位至多一个有效默认账户。更换账号新增记录，旧行停用。申请和实付保留所选账户及脱敏快照。停用后再办实付须复核。供应商证照、银行资料、授权书可分开关联。 |
| 采购和付款希望从编号看出订单 | 单一订单示例为 CG-XS001-01、FK-XS001-01。未定订单、跨订单或含未归属项目用独立序号。实际付款始终使用 ZF 独立号。后绑不改旧编号。业务单号允许按权限纠错，UUID 和行 ID 保持不变。 |
| 审批意见和付款凭证容易混淆 | 审批轮次保存意见和当时依据，文件按审批事件绑定。实付凭证按实际流水绑定。支持分次实付和关联既有付款。 |
| 先收到定金，客户或订单还不确定 | 保存水单原文、项目线索及待认领原因，立即计入公司实收。认领客户和分配订单后再计入该订单。结汇确认后核销，不能再新增一笔到账。 |
| 认领或分配错误 | 先撤销核销和匹配，再撤销错误分配。客户未知时可退回待认领，保留水单原文、原客户、原因和操作人，公司实收不变。合同草稿可改，已批合同换客须核对依赖，不能直接把旧订单移到新客户。 |
| 误录作废 | 校验下游关系时只考虑仍有效的单据。按申请、采购、销售逆序作废，原单可查，已作废来源不得再引用。 |
| 真实流水登记错误 | 原单留存并关联独立编号的同类后继单，在同一事务内完成更正。例如实收 100 误登 110，更正成功后实收为 100，新单失败则仍为 110。 |
| 一笔实付匹配多行 | 2,000 元分付两行时，先拆为 800 和 1,200 两份，各自全额匹配一行。只追溯 800 时能定位到该行，公司只计一笔支出。 |
| 希望提前看订单毛利 | 暂用本次预计人民币收入减预计采购和直接费用。缺任一项显示未估算，明确为零才按零计算。每版独立保存输入及理由。实际退税按到账记录。试算和理论退税不进入公司收支或已封存结果。 |

[收款方查询](../../../server/payees.py)使用 `v_recent_payee` 和档案、类别表。向 `POST /api/payees/search` 提供 `query`、`scene`（`goods`、`freight` 或空串）、`purchase`（采购合同 ID 或空串）和 `cursor`。可见且可选择的单位中，指定合同供应商排首位，其后为本人最近使用、同类推荐和其他单位。每家只出现一次，`source` 标明来源。采购合同没有负责人，引用权只按单笔或全公司授予，合同须未作废。未获准引用或无权选择合同供应商时拒绝请求。用 `GET /api/payees/<单位 ID>/accounts` 单独核对有效账户摘要，默认标记不改变已选账户。

收款方与档案查询（`POST /api/parties/search`）的首屏 `cursor` 传空串，翻页时原样传回上页的 `next`。切换筛选条件须从首屏重查。每页重新校验当前权限。若游标与人员、条件或上一页末条的排序依据及位置不符，或末条已不在结果中，接口返回 409，客户端清空游标从首屏重查。查询不保存整份列表快照。

[银行账号服务](../../../server/bank.py)使用 [AES-GCM](https://cryptography.io/en/latest/hazmat/primitives/aead/#cryptography.hazmat.primitives.ciphers.aead.AESGCM)，每次加密生成 12 字节随机数，并绑定单位和账户 ID。数据库保留密文、密钥标识与尾号。[密钥单独备份](../../../README.md#往来档案与收款账户)。单位资料及账户修改共用 `party.revision`，换号时停用旧记录、新增账户、更新版本、审计和请求去重同事务提交。

当前索引覆盖档案编码、分类、常用列表与关联键。任意位置模糊匹配须用接近实际规模的隔离数据测试，按查询计划决定是否增加全文或三元组索引。

换户、更正和例外采购等决策见 [F0 审查原文](https://github.com/tianpeiyan/TradeFinance/blob/e317fb6e1d26e0f0c4ba8ccdc4ed47d22d59a811/docs/database/v1/review.md)和[回归用例](tests/review.sql)。[登录与人员管理](../../../README.md#正式版登录与人员管理)已接入服务，[权限配置、客户与销售草稿](../../../README.md#权限与销售草稿)已接入。F2.3 接入往来档案搜索及银行资料权限。F2.4 接入[私有附件与授权下载](../../../README.md#私有附件)。F3.1 接入[销售审批、错单更正和预计毛利](../../../README.md#sales)。F3.2 接入[采购合同](../../../server/purchases.py)、[原件审批和补关联](../../../server/purchase_flow.py)。F3.3 接入[付款申请](../../../server/payments.py)、[重复申请核对](../../../server/payment_risk.py)和[换户重审](../../../server/payment_flow.py)。实际收付款、流水更正和实付凭证的服务入口待后续验收。F4 验收认领、重分配和核销联动。F5 验收历史结算和数据库、附件联合恢复。

## 3. 数据分层与脚本顺序

| 顺序 | 解决的问题 | 主要对象 |
| --- | --- | --- |
| [10_core.sql](../../../database/migrations/0001/10_core.sql) | 谁能办、单据属于谁、发生过什么 | 真实人员与角色、档案及账户、单据、授权、审批、请求去重、审计 |
| [20_trade.sql](../../../database/migrations/0001/20_trade.sql) | 预计收入、采购与支出申请 | 销售及商品、预计毛利、采购、申请与明细、取号、最近使用 |
| [30_shipping.sql](../../../database/migrations/0001/30_shipping.sql) | 出了多少、确认应收多少 | 出运及行、结汇及订单行、来源版本、应收调整 |
| [40_cash.sql](../../../database/migrations/0001/40_cash.sql) | 实际发生多少、钱归谁 | 流水、份额、实付匹配、核销与追溯、余额和公司收支视图 |
| [50_settlement.sql](../../../database/migrations/0001/50_settlement.sql) | 当时按什么范围结算 | 结算版本、来源、调整、私有文件及其引用、订单汇总 |
| [55_changes.sql](../../../database/migrations/0001/55_changes.sql) | 什么时候要重新核对 | 已提交合同保护、受控更正、财务版本更新 |
| [60_integrity.sql](../../../database/migrations/0001/60_integrity.sql) | 跨模块约束 | 单据完整性、审批状态、作废限制、外键索引和运行权限 |
| [0002/accounts.sql](../../../database/migrations/0002/accounts.sql) | 登录与在用人员 | 本地凭据、会话、尝试次数、当前岗位、人员变更及审计 |
| [0003/permissions.sql](../../../database/migrations/0003/permissions.sql) | 权限与可见范围 | 操作白名单、岗位与个人设置、单笔授权、冲突检查、改岗收回和审计 |
| [0004/parties.sql](../../../database/migrations/0004/parties.sql) | 往来档案与收款账户 | 单位和采购引用授权、类别解除与停用、负责人变更后刷新访问范围 |
| [0005/attachments.sql](../../../database/migrations/0005/attachments.sql) | 私有附件 | 单位证照、银行资料及授权书、销售合同分别授权，限制关联并保留历史 |
| [0006/sales.sql](../../../database/migrations/0006/sales.sql) | 销售审批 | 追加销售、错单与毛利操作，不预授员工。每轮提交以 `purpose=approval` 另建原件关联，后续替换只解除 `contract` 关联 |
| [0007/purchases.sql](../../../database/migrations/0007/purchases.sql) | 采购审批 | 单笔或全公司授权，未授予员工默认权限。保留原供应商推荐与销售交期查询的范围 |
| [0008/permissions.sql](../../../database/migrations/0008/permissions.sql) | 付款权限 | 新建按操作开通，其余按单笔申请或全公司授权。审批、关闭、作废、完整账号和文件操作各自独立 |
| [0008/payments.sql](../../../database/migrations/0008/payments.sql) | 付款依据 | 密文、换户关联、审批待用件只允许追加。按当前授权过滤整笔申请、旧轮次和附件 |

所有单据用 `document.id` 关联同一身份的业务表。客户、订单、申请、银行流水和文件均不以名称或可改的业务编号作为关联键。合同、申请、实收付和结算金额各有独立口径。工作台和看板使用查询结果，避免另存多套可编辑总额。

- **审批**　销售、采购、付款申请按草稿、提交、批准或驳回流转，待审可撤回，重提新增轮次。提交与审批校验版本。采购提交须有有效合同附件，已知销售未获批时提前采购需留依据。付款进度由申请行的已匹配金额计算。原账户停用时，授权人可注明原因关闭整张申请余款，按新账户另提申请。原审批保留，已付、待付和已关闭分别列示。原付款更正后释放的额度仍保持关闭。
- **出运和应收**　同一销售按整份合同确认，或按选定出运行分批确认。二者互斥。出运合并及结汇合并要求同客户、同币种。按订单行确认调整。收款核销受可分配额和未核销额双重限制。
- **精度**　原币本金、手续费和人民币金额精确到分，超过两位小数拒绝写入。数量与正汇率至多六位小数。人民币汇率为 1。每笔资金按原汇率保存，拆分按分位区间计算尾差，撤销一份不改其他份额。
- **采购**　采购合同没有负责人，服务按采购 ID 检查单笔授权，另查供应商与销售范围。每轮提交固定当时的合同、供应商和有效原件。批准前重新核对原件、单据和销售状态，提前采购只接受老板明确选择并留因。旧轮次按当时关联的供应商和销售复核访问权限。换销售时保持采购原币、金额和定金，已存草稿换币后须按新值核对。
- **付款可见范围**　跨单申请须能查看每份关联采购、供应商、销售和收款方。申请号内含原销售号时，改来源后还须保有该销售的查看权。金额单独判断，办理货款须能看采购金额，在册账户摘要须能选择收款方。查看完整账号须单独获权，在册账户还要该单位的完整账号权。手填账号绑定申请及本次账户 ID 加密，按单保留旧密文版本，备份恢复以同一密钥校验。账户快照只存标识、类型、户名、银行和尾号。
- **付款附件**　申请当前件以 `application` 关联。提交时固定一组独立的 `approval` 关联，换件保留历史。审批说明或水单先登记为 `pending`，无可下载链接。24 小时内只允许原审批人将本单本版本的待用件随批准或驳回转为 `ready`，绑定对应决定。撤回或决定时未采用件转为 `expired`，不能跨轮复用。过期暂存件由获授权的运维人员在核对过期状态、无任何链接及备份后离线清理。历史文件和审批记录按原关联及当前权限复查。
- **补关联**　老板只能将未关联的已批采购补到一张已批销售。服务在事务内锁定采购、关联申请和付款份额、目标销售，复核预览中的两端版本、销售财务版本和已付、待付影响。写入 `purchase_contract.sale_id`、关联人、时间和原因，推进单据版本并记录审计。`v_request_line.effective_sale_id` 和 `v_order_cash` 通过采购取得当前归属，手续费留在公司支出。更换草稿来源时，服务补记原销售的财务版本，数据库触发器推进新销售的财务版本。
- **核算**　本单收支差额＝有效实收＋实际退税－已付货款－已付直接费用。间接费用、手续费及未归单资金只在公司层。提前采购须有审批依据。销售未批时可展示提前采购实付，合同生效额为零。销售获批后才允许直接归单、正式出运、确认应收和封存。部分结算按原币金额选择到分，已核销收款、已追溯付款和实际退税强制纳入，见[分位与更正](40_cash.md)。独立调整只影响本版。历史结算的金额、凭证、对方、核算范围和当时待办均以封存快照为准。
- **本版边界**　按一家公司一个账套设计。每份采购和每笔退税最多对应一张销售订单。付款申请可以跨订单。跨币核销、多公司共库、一份采购跨多单、报关模板等留待实际业务验证。估算口径是管理试算，正式使用前由业务负责人核定。

## 4. 服务端必须实现的写入约定

数据库负责类型、外键、唯一性、跨行余额、状态和关键不可变性。数据库不会自动识别当前网页用户。后端必须逐项落实以下约定，验收通过后再开放对应操作。

1. **真实授权。** 从已验证的登录主体得到操作者。按权限动作和本人、明确授权、全公司范围判断。组合单据校验所有来源。列表、搜索、最近使用、汇总、导出、附件下载和银行信息解密都执行相同范围限制。缺权限即拒绝。迁移账号与运行账号分开，运行账号无建表、改表、任意清表权限。首次管理员由独立的一次性配置建立。
2. **一次操作一个事务。** 用操作者、命令和请求键在 `request_dedup` 登记，摘要相同返回已有结果，摘要不同拒绝。锁定相关单据与旧、新订单，按稳定 ID 顺序获取同类资源锁，核对期望版本再执行。取号、业务写入、版本推进、审计与请求结果同事务完成。任何一项失败整笔回滚。使用 READ COMMITTED 和行锁，死锁或序列化冲突整笔有限重试，余额不足直接提示重新核对。
3. **更正留痕。** 改单号用 `document.renumber`，原值含 revision、number，新值含 number。改已批合同金额或定金用 `contract.correct`，原值含 revision，前后均含 contract_amount、deposit_basis、deposit_value。更正已认领客户用 `receipt.reclaim`，记录原版本和前后 party_id。先校验权限，再由服务在同一事务写入带原因的审计和业务变更。撤销认领用 `receipt.unclaim`，释放原单全部有效分配后退回待认领。原始本金、汇率、手续费不直接覆盖，登记错误按[替代单流程](40_cash.md)处理。真实退款另议。
4. **版本及快照。** 编辑明细时同步推进父单 revision。份额、认领、匹配、核销、补绑、已确认应收调整等由数据库推进订单 finance_revision。单号、附件、审批、出运或结汇待办等改变提取内容时，服务须补齐其余受影响订单的版本更新。保存时锁定销售，按预览版本复查，写全来源、调整及当时可读快照，再封存。只允许连续追加新版。快照按版本定义字段和脱敏白名单，服务需校验完整性。
5. **文件与账户。** 使用受控存储，附件待检查、可用、隔离或失效。上传校验类型、内容、大小和摘要，业务关联只允许可用文件。解除关联保留原因，历史证据继续可查。文件未绑定或事务失败时回收孤立对象。对方账号由服务加密，密钥独立保管。本方账户字段使用稳定内部标识。日志、普通快照和审计中不写明文账号、文件内容或密钥。

<a id="operations"></a>
## 5. 安装、检查与回退

[迁移入口](../../../database/manage.py)沿用验收已用的 Python 和 psycopg 3，直接发送 PostgreSQL SQL，保留函数体、延迟触发器和多语句事务。迁移文件只放在 [database/migrations](../../../database/migrations/)。版本目录按顺序追加。每版 SHA-256 依次包含各文件名、零字节、原始文件内容、零字节，顺序和摘要固定在 `VERSIONS`。发布过的版本不得修改。升级只追加新目录、清单项及对应验收，启动时核对关键唯一索引、触发器、视图及运行权限。数量仅描述相应版本。

正式数据库发布物只取 `database/`，不得携带试用应用、测试、备份或虚拟环境。使用 PostgreSQL 16 UTF8 和 Python 3.9+。以下为 Bash 命令，示例使用隔离预发布库。设置 `PGHOST`、`PGPORT`、`PGPASSFILE`、`DBA`，分别指定单一服务器或私有套接字目录、端口、仓库外权限 0600 的凭据文件及建库管理员。远程连接使用可验证的服务器名称、可信根证书和 `PGSSLMODE=verify-full`。按步骤分开执行，运行环境只提供运行角色凭据。

```bash
set -eu
umask 077
: "${PGHOST:?}" "${PGPORT:?}" "${PGPASSFILE:?}" "${DBA:?}"
unset PGHOSTADDR PGSERVICE
export PGHOST PGPORT PGPASSFILE
case "$PGHOST" in
  /*) export PGSSLMODE=disable ;;  # 仅本机私有 Unix 套接字
  *)  export PGSSLMODE=verify-full ;;
esac
export TF_DB_HOST="$PGHOST" TF_DB_PORT="$PGPORT" TF_DB_ENV=staging TF_DB_NAME=tf_stage_finance
python3 -m venv "$HOME/.venvs/tf-db"
. "$HOME/.venvs/tf-db/bin/activate"
python -m pip install -r database/requirements.txt
python database/manage.py release

# 集群管理员首次创建两个独立角色，交互设置密码，之后按环境分开保管。
createuser -U "$DBA" -P --no-superuser --no-createdb --no-createrole tf_migrator
createuser -U "$DBA" -P --no-superuser --no-createdb --no-createrole tf_runtime

# 新库由独立管理员持有。每库只执行一次，恢复目标也做这一步。
provision_db() {
  createdb -U "$DBA" -T template0 -E UTF8 "$1"
  psql -X -U "$DBA" -d "$1" -v environment="$TF_DB_ENV" -f database/provision.sql
}
provision_db "$TF_DB_NAME"

# 空库安装和后续升级同一命令。应用启动前用运行账号检查。
python database/manage.py migrate
python database/manage.py check
```

- `tf_control.target` 由建库管理员写入，环境与库名成对校验。生产、预发布、验收分别为 `production / tf_prod_*`、`staging / tf_stage_*`、`ci / tf_ci_*`，后缀用小写字母、数字及下划线。连接配置缺失、环境不符、版本或摘要不符、运行权限过宽、正式目录混入额外文件时拒绝继续。启动入口 `check` 额外拒绝验收库。`verify` 只读核查，可用于隔离验收，不作为正式启动入口。
- `tf_migrator` 取得事务级互斥锁后复查历史，顺序执行缺少的版本，连同 `tf_release.history` 一次提交。锁等待上限 30 秒。重复执行应为 `applied=0`。两张运维表不计入 `tf` 的 41 张表和 14 个视图。初始化只预置老板、财务、采购和业务员，不建人员或业务记录。
- `tf_runtime` 无建库、建表、临时表、清表和改历史的权限。计数器、同笔更正、人员与权限管理只开放固定搜索路径的受控函数。登录服务使用共享事务锁核验会话，人员变更在排他事务锁内复查岗位和人员版本，变更与审计一同提交。保存授权时共用同一把锁，复查当前老板会话和全局权限版本。服务按每次请求的身份用 `permits` 过滤负责人和单笔授权，数据库运行账号仅供服务使用。触发器按调用角色校验原行、金额、封存与引用。权限分层不代替服务的身份验证、授权和幂等。示例 JSON 只证明数据库约束，正式快照必须由服务按版本白名单生成，普通快照、日志与审计不保存完整账号。

### 备份、恢复与失败处理

升级前先停止业务写入并等在途事务结束。用迁移角色备份业务与版本，备份目录须在仓库外，限制访问并按运维要求加密保管。恢复使用与备份版本一致的发布物和同名角色。环境标记由目标管理员重新建立，禁止从源库覆盖。以下命令沿用上面的环境和函数，`BACKUP_DIR` 指向受保护的目录。核查只输出数量与汇总。备份含密码哈希，须和生产库同等保护。排除会话行，另库恢复后重新登录。切换前核对备份之后的人员停用、岗位、权限及密码变更，确认没有恢复已收回的访问权。

```bash
: "${BACKUP_DIR:?}"
work=$(mktemp -d "$BACKUP_DIR/tf.XXXXXXXX")
check_totals() {
  psql -X -v ON_ERROR_STOP=1 -At -U tf_runtime -d "$1" <<'SQL'
SELECT format('SELECT %L, count(*) FROM tf.%I',tablename,tablename)
  FROM pg_tables WHERE schemaname='tf' AND tablename<>'login_session' ORDER BY tablename \gexec
SELECT kind,currency,sum(principal),sum(income_cny),sum(expense_cny)
  FROM tf.v_company_cash GROUP BY kind,currency ORDER BY kind,currency;
SELECT version_no,count(*),sum(result_cny),sum(adjustment_cny)
  FROM tf.settlement WHERE sealed_at IS NOT NULL GROUP BY version_no ORDER BY version_no;
SELECT x.currency,count(*),sum(x.original_amount),sum(x.amount_cny),sum(x.included_amount),sum(x.included_cny)
  FROM tf.settlement_source x JOIN tf.settlement v ON v.id=x.settlement_id
  JOIN tf.cash_share h ON h.id=x.share_id JOIN tf.cash_entry e ON e.id=h.entry_id
  WHERE v.sealed_at IS NOT NULL GROUP BY x.currency ORDER BY x.currency;
SQL
}
check_totals "$TF_DB_NAME" > "$work/before"
pg_dump -U tf_migrator -d "$TF_DB_NAME" -Fc -n tf -n tf_release --exclude-table-data=tf.login_session -f "$work/db.dump"

# 另建空库，不在原库清表或覆盖。恢复前不对目标库执行 migrate。
target=tf_stage_recovery
provision_db "$target"
pg_restore -U tf_migrator -d "$target" --no-owner --exit-on-error --single-transaction "$work/db.dump"
TF_DB_NAME="$target" python database/manage.py check
check_totals "$target" > "$work/after"
diff -u "$work/before" "$work/after"
```

迁移、备份、权限或启动核查失败时保持停写。事务中断后先用旧发布物核查旧库，断连导致结果未知时先查 `tf_release.history`。确认未提交再修正失败原因重跑。禁止通过删版本、改摘要或加载试用数据绕过检查。迁移已提交但验收失败时，保留原库，用上述命令恢复升级前备份，核对实际业务行、金额、封存、权限和版本。确认停写期间无新增业务并经负责人批准后，使用旧发布物和恢复库配置重新运行 `check`，通过后再恢复写入。若已有新增写入，先保全两边数据、逐笔对账并单独制定恢复方案。

**含附件的恢复。** 从 0005 起，数据库、原件和单独保管的银行账号密钥必须来自同一停写点。先配置[私有目录](../../../README.md#私有附件)与密钥文件。停写、排空请求后，用有权访问原件的账号在上述 `pg_dump` 同一窗口执行以下备份。核对结果及备份目录要与数据库备份一同保护。密钥由专用保管流程另行备份，禁止放入附件或数据库备份目录。

```bash
python -B -m server verify-files
cp -Rp "$TF_ATTACHMENT_DIR" "$work/originals"
```

在隔离环境按上文恢复至另一库，选用从未存在的新路径，禁止与原服务共享目录。恢复账号所建目录和原件应由隔离服务账号持有。下例沿用上文的 `target` 和 `work`，由该服务账号执行，`TF_BANK_KEY_FILE` 指向单独恢复的密钥。核对命令需服务依赖和运行角色凭据。

```bash
restored=$(mktemp -d /path/to/private/recovery.XXXXXXXX)
cp -Rp "$work/originals" "$restored/originals"
TF_DB_NAME="$target" TF_ATTACHMENT_DIR="$restored/originals" python -B -m server verify-files
```

核查覆盖所有可用或曾绑定的原件，逐份比对大小与 SHA-256，逐户核对银行密钥和密文。缺件、内容不符或账户解密失败须保持停写并重新核对备份。在隔离服务重新登录，用老板和受限员工抽查当前、历史下载、关联用途、原账户及撤权，确认旧会话不能恢复。F5 仍须在目标环境完整演练。

服务只在完整校验后写入 `ready` 文件并在同一事务绑定。关联替换或解除只记录操作者、时间与原因，禁止覆盖原件。授权检查匹配目标、用途、账户、关联 ID 和当前或历史状态。销售、采购草稿附件变更均同步推进单据版本和关联销售的财务版本。上传期间的 `.upload-*` 暂存文件和明确失败的新原件随请求清理。进程异常或提交结果未知时，核查命令报告目录中尚待核对的额外项数。须停写后核对数据库全部 `attachment.storage_key`、历史及备份，确认从未绑定才可清理。禁止按当前有效关联清理文件。

<a id="verification"></a>
## 6. 隔离复验

在仓库根目录使用非 root 账号，准备上述 Python 依赖，将 PostgreSQL 16 的 `bin` 放在 PATH 最前。[独立 CI](../../../.github/workflows/database.yml)在 PR 使用目标分支提交，主分支需要重验时使用推送前的提交。以下命令从已核实的本地基线导出数据库发布物，仅在临时集群内升级。省略 `TF_BASE_DATABASE` 会跳过基线升级，不算完整验证。

```bash
base=$(git rev-parse origin/main)
prior=$(mktemp -d)
git archive "$base" database | tar -x -C "$prior"
TF_BASE_DATABASE="$prior/database" python -u docs/database/v1/tests/accept.py
```

[验收入口](tests/accept.py)清除外部连接配置，启动仅监听私有临时套接字的集群。结束后停止并回收集群和备份。建库账号只做准备、故障注入与核查，业务使用独立的受限连接。禁止对现有库单独加载测试脚本。

| 检查 | 实际断言 |
| --- | --- |
| 迁移和发布 | 首个视图处强制失败，结构和版本一起回滚。两个迁移进程真实争锁，只有一个应用。重复执行、空账、缺配置、错环境、版本或校验和错误、混入测试文件 |
| 旧版升级 | 按基线建库，写入合成收款 1,250.50 元。从 0001 升级时先中断并核对原授权和结构，再升级核对原岗位、人员、权限、审计和收款。从 0002 升级时验证中断回滚，旧单笔授权保留为 `legacy`，不推断允许的动作。从 0004 升级时中断并核对附件权限与触发器回滚。比对新装与升级的字段并重复执行 |
| 原四组事务 | [出运及确认](tests/shipping.sql)、[认领和核销](tests/receipts.sql)、[付款及结算](tests/payments.sql)、[业务复核](tests/review.sql)各自回滚 |
| [历史付款](tests/correction.sql) | 按申请实付及先登记后匹配，分别覆盖仅停用、仅关闭及并存。核对原行、旧凭证、关闭快照、历史结算、重申与整笔回滚 |
| [并发](tests/concurrency.py) | 两笔 70 匹配 100，已付 70、余额 30、公司支出 140。并行取号不重复。关闭先成功后匹配失败，关闭 30、待付 0 |
| [结算与恢复](tests/settlement.sql) | 专用库提交 4 版结算、7 条来源和 1 条调整。逐版核对 2,500、2,000、2,200、1,869.84。另库恢复后由迁移账号比对业务表全部行，运行账号复核金额、关联及权限 |

另按[正式版隔离验收](../../../README.md#正式版隔离验收)准备构建和服务依赖。运行 `python -IB scripts/run_acceptance.py acceptance/standalone/service/test_purchases.py` 验证取号、换币、原件和审批、撤权、错单处理及已有付款补关联。[采购服务用例](../../../acceptance/standalone/service/test_purchases.py)在请求回执写入时注入故障，核对整笔回滚，同一请求重试后公司支出保持 3,005 元、订单已付货款 3,000 元。
