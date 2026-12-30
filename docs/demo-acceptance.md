# 从业务改动定位验收

[完整验证命令](../README.md)仅用于手动复现单机版。正式版按业务场景验收，旧身份切换、账本和备份格式不再维护。下表用于定位要先复现的场景。金额来自固定合成交易，不能用产品输出反推预期。

| 改动 | 重点核对 | 现有检查 |
| --- | --- | --- |
| 销售审批 | 老板可建单和审批。演示员工只看本人授权范围内的申请和结果，不能审批或查看公司财务。驳回后改原单重提，保留历史。销售获批才计入有效合同，实收以收款单为准 | [权限与金额](../acceptance/integration/sales.test.mjs)、[审批后旧页面驳回无效](../acceptance/integration/stale-sale-review.test.mjs)、[页面](../acceptance/e2e/sales.spec.cjs)、[原需求 #1](https://github.com/tianpeiyan/TradeFinance/issues/1) |
| 采购审批 | 已指定销售但销售未批时可建采购草稿。提前批准采购须老板明确选择并留理由，后续销售状态变化仍可查当时依据。获批不自动付款 | [审批例外与驳回重提](../acceptance/integration/procurement-approval.test.mjs)、[原始验收](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/acceptance/d3-1.md) |
| 先付款后关联 | 没有销售订单时可独立采购并付款。后补关联时核对销售审批状态和原付款归属。已付 ¥18,000 的货款只计一次 | [实付](../acceptance/integration/r1-reconstruction.test.mjs) |
| 出运 | 两单合并分批出运，金额和数量不超额，重排行身份稳定，已确认来源受保护 | [业务](../acceptance/integration/r2-reconstruction.test.mjs)、[页面](../acceptance/e2e/r2-reconstruction.spec.cjs) |
| 结汇与收款 | 一笔到账核销四行，末行超额整笔回滚。撤销核销不改变现金。原币结清与人民币尾差分别核对 | [业务](../acceptance/integration/r3-reconstruction.test.mjs)、[页面](../acceptance/e2e/r3-reconstruction.spec.cjs) |
| 更正与防重 | 同日同额允许独立交易，明确银行身份冲突及重复提交仍受保护。预览、取消、失败都不落账 | [更正](../acceptance/integration/delivery31.test.mjs)、[付款身份](../acceptance/integration/s1-payment-identity.test.mjs)、[整单操作](../acceptance/e2e/delivery31.spec.cjs) |
| 结算范围 | 默认取全单实际收支，含已归单但未核销的定金及未追溯到批次的成本。部分结算列明排除金额。旧版按保存时的范围回看 | [旧范围与新预览](../acceptance/integration/settlement-scope-31.test.mjs)、[早期结汇范围](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/acceptance/d4-d5.md) |
| 结算与看板 | 在售后追加 ¥2,000 后，新版 ¥48,500，旧版 ¥50,500。公司费用只扣一次 | [实退与快照](../acceptance/integration/r4-reconstruction.test.mjs)、[页面](../acceptance/e2e/r4-reconstruction.spec.cjs) |
| 保存与迁移 | 用原版冻结样本升级、续办、导出并隔离恢复。核对关联历史与附件字节，拒绝坏备份后原账不变 | [旧版样本](../acceptance/fixtures/)、[恢复](../acceptance/integration/demo-recovery.test.mjs)、[浏览器](../acceptance/e2e/demo-recovery.spec.cjs) |
| 入口与交互 | 跨页面同一数字能追到原单，失败保留输入，返回焦点及减少动效可用 | [L01–L12](delivery-37/acceptance.md)、[体验回归](product-design.md) |

## 跨模块复核

各段测试可能从已准备好的状态开始。改动跨越出运、核销与结算时，另从空白页面完整办理并复查导出结果。[双订单操作与历史证据](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/audit/r5/README.md)中两次结算都使用 V5 备份格式。

| 时点 | A 结算 | B 结算 | 公司净收支 | 应收未核销 |
| --- | ---: | ---: | ---: | ---: |
| 定金与中间款到账后 | ¥23,580 | ¥7,660 | ¥30,640 | USD 5,000 |
| 尾款、余款及补退税后 | ¥28,180 | ¥14,760 | ¥42,340 | USD 0 |

两期公司均另付间接费 ¥600。第二次保存后，第一版仍应与原快照一致。

[验收变更与审核](delivery-31/contract.md) · [历史依据和可复算数据](reconstruction-r0/README.md) · [目标机验收](https://github.com/tianpeiyan/TradeFinance/issues/50)
