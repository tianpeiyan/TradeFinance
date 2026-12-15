# 试用进度与待确认事项

2026-12-15 · [总任务 #44](https://github.com/tianpeiyan/TradeFinance/issues/44) · [现场验证与反馈 #50](https://github.com/tianpeiyan/TradeFinance/issues/50)

老板已收到试用包，正在体验。Windows 交付见 [PR #65](https://github.com/tianpeiyan/TradeFinance/pull/65) 和[随包说明](https://github.com/tianpeiyan/TradeFinance/blob/06b34f6af2e882217b0a4a34a4457d5d7aafe894/portable/guide.html)。仓库中的合成数据验证与目标机验收分开记录。现场仍需核对实装版本、快捷方式、重启续办、导出与隔离恢复，按 #50 跟进试单结果。

## 用实际案例确认

| 观察到的情况 | 当前边界 | 需要核对 |
| --- | --- | --- |
| 多单共用一份采购或一笔退税 | 每份采购至多关联一单，每笔实际退税登记在一单 | 是否存在跨单业务，各单份额以什么为准 |
| 到账与应收币种不同，或另扣银行费用 | 收款核销要求同币，付款手续费留在公司层 | 真实回单如何列示币种、汇率和扣费 |
| 单独出运赠品或极小数量 | 整批货值须为正，零货值行不形成应收 | 是否需要单独登记零货值批次 |
| 结算后补款、售后或真的发生退款 | 可另存新版。误录作废仅处理未真实发生的记录 | 实际如何判断一单办完，退款及多收多付如何处理 |
| 员工实际参与审批 | 当前为单机演示身份 | 谁能发起、核准、查账和导出，哪些步骤允许老板直办 |

私下记录卡点时保留操作顺序、单据类型、币种、预期与实际、能否继续。公开问题用合成数据重现。先区分计算错误、业务规则变化与操作不便，再决定修复或调整验收。

## 追溯

[R1–R5 业务与验证记录](reconstruction-r0/README.md) · [早期交付 #31](https://github.com/tianpeiyan/TradeFinance/issues/31) 及 [#40](https://github.com/tianpeiyan/TradeFinance/issues/40) 的实现分别见 [#36](https://github.com/tianpeiyan/TradeFinance/pull/36)、[#41](https://github.com/tianpeiyan/TradeFinance/pull/41)。历史任务的验收与关闭以各 Issue 为准。
