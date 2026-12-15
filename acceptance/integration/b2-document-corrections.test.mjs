import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// Independent B2 gate. The three new public operations and read-model fields
// are the acceptance interface, not a prescription for internal table layout.
// The adapter must expose the same business service used by the UI.
const date = '2026-06-20';
const reason = '合成业务更正依据';
function world(currency = 'CNY', rate = 1, amount = 1000) {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'B2 合成客户', type: 'customer' });
  const saleId = s.createSale({ customerId, number: 'B2-SALE', date, currency, rate, amount }, { submit: true });
  s.approveSale(saleId);
  return { s, customerId, saleId, currency, rate };
}
function ship(w, number = 'B2-SHIP', amount = 1000) {
  return w.s.createShipment({ saleId: w.saleId, number, date, currency: w.currency, rate: w.rate, amount, description: '合成交付' });
}
function arInput(w, shipmentIds = [], number = 'B2-AR') {
  return { saleId: w.saleId, number, date, currency: w.currency, rate: w.rate,
    sourceType: shipmentIds.length ? 'shipment' : 'sale', shipmentIds };
}
function due(w, shipmentIds = [], number = 'B2-AR', confirm = true) {
  const input = arInput(w, shipmentIds, number);
  const id = w.s.createReceivable(input);
  if (confirm) w.s.confirmReceivable(id);
  return { id, input };
}
function version(doc) {
  assert.ok(Number.isSafeInteger(doc.version) && doc.version > 0, 'Expose a stable positive record version');
  return doc.version;
}
function update(s, id, changes, why = reason) {
  assert.equal(typeof s.updateShipment, 'function');
  return s.updateShipment(id, { changes, reason: why, expectedVersion: version(s.getShipment(id)) });
}
function voidShip(s, id) {
  assert.equal(typeof s.voidShipment, 'function');
  return s.voidShipment(id, { reason, expectedVersion: version(s.getShipment(id)) });
}
function adjust(s, id, amount, operationId, extra = {}) {
  assert.equal(typeof s.appendReceivableAdjustment, 'function');
  return s.appendReceivableAdjustment(id, { amount, reason, operationId, expectedVersion: version(s.getReceivable(id)), ...extra });
}
function historyContains(doc, value) {
  assert.ok(Array.isArray(doc.history) && doc.history.length > 0);
  assert.ok(JSON.stringify(doc.history).includes(String(value)));
}
function amounts(s, id, original, adjustment, effective, collected, outstanding) {
  const d = s.getReceivable(id);
  assert.equal(d.originalAmount, original);
  assert.equal(d.postConfirmationAdjustmentTotal, adjustment);
  assert.equal(d.amount, effective);
  assert.equal(d.status, 'confirmed');
  const f = s.getReceivableFinancials(id);
  assert.equal(f.receivableAmount, effective);
  assert.equal(f.receivedAmount, collected);
  assert.equal(f.outstandingAmount, outstanding);
  assert.ok(Array.isArray(d.postConfirmationAdjustments));
  assert.equal(d.postConfirmationAdjustments.reduce((sum, row) => sum + Math.round(row.amount * 100), 0), Math.round(adjustment * 100));
  return f;
}
function collect(w, id, amount = 900, rate = w.rate) {
  const { s } = w;
  const receiptId = s.createReceipt({ customerId: w.customerId, number: 'B2-BANK', date, currency: w.currency, rate, amount });
  const fundAllocationId = s.allocateReceipt(receiptId, { saleId: w.saleId, amount });
  const [collectionId] = s.confirmCollections([{ fundAllocationId, receivableId: id, amount }]);
  return { receiptId, fundAllocationId, collectionId };
}
const save = (s, saleId, number) => s.saveSettlement(saleId, { number, date, expectedSourceRevision: s.getSettlementSourceRevision(saleId) });
async function roundTrip(s) {
  const fresh = createSession();
  assert.equal((await fresh.importDemoState(await s.exportDemoState())).restored, true);
  return fresh;
}
function unchanged(s, getState, attempt) {
  const before = structuredClone(getState());
  assert.throws(attempt, (error) => error instanceof Error && !(error instanceof TypeError));
  assert.deepEqual(getState(), before, 'Rejected action must leave records, history, balances and revisions unchanged');
}
const saleFinance = (w) => w.s.getOrderFinancials(w.saleId);

