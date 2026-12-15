# R2 验收契约预批准（独立验收，不代表产品通过）

基线 `ddd640237b0cf8bc20952ade4aee5345d7dd6e75`；独立验收候选 #55 `1f74e25bc2884467c5b6f51a78887ddba56124bc`。R2 产品尚未开发，R1 仍须维持原本有效回归；预批准只固定先于编码的验收代码身份，绝不批准产品或允许忽略失败。

业务依据：[R2 验收交接](https://github.com/tianpeiyan/TradeFinance/blob/1f74e25bc2884467c5b6f51a78887ddba56124bc/docs/reconstruction-r0/r2-acceptance-handoff.md)。12个旧测试文件有限迁移、3份冻结V2样本、验收辅助与5个新增业务用例。没有单元测试。原金额、审批权限、资金身份、历史与恢复规则继续验证。预检运行 https://github.com/tianpeiyan/TradeFinance/actions/runs/49462546600 （初版 141 集成：129 通过、11 项预期红、1 项历史附件文字不匹配；4 项历史 E2E 通过，新合单 E2E 在 R1 不存在的来源行预期失败。附件预期已依据冻结原件修正，新增数量余量断言，最终独立复核另附）；历史生成运行 https://github.com/tianpeiyan/TradeFinance/actions/runs/49461720905 。

精确批准仅替换可信验证器 EXPECTED，保护路径、校验算法、六项反篡改自测、CI 和分支保护均保持不变。由于原可信验证器禁止修改自身，按 R0 §8 独立维护流程执行，仅在精确差异与治理独立自测通过后合并治理。验收准备 PR 不单独合入 main；R2 产品提交包含这些精确测试代码并通过正式双门禁才算验收完成。若实现发现业务契约确需调整，必须独立审阅新差异并更新精确清单；严禁改断言迁就产品。

| 文件 | 旧 blob | 新 blob | 状态 |
| --- | --- | --- | --- |
| acceptance/e2e/b2-receivable-adjustments.spec.cjs | cc1de1a5b33eae0ba250ab7aa455926a89c809f5 | 41159376c1a3b1feb0053af9932f03c25215113f | M |
| acceptance/e2e/demo-recovery.spec.cjs | 7c2ab5906201ced3faa671edc8dd18907a481d11 | 23685c7ff82a97f41fcbd13052386cdd9e343a33 | M |
| acceptance/e2e/r2-reconstruction.spec.cjs | 0000000000000000000000000000000000000000 | 8efe4d6d9d0a58193626f58e7f1637834635942e | A |
| acceptance/e2e/s1-cash.spec.cjs | bc15e06f632f37cd48111ccdc8d4dd763c23b5d8 | 13de5d7fb7f0caf11df71fc8ed272cb773373a7d | M |
| acceptance/e2e/s1-shipping.spec.cjs | 48ef0aee6bcdfa808b2ed56200949fd2d165f129 | 54ae9bc57d20eef3c22731cecbfbcb7f3fb5b6d0 | M |
| acceptance/fixtures/archive-contract.cjs | 0000000000000000000000000000000000000000 | 4243b02614f0e453bb17fa370642adefcd26ea5a | A |
| acceptance/fixtures/r2-migration-contract.mjs | 0000000000000000000000000000000000000000 | a0557e14b28281a2374b564b62f322df4ad3ebbd | A |
| acceptance/fixtures/r2/legacy-v2-exceptions.json | 0000000000000000000000000000000000000000 | 6a237adbad862d936e2ad67a5c5ca1c92c57812a | A |
| acceptance/fixtures/r2/legacy-v2-s1-first.json | 0000000000000000000000000000000000000000 | 1ba9074d81d191668eb5e3aee709d4b47721916e | A |
| acceptance/fixtures/r2/legacy-v2-s1-history.json | 0000000000000000000000000000000000000000 | cb7ea683a4c0bb0413a1b16058db59ef8462f9f1 | A |
| acceptance/fixtures/r2/README.md | 0000000000000000000000000000000000000000 | 0479586b6357489626fc4834e36d1a89d8a3b3e6 | A |
| acceptance/integration/b1-legacy-coverage.test.mjs | 909875aca9c2978a3fff996797af04b4022ca541 | 0d994a0e55dd59bd039c62296bf76d9d53d6335f | M |
| acceptance/integration/b2-document-corrections.test.mjs | 06ac56e81d2de543c3d08bbe415aa1fae1a27085 | 13132ad763906cb988655d58681b7572e5cac17f | M |
| acceptance/integration/b2-recovery.test.mjs | c8e79201e5097f5259ba7f6d1285fbdd6595eb62 | 88cdac6daa20f478025f20087169d37797d8d1b5 | M |
| acceptance/integration/delivery31.test.mjs | 0fc888cdd11a1ba444a7315efae007f74be860d2 | c84298ea447f52758bcd93c0eaa6aa286476aebf | M |
| acceptance/integration/demo-recovery.test.mjs | bbf648856812d608a8e257cdc7bccc6832b107fc | d54a96e49519d76a06cfb7432151128713ac2d69 | M |
| acceptance/integration/r1-reconstruction.test.mjs | 07a9bb8755cfc360d0cad9b701682cb21c6df3da | 717df8814a4bb14a8ad7def3e69e085d239f6658 | M |
| acceptance/integration/r2-reconstruction.test.mjs | 0000000000000000000000000000000000000000 | 25924c62ab8e01cdfff53d8014d728a737dfe388 | A |
| acceptance/integration/s1-shipping.test.mjs | e273fb6e7aadaa705fe90fb962918795287c5f4d | 37fb7184847a79cc4ad7027800d6c2d40f0a16c1 | M |
| acceptance/integration/shipment-receivables.test.mjs | a5c4939e6358d1ec46b3ca5dcf20e5b8f342d440 | f9bc17765732d5a8329874b3ec2826e91d6a7062 | M |
