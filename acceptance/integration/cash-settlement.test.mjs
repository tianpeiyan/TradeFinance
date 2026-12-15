import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// D4-D5 independent business acceptance. See docs/acceptance/d4-d5.md.
// All operations use the UI's real session. Fixed expected amounts come from
// the approved synthetic fixture or the explicit examples below, never from
// product calculators. Existing acceptance files must remain unchanged.
const fixture = JSON.parse(readFileSync(new URL('../fixtures/finance.json', import.meta.url), 'utf8'));
const date = '2026-06-01';
const laterDate = '2026-07-01';
const attachments = [{ name: 'synthetic-finance-evidence.txt', size: 1 }];

async function world(orders = [{ number: 'A', amount: 100000 }]) {
  const s = await createSession();
  await s.setRole('employeeA');
  const customerId = await s.createCustomer({ name: 'D45演示客户', code: 'D45-C', type: 'customer' });
  const supplierId = await s.createCustomer({ name: 'D45演示供应商', code: 'D45-S', type: 'supplier' });
  const sales = [];
  for (const order of orders) {
    const currency = order.currency ?? 'CNY';
    const rate = order.rate ?? 1;
    const id = await s.createSale({ customerId, number: 'DEMO-D45-' + order.number, date,
      amount: order.amount, currency, rate });
    await s.submitSale(id);
    await s.setRole('owner');
    await s.approveSale(id);
    await s.setRole('employeeA');
    sales.push({ ...order, id, currency, rate });
  }
  await s.setRole('owner');
  return { s, customerId, supplierId, sales };
}

async function purchase(s, supplierId, saleId, number, amount, currency = 'CNY', rate = 1) {
  const id = await s.createPurchase({ saleId, supplierId, number, amount, currency, rate,
    date, description: '模拟采购依据', attachments }, { submit: true });
  await s.approvePurchase(id);
  return id;
}

async function application(s, supplierId, number, lines, currency = 'CNY', rate = 1, purpose = '模拟付款') {
  const id = await s.createPaymentApplication({ payeeId: supplierId, number, lines, currency,
    rate, date, purpose }, { submit: true });
  await s.approvePaymentApplication(id);
  return id;
}

async function paid(s, supplierId, number, line, options = {}) {
  const currency = options.currency ?? 'CNY';
  const rate = options.rate ?? 1;
  const applicationId = await application(s, supplierId, number, [line], currency, rate, options.purpose);
  const paymentId = await s.recordPayment(applicationId, { paymentMethod: '银行转账', date: options.date ?? date,
    amount: line.amount, currency, rate, fee: options.fee ?? 0, reference: number + '-BANK' });
  return { applicationId, paymentId };
}

async function receivable(s, sale, number, confirm = true) {
  const id = await s.createReceivable({ saleId: sale.id, number, date, sourceType: 'sale',
    currency: sale.currency, rate: sale.rate, attachments: [] });
  if (confirm) await s.confirmReceivable(id);
  return id;
}

async function receipt(s, customerId, number, amount, currency = 'CNY', rate = 1, receiptDate = date) {
  return s.createReceipt({ customerId, number, amount, currency, rate, date: receiptDate, attachments });
}

async function paymentAllocation(s, paymentId, predicate = () => true) {
  const allocation = (await s.getActualPayment(paymentId)).allocations.find(predicate);
  assert.ok(allocation?.id, 'Every actual-payment share needs its own stable public ID.');
  return allocation;
}

async function collect(s, fundAllocationId, receivableId, amount) {
  const ids = await s.confirmCollections([{ fundAllocationId, receivableId, amount }]);
  assert.equal(ids.length, 1);
  assert.ok(ids[0]);
  return ids[0];
}

async function amounts(value, expected) {
  const actual = await value;
  for (const [key, amount] of Object.entries(expected)) assert.equal(actual[key], amount, key);
  return actual;
}

async function cashSnapshot(s) {
  const financials = await s.getFinancials();
  const fields = ['actualReceipts', 'actualTaxReceipts', 'cashReceipts', 'actualPayments',
    'paymentFees', 'cashPayments', 'netCash', 'unallocatedReceipts', 'unallocatedPayments'];
  return Object.fromEntries(fields.map(field => [field, financials[field]]));
}

async function unchanged(operation, read) {
  const before = structuredClone(await read());
  await assert.rejects(operation);
  assert.deepEqual(await read(), before, 'Rejected operations must not partially change records or money.');
}

async function save(s, saleId, number, options = {}) {
  const preview = await s.previewSettlement(saleId, options);
  assert.notEqual(preview.sourceRevision, undefined);
  const id = await s.saveSettlement(saleId, { ...options, expectedSourceRevision: preview.sourceRevision, date, number });
  return { id, preview, snapshot: await s.getSettlement(id) };
}

function centsTotal(items, key = 'cnyAmount') {
  return items.reduce((total, item) => total + Math.round(item[key] * 100), 0);
}

function tryMutation(change) {
  try { change(); } catch (error) { assert.ok(error instanceof TypeError); }
}

test('D4-D5: B/C receipt allocation and two distinct reversals preserve the single cash fact', async () => {
  const { s, customerId, sales: [b, c] } = await world([
    { number: 'B', amount: 30000 }, { number: 'C', amount: 50000 },
  ]);
  const receiptId = await receipt(s, customerId, 'DEMO-BANK-BC', fixture.B.receipt);
  const bAllocation = await s.allocateReceipt(receiptId, { saleId: b.id, amount: fixture.B.allocations[0] });
  const cAllocation = await s.allocateReceipt(receiptId, { saleId: c.id, amount: fixture.B.allocations[1] });
  const originalWater = structuredClone(await s.getReceipt(receiptId));
  const exposedWater = await s.getReceipt(receiptId);
  tryMutation(() => { exposedWater.allocations[0].amount = 999999; });
  tryMutation(() => { exposedWater.attachments[0].name = 'attempted rewrite'; });
  assert.deepEqual(await s.getReceipt(receiptId), originalWater);
  await amounts(s.getReceipt(receiptId), { amount: 100000, cnyAmount: 100000, unallocatedAmount: fixture.B.unallocated });
  await amounts(s.getFinancials(), { actualReceipts: 100000, cashReceipts: 100000, netCash: 100000 });
  await amounts(s.getOrderFinancials(c.id), { actualReceipts: 50000, formalReceipts: 0, uncollectedReceipts: 50000 });
  const rb = await receivable(s, b, 'DEMO-INV-B');
  const rc = await receivable(s, c, 'DEMO-INV-C');
  const beforeRecommendations = await s.getReceipt(receiptId);
  const candidates = await s.getCollectionCandidates(rb);
  assert.ok(candidates.some(candidate => candidate.fundAllocationId === bAllocation && candidate.kind === 'receipt'));
  assert.deepEqual(await s.getCollectionCandidates(rb), candidates);
  assert.deepEqual(await s.getReceipt(receiptId), beforeRecommendations);
  await collect(s, bAllocation, rb, 20000);
  await collect(s, bAllocation, rb, 10000);
  const cCollection = await collect(s, cAllocation, rc, 50000);
  await amounts(s.getReceivableFinancials(rb), { receivedAmount: 30000, outstandingAmount: 0 });
  const read = async () => ({ receipt: await s.getReceipt(receiptId), financials: await s.getFinancials(),
    order: await s.getOrderFinancials(c.id), collection: await s.getCollection(cCollection) });
  await unchanged(async () => s.reverseReceiptAllocation(cAllocation, { reason: '还有正式归集' }), read);
  await unchanged(async () => s.reverseCollection(cCollection, { reason: '   ' }), read);
  const started = Date.now();
  await s.reverseCollection(cCollection, { reason: '模拟撤销正式认领' });
  const reversed = await s.getCollection(cCollection);
  assert.equal(reversed.status, 'reversed');
  assert.equal(reversed.sourceId, receiptId);
  assert.equal(reversed.reversal.reason, '模拟撤销正式认领');
  assert.equal(reversed.reversal.role, 'owner');
  assert.ok(Date.parse(reversed.reversal.date) >= started - 1000);
  assert.ok(Date.parse(reversed.reversal.date) <= Date.now() + 1000);
  await amounts(s.getReceipt(receiptId), { unallocatedAmount: 20000 });
  await amounts(s.getOrderFinancials(c.id), { actualReceipts: 50000, formalReceipts: 0, uncollectedReceipts: 50000 });
  await unchanged(async () => s.reverseCollection(cCollection, { reason: '重复撤销' }), read);
  await unchanged(async () => s.reverseReceiptAllocation(cAllocation, { reason: ' ' }), read);
  await s.reverseReceiptAllocation(cAllocation, { reason: '改正订单归属' });
  const water = await s.getReceipt(receiptId);
  assert.equal(water.unallocatedAmount, fixture.B.unallocatedAfterReversal);
  const reversedAllocation = water.allocations.find(item => item.id === cAllocation);
  assert.equal(reversedAllocation.status, 'reversed');
  assert.equal(reversedAllocation.reversal.reason, '改正订单归属');
  assert.equal(reversedAllocation.reversal.role, 'owner');
  assert.ok(Number.isFinite(Date.parse(reversedAllocation.reversal.date)));
  await amounts(s.getOrderFinancials(c.id), { actualReceipts: 0, formalReceipts: 0, uncollectedReceipts: 0 });
  await amounts(s.getFinancials(), { actualReceipts: 100000, unallocatedReceipts: 70000 });
  await unchanged(async () => s.reverseReceiptAllocation(cAllocation, { reason: '重复撤销' }), read);
  await unchanged(async () => s.allocateReceipt(receiptId, { saleId: c.id, amount: 70000.01 }), read);
});

