import archiveContract from '../fixtures/archive-contract.cjs';
const { CURRENT_BACKUP_VERSION } = archiveContract;
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-session.mjs';

const date = '2026-12-04';
const file = new globalThis.File(['Synthetic purchase'], 'purchase.txt', { type: 'text/plain' });

test('R1 independent | approved unbound purchase, partial real payment, failed and successful binding', async () => {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'Synthetic customer' });
  const supplierId = s.createCustomer({ name: 'Synthetic supplier', type: 'supplier',
    accountName: 'Synthetic beneficiary', accountNumber: '000721', bankName: 'Synthetic bank' });
  const p = s.createPurchase({ number: 'R1-I-P', supplierId, amount: 42000, date, attachments: [file] }, { submit: true });
  s.approvePurchase(p);
  const a = s.createPaymentApplication({ number: 'R1-I-A', date, payeeId: supplierId,
    lines: [{ type: 'goods', purchaseId: p, amount: 18000 }] }, { submit: true });
  s.approvePaymentApplication(a);
  s.updateCustomer(supplierId, { name: 'Synthetic supplier renamed', type: 'supplier', accountNumber: '000999' });
  const pay = { date, amount: 18000, paymentMethod: '银行转账', fee: 7, submissionId: 'r1-independent' };
  const id = s.recordPayment(a, pay);
  const original = s.getActualPayment(id);
  assert.equal(original.payeeAccount, '000721');
  assert.equal(original.payeeAccountName, 'Synthetic beneficiary');
  assert.equal(original.payeeBank, 'Synthetic bank');
  assert.equal(original.paymentMethod, '银行转账');
  const order = s.createSale({ number: 'R1-I-S', customerId, amount: 10000, currency: 'USD', rate: 7, date }, { submit: true });
  assert.equal(s.getOrderFinancials(order).actualPayments, 0);
  assert.equal(s.getFinancials().actualPayments, 18000);
  assert.equal(s.getFinancials().cashPayments, 18007);
  assert.equal(s.getFinancials().unboundGoodsPayments, 18000);
  assert.equal(s.getPurchase(p).unpaidAmount, 24000);
  const before = (await s.exportDemoState()).state;
  assert.throws(() => s.bindPurchaseToSale(p, order), /审批/);
  assert.deepEqual((await s.exportDemoState()).state, before);
  s.approveSale(order);
  assert.equal(s.bindPurchaseToSale(p, order), true);
  assert.equal(s.bindPurchaseToSale(p, order), false);
  assert.equal(s.recordPayment(a, pay), id);
  assert.equal(s.listActualPayments().length, 1);
  const current = s.getActualPayment(id);
  for (const key of ['id', 'amount', 'date', 'currency', 'rate', 'paymentMethod', 'payeeName', 'payeeAccount']) {
    assert.equal(current[key], original[key], key);
  }
  assert.equal(current.allocations[0].id, original.allocations[0].id);
  assert.equal(current.allocations[0].saleId, order);
  assert.equal(s.getPaymentApplication(a).lines[0].saleId, order);
  assert.equal(s.getPaymentApplication(a).remainingAmount, 0);
  assert.equal(s.getFinancials().actualPayments, 18000);
  assert.equal(s.getFinancials().cashPayments, 18007);
  assert.equal(s.getFinancials().unboundGoodsPayments, 0);
  assert.equal(s.getOrderFinancials(order).actualPayments, 18000);
  assert.equal(s.getPurchase(p).unpaidAmount, 24000);
  const archive = await s.exportDemoState();
  assert.equal(archive.schemaVersion, CURRENT_BACKUP_VERSION);
  const reopened = createSession();
  await reopened.importDemoState(archive);
  assert.deepEqual((await reopened.exportDemoState()).state, archive.state);
  assert.equal(await reopened.getPurchase(p).attachments[0].text(), 'Synthetic purchase');
});

test('R1 independent | unregistered recipient is not a master record; missing method creates no payment', async () => {
  const s = createSession();
  const input = { number: 'R1-I-FREE', payeeName: 'Synthetic one-off recipient', date, amount: 73,
    allocations: [{ type: 'indirect', amount: 73 }] };
  const before = (await s.exportDemoState()).state;
  assert.throws(() => s.recordExceptionalPayment(input), /付款方式/);
  assert.deepEqual((await s.exportDemoState()).state, before);
  const id = s.recordExceptionalPayment({ ...input, paymentMethod: '二维码付款' });
  assert.equal(s.listCustomers().length, 0);
  assert.equal(s.getFinancials().actualPayments, 73);
  assert.equal(s.getActualPayment(id).payeeName, input.payeeName);
  assert.equal(s.getActualPayment(id).paymentMethod, '二维码付款');
  const reopened = createSession();
  await reopened.importDemoState(await s.exportDemoState());
  assert.equal(reopened.getActualPayment(id).paymentMethod, '二维码付款');
  assert.equal(reopened.getFinancials().indirectExpenses, 73);
});
