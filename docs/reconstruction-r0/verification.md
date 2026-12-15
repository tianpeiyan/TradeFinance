# R0 验证记录

日期：2026-12-15。产品审计基线 `7d198c4f889589e440412c531aa3ead7d8628977`。

## 已验证

| 项目 | 证据与结论 |
|---|---|
| 主分支身份 | GitHub `main...main` 比较及本地检出均为上述提交 |
| 基线 CI | [Demo CI run 49240829634](https://github.com/tianpeiyan/TradeFinance/actions/runs/49240829634)，`push` 对应上述确切 SHA，completed / success |
| 仓库检查 | `python3 scripts/check_repo.py`，通过 |
| 当前产品集成基线 | `node --test acceptance/integration/*.test.mjs`，135 tests，135 pass，0 fail / skipped / todo |
| Lint | `npm run lint`，通过 |
| 构建 | `npm run build`，通过，Vite 7.3.8，56 modules transformed |
| R0 固定算例 | `node docs/reconstruction-r0/verify-scenarios.mjs`，145 项引用/算术比较通过；定义 32 项待实施场景，不表示新产品测试通过 |
| 文档独立复核 | 对源码影响及模型/迁移进行独立只读复核；已补逐订单行非负、稳定行 ID、合同变更不重算旧应收、行折算汇总规则 |
| 改动范围 | 仅 `docs/reconstruction-r0/`；运行代码、既有 acceptance、工作流、依赖及审核器均未修改 |

本地执行环境为 Node v24.24.0。仓库要求 Node 22.12+，GitHub 现有 CI 使用 Node 22；R0 PR 仍执行原门禁，不能以本地版本代替 CI 环境判断。

## 不混淆的状态

- 135 项是**重构前产品基线**通过，不是 R1—R4 新能力已通过。
- 145 项是**设计数据的确定值自检**，不是正式集成、浏览器、数据迁移或部署测试。
- 本次没有修改运行界面，没有以文档示意或算例脚本充当真实浏览器操作证据；R0 PR 的现有 CI 运行结果由 PR 实时记录。
- GitHub 分支保护配置读取返回 `403 Resource not accessible by integration`。已核对工作流内容和具体运行成功，未确认管理员配置的 required-check 列表；不声称修改或验证过该管理设置。
- 后续正式验收新增/修改仍需独立审查与可信批准。本轮没有改审批清单、关闭检查或跳过旧测试。
- R1—R6 任务已建立，尚未执行；目标电脑部署及老板真实订单试用尚未开始。

原始日志由本轮执行环境和 PR CI 提供；本文件记录命令、环境、精确基线与结论。公开材料仅为合成算例，没有老板的真实订单、银行资料或评审原始录音。
