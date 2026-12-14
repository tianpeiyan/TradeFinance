# TradeFinance #31 / #37 · 交付候选自检

本报告所有产品截图、浏览器回放和验收记录都对应 [PR #36](https://github.com/tianpeiyan/TradeFinance/pull/36) 的提交 [2642c007a077e18ce47239565c65dac3a3a442f8](https://github.com/tianpeiyan/TradeFinance/commit/2642c007a077e18ce47239565c65dac3a3a442f8)。2026-12-14 实测，使用合成数据。**本地通过，GitHub 门禁未通过，独立验收尚未完成。**

[从空白建档](screens/P01-units.png) · [收款待核销](screens/P03-credited.png) · [完成结算](screens/P04-verified.png) · [历史版本](screens/A11-history.png) · [操作回放](trace/) · [复验命令](commands.md) · [版本清单](versions.tsv) · [证据校验值](SHA256SUMS)

![构建预览中从空白创建三类单位并完成出口结算](screens/P04-verified.png)

## 测试与边界

| 项目 | 实际结果 |
|---|---|
| 仓库、Lint、构建、差异 | [通过](logs/checks.txt)。无独立 typecheck 脚本。财务样本、Playwright 配置、工作流和仓库检查器保持原样 |
| Node 集成 | [135/135](logs/business.txt)，零跳过。#38 在旧产品上失败的五例均通过 |
| Chromium | [85/85](logs/chromium.txt)，原配置单 worker，零重试，零跳过，约 4.4 分钟。含原 81 项和新增 4 项 |
| 额外实操 | [构建预览脚本](journey.cjs)使用隔离浏览器，空白建档至结算后刷新，再模拟本地存储写入失败及重试。[结果](logs/journey.txt) |
| 浏览器导出复算 | [8 份合成备份](exports/)以原始分值另算公司净收支，核对有效付款数、付款 ID 和历史完整对象。[结果](logs/reconciliation.tsv) |
| 真实页面 | 105 张场景截图，12 份 trace。另有 [89 张布局图及 4 组测量](layout/)，页面、弹窗水平溢出最大 0，脚本检查的关键金额未见遮挡。宽表按表格内滚动处理 |
| 环境 | [macOS arm64](logs/environment.txt)，Node 24.24.0、Playwright 1.65.2、Chromium 159.0.8154.6。双桌面尺寸、1280×800、390×844、原生 200% |
| GitHub | [demo-gate](https://github.com/tianpeiyan/TradeFinance/actions/runs/49198247147/job/151349341521) 第 3 步仓库检查通过，第 4 步禁止变更已有验收文件的保护失败。后续 Lint、构建、集成及 Chromium 没有执行。[实际步骤](logs/github-jobs.json) |

#38 已随交付分支快进整合到 #36，main 仍为 d55cf76。#35 的验证器能匹配 #38 的 30 份原始目标，拒绝本轮新增的真实控件变更。相对 #38 另改 25 份旧浏览器脚本、2 份集成的文案匹配和 1 份截图脚本，新增 3 份专项脚本。详见[逐项差异登记](https://github.com/tianpeiyan/TradeFinance/blob/2642c007a077e18ce47239565c65dac3a3a442f8/docs/delivery-37/controls.md)和[精确版本比较](versions.tsv)。保留门禁，需验收方独立审查实际文件版本和 #35 的首次治理。主分支未合并，#31 仍开放。

## Q01—Q15 覆盖表

| 编号 | 实际入口 | 2642c00 自检结果 | 浏览器证据 |
|---|---|---|---|
| Q01 | 销售订单详情 | 合同 100,000、约定定金 30,000，收 20,000 后还差 10,000。未确认应收时保留业务状态 | [定金](screens/Q01-partial.png) |
| Q02 | 采购合同、付款申请 | **已核实保留**。50,000 分付 30,000 和 20,000，合同未付和申请待付先各 20,000，后各为零 | [分付](screens/L09-same-payment.png) · [付清](screens/A04-paid.png) |
| Q03 | 财务看板三视图 | 日期筛选后净额 −2,000。当前往来隐藏期间条件，订单全程仍为 48,500 | [日期](screens/B05-date.png) · [往来](screens/D03-balances.png) · [订单](screens/D03-orders.png) |
| Q04 | 订单、采购和草稿 | 老板可改名、更正和删除无引用草稿。资金关联保留，可从原单更正 | [保护](screens/B06-protection.png) · [改名](screens/L08-history.png) |
| Q05 | 采购与订单付款申请 | 用途留空可提交并批准，采购合同附件保留 | [申请](screens/A03-approved.png) · [流程](trace/A01.zip) |
| Q06 | 申请关联已有付款、原付款补手续 | 2,000 由用户选定，关联后仍四笔付款，净额仍 48,500 | [申请端](screens/A10-link.png) · [付款端](screens/A10-from-payment.png) |
| Q07 | 工作台 | 30,000 分辨明川客户收款和启禾供应商付款。已到账的款项可直接核销 | [收付](screens/D02-parties.png) · [待核销](screens/L06-pending-cash.png) |
| Q08 | 订单、出运单生成结汇单 | 唯一出运预选，多来源不全选，95,000 加 3,000 确认 98,000 | [唯一](screens/A05-order.png) · [多来源](screens/Q08-two-sources.png) |
| Q09 | 出口结算 | 2,500 物流费归单即计成本，收到退税后 50,500，发生售后支出后 48,500，保留旧版 | [首次](screens/A08-first.png) · [历史](screens/A11-history.png) |
| Q10 | 原付款单、收款单和退税 | 独立更正分别得 48,700、47,500、48,000，误录作废分别回到 50,500 和 43,500 | [售后](screens/B01-result.png) · [尾款](screens/B02-result.png) · [退税](screens/B09-void-result.png) |
| Q11 | 全局、采购和订单申请付款 | 全局先选择类型，采购带货款，订单费用无误绑 | [全局](screens/D01-1440-application.png) · [费用](screens/C07-inline.png) |
| Q12 | 就地新建客户、供应商、货代 | 内部号自动可改，发票号留空。新增货代后 USD、7.3、302 和附件保留 | [原表单](screens/C07-inline.png) · [三类单位](screens/P01-units.png) |
| Q13 | 详情、输入、关闭与返回 | 超分定位，输入保留，返回原滚动和焦点。落盘失败有重试，无成功提示 | [超分](screens/B08-reject.png) · [保存失败](screens/L07-save-failure.png) |
| Q14 | 收款管理、订单、结汇单 | 金额只录一次。1,200 到账核销 1,000，多出的 200 可留客户或明确归本单预收 | [直接登记](screens/C01-direct.png) · [未分配](screens/C03-unassigned.png) · [预收](screens/C03-advance.png) |
| Q15 | 工作台、订单、收付款、结算、看板 | 主操作和明细分层，两个桌面尺寸实看，窄屏和原生缩放回归。体验待独立试用 | [工作台](screens/D01-1366-workbench.png) · [订单](screens/D01-1440-order.png) · [范围](screens/L05-scope.png) |

## L01—L12 自检

| 编号 | 从真实浏览器看到的结果 | 证据 |
|---|---|---|
| L01 | 全局可搜结汇单，订单带出客户和订单，结汇带出待核销金额，同一笔收款只填一次 | [全局](screens/C01-direct.png) · [订单](screens/L01-order-receipt.png) · [结汇](screens/A06-balance.png) |
| L02 | 付款单号自动生成，银行流水号独立，可留空。按银行流水号搜索时自动展开匹配号 | [付款](screens/L02-payment-identities.png) · [搜索](screens/S3-07-search.png) |
| L03 | 客户、供应商、货代按单位类型区分，原表单保留金额、汇率与附件 | [建档](screens/P01-units.png) · [供应商](screens/S3-02-restored.png) · [货代](screens/C07-inline.png) |
| L04 | 90,400 一笔货款显示一行，展开为 27,120 ＋ 63,280，能追溯采购合同、申请和结汇单 | [汇总](screens/L04-90400.png) · [展开](screens/L04-27120-63280.png) |
| L05 | 两笔 500 分别归本订单 300。部分结算收入 600，支出 150 与 300，结果 150。原收款 1,000、本单 800、未结算 200 | [跨单](screens/L05-two-orders.png) · [范围](screens/L05-scope.png) |
| L06 | 1,000 已到账待核销，核销后仍 1,000。80 公司间接费用无订单待办，净收支 920。合同 100,000 按最终应收 98,000 收齐 | [待核销](screens/L06-pending-cash.png) · [间接费用](screens/L06-no-unassigned-payment.png) · [收齐](screens/L06-cleared-order.png) |
| L07 | 无效输入保持可编辑。写入失败显示重试并保留原存档，修复成功与失败提示冲突。重试、刷新仍有 123.45 | [校验](screens/U1-invalid-tab.png) · [失败](screens/L07-save-failure.png) · [恢复](screens/L07-recovered.png) |
| L08 | 更改订单、结汇单、付款、银行流水号、往来单位、采购和申请后，旧版保留原资料和 −47,800。旧资料缺失处明确标注 | [变更记录](screens/L08-history.png) · [旧版](screens/D06-S2-V1.png) |
| L09 | 30,000 一笔含 10,000 和 20,000 两行，合同与申请余额均 20,000。另付 20,000 结清。售后关联已有付款未新增支出 | [两行](screens/L09-same-payment.png) · [四笔](screens/D01-1366-payments.png) |
| L10 | 50,500 → 48,500，旧版本可查。更正和作废按 B01—B09 分开核对 | [版本](screens/A11-history.png) · [回放](trace/A01.zip) |
| L11 | 旧版导入、继续记账、再导出导入、刷新，保留历史和附件。同日同额两笔 500 合计 1,000，完整银行身份冲突仍拦截 | [恢复](screens/D05-restored.png) · [两笔](screens/L11-two-receipts.png) · [防重](screens/S1-03-duplicate-blocked.png) |
| L12 | 1366×768 和 1440×900 的订单、收付款、工作台、看板、结算及表单已审看。另测 1280、390、原生 200%、键盘和减少动态效果 | [桌面](screens/) · [其他视口](layout/) |

## #31 的 39 个场景

[人民币主链与更正回放](trace/A01.zip)从空白开始。各更正用浏览器导入独立备份，避免上一个分支的金额污染下一个。另有[从空白办理的构建预览](trace/journey.zip)，先建海岚商贸、启航工厂和远洋货运。前者先付物流后补手续，实际仍有一项物流手续未补。后者先申请物流再付款，[工作台待办为零](screens/P05-clear.png)。两笔订单都确认了 98,000 的应收并收齐。

| 场景 | 核对结论 | 证据 |
|---|---|---|
| A01、A02 | 定金 30% 得 30,000，登记后差额为零，保留待确认应收状态 | [合同](screens/A01-contract.png) · [定金](screens/A02-deposit.png) |
| A03、A04 | 采购附件和空用途均保留。审批未生成现金，货款分付 30,000、20,000 | [第一次付款](screens/P02-paid-30000.png) · [第二次付款](screens/P02-paid-20000.png) |
| A05、A06 | 95,000 加收 3,000，先核销定金，尾款 68,000 保存后未核销为零 | [出运](screens/A05-shipment.png) · [尾款](screens/A06-balance.png) |
| A07、A08 | 98,000 − 50,000 − 2,500 ＝ 45,500。实际退税 5,000 后 50,500。理论退税 5,752.21 未重复计入 | [退税前](screens/A07-logistics.png) · [第一版](screens/A08-first.png) |
| A09、A10、A11 | 售后先付款 2,000 得 48,500。申请端、付款端各自关联都没有新增本金。两版金额、四笔付款和附件经刷新与导出复核 | [待更新](screens/A09-stale.png) · [关联](screens/A10-link.png) · [历史](screens/A11-history.png) |
| B01、B02、B03 | 售后改 1,800 得 48,700，申请待付 200。尾款改 67,000 得 47,500，未核销 1,000。售后误录作废回 50,500，申请待付 2,000 | [售后](screens/B01-confirm.png) · [尾款](screens/B02-balance.png) · [作废](screens/B03-result.png) |
| B04、B05、B06 | 采购更正 49,000 后超付 1,000，现金不变。日期与更名可追溯，删除空草稿保留有关联订单 | [超付](screens/B04-overpaid.png) · [日期](screens/B05-date.png) · [保护](screens/B06-protection.png) |
| B07、B08 | 物流 2,500 改归属，A 成本减少、B 成本增加，公司现金不变。多分配非法更正被拒，取消与失败均无半笔入账 | [转单](screens/B07-move.png) · [失败](screens/B08-reject.png) |
| B09 | 退税更正为 4,500 得 48,000。单独作废误录退税得 43,500。旧版均保持 | [更正](screens/B09-edit-result.png) · [作废](screens/B09-void-result.png) |
| C01、C02、C03 | 三入口单笔登记，客户未认领时保留待认领，超额 200 可选用途 | [已知](screens/C02-known.png) · [待认领](screens/C02-claim.png) · [超额](screens/C03-unassigned.png) |
| C04、C05 | 旧版 800、本次 900，100 多收待处理。多单核销、手改、超额拒绝与回退 | [旧](screens/C04-old.png) · [新](screens/C04-current.png) · [拆分](screens/S3-06-shared.png) |
| C06、C07、C08 | 付款类型按来源带入。就地建档失败也保留草稿与附件，自动单号可改，外部凭证允许留空 | [新增货代](screens/C07-inline.png) · [两种号码](screens/L02-payment-identities.png) |
| C09 | 按 #37 执行。独立两笔同日各 500，日期改回再刷新仍为两笔。完整银行身份冲突、双击与超分另测 | [同日两笔](screens/L11-two-receipts.png) · [冲突](screens/C09-blocked.png) · [超分](screens/S3-06-overflow.png) |
| C10、C11 | USD 1,000 ＋手续费 5，订单 7,200、公司 7,236。收 USD 3,000 和 7,000 共折 72,400，原币未核销 0，扣人民币 52,500 得 19,900。400 折算差额未重复计入，跨币种核销被拒 | [手续费](screens/C10-company.png) · [原币](screens/C11-FX.png) · [结算](screens/C11-result.png) |
| D01、D02、D03、D04 | 两个桌面尺寸各 7 张产品截图。收付方向、期间与全程区分，焦点、返回、附件和重试实测 | [同额收付](screens/D02-parties.png) · [看板](screens/D01-1366-dashboard.png) · [保存重试后](screens/L07-recovered.png) |
| D05、D06 | d55cf76 备份导入后旧版 15,480 和 5,480 未动，全单重提 42,600 − 90,400 ＝ −47,800。继续更正、收付并保存 −41,000，重导刷新，坏备份不替换现有数据 | [旧版一](screens/D06-S2-V1.png) · [旧版二](screens/D06-S2-V2.png) · [全单](screens/D06-current.png) · [回放](trace/D05.zip) |
| D07 | **未通过**。同一提交的本地实测完成，精确文件复核与正式 CI 仍是阻塞 | [验证器](logs/governance.txt) · [版本清单](versions.tsv) |
| D08 | **待独立验收**。开发侧已实操登记尾款、关联已有付款、更正、追溯结果。ChatGPT 独立验收和老板无提示试用另行记录 | [运行与操作指引](https://github.com/tianpeiyan/TradeFinance/blob/2642c007a077e18ce47239565c65dac3a3a442f8/docs/delivery-31/guide.md) |

## 审图反馈与剩余事项

- 搜索银行流水号时，曾出现命中记录却看不见匹配号码的问题。收款、付款和期间明细现在展开匹配号。已收齐的 98,000 订单没有按合同差额再催 2,000。预收预付与分批追溯单独展开，不计入必办项。
- 模拟存储写入失败时曾同时提示成功和失败。成功提示已推迟到写入完成，失败提示和重试按钮位于页头内，补验说明与正文不重叠。另调整了两个返回入口的间距。[失败](screens/L07-save-failure.png) · [恢复](screens/L07-recovered.png)
- 旧版没有记录的资料无法据现在的编号、凭证或备注还原。原币与实际汇率保留，历史缺失项显示「旧版未记录」。本次不扩展真实退款、银行直连、多人同步或生产权限。
- 此处记录开发侧自检。独立复核需对照 [#37](https://github.com/tianpeiyan/TradeFinance/issues/37) 和 [#32](https://github.com/tianpeiyan/TradeFinance/issues/32)，包含实际控件迁移、CI、四项无提示任务及老板试用。此前 [61 项失败的逐条归因](https://github.com/tianpeiyan/TradeFinance/blob/215f1efcf445f22b53673f4f3066af207962f9b0/audit/delivery-31-recheck/README.md)仅供历史对照，未混入本次测试结果。
