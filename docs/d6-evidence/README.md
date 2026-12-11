# Issue #16 D6 操作证据

应用提交为 `f73e67ad17d17431a90e85119b0a5694c16867ef`，本地验证的 Git 树为 `5ce3f27275a901ddb67d2b912e21cc273ad6e75b`。开发分支从先行验收继续，保留验收提交 `0d0e2df6df1e7f6e26ea64745694dc910dd1d635`。截图、备份回放和附件都使用合成数据。[Issue #16](https://github.com/tianpeiyan/TradeFinance/issues/16) · [D6 验收合同](../acceptance/d6.md) · [先行验收](../acceptance/d6-baseline.md)

首轮 GitHub CI 在 Node 22.23.5 发现附件文件名丢失。用同版本复现后，业务快照改为保留文件名、MIME 和修改时间的附件复制。修复后用 Node 22.23.5 和 npm 10.9.9 重跑了全部累计验收与补充操作。[首轮 CI](https://github.com/tianpeiyan/TradeFinance/actions/runs/48724694683) · [修复前复现](node22-before-fix.log)

## 累计验收

| 检查 | 结果及原始输出 |
| --- | --- |
| `npm ci` | 通过。[安装输出](npm-ci.log) |
| `python3 scripts/check_repo.py`、`npm run lint`、`npm run build`、`git diff --cached --check` | 通过。[仓库检查及构建输出](repo-lint-build.log) |
| `node --test acceptance/integration/*.test.mjs` | 原 33 组和 D6 新 6 组全通过，0 跳过。[39 组原始输出](integration.log) |
| `npm exec -- playwright install chromium` | 退出码 0，本机已有对应 Chromium，命令无输出。 |
| `npm exec -- playwright test --config=acceptance/playwright.config.cjs` | 原 11 条和 D6 新 3 条全通过，23.3 秒。[14 条原始输出](playwright.log) |
| 补充 Chromium 回放 | 19 项结果，0 个页面未捕获错误。[逐项原始输出](browser-evidence.log) |
| 补充真实会话 API 往返 | 核对提前采购、补录已付的后补关系、手续费、撤销理由、有附件的负调整及提交与审批身份。[原始输出](domain-evidence.log) |

## 七个入口与业务结果

| 阶段 | 浏览器回放结果 |
| --- | --- |
| 场景入口 | 对话框提示替换并提供先导出入口。回放通过下拉框依次载入全部七阶段。[演示数据入口](screenshots/01-sample-entry.png) |
| A · 预收与采购首付 | 公司实收、实付各 ¥30,000。第一份 ¥50,000 采购已付 ¥30,000，两份采购未付分别为 ¥20,000 和 ¥10,000。预览理论退税 ¥3,451.33。[第一份采购](screenshots/02-a-first-payment.png) |
| A · 应收已确认，等待归集 | 应收 ¥98,000，归集界面已有两笔 ¥30,000 资金。勾选确认后，未收为 ¥68,000，实际收付仍各为 ¥30,000。[已有款项待归集](screenshots/03-a-existing-funds.png) |
| A · 首次保存结算 | 实收 ¥98,000，实付 ¥69,000，实际退税 ¥6,000，理论退税 ¥6,902.65，v1 ¥35,000。[逐项回放](browser-evidence.log) |
| A · 新增费用，旧结算待更新 | 实付 ¥71,000，当前差额 ¥33,000。重新开页仍可打开 ¥35,000 的 v1，显示待更新。重新提取后保存新编号，再刷新仍可查询两版。[重新开页的 v1](screenshots/04-a-stale-reopened.png) · [恢复后保存的 v2](screenshots/05-a-new-version.png) |
| A · 更新结算，保留历史 | 样例自身带 v1 ¥35,000 和 v2 ¥33,000。资金看板选 2026 年 8 月时期间收付为 0，全量合同、出运、应收保持 ¥100,000、¥95,000、¥98,000。清除后从 ¥98,000 下钻到原水单。[全量与期间](screenshots/06-period-versus-lifetime.png) |
| B · 准备练习撤销 | 任务卡点 B 打开实际订单。先撤 C 正式归集，水单未分配仍为 ¥20,000。再撤 C 订单分配，未分配变为 ¥70,000，刷新后保留原因与状态。真实到账 ¥100,000，公司付款 ¥51,000。[教学链接](screenshots/07-b-teaching-links.png) · [两层撤销后刷新](screenshots/08-b-reversals-restored.png) |
| FX · 美元已收齐 | 连续载入两次仍只有一张销售。两笔 USD 3,000@6.75 和 USD 7,000@6.85 可追溯，未收 USD 0，折人民币 ¥68,200，差异 ¥1,200。[原币和折算](screenshots/09-fx-original-currency.png) |

A、B、FX 的七个起点由销售、审批、出运、收付款、归集、退税和结算等应用操作建立。操作期间更改的数据随当前会话保存，重新载入同一阶段可重做。[教学任务说明](../demo-learning-guide.md)

## 恢复、权限与故障

- 员工 A 提交第一个含文件的订单时，回放暂缓附件读取。等待期间，员工再提交第二单，老板批准第一单。暂缓期间写入 0 次，放行后仅写一次并同时包含两单。刷新后第一单审批历史依次为员工 A、老板，第二单仍待审。员工界面未开放演示数据管理，API 也拒绝员工全量导出和载入。[有序保存日志](browser-evidence.log) · [权限与历史 API 回放](domain-evidence.log)
- 界面下载 JSON，载入 FX 替换，导入备份并刷新，重新下载 `synthetic-d6-ordered.txt`。两次均为 64 字节且逐字节相同，SHA-256 都为 `0e588edf13ec462ee8c709d14f5ab3001897bde568bc824ea7a70e2a2ad7b227`。[附件与审批历史](screenshots/10-attachment-and-employee-history.png)
- 启动时分别准备损坏 JSON `{"kind":`、备份版本 999 和读取此存储键时抛出 `SecurityError`。界面分别说明 JSON 损坏、版本不支持和无法读取。期间编辑只保留在内存，原保存字符串保持相同。导入有效包后可打开真实单号及附件，或明确重置并刷新得到持久化空白。[启动提示](screenshots/12-startup-recovery-required.png) · [三个启动场景](browser-evidence.log)
- 写入该键时模拟 `QuotaExceededError`。新水单 ¥123.45 已进入内存，实收 ¥100,123.45，可导出含新水单的备份，上次保存字符串仍完全一致。取消故障并重试保存后，刷新后仍可从看板查到该水单及到账日期。[保存失败](screenshots/13-save-failed-live-retained.png) · [重试后刷新](screenshots/14-save-retried-and-reloaded.png)
- 重置后重新打开，客户收支和结算列表恢复为空白。可继续使用此前下载的备份。[重置验收](playwright.log) · [重置日志](browser-evidence.log)

| 坏备份字段与输入 | 界面提示中的原因 |
| --- | --- |
| `sales[0].amount = -4321` | 金额、数量或汇率无效。 |
| `sales[0].date = "2026-02-30"` | 日期无效。 |
| `sales[0].customerId = "customer-99999"` | 引用了不存在的记录。 |
| `sales[0].attachments[0].bytes = "!bad-base64!"` | 附件内容无法解码。[拒绝提示](screenshots/11-invalid-import-preserves-session.png) |
| JSON `{"kind":` 或 `schemaVersion = 999` | 无法读取有效的 JSON 备份，或不支持此备份版本。 |

每次坏包导入时对话框保持打开。关闭并刷新后仍有原来两张订单。四次内部字段损坏的保存前后 SHA-256 均为 `0687065bbad8fc771718dadf9ae2b3c65cc3910ee8499e3124ba45f84cb4037a`，包含原来源版本。[输入、报错及前后哈希](browser-evidence.log)

## 复现与版本核对

在应用提交的 checkout 中运行累计验收命令。补充回放脚本存放在证据目录，复制为 `.mjs` 后从应用仓库根目录运行。浏览器回放通过界面办理业务，注入的故障只用于验证本地读取、写入和附件读取顺序。[浏览器回放脚本](verify-d6-browser.mjs.txt) · [会话 API 回放脚本](verify-d6-domain.mjs.txt)

```sh
git fetch origin codex/d6-issue-16-evidence-node22
git diff --exit-code f73e67ad17d17431a90e85119b0a5694c16867ef FETCH_HEAD -- README.md src/ acceptance/ .github/workflows/ scripts/check_repo.py docs/acceptance/ docs/demo-learning-guide.md
git diff --exit-code 0d0e2df6df1e7f6e26ea64745694dc910dd1d635 f73e67ad17d17431a90e85119b0a5694c16867ef -- acceptance/ .github/workflows/ scripts/check_repo.py docs/acceptance/ docs/demo-learning-guide.md

evidence_dir=$(mktemp -d)
git show FETCH_HEAD:docs/d6-evidence/verify-d6-browser.mjs.txt > "$evidence_dir/verify-d6-browser.mjs"
git show FETCH_HEAD:docs/d6-evidence/verify-d6-domain.mjs.txt > "$evidence_dir/verify-d6-domain.mjs"
npm ci
npm exec -- playwright install chromium
node "$evidence_dir/verify-d6-domain.mjs"
# 在另一个终端运行 npm run dev -- --host 127.0.0.1 --port 4196
DEMO_URL=http://127.0.0.1:4196 D6_EVIDENCE_DIR="$evidence_dir/screenshots" node "$evidence_dir/verify-d6-browser.mjs"
```

证据分支的直接父提交为应用提交。源码树为 `b0942af1b52b604b56a1b10ca318e595c9dac899`，验收树为 `d7bef4101e721f77b3936f405e98d807c6517ae0`，CI 工作流树为 `ef3053d8db5211782f156897d76b4cfba1bf5b9c`。[受保护文件和各截图的哈希](SHA256SUMS.txt)
