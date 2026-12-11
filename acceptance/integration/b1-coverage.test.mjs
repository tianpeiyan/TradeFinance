import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

const date = '2026-06-20';
const currency = 'CNY';
const createSale = (s, customerId, number) => {
  const id = s.createSale({ customerId, number, date, currency, amount: 1000 }, { submit: true });
  s.approveSale(id);
  return id;
};
const shipment = (s, saleId, number, amount) => s.createShipment({
  saleId, number, date, currency, amount, description: '模拟分批交付',
});
const draftInput = (saleId, shipmentId, number) => ({
  saleId, number, date, currency, sourceType: 'shipment', shipmentIds: [shipmentId],
});
const save = (s, saleId, number) => s.saveSettlement(saleId, {
  date, number, expectedSourceRevision: s.getSettlementSourceRevision(saleId),
});

function collect(s, customerId, saleId, receivableId, number, amount) {
  const receiptId = s.createReceipt({ customerId, number, date, currency, amount });
  const fundAllocationId = s.allocateReceipt(receiptId, { saleId, amount });
  s.confirmCollections([{ fundAllocationId, receivableId, amount }]);
  return receiptId;
}

test('B1-10: delivery coverage stales only its order, preserves saved results, and clears by actual source', async () => {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'B1 分批模拟客户', type: 'customer' });
  const saleId = createSale(s, customerId, 'B1-10-SALE');
  const shipment1 = shipment(s, saleId, 'B1-10-SHIP-1', 600);
  const receivable1 = s.createReceivable(draftInput(saleId, shipment1, 'B1-10-INV-1'));
  s.confirmReceivable(receivable1);
  const receipt1 = collect(s, customerId, saleId, receivable1, 'B1-10-BANK-1', 600);
  const v1 = save(s, saleId, 'B1-10-SET-1');
  const frozen = s.getSettlement(v1);
  assert.equal(frozen.receipts, 600);
  assert.equal(frozen.result, 600);
  assert.equal(frozen.status, 'saved');
  assert.deepEqual(frozen.unresolved, []);
  assert.equal(s.getFinancials().actualReceipts, 600);

  const shipment2 = shipment(s, saleId, 'B1-10-SHIP-2', 400);
  assert.deepEqual(s.getSettlement(v1), { ...frozen, status: 'stale' });
  assert.throws(() => s.saveSettlement(saleId, {
    number: 'B1-10-STALE-SAVE', date, expectedSourceRevision: frozen.sourceRevision,
  }), /重新提取/);
  assert.deepEqual(s.getSettlementCoverage(saleId).map((item) => item.sourceId), [shipment2]);

  const input = draftInput(saleId, shipment2, 'B1-10-INV-2');
  const draft = s.createReceivable(input);
  const preview = s.previewSettlement(saleId);
  assert.deepEqual(preview.unresolved.map(({ kind, sourceId, number, currency, amount, cnyAmount }) =>
    [kind, sourceId, number, currency, amount, cnyAmount]), [
    ['shipment', shipment2, 'B1-10-SHIP-2', 'CNY', 400, 400],
    ['receivable-draft', draft, 'B1-10-INV-2', 'CNY', 400, 400],
  ]);
  assert.ok(preview.sourceIds.includes(shipment2) && preview.sourceIds.includes(draft));
  assert.equal(preview.receipts, 600);
  assert.equal(preview.result, 600);
  assert.equal(s.getFinancials().actualReceipts, 600);
  assert.equal(s.getOrderFinancials(saleId).outstandingReceivablesCny, 0);
  const interim = save(s, saleId, 'B1-10-SET-2');
  const interimSnapshot = s.getSettlement(interim);
  assert.equal(interimSnapshot.result, 600);

  s.updateReceivable(draft, { ...input, notes: '核对第二批货物' });
  assert.deepEqual(s.getSettlement(interim), { ...interimSnapshot, status: 'stale' });
  s.confirmReceivable(draft);
  assert.deepEqual(s.getSettlementCoverage(saleId), []);
  const afterConfirm = s.previewSettlement(saleId);
  assert.deepEqual(afterConfirm.unresolved.map(({ kind, sourceId, amount }) => [kind, sourceId, amount]), [
    ['receivable', draft, 400],
  ]);
  assert.equal(afterConfirm.receipts, 600);
  assert.equal(s.getFinancials().actualReceipts, 600);
  const receipt2 = collect(s, customerId, saleId, draft, 'B1-10-BANK-2', 400);
  const v3 = save(s, saleId, 'B1-10-SET-3');
  const settled = s.getSettlement(v3);
  assert.deepEqual(settled.unresolved, []);
  assert.equal(settled.result, 1000);
  assert.equal(s.getFinancials().actualReceipts, 1000);
  assert.deepEqual(settled.formalSources.map((item) => [item.sourceId, item.receivableId, item.amount]), [
    [receipt1, receivable1, 600], [receipt2, draft, 400],
  ]);
  assert.deepEqual(s.getSettlement(v1), { ...frozen, status: 'stale' });

  const restored = createSession();
  await restored.importDemoState(await s.exportDemoState());
  assert.deepEqual(restored.getSettlement(v1), { ...frozen, status: 'stale' });
  assert.deepEqual(restored.getSettlement(interim), { ...interimSnapshot, status: 'stale' });
  assert.deepEqual(restored.getSettlement(v3), settled);
  assert.deepEqual(restored.getSettlementCoverage(saleId), []);
  restored.setRole('employeeA');
  assert.throws(() => restored.getSettlementCoverage(saleId), /仅对老板/);
});

