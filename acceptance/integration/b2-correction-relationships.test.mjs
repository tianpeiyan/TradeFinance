import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

const date = '2026-06-20';
const reason = '合成应收单据更正';
const spoofedTime = '2000-01-01T00:00:00.000Z';

function createOrder(s, suffix, { currency = 'CNY', rate = 1, amount = 1000 } = {}) {
  const customerId = s.createCustomer({ name: 'B2 合成客户 ' + suffix });
  const saleId = s.createSale({ customerId, number: 'B2-ADD-SALE-' + suffix, date, currency, rate, amount }, { submit: true });
  return { customerId, saleId, currency, rate };
}

function createReceivable(s, order, suffix) {
  return s.createReceivable({
    saleId: order.saleId, number: 'B2-ADD-AR-' + suffix, date, currency: order.currency, rate: order.rate, sourceType: 'sale',
  });
}

function createShipment(s, order, suffix) {
  return s.createShipment({
    saleId: order.saleId, number: 'B2-ADD-SHIP-' + suffix, date, currency: order.currency, rate: order.rate,
    amount: 1000, description: '合成交付',
  });
}

function save(s, saleId, suffix) {
  return s.saveSettlement(saleId, { number: 'B2-ADD-SET-' + suffix, date, expectedSourceRevision: s.getSettlementSourceRevision(saleId) });
}

function adjustmentInput(s, id, amount, operationId, fields = {}) {
  return { amount, operationId, reason, expectedVersion: s.getReceivable(id).version, ...fields };
}

function adjustment(s, id, amount, operationId, fields = {}) {
  return s.appendReceivableAdjustment(id, adjustmentInput(s, id, amount, operationId, fields));
}

async function publicState(s) {
  const archive = await s.exportDemoState();
  return archive.state;
}

test('B2 C13: a customer adjustment invalidates the same-order preview and preserves a different order', () => {
  const s = createSession();
  const affected = createOrder(s, 'AFFECTED');
  const unaffected = createOrder(s, 'UNAFFECTED');
  s.approveSale(affected.saleId);
  s.approveSale(unaffected.saleId);
  const first = createReceivable(s, affected, 'AFFECTED');
  const second = createReceivable(s, unaffected, 'UNAFFECTED');
  s.confirmReceivable(first);
  s.confirmReceivable(second);
  const receiptId = s.createReceipt({
    customerId: affected.customerId, date, number: 'B2-ADD-ORDER-RECEIPT', currency: 'CNY', amount: 900,
  });
  const fundAllocationId = s.allocateReceipt(receiptId, { saleId: affected.saleId, amount: 900 });
  s.confirmCollections([{ fundAllocationId, receivableId: first, amount: 900 }]);

  const firstV1 = save(s, affected.saleId, 'AFFECTED-BEFORE');
  const secondV1 = save(s, unaffected.saleId, 'UNAFFECTED');
  const frozen = s.getSettlement(firstV1);
  const standalone = s.getSettlement(secondV1);
  const independentPreview = s.previewSettlement(unaffected.saleId);
  assert.equal(frozen.result, 900);
  assert.ok(frozen.unresolved.some(({ kind, sourceId, amount }) => kind === 'receivable' && sourceId === first && amount === 100));
  adjustment(s, first, -100, 'B2-ADD-ORDER-ISOLATION');
  assert.deepEqual(s.getSettlement(firstV1), { ...frozen, status: 'stale' });
  assert.deepEqual(s.getSettlement(secondV1), standalone);
  assert.deepEqual(s.previewSettlement(unaffected.saleId), independentPreview);
  assert.throws(() => s.saveSettlement(affected.saleId, {
    number: 'B2-ADD-SET-OLD-PREVIEW', date, expectedSourceRevision: frozen.sourceRevision,
  }), /重新提取/);
  const firstV2 = save(s, affected.saleId, 'AFFECTED-AFTER');
  assert.equal(s.getSettlement(firstV2).result, 900);
  assert.equal(s.getSettlement(firstV2).adjustmentTotal, 0);
  assert.equal(s.getSettlement(firstV2).status, 'saved');
  assert.ok(!s.getSettlement(firstV2).unresolved.some(({ kind, sourceId }) => kind === 'receivable' && sourceId === first));
  assert.deepEqual(s.getSettlement(firstV1), { ...frozen, status: 'stale' });
});

