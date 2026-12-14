import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

const date = '2026-06-01';
const claimReason = '银行回单与模拟客户发送的付款通知匹配';

function parties() {
  const s = createSession();
  const a = s.createCustomer({ name: 'B1 模拟客户 A', shortName: 'A' });
  const b = s.createCustomer({ name: 'B1 模拟客户 B', shortName: 'B' });
  return { s, a, b };
}

function sale(s, customerId, number, approved = false) {
  const input = { customerId, number: 'DEMO-B1-' + number, date, amount: 1000 };
  const id = s.createSale(input, { submit: approved });
  if (approved) s.approveSale(id);
  return { id, input };
}

function receivable(s, order, confirmed = true) {
  const id = s.createReceivable({ saleId: order.id, number: order.input.number + '-R', date, sourceType: 'sale' });
  if (confirmed) s.confirmReceivable(id);
  return id;
}

function unknownReceipt(s) {
  return s.createReceipt({
    number: 'DEMO-B1-UNKNOWN', payerName: '模拟银行记录中的汇款人', account: '模拟本币账户',
    reason: '银行到账后等待业务核对', date, amount: 2000, currency: 'CNY',
    attachments: [new File(['synthetic receipt\n'], 'b1-receipt.txt', { type: 'text/plain' })],
  });
}

function collection(fundAllocationId, receivableId, amount = 1000) {
  return { fundAllocationId, receivableId, amount };
}

async function rejectedWithoutChanges(s, action, error) {
  const before = (await s.exportDemoState()).state;
  assert.throws(action, error);
  assert.deepEqual((await s.exportDemoState()).state, before);
}

test('B1-01: unidentified bank cash can be recorded and allocated provisionally, but cannot settle any receivable', async () => {
  const { s, a, b } = parties();
  const orderA = sale(s, a, 'A', true);
  const orderB = sale(s, b, 'B', true);
  const rA = receivable(s, orderA);
  const rB = receivable(s, orderB);
  const receiptId = unknownReceipt(s);
  assert.equal(s.getFinancials().actualReceipts, 2000);
  assert.equal(s.getReceipt(receiptId).unallocatedAmount, 2000);
  assert.equal(s.getReceipt(receiptId).customerId, '');
  for (const [order, target] of [[orderA, rA], [orderB, rB]]) {
    await rejectedWithoutChanges(s, () => s.allocateReceipt(receiptId, {
      saleId: order.id, amount: 1000, receivableId: target,
    }), /先认领/);
  }

  const shareA = s.allocateReceipt(receiptId, { saleId: orderA.id, amount: 1000 });
  const shareB = s.allocateReceipt(receiptId, { saleId: orderB.id, amount: 1000 });
  assert.equal(s.getCollectionCandidates(rA)[0].eligible, false);
  assert.match(s.getCollectionCandidates(rA)[0].guidance, /先认领/);
  assert.equal(s.getCollectionCandidates(rB)[0].eligible, false);
  await rejectedWithoutChanges(s, () => s.confirmCollections([
    collection(shareA, rA), collection(shareB, rB),
  ]), /先认领/);
  assert.equal(s.getReceivableFinancials(rA).outstandingAmount, 1000);
  assert.equal(s.getReceivableFinancials(rB).outstandingAmount, 1000);
  assert.deepEqual(s.listCollections(rA), []);
  assert.deepEqual(s.listCollections(rB), []);
  assert.equal(s.getFinancials().actualReceipts, 2000);

  const identified = s.createReceipt({ customerId: a, number: 'DEMO-B1-IDENTIFIED', date, amount: 1 });
  const eligible = s.allocateReceipt(identified, { saleId: orderA.id, amount: 1 });
  await rejectedWithoutChanges(s, () => s.confirmCollections([
    collection(eligible, rA, 1), collection(shareB, rB),
  ]), /第 2 项.*先认领/);
  assert.equal(s.getReceivableFinancials(rA).outstandingAmount, 1000);
  assert.equal(s.getReceipt(receiptId).amount, 2000);
});

