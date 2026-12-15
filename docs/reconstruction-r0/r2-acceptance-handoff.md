# R2 开发前独立验收与实施交接

基线：R1 已合并 main `ddd640237b0cf8bc20952ade4aee5345d7dd6e75`（#52，137 集成、85 Chromium，正式双检查通过）。
执行任务 #46。前置 R1 已完成；R3/R4 仍是待复盘的后续阶段。

## 1. R2 目标与边界

- 同客户、同币种销售合同可合并、分批、部分出运；每条来源有独立稳定身份及所属销售。
- 商品数量方式与合同金额方式二选一（同一销售有有效出运后不混计）。保留定制大合同无 SKU、无明细时手填金额和附件的轻量流程。
- 逐订单显示原币已出与剩余，数量方式逐商品显示数量余额。公司层和订单层只统计各自有效份额。新建与更正不能超出余量；失败不消耗 ID、不变更原数据、历史、来源版本或保存状态。
- 继续支持出运更正/作废、来源锁定、草稿过期重核、历史附件；运务补录不改变财务来源。
- R2 不重构结汇多销售模型、收付款核销或结算模型（R3/R4）。旧单订单出运到结汇流程须继续正常；对多销售出运，旧结汇入口必须拒绝/不提供，不能误用整张出运金额。开发候选供内部测试，不提前交老板。
- 不增加库存/SKU、自动成本分摊、单号编码工程。R1 的采购后关联、三要素、付款方式、资金与历史不变量不变。

## 2. 最小可验证接口（公共 session / UI 行为，不指定内部模块）

沿用 UI 与测试共用的 `src/demo-acceptance-adapter.mjs`。现有单销售调用 `createShipment({saleId, amount, ...})`、`updateShipment(... changes: {amount, saleId, ...})` 及单销售读取投影继续可用，供既有简单流程、结汇和历史查询使用；不能让多销售假装成一个 saleId。新增公共接口约定：

| 操作 | 契约 |
| --- | --- |
| 销售商品行 | `getSale(id).items[]` 含稳定 `id`；按原 ID 编辑/重排而非数组下标；新行新 ID |
| 出运保存 | `createShipment({number,date,currency,rate,description,attachments,lines:[{saleId,mode:'quantity',itemId,quantity},{saleId,mode:'amount',amount}]})`；示例两模式仅说明字段，不允许同一销售混用 |
| 更正 | `updateShipment(id,{changes:{lines:[...]},reason,expectedVersion})`；已有行带原 id，增删重排与来源版本约束一致 |
| 出运读取 | `getShipment(id).lines[]` 含 `id,saleId,mode,itemId?,quantity?,amount`；表头 amount/cnyAmount 从行派生。旧出运 scalar 投影保留；未凭据的历史数量不伪造 |
| 订单履约查询 | `getShipmentProgress(saleId)` 返回 `currency,shippedAmount,remainingAmount,items:[{id,shippedQuantity,remainingQuantity}],requiresReview`；原币例外不可比较时 remainingAmount 为 null、requiresReview true |
| 财务查询 | 现有 `getOrderFinancials` 与 `getFinancials` 的 shippedAmount 为 CNY、按本单份额/公司合计；`getSettlementCoverage(saleId)` 旧来源只取该销售份额 |

浏览器验收沿用旧入口及语义：出运管理/订单详情 → 新增出运、出运金额、制单日期、出运附件、交付概述等现有正常操作。多目标新增最小可访问测试接口：来源行 `shipment-source-row`，行内销售订单、登记方式（quantity/amount）、商品明细、本次出运数量/出运金额；添加销售订单；详情行 `shipment-source-detail-row`，订单详情进度 `shipment-progress-shipped` / `shipment-progress-remaining`。名称及 locator 是独立浏览器验收的最小约定，不规定组件、布局或算法。实现若需适配接口，请提出具体理由；验收方独立评审，不得调整金额预期求绿。

## 3. V3 迁移边界

