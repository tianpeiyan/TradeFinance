# PR #41 失败断言逐项对照

[返回操作与结果](README.md) · [本地业务](logs/business.log) · [GitHub 业务](logs/remote.log) · [浏览器](logs/browser.log) · [单独复算](logs/reconcile.log)

以下是开发侧对 #40 的理解和独立审查建议。17 项原用例仍然失败。业务测试第一处失败有 6 项涉及说明必填，4 项涉及工作台。浏览器有 1 项涉及静默恢复，2 项涉及往来对象，4 项涉及任务呈现和操作路径。尚未发现新的金额计算错误。被中断用例中未到达的检查仍需独立复跑。

## 完整业务测试 125/135

| 序号和原断言 | 旧预期 | 本轮规则和补充核对 |
| --- | --- | --- |
| 01 B1-02 · [b1-receipts 第 99 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/b1-receipts.test.mjs#L99) | 认领依据全空格必须拒绝 | 把已有收款认领到客户视为补充关联，说明可空。仅老板可认领，客户仍必选。2,000 分配 700 和 300，余 1,000，跨客户拒绝，原汇款方和附件保留。[空依据认领](extra/25-claim.png) |
| 02 D4-D5 · [cash-settlement 第 396 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/cash-settlement.test.mjs#L396) | 补录实付说明为空须拒绝 | 补录说明可空。1,000 仍按 400 和 600 分配，400.01、无效申请行和超额被拒。另有未到达的[cash-settlement 第 423 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/cash-settlement.test.mjs#L423)要求核实对象后仍用原手填名。新规则用已选单位名称，原名在[历史](extra/26-verified.png)和原快照保留。 |
| 03 #31 服务款 1,800 · [delivery31 第 75 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/delivery31.test.mjs#L75) | 合法更正无原因须拒绝 | 允许空原因。结果 48,700，原申请待付 200。 |
| 04 #31 尾款 67,000 · [delivery31 第 75 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/delivery31.test.mjs#L75) | 合法更正无原因须拒绝 | 允许空原因。结果 47,500，应收剩余 1,000。 |
| 05 #31 退税 4,500 · [delivery31 第 75 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/delivery31.test.mjs#L75) | 合法更正无原因须拒绝 | 允许空原因。结果 48,000。 |
| 06 #31 服务款 2,300 · [delivery31 第 75 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/delivery31.test.mjs#L75) | 合法更正无原因须拒绝 | 允许空原因。结果 48,200，申请待付 0，超出申请的 300 单列。 |
| 07 S2-03/12 · [s2-finance 第 121 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/s2-finance.test.mjs#L121) | 付款拆成两笔 250，其中一笔未关联结汇单，应列入工作台 | 可选付款从结汇详情办理。公司支出 600，订单 500，间接费用 100。可继续关联 250，恢复后附件及部分关联状态保留。 |
| 08 S2-04/05 · [s2-finance 第 152 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/s2-finance.test.mjs#L152) | 清零后工作台仍含异币、可关联付款和等待应收的预收 | 收款核对仅保留币种差异，未分配资金独立列示。其他订单和其他币种不抵扣本单。USD 20,200 − 6,000 − 14,200 ＝ 0。 |
| 09 S2-06 · [s2-finance 第 170 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/s2-finance.test.mjs#L170) | 250 收款与 1,800 付款均从工作台取得两个可选目标 | 工作台保留 250 收款。结汇单各自可选 1,800 付款。收款分别核销 100 后余 50，另认领 80 后共余 130。 |
| 10 S2-07/08/09/12 · [s2-finance 第 203 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/integration/s2-finance.test.mjs#L203) | 撤销关联后工作台必须能找到 90,400 付款 | 结汇详情可查 90,400。工作台保留可核销的 1,000 收款。三版 15,480、5,480、18,340 在撤销和重新导入后不变。 |

第 03–06 项均从两版结算 50,500、48,500 分别独立起算，检查公司净额、订单收支、预览、待付或应收和备份恢复。历史金额保留并标记待更新。作废两项在原套件中通过，另行核对作废服务款后为 50,500，作废退税后为 43,500，未填作废原因仍被拒。建议迁移时分别检查留空与填写原因的成功路径，保留原金额断言及所有非法输入拦截。

## 完整浏览器测试 78/85

| 编号及中断位置 | 原操作和预期 | 新入口和补充操作 |
| --- | --- | --- |
| UI01 · [cash-language-37 第 42 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/cash-language-37.spec.cjs#L42) · [现场](failures/UI01.png) · [轨迹摘录](failures/UI01.txt) | 已知客户直接填“付款人名称”，等待该输入超时 | 已选客户默认带出名称，代付改在“银行信息与凭证 → 他人代付”。重开保留代付人、流水号和附件。[代付 1,000 已核销](continue/38-agent.png)，[减间接费用 80 得 920](continue/39-net.png)。 |
| UI02 · [delivery31 第 268 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/delivery31.spec.cjs#L268) · [现场](failures/UI02.png) · [轨迹摘录](failures/UI02.txt) | 需要展开“预收预付”并找到一笔可关联的 30,000 付款 | 不展示可选付款。用该用例导出的 ready 账套从应收行核销 SK-31-A，剩余 68,000，录入尾款后[应收清零](continue/31-deposit-cleared.png)。后续交易、两版金额和更正另行复核，整条原用例中途停止。 |
| UI03 · [s2-finance 第 62 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/s2-finance.spec.cjs#L62) · [现场](failures/UI03.png) · [轨迹摘录](failures/UI03.txt) | S2-REST 应另有一行收款任务，第 102 行调用旧入口 | [在同一应收行展示来源和核销按钮](continue/32-action.png)，无需重复任务。导入原 USD 账套，核销 14,200 后[工作台清空](continue/33-cleared.png)。 |
| UI04 · [s2-finance 第 315 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/s2-finance.spec.cjs#L315) · [现场](failures/UI04.png) · [轨迹摘录](failures/UI04.txt) | 待付行需显示“未关联结汇单”，工作台可关联 400，撤销后再提醒 | [已付 400、待付 600](continue/36-payable.png)，从结汇单关联和撤销，撤销不再生成任务。[原版金额 349,600 与保存时待付 600 保留](continue/37-unchanged.png)。 |
| UI05 · [s2-finance 第 374 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/s2-finance.spec.cjs#L374) · [现场](failures/UI05.png) · [轨迹摘录](failures/UI05.txt) | 展开旧面板，查看等待预收与 800 可选付款并选两个目标之一 | [实际任务](continue/34-fx-and-tasks.png)保留认领、分配和币种核对。使用原双目标账套，从第二张结汇单[关联 800 后应收仍为 USD 200](continue/35-optional.png)。 |
| UI06 · [settlement-language-37 第 61 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/settlement-language-37.spec.cjs#L61) · [现场](failures/UI06.png) · [轨迹摘录](failures/UI06.txt) | 第 39 行只传新收款方名称，保留原单位 ID，第 61 行要求出现“更名供应商” | 已知单位的名称以选中对象为准，拒绝用冲突的独立文字覆盖。[真实编号及银行流水变更](continue/40-real-changes.png)可追溯，返回原版本焦点复原，结果 −47,800。[实际改选单位](after/11-history.png)时保留原名。 |
| UI07 · [u1-combined-funding 第 189 行](https://github.com/tianpeiyan/TradeFinance/blob/02dddbd07043d72bafd5c4ce1d6cde1861c2a7c6/acceptance/e2e/u1-combined-funding.spec.cjs#L189) · [现场](failures/UI07.png) · [轨迹摘录](failures/UI07.txt) | 重开关联已有收款应显示“尚未保存”横幅 | [静默恢复两项 500](silent/41-restored.png)，确认前应收 1,000，确认后 500。[另一笔 1,200 分为 700、300 和未分配 200](silent/42-multi.png)，[实收合计 1,700](silent/43-receipts.png)。 |

现场图片由原 Playwright 失败用例产生。轨迹摘录取自对应 trace.zip 的末段操作和选择器。补充操作分别使用原用例导出的合成账套或通过原有产品接口构建的独立样本，按当前页面入口执行。[补充记录一](logs/continue.log) · [补充记录二](logs/silent.log)。没有将补充结果计入正式通过数。

需独立审定的细节包括认领依据适用范围、对历史手填名的展示位置、核销行合并，以及结汇关联操作迁移。正式迁移须沿用现有受保护文件审批流程。
