# R5 系统验证 · [Issue #49](https://github.com/tianpeiyan/TradeFinance/issues/49)

在[交接指定](../../docs/reconstruction-r0/r5-acceptance-handoff.md)的候选提交 `e33fd99823cf42247b88a6508c64d05d288ddf49` 上，从空白 Chromium 账本连续办完两张订单。[独立比对结果](raw/exports.log)通过，第一版快照在补款后原样保留，第二版和空环境恢复后的全部 state 相等。下表按[独立原表](../../docs/reconstruction-r0/acceptance.md)记录本轮适用范围的自检。未发现需要修改产品的缺陷。仅交付合成证据，保留 V5、测试、审批清单和工作流。最终 PR 的提交身份和两项正式检查见 PR，独立验收另行判定。

| 时点 | 收款折人民币 | 实付 | 实退 | A 全单 | B 全单 | 公司净收支 | 未核销应收 |
|---|---:|---:|---:|---:|---:|---:|---:|
| [V1 下载](downloads/V1.json) | 70,640 | 42,300 | 2,300 | [23,580](images/A-V1.png) | [7,660](images/B-V1.png) | [30,640](images/财务看板-V1.png) | [USD 5,000](images/AR2-V1.png) |
| [V2 下载](downloads/V2.json) | 106,140 | 66,600 | 2,800 | [28,180](images/A-V2.png) | [14,760](images/B-V2.png) | [42,340](images/财务看板-V2.png) | [USD 0](images/AR2-V2.png) |
| [隔离恢复再下载](downloads/restored.json) | 106,140 | 66,600 | 2,800 | [28,180](images/versions-A-1366.png) | [14,760](images/versions-B-1440.png) | [42,340](images/recovered.png) | 0 |

两期订单合计各减公司间接费 ¥600 得到公司净额。第二期的 USD 14,950 应收按 7 折合 ¥104,650。实收使用三笔到账汇率 7、7.2、7.1，折合 ¥106,140。原币已核平。[当前往来](images/current-V2.png)显示零余额。[工作台](images/工作台-V2.png)仍列三份待补申请的直接费用，合计 ¥3,000。全单表示本单收支都已计入，阶段结算表示尚有事项要办。[A](images/pending-A2.png) 和 [B](images/pending-B2.png) 的待处理事项可以定位到对应费用。无需再次付款。

## 操作证据与复用依据

