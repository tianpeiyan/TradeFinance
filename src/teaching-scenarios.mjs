import finance from '../acceptance/fixtures/finance.json' with { type: 'json' };

const fixtureVersion = 1;
const catalog = [
  { scenarioId: 'A', title: '一笔完整订单', defaultStage: 'settled', stages: [
    { stage: 'prepayment', title: '预收与采购首付' },
    { stage: 'receivable_ready', title: '已确认应收，待核销收款' },
    { stage: 'settled', title: '首次保存结算' },
    { stage: 'stale', title: '新增费用，旧结算待更新' },
    { stage: 'updated', title: '更新结算，保留历史' },
  ] },
  { scenarioId: 'B', title: '跨订单分配与撤销', defaultStage: 'ready', stages: [
    { stage: 'ready', title: '准备练习撤销' },
  ] },
  { scenarioId: 'FX', title: '原币收齐与汇率差异', defaultStage: 'settled', stages: [
    { stage: 'settled', title: '美元已收齐' },
  ] },
].map((entry) => ({ ...entry, fixtureVersion }));

export const listTeachingScenarios = () => structuredClone(catalog);

export function teachingSelection({ scenarioId, stage } = {}) {
  const entry = catalog.find((item) => item.scenarioId === scenarioId);
  if (!entry) throw new Error('请选择有效的演示场景。');
  const selected = stage === undefined ? entry.defaultStage : stage;
  if (!entry.stages.some((item) => item.stage === selected)) throw new Error('请选择该场景的有效阶段。');
  return { scenarioId, stage: selected, fixtureVersion };
}

const date = '2026-06-01';
const syntheticFile = (number, purpose) => [new File(
  ['外贸财务教学样例\n合成单据 ' + number + '\n' + purpose + '\n'], number + '.txt',
  { type: 'text/plain;charset=utf-8', lastModified: Date.parse(date) },
)];

function sale(session, customerId, number, amount, input) {
  const id = session.createSale({ customerId, number, amount, date, ...input, attachments: syntheticFile(number, '销售合同') }, { submit: true });
  session.approveSale(id);
  return id;
}

function purchase(session, saleId, supplierId, number, amount) {
  const description = '教学样例采购合同';
  const id = session.createPurchase({
    saleId, supplierId, number, amount, date, description, attachments: syntheticFile(number, description),
  }, { submit: true });
  session.approvePurchase(id);
  return id;
}

function application(session, payeeId, number, purpose, lines, applicationDate = date) {
  const id = session.createPaymentApplication({
    payeeId, number, date: applicationDate, purpose, lines, attachments: syntheticFile(number, purpose),
  }, { submit: true });
  session.approvePaymentApplication(id);
  return id;
}

function payment(session, applicationId, reference, amount, paymentDate, allocations) {
  const id = session.recordPayment(applicationId, {
    date: paymentDate, reference, amount, allocations, paymentMethod: '银行转账', attachments: syntheticFile(reference, '付款凭证'),
  });
  return session.getActualPayment(id).allocations;
}

function receivable(session, saleId, number, input = {}) {
  const id = session.createReceivable({
    saleId, number, date, sourceType: 'sale', ...input, attachments: syntheticFile(number, '结汇依据'),
  });
  session.confirmReceivable(id);
  return id;
}

function receipt(session, customerId, number, amount, receiptDate, input) {
  return session.createReceipt({
    customerId, number, amount, date: receiptDate, ...input, attachments: syntheticFile(number, '模拟银行回单'),
  });
}

function collect(session, receivableId, shares) {
  session.confirmCollections(shares.map(({ id, amount }) => ({ fundAllocationId: id, receivableId, amount })));
}

function saveVersion(session, saleId, number, settlementDate) {
  const expectedSourceRevision = session.previewSettlement(saleId).sourceRevision;
  return session.saveSettlement(saleId, {
    number, date: settlementDate, expectedSourceRevision,
    taxDivisor: finance.A.refundDivisor, taxMultiplier: finance.A.refundMultiplier,
  });
}