test('D4-D5: batch confirmation and allocation-with-confirmation are atomic and validate current balances', async () => {
  const { s, customerId, sales: [a, b] } = await world([{ number: 'A', amount: 100 }, { number: 'B', amount: 100 }]);
  const ra = await receivable(s, a, 'DEMO-ATOMIC-INV-A');
  const rb = await receivable(s, b, 'DEMO-ATOMIC-INV-B');
  const draft = await receivable(s, a, 'DEMO-ATOMIC-DRAFT', false);
  const receiptId = await receipt(s, customerId, 'DEMO-ATOMIC-BANK', 120);
  const aa = await s.allocateReceipt(receiptId, { saleId: a.id, amount: 70 });
  const ab = await s.allocateReceipt(receiptId, { saleId: b.id, amount: 30 });
  const read = async () => ({ water: await s.getReceipt(receiptId), finance: await s.getFinancials(),
    a: await s.getReceivableFinancials(ra), b: await s.getReceivableFinancials(rb) });
  await unchanged(async () => s.confirmCollections([
    { fundAllocationId: aa, receivableId: ra, amount: 20 },
    { fundAllocationId: ab, receivableId: ra, amount: 1 },
  ]), read);
  await unchanged(async () => s.confirmCollections([
    { fundAllocationId: aa, receivableId: ra, amount: 40 },
    { fundAllocationId: aa, receivableId: ra, amount: 40 },
  ]), read);
  await unchanged(async () => s.confirmCollections([{ fundAllocationId: aa, receivableId: draft, amount: 1 }]), read);
  await unchanged(async () => s.allocateReceipt(receiptId, { saleId: a.id, amount: 10, receivableId: rb }), read);
  await unchanged(async () => s.allocateReceipt(receiptId, { saleId: a.id, amount: 10, receivableId: draft }), read);
  const oldCandidates = await s.getCollectionCandidates(ra);
  assert.ok(oldCandidates.some(candidate => candidate.fundAllocationId === aa && candidate.availableAmount === 70));
  await collect(s, aa, ra, 20);
  await unchanged(async () => s.confirmCollections([{ fundAllocationId: aa, receivableId: ra, amount: 70 }]), read);
  await amounts(s.getReceivableFinancials(ra), { receivedAmount: 20, outstandingAmount: 80 });
  await s.allocateReceipt(receiptId, { saleId: a.id, amount: 10, receivableId: ra });
  await amounts(s.getReceivableFinancials(ra), { receivedAmount: 30, outstandingAmount: 70 });
  await amounts(s.getReceipt(receiptId), { unallocatedAmount: 10 });
  await unchanged(async () => receipt(s, customerId, 'DEMO-ATOMIC-BANK', 120), read);
  const otherCustomer = await s.createCustomer({ name: '不同客户', code: 'D45-OTHER', type: 'customer' });
  const otherSale = await s.createSale({ customerId: otherCustomer, number: 'DEMO-OTHER-CUSTOMER', amount: 100,
    date, currency: 'CNY', rate: 1 });
  await unchanged(async () => s.allocateReceipt(receiptId, { saleId: otherSale, amount: 1 }), read);
  const extraReceipt = await receipt(s, customerId, 'DEMO-ATOMIC-EXTRA-BANK', 50);
  const extraAllocation = await s.allocateReceipt(extraReceipt, { saleId: a.id, amount: 50 });
  const readBoth = async () => ({ original: await read(), extra: await s.getReceipt(extraReceipt) });
  // Both source shares can individually cover 50, but the target has only 70 left.
  await unchanged(async () => s.confirmCollections([
    { fundAllocationId: aa, receivableId: ra, amount: 50 },
    { fundAllocationId: extraAllocation, receivableId: ra, amount: 50 },
  ]), readBoth);
});

test('D4-D5: ambiguous suggestions stay unselected; partial receipts, excess cash and currency mismatch remain visible', async () => {
  const { s, customerId, sales: [a, b] } = await world([
    { number: 'MULTI', amount: 1000 }, { number: 'CURRENCY-GUARD', amount: 1000 },
  ]);
  const receivables = [];
  for (const [index, amount] of [600, 400].entries()) {
    const shipmentId = await s.createShipment({ saleId: a.id, number: 'DEMO-MULTI-SHIP-' + index,
      date, amount, currency: 'CNY', rate: 1, description: '分次出运', attachments: [] });
    const id = await s.createReceivable({ saleId: a.id, number: 'DEMO-MULTI-INV-' + index, date,
      sourceType: 'shipment', shipmentIds: [shipmentId], currency: 'CNY', rate: 1 });
    await s.confirmReceivable(id);
    receivables.push(id);
  }
  const [r1, r2] = receivables;
  const receiptId = await receipt(s, customerId, 'DEMO-MULTI-BANK', 1200);
  const allocationId = await s.allocateReceipt(receiptId, { saleId: a.id, amount: 1200 });
  const before = await s.getReceipt(receiptId);
  for (const id of receivables) {
    const candidate = (await s.getCollectionCandidates(id)).find(item => item.fundAllocationId === allocationId);
    assert.ok(candidate);
    assert.equal(candidate.recommendedAmount, 0, 'More than one confirmed target requires an explicit choice.');
  }
  assert.deepEqual(await s.getReceipt(receiptId), before);
  await collect(s, allocationId, r1, 200);
  const read = async () => ({ water: await s.getReceipt(receiptId), balance: await s.getReceivableFinancials(r1) });
  await unchanged(async () => s.confirmCollections([{ fundAllocationId: allocationId, receivableId: r1, amount: 400.01 }]), read);
  await collect(s, allocationId, r1, 400);
  await collect(s, allocationId, r2, 400);
  for (const id of receivables) await amounts(s.getReceivableFinancials(id), { outstandingAmount: 0 });
  await amounts(s.getFinancials(), { actualReceipts: 1200 });
  await amounts(s.getOrderFinancials(a.id), { actualReceipts: 1200, formalReceipts: 1000, uncollectedReceipts: 200 });
  assert.equal((await s.getReceipt(receiptId)).allocations[0].uncollectedAmount, 200);
  const unpaidTarget = await receivable(s, b, 'DEMO-CURRENCY-GUARD-INV');
  const foreign = await receipt(s, customerId, 'DEMO-MULTI-USD', 5, 'USD', 7);
  const foreignAllocation = await s.allocateReceipt(foreign, { saleId: b.id, amount: 5 });
  const readForeign = async () => ({ water: await s.getReceipt(foreign), balance: await s.getReceivableFinancials(unpaidTarget),
    finance: await s.getFinancials() });
  await unchanged(async () => s.confirmCollections([{ fundAllocationId: foreignAllocation, receivableId: unpaidTarget, amount: 1 }]), readForeign);
  await amounts(s.getFinancials(), { actualReceipts: 1235 });
  await amounts(s.getOrderFinancials(a.id), { actualReceipts: 1200, formalReceipts: 1000, uncollectedReceipts: 200 });
  await amounts(s.getOrderFinancials(b.id), { actualReceipts: 35, formalReceipts: 0, uncollectedReceipts: 35 });
  await amounts(s.getReceivableFinancials(unpaidTarget), { receivedAmount: 0, outstandingAmount: 1000 });
});

