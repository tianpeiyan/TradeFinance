# 旧版迁移样本

各轮开发前，使用上一版已合并的会话 API 生成合成备份，在同一基线回读并逐项比对全部状态。请保留原始字节，禁止手改 `schemaVersion`、金额或历史事实。隔离生成器及其工作流不合入主分支。

| 验收轮次 | 生成和回读的基线 | 独立运行与生成器 |
| --- | --- | --- |
| R2 | R1 `ddd640237b0cf8bc20952ade4aee5345d7dd6e75` | [运行记录](https://github.com/tianpeiyan/TradeFinance/actions/runs/49461720905) · `review/r2-fixture-baseline-46` 的 `4921b216a9737e4834c89e8aa7821074132c81bc` |
| R3 | R2 `1b5ab2751b6595c6dcbc3feb8d40ad5448130c1b` | [运行记录](https://github.com/tianpeiyan/TradeFinance/actions/runs/49469315393) · `7902ae5702b42ba2164ef6c0014238281cc8c6f3` |
| R4 | R3 `a94f3c195618289745dc6600a1a42004f62a0901` | [运行记录](https://github.com/tianpeiyan/TradeFinance/actions/runs/49476763357) |

## 应保留的业务事实

- **V2**　两份 S1 样本的 CNY 合同和出运已合法更正为 USD，保留旧应收草稿、来源版本和附件。异常样本中，USD 100 合同分别涉及 USD 120 超额出运、CNY 700 跨币出运，均须核对已确认应收、实收、历史结算和附件。
- **V3**　A 单 USD 1,000 含两行商品。首批 300 + 200，确认应收 500 后调增 20。到账 USD 300，汇率 7.1，撤销原核销后重新核销 250，应收未核销余额为 USD 270。付款追溯 CNY 50，已存结算 CNY 2,080。第二批金额从 100 改为 160 再改为 200，草稿保留 160。最新合单出运 A 300 + B 250 = 550，尚未确认应收。保留原发票和付款方式文本、附件字节。
- **V4**　两版结算依次核对理论退税、实退、差额和结果。第一版为 10,400、9,500、900、24,980。第二版沿用自定义除数 1、乘数 0.2，四项为 18,080、10,400、7,680、25,880。R4 不再生成理论退税数据，仍须保留原参数、说明、现金、核销、凭证、范围和快照。

## 原始文件校验

| 样本 | SHA-256 |
| --- | --- |
| [legacy-v2-s1-first.json](r2/legacy-v2-s1-first.json) | `6ce53d926eac18733065204a15c917e421e6e6369dff61100578686bf7ba3d49` |
| [legacy-v2-s1-history.json](r2/legacy-v2-s1-history.json) | `19896caa2995c463e7360d77788409f6bf5918d2d11bad31e1d6a9b85a17f816` |
| [legacy-v2-exceptions.json](r2/legacy-v2-exceptions.json) | `f6df995a9c8934400d61e36deb885a4dd150ea6233ad9df412f3ba73b406d2aa` |
| [legacy-v3-history.json](r3/legacy-v3-history.json) | `5ad207af3619a7cb703027e3a5e3d68a36587dbf9d5d38c0ec510ecb4ee573be` |
| [legacy-v4-settlements.json](r4/legacy-v4-settlements.json) | `2c8c1b4dcb44cf96e12ba838a3870b06c856c8bd6b7822778179b39fbc48e37f` |
