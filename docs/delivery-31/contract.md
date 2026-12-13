# #32 实施前的契约迁移登记

产品基线 d55cf76c198072819143dbffa32aa8214bac5314。固定依据为 [方案](https://github.com/tianpeiyan/TradeFinance/blob/98cb0435c1dd8c3e108aa5a604f63a10005df613/docs/delivery-2026-12-14/plan.md) 第 5–10 节及同目录 39 个场景。以下为拟迁移边界，不能视为审批。路径相对 acceptance，历史审计留存。

|原要求及文件|新操作／默认|独立约束|
|---|---|---|
|e2e/s3-registration.spec.cjs 单笔分配 1200、核销空再建议|直达结汇，默认 1000 核销，200 客户待分配，明确选择预收后才分配 1200|保留 1200 实收、1000 上限、分拆小数、手填、草稿及超额失败|
|e2e/u1-combined-funding.spec.cjs、u1-funding-drafts.spec.cjs 两层添加|选择订单或结汇，复杂场景先展开拆分|保留取消无落账、金额守恒、超用失败、附件、客户及币种隔离、草稿重开|
|integration/cash-settlement.test.mjs 默认仅正式 600|1000−200＝800，400 待核对，另付货款 60000 后 −59200|保留自选、签名调整、税基、越界、重复、现金不变。另加 25 的旧范围 100 仍用显式正式范围核对，旧版 105 不变|
|integration/s2-finance.test.mjs、e2e/s2-finance.spec.cjs 仅归集 27120|42600−90400＝−47800，排除 0。显式自选重现原范围|原 15480、5480、排除 63280／53280、日期、撤销、版本、申请及核销保留|
|integration/b2-document-corrections.test.mjs 默认 800|新结果 900，100 多收待处理，阶段结算|保留历史 800、负调整、有效应收 800、核销 800、撤销及恢复|
|integration/s3-registration.test.mjs、e2e/s3-registration.spec.cjs 历史身份和退税示例隐含旧范围|为该样例显式选正式范围|15480、24980、25880、25881.01、退税差额、账户身份和历史附件不变|
|订单、付款、结算、看板、工作台的旧并排详情、操作名与占位导航|按方案第 3、4、7 节打开对应标签、工具、来源或调整区；逐文件核对实际定位器差异|金额、角色、审批、防重、附件、滚动、键盘、窄屏与恢复断言不因布局变化放松|

功能分支不改既有 acceptance、CI 或 check_repo。独立审查材料按文件锁定旧／新版本，仅在隔离副本验证候选迁移。未审定时保留原门禁实际结果。治理首变仍须维护者按正常权限处理。不得跳过检查、用兼容测试页替代真实流程或将候选补丁本地结果视作 CI 批准。

## 实施后逐文件复核补充

以下名称省略 `acceptance/e2e/` 和 `.spec.cjs`，集成测试另注。按固定方案第 3、4、7、9 节区分界面定位与范围选择。未列出的旧测试保持原样。候选提交交验收方逐行确认，任何版本变更均需重新核对。

| 文件 | 原操作 → 候选操作 | 必须保留 |
|---|---|---|
| s3-registration、u1-combined-funding、u1-funding-drafts | 两层添加、初值空 → 简单表单预览，复杂拆分展开，申请标签 | 上表超收、失败原子性、撤销、附件及跨客户隔离 |
| s2-finance、cash-settlement | 同屏来源 → 明细标签、展开核对、自选历史范围、确认应收 | 正式与未纳入金额、历史版本和调整依据 |
| b1-coverage、b1-legacy-coverage | 并排待办、确认结汇 → 待处理事项、确认应收 | 认领、余额及原单可达 |
| b1-funding、s1-purchase | 混排申请与流水 → 付款申请标签和详情 | 已付本金、申请及来源 |
| b2-receivable-adjustments、b2-shipment-corrections | 直接访问明细 → 当前往来、收付款、展开核对、确认应收 | 冲销、核销上限、出运更正与旧版金额 |
| s1-shipping、shipment-receivables | 编号空、确认结汇 → 编号自动可改、确认应收及工具菜单 | 单据来源、币种、金额及校验 |
| demo-recovery、u1-motion-journeys、ui-experience | 同屏详情与空内部编号 → 合同资料、历史、调整标签及自动编号 | 恢复、焦点、返回、动效与窄屏 |
| procurement-approval、purchase-payment、sales-fields、sales、u1-current-draft-options | 顶层重置等 → 工具及相应标签 | 审批、角色限制、字段、列表与草稿 |
| `integration/b1-recovery.test.mjs`、`integration/s1-cash.test.mjs` | 隐含原默认保存 → 显式仅正式范围保存 | 原历史数值、附件字节、撤销与防重 |
| `audit/u1/visual.mjs` | 顶层占位导航 → 工具中打开 | 原页面审看与溢出检查 |

其余四个集成文件的数字与入口见前表。正式范围通过显式传入空的补充纳入列表表达，保留原测试所指的资金范围。全订单默认另行断言。迁移不更改业务实现、历史样本和测试执行配置。
