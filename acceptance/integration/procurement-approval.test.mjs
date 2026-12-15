import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// D3.1 independent business contract. Expected amounts are fixed, not derived
// from the product's calculators. See docs/acceptance/d3-1.md.
// New public boundary:
// approvePurchase(id, { allowUnapprovedSale: true, reason })
// getPurchase(id).saleStatus: current upstream status
// getPurchase(id).approvalException: null | {
//   reason, approvedBy, approvedAt, saleStatusAtApproval
// }

const reason = '提前锁定交期，已核对本次采购依据';
const attachments = [{ name: 'synthetic-d31-contract.txt', size: 1 }];

async function setup(saleStatus = 'pending', submitPurchase = true) {
  const s = await createSession();
  await s.setRole('employeeA');
  const customerId = await s.createCustomer({ name: '演示客户D31', code: 'D31-C', type: 'customer' });
  const supplierId = await s.createCustomer({ name: '演示供应商D31', code: 'D31-S', type: 'supplier' });
  const saleInput = { customerId, number: 'DEMO-D31-SALE', amount: 10000, currency: 'CNY', rate: 1 };
  const saleId = await s.createSale(saleInput);
  if (saleStatus !== 'draft') {
    await s.submitSale(saleId);
    if (['approved', 'rejected'].includes(saleStatus)) {
      await s.setRole('owner');
      if (saleStatus === 'approved') await s.approveSale(saleId);
      else await s.rejectSale(saleId, '销售依据需补充');
      await s.setRole('employeeA');
    }
  }
  const purchaseInput = {
    saleId, supplierId, number: 'DEMO-D31-PURCHASE', amount: 2000,
    currency: 'CNY', rate: 1, description: '模拟采购内容', attachments,
  };
  const purchaseId = await s.createPurchase(purchaseInput, { submit: submitPurchase });
  return { s, customerId, supplierId, saleId, purchaseId, saleInput, purchaseInput };
}

async function noCash(s) {
  const financials = await s.getFinancials();
  assert.equal(financials.actualReceipts, 0);
  assert.equal(financials.actualPayments, 0);
}

test('D3.1: an unapproved sale can support a purchase draft with visible current source status', async () => {
  const { s, saleId, purchaseId } = await setup('draft', false);
  const purchase = await s.getPurchase(purchaseId);
  assert.equal(purchase.saleId, saleId);
  assert.equal(purchase.status, 'draft');
  assert.equal(purchase.saleStatus, 'draft');
  assert.equal(purchase.approvalException, null);
  await s.setRole('owner');
  assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 0);
  await noCash(s);
});

for (const saleStatus of ['draft', 'pending', 'rejected']) {
  test('D3.1: ordinary purchase approval rejects a ' + saleStatus + ' sale without changing records or money', async () => {
    const { s, saleId, purchaseId } = await setup(saleStatus);
    await s.setRole('owner');
    const before = await s.getPurchase(purchaseId);
    const finances = await s.getFinancials();
    await assert.rejects(async () => s.approvePurchase(purchaseId));
    assert.deepEqual(await s.getPurchase(purchaseId), before);
    assert.deepEqual(await s.getFinancials(), finances);
    assert.equal((await s.getSale(saleId)).status, saleStatus);
    assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 0);
    await noCash(s);
  });
}

test('D3.1: the same pending purchase can be approved normally after its sale is approved', async () => {
  const { s, saleId, purchaseId } = await setup();
  await s.setRole('owner');
  await assert.rejects(async () => s.approvePurchase(purchaseId));
  await s.approveSale(saleId);
  await s.approvePurchase(purchaseId);
  const purchase = await s.getPurchase(purchaseId);
  assert.equal(purchase.status, 'approved');
  assert.equal(purchase.saleStatus, 'approved');
  assert.equal(purchase.approvalException, null);
  assert.equal((await s.listPurchases()).length, 1);
  assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 2000);
  await noCash(s);
});

test('D3.1: an exception requires owner authority, an explicit choice and a nonblank reason', async () => {
  const { s, saleId, purchaseId } = await setup();
  await assert.rejects(async () => s.approvePurchase(purchaseId, { allowUnapprovedSale: true, reason }));
  await s.setRole('owner');
  const before = await s.getPurchase(purchaseId);
  for (const options of [
    { reason },
    { allowUnapprovedSale: false, reason },
    { allowUnapprovedSale: true },
    { allowUnapprovedSale: true, reason: '   ' },
  ]) {
    await assert.rejects(async () => s.approvePurchase(purchaseId, options));
    assert.deepEqual(await s.getPurchase(purchaseId), before);
  }
  assert.equal((await s.getSale(saleId)).status, 'pending');
  assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 0);
  await noCash(s);
});

