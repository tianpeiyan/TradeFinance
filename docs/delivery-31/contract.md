# 验收变更与审核

## 开始开发前

按 [任务模板](../issue_template.md) 约定可核对的结果，预期来自业务口径。例如同一笔 2,500 元实收已核销 2,000 元，结算可以只纳入 2,200 元，公司实收、核销和旧版本均不变。实现者先跑能区分正确与错误的最小验证。CI 运行时，评审者可并行核对差异、设计并执行不同的反例。查阅实际测试数量、跳过原因及日志。对同一候选已有的可信结果，评审者直接引用。仅在证据不足、环境差异、可疑失败或变更影响原结论时复跑相关项，并记录原因。先判断旧断言冲突来自业务变化、定位变化还是产品缺陷。独立验收方核对新旧预期，保留仍成立的断言。

## 修复与回归

在能可靠定位问题的最早一层防止重犯。结构限制优先用类型、约束或 Lint，金额关系用计算测试，权限、事务和并发用真实受限连接，界面关键路径用浏览器。资金、权限、历史缺陷第一次发现即补回归。能复现时用同一用例验证旧版按预期失败、修复后通过，不能用环境错误充当复现。记录例外原因和替代验证。

## 验收保护

[独立检查](../../.github/workflows/acceptance-integrity.yml) 从目标分支读取[审核器](../../scripts/check_delivery31_contract.py)，核对实际合并候选。受保护差异须为空、精确匹配整组登记，或仅包含下述新文件。原有断言、夹具、SQL 验收、依赖、测试入口、运行配置和规则的变更仍须独立预审。

### 随业务 PR 新增独立回归

仅限直接新增普通文件 `acceptance/regressions/<名称>.test.mjs`，名称为 1–80 个小写英文字母、数字或中划线，首字符为字母或数字。Git 状态必须为 A、模式 100644。禁止夹带其他受保护变更。合入后同样受保护。执行器也要求保留原路径，若确需改名或删除，须先单独维护执行器并核实覆盖。仅适用于无外部依赖的 Node 测试，参见[过期审批操作](../../acceptance/regressions/stale-sale-review.test.mjs)。

用 Node 24 在文件内直接注册 `node:test` 用例。已有回归和单机验收在不同的执行机运行。只有 PR 新增回归文件时才另开执行机。审核器只读取 Git 对象。执行器按文件核对内容、实际事件与计数，空文件、跳过、待办或提前退出不能代替通过。评审者仍须核实断言能否发现目标错误。

需要预检时，在包含最新 main 的候选分支从根目录按需执行以下命令。仅在本地基线落后时执行 `git fetch origin main`。

```bash
set -euo pipefail
base=$(git rev-parse origin/main)
git merge-base --is-ancestor "$base" HEAD
git show "${base}:scripts/check_delivery31_contract.py" | python3 -I - "$base" HEAD
node scripts/run-regressions.mjs "$base" new
node scripts/run-regressions.mjs "$base" existing
```

### 更新既有验收

先复核口径，待受保护差异稳定后，验收方核对路径、前后 Git 对象、模式和状态，独立运行正反例，通过单独的维护 PR 一次登记精确差异。登记后如再改受保护内容，须重新审核登记。旧版会拦截对自身的修改，维护方须证明失败仅来自预期自保护，核验候选审核器和既有回归，按 [#62](https://github.com/tianpeiyan/TradeFinance/pull/62) 的受控流程处理。禁止关闭检查、放行整个目录或由产品 PR 批准自己的变更。

## 检查与合并

按 [交付模板](../pull_request_template.md) 交验。评审者核对 Issue、完整差异、测试是否实际执行及高风险反例。对照最新主分支和 PR 提交检查合并候选，单独在 PR 记录核验范围、结果、未覆盖项和结论。只合并已审提交，提交或基线变化后重验。同一账号的分工记录不代表不同身份批准，GitHub 检查也不会自动启动 AI 复审。

- [demo-gate](../../.github/workflows/demo-ci.yml) 汇总仓库检查、Lint、类型检查（如适用）、构建、集成、独立回归和适用的浏览器验收。另从基线核对保护规则。
- acceptance-integrity 使用可信基线独立判断受保护变更。
- [database](../../.github/workflows/database.yml) 在每个 PR 上运行隔离 PostgreSQL 16 验收，含迁移失败与重试、受限账号、真实并发和非空恢复。

只有基线[范围规则](../../scripts/ci_scope.py)确认整个合并差异仅含列明的普通文档或独立数据库代码，才省略单机浏览器安装、执行和上传。删除、改名、模式变化、未知路径、测试、配置、依赖或单机改动走全量。差异读取失败阻断。手动运行 Demo CI 时执行完整单机套件。单机开始使用正式服务前撤销数据库豁免。仅取消同一 PR 被新运行取代的旧任务。

主分支推送时，Demo CI 和 database 分别[核对 PR 证据](../../scripts/reuse_ci.py)。只复用同仓库、同基线、同源提交的双亲合并。三项工作流最近结果须全部成功，两个测试工作流记录的合并候选须相同，候选双亲和完整文件树须与实际合并一致。复用时摘要给出原运行链接，按该 PR 实际适用的范围认定通过。直接推送、压缩合并、历史证据缺失、失败、接口异常或任何不一致都重跑全量。PR 自身不能复用旧结果。工作流名称中的 PR 编号和提交用于核验，变更格式须同步更新验证器。

浏览器默认 3 个进程、零重试。成功时查日志和摘要，失败时上传一份报告（含失败轨迹和截图，缺少报告时退回原始结果）。复核或发布需要全部轨迹时，在 Actions 手动运行 Demo CI，或本地用 `TF_FULL_EVIDENCE=1 npm exec -- playwright test --config=acceptance/playwright.config.cjs`。手动运行不能代替 PR 必需检查。

必需检查缺失、跳过、取消、失败或属于旧提交时，产品 PR 不合并。恢复前后都要有已提交的业务事实，不能只比较两边空表的行数。

合入后观察前 5–10 个 PR，分别记录提交到 CI 完成、到实质性审查结论、复核通过到合并的时间，以及误判、漏检、偶发失败和额外维护 PR。快速路径目标 90 秒内，全量目标约 3–4 分钟。若发现漏检，立即恢复全量并补分类反例。删除或合并测试前，核对独有断言，并用历史缺陷或故障注入验证剩余用例能拦住同一错误。

## 原因及历史依据

- [#32 迁移登记原文](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31/contract.md)与 [#37 变更](https://github.com/tianpeiyan/TradeFinance/issues/37)解释为何保留金额判断、调整控件与相似交易规则。
- [#39](https://github.com/tianpeiyan/TradeFinance/pull/39)修复本地通过但 CI 传入 `HEAD` 失败的问题。现在审核器自测覆盖该调用方式。
- [R0 第 8 节](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0/implementation.md#8-独立验收与合并治理)及[历次精确审查记录](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31-governance)保留当时的决策与文件清单。
