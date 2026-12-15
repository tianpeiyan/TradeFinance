# R3 开发前独立验收与实施交接

基线：R2 已合并 main `1b5ab2751b6595c6dcbc3feb8d40ad5448130c1b`（#57，141 集成、86 Chromium，正式双门禁通过）。执行 #47，依据 R0 model §6–7、acceptance T10–T19、T24–T26、T29–T32，及 R2 实际来源模型。本文为独立验收先行的实施契约；不代表 R3 已实现。

## 1. 业务目标与范围

- 一张结汇可选同一客户、同一原币的多个出运行（跨出运单、跨销售），按销售分组为一条稳定订单行。每行来源、人工增减调整、原币应收、已核销、剩余分别保存与汇总。新单移除发票号码、结汇方式及自动发票建议；出运自身的发票字段不删，历史结汇原值继续可查、导出，不作为新单必填。
- 每个正货值出运行至多被有效确认一次。草稿不占用；提交/确认时重新核对当前来源，按销售防止整合同确认与出运来源重复。整合同直接确认保留原单销售快捷路径，不新建里程碑引擎。草稿可以选择来源及调整，已经确认的事实只能经明确应收调整、纠错等原规则处理。
- R2 的整单 sourceVersion 不足以表达跨订单部分确认：保存并核对具体来源行及共用财务字段的版本/快照。确认 A 后可更正未确认 B，不得影响 A 的已确认依据；禁止改写已引用行、共享财务字段、或作废仍被引用的出运；只改备注不重算应收。无需指定内部状态机/数据库。
- 同一客户的一笔真实到账可先收定金，再分配订单，之后核销；或一次填写多个销售和多个结汇订单行。核销检查销售、客户、原币、该份资金可用金额和目标行应收余额。手工金额及明确单目标快捷操作保留，不新增自动比例分摊。收款核销与付款关联分开：付款只追溯，不冲减客户债务。多行保存全部成功或全部失败，不重复生成现金。
- 每个结汇订单行独立按确认汇率折人民币，表头为行和；实际收付使用原流水精确切片，不能强行对齐应收人民币舍入差。历史结算不重算。R4 的实际退税/理论退税 UI、完整结算改造暂不做，但 R3 现有订单财务、未覆盖/待核销、工作台、快照查询须继续正确，不能引入跨订单错误。
- R2 已知限制：整张零货值出运仍不保存。本轮不扩展免费补发/赠品独立流程。合单内零货值来源行仅为履约，不单独确认应收、不产生未覆盖待收；有正货值行时照常办理。0.01 美元不是本公司常见业务，独立验收只使用一例零价配件验证不产生虚构应收。分币舍入用实际金额 100.01 USD 等价验证 T19/T32，不将微小货值场景升级为业务功能。
- 试用版同客户同币种边界、R1/R2 权限、原件、真实凭证、稳定 ID、纠错与资金防重保持。暂不交老板使用 R3 中间版本。

## 2. 最小公共验收接口

使用 UI 与验收共用的实际 session（`src/demo-acceptance-adapter.mjs`）。内部模块、存储结构组织、视觉布局由实施方设计；以下是为独立可执行验收所需的最小公共协议，旧单销售快捷接口继续兼容。

| 操作 | 约定 |
| --- | --- |
| 多来源草稿 | `createReceivable({number,date,currency,rate,lines:[{saleId,sourceType:'shipment',shipmentLineIds:[稳定出运行ID],adjustments:[{amount,reason}]}],attachments})`；一个销售一条订单行，可选多个实际来源行 |
| 编辑/预览 | `updateReceivable(id,input)` 与 `previewReceivable(input,id?)` 使用相同输入，编辑保留旧行 id；预览返回 sourceToken，保存时传 expectedSourceToken 检查；确认仍用 `confirmReceivable(id)` 并检查当前来源/重复覆盖。草稿允许相同来源的竞争草稿，不能重复确认 |
| 读取 | `getReceivable(id).lines[]` 含 id、saleId、sourceAmount、amount、cnyAmount、sources[]（每个出运来源含 shipmentId、shipmentLineId、amount 和所需版本快照）；amount 为当前有效应收。单销售投影保留旧字段和旧格式来源快照，兼容历史测试 |
| 直接应收 | 原 `createReceivable({saleId,sourceType:'sale',...})` 保持。原单销售 `shipmentIds` 输入可解析单销售出运中的正货值行，但不能把多销售出运整单金额记入某一销售。多销售使用显式 shipmentLineIds |
| 余额 | `getReceivableFinancials(id,receivableLineId?)` 不传行 ID 返回表头各行合计，传行 ID 返回该订单行，字段沿用 receivableAmount/receivedAmount/outstandingAmount/receivableCnyAmount/paymentCnyAmount 等。公司与订单 getFinancials、getOrderReceivableBalances 使用实际行份额 |
| 核销 | `confirmCollections([{fundAllocationId,receivableId,receivableLineId,amount}])`；`createReceipt({allocations:[{saleId,amount,collections:[{receivableId,receivableLineId,amount}]}]})`，allocateReceipt 同理。多行结汇必须明确行 ID，单行兼容旧参数。有效/撤销 collection 皆保留主单 ID 和行 ID。不得将 header 当行 |
| 应收调整 | `appendReceivableAdjustment(id,{receivableLineId,amount,reason,operationId,expectedVersion,...})` 指定该行；单行旧 API 兼容。只影响此销售的债务，不影响现金和别行 |
| 工作台/结算 | 已确认待核销可按行办理，任务的 saleId/金额不得复制表头，现金份额不能多算；仍保留必要的单目标便捷入口。原保存结算源引用需能追溯到相应主单/行；不得改旧结算快照 |

