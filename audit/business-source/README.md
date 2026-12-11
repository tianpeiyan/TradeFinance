# 业务源码审查复现

产品基线：`22150c496fff0802433570b93ef2186dd0fb24c9`。Node 22 或更新版本；无数据库或网络依赖。

这三份程序用于复现审查时的行为，包含正常行为及已知限制。**它们不是修复验收测试；修复后部分旧现象断言应不再成立，不得为了让复现脚本保持绿而保留缺陷。** 修复验收以 `docs/acceptance/b1.md`、`b2.md` 和 U1 合同为准。

从仓库根目录运行：

```sh
node audit/business-source/income-business-probe.mjs > /tmp/income-business-result.json
node audit/business-source/procurement-business-probe.mjs > /tmp/procurement-business-result.json
node audit/business-source/shipment-settlement-probe.mjs > /tmp/shipment-settlement-result.json
node --test acceptance/integration/*.test.mjs
```

- 收款：6 组，包含未知客户跨户核销、过期客户快照、受保护反例、UI 入口和资金纠错边界。
- 采购实付：6 组，包含后补拆分、单采购双申请、跨入口重复、费用资料投影、UI 入口、正确多订单付款。
- 出运结算：7 组，包含应收更正、出运纠错、交付覆盖、既定正式归集口径、退税多订单边界、历史及预收正例。

所有数据为合成；只调用真实公共业务 API 和页面模板，不直接写内部表，不修改原产品或旧测试。当前基线输出已保存在 `docs/audits/evidence/business-source/`。三份程序合计 19 组不等于 19 个缺陷。

本次没有浏览器布局/动效/性能实测。模板可见性结论与真实浏览器旅程证据应分别报告。
