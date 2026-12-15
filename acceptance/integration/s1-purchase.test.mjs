import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { date, purchaseScenario } from '../fixtures/s1-purchase.mjs';

async function rejectsAtomically(s, apply, message) {
  const before = await s.exportDemoState();
  assert.throws(apply, message);
  assert.deepEqual((await s.exportDemoState()).state, before.state);
}

async function roundTrip(s) {
  const after = createSession();
  const backup = await s.exportDemoState();
  await after.importDemoState(JSON.parse(JSON.stringify(backup)));
  assert.deepEqual((await after.exportDemoState()).state, backup.state);
  return after;
}

test('S1-05/07: pay only B and reject contradictory links through creation, allocation, linking and split', async () => {
  const { s, saleId, supplierId, applicationId, a, b, lineA, lineB } = purchaseScenario();
  const bank = { number: 'S1-OUT', date, amount: 4000, account: 'TEST-ACCOUNT', bankReference: 'TEST-OUT',
    payeeId: supplierId, reason: '合成转账' };
  const rowB = { saleId, type: 'goods', applicationId, lineId: lineB.id, amount: 4000, reason: '合成归属B' };
  const wrong = { ...rowB, purchaseId: a };
  const mismatch = /付款申请明细.*采购合同/;
  await rejectsAtomically(s, () => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...bank, allocations: [wrong] }), mismatch);
  assert.equal(s.getFinancials().cashPayments, 0);
  const later = await roundTrip(s);
  const id = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...bank, allocations: [rowB] });
  const [share] = s.getActualPayment(id).allocations;
  assert.equal(share.purchaseId, b);
  assert.equal(share.lineId, lineB.id);
  await rejectsAtomically(s, () => s.splitPaymentAllocation(share.id, { portions: [wrong], reason: '错误拆分' }), mismatch);
  const first = { ...rowB, purchaseId: a, lineId: lineA.id, amount: 2000 };
  await rejectsAtomically(s, () => s.splitPaymentAllocation(share.id, {
    portions: [first, { ...wrong, amount: 2000 }], reason: '第二行合同不符',
  }), mismatch);

  const original = later.recordExceptionalPayment({ ...bank, paymentMethod: '银行转账' });
  await rejectsAtomically(later, () => later.allocateExceptionalPayment(original, wrong), mismatch);
  const bare = later.allocateExceptionalPayment(original, { type: 'goods', saleId, amount: 4000, reason: '先归订单' });
  await rejectsAtomically(later, () => later.linkPaymentAllocation(bare, wrong), mismatch);
  later.linkPaymentAllocation(bare, rowB);
  for (const view of [s, later, await roundTrip(s), await roundTrip(later)]) {
    assert.equal(view.getPurchase(a).unpaidAmount, 10000);
    assert.equal(view.getPurchase(b).unpaidAmount, 6000);
    assert.deepEqual(view.getPaymentApplication(applicationId).lines.map(line => line.remainingAmount), [10000, 6000]);
    assert.equal(view.listActualPayments().length, 1);
    assert.equal(view.getFinancials().cashPayments, 4000);
    assert.equal(view.getOrderFinancials(saleId).actualGoodsPayments, 4000);
  }
});

test('S1-06/07: changing sale preserves purchase units, currency changes require current explicit review', async () => {
  const { s, supplierId, usd, eur } = purchaseScenario();
  const base = { saleId: usd, supplierId, number: 'S1-DRAFT', date, amount: 7200, description: '合成采购',
    depositBasis: 'amount', depositAmount: 720 };
  const id = s.createPurchase({ ...base, currency: 'CNY', rate: 1 });
  const before = s.getPurchase(id);
  s.updatePurchase(id, { ...base, saleId: eur });
  const after = s.getPurchase(id);
  assert.equal(after.saleId, eur);
  assert.equal(after.currency, 'CNY');
  assert.equal(after.rate, 1);
  assert.equal(after.cnyAmount, 7200);
  const revise = { ...base, saleId: eur, currency: 'USD', rate: 7.2, amount: 1000, depositAmount: 100,
    currencyReviewed: true, expectedCurrencyToken: after.currencyToken };
  for (const patch of [{ currencyReviewed: undefined }, { rate: undefined }, { amount: undefined },
    { expectedCurrencyToken: undefined }, { expectedCurrencyToken: before.currencyToken }]) {
    await rejectsAtomically(s, () => s.updatePurchase(id, { ...revise, ...patch }), /核对/);
  }
  s.updatePurchase(id, revise);
  const restored = await roundTrip(s);
  const updated = restored.getPurchase(id);
  assert.equal(updated.currency, 'USD');
  assert.equal(updated.rate, 7.2);
  assert.equal(updated.cnyAmount, 7200);
  assert.equal(updated.depositAmount, 100);
  assert.equal(updated.depositRate, 10);
  restored.updatePurchase(id, { ...revise, currency: 'EUR', rate: 1, expectedCurrencyToken: updated.currencyToken });
  assert.equal(restored.getPurchase(id).cnyAmount, 1000);
  assert.equal(restored.getFinancials().cashPayments, 0);
});
