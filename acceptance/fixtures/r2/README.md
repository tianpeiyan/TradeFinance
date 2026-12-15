# R2 冻结 V2 迁移样本

这些合成备份由已合并 R1 的真实 session API 生成并在同一冻结提交重新导入、全量比较通过。不是 R2 代码生成，也没有用手工修改 schemaVersion 或金额伪造旧数据。

- R1 基线：ddd640237b0cf8bc20952ade4aee5345d7dd6e75
- 独立运行：https://github.com/tianpeiyan/TradeFinance/actions/runs/49461720905
- 生成器：隔离分支 review/r2-fixture-baseline-46，提交 4921b216a9737e4834c89e8aa7821074132c81bc（不合入 main）。

| 文件 | 原始字节 SHA-256 | 业务场景 |
| --- | --- | --- |
| legacy-v2-s1-first.json | 6ce53d926eac18733065204a15c917e421e6e6369dff61100578686bf7ba3d49 | 原CNY合同及出运后已合法更正为USD；旧应收草稿、来源版本及附件 |
| legacy-v2-s1-history.json | 19896caa2995c463e7360d77788409f6bf5918d2d11bad31e1d6a9b85a17f816 | 原CNY合同及出运后已合法更正为USD；旧应收草稿、来源版本及附件 |
| legacy-v2-exceptions.json | f6df995a9c8934400d61e36deb885a4dd150ea6233ad9df412f3ba73b406d2aa | USD100合同分别有USD120超额出运、CNY700跨币出运，已确认应收、实际收款、历史结算和附件 |