test('D4-D5: FX balances use original currency; CNY costs can belong to a USD receivable without paying it', async () => {
  const { s, customerId, supplierId, sales: [fx, cost] } = await world([
    { number: 'FX', amount: fixture.FX.receivableUSD, currency: 'USD', rate: fixture.FX.receivableRate },
    { number: 'FX-COST', amount: 1000, currency: 'USD', rate: 6.7 },
  ]);
  const rf = await receivable(s, fx, 'DEMO-FX-INV');
  const rc = await receivable(s, cost, 'DEMO-FX-COST-INV');
  const purchaseId = await purchase(s, supplierId, cost.id, 'DEMO-FX-COST-PURCHASE', 8000);
  const payment = await paid(s, supplierId, 'DEMO-FX-COST-PAY',
    { type: 'goods', saleId: cost.id, purchaseId, amount: 8000 });
  const costAllocation = await paymentAllocation(s, payment.paymentId);
  await collect(s, costAllocation.id, rc, 8000);
  await amounts(s.getReceivableFinancials(rc), { receivableAmount: 1000, receivedAmount: 0,
    outstandingAmount: 1000, paymentCnyAmount: 8000 });
  await amounts(s.previewSettlement(cost.id), { receipts: 0, goodsPayments: 8000, result: -8000 });
  const first = await receipt(s, customerId, 'DEMO-FX-BANK-1', fixture.FX.receiptsUSD[0], 'USD', fixture.FX.rates[0]);
  await s.allocateReceipt(first, { saleId: fx.id, amount: 3000, receivableId: rf });
  await amounts(s.getReceivableFinancials(rf), { currency: 'USD', receivableAmount: 10000,
    receivedAmount: 3000, outstandingAmount: 7000, receivedCnyAmount: 20250,
    receivableCnyAmount: 67000, exchangeDifferenceCny: 150 });
  const second = await receipt(s, customerId, 'DEMO-FX-BANK-2', fixture.FX.receiptsUSD[1], 'USD', fixture.FX.rates[1]);
  await s.allocateReceipt(second, { saleId: fx.id, amount: 7000, receivableId: rf });
  await amounts(s.getReceivableFinancials(rf), { currency: 'USD', receivableAmount: 10000,
    receivedAmount: 10000, outstandingAmount: fixture.FX.outstandingUSD,
    receivedCnyAmount: fixture.FX.receiptsCNY, receivableCnyAmount: fixture.FX.receivableCNY,
    exchangeDifferenceCny: 1200, paymentCnyAmount: 0 });
  assert.equal((await s.getReceipt(first)).rate, 6.75);
  assert.equal((await s.getReceipt(second)).rate, 6.85);
  assert.equal((await s.getReceivable(rf)).rate, 6.7);
  await amounts(s.getOrderFinancials(fx.id), { actualReceipts: 68200, formalReceipts: 68200, currentCashDifference: 68200 });
});

test('D4-D5: existing multi-line payments expose unique actual shares; formal reversal never reopens paid approval', async () => {
  const { s, supplierId, sales: [b, c] } = await world([{ number: 'B', amount: 20000 }, { number: 'C', amount: 30000 }]);
  const pb = await purchase(s, supplierId, b.id, 'DEMO-PURCHASE-B', 20000);
  const pc = await purchase(s, supplierId, c.id, 'DEMO-PURCHASE-C', 30000);
  const app = await application(s, supplierId, 'DEMO-PAY-BC', [
    { type: 'goods', saleId: b.id, purchaseId: pb, amount: 20000 },
    { type: 'goods', saleId: c.id, purchaseId: pc, amount: 30000 },
  ]);
  const [bl, cl] = (await s.getPaymentApplication(app)).lines;
  const first = await s.recordPayment(app, { paymentMethod: '银行转账', date, amount: fixture.B.payments[0], currency: 'CNY', rate: 1,
    allocations: [{ lineId: bl.id, amount: 20000 }, { lineId: cl.id, amount: 10000 }] });
  const second = await s.recordPayment(app, { paymentMethod: '银行转账', date: laterDate, amount: fixture.B.payments[1], currency: 'CNY', rate: 1 });
  const firstView = await s.getActualPayment(first);
  const secondView = await s.getActualPayment(second);
  assert.equal(firstView.id, first);
  assert.equal(secondView.id, second);
  assert.equal((await s.listActualPayments()).length, 2);
  assert.equal(new Set([...firstView.allocations, ...secondView.allocations].map(item => item.id)).size, 3);
  const ba = firstView.allocations.find(item => item.saleId === b.id);
  const ca1 = firstView.allocations.find(item => item.saleId === c.id);
  const ca2 = secondView.allocations[0];
  assert.equal(ba.applicationId, app);
  assert.equal(ba.lineId, bl.id);
  assert.equal(ca1.lineId, ca2.lineId);
  const rb = await receivable(s, b, 'DEMO-PAY-INV-B');
  const rc = await receivable(s, c, 'DEMO-PAY-INV-C');
  await collect(s, ba.id, rb, 20000);
  const cc = await collect(s, ca1.id, rc, 10000);
  await collect(s, ca2.id, rc, 20000);
  await s.reverseCollection(cc, { reason: '重新核对成本归属' });
  await amounts(s.getPaymentApplication(app), { paidAmount: 50000, remainingAmount: 0 });
  await amounts(s.getPurchase(pc), { paidAmount: 30000, unpaidAmount: 0 });
  await amounts(s.getOrderFinancials(c.id), { actualGoodsPayments: 30000, formalPayments: 20000, uncollectedPayments: 10000 });
  const indirect = await paid(s, supplierId, 'DEMO-PAY-INDIRECT', { type: 'indirect', amount: fixture.B.indirectPaid });
  const indirectAllocation = await paymentAllocation(s, indirect.paymentId);
  const read = async () => ({ actuals: await s.listActualPayments(), company: await s.getFinancials(),
    b: await s.getReceivableFinancials(rb), application: await s.getPaymentApplication(app) });
  await unchanged(async () => s.confirmCollections([{ fundAllocationId: indirectAllocation.id, receivableId: rb, amount: 1 }]), read);
  await unchanged(async () => s.confirmCollections([{ fundAllocationId: ca1.id, receivableId: rb, amount: 1 }]), read);
  await unchanged(async () => s.recordPayment(app, { paymentMethod: '银行转账', date, amount: 1, currency: 'CNY', rate: 1 }), read);
  assert.ok(!(await s.getCollectionCandidates(rb)).some(item => item.fundAllocationId === indirectAllocation.id));
  await amounts(s.getFinancials(), { actualPayments: fixture.B.companyPaid, indirectExpenses: 1000, cashPayments: 51000 });
  await amounts(s.getOrderFinancials(b.id), { actualPayments: 20000 });
  await amounts(s.getOrderFinancials(c.id), { actualPayments: 30000 });
});

