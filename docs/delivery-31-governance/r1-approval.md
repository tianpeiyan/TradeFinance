# R1 验收维护准备记录（待最终独立验收）

- 产品候选：76da1eadfded8aaee4e2fdd03030294a2d7ada53（#52）
- 独立验收候选：6a94959a33ab7cd37af5129591030d65096b2876（#53）
- 独立全量运行：https://github.com/tianpeiyan/TradeFinance/actions/runs/49455881134
- 旧基线：282cc8821003ff39b03391da3658031f84e6dd29

**本分支仅准备精确审批清单，尚未获最终独立通过，不得提前合并。** 20份旧验收调整严格限定于合成实付方式、V2新导出及新增空字段/缺失标记；保留金额、权限、身份、恢复、历史等断言。新增两项 R1 集成回归（同一文件）。逐个旧/新 blob 与模式已核对。仅替换可信校验器 EXPECTED JSON，不改保护路径、校验算法、自测或工作流。最终批准须核对独立完整结果并保留正常产品双门禁，不允许绕过产品检查。

| 文件 | 原 blob | 新 blob | 状态 |
| --- | --- | --- | --- |
| acceptance/e2e/b2-receivable-adjustments.spec.cjs | e308712f740ffbaab8fcf17acd1c6259560507ec | cc1de1a5b33eae0ba250ab7aa455926a89c809f5 | M |
| acceptance/e2e/cash-language-37.spec.cjs | 2a9c8a30f417fe426562662bfd7fd37dc073fdd6 | 268f406f34e2a3f9d9193f534ef7b15a739aaa2b | M |
| acceptance/e2e/demo-recovery.spec.cjs | eb486fea8b2a81deed11a94dc29471c66895fc13 | 7c2ab5906201ced3faa671edc8dd18907a481d11 | M |
| acceptance/e2e/s1-cash.spec.cjs | c2aecd30075c70d91de09048b6b3f0b4a1ac5e2e | bc15e06f632f37cd48111ccdc8d4dd763c23b5d8 | M |
| acceptance/e2e/s1-payment-review.spec.cjs | b88d14f809fd416a9f32bbfac0ce45bfc57926ee | 78ea49a7508b940042a94aa37ed4a572835c7264 | M |
| acceptance/e2e/s1-purchase.spec.cjs | d48fce1e7fcd1df80713e1a5546fb8970774d3ea | 873520a58e0e214edd4d81f3e8d173599e37e070 | M |
| acceptance/fixtures/s2-orders.mjs | a13703a5061a351be95cc2026f2cabe4775f927d | 51378e4c0da5110b215bd72a1995b94057fcfcb3 | M |
| acceptance/fixtures/s3-records.mjs | 2fbb51773b4ebc974960fa68bd0ca5139b08660e | 47f8d92131f628ab61815ec704bad6776f8eabbe | M |
| acceptance/integration/b1-legacy-coverage.test.mjs | ab963d29cfdbe5bf1b5d3e6df701e37b06eb5973 | 909875aca9c2978a3fff996797af04b4022ca541 | M |
| acceptance/integration/b1-payments.test.mjs | 34de1e814af67f3b1ce5ca760a449aaa6e7a5e10 | ad52d0de0a33631f32a705da04a4c5e49b21ebf2 | M |
| acceptance/integration/cash-settlement.test.mjs | 6d674a1b5988b417ba9f2b7f060ac2878293927c | 26cfc7b3c74b712ada7a2cdf9ffa3769f122981a | M |
| acceptance/integration/delivery31.test.mjs | 0cf8c72d94f1311e62eaefc2a6a73283731d9c48 | 0fc888cdd11a1ba444a7315efae007f74be860d2 | M |
| acceptance/integration/demo-recovery.test.mjs | c1fd44f1d70500fc1d1647187f591e13b9792978 | bbf648856812d608a8e257cdc7bccc6832b107fc | M |
| acceptance/integration/procurement-approval.test.mjs | 4e5b166c97d9eba5215d4eb3505456771b9112f2 | 5daf928071578760663371c509cab76cd9818ec7 | M |
| acceptance/integration/purchase-payment.test.mjs | 93e7c8c4241a3b42c74a60f6881bbbf3b509fd11 | b49df38a58aef8726035e9494d184f4f178c228c | M |
| acceptance/integration/r1-reconstruction.test.mjs | 0000000000000000000000000000000000000000 | 07a9bb8755cfc360d0cad9b701682cb21c6df3da | A |
| acceptance/integration/s1-cash.test.mjs | cef78643555aa4de54becf0eba34ea69812fd13e | 2cdf84eba841f7a1d697f057c5c112299842f87e | M |
| acceptance/integration/s1-payment-identity.test.mjs | 3d8d9d9fb2e75b00f7cd7aa0a9949f5b9e9fbf4f | 4bf59bd160b816389ae9f8f4a3c3e9ce32bfccf8 | M |
| acceptance/integration/s1-purchase.test.mjs | 338f5ca4d3d06982f65f8b9421ac347e0c3c03c8 | 6fb9260058631c133d541f1be3cac9170cec7099 | M |
| acceptance/integration/s3-registration.test.mjs | 73fd6dfb02838e14407640dcce32c7d3e83d87b7 | 8a3c3158f606c8668f3fb6f22dc16e9f88584a0e | M |
| acceptance/integration/u1-combined-funding.test.mjs | 9df0bb351cbff959bb449bc91c8860327d48f2aa | dc25096671677f5cb3b99deffdbf3a749c3f57e2 | M |
