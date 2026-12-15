# R0 成熟系统参考与证据边界

核查日期：2026-12-15。全部为厂商官方材料。这里记录采用依据，不推断商业软件未公开的内部实现。

| 官方资料 | 可核实内容 | 本轮采用及边界 |
|---|---|---|
| [富通天下：平台简介](https://r.joinf.com/system/productIntro) | ERP 功能区明确列出一对多、多对多出运及订单、采购、出运、结汇流程 | 采用销售与出运多对多；不能据此断言其数据表、跨客户限制或分摊算法 |
| [ERPNext：Purchase Order](https://docs.frappe.io/erpnext/purchase-order) | 可手工建采购草稿，或从供应商报价/内部需求创建；采购提交表达商业承诺 | 允许没有销售订单先采购；“后续关联一个销售”是本项目范围选择 |
| [ERPNext：Delivery Note](https://docs.frappe.io/erpnext/delivery-note) | Partial Deliveries 一节说明 10 件分两周各交 5 件，可建两张交货单 | 有明细按来源行和数量记录；合同金额登记为我们的轻量方案，不声称源文支持任意金额代数量 |
| [Business Central：Combine shipments on a single invoice](https://learn.microsoft.com/en-us/dynamics365/business-central/sales-how-to-combine-shipments-on-a-single-invoice) | 可选择多次已出运未开票的来源行合并，基础操作条件同客户、同币种 | 结汇保留多出运来源；同客户同币种是本轮财务合单边界，不是运输拼柜的普遍限制 |
| [ERPNext：Payment Entry](https://docs.frappe.io/erpnext/payment-entry) | 可先记预收/预付，保留未分配金额以后匹配；同一对方一笔款可对应多票，分配不能超可用额 | 分开实际现金、订单分配与核销；多个目标手工填金额，不新增自动分摊 |
| [ERPNext：Invoice from Sales Order or Delivery Note](https://docs.frappe.io/erpnext/invoice-from-sales-order-or-delivery-note) | 可从销售或交货创建发票，记录订单/交货的已开票进度；两者都从订单创建时不一定直接互相关联 | 防重复检查共同销售来源；本轮采用整合同与按出运确认互斥，未复制完整分期计费引擎 |

参考资料中的 Sales Invoice 对应的是“应收确认、来源追溯”这一部分机制。本系统沿用公司确认的“结汇单”名称，不因此增加税务开票、发票号、外汇兑换、库存、总账或会计收入确认功能。

富通天下的出运多对多文字在页面 ERP 功能区与搜索可索引正文可见；公开材料没有给出本项目需要的全部行级算法。ERPNext 和 Business Central 用于补足公开可核验的业务方式，不把多个产品拼成完整 ERP 范围。