test('D3.1: advance approval preserves its reason, actor, time and original sale status after later changes', async () => {
  const { s, saleId, purchaseId } = await setup();
  await s.setRole('owner');
  const startedAt = Date.now();
  await s.approvePurchase(purchaseId, {
    allowUnapprovedSale: true, reason: '  ' + reason + '  ',
    approvedBy: 'employeeB', approvedAt: '2000-01-01T00:00:00Z',
  });
  const finishedAt = Date.now();
  const purchase = await s.getPurchase(purchaseId);
  const exception = purchase.approvalException;
  assert.equal(purchase.status, 'approved');
  assert.equal(purchase.saleStatus, 'pending');
  assert.ok(exception, 'The explicit exception must remain explainable in the purchase record.');
  assert.equal(exception.reason, reason);
  assert.equal(exception.approvedBy, 'owner');
  assert.equal(exception.saleStatusAtApproval, 'pending');
  assert.match(exception.approvedAt, /^\d{4}-\d{2}-\d{2}T/);
  const recordedAt = Date.parse(exception.approvedAt);
  assert.ok(Number.isFinite(recordedAt) && recordedAt >= startedAt - 1000 && recordedAt <= finishedAt + 1000);
  const original = { ...exception };
  try {
    exception.reason = 'attempted history rewrite';
  } catch (error) {
    assert.ok(error instanceof TypeError, 'A frozen read-only snapshot is also valid.');
  }
  assert.deepEqual((await s.getPurchase(purchaseId)).approvalException, original);
  assert.equal((await s.getSale(saleId)).status, 'pending');
  await s.approveSale(saleId);
  const after = await s.getPurchase(purchaseId);
  assert.equal(after.saleStatus, 'approved');
  assert.deepEqual(after.approvalException, original);
  await assert.rejects(async () => s.approvePurchase(purchaseId, { allowUnapprovedSale: true, reason }));
  assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 2000);
  await noCash(s);
});

test('D3.1: advance procurement and payment approval do not create cash; only the actual payment does', async () => {
  const { s, supplierId, saleId, purchaseId } = await setup();
  await s.setRole('owner');
  await s.approvePurchase(purchaseId, { allowUnapprovedSale: true, reason });
  assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 2000);
  await noCash(s);
  await s.setRole('employeeA');
  const paymentId = await s.createPaymentApplication({
    payeeId: supplierId, number: 'DEMO-D31-PAYMENT', currency: 'CNY', rate: 1,
    purpose: '模拟提前采购付款', lines: [{ type: 'goods', saleId, purchaseId, amount: 500 }],
  }, { submit: true });
  await s.setRole('owner');
  await s.approvePaymentApplication(paymentId);
  await noCash(s);
  await s.recordPayment(paymentId, { paymentMethod: '银行转账', date: '2026-06-01', amount: 250, currency: 'CNY', rate: 1 });
  assert.equal((await s.getFinancials()).actualPayments, 250);
  assert.equal((await s.getOrderFinancials(saleId)).actualGoodsPayments, 250);
  assert.equal((await s.getPaymentApplication(paymentId)).remainingAmount, 250);
  assert.equal((await s.getSale(saleId)).status, 'pending');
  assert.equal((await s.getOrderFinancials(saleId)).effectiveContractAmount, 0);
});

test('D3.1: rejection can be corrected and resubmitted on the same sale and purchase while preserving history', async () => {
  const { s, saleId, purchaseId, saleInput, purchaseInput } = await setup();
  await s.setRole('owner');
  await s.rejectSale(saleId, '补充销售约定');
  await s.rejectPurchase(purchaseId, '补充采购依据');
  await s.setRole('employeeA');
  await s.updateSale(saleId, { ...saleInput, paymentTerms: '已补充模拟付款约定' }, { submit: true });
  await s.updatePurchase(purchaseId, { ...purchaseInput, description: '已补充模拟采购依据' }, { submit: true });
  assert.equal((await s.listSales()).length, 1);
  assert.equal((await s.listPurchases()).length, 1);
  const sale = await s.getSale(saleId);
  const purchase = await s.getPurchase(purchaseId);
  assert.equal(sale.status, 'pending');
  assert.equal(purchase.status, 'pending');
  assert.equal(sale.number, saleInput.number);
  assert.equal(purchase.number, purchaseInput.number);
  assert.equal(sale.paymentTerms, '已补充模拟付款约定');
  assert.equal(purchase.description, '已补充模拟采购依据');
  assert.ok(sale.history.some(entry => entry.status === 'rejected' && entry.reason === '补充销售约定'));
  assert.ok(purchase.history.some(entry => entry.status === 'rejected' && entry.reason === '补充采购依据'));
  await s.setRole('owner');
  await s.approveSale(saleId);
  await s.approvePurchase(purchaseId);
  assert.equal((await s.getOrderFinancials(saleId)).payableGoods, 2000);
  await noCash(s);
});
