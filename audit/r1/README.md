# R1 · 独立采购、付款与备份恢复

[Issue #45](https://github.com/tianpeiyan/TradeFinance/issues/45) · [验收契约](../../docs/reconstruction-r0/acceptance.md) · [操作指南](../../docs/delivery-31/guide.md)

产品提交 `486cf82c721ef9aa22fddef98cb1a9d345cc9b42`，同步的 main 为 `282cc8821003ff39b03391da3658031f84e6dd29`。后续证据提交只涉及本目录。原验收有失败，独立审核待办，不能合并。全部样本、凭证和截图均为合成数据。

## 一笔货款从头到尾

在空白 Chromium 中建供应商，上传采购合同，审批 ¥42,000 采购和 ¥18,000 付款申请。此时没有销售订单。登记实付并刷新，再建立及审批 USD 10,000 的销售订单 A。先取消关联并核对仍无归属，再确认关联并刷新。[操作脚本](browser.mjs) 通过页面办理，读取看板文字并核对本地保存。[浏览器原始输出](browser.log) 记录每一步对应的值。

| 读取位置 | 先支付，尚未关联 | 关联 A 并刷新 |
| --- | ---: | ---: |
| 公司实付本金 | [¥18,000](screens/05-before-company.png) | [¥18,000](screens/08-after-company.png) |
| 订单 A 已付 | [¥0](screens/05-before-A.png) | [¥18,000](screens/08-after-A.png) |
| 待确定订单归属货款 | [¥18,000](screens/05-before-waiting.png) | [¥0](screens/08-after-waiting.png) |
| 采购合同未付 | [¥24,000](screens/04-unbound-purchase.png) | [¥24,000](screens/07-bound-purchase.png) |
| 本次申请待付 | ¥0 | ¥0 |
| 实付笔数 | 1 | 1 |

T03、T04 的 [审批](screens/02-approval.png)、[登记实付](screens/03-payment.png)、[关联确认](screens/06-bind.png) 可逐张核对。实付 `actual-4`、份额 `fund-5`、日期 2026-12-03、原币 1,800,000 分及汇率 1 保持不变。付款记录逐字段比较只允许有效份额的销售归属改变。相应申请行同步指向 `sale-7`。

- T01 在[供应商档案](screens/01-bank.png)分别录账户名、账号和开户行。修改主档后，[原付款](screens/09-snapshot.png)仍显示 `DEMO-ACCOUNT-001`。申请计划现金，实付改为银行转账。新登记无计划时页面默认选中可修改的银行转账。旧付款缺少方式则显示「未记录」。
- T02 [手填收款方](screens/10-manual.png)完成直接费用 A 微信 ¥1,800、B 二维码 ¥900，另登记自定义方式 ¥25。[刷新后的付款列表](screens/11-methods.png)和独立浏览器恢复后数据一致。客户档案共两条，临时收款方均未建档。
- T05 在[业务自检](self-check.mjs)中拒绝无权、不存在、已发生审批后选择未批销售和跨单改绑。另测保存失败、重复及并发确认，检查全部状态、ID 和依据版本。绑定前后的拆分、撤销父份额、旧结算及后续更正均经过导出恢复。两份不同采购共用一笔 USD 0.03 实付，按 7.5 历史汇率分别保留 ¥0.08 和 ¥0.15。手续费 ¥0.08 只计入公司，合计支出 ¥0.31。每份采购最多关联一单。

## 旧备份核对

[原版恢复输出](raw/v1.log)来自上述 main 的代码。[R1 自检输出](raw/r1.log)含同一批文件的 SHA-256、迁移前后逐笔金额、日期、汇率和实付手续费。逐字段比较整个业务状态，只补充明确列出的空字段与缺失标记，包括更正前记录。原附件字节、旧银行文本、订单引用、范围和历史结算均参与比较。下表为升级前后相同的人民币结果。

| 文件 | 收款 | 付款本金 | 手续费 | 实收退税 | 历史结算结果 |
| --- | ---: | ---: | ---: | ---: | --- |
| [B1](../../acceptance/fixtures/b1-legacy-coverage.json) | 600 | 0 | 0 | 0 | 600、0、0 |
| [B2](../../acceptance/fixtures/delivery31/legacy-b2.json) | 900 | 0 | 0 | 0 | 800 |
| [S2](../../acceptance/fixtures/delivery31/legacy-s2.json) | 42,600 | 90,400 | 0 | 0 | 15,480、5,480 |
| [冻结版合成备份](synthetic-v1.json) | 98,000 | 71,005.23 | 0.08 | 6,000 | 35,000、33,000 |

- T24 通过真实导入对话框恢复合成备份，下载升级前副本逐字节核对。SHA-256 为 `f80a5faa1901b693d2327de82c9fc30e1b16bfbe004738c4a04f59c7dc22dbe3`。[原有 7 笔付款](screens/12-legacy.png)保留未知方式。对旧申请 `DEMO-V1-APP` 续付 ¥2 后本金合计 ¥71,007.23，账号仍为 `0001`。再导出并在新浏览器环境恢复、刷新，[共 8 笔](screens/13-continued.png)，两个历史结果不变。
- T25 四份旧备份分别手动导入和自动恢复，对比两条路径，再重开 v2。破坏版本、采购引用、金额范围、附件、份额或关联记录会被拒绝。升级原件副本或主存储写入失败时保留原数据。使用原本地键，最近一次成功升级的原文保存在同站点额外的 `.before-v2` 键。升级前需留出足够浏览器空间。
- [合成数据生成程序](generate-v1.mjs.txt)在冻结版本下运行，生成时间会随重跑改变。核对此次具体字节请用已提交的 JSON 和[原版回放程序](replay-v1.mjs.txt)。

## 原始测试与审核交接

[仓库检查、工具版本、Lint、构建和可信基线检查](raw/verification.log)均通过，实际受保护变更为 0。R1 补充检查 13/13 和浏览器主流程通过。下列四份日志保留标准输出和错误输出的原始字节，用 `gzip -dc` 解压。每套均执行全部用例。

| 环境 | Node 集成 | Chromium |
| --- | --- | --- |
| main 原验收，退出码均为 1 | [70 通过，65 失败](raw/run-node.log.gz) | [65 通过，20 失败](raw/run-e2e.log.gz) |
| 隔离副本，使用未批准差异，退出码均为 0 | [135 通过，0 失败](raw/candidate-node.log.gz) | [85 通过，0 失败](raw/candidate-e2e.log.gz) |

原集成中 58 项在创建实付时缺少必填方式，3 项断言版本等于 1，4 项要求升级后整份状态与旧版字段集合完全相同。原 Chromium 有 14 项因合成付款缺少方式而中断，6 项仍断言版本为 1。这些中断后的步骤不能计作原套件已通过。

### 请独立验收方审阅

[20 个文件的候选差异](acceptance-candidate.patch)仅供核对，按文件列出原始和候选完整 blob 及模式。补丁 SHA-256 为 `ca546ecb45909b8ad191f8619f3206938c303acfd20c02a20640ec6ac6822daf`。它没有应用到本分支，CI 不加载该文件。候选为合成新付款显式指定方式，将新导出版本预期改为 2，并保留旧状态的全量深比较，只给期望数据补上 v2 的空字段和历史缺失标记。旧 JSON、历史原文、金额、身份、手续费、审批、分配及更正断言保留。

请验收方依 [R0 第 8 节](../../docs/reconstruction-r0/implementation.md#8-独立验收与合并治理)独立核定预期及正式新增用例，复核每项差异和完整回归。若需调整可信清单，由验收维护者另行审批和提交。产品自检与隔离试跑不构成批准。

### 复现

在已有锁定依赖和 Chromium 的项目中，从产品提交及其证据提交运行。原验收使用 4173 时需该端口空闲。本次为保留已有服务，在两个临时副本中使用[端口配置原文](ports.cjs.txt)，仅重定位工作目录、端口和结果目录。原验收使用 47145，隔离候选使用 47146，均沿用单 worker、零重试配置。两个副本的 `src` 均与产品提交一致。下列命令中浏览器主流程需要另一个终端保持本地服务。

```sh
python3 scripts/check_repo.py
npm run lint
npm run build
node --test audit/r1/self-check.mjs
node --test acceptance/integration/*.test.mjs
npm exec -- playwright test --config=acceptance/playwright.config.cjs
git apply --check audit/r1/acceptance-candidate.patch
npm run dev -- --host 127.0.0.1 --port 4173
# 另一个终端
node audit/r1/browser.mjs http://127.0.0.1:4173 "$(mktemp -d)"
```

用临时目录重放原版，保留当前检出和浏览器数据。

```sh
legacy=$(mktemp -d)
git archive 282cc8821003ff39b03391da3658031f84e6dd29 src acceptance | tar -x -C "$legacy"
cp audit/r1/replay-v1.mjs.txt "$legacy/replay-v1.mjs"
cp audit/r1/synthetic-v1.json "$legacy/"
(cd "$legacy" && node replay-v1.mjs)
```