test('B1-02: an owner-claimed receipt keeps the original payer, covers 700 and 300 across the same customer and rejects customer B', async () => {
  const { s, a, b } = parties();
  const orderA = sale(s, a, 'A1', true);
  const otherA = sale(s, a, 'A2', true);
  const orderB = sale(s, b, 'B', true);
  const rA = receivable(s, orderA);
  const rOtherA = receivable(s, otherA);
  const rB = receivable(s, orderB);
  const id = unknownReceipt(s);
  const original = s.getReceipt(id);

  s.setRole('employeeA');
  assert.throws(() => s.claimReceipt(id, { customerId: a, reason: claimReason }), /老板/);
  s.setRole('owner');
  await rejectedWithoutChanges(s, () => s.claimReceipt(id, { customerId: '', reason: '' }), /客户/);
  s.claimReceipt(id, { customerId: a, reason: '   ' });
  const claimed = s.getReceipt(id);
  assert.equal(claimed.customerId, a);
  assert.equal(claimed.claim.customerId, a);
  assert.equal(claimed.claim.reason, '');
  assert.equal(claimed.claim.role, 'owner');
  assert.equal(new Date(claimed.claim.date).toISOString(), claimed.claim.date);
  for (const key of ['payerName', 'reason', 'account', 'date', 'amount', 'number', 'currency', 'rate', 'cnyAmount']) {
    assert.equal(claimed[key], original[key], key);
  }
  assert.equal(claimed.attachments[0].name, 'b1-receipt.txt');
  assert.equal(await claimed.attachments[0].text(), 'synthetic receipt\n');

  const shareA = s.allocateReceipt(id, { saleId: orderA.id, amount: 700 });
  await rejectedWithoutChanges(s, () => s.confirmCollections([collection(shareA, rB, 700)]), /同一销售订单/);
  s.confirmCollections([collection(shareA, rA, 700)]);
  s.allocateReceipt(id, { saleId: otherA.id, amount: 300, receivableId: rOtherA });
  await rejectedWithoutChanges(s, () => s.allocateReceipt(id, { saleId: orderB.id, amount: 1000, receivableId: rB }), /该客户/);
  await rejectedWithoutChanges(s, () => s.claimReceipt(id, { customerId: b, reason: claimReason }), /已有确认客户/);
  assert.equal(s.getReceivableFinancials(rA).receivedAmount, 700);
  assert.equal(s.getReceivableFinancials(rOtherA).receivedAmount, 300);
  assert.equal(s.getReceivableFinancials(rB).receivedAmount, 0);
  assert.equal(s.getReceipt(id).unallocatedAmount, 1000);
  assert.equal(s.getReceipt(id).unallocatedCnyAmount, 1000);
  assert.equal(s.getFinancials().actualReceipts, 2000);
  const copy = createSession();
  await copy.importDemoState(await s.exportDemoState());
  const saved = copy.getReceipt(id);
  assert.deepEqual(saved.claim, claimed.claim);
  assert.equal(saved.payerName, original.payerName);
  assert.equal(await saved.attachments[0].text(), 'synthetic receipt\n');
  assert.equal(copy.getFinancials().actualReceipts, 2000);
  // A supplied explanation remains available, but is not required.
  const other = parties();
  const explained = unknownReceipt(other.s);
  other.s.claimReceipt(explained, { customerId: other.a, reason: claimReason });
  assert.equal(other.s.getReceipt(explained).claim.reason, claimReason);
});

test('B1-03: sale customer changes respect draft and confirmed receivables, unidentified allocated cash and shipments', async () => {
  const { s, a, b } = parties();
  const draftOrder = sale(s, a, 'DRAFT-REFERENCE');
  const draft = receivable(s, draftOrder, false);
  const change = (order) => s.updateSale(order.id, { ...order.input, customerId: b });
  await rejectedWithoutChanges(s, () => change(draftOrder), /草稿/);
  assert.equal(s.getReceivable(draft).customerId, a);
  s.confirmReceivable(draft);
  await rejectedWithoutChanges(s, () => change(draftOrder), /结汇单/);
  const waterB = s.createReceipt({ customerId: b, number: 'DEMO-B1-B-WATER', date, amount: 1000 });
  await rejectedWithoutChanges(s, () => s.allocateReceipt(waterB, { saleId: draftOrder.id, receivableId: draft, amount: 1000 }), /该客户/);
  assert.equal(s.getReceivableFinancials(draft).outstandingAmount, 1000);

  const withWater = sale(s, a, 'UNKNOWN-REFERENCE');
  const unknown = unknownReceipt(s);
  s.allocateReceipt(unknown, { saleId: withWater.id, amount: 1000 });
  await rejectedWithoutChanges(s, () => change(withWater), /撤销.*订单分配/);

  const shipped = sale(s, a, 'SHIPMENT-REFERENCE');
  const shipment = s.createShipment({ saleId: shipped.id, number: 'DEMO-B1-SHIPMENT', date, amount: 1000, description: '模拟交付' });
  await rejectedWithoutChanges(s, () => change(shipped), /出运/);
  assert.equal(s.getShipment(shipment).customerId, a);

  const unrestricted = sale(s, a, 'NO-REFERENCE');
  change(unrestricted);
  assert.equal(s.getSale(unrestricted.id).customerId, b);
});