test('B2 C14: employee operations are scoped, with runtime identity and no partial writes on rejection', async () => {
  const s = createSession();
  const privateOrder = createOrder(s, 'PRIVATE');
  s.approveSale(privateOrder.saleId);
  const privateShipmentId = createShipment(s, privateOrder, 'PRIVATE');

  s.setRole('employeeA');
  const ownOrder = createOrder(s, 'EMPLOYEE');
  s.setRole('owner');
  s.approveSale(ownOrder.saleId);
  s.setRole('employeeA');
  const ownShipmentId = createShipment(s, ownOrder, 'EMPLOYEE');
  const ownReceivableId = createReceivable(s, ownOrder, 'EMPLOYEE');
  s.setRole('owner');
  s.confirmReceivable(ownReceivableId);
  const privateShipment = s.getShipment(privateShipmentId);
  const initial = await publicState(s);
  const unauthorized = (error) =>
    error instanceof Error && !(error instanceof TypeError) && !error.message.includes(privateShipment.number);

  s.setRole('employeeA');
  assert.throws(() => s.updateShipment(privateShipmentId, {
    changes: { amount: 801 }, reason, expectedVersion: privateShipment.version,
  }), unauthorized);
  assert.throws(() => s.voidShipment(privateShipmentId, { reason, expectedVersion: privateShipment.version }), unauthorized);
  assert.throws(() => adjustment(s, ownReceivableId, -100, 'B2-ADD-NO-PERMISSION'), /老板/);
  s.setRole('owner');
  assert.deepEqual(await publicState(s), initial);

  s.setRole('employeeA');
  const employeeVersion = s.getShipment(ownShipmentId).version;
  const beforeCorrection = Date.now();
  s.updateShipment(ownShipmentId, {
    changes: { amount: 801 }, reason, expectedVersion: employeeVersion,
    role: 'employeeB', actor: 'employeeB', recordedBy: 'employeeB', recordedAt: spoofedTime,
    changedBy: 'employeeB', changedAt: spoofedTime, at: spoofedTime, date: spoofedTime,
  });
  const corrected = s.getShipment(ownShipmentId);
  assert.equal(corrected.amount, 801);
  assert.ok(corrected.version > employeeVersion);
  const correction = corrected.history.at(-1);
  assert.equal(correction.role, 'employeeA');
  assert.ok(Date.parse(correction.date) >= beforeCorrection);
  assert.equal(correction.reason, reason);
  assert.equal(correction.before.amount, 1000);
  assert.equal(correction.after.amount, 801);

  s.setRole('owner');
  const correctedInput = adjustmentInput(s, ownReceivableId, -10, 'B2-ADD-OWNER-ACTED', {
    role: 'employeeB', actor: 'employeeB', recordedBy: 'employeeB', recordedAt: spoofedTime,
    changedBy: 'employeeB', changedAt: spoofedTime, at: spoofedTime, date: spoofedTime,
  });
  const beforePosting = Date.now();
  s.appendReceivableAdjustment(ownReceivableId, correctedInput);
  const posting = s.getReceivable(ownReceivableId).postConfirmationAdjustments.at(-1);
  assert.equal(posting.role, 'owner');
  assert.ok(Date.parse(posting.date) >= beforePosting);
  assert.equal(s.getReceivableFinancials(ownReceivableId).outstandingAmount, 990);
});

test('B2 C11 and C14: a signed reversal retains the original adjustment, proof, and link', async () => {
  const s = createSession();
  const order = createOrder(s, 'REVERSAL');
  s.approveSale(order.saleId);
  const id = createReceivable(s, order, 'REVERSAL');
  s.confirmReceivable(id);
  const file = new File(['Synthetic B2 original adjustment proof.'], 'synthetic-b2-proof.txt', {
    type: 'text/plain', lastModified: 1781913600000,
  });
  adjustment(s, id, -100, 'B2-ADD-REVERSAL-ORIGINAL', { attachments: [file] });
  const original = s.getReceivable(id).postConfirmationAdjustments[0];
  assert.equal(original.amount, -100);
  assert.equal(original.attachments[0].name, file.name);
  assert.equal(original.attachments[0].type, file.type);
  assert.equal(await original.attachments[0].text(), await file.text());
  const beforeReverse = await publicState(s);
  assert.throws(() => adjustment(s, id, 99, 'B2-ADD-NOT-INVERSE', { reversesAdjustmentId: original.id }));
  assert.throws(() => adjustment(s, id, 100, 'B2-ADD-NO-TARGET', { reversesAdjustmentId: 'nonexistent' }));
  assert.deepEqual(await publicState(s), beforeReverse);

  const correction = adjustmentInput(s, id, 100, 'B2-ADD-REVERSED', {
    reason: '退回录错的合成折让', reversesAdjustmentId: original.id,
  });
  s.appendReceivableAdjustment(id, correction);
  const actual = s.getReceivable(id);
  assert.equal(actual.originalAmount, 1000);
  assert.equal(actual.amount, 1000);
  assert.equal(actual.postConfirmationAdjustmentTotal, 0);
  assert.equal(s.getReceivableFinancials(id).outstandingAmount, 1000);
  assert.deepEqual(actual.postConfirmationAdjustments.map(({ amount }) => amount), [-100, 100]);
  assert.equal(actual.postConfirmationAdjustments[0].id, original.id);
  assert.equal(actual.postConfirmationAdjustments[1].reversesAdjustmentId, original.id);
  assert.equal(await actual.postConfirmationAdjustments[0].attachments[0].text(), await file.text());
  const afterReverse = await publicState(s);
  assert.throws(() => adjustment(s, id, 100, 'B2-ADD-REVERSED-AGAIN', { reversesAdjustmentId: original.id }));
  try { s.appendReceivableAdjustment(id, correction); } catch (error) { assert.ok(!(error instanceof TypeError)); }
  assert.deepEqual(await publicState(s), afterReverse);
  assert.equal(s.getFinancials().actualReceipts, 0);
  assert.equal(s.getFinancials().actualPayments, 0);
  assert.equal(s.previewSettlement(order.saleId).adjustmentTotal, 0);
});

test('B2 C08: effective FX balance rounds the adjusted principal once at the confirmation rate', () => {
  const s = createSession();
  const order = createOrder(s, 'CENT', { currency: 'USD', rate: 6.5, amount: 0.01 });
  s.approveSale(order.saleId);
  const ar = createReceivable(s, order, 'CENT');
  s.confirmReceivable(ar);
  adjustment(s, ar, 0.01, 'B2-ADD-CENT');
  const balance = s.getReceivableFinancials(ar);
  assert.equal(balance.receivableAmount, 0.02);
  assert.equal(balance.receivableCnyAmount, 0.13);
  assert.equal(balance.outstandingAmount, 0.02);
  assert.equal(s.getOrderFinancials(order.saleId).outstandingReceivablesCny, 0.13);
  assert.equal(s.getFinancials().receivableAmount, 0.13);
  assert.equal(s.getFinancials().actualReceipts, 0);
});