test('B2 C01-C02: correct an unreferenced shipment in place, then void without deleting history or counting it again', async () => {
  const w = world('CNY', 1, 10000), { s, saleId } = w;
  const id = ship(w, 'B2-WRONG', 10000);
  const before = s.getShipment(id);
  assert.equal(saleFinance(w).shippedAmount, 10000);
  const rev = s.getSettlementSourceRevision(saleId);
  update(s, id, { amount: 1000 });
  const corrected = s.getShipment(id);
  assert.equal(corrected.id, id);
  assert.equal(corrected.number, before.number);
  assert.equal(corrected.amount, 1000);
  assert.equal(corrected.status, 'active');
  assert.ok(version(corrected) > version(before));
  historyContains(corrected, '10000');
  historyContains(corrected, reason);
  assert.equal(saleFinance(w).shippedAmount, 1000);
  assert.notEqual(s.getSettlementSourceRevision(saleId), rev);
  voidShip(s, id);
  assert.equal(s.getShipment(id).status, 'voided');
  assert.equal(s.getShipment(id).amount, 1000);
  assert.equal(saleFinance(w).shippedAmount, 0);
  assert.equal(s.getFinancials().shippedAmount, 0);
  unchanged(s, () => [s.getShipment(id), s.getSettlementSourceRevision(saleId)], () => voidShip(s, id));
  assert.throws(() => s.createReceivable(arInput(w, [id])), (error) => !(error instanceof TypeError));
  assert.throws(() => ship(w, 'B2-WRONG', 1000));
  const fresh = await roundTrip(s);
  assert.deepEqual(fresh.getShipment(id), s.getShipment(id));
  assert.equal(fresh.getOrderFinancials(saleId).shippedAmount, 0);
});

test('B2 C03/C15: changing a draft source invalidates confirmation until the original draft is reviewed again, including after recovery', async () => {
  const w = world('CNY', 1, 10000), { s, saleId } = w;
  const id = ship(w, 'B2-WRONG', 10000);
  const draft = due(w, [id], 'B2-DRAFT', false);
  assert.equal(s.getReceivable(draft.id).sourceAmount, 10000);
  update(s, id, { amount: 1000 });
  const oldDraft = s.getReceivable(draft.id);
  assert.equal(oldDraft.sourceAmount, 10000, 'Old snapshot remains until explicit review');
  unchanged(s, () => [s.getReceivable(draft.id), saleFinance(w), s.getSettlementSourceRevision(saleId)], () => s.confirmReceivable(draft.id));
  const fresh = await roundTrip(s);
  assert.equal(fresh.getReceivable(draft.id).sourceAmount, 10000);
  assert.throws(() => fresh.confirmReceivable(draft.id));
  assert.equal(fresh.getOrderFinancials(saleId).receivableAmount, 0);
  fresh.updateReceivable(draft.id, draft.input);
  assert.equal(fresh.getReceivable(draft.id).sourceAmount, 1000);
  fresh.confirmReceivable(draft.id);
  assert.equal(fresh.getReceivable(draft.id).amount, 1000);
  assert.equal(fresh.getOrderFinancials(saleId).receivableAmount, 1000);
  assert.equal(fresh.listReceivables().length, 1);
});

test('B2 C04: voided source cannot be confirmed; the same draft can explicitly switch to a valid replacement', () => {
  const w = world('CNY', 1, 10000), { s, saleId } = w;
  const id = ship(w, 'B2-WRONG', 10000);
  const draft = due(w, [id], 'B2-DRAFT', false);
  voidShip(s, id);
  assert.throws(() => s.confirmReceivable(draft.id));
  const replacement = ship(w, 'B2-CORRECT', 1000);
  assert.equal(saleFinance(w).shippedAmount, 1000);
  s.updateReceivable(draft.id, { ...draft.input, shipmentIds: [replacement] });
  s.confirmReceivable(draft.id);
  assert.equal(s.getReceivable(draft.id).amount, 1000);
  assert.deepEqual(s.getReceivable(draft.id).shipmentIds, [replacement]);
  assert.equal(saleFinance(w).receivableAmount, 1000);
});