- [主流程原始日志](raw/orders.log)和 [orders.zip](traces/orders.zip) 从[空白工作台](images/orders-blank.png)开始。Playwright 驱动本地构建产物的可见界面，未使用业务接口、导入样例或写浏览器存储准备主流程。中途下载只读比对付款及定金。V1、V2 表示时间点，两份均为 V5。V2 刷新后下载，在[全新上下文](images/isolated-blank.png)导入、刷新、切换两单版本、重新下载，再尝试损坏导入，见 [isolated.zip](traces/isolated.zip)。下载时间不同，文件摘要单独记录。
- [旧账续办](raw/legacy.log)使用 [V1 冻结原件](../../acceptance/fixtures/delivery31/legacy-b2.json)，分别见 [old.zip](traces/old.zip)、[restart.zip](traces/restart.zip)。[键盘与主档修改](raw/keys.log)在 V1 时点的独立副本操作，见 [keyboard.zip](traces/keyboard.zip)。五份 trace 含操作与 DOM 快照，关键画面另存 [PNG](images/)。[边界操作](raw/branches.log)与[换源](raw/switch.log)使用隔离业务会话，未写回三份下载。
- [提交、脚本、九份样本、下载与 trace 摘要](raw/identity.log)记录本机 Node 24.24.0、Playwright 1.65.2。main 为 `2a475d48ebfbcc0c84d71c4f97f482c7dd5e8736`。候选、main、R4 产品提交 `42075fac2055dd335df1963db185823f2bcbe8a0` 及独立预检的 src 均为 `fe8c988dc553b2bf77b5a31d9d28b8176f3611a7`。正式 acceptance 树为 `46c13d44aa3da4ae0c624c94342a8804d843bc56`。R4 到候选只增加证据和交接文档。
- [独立预检](https://github.com/tianpeiyan/TradeFinance/actions/runs/49485591762/job/152339385961) 执行的是 `afed11b53d7f4abf81b81c651bfd5076e459f125`，核对过产品、配置及依赖相同，Chromium 均为 159.0.8154.6。[预检原文摘录](raw/preflight-excerpt.log)中的两份脚本与[冻结包](https://github.com/tianpeiyan/TradeFinance/tree/a0f42aadc629c14d2ae65bbeef9e310cd41f19d8/acceptance/r5-system)对应 blob 相同。后者另含下载比对脚本，本次在仓库外运行该脚本。[普通单截图与 trace](https://github.com/tianpeiyan/TradeFinance/actions/runs/49485591762/artifacts/16852544396)受平台保留期限制。
- 表中 I 和 E 分别指同产品、同验收树 [151 项集成原文](../r4/raw/integration.log)与 [90 项 Chromium 原文](../r4/raw/e2e.log)的行号。[R4 CI](https://github.com/tianpeiyan/TradeFinance/actions/runs/49480877017/job/152323771307)已有全量结果。R5 本地补缺，最终整套门禁由本 PR 的 CI 执行。

## T01–T32 自检

下列各项均对应上方同一候选。金额默认人民币，美元标为 USD。T19、T32 采用 [R3 已审分币算例](../../docs/reconstruction-r0/r3-acceptance-handoff.md)，T22 遵循 [R4 部分范围](../../docs/reconstruction-r0/r4-acceptance-handoff.md)。

| 编号 | 预期 | 实际与证据 |
|---|---|---|
| T01 | 三要素独立，历史不随主档变 | 通过。[建档](images/01-bank.png)户名与单位不同。[修改为 002](images/changed-bank.png) 后[付款](images/snapshot-bank.png)仍为 DEMO-ACCOUNT-001，原户名及开户行保留，申请、付款、结算逐表未变。旧字段见 T24。 |
| T02 | 临时收款方可申请及实付，方式独立保存 | 通过。[付款列表](images/04-payments.png)微信 1,800、二维码 900、自填合成备用金 600。恢复后完整保留。[另办申请](raw/branches.log)自填方式付 25，未增加档案。 |
| T03 | 未绑定采购 42,000 可先付 18,000 | 通过。[采购](images/02-before.png)未付 24,000、申请待付 0。无销售，一笔[公司实付](images/02-company.png) 18,000，货款待归属。I81。 |
| T04 | 首次绑定不增加实付 | 通过。[绑定 A](images/03-after.png)后 actual-5、fund-6、日期、币种、汇率、金额及银行资料保留，binding-9 关联 sale-7。A 已付 18,000，待归属 0。[前后原文](raw/orders.log#L10)、I81。 |
| T05 | 错单、未批或改绑失败且原子 | 通过。不存在、已绑 A 改 B 均拒绝，[完整状态不变](raw/branches.log)。未批拒绝及重复提交见 I81。 |
| T06 | 数量合并首批 USD 7,000 | 通过。[40 + 30 件](images/06-shipment1.png)，[A](images/06-A1.png)余 6,000、[B](images/06-B1.png)余 2,000，逐行来源通过比对。 |
| T07 | 第二批 USD 8,000 清余量并阻止重复 | 通过。[60 + 20 件](images/06-shipment2.png)，两单余量 0。多 1 件、超 0.01 拒绝，原行编辑无重复占用。I83–85、E77。 |
| T08 | 跨客户或 EUR 不可合并 | 通过。混入另一客户、EUR 或错币表头拒绝，另开单可共用 SYNTHETIC-VOYAGE。I84，[对应操作](../../acceptance/integration/r2-reconstruction.test.mjs#L117)。 |
| T09 | 无商品行按 USD 2,500 和 7,500 出运 | 通过。余 7,500 后为 0，无需 SKU，金额与数量混用拒绝。I84、E77。 |
| T10 | 保护已确认来源，草稿须复核 | 通过。改引用行、作废、改汇率均拒绝，其他行更正后旧预览失效，重核才确认。只改备注应收 3,850，现金 0。I89、E79。 |
| T11 | 两张或跨两批一张均确认 USD 14,950 | 通过。[A −100、B +50](images/07-adjust-1440.png)，[首张](images/08-AR-1.png) 6,950、[次张](images/08-AR-2.png) 8,000。独立四行一张 A 9,900、B 5,050，手填调整。I88。 |
| T12 | 重复选择或竞争确认不能翻倍 | 通过。重复行拒绝，另一草稿确认被拒，仍为 USD 14,950，折 104,650。I88、[竞争确认](raw/branches.log)。 |
| T13 | 先收定金 5,000，核销后余 USD 9,950 | 通过。[一笔到账](images/IN-1.png)折 35,000，A 3,000、B 2,000。[核销后](images/09-balance.png)首张余 1,950，次张 8,000。I87。 |
| T14 | 一笔 USD 4,950 核到四个目标 | 通过。[中间款](images/IN-2.png)首张 A 900、B 1,050，次张 A 2,000、B 1,000。累计实收 70,640，首张清零，次张余 4,000 + 1,000。 |
| T15 | 超额、跨客户、币种、订单都不落账 | 通过。[第 4 项超 0.01](images/10-error.png)聚焦 B 第二项，保留四个数及附件，改回后只多一笔和四条核销。[日志](raw/orders.log#L34)。[V1 副本逐次核对](raw/branches.log)状态不变，实收 70,640、余 USD 5,000。 |
| T16 | 撤销与重核不动现金，付款只追溯 | 通过。撤 B 的 USD 1,000，余 6,000，B 已收 4,050，实收 70,640。重核回 5,000，关联 A 已付款 1,800 不冲应收。I87、[预检](raw/preflight-excerpt.log)。 |
| T17 | 整合同与出运应收互斥 | 通过。[直签后出运 40,000 和 60,000](raw/branches.log)仍为 100,000。反向先认 40,000 再直签被拒，仍为 40,000。I90。 |
| T18 | 草稿可换源，确认时须复核 | 通过。[直签 100,000 换出运 40,000](raw/switch.log)，确认前占用 0，确认后 40,000。过期草稿及已核销单改源失败。I89、[副本](raw/branches.log)。 |
| T19 | 分币总量守恒 | 通过。USD 300.03 按 7.5 分成三份，750.08、750.07、750.08，合计 2,250.23，恢复不变。分拆反转及重入见 I47、67、91。 |
| T20 | V1 23,580 / 7,660，公司 30,640 | 通过。[A](images/order-A1.png)余 USD 4,000，[B](images/order-B1.png)余 1,000。[合同未付与申请待付](images/pending-A1.png)各 24,000，同一笔。见上表 V1。 |
| T21 | V2 28,180 / 14,760，公司 42,340 | 通过。[尾款](images/IN-3.png) 35,500、实付余款 24,000、后补费用 300、实退 500。[A 旧版](images/history-A.png)和 [B 旧版](images/history-B.png)全字段不变。I94、[下载比对](raw/exports.log)。 |
| T22 | 普通全单直接提取，部分范围 2,700 | 通过。全单无需分批成本。[另账](../r4/raw/capture.log#L1)在中间款已归属未核销时排除 20,880，21,000 − 18,000 − 1,800 + 1,500 = 2,700。重新全单仍 23,580。I94。 |
| T23 | 仅实退入账，旧资料可查 | 通过。A 1,500 [再补 500](images/16-actual-1366.png)，B 800。新结汇无方式和发票号，无理论退税输入。旧参数、方式、发票保留。I93–95、E79–81。 |
| T24 | V1–V4 现金、附件和旧结算保真 | 通过。[九份冻结件摘要](raw/identity.log)匹配，[逐份对照](../r4/raw/recovery.log)含区间、原文、旧字段与快照，V4 的 state 原样进入 V5。B2 本次原件逐字节一致。[续办](raw/legacy.log)。 |
| T25 | 重入幂等，写满或坏档保全 | 通过。同树九份升级、重入、两处写满保护见[原始输出](../r4/raw/recovery.log)。[退税和结果各加 1](images/bad-refund.png)拒绝，当即及刷新再导出均与 V2 全状态一致。E20、[日志](raw/orders.log#L83)。 |
| T26 | 历史超额与跨币保留原事实 | 通过。USD 100 对 USD 120 或 CNY 700 原样保留待核对，历史更正、反转、附件与旧结算可追溯，缺引用拒绝。I86、93、95，[冻结件](../../acceptance/fixtures/r2/legacy-v2-exceptions.json)。 |
| T27 | 两版刷新、导出、隔离恢复 | 通过。[三档核对](raw/exports.log)含 4 出运行、2 结汇、3 到账、8 有效收款核销、7 付款、3 实退、4 全单结算，5 份合成凭证字节一致。 |
| T28 | 普通单简办、原回归与重复保护 | R5 通过。[普通单](raw/preflight-excerpt.log)单一来源，10,000 − 6,000 = 4,000，加实退 300 重提 4,300，隔离恢复。原 50,500 → 48,500 见 [I51–56](../../acceptance/integration/delivery31.test.mjs#L45)，手续费 I96，重复提交与银行身份 I97、134、E22 Q01/C08/C09。目标机重开属 R6，未执行。 |
| T29 | A 为负须拒绝，即使合计为正 | 通过。[100 − 150 + 500](raw/branches.log)合计 450，A 为 −50，保存时已拒绝，未占来源。I88。 |
| T30 | 行 ID 经重排、升级及恢复稳定 | 通过。商品、出运、应收重排保留原 ID，改已引用归属拒绝。I83、85、88、93。[比对](raw/exports.log)核到商品、出运行、应收行和资金 ID。 |
| T31 | 合同更正不静默改应收 | 通过。合同 100,000 改 120,000，旧应收 100,000、旧结算保留，明确调增 20,000 后才为 120,000，现金 0。I90，[操作](../../acceptance/integration/r3-reconstruction.test.mjs#L242)。 |
| T32 | 应收行和与银行现金各自守恒 | 通过。USD 100.01 两行，按 7.5 确认 1,500.16，实收 1,500.15，分 750.08 / 750.07，原币余 0。直接费用 10、公司手续费 1 后净 1,489.15。I91、96。 |

## 可用性、旧账与复核步骤

- 两档视口均核对了[选单与数量](images/05-batch2-1366.png)、[逐行调整](images/07-adjust-1366.png)、[四个核销目标](images/11-targets-1440.png)、[补退税](images/16-actual-1440.png)和[版本切换](images/versions-B-1366.png)。长表单需在弹窗内滚动。金额带币别，页面无横向溢出，保存按钮可见可点击，未见遮挡阻断操作。390px 和已有键盘回归见 E89–99。
- 在 1366×768 和 1440×900，Tab 走到[保存付款](images/payment-keys-1366.png)，Esc 回到[登记付款](images/payment-escape-1440.png)，返回列表聚焦原销售链接，前后整账相同。取证脚本首轮通过 CSS `:focus` 观察日期控件时曾超时。[逐次 Tab 记录](raw/keys.log)显示日期内部第 4 步 CSS 未匹配，浏览器 activeElement 仍为可见的日期输入框，随后可继续到汇率、付款方式和保存。此处补查焦点，未变更正式用例。
- [旧结算 800](images/old-original.png)来自 B2 历史范围。[更正日期并附凭证](images/old-correct.png)，[撤销](images/old-reversed.png)后恢复 800 待核销，[重核](images/old-reapplied.png)归零。新全单纳入 900，仍有 100 多收待处理。[续办下载](downloads/continued.json)在另一空环境刷新后[导出](downloads/continued-restored.json)，完整状态、凭证和反转历史相等。[旧版](images/restart-C04-V1.png)及[新版](images/restart-OLD-NEW.png)可回看。
- 浏览器操作使用 Playwright 无头 Chromium 与合成附件。没有在老板目标机上安装、重开或使用真实订单。以上证据不覆盖 R6。

在已安装锁定依赖和 Chromium 的检出根目录，按[交接](../../docs/reconstruction-r0/r5-acceptance-handoff.md)取得只读对象。可单独复核现成下载，命令不会写回账本。

```sh
set -e
work=$(mktemp -d)
review=a0f42aadc629c14d2ae65bbeef9e310cd41f19d8
git show "$review:acceptance/r5-system/r5-exports.mjs" > "$work/compare.mjs"
test "$(git hash-object "$work/compare.mjs")" = 90efcf9a53d5835d4e6457a2569ea38b3583a1d3
node "$work/compare.mjs" audit/r5/downloads/V1.json audit/r5/downloads/V2.json audit/r5/downloads/restored.json
```

需要复现操作时，下列取证脚本写到临时目录。keys 和 branches 使用本目录已归档的 V1 副本。下载时间、随机提交身份和新建单据默认编号随运行变化。可用 `npm exec -- playwright show-trace audit/r5/traces/orders.zip` 逐步查看原操作。

```sh
npm run build
export OUT="$work/capture"
for name in journey keys branches switch
do
  cp "audit/r5/raw/$name.mjs.txt" "$work/$name.mjs"
done
node "$work/journey.mjs" orders
node "$work/compare.mjs" "$OUT/downloads/V1.json" "$OUT/downloads/V2.json" "$OUT/downloads/restored.json"
node "$work/journey.mjs" legacy
node "$work/keys.mjs"
node "$work/branches.mjs"
node "$work/switch.mjs"
```
