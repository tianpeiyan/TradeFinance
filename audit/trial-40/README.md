# TradeFinance 实操复核 · Issue #40

2026-12-14 · [Issue #40](https://github.com/tianpeiyan/TradeFinance/issues/40) · [草稿 PR #41](https://github.com/tianpeiyan/TradeFinance/pull/41) · [仅本轮改动](https://github.com/tianpeiyan/TradeFinance/compare/68f6a319669a35af4542a6d0fc40c7f961eca727...02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6)

**尚未通过独立验收。** 业务 125/135，浏览器 78/85。下列人工分析及补充操作不改变原结果。[逐项对照 10 个业务和 7 个浏览器失败点](differences.md) · [Q01—Q15 复核范围](coverage.md)

| 版本 | 产品及操作 | 证据 |
| --- | --- | --- |
| 修改前 | [#36 的 68f6a31](https://github.com/tianpeiyan/TradeFinance/commit/68f6a319669a35af4542a6d0fc40c7f961eca727)，单独构建 | [26 张图](before) · [步骤](logs/before.log) · [合成账套](before/order.json) |
| 本轮 | [02dddbd](https://github.com/tianpeiyan/TradeFinance/commit/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6)，与本地被测文件树 `47730d7376affbd02c6832a8d99f0c8caaaa7976` 一致 | [27 张图](after) · [步骤](logs/after.log) · [合成账套](after/order.json) |
| 补充操作 | 独立浏览器上下文，导入本轮保存的测试账套后扩展核对 | [11 张图](extra) · [步骤](logs/extra.log) · [合成账套](extra/extra.json) |

使用本地 Vite 生产构建和 Chromium。两个版本均从空账开始，以 1440 × 900 的窗口在真实页面创建客户 ABC Trading、供应商启航工厂、货代环宇物流及订单 TEST-S001。旧版需填写说明才能继续，新版在对应位置留空。补充操作用 1366 × 768，部分截图为全页。数据、银行参考号及文本附件均为合成样本。导入会替换当前本地演示数据，请使用隔离的浏览器配置。

## 五项问题前后对照

| 场景 | 修改前 | 本轮及核对结果 |
| --- | --- | --- |
| 1. 关闭并重开 | [顶部恢复提示](before/01-draft.png) | [静默恢复](after/01-draft.png)，[附件仍在](after/01a-attachment.png)，[主动放弃](after/01b-discarded.png)后单号和附件清空。取消后销售订单数为 0。 |
| 2. 普通更正与补录 | [合同](before/04-contract.png) · [补录](before/05-payment.png) · [关联](before/07-associate.png) | [合同](after/04-contract.png) · [补录](after/05-payment.png) · [补关联](after/07-associate.png) · [更正付款](after/10-correct.png) · [收款](after/18-receipt.png) · [退税](after/19-tax.png)。均以空说明提交，未重新上传附件。旧合同原件保留，作废仍需原因。 |
| 3. 真实收款方 | [已切换单位，手填名称仍是旧值](before/08a-switch.png) | [选择环宇物流](after/08a-switch.png)，[详情和历史](after/11-history.png)、[付款列表](after/12-list.png)、[订单收支](after/15-order.png)一致，历史可查启航工厂。回单 BANK-40、REF-2500 与附件保留。 |
| 4. 错误关联 | [CNY 被标红](before/09-mismatch.png) | [错误定位收款方](after/09-mismatch.png)，显示启航工厂与环宇物流。选申请不改实际对象，失败后比对保存的数据完全相同。[手动改正后可保存](after/10-correct.png)。 |
| 5A. 正常预收 | [等待应收确认](before/03-deposit-tasks.png) | [工作台 0 项](after/03-deposit-tasks.png)，[订单已收 30,000](after/02-deposit.png)。应收确认后[从真实收款任务核销](after/16-ready.png)。 |
| 5B. 可选结汇关联 | [剩余可关联的三笔付款](before/21-no-false-tasks.png) | [工作台 0 项](after/21-no-false-tasks.png)，[明细可查余额 27,000](after/22-partial.png)。[待补手续](after/06-pending.png)、[待补合同和申请](extra/29-real-tasks.png)、[认领、未分配和币种核对](continue/34-fx-and-tasks.png)保持可办。 |

## 从误挂到保存结算

1. 采购合同 50,000 元，首付 30,000。将 ZF-C8A2F158 的 2,500 误挂到货款申请，[原申请待付 17,500](after/08-prior.png)。更正时选择直接费用、无合同和 FK-5ED36F71，保留启航工厂。系统拒绝保存，未改账。改为环宇物流后，[原申请待付恢复至 20,000](after/14-goods.png)，[物流申请已付 2,500、待付 0](after/13-logistics.png)。更正前后公司累计实付均为 32,500。再付货款 20,000。
2. 出运 95,000 加客户承担运费 3,000，JH-1DE513AB 应收 98,000。用 TEST-R001 定金核销 30,000，再收 TEST-R002 尾款 68,000，[未核销金额 0，已结清](after/17-cleared.png)。
3. 退税到账前 45,500，加实际退税 5,000。三笔付款均未关联结汇单时，[全订单预览为 50,500](after/20-unlinked.png)。随后只将首笔 30,000 中的 3,000 关联到结汇单。原实付仍是 30,000，可关联余额 27,000。
4. [保存 JS-40 第 1 版并刷新](after/23-version.png)，**98,000 − 50,000 − 2,500 ＋ 5,000 ＝ 50,500 元**。新旧版及补充操作账套均在新版本中重新导入并逐项比对，历史结算保持原值。

## 同类入口和失败时的数据保护

- [多项不符](after/10b-multiple.png)，分别核对[币种](extra/30-currency.png)、[订单](extra/30-order.png)、[采购合同](extra/30-purchase.png)和[付款类型](extra/30-nature.png)。错误后焦点落到实际字段，纠正后恢复预览。
- [代付信息和附件随草稿恢复](extra/24-third-party.png)，[空依据认领](extra/25-claim.png)，[确认单位后仍可追溯原手填名称和补录说明](extra/26-verified.png)。
- [321 拆成 100 和 222](extra/27-over.png)时提示第二行上限 221，未写入。[改为 100 和 221](extra/27-split.png)后可留空依据保存。[从订单关联已有付款](extra/28-existing.png)也可空说明提交。
- [金额和备份独立复算日志](logs/reconcile.log)覆盖错误银行流水、非法对象、超额、反向操作和快照。具体金额见[差异表](differences.md)。

## 验收执行记录

| 项目 | 实际结果 |
| --- | --- |
| 本地构建 | [仓库检查、lint、构建通过](logs/build.log)，增量空白检查通过，项目无单独的 typecheck 脚本 |
| 可信校验器 | [使用 main 的 679ad99 运行](logs/verify.log)，自检通过。相对 main 为原已审批的 41 项受保护变更，相对 #36 为 0 项 |
| 完整业务测试 | `node --test acceptance/integration/*.test.mjs`，[本地 125 通过、10 失败、0 跳过](logs/business.log)，[远端同样 10 项失败](logs/remote.log) |
| 完整浏览器测试 | `npm exec -- playwright test --config=acceptance/playwright.config.cjs`，本地 Node 24.24.0、Playwright 1.65.2，单 worker 运行约 9.4 分钟。[78 通过、7 失败，共 85 项](logs/browser.log) · [原失败现场](failures) · [原验收截图](suite) |
| GitHub Actions | [acceptance-integrity 通过](https://github.com/tianpeiyan/TradeFinance/actions/runs/49228797945/job/151447580539) · [demo-gate 失败](https://github.com/tianpeiyan/TradeFinance/actions/runs/49228797832/job/151447580185)。远端在业务验收阶段停止，浏览器安装和测试均跳过 |
| 补充检查 | [6 组中断场景](logs/continue.log)和[草稿恢复与跨订单分配](logs/silent.log)单独完成。属于开发自检，未计入正式通过数 |

公开日志将本机用户目录到项目根的路径替换为 `<repo>/`，整理了行末空白。证据分支仅承载复核材料，未修改原验收、财务期望、审批白名单、CI 或门禁。文件可用 [SHA256SUMS](SHA256SUMS) 核验。独立验收方仍需审定旧断言的迁移范围、复核补充证据并重新跑绿两项必需检查。主分支、#36 和总任务 #31 均未合并或关闭。
