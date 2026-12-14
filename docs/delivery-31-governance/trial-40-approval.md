# #40 验收迁移审批（2026-12-14）

基线：1f144c8f4e1bc1b5fd60a9ff068d6dcc5189075e
产品：02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6
独立验收候选：25e500383a8646d9c2b4d80d1cdda671c64363ff（PR #42）
独立运行：https://github.com/tianpeiyan/TradeFinance/actions/runs/49232849910

135 项集成、85 项 Chromium 全通过；综合 A01–A11/B01–B09 完整通过，无失败或跳过。仅批准以下 9 个验收文件的新旧 Git blob 及模式；上一轮 41 项白名单已经用完，由本轮精确审批替代。保护路径、比较算法、校验器自测、工作流、财务约束、分支强制检查均不变。

| 文件 | 原 blob | 新 blob |
| --- | --- | --- |
| acceptance/e2e/cash-language-37.spec.cjs | 3b349793e75d3114bacfce2755b9babe2c674bf0 | 2a9c8a30f417fe426562662bfd7fd37dc073fdd6 |
| acceptance/e2e/delivery31.spec.cjs | 7dbcc7e7effeb72f13510a1d1c9a0b84056afcef | 8ce68e488032754047e80187c58b1a9649c6c93d |
| acceptance/e2e/s2-finance.spec.cjs | a126c2bd1e3615bf416a108331bf56e8db56251e | c5ae1ccc1c4b0e9911138764982e33d6b9fd7fbf |
| acceptance/e2e/settlement-language-37.spec.cjs | f05b6daf808705a403109ea5772370eabfe2c4f3 | 6fdbaddc6c4bfa7bf37081dd565ba577cda6cf09 |
| acceptance/e2e/u1-combined-funding.spec.cjs | 1ef5fa812f844be132e4f886e0ca0cb05cd44165 | 4a8ad28fc521670331c057fa5dedeec8ab2b5495 |
| acceptance/integration/b1-receipts.test.mjs | 00fc08f61c6f2fdf612cb548cf0fc2e9a71de178 | 7b1cbd25233188d4f4af6f7c7452c4be844985e3 |
| acceptance/integration/cash-settlement.test.mjs | f22ea0e9c29274a74c976888d7c41cbbe64c1fa8 | 6d674a1b5988b417ba9f2b7f060ac2878293927c |
| acceptance/integration/delivery31.test.mjs | a8898d3909185d8e970e9a7702eaf8d7b0b4107b | 0cf8c72d94f1311e62eaefc2a6a73283731d9c48 |
| acceptance/integration/s2-finance.test.mjs | fcd5632cae9163c2c9b5a805441df7b74cee1d07 | 1147b23d70525e9ff3331dca6821d30da3cde925 |

契约调整：普通解释性说明及认领依据可空；作废原因、真实业务字段与角色限制不变；可选付款-结汇关联移出待办，但未认领、未分配、核销、币种差异及付款手续仍须可办；他人代付、往来名称及草稿恢复按新页面验证。既有金额、历史结算、防重、非法关联、恢复断言保留。见 #40、#41、#42。

这是验收方单独维护审批记录，不是给产品分支自行批准测试的能力。旧审核器故意拒绝修改自身；若管理员执行治理专用维护合并，须核对只有审核器批准清单及本记录变化，并完成独立校验及记录。产品 PR #41 必须使用新的可信基线通过两项正式检查，禁止管理员绕过产品门禁。