test('D4-D5: exceptional cash exists before paperwork; later links consume approval without duplicating cash', async () => {
  const { s, supplierId, sales: [a] } = await world([{ number: 'BACKFILL', amount: 5000 }]);
  const paymentId = await s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'DEMO-EXCEPTION', payeeId: supplierId,
    date, amount: 1200, currency: 'CNY', rate: 1, fee: 10, reason: '银行已经付款，补齐关联手续', attachments });
  await amounts(s.getActualPayment(paymentId), { amount: 1200, cnyAmount: 1200, unallocatedAmount: 1200 });
  await amounts(s.getFinancials(), { actualPayments: 1200, paymentFees: 10, cashPayments: 1210, unallocatedPayments: 1200 });
  const allocationId = await s.allocateExceptionalPayment(paymentId, { type: 'goods', saleId: a.id,
    amount: 1000, reason: '确认这部分属于本订单货款，采购手续待补' });
  await amounts(s.getActualPayment(paymentId), { unallocatedAmount: 200 });
  await amounts(s.getOrderFinancials(a.id), { actualGoodsPayments: 1000 });
  const purchaseId = await purchase(s, supplierId, a.id, 'DEMO-BACKFILL-PURCHASE', 1000);
  await amounts(s.getPurchase(purchaseId), { paidAmount: 0, unpaidAmount: 1000 });
  await s.linkPaymentAllocation(allocationId, { purchaseId, reason: '已核实采购合同，沿用原实付份额' });
  assert.equal((await paymentAllocation(s, paymentId, item => item.id === allocationId)).purchaseId, purchaseId);
  await amounts(s.getPurchase(purchaseId), { paidAmount: 1000, unpaidAmount: 0 });
  await amounts(s.getFinancials(), { actualPayments: 1200, cashPayments: 1210 });
  const app = await application(s, supplierId, 'DEMO-BACKFILL-APP', [
    { type: 'goods', saleId: a.id, purchaseId, amount: 1000 },
  ]);
  const lineId = (await s.getPaymentApplication(app)).lines[0].id;
  const cashBefore = await cashSnapshot(s);
  await s.linkPaymentAllocation(allocationId, { applicationId: app, lineId, reason: '手续已批准，关联原实付' });
  await amounts(s.getPaymentApplication(app), { paidAmount: 1000, remainingAmount: 0 });
  await amounts(s.getPurchase(purchaseId), { paidAmount: 1000, unpaidAmount: 0 });
  assert.deepEqual(await cashSnapshot(s), cashBefore);
  assert.equal((await s.listActualPayments()).length, 1);
  const linked = await paymentAllocation(s, paymentId, item => item.id === allocationId);
  assert.equal(linked.applicationId, app);
  assert.equal(linked.lineId, lineId);
  assert.equal((await s.getActualPayment(paymentId)).date, date);
  const read = async () => ({ actual: await s.getActualPayment(paymentId), finance: await s.getFinancials(),
    app: await s.getPaymentApplication(app), purchase: await s.getPurchase(purchaseId) });
  await unchanged(async () => s.linkPaymentAllocation(allocationId, { applicationId: app, lineId, reason: '重复关联' }), read);
  await unchanged(async () => s.recordPayment(app, { paymentMethod: '银行转账', date: laterDate, amount: 1, currency: 'CNY', rate: 1 }), read);
  await s.allocateExceptionalPayment(paymentId, { type: 'direct', saleId: a.id, amount: 100, reason: '订单直接费用' });
  await s.allocateExceptionalPayment(paymentId, { type: 'indirect', amount: 100, reason: '公司日常费用' });
  await amounts(s.getActualPayment(paymentId), { unallocatedAmount: 0 });
  await amounts(s.getFinancials(), { actualPayments: 1200, paymentFees: 10, cashPayments: 1210, indirectExpenses: 100 });
  await amounts(s.getOrderFinancials(a.id), { actualGoodsPayments: 1000, actualDirectExpenses: 100, actualPayments: 1100 });
});

test('D4-D5: exceptional allocation validates approval, matching lines, limits and identity without discarding facts', async () => {
  const { s, supplierId, sales: [a] } = await world([{ number: 'GUARDS', amount: 5000 }]);
  const purchaseId = await purchase(s, supplierId, a.id, 'DEMO-GUARD-PURCHASE', 2000);
  const app = await s.createPaymentApplication({ payeeId: supplierId, number: 'DEMO-GUARD-APP', currency: 'CNY', rate: 1,
    date, purpose: '待补审批', lines: [{ type: 'goods', saleId: a.id, purchaseId, amount: 400 }] }, { submit: true });
  const lineId = (await s.getPaymentApplication(app)).lines[0].id;
  const input = { number: 'DEMO-GUARD-BANK', payeeId: supplierId, date, amount: 1000, currency: 'CNY', rate: 1,
    reason: ' ' };
  const paymentId = await s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' });
  assert.equal((await s.getActualPayment(paymentId)).reason, '');
  await amounts(s.getActualPayment(paymentId), { amount: 1000, unallocatedAmount: 1000 });
  const read = async () => ({ actuals: await s.listActualPayments(), receipts: await s.listReceipts(), finance: await s.getFinancials(),
    app: await s.getPaymentApplication(app) });
  const allocationInput = { type: 'goods', saleId: a.id, purchaseId, applicationId: app, lineId,
    amount: 400, reason: '补充付款依据' };
  await unchanged(async () => s.allocateExceptionalPayment(paymentId, allocationInput), read);
  await unchanged(async () => s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' }), read);
  await s.approvePaymentApplication(app);
  await unchanged(async () => s.allocateExceptionalPayment(paymentId, { ...allocationInput, amount: 400.01 }), read);
  await unchanged(async () => s.allocateExceptionalPayment(paymentId, { ...allocationInput, lineId: 'no-such-line' }), read);
  await unchanged(async () => s.allocateExceptionalPayment(paymentId, { type: 'indirect', saleId: a.id, amount: 1, reason: '错误性质' }), read);
  await s.allocateExceptionalPayment(paymentId, allocationInput);
  await amounts(s.getPaymentApplication(app), { paidAmount: 400, remainingAmount: 0 });
  const direct = await s.allocateExceptionalPayment(paymentId, { type: 'direct', saleId: a.id, amount: 600, reason: '已付直接费用' });
  await unchanged(async () => s.linkPaymentAllocation(direct, { applicationId: app, lineId, reason: '性质不匹配' }), read);
  const usdApp = await application(s, supplierId, 'DEMO-GUARD-USD-APP', [{ type: 'direct', saleId: a.id, amount: 600 }], 'USD', 7);
  const usdLine = (await s.getPaymentApplication(usdApp)).lines[0].id;
  await unchanged(async () => s.linkPaymentAllocation(direct, { applicationId: usdApp, lineId: usdLine, reason: '币种不匹配' }), read);
  await unchanged(async () => s.allocateExceptionalPayment(paymentId, { type: 'direct', saleId: a.id, amount: 0.01, reason: '超出实付' }), read);
  await amounts(s.getFinancials(), { actualPayments: 1000, unallocatedPayments: 0 });
  const unknownReceipt = { number: 'DEMO-UNKNOWN-PAYER', payerName: '待识别付款人', date, amount: 10, currency: 'CNY', rate: 1 };
  await unchanged(async () => s.createReceipt(unknownReceipt), read);
  for (const invalid of [{ amount: 0 }, { amount: -1 }, { date: '2026-02-30' }, { rate: Infinity }, { amount: Number.MAX_SAFE_INTEGER }]) {
    await unchanged(async () => s.createReceipt({ ...unknownReceipt, number: 'DEMO-INVALID-RECEIPT',
      reason: '验证无效资金不会留下半条记录', ...invalid }), read);
  }
  const unknownId = await s.createReceipt({ ...unknownReceipt, reason: '先保留实际到账，再核对客户' });
  await amounts(s.getReceipt(unknownId), { amount: 10, unallocatedAmount: 10 });
  const unknownPayment = await s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'DEMO-UNKNOWN-PAYEE', payeeName: '待识别收款人',
    date, amount: 20, currency: 'CNY', rate: 1, reason: '补录银行已发生支出',
    account: 'D45-OUT', bankReference: 'D45-UNKNOWN-BANK',
    attachments: [new File(['synthetic original payee evidence'], 'unknown-payee.txt', { type: 'text/plain' })] });
  await amounts(s.getActualPayment(unknownPayment), { amount: 20, unallocatedAmount: 20 });
  await s.allocateExceptionalPayment(unknownPayment, { type: 'direct', saleId: a.id, amount: 20,
    payeeId: supplierId, reason: '已人工核实收款人为该供应商，保留原名称' });
  const identified = await s.getActualPayment(unknownPayment);
  assert.equal(identified.payeeName, 'D45演示供应商');
  assert.equal(identified.confirmedPayeeId, supplierId);
  assert.equal(identified.date, date);
  assert.equal(identified.amount, 20);
  assert.equal(identified.account, 'D45-OUT');
  assert.equal(identified.bankReference, 'D45-UNKNOWN-BANK');
  assert.equal(await identified.attachments[0].text(), 'synthetic original payee evidence');
  const history = s.correctionHistory(unknownPayment);
  assert.equal(history[0].before.payeeName, '待识别收款人');
  assert.equal(history[0].role, 'owner');
  assert.ok(history[0].date);
  assert.equal(history[0].before.bankReference, 'D45-UNKNOWN-BANK');
  assert.equal(await history[0].before.attachments[0].text(), 'synthetic original payee evidence');
});