test('B1-11: whole-sale coverage survives later delivery and other orders do not stale it', () => {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'B1 全单模拟客户', type: 'customer' });
  const saleId = createSale(s, customerId, 'B1-11-SALE');
  const otherSale = createSale(s, customerId, 'B1-11-OTHER');
  const whole = s.createReceivable({
    saleId, number: 'B1-11-INV', date, currency, sourceType: 'sale',
    adjustments: [{ amount: -400, reason: '合成合同折让' }],
  });
  s.confirmReceivable(whole);
  collect(s, customerId, saleId, whole, 'B1-11-BANK', 600);
  const savedId = save(s, saleId, 'B1-11-SET');
  const saved = s.getSettlement(savedId);
  assert.equal(saved.status, 'saved');
  assert.deepEqual(saved.unresolved, []);

  s.createReceivable({ saleId: otherSale, number: 'B1-11-OTHER-DRAFT', date, currency, sourceType: 'sale' });
  assert.deepEqual(s.getSettlement(savedId), saved);
  const later = shipment(s, saleId, 'B1-11-SHIP', 400);
  assert.deepEqual(s.getSettlement(savedId), { ...saved, status: 'stale' });
  assert.deepEqual(s.getSettlementCoverage(saleId), []);
  assert.deepEqual(s.previewSettlement(saleId).unresolved, []);
  assert.equal(s.getOrderFinancials(saleId).outstandingReceivablesCny, 0);

  const duplicateDraft = s.createReceivable(draftInput(saleId, later, 'B1-11-SHIP-DRAFT'));
  const revision = s.getSettlementSourceRevision(saleId);
  assert.throws(() => s.confirmReceivable(duplicateDraft), /已有已确认结汇覆盖/);
  assert.equal(s.getSettlementSourceRevision(saleId), revision);
  assert.equal(s.getReceivable(duplicateDraft).status, 'draft');
  assert.deepEqual(s.getSettlementCoverage(saleId).map(({ kind, sourceId }) => [kind, sourceId]), [
    ['receivable-draft', duplicateDraft],
  ]);
  assert.equal(s.previewSettlement(saleId).receipts, 600);
  assert.equal(s.getFinancials().actualReceipts, 600);
});
