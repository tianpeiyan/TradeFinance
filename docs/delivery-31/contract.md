# 验收变更与审核

产品改动遇到旧断言冲突时，先分清业务决定变更、界面定位变化和产品缺陷。例如取消同日同额拦截，不代表取消银行身份防重。独立验收方在实现前列明新旧预期、新用例及保留的金额、历史和失败回滚检查。产品实现沿用同一业务入口，不从实现生成预期。

[可信基线检查](../../.github/workflows/acceptance-integrity.yml)从基线读取[审核器](../../scripts/check_delivery31_contract.py)。受保护文件只能保持不变或精确匹配已审的整组差异。确需迁移时，独立复核路径、前后 Git 对象、模式和状态，经单独的治理维护 PR 处理。产品 PR 不能自行放宽验收或修改批准范围。

[Demo CI](../../.github/workflows/demo-ci.yml)在实际合并候选上执行产品验证。合并前同时核对 `demo-gate` 和 `acceptance-integrity`，确认对应最新提交。分支预检或单独复跑某一步不能替代完整结果。

## 原因及历史依据

- [#32 迁移登记原文](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31/contract.md)与 [#37 变更](https://github.com/tianpeiyan/TradeFinance/issues/37)解释为何保留金额判断、调整控件与相似交易规则。
- [#39](https://github.com/tianpeiyan/TradeFinance/pull/39)修复本地通过但 CI 传入 `HEAD` 失败的问题。现在审核器自测覆盖该调用方式。
- [R0 第 8 节](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0/implementation.md#8-独立验收与合并治理)及[历次精确审查记录](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31-governance)保留当时的决策与文件清单。
