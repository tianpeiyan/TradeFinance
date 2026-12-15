# R4 独立验收精确文件预批准

- R3 基线：`a94f3c195618289745dc6600a1a42004f62a0901`，正式148集成/88 Chromium通过。
- R4 独立候选：`c58985bec51f029e441e12e428f2a5eca387f317`。只批准预定测试身份，非产品通过。[交接契约](https://github.com/tianpeiyan/TradeFinance/blob/c58985bec51f029e441e12e428f2a5eca387f317/docs/reconstruction-r0/r4-acceptance-handoff.md)。
- 13个已有验收文件有限迁移；新增3个真实业务集成用例、2个Chromium E2E、真实冻结V4历史备份及辅助。无新单元测试。冻结证据 https://github.com/tianpeiyan/TradeFinance/actions/runs/49476763357。
- 初版预检 https://github.com/tianpeiyan/TradeFinance/actions/runs/49477734403 （初版73728a3da269e2e9545ae012db434840f1181eb8）：151集成中119通过、31项明确预期红，1项测试写法错误（只取首笔已付完的申请，而非汇总所有待付申请）。只修正该文件中的待付申请求和，不改变24000业务预期；最终精确候选的定向验证 https://github.com/tianpeiyan/TradeFinance/actions/runs/49477925190 三个R4集成均通过此前财务/历史断言、到达旧理论字段未移除的预期红。合并同一未变代码与未变测试证据，最终151集成对应119已通过、32预期红、0意外失败/跳过；90 E2E已枚举。5项受影响浏览器预检均仅因旧退税输入仍存在而预期失败。没有重复全量执行。
- V5外层升级保留V4原state；新结算仅真实退税；保留历史参数与金额，不扩大旧部分结算选择机制。原财务、权限、证据、历史与现金守恒不降低。
- 仅替换 EXPECTED 精确清单，不改变校验算法、保护路径、反篡改自测、工作流、分支保护。旧可信校验器拒绝修改自身，按 R0 §8 既有独立治理维护流程处理，须独立审计后合并。产品正式双门禁全部通过前不得合并。

| 文件 | 旧 blob | 新 blob | 状态 |
| --- | --- | --- | --- |
| acceptance/e2e/b2-receivable-adjustments.spec.cjs | 41159376c1a3b1feb0053af9932f03c25215113f | d0cae80f9157576f9a9d83c8804cf874452d8cd1 | M |
| acceptance/e2e/cash-settlement.spec.cjs | cefb756469b8aa0f80b6360d3c052e34f6fc00b8 | d8ae591a77b3aecab2f6c2ce8d8cf45bb5b0339e | M |
| acceptance/e2e/delivery31.spec.cjs | 3a7831309a0204ef116945c22147cdc13a037243 | a9d6a2742e08f5b621d70137ed0eb31196c8cfba | M |
| acceptance/e2e/r4-reconstruction.spec.cjs | 0000000000000000000000000000000000000000 | 1f7aa66c0d6571b6ddb79c091377d851a3504283 | A |
| acceptance/e2e/s2-finance.spec.cjs | c5ae1ccc1c4b0e9911138764982e33d6b9fd7fbf | f768250d500ad92eb3b2b8dbf51ee166adf4125d | M |
| acceptance/e2e/s3-registration.spec.cjs | e1a0ccaa270aaf8e82dae3ced67c01159598ad26 | 58fa6dbdb3d1515237b970f89737ee19c32f6fad | M |
| acceptance/e2e/settlement-recheck-31.spec.cjs | 43b3ed065df743889af61fce74d6b9a356b3eee7 | bd2212b46eba7762c8000ba13965bd25c61da4bd | M |
| acceptance/e2e/ui-experience.spec.cjs | 4d61e5656ef50fb0126c8b0baa684989c6d6da95 | 62b599c8d01ef3b2abbad644bf9bed741b1e3850 | M |
| acceptance/fixtures/archive-contract.cjs | 337327bc8d493b29ba3137daf954e8b5f0de5e66 | 1b02a131479a6b1e32a48fc3bf3d53c1e557bce4 | M |
| acceptance/fixtures/r4-world.mjs | 0000000000000000000000000000000000000000 | ec0169b86ed6d254493cd8d170e7e6651accddf4 | A |
| acceptance/fixtures/r4/legacy-v4-settlements.json | 0000000000000000000000000000000000000000 | 3302546615d3f60b117cd3056681f4259eb7403a | A |
| acceptance/fixtures/r4/README.md | 0000000000000000000000000000000000000000 | eb3f1f81989bc1273d8b0021b14f2f410ff840ac | A |
| acceptance/integration/cash-settlement.test.mjs | 26cfc7b3c74b712ada7a2cdf9ffa3769f122981a | ea78f637ad855b45366c17b4643ad468e21da0c5 | M |
| acceptance/integration/delivery31.test.mjs | c84298ea447f52758bcd93c0eaa6aa286476aebf | 2c7dd0a9600859314203b084ed899ec421b84abf | M |
| acceptance/integration/demo-recovery.test.mjs | d54a96e49519d76a06cfb7432151128713ac2d69 | 2e8093264e104b26ed49542d56363bd0f0160eca | M |
| acceptance/integration/r4-reconstruction.test.mjs | 0000000000000000000000000000000000000000 | 62f222c5c6a37f03ced439500bd0ca0da2d9aaf3 | A |
| acceptance/integration/s3-registration.test.mjs | 8eea12ae3fcd6a7494c925c33ef82129f8054b0d | e4898fad07bc777a7882397845cbe7a38c84355c | M |
| acceptance/integration/settlement-scope-31.test.mjs | 24de70bcee7192469c80323d19feb0701d3ab42b | 6a6d6abf8eabf7bc6e457e450c191e69b3f651f2 | M |
