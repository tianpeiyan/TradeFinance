# R3 独立验收精确文件预批准

- R2 基线：`1b5ab2751b6595c6dcbc3feb8d40ad5448130c1b`，正式141集成/86浏览器通过。
- R3 独立验收候选：`d3fb27259ddab4cb4783bb35cc616131ce07276d`。产品尚未编码；预批准的是独立验收文件身份，不是产品通过。 [交接契约](https://github.com/tianpeiyan/TradeFinance/blob/d3fb27259ddab4cb4783bb35cc616131ce07276d/docs/reconstruction-r0/r3-acceptance-handoff.md)。
- 7个已有文件有限迁移、7个新增业务集成用例、2个 Chromium E2E、1份真实冻结 V3 样本。无新增单元测试。冻结证据：https://github.com/tianpeiyan/TradeFinance/actions/runs/49469315393；开发前预检：https://github.com/tianpeiyan/TradeFinance/actions/runs/49470094614。148项集成：133通过，15项明确预期红，零跳过。原有金额、权限、现金、旧快照与真实凭证约束不降低。零货值独立出运不扩展；正货值合单中零行不得新增应收。
- 仅替换 EXPECTED 精确清单，不改变校验算法、保护路径、6项反篡改自测、工作流和分支保护。旧可信校验器拒绝修改自身，按 R0 §8 既有独立治理维护流程处理，待独立审计及预检核对后方可合并。产品 PR 必须使用新可信 base 全量双门禁通过，不允许预期红的产品合入 main。

| 文件 | 旧 blob | 新 blob | 状态 |
| --- | --- | --- | --- |
| acceptance/e2e/delivery31.spec.cjs | 8ce68e488032754047e80187c58b1a9649c6c93d | 3a7831309a0204ef116945c22147cdc13a037243 | M |
| acceptance/e2e/r2-reconstruction.spec.cjs | 8efe4d6d9d0a58193626f58e7f1637834635942e | f0eea0759d691d3acb2d5338d01e507db61c881b | M |
| acceptance/e2e/r3-reconstruction.spec.cjs | 0000000000000000000000000000000000000000 | 64250a1ab2129a2720dd9b9a66bbee45acd8337f | A |
| acceptance/e2e/s1-shipping.spec.cjs | 54ae9bc57d20eef3c22731cecbfbcb7f3fb5b6d0 | 90e627a8f65897bb36016efca5bae22ab4b8221c | M |
| acceptance/e2e/s3-registration.spec.cjs | 17c6718078216692e312c1155a7acfe2959ae7c6 | e1a0ccaa270aaf8e82dae3ced67c01159598ad26 | M |
| acceptance/fixtures/archive-contract.cjs | 4243b02614f0e453bb17fa370642adefcd26ea5a | 337327bc8d493b29ba3137daf954e8b5f0de5e66 | M |
| acceptance/fixtures/r2-migration-contract.mjs | a0557e14b28281a2374b564b62f322df4ad3ebbd | c00021b76b46dd32e8a1f00650013160f27de71c | M |
| acceptance/fixtures/r3/legacy-v3-history.json | 0000000000000000000000000000000000000000 | 07041ba61d693d98a4613e7924cced265ff5247c | A |
| acceptance/fixtures/r3/README.md | 0000000000000000000000000000000000000000 | e97903eb75f43056e277e3783f781d38c1fba852 | A |
| acceptance/integration/r3-reconstruction.test.mjs | 0000000000000000000000000000000000000000 | 89bfd17d8eb51516816b09041bf0332e1a6ad599 | A |
| acceptance/integration/s3-registration.test.mjs | 8a3c3158f606c8668f3fb6f22dc16e9f88584a0e | 8eea12ae3fcd6a7494c925c33ef82129f8054b0d | M |