function sampleA(session, stage) {
  const a = finance.A;
  const customerId = session.createCustomer({ name: '样例 A 出口客户', code: 'DEMO-D6-A-CUSTOMER' });
  const supplierId = session.createCustomer({ name: '样例 A 采购供应商', code: 'DEMO-D6-A-SUPPLIER', type: 'supplier' });
  const saleId = sale(session, customerId, 'DEMO-D6-A', a.contract, { advanceBasis: 'amount', advanceAmount: a.receipts[0] });
  const receiptId = receipt(session, customerId, 'DEMO-D6-A-RECEIPT-1', a.receipts[0], '2026-06-02');
  const firstShareId = session.allocateReceipt(receiptId, { saleId, amount: a.receipts[0], reason: '销售合同预收款' });
  const manifest = { saleIds: [saleId], receiptIds: [receiptId], settlementIds: [] };
  const lines = a.procurements.map((amount, index) => ({
    type: 'goods', saleId, amount,
    purchaseId: purchase(session, saleId, supplierId, 'DEMO-D6-A-PURCHASE-' + (index + 1), amount),
  }));
  const goodsApp = application(session, supplierId, 'DEMO-D6-A-GOODS', '支付两份采购合同货款', lines);
  const [firstLine] = session.getPaymentApplication(goodsApp).lines;
  const firstPayment = payment(session, goodsApp, 'DEMO-D6-A-PAY-1', a.receipts[0], '2026-06-03', [
    { lineId: firstLine.id, amount: a.receipts[0] },
  ]);
  if (stage === 'prepayment') return manifest;

  const shipmentNumber = 'DEMO-D6-A-SHIPMENT';
  const shipmentId = session.createShipment({
    saleId, number: shipmentNumber, date: '2026-06-15', amount: a.shipment, description: '教学样例出运',
    attachments: syntheticFile(shipmentNumber, '出运依据'),
  });
  const receivableId = receivable(session, saleId, 'DEMO-D6-A-RECEIVABLE', {
    date: '2026-06-16', sourceType: 'shipment', shipmentIds: [shipmentId],
    adjustments: [{ amount: a.customerCharge, reason: '按约定向客户加收交付费用' }],
  });
  if (stage === 'receivable_ready') return manifest;

  collect(session, receivableId, [{ id: firstShareId, amount: a.receipts[0] }, ...firstPayment]);
  const tail = receipt(session, customerId, 'DEMO-D6-A-RECEIPT-2', a.receipts[1], '2026-07-02');
  session.allocateReceipt(tail, { saleId, amount: a.receipts[1], receivableId });
  manifest.receiptIds.push(tail);
  const goodsRemaining = session.getPaymentApplication(goodsApp).remainingAmount;
  collect(session, receivableId, payment(session, goodsApp, 'DEMO-D6-A-PAY-2', goodsRemaining, '2026-07-03'));

  function paidExpense(suffix, purpose, amount, paidDate) {
    const app = application(session, supplierId, 'DEMO-D6-A-' + suffix, purpose, [{ type: 'direct', saleId, amount }], paidDate);
    collect(session, receivableId, payment(session, app, 'DEMO-D6-A-' + suffix + '-PAY', amount, paidDate));
  }

  paidExpense('DIRECT', '订单直接费用', a.directPaid, '2026-07-04');
  paidExpense('AFTERSALES-1', '原有售后费用', a.afterSalesPaid, '2026-07-05');
  const refundNumber = 'DEMO-D6-A-TAX';
  session.recordTaxReceipt({
    saleId, number: refundNumber, date: '2026-07-06', amount: a.actualRefund,
    attachments: syntheticFile(refundNumber, '实际退税到账凭证'),
  });
  manifest.settlementIds.push(saveVersion(session, saleId, 'DEMO-D6-A-SET-1', '2026-07-07'));
  if (stage === 'settled') return manifest;

  paidExpense('AFTERSALES-2', '模拟追加售后', a.laterAfterSalesPaid, '2026-07-08');
  if (stage === 'updated') manifest.settlementIds.push(saveVersion(session, saleId, 'DEMO-D6-A-SET-2', '2026-07-09'));
  return manifest;
}

function sampleB(session) {
  const b = finance.B;
  const customerId = session.createCustomer({ name: '样例 B/C 共同客户', code: 'DEMO-D6-BC-CUSTOMER' });
  const supplierId = session.createCustomer({ name: '样例 B/C 共同供应商', code: 'DEMO-D6-BC-SUPPLIER', type: 'supplier' });
  const orders = ['DEMO-D6-B', 'DEMO-D6-C'].map((number, index) => {
    const saleId = sale(session, customerId, number, b.allocations[index]);
    const amount = b.details[index];
    return {
      saleId, amount, receivableId: receivable(session, saleId, number + '-RECEIVABLE'),
      purchaseId: purchase(session, saleId, supplierId, number + '-PURCHASE', amount),
    };
  });
  const receiptId = receipt(session, customerId, 'DEMO-D6-BC-RECEIPT', b.receipt, '2026-06-03');
  for (const [index, { saleId, receivableId }] of orders.entries()) {
    session.allocateReceipt(receiptId, { saleId, receivableId, amount: b.allocations[index] });
  }
  const app = application(session, supplierId, 'DEMO-D6-BC-GOODS', '支付 B/C 货款',
    orders.map(({ saleId, purchaseId, amount }) => ({ type: 'goods', saleId, purchaseId, amount })));
  const lines = session.getPaymentApplication(app).lines;
  const firstPayment = payment(session, app, 'DEMO-D6-BC-PAY-1', b.payments[0], '2026-06-04',
    b.firstPaymentAllocation.map((amount, index) => ({ lineId: lines[index].id, amount })));
  const lastPayment = payment(session, app, 'DEMO-D6-BC-PAY-2', b.payments[1], '2026-06-04');
  for (const order of orders) collect(session, order.receivableId,
    [...firstPayment, ...lastPayment].filter((share) => share.saleId === order.saleId));
  const cost = application(session, supplierId, 'DEMO-D6-BC-INDIRECT', '公司间接费用', [{ type: 'indirect', amount: b.indirectPaid }]);
  payment(session, cost, 'DEMO-D6-BC-INDIRECT-PAY', b.indirectPaid, '2026-06-05');
  return { saleIds: orders.map(({ saleId }) => saleId), receiptIds: [receiptId], settlementIds: [] };
}

function sampleFx(session) {
  const fx = finance.FX;
  const customerId = session.createCustomer({ name: '样例 FX 美元客户', code: 'DEMO-D6-FX-CUSTOMER' });
  const currency = 'USD';
  const saleId = sale(session, customerId, 'DEMO-D6-FX', fx.receivableUSD, { currency, rate: fx.receivableRate });
  const receivableId = receivable(session, saleId, 'DEMO-D6-FX-RECEIVABLE', { currency, rate: fx.receivableRate });
  const receiptIds = fx.receiptsUSD.map((amount, index) => {
    const id = receipt(session, customerId, 'DEMO-D6-FX-RECEIPT-' + (index + 1), amount, '2026-06-0' + (index + 3),
      { currency, rate: fx.rates[index] });
    session.allocateReceipt(id, { saleId, receivableId, amount });
    return id;
  });
  return { saleIds: [saleId], receiptIds, settlementIds: [] };
}

export function buildTeachingScenario(session, { scenarioId, stage }) {
  return { A: sampleA, B: sampleB, FX: sampleFx }[scenarioId](session, stage);
}
