# 验收变更与审核

## 开始开发前

按 [任务模板](../issue_template.md) 约定可核对的结果，预期来自业务口径。例如同一笔 2,500 元实收已核销 2,000 元，结算可以只纳入 2,200 元，公司实收、核销和旧版本均不变。先判断旧断言冲突来自业务变化、定位变化还是产品缺陷。独立验收方核对新旧预期，保留仍成立的断言。

## 修复与回归

在能可靠定位问题的最早一层防止重犯。结构限制优先用类型、约束或 Lint，金额关系用计算测试，权限、事务和并发用真实受限连接，界面关键路径用浏览器。资金、权限、历史缺陷第一次发现即补回归。能复现时用同一用例验证旧版按预期失败、修复后通过，不能用环境错误充当复现。记录例外原因和替代验证。

## 验收保护

[独立检查](../../.github/workflows/acceptance-integrity.yml) 从目标分支读取[审核器](../../scripts/check_delivery31_contract.py)，核对实际合并候选。受保护文件只能不变或精确匹配已审的整组差异，范围以审核器为准。新增用例、变更依赖和工作流也需预审。

提交前可在合入最新 main 的候选分支从根目录预检。先按 [README](../../README.md) 运行相关测试。

```bash
set -euo pipefail
git fetch origin main
base=$(git rev-parse origin/main)
git merge-base --is-ancestor "$base" HEAD
git show "${base}:scripts/check_delivery31_contract.py" | python3 -I - "$base" HEAD
```

需要更新时，验收方核对路径、前后 Git 对象、模式和状态，独立运行正反例，通过单独的维护 PR 登记精确差异。旧版会拦截对自身的修改，维护方须证明失败仅来自预期自保护，核验候选审核器和既有回归，按 [#62](https://github.com/tianpeiyan/TradeFinance/pull/62) 的受控流程处理。禁止关闭检查、放行整个目录或由产品 PR 批准自己的变更。

## 合并决定

按 [交付模板](../pull_request_template.md) 交验。评审者核对 Issue、完整差异、测试是否实际执行及高风险反例。对照最新主分支和 PR 提交检查合并候选，单独在 PR 记录核验范围、结果、未覆盖项和结论。只合并已审提交，提交或基线变化后重验。

- [demo-gate](../../.github/workflows/demo-ci.yml) 执行原单机版检查、构建、集成和浏览器验收。
- acceptance-integrity 使用可信基线独立判断受保护变更。
- 从 [#67](https://github.com/tianpeiyan/TradeFinance/issues/67) 首次交付数据库开始，database 每次运行隔离 PostgreSQL 16 验收，含迁移失败与重试、受限账号、真实并发和非空恢复。

必需检查缺失、跳过、取消、失败或属于旧提交时，产品 PR 不合并。恢复前后都要有已提交的业务事实，不能只比较两边空表的行数。

## 原因及历史依据

- [#32 迁移登记原文](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31/contract.md)与 [#37 变更](https://github.com/tianpeiyan/TradeFinance/issues/37)解释为何保留金额判断、调整控件与相似交易规则。
- [#39](https://github.com/tianpeiyan/TradeFinance/pull/39)修复本地通过但 CI 传入 `HEAD` 失败的问题。现在审核器自测覆盖该调用方式。
- [R0 第 8 节](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0/implementation.md#8-独立验收与合并治理)及[历次精确审查记录](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31-governance)保留当时的决策与文件清单。
