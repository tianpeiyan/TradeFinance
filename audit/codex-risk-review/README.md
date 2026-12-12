# 2026-12-12 业务风险独立复现资料

业务源码基线：`5bb0a7d6790832a3c200801b2b911f9b2db1418a`。本资料提交只新增审查文档、合成样例及独立复现探针，不修改产品源码、既有验收或 CI。

报告：[`docs/audits/codex-risk-review-2026-12-12.md`](../../docs/audits/codex-risk-review-2026-12-12.md)。具体修复合同以关联 GitHub Issue 的目标、业务规则及验收矩阵为准；其中对旧付款受控例外、退税最小身份和采购默认策略作了进一步明确。

## 证据等级

- 四份探针已在原始审查工作树以 Node v24.24.0 执行，并保存原始输出。本提交只将相对 import 路径适配到仓库内目录。
- `identity/control-model-repro.mjs` 调用真实 UI 回调、草稿服务和业务 API，但控件是最小模型，不是浏览器。
- 其他探针运行真实业务 API / 视图函数。生成的 HTML 是视图输出，不是浏览器截图。
- 本轮未完成真实 Chromium E2E；不得把这些输出或旧 CI 结果当作本轮浏览器通过证据。修复 PR 必须执行 Issue 要求的真实浏览器旅程。
- 所有客户、合同、资金、附件和样例均为合成数据。

## 复核方式

在独立目录检出本证据提交，从仓库根目录执行。脚本会写入自身目录中的 JSON / HTML；不要覆盖重要的手工试用会话。

```sh
node audit/codex-risk-review/identity/repro.mjs
node audit/codex-risk-review/identity/control-model-repro.mjs
node audit/codex-risk-review/payments/reproduce.mjs
node audit/codex-risk-review/finance/repro.mjs
```

`identity/repro.mjs` 将结果写到标准输出，对照 `identity/repro-results.json`。其余探针在各自目录记录结果。可导入样例为 `payments/b06-b07.json`、`payments/b05-two-contracts.json`、`payments/u03-paid-contract.json` 和 `finance/fixture-f01-f05.json`。

这些探针有意观察或断言**旧缺陷存在**，不是修复后的通过门禁。修复后应按 Issue 中独立给定的正确金额及反例新增回归；不要为了让旧缺陷探针保持通过而保留错误。

## 开发分支与验收约束

此分支用于固定审查证据，不要求合并，也不要作为修复分支的产品基线。按 Issue 依赖顺序，从最新 `main` 建修复分支，分别提交 PR。

现有 CI 保护既有 `acceptance/`、工作流和 `scripts/check_repo.py`。Codex 只新增测试，保留原断言；若已批准的语义变化确实需要维护旧选择器，由 ChatGPT 验收方单独处理。

已验收的 B1-09 允许经逐项核对、记录不同真实交易依据的付款例外；规范化与备份校验不能误伤该契约。不得静默删除历史资金、合并记录或重算已保存结算。