test('B2 C05/C05b: only actual confirmed shipment references freeze key fields; whole-sale coverage alone does not', () => {
  const w = world(), { s, saleId } = w;
  const id = ship(w);
  const ar = due(w, [id]);
  const before = s.getReceivable(ar.id);
  const state = () => [s.getShipment(id), s.getReceivable(ar.id), saleFinance(w), s.getSettlementSourceRevision(saleId)];
  unchanged(s, state, () => update(s, id, { amount: 800 }));
  unchanged(s, state, () => voidShip(s, id));
  update(s, id, { notes: '补充船务资料' });
  assert.equal(s.getShipment(id).notes, '补充船务资料');
  historyContains(s.getShipment(id), reason);
  assert.deepEqual(s.getReceivable(ar.id).sources, before.sources);
  assert.equal(saleFinance(w).receivableAmount, 1000);

  const another = world();
  const whole = due(another);
  const wrong = ship(another, 'B2-WHOLE-SHIP', 800);
  const old = save(another.s, another.saleId, 'B2-WHOLE-SET');
  update(another.s, wrong, { amount: 1000 });
  assert.equal(saleFinance(another).shippedAmount, 1000);
  assert.equal(saleFinance(another).receivableAmount, 1000);
  assert.equal(another.s.getSettlement(old).status, 'stale');
  const duplicate = due(another, [wrong], 'B2-DUP', false);
  assert.throws(() => another.s.confirmReceivable(duplicate.id));
  assert.equal(another.s.getReceivable(whole.id).amount, 1000);
});

test('B2 C06/C07/C13: after a 900 receipt, 100 allowance and 50 surcharge affect receivable, never cash twice or prior settlement', async () => {
  const w = world(), { s, saleId } = w;
  const ar = due(w);
  const { receiptId } = collect(w, ar.id);
  const bank = s.getReceipt(receiptId);
  const v1 = save(s, saleId, 'B2-SET-1');
  const frozen = s.getSettlement(v1);
  assert.equal(frozen.result, 900);
  assert.ok(frozen.unresolved.some((row) => row.kind === 'receivable' && row.amount === 100));
  const previous = s.getReceivable(ar.id);
  adjust(s, ar.id, -100, 'B2-ALLOWANCE');
  amounts(s, ar.id, 1000, -100, 900, 900, 0);
  assert.equal(saleFinance(w).receivableAmount, 900);
  assert.equal(saleFinance(w).outstandingReceivablesCny, 0);
  assert.equal(s.getFinancials().receivableAmount, 900);
  assert.equal(s.getFinancials().actualReceipts, 900);
  assert.equal(s.getFinancials().actualPayments, 0);
  assert.deepEqual(s.getReceipt(receiptId), bank);
  assert.deepEqual(s.getReceivable(ar.id).sources, previous.sources);
  assert.equal(s.getReceivable(ar.id).confirmedAt, previous.confirmedAt);
  assert.deepEqual(s.getSettlement(v1), { ...frozen, status: 'stale' });
  assert.throws(() => s.saveSettlement(saleId, { number: 'B2-STALE', date, expectedSourceRevision: frozen.sourceRevision }));
  assert.equal(s.previewSettlement(saleId).result, 900);
  assert.equal(s.previewSettlement(saleId).adjustmentTotal, 0);
  const v2 = save(s, saleId, 'B2-SET-2');
  assert.equal(s.getSettlement(v2).result, 900);
  assert.equal(s.getSettlement(v2).status, 'saved');
  assert.ok(!s.getSettlement(v2).unresolved.some((row) => row.kind === 'receivable'));
  adjust(s, ar.id, 50, 'B2-SURCHARGE');
  amounts(s, ar.id, 1000, -50, 950, 900, 50);
  assert.equal(s.getFinancials().actualReceipts, 900);
  assert.equal(s.getSettlement(v2).status, 'stale');
  assert.equal(s.getSettlement(v2).result, 900);
  const fresh = await roundTrip(s);
  amounts(fresh, ar.id, 1000, -50, 950, 900, 50);
  assert.deepEqual(fresh.getSettlement(v1), s.getSettlement(v1));
  assert.deepEqual(fresh.getReceipt(receiptId), bank);
  adjust(fresh, ar.id, -50, 'B2-NEXT-ALLOWANCE');
  amounts(fresh, ar.id, 1000, -100, 900, 900, 0);
});

test('B2 C08: FX allowance changes effective original-currency debt, not the historical cash conversion', () => {
  const w = world('USD', 6.7), { s, saleId } = w;
  const ar = due(w);
  collect(w, ar.id, 900, 6.8);
  adjust(s, ar.id, -100, 'B2-FX-ALLOWANCE');
  const f = amounts(s, ar.id, 1000, -100, 900, 900, 0);
  assert.equal(f.receivableCnyAmount, 6030);
  assert.equal(f.receivedCnyAmount, 6120);
  assert.equal(f.exchangeDifferenceCny, 90);
  assert.equal(s.getFinancials().actualReceipts, 6120);
  assert.equal(saleFinance(w).receivableAmount, 6030);
  assert.equal(s.previewSettlement(saleId).result, 6120);
});