async function completeA() {
  const w = await world([{ number: 'A', amount: fixture.A.contract }]);
  const { s, customerId, supplierId, sales: [a] } = w;
  const p1 = await purchase(s, supplierId, a.id, 'DEMO-A-PURCHASE-1', fixture.A.procurements[0]);
  const p2 = await purchase(s, supplierId, a.id, 'DEMO-A-PURCHASE-2', fixture.A.procurements[1]);
  const app = await application(s, supplierId, 'DEMO-A-GOODS', [
    { type: 'goods', saleId: a.id, purchaseId: p1, amount: 50000 },
    { type: 'goods', saleId: a.id, purchaseId: p2, amount: 10000 },
  ]);
  const [l1, l2] = (await s.getPaymentApplication(app)).lines;
  const firstReceipt = await receipt(s, customerId, 'DEMO-A-RECEIPT-1', fixture.A.receipts[0]);
  const receiptAllocation = await s.allocateReceipt(firstReceipt, { saleId: a.id, amount: 30000 });
  const firstPayment = await s.recordPayment(app, { paymentMethod: '银行转账', date, amount: 30000, currency: 'CNY', rate: 1,
    allocations: [{ lineId: l1.id, amount: 20000 }, { lineId: l2.id, amount: 10000 }] });
  await amounts(s.getOrderFinancials(a.id), { actualReceipts: 30000, actualPayments: 30000,
    formalReceipts: 0, formalPayments: 0, uncollectedReceipts: 30000, uncollectedPayments: 30000 });
  const shipment = await s.createShipment({ saleId: a.id, number: 'DEMO-A-SHIP', amount: fixture.A.shipment,
    date, currency: 'CNY', rate: 1, description: '模拟出运', attachments: [] });
  const r = await s.createReceivable({ saleId: a.id, number: 'DEMO-A-INV', sourceType: 'shipment', shipmentIds: [shipment],
    date, currency: 'CNY', rate: 1, adjustments: [{ amount: fixture.A.customerCharge, reason: '客户承担额外费用' }] });
  await s.confirmReceivable(r);
  await collect(s, receiptAllocation, r, 30000);
  for (const allocation of (await s.getActualPayment(firstPayment)).allocations) await collect(s, allocation.id, r, allocation.amount);
  const finalReceipt = await receipt(s, customerId, 'DEMO-A-RECEIPT-2', fixture.A.receipts[1], 'CNY', 1, laterDate);
  await s.allocateReceipt(finalReceipt, { saleId: a.id, amount: 68000, receivableId: r });
  const finalPayment = await s.recordPayment(app, { paymentMethod: '银行转账', date: laterDate, amount: 30000, currency: 'CNY', rate: 1 });
  await collect(s, (await paymentAllocation(s, finalPayment)).id, r, 30000);
  for (const [number, amount, purpose] of [
    ['DEMO-A-DIRECT', fixture.A.directPaid, '订单直接费用'],
    ['DEMO-A-AFTERSALES', fixture.A.afterSalesPaid, '售后费用'],
  ]) {
    const payment = await paid(s, supplierId, number, { type: 'direct', saleId: a.id, amount }, { purpose });
    await collect(s, (await paymentAllocation(s, payment.paymentId)).id, r, amount);
  }
  await s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-A-TAX-1', date: '2026-08-01', amount: 2000, currency: 'CNY', rate: 1 });
  await s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-A-TAX-2', date: '2026-08-02', amount: 4000, currency: 'CNY', rate: 1 });
  return { ...w, a, receivableId: r };
}

test('D4-D5: A settles at 35000; later paid after-sales makes only a new version 33000', async () => {
  const { s, supplierId, a, receivableId } = await completeA();
  await amounts(s.getReceivableFinancials(receivableId), { receivableAmount: fixture.A.receivable,
    receivedAmount: 98000, outstandingAmount: 0, paymentCnyAmount: 69000 });
  await amounts(s.getOrderFinancials(a.id), { actualReceipts: 98000, actualGoodsPayments: 60000,
    actualDirectExpenses: 9000, actualTaxReceipts: 6000, currentCashDifference: fixture.A.savedResult });
  const first = await save(s, a.id, 'DEMO-A-SETTLEMENT-1');
  await amounts(first.preview, { receipts: 98000, goodsPayments: 60000, directExpenses: 9000,
    taxBaseGoodsPayments: 60000, theoreticalRefund: fixture.A.theoreticalRefund, actualRefund: 6000, result: fixture.A.savedResult });
  assert.equal(first.snapshot.version, 1);
  assert.equal(first.snapshot.status, 'saved');
  assert.equal(first.snapshot.savedBy, 'owner');
  assert.ok(Number.isFinite(Date.parse(first.snapshot.savedAt)));
  assert.ok(first.snapshot.sourceIds.length > 0);
  assert.equal(new Set(first.snapshot.sourceIds).size, first.snapshot.sourceIds.length);
  assert.deepEqual(first.snapshot.sourceIds, first.preview.sourceIds);
  const later = await paid(s, supplierId, 'DEMO-A-LATER-AFTERSALES',
    { type: 'direct', saleId: a.id, amount: fixture.A.laterAfterSalesPaid }, { purpose: '新增已付售后' });
  await collect(s, (await paymentAllocation(s, later.paymentId)).id, receivableId, 2000);
  await amounts(s.getOrderFinancials(a.id), { actualPayments: 71000, currentCashDifference: fixture.A.updatedResult });
  const old = await s.getSettlement(first.id);
  assert.equal(old.result, 35000);
  assert.equal(old.status, 'stale');
  assert.deepEqual(old.options, first.snapshot.options);
  assert.deepEqual(old.sourceIds, first.snapshot.sourceIds);
  const cashBefore = await cashSnapshot(s);
  const second = await save(s, a.id, 'DEMO-A-SETTLEMENT-2');
  assert.equal(second.snapshot.result, fixture.A.updatedResult);
  assert.equal(second.snapshot.version, 2);
  assert.equal(second.snapshot.status, 'saved');
  assert.equal((await s.listSettlements(a.id)).length, 2);
  await s.previewSettlement(a.id);
  await s.getSettlement(first.id);
  assert.deepEqual(await cashSnapshot(s), cashBefore);
  assert.equal((await s.listTaxReceipts(a.id)).length, 2);
});

