# 重构依据与验证记录

从 [#44](https://github.com/tianpeiyan/TradeFinance/issues/44) 或 [#50](https://github.com/tianpeiyan/TradeFinance/issues/50) 到达此处，请先看[现行需求](../requirements.md)、[金额口径](../business-model.md)、[验收与变更流程](../delivery-31/contract.md)和[试用进度](../roadmap.md)。

## 回查历史决定

| 主题 | 依据 |
| --- | --- |
| 原始模型、迁移、T01–T32 和分阶段交接 | [R0–R5 原文](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0) |
| 采购归属、合并出运、按行核销、实退结算 | [R1](https://github.com/tianpeiyan/TradeFinance/pull/52) · [R2](https://github.com/tianpeiyan/TradeFinance/pull/57) · [R3](https://github.com/tianpeiyan/TradeFinance/pull/60) · [R4](https://github.com/tianpeiyan/TradeFinance/pull/63) |
| 业务审计、界面设计和早期验收 | [原文与截图](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs) · [审计脚本和阶段证据](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/audit) |
| 双订单、两版结算与隔离恢复 | [R5 核对表及原始记录](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/audit/r5/README.md) · [R6 试用交接](https://github.com/tianpeiyan/TradeFinance/blob/5f8c9a7016c53c1e9c50978b6375f385d134c7d4/docs/reconstruction-r0/r6-acceptance-handoff.md) |

需复算 T01–T32 时，将同一历史版本的[算例](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0/scenarios.json)和[脚本](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0/verify-scenarios.mjs)按原名放在同一临时目录，在该目录运行 `node verify-scenarios.mjs`。脚本只校验数字自洽，实际应用覆盖见[验收入口](../demo-acceptance.md)。T19、T32 的最小分币算例在产品测试中采用可登记金额，T22 在中间款已分配且尚未核销时选择部分范围。

[冻结 V1 样本](../../audit/r1/synthetic-v1.json)用于旧账迁移。[双订单第二次导出](../../audit/r5/downloads/V2.json)是 R6 恢复检查的合成输入，文件名中的 V2 指结算时点，备份格式为 V5。
