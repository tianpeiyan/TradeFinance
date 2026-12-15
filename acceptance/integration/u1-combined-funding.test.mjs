import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// U1 business supplement: use the real service, not UI-only bookkeeping.
// Optional allocations extend the existing createReceipt/recordExceptionalPayment
// input. A receipt allocation can include partial or multiple formal collections.
// Omit allocations to keep the original "record funds now, identify later" path.
const date = '2026-06-20';
function world() {
  const s = createSession();
  const a = s.createCustomer({ name: '合成客户 A', type: 'customer' });
  const b = s.createCustomer({ name: '合成客户 B', type: 'customer' });
  const vendor = s.createCustomer({ name: '合成供应商', type: 'supplier' });
  function order(customerId, number, currency = 'CNY', rate = 1) {
    const id = s.createSale({ customerId, number, date, currency, rate, amount: 1000 }, { submit: true });
    s.approveSale(id);
    return id;
  }
  const saleA = order(a, 'U1-A'), saleA2 = order(a, 'U1-A2'), saleB = order(b, 'U1-B');
  function due(saleId, number, { currency = 'CNY', rate = 1, confirmed = true } = {}) {
    const id = s.createReceivable({ saleId, number, date, currency, rate, sourceType: 'sale' });
    if (confirmed) s.confirmReceivable(id);
    return id;
  }
  return { s, a, b, vendor, saleA, saleA2, saleB, order, due };
}
function receipt(w, number, fields = {}) {
  return { customerId: w.a, number, date, currency: 'CNY', rate: 1, amount: 1200, submissionId: number, ...fields };
}
function allocation(saleId, amount, receivableId, collectedAmount = amount) {
  return { saleId, amount, collections: receivableId ? [{ receivableId, amount: collectedAmount }] : [] };
}
function payment(w, number, fields = {}) {
  return { number, payeeId: w.vendor, amount: 5000, currency: 'CNY', rate: 1, date, fee: 20,
    account: '合成付款账户', bankReference: number, submissionId: number, reason: '合成先付款后补手续', ...fields };
}
async function unchanged(s, attempt) {
  const before = (await s.exportDemoState()).state;
  assert.throws(attempt, (error) => error instanceof Error && !(error instanceof TypeError));
  assert.deepEqual((await s.exportDemoState()).state, before, 'Failed combined submission must not leave cash, associations, history or revisions behind');
}
async function retryUnchanged(s, attempt) {
  const before = (await s.exportDemoState()).state;
  try { attempt(); } catch (error) { assert.ok(error instanceof Error && !(error instanceof TypeError)); }
  assert.deepEqual((await s.exportDemoState()).state, before, 'Duplicate submission must not create cash or associations a second time');
}
test('U1 F01: record 1200 and allocate 1200 while collecting only 1000 in one submission', async () => {
  const w = world(), { s, saleA } = w;
  const ar = w.due(saleA, 'U1-AR-A');
  const input = receipt(w, 'U1-CASH-1200', { allocations: [allocation(saleA, 1200, ar, 1000)] });
  const id = s.createReceipt(input);
  const d = s.getReceipt(id);
  assert.equal(s.listReceipts().length, 1);
  assert.equal(d.amount, 1200);
  assert.equal(d.unallocatedAmount, 0);
  assert.equal(d.allocations.length, 1);
  assert.equal(d.allocations[0].amount, 1200);
  assert.equal(d.allocations[0].collectedAmount, 1000);
  assert.equal(d.allocations[0].uncollectedAmount, 200);
  assert.equal(s.getOrderFinancials(saleA).actualReceipts, 1200);
  assert.equal(s.getReceivableFinancials(ar).outstandingAmount, 0);
  assert.equal(s.getFinancials().actualReceipts, 1200);
  await retryUnchanged(s, () => s.createReceipt(input));
  const fresh = createSession();
  await fresh.importDemoState(await s.exportDemoState());
  assert.deepEqual(fresh.getReceipt(id), d);
  assert.equal(fresh.getFinancials().actualReceipts, 1200);
});
test('U1 F01: one receipt can have two same-customer order shares, including a prepayment', () => {
  const w = world(), { s, saleA, saleA2 } = w;
  const ar = w.due(saleA, 'U1-AR-A');
  const id = s.createReceipt(receipt(w, 'U1-SHARED-CASH', { allocations: [
    allocation(saleA, 700, ar, 700), allocation(saleA2, 300),
  ] }));
  assert.equal(s.listReceipts().length, 1);
  assert.equal(s.getReceipt(id).unallocatedAmount, 200);
  assert.equal(s.getOrderFinancials(saleA).actualReceipts, 700);
  assert.equal(s.getOrderFinancials(saleA2).actualReceipts, 300);
  assert.equal(s.getReceivableFinancials(ar).outstandingAmount, 300);
  assert.equal(s.getOrderFinancials(saleA2).receivableAmount, 0);
  assert.equal(s.getFinancials().actualReceipts, 1200);
});
test('U1 F01: unknown cash can be saved and later claimed, allocated and collected without creating another receipt', () => {
  const w = world(), { s, saleA, a } = w;
  const ar = w.due(saleA, 'U1-AR-A');
  const id = s.createReceipt(receipt(w, 'U1-UNKNOWN', {
    customerId: '', payerName: '合成未知汇款人', reason: '待核实用途', amount: 500,
  }));
  assert.equal(s.getReceipt(id).unallocatedAmount, 500);
  assert.equal(s.getFinancials().actualReceipts, 500);
  s.claimReceipt(id, { customerId: a, reason: '合成认领依据' });
  s.allocateReceipt(id, { saleId: saleA, amount: 500, receivableId: ar });
  assert.equal(s.listReceipts().length, 1);
  assert.equal(s.getReceipt(id).payerName, '合成未知汇款人');
  assert.equal(s.getReceivableFinancials(ar).outstandingAmount, 500);
  assert.equal(s.getFinancials().actualReceipts, 500);
});
test('U1 F01: combined receipt rejects invalid second rows atomically; a deliberate cash-only retry remains possible', async () => {
  const w = world(), { s, saleA, saleA2, saleB, a } = w;
  const arA = w.due(saleA, 'U1-AR-A');
  const arB = w.due(saleB, 'U1-AR-B');
  const draft = w.due(saleA2, 'U1-DRAFT-A2', { confirmed: false });
  const fxSale = w.order(a, 'U1-FX', 'USD', 6.8);
  const fxDue = w.due(fxSale, 'U1-FX-AR', { currency: 'USD', rate: 6.8 });
  const good = allocation(saleA, 300, arA, 300);
  for (const [i, bad] of [
    allocation(saleB, 200, arB),
    allocation(saleA2, 200, draft),
    allocation(saleA, 1000, arA, 1000),
    allocation(saleA, 300, arA, 400),
    allocation(fxSale, 200, fxDue),
  ].entries()) {
    const input = receipt(w, 'U1-INVALID-' + i, { allocations: [good, bad] });
    await unchanged(s, () => s.createReceipt(input));
  }
  assert.equal(s.getFinancials().actualReceipts, 0);
  const saved = s.createReceipt(receipt(w, 'U1-INVALID-0'));
  assert.equal(s.getReceipt(saved).unallocatedAmount, 1200);
  assert.equal(s.getReceivableFinancials(arA).outstandingAmount, 1000);
});
test('U1 F01: known exceptional payment and purchase attribution are one cash fact; invalid later rows leave nothing', async () => {
  const w = world(), { s, saleA, saleA2, vendor } = w;
  const purchase = s.createPurchase({ saleId: saleA, supplierId: vendor, number: 'U1-PC', date,
    currency: 'CNY', rate: 1, amount: 5000, description: '合成采购', attachments: [{ name: 'synthetic-contract.txt', size: 1 }] }, { submit: true });
  s.approvePurchase(purchase);
  const row = { type: 'goods', saleId: saleA, purchaseId: purchase, amount: 3000, reason: '合成采购已明确' };
  const invalid = payment(w, 'U1-BANK-BAD', { allocations: [row, { ...row, saleId: saleA2, amount: 2000 }] });
  await unchanged(s, () => s.recordExceptionalPayment({ ...invalid, paymentMethod: '银行转账' }));
  const input = payment(w, 'U1-BANK-GOOD', { allocations: [row, { ...row, amount: 2000 }] });
  const id = s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' });
  assert.equal(s.listActualPayments().length, 1);
  assert.equal(s.getActualPayment(id).amount, 5000);
  assert.equal(s.getActualPayment(id).unallocatedAmount, 0);
  assert.equal(s.getPurchase(purchase).paidAmount, 5000);
  assert.equal(s.getPurchase(purchase).unpaidAmount, 0);
  assert.equal(s.getOrderFinancials(saleA).actualGoodsPayments, 5000);
  assert.equal(s.getFinancials().actualPayments, 5000);
  assert.equal(s.getFinancials().cashPayments, 5020);
  await retryUnchanged(s, () => s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' }));
});
