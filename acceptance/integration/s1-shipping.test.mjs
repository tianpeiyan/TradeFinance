import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

const date = '2026-06-20';
const reason = '按合成外销发票核对';
const adjustment = { amount: -720, reason: '原币折让' };
function world() {
  const s = createSession();
  const customerId = s.createCustomer({ name: '合成客户甲' });
  const otherId = s.createCustomer({ name: '合成客户乙' });
  const sale = (party, number) => {
    const id = s.createSale({ number, customerId: party, amount: 10000, date }, { submit: true });
    s.approveSale(id);
    return id;
  };
  const saleId = sale(customerId, 'S1-A');
  const sameParty = sale(customerId, 'S1-A2');
  const differentParty = sale(otherId, 'S1-B');
  const ship = s.createShipment({ saleId, number: 'S1-SHIP', description: '合成批次', date, amount: 10000 });
  const input = { saleId, sourceType: 'shipment', shipmentIds: [ship], number: 'S1-AR', currency: 'CNY', rate: 1, date,
    adjustments: [adjustment], attachments: [new File(['customer A only'], 'synthetic-A.txt', { type: 'text/plain' })] };
  return { s, saleId, ship, input, customerId, sameParty, differentParty };
}
const update = (s, id, changes, options = {}) => s.updateShipment(id, {
  reason, changes, expectedVersion: s.getShipment(id).version, ...options,
});
const modify = { currency: 'USD', rate: 7.2, amount: 10000 };
const reviewed = { currencyReviewed: true };

async function unchanged(s, action, message) {
  const { state } = await s.exportDemoState();
  assert.throws(action, message);
  assert.deepEqual((await s.exportDemoState()).state, state);
}
async function restore(s) {
  const fresh = createSession();
  const { restored } = await fresh.importDemoState(await s.exportDemoState());
  assert.equal(restored, true);
  return fresh;
}

test('S1-01: changing shipment currency requires explicit principal, rate and review even for a legitimate rate of 1', async () => {
  const { s, ship } = world();
  for (const changes of [{ currency: 'USD' }, { currency: 'USD', amount: 10000 }, { currency: 'USD', rate: 7.2 }]) {
    await unchanged(s, () => update(s, ship, changes, reviewed), /金额和汇率/);
  }
  await unchanged(s, () => update(s, ship, modify), /核对/);
  await unchanged(s, () => update(s, ship, modify, { currencyReviewed: 'true' }), /核对/);
  await unchanged(s, () => update(s, ship, modify, { ...reviewed, expectedVersion: 2 }), /版本/);
  update(s, ship, { ...modify, rate: 1 }, reviewed);
  assert.equal(s.getShipment(ship).cnyAmount, 10000);
  const back = { currency: 'CNY', amount: 72000 };
  await unchanged(s, () => update(s, ship, back, reviewed), /核对/);
  update(s, ship, { ...back, rate: 1 }, reviewed);
  assert.equal((await restore(s)).getShipment(ship).history.length, 2);
});

test('S1-01/S1-07: only a fresh reviewed draft can confirm USD 9,900 at 7.2, with CNY 71,280 and no cash', async () => {
  const { s, saleId, ship, input } = world();
  const id = s.createReceivable(input);
  const expectedVersion = s.getReceivable(id).version;
  update(s, ship, modify, reviewed);
  const restored = await restore(s);
  assert.equal(restored.getReceivable(id).rate, 1);
  assert.equal(restored.getReceivable(id).adjustments[0].amount, -720);
  await unchanged(restored, () => restored.confirmReceivable(id), /来源已变化/);
  const wrong = { ...input, currency: 'USD' };
  await unchanged(restored, () => restored.updateReceivable(id, wrong), /核对/);
  const current = { ...wrong, rate: 7.2, adjustments: [{ ...adjustment, amount: -100 }], expectedVersion, ...reviewed };
  const expectedSourceToken = restored.previewReceivable(current, id).sourceToken;
  const valid = { ...current, expectedSourceToken };
  for (const field of ['currencyReviewed', 'expectedVersion', 'expectedSourceToken', 'currency', 'rate', 'adjustments']) {
    await unchanged(restored, () => restored.updateReceivable(id, { ...valid, [field]: undefined }), /核对/);
  }
  update(restored, ship, { amount: 10500 });
  update(restored, ship, { amount: 10000 });
  await unchanged(restored, () => restored.updateReceivable(id, valid), /来源已变化/);
  const refreshed = { ...current, expectedSourceToken: restored.previewReceivable(current, id).sourceToken };
  restored.updateReceivable(id, refreshed);
  await unchanged(restored, () => restored.updateReceivable(id, refreshed), /版本/);
  restored.confirmReceivable(id);
  const fresh = await restore(restored);
  const record = fresh.getReceivable(id);
  assert.equal(record.amount, 9900);
  assert.equal(record.cnyAmount, 71280);
  assert.equal(record.sourceHistory[0].before[0].currency, 'CNY');
  assert.equal(record.sourceHistory[0].after[0].version, 4);
  const { before, after } = record.sourceHistory[0].currencyReview;
  assert.deepEqual([before.currency, before.rate, before.adjustments[0].amount], ['CNY', 1, -720]);
  assert.deepEqual([after.currency, after.rate, after.adjustments[0].amount], ['USD', 7.2, -100]);
  const tampered = await fresh.exportDemoState();
  const original = structuredClone(tampered.state);
  tampered.state.tables.receivables[0].sourceHistory[0].currencyReview.after.adjustments[0].amountCents = '-72000';
  await assert.rejects(fresh.importDemoState(tampered), /换币核对/);
  assert.deepEqual((await fresh.exportDemoState()).state, original);
  assert.equal(await record.attachments[0].text(), 'customer A only');
  assert.equal(fresh.getOrderFinancials(saleId).receivableAmount, 71280);
  assert.equal(fresh.getFinancials().actualReceipts, 0);
  await unchanged(fresh, () => update(fresh, ship, { ...modify, currency: 'EUR' }, reviewed), /已有确认结汇/);
});

test('S1-01: closing without saving does not bypass review on the first reference to a corrected shipment', async () => {
  const { s, ship, input } = world();
  const stale = s.previewReceivable(input).sourceToken;
  update(s, ship, modify, reviewed);
  const changed = { ...input, currency: 'USD', rate: 7.2, adjustments: [{ ...adjustment, amount: -100 }] };
  await unchanged(s, () => s.createReceivable({ ...changed, ...reviewed, expectedSourceToken: stale }), /来源已变化/);
  await unchanged(s, () => s.createReceivable(changed), /核对/);
  const id = s.createReceivable({ ...changed, ...reviewed, expectedSourceToken: s.previewReceivable(changed).sourceToken });
  s.confirmReceivable(id);
  assert.equal(s.getReceivable(id).cnyAmount, 71280);
});

test('S1-02: saved receivables reject both same-customer and cross-customer order movement and retain the attachment', async () => {
  const { s, input, sameParty, differentParty, customerId } = world();
  const id = s.createReceivable(input);
  for (const saleId of [sameParty, differentParty]) {
    await unchanged(s, () => s.updateReceivable(id, { ...input, saleId, sourceType: 'sale', shipmentIds: [] }), /原销售订单/);
  }
  const record = (await restore(s)).getReceivable(id);
  assert.equal(record.saleId, input.saleId);
  assert.equal(record.customerId, customerId);
  assert.equal(await record.attachments[0].text(), 'customer A only');
});