test('B1-04: renaming the same customer preserves its ID, confirmed receivable and original receipt history', () => {
  const { s, a } = parties();
  const order = sale(s, a, 'A');
  const r = receivable(s, order);
  const water = unknownReceipt(s);
  s.claimReceipt(water, { customerId: a, reason: claimReason });
  s.allocateReceipt(water, { saleId: order.id, amount: 1000, receivableId: r });
  const original = s.getReceipt(water);
  s.updateCustomer(a, { name: 'B1 模拟客户 A 更名', shortName: 'A-new', contact: '模拟联系人' });
  assert.equal(s.listCustomers().find((customer) => customer.id === a).shortName, 'A-new');
  assert.equal(s.getSale(order.id).customerId, a);
  assert.equal(s.getReceivable(r).customerId, a);
  assert.deepEqual(s.getReceipt(water), original);
  assert.equal(s.getReceivableFinancials(r).receivedAmount, 1000);
});

test('B1-14: a conflicting provisional allocation must be reversed with a reason before claiming the customer', async () => {
  const { s, a, b } = parties();
  const orderA = sale(s, a, 'A');
  const orderB = sale(s, b, 'B');
  const water = unknownReceipt(s);
  const shareA = s.allocateReceipt(water, { saleId: orderA.id, amount: 1000 });
  const shareB = s.allocateReceipt(water, { saleId: orderB.id, amount: 1000 });
  await rejectedWithoutChanges(s, () => s.claimReceipt(water, { customerId: a, reason: claimReason }), /撤销.*DEMO-B1-B/);
  assert.equal(s.getReceipt(water).customerId, '');
  s.reverseReceiptAllocation(shareB, { reason: '银行依据排除客户 B' });
  s.claimReceipt(water, { customerId: a, reason: claimReason });
  const doc = s.getReceipt(water);
  assert.equal(doc.customerId, a);
  assert.equal(doc.unallocatedAmount, 1000);
  assert.equal(doc.cnyAmount, 2000);
  assert.equal(doc.allocations.find((share) => share.id === shareA).status, 'active');
  const old = doc.allocations.find((share) => share.id === shareB);
  assert.equal(old.status, 'reversed');
  assert.equal(old.customerId, b);
  assert.equal(old.reversal.reason, '银行依据排除客户 B');
  assert.equal(s.getFinancials().actualReceipts, 2000);
});

test('B1-15: restore reversed customer A history after the surviving draft sale moves to customer B', async () => {
  const { s, a, b } = parties();
  const order = sale(s, a, 'CHANGE-AFTER-REVERSAL');
  const water = s.createReceipt({ customerId: a, number: 'DEMO-B1-HISTORIC-WATER', date, amount: 1000 });
  const share = s.allocateReceipt(water, { saleId: order.id, amount: 1000 });
  s.reverseReceiptAllocation(share, { reason: '销售草稿原归属已撤销' });
  s.updateSale(order.id, { ...order.input, customerId: b });

  const restored = createSession();
  await restored.importDemoState(await s.exportDemoState());
  assert.equal(restored.getSale(order.id).customerId, b);
  const doc = restored.getReceipt(water);
  assert.equal(doc.customerId, a);
  assert.equal(doc.unallocatedAmount, 1000);
  assert.equal(doc.allocations[0].id, share);
  assert.equal(doc.allocations[0].customerId, a);
  assert.equal(doc.allocations[0].status, 'reversed');
  assert.equal(doc.allocations[0].reversal.reason, '销售草稿原归属已撤销');
  assert.equal(restored.getOrderFinancials(order.id).actualReceipts, 0);
  assert.equal(restored.getFinancials().actualReceipts, 1000);
  assert.throws(() => restored.allocateReceipt(water, { saleId: order.id, amount: 1000 }), /该客户/);

  const c = restored.createCustomer({ name: 'B1 模拟客户 C' });
  const provisionalOrder = sale(restored, c, 'CHANGE-AFTER-PROVISIONAL');
  const provisionalWater = unknownReceipt(restored);
  const provisional = restored.allocateReceipt(provisionalWater, { saleId: provisionalOrder.id, amount: 1000 });
  restored.reverseReceiptAllocation(provisional, { reason: '撤销暂定归属' });
  restored.updateSale(provisionalOrder.id, { ...provisionalOrder.input, customerId: b });
  restored.updateCustomer(c, { name: 'B1 模拟往来方 C', type: 'supplier' });

  const recoveredHistory = createSession();
  await recoveredHistory.importDemoState(await restored.exportDemoState());
  assert.equal(recoveredHistory.getSale(provisionalOrder.id).customerId, b);
  const oldShare = recoveredHistory.getReceipt(provisionalWater).allocations[0];
  assert.equal(oldShare.customerId, c);
  assert.equal(oldShare.status, 'reversed');
});
