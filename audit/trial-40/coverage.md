# Q01—Q15 复核范围

[回到证据首页](README.md) · [#36 的原覆盖表](https://github.com/tianpeiyan/TradeFinance/pull/36) · [本轮完整浏览器日志](logs/browser.log) · [业务结果](logs/business.log)

本表说明 #40 触及的路径和本次能从证据中确认的部分。#31 的综合浏览器用例在旧工作台入口中断，后续分支没有在该用例中完整执行。下表不代替 #31 独立验收。

| 编号 | 核对入口 | 本轮证据与局限 |
| --- | --- | --- |
| Q01 | 订单定金 | [部分定金](suite/Q01-partial.png)用例通过。[30,000 已到账](after/02-deposit.png)后未确认应收时工作台无虚假任务。 |
| Q02 | 采购合同和付款申请 | [原申请恢复待付 20,000](after/14-goods.png)，分付 30,000 和 20,000 后付清。采购同笔货款的浏览器检查通过。 |
| Q03 | 财务看板 | [代付与间接费用净额 920](continue/39-net.png)。本轮未单独重做 #31 全部期间筛选组合。 |
| Q04 | 更正和草稿 | [合同空原因更正](after/04-contract.png)、[主动放弃](after/01b-discarded.png)、[历史对象](after/11-history.png)。业务用例覆盖更正保留分配和历史时间。 |
| Q05 | 付款用途和审批 | 从采购提交 FK-GOODS 未填用途，批准后可登记付款。[已付和待付](after/08-prior.png)。原合同附件保留。 |
| Q06 | 关联实际付款 | [空说明补关联](after/07-associate.png)和[订单选已有付款](extra/28-existing.png)。另核对补关联 2,000，版本结果 48,500，见[复算](logs/reconcile.log)。 |
| Q07 | 工作台 | 按 #40 更新展示范围。[收款任务可办](after/16-ready.png)，可选付款从结汇单办。[真实例外事项](continue/34-fx-and-tasks.png)。旧断言见 UI02–05。 |
| Q08 | 出运和结汇 | [多来源](suite/Q08-two-sources.png)用例通过，单一出运预选，95,000 ＋ 3,000 后确认 98,000，[尾款清零](after/17-cleared.png)。 |
| Q09 | 出口结算 | [未关联付款即可提取](after/20-unlinked.png)和[保存首版 50,500](after/23-version.png)。后续服务款及第二版 48,500 在独立数据复算中核对。 |
| Q10 | 现金更正及作废 | [四笔独立更正及两笔作废](logs/reconcile.log)，原用例中四笔普通更正因空原因旧断言失败。 |
| Q11 | 申请付款 | 采购带入货款，订单发起物流费。[物流申请](after/13-logistics.png)。S2 用例经过切换类型、审批后在旧待付行文字处停止。 |
| Q12 | 新建单位和草稿 | [就地建货代](suite/C07-inline.png)及空供应商合同用例通过。[附件恢复](after/01a-attachment.png)。 |
| Q13 | 输入、返回与错误 | [定位真实差异](after/09-mismatch.png)、[第二行超额](extra/27-over.png)、[重开后分配和核销仍为 500](silent/41-restored.png)。旧横幅断言仍红。 |
| Q14 | 收款与分配 | 原 U1 cash UI 1 通过。另核对[跨订单分配](silent/42-multi.png)、[两笔合计实收 1,700](silent/43-receipts.png)。 |
| Q15 | 页面体验 | #40 主流程实际检查 1440 × 900、1366 × 768 的截图。原 U1 视觉检查另跑 1280 × 800、390 × 844 和原生 200% 缩放。最终体验待独立试用。 |
