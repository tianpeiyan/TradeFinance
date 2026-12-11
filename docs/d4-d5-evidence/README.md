# Issue #13 验收证据

所有操作使用合成客户、合同、资金及凭证。截图由真实 Chromium 会话通过界面录入并核对后取得。

- 证据分支父提交（实现分支）：`6f481b7dfd78bdb75be84a5988668303de86860f`
- 实现方自检的 Git tree：`97fe4bee452dd5077e805a41e218e9f121e04e3e`
- 源码 `src/` tree：`443b313b81a2d49ea70d1a40908ebd6bd8d4353b`
- 独立验收 `acceptance/` tree：`989561fd6e18d5ec5b5f108db0a8c238f83672e3`
- 先行验收基线：`e339eeacb270f7edb6eabd8a3b0211a7b76182d8`。测试、样例、验收合同、检查脚本和 CI 工作流与该基线相同。

可通过 `git diff --exit-code 6f481b7dfd78bdb75be84a5988668303de86860f HEAD -- src/ acceptance/ docs/acceptance/ .github/workflows/ scripts/check_repo.py` 验证本证据分支与实现分支内容一致。

## 操作截图

| 场景 | 核对结果 | 截图 |
| --- | --- | --- |
| B/C 双层撤销 | 原到账 ¥100,000，先撤正式归集时未分配仍是 ¥20,000，再撤订单分配后是 ¥70,000 | [撤销前](01-bc-before-reversal.png) · [撤正式归集后](02-bc-after-formal-reversal.png) · [撤订单分配后](03-bc-after-order-reversal.png) |
| 实付后补关系 | 同一流水 ¥5,000，原付款日为 2026-05-20，后补采购与申请后待分配归零，公司实付总额保持 ¥5,000 | [补录时](04-exceptional-before-link.png) · [关联后](05-exceptional-after-link.png) |
| A 出口结算 | 首版 ¥35,000，后续已付售后 ¥2,000 归集后首版待更新，新版 ¥33,000，理论退税 ¥6,902.65 | [旧版待更新](06-settlement-v1-stale.png) · [新版](07-settlement-v2.png) · [两版并列](08-settlement-history.png) |
| 公司资金日期 | 7 月实收 ¥68,000、实付本金 ¥60,000、净收支 ¥8,000；点金额后可打开原始流水，订单全周期实收仍为 ¥98,000 | [日期筛选](09-july-date-filter.png) · [资金下钻](10-july-fund-drill.png) |
| 外币原币余额 | USD 10,000 应收按 6.70；实收按 6.75 / 6.85 折合 ¥68,200；原币未收为 0，人民币折算差异 ¥1,200 | [外币核销及来源](11-fx-original-balance.png) |

## 原始日志

| 命令 | 输出 |
| --- | --- |
| `python3 scripts/check_repo.py` | [仓库检查](logs/repo-baseline.txt) |
| `npm run lint` | [Lint](logs/lint.txt) |
| `npm run build` | [构建](logs/build.txt) |
| `node --test acceptance/integration/*.test.mjs` | [33 组全部通过，0 跳过](logs/integration.txt) |
| `npm exec -- playwright test --config=acceptance/playwright.config.cjs` | [11 条 Chromium 旅程全部通过](logs/browser.txt) |
| 独立界面补充自检 | [操作日志](logs/operation-evidence.txt) |
| `shasum -a 256` 检查先行验收与样例 | [基线哈希](logs/acceptance-sha256.txt) |

本地 Chromium 通过 `npm exec -- playwright install chromium` 安装检查。补充操作脚本供复现截图，独立验收仍以仓库原始入口执行。复现时把 [verify-ui.mjs](verify-ui.mjs) 放在名为 `TradeFinance` 的检出目录旁边，在该项目目录运行 `npm ci`、`npm run dev -- --host 127.0.0.1 --port 4195 --strictPort`，再从项目的上一级运行 `node verify-ui.mjs evidence`。