test('B2 C09/C10: over-narrow adjustment rejects atomically; revoke collection, adjust, re-collect, keep remaining customer money', async () => {
  const w = world(), { s, saleId } = w;
  const ar = due(w);
  const { receiptId, fundAllocationId, collectionId } = collect(w, ar.id);
  const state = () => [s.getReceipt(receiptId), s.getReceivable(ar.id), s.getReceivableFinancials(ar.id), s.getFinancials(), s.getSettlementSourceRevision(saleId)];
  unchanged(s, state, () => adjust(s, ar.id, -200, 'B2-TOO-LOW'));
  s.reverseCollection(collectionId, { reason: '合成折让前解除原核销' });
  adjust(s, ar.id, -200, 'B2-LOWER');
  s.confirmCollections([{ fundAllocationId, receivableId: ar.id, amount: 800 }]);
  amounts(s, ar.id, 1000, -200, 800, 800, 0);
  assert.equal(s.getReceipt(receiptId).amount, 900);
  assert.equal(s.getReceipt(receiptId).unallocatedAmount, 0);
  assert.equal(s.getReceipt(receiptId).allocations[0].uncollectedAmount, 100);
  assert.equal(s.getCollection(collectionId).status, 'reversed');
  assert.equal(s.getFinancials().actualReceipts, 900);
  assert.equal(s.getFinancials().actualPayments, 0);
  assert.equal(saleFinance(w).actualReceipts, 900);
  assert.equal(s.previewSettlement(saleId, { includedUncollected: [] }).result, 800);
  assert.equal(s.previewSettlement(saleId).result, 900);
  assert.ok(s.previewSettlement(saleId).scope.provisional);
  assert.ok(s.previewSettlement(saleId).unresolved.some(row => row.amount === 100 && /多收/.test(row.message)));
  assert.equal(s.previewSettlement(saleId).uncollectedReceipts, 100);
  const fresh = await roundTrip(s);
  assert.deepEqual(fresh.getReceipt(receiptId), s.getReceipt(receiptId));
  assert.deepEqual(fresh.getReceivableFinancials(ar.id), s.getReceivableFinancials(ar.id));
  assert.equal(fresh.previewSettlement(saleId, { includedUncollected: [] }).result, 800);
  assert.equal(fresh.previewSettlement(saleId).result, 900);
  assert.ok(fresh.previewSettlement(saleId).scope.provisional);
  assert.ok(fresh.previewSettlement(saleId).unresolved.some(row => row.amount === 100 && /多收/.test(row.message)));
});

test('B2 C11/C12: valid zero, invalid negative and zero adjustments, duplicate requests and same-source protection', () => {
  const w = world(), { s, saleId } = w;
  const ar = due(w);
  assert.equal(typeof s.appendReceivableAdjustment, 'function');
  const initialVersion = version(s.getReceivable(ar.id));
  const input = { amount: -1000, reason, operationId: 'B2-SET-ZERO', expectedVersion: initialVersion };
  s.appendReceivableAdjustment(ar.id, input);
  amounts(s, ar.id, 1000, -1000, 0, 0, 0);
  const state = () => [s.getReceivable(ar.id), s.getFinancials(), s.getSettlementSourceRevision(saleId)];
  const before = structuredClone(state());
  try { s.appendReceivableAdjustment(ar.id, input); } catch (error) { assert.ok(!(error instanceof TypeError)); }
  assert.deepEqual(state(), before, 'Retry must not apply the adjustment again or add history');
  unchanged(s, state, () => adjust(s, ar.id, -1, 'B2-BELOW-ZERO'));
  unchanged(s, state, () => adjust(s, ar.id, 0, 'B2-ZERO-ADJ'));
  unchanged(s, state, () => adjust(s, ar.id, 1, 'B2-NO-REASON', { reason: '' }));
  unchanged(s, state, () => adjust(s, ar.id, 1, 'B2-OLD-VERSION', { expectedVersion: initialVersion }));
  const duplicate = due(w, [], 'B2-DUPLICATE-AR', false);
  assert.throws(() => s.confirmReceivable(duplicate.id));
  assert.equal(s.getFinancials().receivableAmount, 0);
});