R1 已有 V1→V2 迁移、浏览器本地 key、自动保存与原件恢复。R2 在此基础上做 V2→V3 并能串行读 V1；不能将新行结构保存成 V2 或删除旧 key。保留原件、历史资金/范围、出运历史和应收旧来源、结算快照。新增稳定 ID 必须确定可重复；旧顶层单销售/金额事实保留，允许加入兼容索引和行结构，不改变旧历史值。现行 V3 验收版本定义集中在 `acceptance/fixtures/archive-contract.cjs`，不可由产品输出反推。

**旧版真实例外**：新建业务不允许币种不一致、超合同金额或在未核清例外余额的订单上继续叠加。原 V2 合法记录仍可读、已有草稿按原来源变更规则核对/确认、已确认应收及现金历史保持；旧纠错路径可保留，不将例外扩展给新行。样本通过 R1 冻结版生成、原版回读验证，见 `acceptance/fixtures/r2/README.md`。R2 需要支持这三份固定备份及原 V1 fixtures。

## 4. 已完成的旧测试迁移（在编码前独立提交）

| 文件 | 已知变化 | 保留的验收 |
| --- | --- | --- |
| integration/b2-document-corrections、b2-recovery | 原造数超出合同；调整该场景合同容量，使新建数据合法 | 原更正金额、版本、附件、作废、历史应收、结算失效、恢复断言 |
| integration/shipment-receivables | FX 场景用 USD 销售、USD 出运 | 原 6.7/6.8 汇率、应收 1100/7480、资金不变、防重 |
| integration/s1-shipping、e2e/s1-shipping | 新建不许换成不同合同币种；旧跨币源用真实 V2 历史恢复 | 旧应收 9900 USD / 71280 CNY、旧预览拒绝、来源版本、显式重核、关闭重开、附件；普通同币更正与权限不变 |
| integration/b1-legacy-coverage、delivery31 | V3 可新增身份/来源行，旧快照仍须逐字段相等 | 旧现金、历史、订单版本和恢复记录不删不改；独立 R2 场景另核新行与迁移幂等 |
| integration/demo-recovery、r1-reconstruction；e2e/demo-recovery、s1-cash、b2-receivable-adjustments | 新备份 V3，统一独立版本常量 | 原持久化、金额、恢复错误及数据隔离断言；旧版本依然可读 |

其余既有测试保留；审阅覆盖当前 24 个集成测试文件、29 个 E2E 文件及相关 fixtures，另核对核心源码耦合点。尚未实现的新规则在 R1 产品上失败是预期，不是产品回归通过。原 R1 审计脚本/历史原始日志仍绑定旧提交，不改造历史证据。

## 5. 新增独立验收（不增加单元测试）

- `acceptance/integration/r2-reconstruction.test.mjs`：4 项真实 session 集成流程（T06–T10、T24–T26、T30），固定两次出运 USD7,000/8,000，A/B 原币余额 6,000/2,000 后均 0，公司人民币 105,000，货值和数量守恒、行 ID、负向原子性、尾差、原 V2 例外和迁移恢复。
- `acceptance/e2e/r2-reconstruction.spec.cjs`：真实 Chromium，建立客户/两订单、审批、两次合并分批出运、逐单余额、普通金额方式、超额纠正、导出刷新及新浏览器恢复；公司出运 ¥175,000，未建立结汇/现金时应收、实收、实付均 0。
- 业务金额与验收独立于实现；验收代码在编码之前生成。无需为每个函数编写单元测试；既有有效回归不能删除、降级或跳过。局部必要单元测试由实施方说明收益，不作为阶段交付目标。

## 6. 执行与合并

从本独立验收分支的已确认精确提交创建 R2 产品分支，保留所有验收变更；以最新可信 main 为基础，若 main 只更新独立治理清单则同步该提交。**不要仅从旧 main 开发，或只在临时目录改旧测试。** 产品实现 PR 指向 main，测试预期变更交验收方独立核定；既有精确白名单维护按 R0 implementation §8 处理。不得关闭/绕过门禁。
先运行集成测试，再执行浏览器 E2E，提交确切 SHA、原始日志、关键截图/trace 与备份核对。最终全量正式验收至少 141 个集成 / 86 个 E2E（原 137+4 / 85+1，若发现测试缺口经独立评审增加）；测试失败按业务原因定位，不能为通过修改预期。R3 的验收契约在 R2 真实实现验收后重新校准。