test('D4-D5: source revisions are order-specific; stale saves fail and returned history cannot be rewritten', async () => {
  const { s, customerId, sales: [a, b] } = await world([{ number: 'REV-A', amount: 100 }, { number: 'REV-B', amount: 100 }]);
  const ra = await receivable(s, a, 'DEMO-REV-INV-A');
  const rb = await receivable(s, b, 'DEMO-REV-INV-B');
  const receiptA = await receipt(s, customerId, 'DEMO-REV-BANK-A', 100);
  await s.allocateReceipt(receiptA, { saleId: a.id, amount: 100, receivableId: ra });
  const options = { adjustments: [{ amount: 5, reason: '独立核算调整', attachments }] };
  const first = await save(s, a.id, 'DEMO-REV-SETTLEMENT-1', options);
  assert.equal(first.snapshot.result, 105);
  const heldPreview = await s.previewSettlement(a.id);
  const receiptB = await receipt(s, customerId, 'DEMO-REV-BANK-B', 50);
  await s.allocateReceipt(receiptB, { saleId: b.id, amount: 50, receivableId: rb });
  assert.equal((await s.getSettlement(first.id)).status, 'saved');
  assert.equal((await s.previewSettlement(a.id)).sourceRevision, heldPreview.sourceRevision);
  const saveInput = { expectedSourceRevision: heldPreview.sourceRevision, date, number: 'DEMO-REV-SETTLEMENT-2' };
  const cashBeforeSave = await cashSnapshot(s);
  let secondId;
  try {
    secondId = await s.saveSettlement(a.id, { ...saveInput,
      result: 999999, savedBy: 'employeeB', savedAt: '2000-01-01T00:00:00Z' });
  } catch {
    // Rejecting unknown/untrusted fields is also valid. It must be atomic,
    // and the same legitimate input must still save a runtime-computed result.
    assert.equal((await s.listSettlements(a.id)).length, 1);
    assert.deepEqual(await cashSnapshot(s), cashBeforeSave);
    secondId = await s.saveSettlement(a.id, saveInput);
  }
  const second = await s.getSettlement(secondId);
  assert.equal(second.result, 100, 'Saving must recalculate, not trust a caller-supplied result.');
  assert.equal(second.savedBy, 'owner');
  assert.notEqual(second.savedAt, '2000-01-01T00:00:00Z');
  const beforeMutation = structuredClone(await s.getSettlement(first.id));
  const exposed = await s.getSettlement(first.id);
  tryMutation(() => { exposed.result = -999; });
  tryMutation(() => { exposed.options.adjustments[0].amount = 999; });
  tryMutation(() => { exposed.options.adjustments[0].attachments[0].name = 'rewritten'; });
  tryMutation(() => { exposed.sourceIds.push('invented-source'); });
  assert.deepEqual(await s.getSettlement(first.id), beforeMutation);
  const stalePreview = await s.previewSettlement(a.id);
  const extra = await receipt(s, customerId, 'DEMO-REV-BANK-EXTRA', 25);
  await s.allocateReceipt(extra, { saleId: a.id, amount: 25 });
  assert.equal((await s.getSettlement(first.id)).status, 'stale');
  assert.equal((await s.getSettlement(first.id)).result, 105);
  const read = async () => ({ versions: await s.listSettlements(a.id), finance: await s.getFinancials() });
  await unchanged(async () => s.saveSettlement(a.id, { expectedSourceRevision: stalePreview.sourceRevision,
    date, number: 'DEMO-REV-STALE-SAVE' }), read);
  const fresh = await s.previewSettlement(a.id, { includedUncollected: [] });
  assert.equal((await s.previewSettlement(a.id)).result, 125);
  assert.notEqual(fresh.sourceRevision, stalePreview.sourceRevision);
  assert.equal(fresh.adjustmentTotal, 0);
  assert.equal(fresh.result, 100);
  assert.equal(fresh.uncollectedReceipts, 25);
  assert.ok(fresh.unresolved.length > 0);
  await unchanged(async () => s.saveSettlement(a.id, { expectedSourceRevision: fresh.sourceRevision,
    date, number: 'DEMO-REV-SETTLEMENT-2' }), read);
});

test('D4-D5: settlement defaults to all assigned amounts; explicit uncollected inclusion and signed adjustments leave cash alone', async () => {
  const { s, customerId, supplierId, sales: [a, b] } = await world([{ number: 'INCLUDE-A', amount: 1000 }, { number: 'INCLUDE-B', amount: 1000 }]);
  const ra = await receivable(s, a, 'DEMO-INCLUDE-INV');
  const receiptId = await receipt(s, customerId, 'DEMO-INCLUDE-BANK', 1000);
  const receiptShare = await s.allocateReceipt(receiptId, { saleId: a.id, amount: 1000 });
  await collect(s, receiptShare, ra, 600);
  const direct = await paid(s, supplierId, 'DEMO-INCLUDE-COST', { type: 'direct', saleId: a.id, amount: 200 });
  const paymentShare = await paymentAllocation(s, direct.paymentId);
  await amounts(s.getOrderFinancials(a.id), { currentCashDifference: 800, uncollectedReceipts: 400, uncollectedPayments: 200 });
  const full = await amounts(s.previewSettlement(a.id), { receipts: 1000, directExpenses: 200, result: 800,
    uncollectedReceipts: 400, uncollectedPayments: 200, adjustmentTotal: 0 });
  assert.ok(full.scope.provisional && full.unresolved.some(item => item.amount === 400));
  const base = await amounts(s.previewSettlement(a.id, { includedUncollected: [] }), { receipts: 600, directExpenses: 0, result: 600,
    uncollectedReceipts: 400, uncollectedPayments: 200, adjustmentTotal: 0 });
  assert.ok(base.unresolved.length > 0);
  const includedUncollected = [
    { fundAllocationId: receiptShare, amount: 400, reason: '已核实订单到账，本次先纳入' },
    { fundAllocationId: paymentShare.id, amount: 200, reason: '已核实订单直接费用，本次先纳入' },
  ];
  const options = { includedUncollected, adjustments: [{ amount: -500, reason: '独立核算调整', attachments }] };
  const cashBefore = await cashSnapshot(s);
  await amounts(s.previewSettlement(a.id, { includedUncollected }), { receipts: 1000, directExpenses: 200, result: 800 });
  const saved = await save(s, a.id, 'DEMO-INCLUDE-SETTLEMENT', options);
  assert.equal(saved.snapshot.adjustmentTotal, -500);
  assert.equal(saved.snapshot.result, 300);
  await amounts(s.previewSettlement(a.id, { includedUncollected, adjustments: [{ amount: 5, reason: '正向独立调整' }] }),
    { adjustmentTotal: 5, result: 805 });
  await amounts(s.previewSettlement(a.id), { adjustmentTotal: 0, result: 800 });
  await amounts(s.previewSettlement(a.id, { includedUncollected: [] }), { adjustmentTotal: 0, result: 600 });
  assert.deepEqual(await cashSnapshot(s), cashBefore);
  const read = async () => ({ versions: await s.listSettlements(a.id), financials: await s.getFinancials(),
    receipt: await s.getReceipt(receiptId), payment: await s.getActualPayment(direct.paymentId) });
  for (const invalidOptions of [
    { includedUncollected: [{ fundAllocationId: receiptShare, amount: 1, reason: ' ' }] },
    { includedUncollected: [{ fundAllocationId: receiptShare, amount: 400.01, reason: '越界' }] },
    { includedUncollected: [{ fundAllocationId: receiptShare, amount: 100, reason: '重复一' },
      { fundAllocationId: receiptShare, amount: 100, reason: '重复二' }] },
    { adjustments: [{ amount: -5, reason: ' ' }] },
    { taxDivisor: 0 },
    { taxMultiplier: -0.13 },
  ]) await unchanged(async () => s.previewSettlement(a.id, invalidOptions), read);
  await unchanged(async () => s.previewSettlement(b.id, { includedUncollected }), read);
  // The estimate follows all actual order goods payments, even if this saved
  // result deliberately excludes an amount still awaiting formal collection.
  const purchaseId = await purchase(s, supplierId, a.id, 'DEMO-INCLUDE-GOODS-PURCHASE', 60000);
  await paid(s, supplierId, 'DEMO-INCLUDE-GOODS-PAY', { type: 'goods', saleId: a.id, purchaseId, amount: 60000 });
  await amounts(s.previewSettlement(a.id), { receipts: 1000, goodsPayments: 60000, directExpenses: 200,
    result: -59200, taxBaseGoodsPayments: 60000, theoreticalRefund: fixture.A.theoreticalRefund, uncollectedPayments: 60200 });
  await amounts(s.previewSettlement(a.id, { includedUncollected: [] }), { receipts: 600, goodsPayments: 0, directExpenses: 0,
    result: 600, taxBaseGoodsPayments: 60000, theoreticalRefund: fixture.A.theoreticalRefund, uncollectedPayments: 60200 });
});