最小浏览器约定：保留普通单销售的既有入口、单号、来源方式、出运选择、确认应收、金额调整和收款操作。合并出运详情「生成结汇单」按当前有资格来源预选订单行；编辑行 `receivable-order-row`，行内显示订单及来源货值，行内「添加调整」「调整金额」「调整原因」；详情行 `receivable-order-detail-row`，行内 `receivable-line-outstanding` 显示原币剩余。收款复用既有「关联更多订单或结汇单」「添加订单分配」「添加收款核销」；按已选销售显示结汇的相应行，不要求手填内部 ID。单目标的旧选项值、标签和草稿隔离继续有效。具体定位器如需适配，先独立评审，不得改预期金额迁就实现。

## 3. V4 迁移与冻结证据

R2 备份 V3 已有稳定销售商品 ID 和出运行 ID。R3 新结构必须保存为 V4，沿用主键和升级前原件备份；支持串行 V1→V2→V3→V4，失败保持本地原文和当前会话。旧单销售应收映射成单一订单行，确定性身份；旧整张出运来源若含多个商品行，按原 source.version 对应出运历史版本展开，不用今日货值覆盖旧快照。旧 draft sourceHistory、postConfirmationAdjustments、原收付款及撤销核销、changes.before/collections 历史引用、结算快照及旧发票/方式原值均保存；已确认旧应收按原金额展示，不以新增行重算历史。历史单销售标量读取及旧字段保留，新增引用须校验归属和金额、不能伪造。旧合法跨币/超额继续依已验证历史路径办理，不放开新多单混币。

新增 [legacy-v3-history.json](../../acceptance/fixtures/r3/legacy-v3-history.json)：由冻结 R2 真实 API 生成，原版导入后完整 state 一致，运行 49469315393；包含 USD500 已确认来源两商品行、+20 调整、USD300 到账、250 核销、旧撤销、CNY50 付款关联、CNY2080 旧结算，以及当前 USD200 但草稿保存 USD160 的来源历史和 USD550 合单。独立测试核对历史和新行映射、损坏拒绝、原件字节、重复恢复。继续保留已有 V1/V2 备份测试。

## 4. 开发前旧验收影响与调整

| 已改动文件 | 旧→新及保留断言 |
| --- | --- |
| acceptance/fixtures/archive-contract.cjs | 新导出 V3→V4，仍为独立常量，所有引用测试自动同步；冻结旧版本不修改 |
| acceptance/fixtures/r2-migration-contract.mjs | 明确允许应收/核销对象及更正历史增加行身份字段；每项旧字段、数组数量、现金、结算与其他表原值不变，新增 R3 测试单独验证映射 |
| acceptance/e2e/r2-reconstruction.spec.cjs | R2 暂时禁用合单结汇→R3 可进入，必须显示 A4000/B3000 两行，取消不改变数据；原出运测试全部保留 |
| acceptance/e2e/s1-shipping.spec.cjs、delivery31.spec.cjs | 新表单无发票号/结汇方式；保留旧草稿核对、汇率、附件、审批、金额、源切换、真实收付 |
| acceptance/integration/s3-registration.test.mjs、acceptance/e2e/s3-registration.spec.cjs | 删除已废止的发票自动建议/手填；验证出运原发票、应收来源选择、750/250 等金额、不同订单草稿隔离、附件、确认与恢复。新增 R3 历史用例覆盖旧结汇发票和方式原值 |

其余既有 141 个集成、86 个 E2E 的财务预期保持。允许实现兼容单销售读取协议避免不必要的测试修改；不为追求绿色修改旧金额/权限/恢复断言。旧 `r2-reconstruction` 中 scalar 对多销售整单误引用继续拒绝，新协议验证正确行归属。

## 5. 新独立测试与预期

- `acceptance/integration/r3-reconstruction.test.mjs`：7 个真实 session 集成场景。主链 USD14,950 应收、定金 USD5,000、第二笔 4,950 跨 4 目标，中期未核销 USD5,000、实际收款 CNY70,640，解除/重核与付款追溯，最终 CNY106,140；另测两批合一、行负值、跨客户/币种、来源锁定、整合同确认与变更、分币守恒、零货值不产生应收、冻结历史迁移。
- `acceptance/e2e/r3-reconstruction.spec.cjs`：2 个真实 Chromium E2E（已建上游 R2 销售和出运通过实际 API 备份导入；结汇、确认、实际收款跨四目标、超额纠正和独立恢复由页面操作；第二个为冻结 V3 旧字段展示和过期草稿核对）。浏览器单次真实 USD9,950 按 7.1 为 CNY70,645，不和主链分笔实际到账 CNY70,640 混淆。
- 预计最终全量 148 集成、88 E2E；不新增无必要的单元测试。R0 T19/T32 的分币数学在 100.01×7.5（每行 750.08，整笔 2 行 1500.15；三份 750.08/750.07/750.08）上等价验证，原 0.03 级别旧现金精确切片回归继续保留。
- 仅预检和独立精确预批准可在编码前完成。R2 基线对未实现的 R3 新规则预期红；其他失败需独立修正后再交付。

## 6. 实施与交付

从验收方准备好的精确起点开发，保留验收提交；产品 PR 指向最新可信 main，最终验收身份、正式 demo-gate 和 acceptance-integrity 均通过。编码方可自主设计但不能修改已确定业务结果、删用例/跳过或改变批准清单；遇到新的真实业务发现先报告影响，验收方判断并独立更新。保留既有 R1/R2 及普通用户流程。R3 完成后才重新校准 R4 及其测试。