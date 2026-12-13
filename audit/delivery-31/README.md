# #31 · 单机版实际交付记录

2026-12-13　所有业务数据与凭证均为合成。**功能已提交，独立验收尚未通过。** 现行集成门禁有 8 项未通过。D07、D08 保持开放。

|对象|固定提交|说明|
|---|---|---|
|原产品|[d55cf76](https://github.com/tianpeiyan/TradeFinance/commit/d55cf76c198072819143dbffa32aa8214bac5314)|与原截图、老备份对应|
|功能 P|[761e19e0ae0e4bea2bb3f881e66ac15061ecf087](https://github.com/tianpeiyan/TradeFinance/commit/761e19e0ae0e4bea2bb3f881e66ac15061ecf087)|现有门禁、所有旧验收和工作流未修改|
|候选 V|[636e7010aeffa55f5e27a7a3be54bbaa0e64c026](https://github.com/tianpeiyan/TradeFinance/commit/636e7010aeffa55f5e27a7a3be54bbaa0e64c026)|在 P 上仅加 28 文件验收迁移，待独立审查。下列完整本地回归均在同一 V 上完成|
|审查材料|[#35](https://github.com/tianpeiyan/TradeFinance/pull/35)|独立的静态治理补丁，尚未生效。首次治理自锁及 OAuth 权限仍阻塞|

[运行、保存、备份](https://github.com/tianpeiyan/TradeFinance/blob/761e19e0ae0e4bea2bb3f881e66ac15061ecf087/docs/delivery-31/guide.md) · [迁移登记](https://github.com/tianpeiyan/TradeFinance/blob/761e19e0ae0e4bea2bb3f881e66ac15061ecf087/docs/delivery-31/contract.md) · [39 个固定场景](https://github.com/tianpeiyan/TradeFinance/blob/98cb0435c1dd8c3e108aa5a604f63a10005df613/docs/delivery-2026-12-14/acceptance.md) · [真实浏览器脚本](https://github.com/tianpeiyan/TradeFinance/blob/761e19e0ae0e4bea2bb3f881e66ac15061ecf087/acceptance/e2e/delivery31.spec.cjs) · [业务测试](https://github.com/tianpeiyan/TradeFinance/blob/761e19e0ae0e4bea2bb3f881e66ac15061ecf087/acceptance/integration/delivery31.test.mjs)

## Q01—Q15

每行 P、V 分别指上面的完整 SHA。点击证据进入 V 的实际首屏；[P 的 66 张同名截图](product/)也可逐项核对。两者的产品源码、新增测试与构建文件名一致。状态记录开发自检，缺少独立复核时不销项。

|编号|实际入口|观察结果|提交|证据|状态|
|---|---|---|---|---|---|
|Q01|销售订单详情|合同 100,000，定金 30,000，收 20,000 后差 10,000；最终应收尚未确认|P / V|[Q01-partial](screens/Q01-partial.png)|自检通过|
|Q02|采购合同及采购申请|合同金额 50,000，分付 30,000 和 20,000，已付合计 50,000；未新增看板指标|P / V|[A03-approved](screens/A03-approved.png) · [A04-paid](screens/A04-paid.png) · [B04-overpaid](screens/B04-overpaid.png)|已核实保留|
|Q03|看板三个标签|期间筛选后 −2,000，当前往来不显示该日期条件，订单全周期仍为 48,500|P / V|[B05-date](screens/B05-date.png) · [D03-balances](screens/D03-balances.png) · [D03-orders](screens/D03-orders.png)|自检通过|
|Q04|订单、采购详情与草稿|可改编号、备注和合同，删空草稿。有资金的订单保留流水，可进更正|P / V|[B06-protection](screens/B06-protection.png) · [B04-overpaid](screens/B04-overpaid.png)|自检通过|
|Q05|采购、订单及全局申请|普通付款用途留空能提交，采购附件保留|P / V|[A03-approved](screens/A03-approved.png) · [C07-inline](screens/C07-inline.png)|自检通过|
|Q06|申请关联已有付款、实付补手续|先核对再选 2,000，仍为四笔实付，净额 48,500|P / V|[A10-link](screens/A10-link.png) · [A10-from-payment](screens/A10-from-payment.png)|自检通过|
|Q07|工作台待办与追溯|同为 30,000，分别显示收·明川客户、付·启禾供应商及核对入口|P / V|[D02-parties](screens/D02-parties.png)|自检通过|
|Q08|订单、出运生成结汇单|唯一可用来源预选，多来源不全选，95,000 加 3,000 得 98,000|P / V|[A05-order](screens/A05-order.png) · [A05-shipment](screens/A05-shipment.png) · [Q08-two-sources](screens/Q08-two-sources.png)|自检通过|
|Q09|出口结算|物流 2,500 未再归集也计入，退税到账后 50,500，售后后 48,500|P / V|[A07-logistics](screens/A07-logistics.png) · [A08-first](screens/A08-first.png) · [A11-history](screens/A11-history.png)|自检通过|
|Q10|原始收款、实付与退税|售后、尾款更正分别得 48,700、47,500；售后作废得 50,500；退税更正及作废见 B09|P / V|[B01-confirm](screens/B01-confirm.png) · [B02-result](screens/B02-result.png) · [B03-result](screens/B03-result.png) · [B09-void-result](screens/B09-void-result.png)|自检通过|
|Q11|付款管理、采购、订单|全局付款性质为空，采购带货款，订单直接费不绑定已付采购|P / V|[D01-1366-application](screens/D01-1366-application.png) · [A03-approved](screens/A03-approved.png) · [A10-link](screens/A10-link.png)|自检通过|
|Q12|单号、原处新增往来方|内部编号可改，外部发票号不编造。货代新增后 USD、7.3、302 和附件保留|P / V|[A05-order](screens/A05-order.png) · [C07-inline](screens/C07-inline.png)|自检通过|
|Q13|详情、表单、返回|详情全宽，保存提示可见，超分留在表单；焦点、筛选、滚动见 U1 回归|P / V|[D01-1366-order](screens/D01-1366-order.png) · [B08-reject](screens/B08-reject.png)|自检通过，待体验复核|
|Q14|全局、订单、结汇收款|金额录一次，保存完成关联。1,200 收款的 200 超额可留客户或选订单预收|P / V|[C01-direct](screens/C01-direct.png) · [C03-unassigned](screens/C03-unassigned.png) · [C03-advance](screens/C03-advance.png)|自检通过|
|Q15|整站|工作台突出可办事项、订单按标签查账、付款分栏切换、结算列依据、看板分范围|P / V|[D01-1440-workbench](screens/D01-1440-workbench.png) · [D01-1440-payments](screens/D01-1440-payments.png) · [D01-1440-settlement](screens/D01-1440-settlement.png) · [D01-1440-dashboard](screens/D01-1440-dashboard.png)|已审看，待独立试用|

## 固定场景实测记录

A 从空白开始。B 以 A11 导出的数据分别重开，B08 在重开后的分支上先建立多份归属。C03 两次从 B02 重开。D07、D08 尚未通过。点击原图或日志可核对。

|场景|观察结果|证据|
|---|---|---|
|A01|从空白新建销售订单并审批，约定定金 30,000，缺口 30,000。|[A01-contract](screens/A01-contract.png)|
|A02|订单收定金 30,000，无结汇，缺口归零。|[A02-deposit](screens/A02-deposit.png)|
|A03|含附件采购 50,000，空用途申请获批，批准与实付分开。|[A03-approved](screens/A03-approved.png)|
|A04|两次支付 30,000 和 20,000，申请付清。|[A04-paid](screens/A04-paid.png)|
|A05|订单和出运入口预选单一来源，应收 98,000。|[A05-order](screens/A05-order.png) · [A05-shipment](screens/A05-shipment.png)|
|A06|定金核销后剩 68,000，录一次尾款后未核销为零。|[A06-balance](screens/A06-balance.png)|
|A07|订单直接费 2,500 计入，未退税前 45,500。|[A07-logistics](screens/A07-logistics.png)|
|A08|实退 5,000，首版 50,500，理论值 5,752.21 单列。|[A08-first](screens/A08-first.png)|
|A09|实付售后 2,000 后 48,500，首版仍为 50,500，提示待更新。|[A09-stale](screens/A09-stale.png)|
|A10|申请页不默认选中。两处分别关联已有实付，不重记。|[A10-link](screens/A10-link.png) · [A10-from-payment](screens/A10-from-payment.png)|
|A11|刷新后版本为 50,500 与 48,500，四笔付款、附件字节及看板净额核对一致。|[A11-history](screens/A11-history.png) · [D01-1366-dashboard](screens/D01-1366-dashboard.png)|
|B01|售后改 1,800，结果 48,700，原申请待付 200。|[B01-confirm](screens/B01-confirm.png) · [B01-result](screens/B01-result.png)|
|B02|尾款改 67,000，累计收 97,000，未核销 1,000，结果 47,500；取消与超核销失败后导出状态不变。|[B02-balance](screens/B02-balance.png) · [B02-result](screens/B02-result.png)|
|B03|误录售后作废后 50,500，原申请待付 2,000，未生成额外资金。|[B03-confirm](screens/B03-confirm.png) · [B03-result](screens/B03-result.png)|
|B04|采购改 49,000，实付仍 50,000，超付 1,000。|[B04-overpaid](screens/B04-overpaid.png)|
|B05|改日期、账户、订单号及备注，期间筛选重算，历史快照不变。|[B05-date](screens/B05-date.png)|
|B06|删除无引用草稿，已发生资金的订单无删除按钮，可直接更正。|[B06-protection](screens/B06-protection.png)|
|B07|物流转至 B，A 为 51,000，B 承担 2,500，两单均待更新，公司净额仍 48,500。|[B07-move](screens/B07-move.png)|
|B08|1,500 与 1,000 两份拆分后改本金为 2,400，被拒且不重分。取消后完整导出比对一致。|[B08-reject](screens/B08-reject.png)|
|B09|从 A11 分别更正退税至 4,500 或误录作废，结果 48,000 与 43,500，历史两版均保持。|[B09-edit-result](screens/B09-edit-result.png) · [B09-void-result](screens/B09-void-result.png)|
|C01|从收款管理搜索 JH-31 反带订单和客户，另从订单、结汇登记并保存。|[C01-direct](screens/C01-direct.png) · [A02-deposit](screens/A02-deposit.png) · [A06-balance](screens/A06-balance.png)|
|C02|仅客户 101 和未知 202 均留待分配，不猜订单。定金见 A02。|[C02-known](screens/C02-known.png) · [C02-claim](screens/C02-claim.png)|
|C03|收 1,200，核销 1,000；两种明确选择下公司收款一致，订单累计分别为 98,000 与 98,200。|[C03-unassigned](screens/C03-unassigned.png) · [C03-advance](screens/C03-advance.png)|
|C04|历史 800 保留；新提取 900，含 100 多收待处理，阶段结算。|[C04-old](screens/C04-old.png) · [C04-current](screens/C04-current.png)|
|C05|手改核销 80 后金额改 110 仍保留；换客户清除不兼容关系。多单、多结汇、币种切换见 U1 和 S3。|[trace/C02.zip](trace/C02.zip) · [logs/candidate-browser.txt](logs/candidate-browser.txt)|
|C06|采购、订单与全局三个入口提交，全局初始未选付款性质。|[A03-approved](screens/A03-approved.png) · [D01-1366-application](screens/D01-1366-application.png) · [C07-inline](screens/C07-inline.png)|
|C07|采购原位加供应商，申请原位加货代，取消和失败不丢输入、附件和汇率。|[C07-inline](screens/C07-inline.png) · [trace/C02.zip](trace/C02.zip)|
|C08|自动编号可改，真实发票号未生成；金额、日期、币种仍受校验。|[A05-order](screens/A05-order.png) · [D01-1366-receipt](screens/D01-1366-receipt.png)|
|C09|双击只记一次，重复参考号与超分拦截。付款重复检查见 S1 与 B1。|[C09-blocked](screens/C09-blocked.png) · [B08-reject](screens/B08-reject.png) · [trace/Q01.zip](trace/Q01.zip)|
|C10|USD 1,000 × 7.2，订单成本 7,200，含 USD 5 手续费公司付 7,236。|[C10-order](screens/C10-order.png) · [C10-company](screens/C10-company.png)|
|C11|3,000 × 7.1 ＋ 7,000 × 7.3 ＝ 72,400，USD 余额零，扣人民币成本 52,500 后为 19,900，400 未重复加入。拒绝跨币种核销。|[C11-FX](screens/C11-FX.png) · [C11-result](screens/C11-result.png) · [C11-currency](screens/C11-currency.png)|
|D01|逐页审看两档首屏，页面宽度未超视窗；1280、390 和浏览器 200% 缩放也已回归。|[D01-1366-order](screens/D01-1366-order.png) · [D01-1440-order](screens/D01-1440-order.png)|
|D02|同额的客户与供应商有明确方向、对象和下一步，到账后引导核对。|[D02-parties](screens/D02-parties.png)|
|D03|按资金日筛选，切换往来和订单视图不继承期间限制。|[B05-date](screens/B05-date.png) · [D03-balances](screens/D03-balances.png) · [D03-orders](screens/D03-orders.png)|
|D04|失败定位、取消恢复、附件、返回、键盘与减少动画见候选 U1 和新增回归。|[B08-reject](screens/B08-reject.png) · [C07-inline](screens/C07-inline.png) · [logs/candidate-browser.txt](logs/candidate-browser.txt)|
|D05|旧备份更正账户，新增 USD 1,000 和支出 300 后另存 −41,000。导出再导入、刷新后拒绝坏文件，快照、关联与附件保持。|[D05-continued](screens/D05-continued.png) · [D05-restored](screens/D05-restored.png) · [trace/D05.zip](trace/D05.zip)|
|D06|历史 15,480 与 5,480 原样保留，新范围 42,600 − 90,400 ＝ −47,800。|[D06-S2-V1](screens/D06-S2-V1.png) · [D06-S2-V2](screens/D06-S2-V2.png) · [D06-current](screens/D06-current.png)|
|D07|未通过。功能分支旧测试失败，候选迁移未获审定，现行 CI 尚未放行。|[logs/product-integration.txt](logs/product-integration.txt) · [logs/candidate-browser.txt](logs/candidate-browser.txt)|
|D08|待独立审看与老板无提示试用。四项入口已实操，不能据此代签。|[replay/ready.json](replay/ready.json) · [replay/unlinked.json](replay/unlinked.json) · [replay/A11.json](replay/A11.json)|

## 同屏比较与复现

原版是 d55cf76 的演示样本，新版是本次从空白创建的 XS-31，不以不同样本的金额作前后对账。

|页面|基线 1366×768|候选 1366×768|候选 1440×900|
|---|---|---|---|
|工作台|[原图](before/before-workbench.png)|[实测](screens/D01-1366-workbench.png)|[实测](screens/D01-1440-workbench.png)|
|订单|[原图](before/before-DEMO-D6-A.png)|[实测](screens/D01-1366-order.png)|[实测](screens/D01-1440-order.png)|
|收款表单|[原图](before/before-form-receipts-登记收款.png)|[实测](screens/D01-1366-receipt.png)|[实测](screens/D01-1440-receipt.png)|
|付款管理|[原图](before/before-payments.png)|[实测](screens/D01-1366-payments.png)|[实测](screens/D01-1440-payments.png)|
|付款申请|未单拍|[实测](screens/D01-1366-application.png)|[实测](screens/D01-1440-application.png)|
|结算|[原图](before/before-DEMO-D6-A-SET-1.png)|[实测](screens/D01-1366-settlement.png)|[实测](screens/D01-1440-settlement.png)|
|看板|[原图](before/before-dashboard.png)|[实测](screens/D01-1366-dashboard.png)|[实测](screens/D01-1440-dashboard.png)|

真实页面的订单首屏能同时看合同、定金、原币应收、当前差额及首批明细。1366 下收款表单的银行字段和附件需要向下滚动，保存按钮固定在底部。是否容易独立找到下一步，仍交 D08 试用。

用独立浏览器环境，先备份当前演示。通过「演示数据 → 导入并替换」载入任一合成文件。[确认应收后，先核销定金再收尾款](replay/ready.json) · [售后申请已批，待关联已有实付](replay/unlinked.json) · [两版结算后，可更正、作废和查看依据](replay/A11.json) · [旧账继续办理后再恢复](replay/restored.json)。

下载 trace 后在项目目录执行 `npm exec -- playwright show-trace /path/to/A01.zip`。[A 全流程、B 纠错、C01/C03、D01–D03](trace/A01.zip) · [客户、手改与货代](trace/C02.zip) · [多收](trace/C04.zip) · [美元付款](trace/C10.zip) · [美元收齐](trace/C11.zip) · [旧备份](trace/D05.zip) · [定金、双击与多出运](trace/Q01.zip)。[文件 SHA-256](SHA256SUMS.txt)。

## 命令与结果

同一个干净克隆，先检 P，再仅加入候选测试提交检 V。Node 24.24.0、npm 11.21.3、Playwright 1.65.2、Chromium。`npm ci` 按锁文件安装，使用独立缓存。[安装输出](logs/npm-ci.txt)

|本地命令|P|V|
|---|---|---|
|`git diff --check`、`python3 scripts/check_repo.py`、`npm run lint`、`npm run build`|[通过](logs/product-checks.txt)|[通过](logs/candidate-checks.txt)|
|`npm run typecheck --if-present`|无单独脚本|无单独脚本|
|`node --test acceptance/integration/*.test.mjs`|[122 通过，8 失败](logs/product-integration.txt)|[130 通过，0 跳过](logs/candidate-integration.txt)|
|`npm exec -- playwright test --config=acceptance/local-31.cjs`|[追加 delivery31 过滤，仅新测试 7/7](logs/product-browser.txt)|[完整 76/76，1 worker，0 重试](logs/candidate-browser.txt)|
|现有保护文件差异检查|0 个已有文件变动|有 28 个改动，其中 27 个在原保护内。未获批准，不能合并|

4173 已有本地进程。临时测试副本仅用 `sed 's/4173/4517/g' acceptance/playwright.config.cjs > acceptance/local-31.cjs` 改端口，设 `TF31_EVIDENCE` 指向现有空目录另存截图。未修改仓库内 Playwright 配置。P 另做[原 UI 全套诊断](logs/product-ui-diagnostic.txt)，4518 端口、4 workers、单步超时 3,800 ms、list 报告，23 通过、53 失败。诊断便于定位旧按钮和默认值冲突，不能代替正式门禁或把全部失败都归因于界面。

原业务 8 个失败保留完整堆栈。旧 B1、S1、S2、S3、B2 和 D4–D5 案例默认只看正式归集，新产品按有效订单份额提取。候选显式重现旧范围并另测新默认。原 B2 的 800、S2 的 15,480 和 5,480 等旧历史仍按原数值复核。未删用例、未改工作流及原财务样本。

[独立治理补丁本地试验](logs/governance-checks.txt) 验证 28 对完整版本，拒绝子集、不同内容、删除、权限位变化和额外门禁改动。GitHub 拒绝当前 OAuth 凭据写入 workflow，#35 仅含材料。还需独立审核实际补丁、维护者按正常权限解决首次治理自锁、在获批后的同一最终提交重跑全部 CI，并完成独立无提示试用。

[逐字节保留的原始日志](logs/raw.zip)。上方网页可读版本仅清理行尾空白。