test('D4-D5: actual tax receipts are unique cash; estimate parameters and repeated versions never create refunds', async () => {
  const { s, a } = await completeA();
  const taxes = await s.listTaxReceipts(a.id);
  assert.equal(taxes.length, 2);
  assert.equal((await s.getTaxReceipt(taxes[0].id)).saleId, a.id);
  await amounts(s.getFinancials(), { actualReceipts: 98000, actualTaxReceipts: 6000, cashReceipts: 104000,
    actualPayments: 69000, cashPayments: 69000, netCash: 35000 });
  const read = async () => ({ taxes: await s.listTaxReceipts(a.id), financials: await s.getFinancials(),
    settlements: await s.listSettlements(a.id) });
  await unchanged(async () => s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-A-TAX-1', date,
    amount: 2000, currency: 'CNY', rate: 1 }), read);
  await unchanged(async () => s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-TAX-USD', date,
    amount: 2000, currency: 'USD', rate: 7 }), read);
  await amounts(s.previewSettlement(a.id), { theoreticalRefund: 6902.65, actualRefund: 6000, result: 35000 });
  const options = { taxDivisor: 1, taxMultiplier: 0.2 };
  await amounts(s.previewSettlement(a.id, options), { theoreticalRefund: 12000, actualRefund: 6000, result: 35000 });
  const before = await cashSnapshot(s);
  const first = await save(s, a.id, 'DEMO-TAX-SETTLEMENT-1');
  const second = await save(s, a.id, 'DEMO-TAX-SETTLEMENT-2', options);
  assert.equal(first.snapshot.result, 35000);
  assert.equal(second.snapshot.result, 35000);
  assert.equal(second.snapshot.version, 2);
  assert.equal((await s.getSettlement(first.id)).status, 'saved');
  assert.deepEqual(await cashSnapshot(s), before);
  assert.equal((await s.listTaxReceipts()).length, 2);
});

test('D4-D5: approved after-sales payable becomes actual direct cost only as each payment happens', async () => {
  const { s, customerId, supplierId, sales: [a] } = await world([{ number: 'AFTERSALES', amount: 1000 }]);
  const r = await receivable(s, a, 'DEMO-AFTERSALES-INV');
  const water = await receipt(s, customerId, 'DEMO-AFTERSALES-BANK', 1000);
  await s.allocateReceipt(water, { saleId: a.id, amount: 1000, receivableId: r });
  const app = await application(s, supplierId, 'DEMO-AFTERSALES-PAY',
    [{ type: 'direct', saleId: a.id, amount: 1000 }], 'CNY', 1, '售后待付费用');
  await amounts(s.getOrderFinancials(a.id), { pendingDirectPayments: 1000, actualDirectExpenses: 0, currentCashDifference: 1000 });
  const beforePayment = await s.previewSettlement(a.id);
  assert.equal(beforePayment.result, 1000);
  assert.ok(beforePayment.unresolved.length > 0);
  const interim = await save(s, a.id, 'DEMO-AFTERSALES-INTERIM');
  const first = await s.recordPayment(app, { paymentMethod: '银行转账', date, amount: 400, currency: 'CNY', rate: 1 });
  await collect(s, (await paymentAllocation(s, first)).id, r, 400);
  await amounts(s.getOrderFinancials(a.id), { pendingDirectPayments: 600, actualDirectExpenses: 400, currentCashDifference: 600 });
  await amounts(s.previewSettlement(a.id), { directExpenses: 400, result: 600 });
  const second = await s.recordPayment(app, { paymentMethod: '银行转账', date: laterDate, amount: 600, currency: 'CNY', rate: 1 });
  await collect(s, (await paymentAllocation(s, second)).id, r, 600);
  await amounts(s.getOrderFinancials(a.id), { pendingDirectPayments: 0, actualDirectExpenses: 1000, currentCashDifference: 0 });
  await amounts(s.previewSettlement(a.id), { directExpenses: 1000, result: 0 });
  await amounts(s.getFinancials(), { actualPayments: 1000 });
  assert.equal((await s.getSettlement(interim.id)).result, 1000);
  assert.equal((await s.getSettlement(interim.id)).status, 'stale');
  const usdApp = await application(s, supplierId, 'DEMO-AFTERSALES-USD',
    [{ type: 'direct', saleId: a.id, amount: 100 }], 'USD', 6.7, '外币售后待付');
  await s.recordPayment(usdApp, { paymentMethod: '银行转账', date, amount: 40, currency: 'USD', rate: 6.8 });
  await amounts(s.getPaymentApplication(usdApp), { remainingAmount: 60 });
  await amounts(s.getOrderFinancials(a.id), { actualDirectExpenses: 1272, pendingDirectPayments: 402 });
});

test('D4-D5: tiny FX shares conserve each cash cent through allocation, collection and reversal', async () => {
  const { s, customerId, supplierId, sales: [a, b] } = await world([
    { number: 'CENT-A', amount: 0.01, currency: 'USD', rate: 6.75 },
    { number: 'CENT-B', amount: 0.02, currency: 'USD', rate: 6.75 },
  ]);
  const ra = await receivable(s, a, 'DEMO-CENT-INV-A');
  const rb = await receivable(s, b, 'DEMO-CENT-INV-B');
  const water = await receipt(s, customerId, 'DEMO-CENT-BANK', 0.03, 'USD', 6.75);
  const aa = await s.allocateReceipt(water, { saleId: a.id, amount: 0.01 });
  const ab = await s.allocateReceipt(water, { saleId: b.id, amount: 0.02 });
  const raw = await s.getReceipt(water);
  assert.equal(raw.cnyAmount, 0.20);
  assert.equal(raw.unallocatedAmount, 0);
  assert.equal(centsTotal(raw.allocations), 20);
  const ca = await collect(s, aa, ra, 0.01);
  const cb = await collect(s, ab, rb, 0.02);
  assert.equal(centsTotal([await s.getCollection(ca), await s.getCollection(cb)]), 20);
  const firstCollection = await s.getCollection(ca);
  await s.reverseCollection(ca, { reason: '核对分币金额' });
  const replacement = await collect(s, aa, ra, 0.01);
  assert.equal((await s.getCollection(replacement)).cnyAmount, firstCollection.cnyAmount);
  const app = await application(s, supplierId, 'DEMO-CENT-PAY', [
    { type: 'direct', saleId: a.id, amount: 0.01 }, { type: 'direct', saleId: b.id, amount: 0.02 },
  ], 'USD', 6.75);
  const payment = await s.recordPayment(app, { paymentMethod: '银行转账', date, amount: 0.03, currency: 'USD', rate: 6.75 });
  const actual = await s.getActualPayment(payment);
  assert.equal(actual.cnyAmount, 0.20);
  assert.equal(centsTotal(actual.allocations), 20);
  const costCollections = [];
  for (const share of actual.allocations) {
    const id = await collect(s, share.id, share.saleId === a.id ? ra : rb, share.amount);
    costCollections.push(await s.getCollection(id));
  }
  assert.equal(centsTotal(costCollections), 20);
  for (const id of [ra, rb]) await amounts(s.getReceivableFinancials(id), { outstandingAmount: 0 });
  await amounts(s.getFinancials(), { actualReceipts: 0.20, actualPayments: 0.20, netCash: 0 });
});

test('D4-D5: company cash uses actual dates and separates fees; order totals stay lifecycle based', async () => {
  const { s, customerId, supplierId, sales: [a] } = await world([{ number: 'DATES', amount: 1000 }]);
  const first = await receipt(s, customerId, 'DEMO-DATE-BANK-1', 100, 'CNY', 1, '2026-06-01');
  await s.allocateReceipt(first, { saleId: a.id, amount: 100 });
  await receipt(s, customerId, 'DEMO-DATE-BANK-2', 200, 'CNY', 1, '2026-06-02');
  await s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'DEMO-DATE-EXCEPTION', payeeId: supplierId, date: '2026-06-01',
    amount: 50, currency: 'CNY', rate: 1, fee: 2, reason: '实际发生，待分配' });
  await paid(s, supplierId, 'DEMO-DATE-PAY', { type: 'direct', saleId: a.id, amount: 70 }, { date: '2026-06-02', fee: 3 });
  await s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-DATE-TAX', date: '2026-06-02', amount: 10, currency: 'CNY', rate: 1 });
  await amounts(s.getFinancials(), { actualReceipts: 300, actualTaxReceipts: 10, cashReceipts: 310,
    actualPayments: 120, paymentFees: 5, cashPayments: 125, netCash: 185, unallocatedReceipts: 200, unallocatedPayments: 50 });
  await amounts(s.getFinancials({ from: '2026-06-01', to: '2026-06-01' }), {
    actualReceipts: 100, actualTaxReceipts: 0, cashReceipts: 100, actualPayments: 50,
    paymentFees: 2, cashPayments: 52, netCash: 48, unallocatedReceipts: 200, unallocatedPayments: 50,
  });
  await amounts(s.getFinancials({ from: '2026-06-02', to: '2026-06-02' }), {
    actualReceipts: 200, actualTaxReceipts: 10, cashReceipts: 210, actualPayments: 70,
    paymentFees: 3, cashPayments: 73, netCash: 137, unallocatedReceipts: 200, unallocatedPayments: 50,
  });
  await amounts(s.getFinancials({ from: '2026-06-01', to: '2026-06-02' }), { netCash: 185 });
  await amounts(s.getFinancials({ from: '2026-07-01', to: '2026-07-31' }), {
    actualReceipts: 0, actualTaxReceipts: 0, actualPayments: 0, paymentFees: 0, netCash: 0,
    unallocatedReceipts: 200, unallocatedPayments: 50,
  });
  await amounts(s.getOrderFinancials(a.id), { actualReceipts: 100, actualTaxReceipts: 10,
    actualDirectExpenses: 70, actualPayments: 70, currentCashDifference: 40 });
  await paid(s, supplierId, 'DEMO-DATE-INDIRECT', { type: 'indirect', amount: 7 }, { date: '2026-06-03' });
  await amounts(s.getFinancials({ from: '2026-06-02', to: '2026-06-02' }), { indirectExpenses: 0, netCash: 137 });
  await amounts(s.getFinancials({ from: '2026-06-03', to: '2026-06-03' }), { indirectExpenses: 7, actualPayments: 7, netCash: -7 });
});

test('D4-D5: employee roles cannot read sensitive funds or perform owner-only finance operations', async () => {
  const { s, customerId, supplierId, sales: [a] } = await world([{ number: 'AUTH', amount: 100 }]);
  const r = await receivable(s, a, 'DEMO-AUTH-INV');
  const water = await receipt(s, customerId, 'DEMO-AUTH-BANK', 110);
  const share = await s.allocateReceipt(water, { saleId: a.id, amount: 100 });
  const reversibleShare = await s.allocateReceipt(water, { saleId: a.id, amount: 5 });
  const collection = await collect(s, share, r, 10);
  const payment = await s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'DEMO-AUTH-PAY', payeeId: supplierId,
    date, amount: 10, currency: 'CNY', rate: 1, reason: '权限验收用模拟实付' });
  const paymentShare = await s.allocateExceptionalPayment(payment, { type: 'direct', saleId: a.id, amount: 5, reason: '部分已核实' });
  const tax = await s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-AUTH-TAX', date, amount: 1, currency: 'CNY', rate: 1 });
  const saved = await save(s, a.id, 'DEMO-AUTH-SETTLEMENT');
  const app = await application(s, supplierId, 'DEMO-AUTH-APP', [{ type: 'direct', saleId: a.id, amount: 5 }]);
  const lineId = (await s.getPaymentApplication(app)).lines[0].id;
  const currentPreview = await s.previewSettlement(a.id);
  const read = async () => ({ water: await s.getReceipt(water), payment: await s.getActualPayment(payment),
    collection: await s.getCollection(collection), taxes: await s.listTaxReceipts(),
    versions: await s.listSettlements(a.id), finance: await s.getFinancials() });
  const before = await read();
  const forbidden = [
    () => s.getReceipt(water), () => s.listReceipts(), () => s.getActualPayment(payment), () => s.listActualPayments(),
    () => s.getCollection(collection), () => s.getCollectionCandidates(r), () => s.getReceivableFinancials(r),
    () => s.getTaxReceipt(tax), () => s.listTaxReceipts(a.id), () => s.previewSettlement(a.id),
    () => s.getSettlement(saved.id), () => s.listSettlements(a.id),
    () => receipt(s, customerId, 'DEMO-AUTH-FORBIDDEN-BANK', 1),
    () => s.allocateReceipt(water, { saleId: a.id, amount: 1 }),
    () => s.confirmCollections([{ fundAllocationId: share, receivableId: r, amount: 1 }]),
    () => s.reverseCollection(collection, { reason: '没有权限' }),
    () => s.reverseReceiptAllocation(reversibleShare, { reason: '没有权限' }),
    () => s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'DEMO-AUTH-FORBIDDEN-PAY', payeeId: supplierId,
      date, amount: 1, currency: 'CNY', rate: 1, reason: '没有权限' }),
    () => s.allocateExceptionalPayment(payment, { type: 'direct', saleId: a.id, amount: 1, reason: '没有权限' }),
    () => s.linkPaymentAllocation(paymentShare, { applicationId: app, lineId, reason: '没有权限' }),
    () => s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-AUTH-FORBIDDEN-TAX', date, amount: 1, currency: 'CNY', rate: 1 }),
    () => s.saveSettlement(a.id, { date, number: 'DEMO-AUTH-FORBIDDEN-SETTLEMENT', expectedSourceRevision: currentPreview.sourceRevision }),
  ];
  for (const role of ['employeeA', 'employeeB']) {
    await s.setRole(role);
    for (const operation of forbidden) await assert.rejects(async () => operation());
  }
  await s.setRole('owner');
  assert.deepEqual(await read(), before);
});

test('D4-D5: reset clears cash, assignments, formal links, taxes and settlement history together', async () => {
  const { s, customerId, supplierId, sales: [a] } = await world([{ number: 'RESET', amount: 100 }]);
  const r = await receivable(s, a, 'DEMO-RESET-INV');
  const water = await receipt(s, customerId, 'DEMO-RESET-BANK', 100);
  const share = await s.allocateReceipt(water, { saleId: a.id, amount: 100 });
  const collection = await collect(s, share, r, 100);
  const payment = await paid(s, supplierId, 'DEMO-RESET-PAY', { type: 'direct', saleId: a.id, amount: 10 });
  await s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'DEMO-RESET-EXCEPTION', payeeName: '模拟收款人', date,
    amount: 5, currency: 'CNY', rate: 1, reason: '模拟补录' });
  await s.recordTaxReceipt({ saleId: a.id, number: 'DEMO-RESET-TAX', date, amount: 1, currency: 'CNY', rate: 1 });
  const saved = await save(s, a.id, 'DEMO-RESET-SETTLEMENT');
  await s.reset();
  await s.setRole('owner');
  assert.deepEqual(await s.listReceipts(), []);
  assert.deepEqual(await s.listActualPayments(), []);
  assert.deepEqual(await s.listTaxReceipts(), []);
  assert.deepEqual(await s.listPaymentApplications(), []);
  assert.deepEqual(await s.listReceivables(), []);
  await assert.rejects(async () => s.getCollection(collection));
  await assert.rejects(async () => s.getActualPayment(payment.paymentId));
  await assert.rejects(async () => s.getSettlement(saved.id));
  await amounts(s.getFinancials(), { actualReceipts: 0, actualPayments: 0, actualTaxReceipts: 0,
    cashReceipts: 0, paymentFees: 0, cashPayments: 0, netCash: 0, unallocatedReceipts: 0, unallocatedPayments: 0 });
});
