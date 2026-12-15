import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { demoStorageKey } from '../../src/demo-storage.mjs';

const date = '2026-06-20';
const reason = 'B2 合成业务更正依据';
const cny = { date, currency: 'CNY' };

function fixture(contractAmount = 2000) {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'B2 恢复验收合成客户' });
  const saleId = s.createSale({ ...cny, customerId, number: 'B2-RECOVERY-SALE', amount: contractAmount }, { submit: true });
  s.approveSale(saleId);

  const ship = (number, amount, attachments = []) => s.createShipment({
    ...cny, saleId, number, amount, description: '合成出运', attachments,
  });
  const input = (number, shipmentId) => ({
    ...cny, saleId, number, sourceType: 'shipment', shipmentIds: [shipmentId],
  });
  const first = ship('B2-RECOVERY-SHIP-1', 1000);
  const receivableId = s.createReceivable(input('B2-RECOVERY-AR-1', first));
  s.confirmReceivable(receivableId);
  const receiptId = s.createReceipt({ ...cny, customerId, number: 'B2-RECOVERY-RECEIPT', amount: 900 });
  const fundAllocationId = s.allocateReceipt(receiptId, { saleId, amount: 900 });
  const collect = (session, amount) => session.confirmCollections([{ fundAllocationId, receivableId, amount }])[0];
  const initialCollection = collect(s, 900);
  const adjust = (session, amount, operationId, extra = {}) => session.appendReceivableAdjustment(receivableId, {
    amount, reason, operationId, expectedVersion: session.getReceivable(receivableId).version, ...extra,
  });
  return { s, saleId, ship, input, receiptId, receivableId, initialCollection, collect, adjust };
}

function memoryStorage(raw) {
  let backup = raw;
  return {
    getItem(key) {
      assert.equal(key, demoStorageKey);
      return backup;
    },
    setItem(key, value) {
      assert.equal(key, demoStorageKey);
      backup = value;
    },
  };
}

function proof(name, contents) {
  return new File([contents], name, { type: 'text/plain', lastModified: 1781913600000 });
}

async function fileContents(files) {
  return Promise.all(files.map(async (file) => [file.name, await file.text()]));
}

test('B2 C15: draft review, immutable attachments, corrections and cash history survive import and startup', async () => {
  const { s, saleId, ship, input, receiptId, receivableId, initialCollection, collect, adjust } = fixture(11000);
  const v1 = s.saveSettlement(saleId, { date, number: 'B2-RECOVERY-SET-1',
    expectedSourceRevision: s.getSettlementSourceRevision(saleId),
  });
  const frozen = s.getSettlement(v1);
  const original = proof('synthetic-original-shipment.txt', 'Original synthetic shipment 10000.');
  const corrected = proof('synthetic-correct-shipment.txt', 'Correct synthetic shipment 1000.');
  const allowance = proof('synthetic-adjustment.txt', 'Synthetic allowance -200.');
  const shipmentId = ship('B2-RECOVERY-WRONG', 10000, [original]);
  const draftInput = input('B2-RECOVERY-DRAFT', shipmentId);
  const draftId = s.createReceivable(draftInput);
  const beforeCorrection = s.getShipment(shipmentId);
  const beforeRevision = s.getSettlementSourceRevision(saleId);
  assert.throws(() => s.updateShipment(shipmentId, {
    changes: { amount: 1000, attachments: [{}] }, reason, expectedVersion: beforeCorrection.version,
  }), /附件/);
  assert.deepEqual(s.getShipment(shipmentId), beforeCorrection);
  assert.equal(s.getSettlementSourceRevision(saleId), beforeRevision);
  s.updateShipment(shipmentId, {
    changes: { amount: 1000, attachments: [corrected] }, reason, expectedVersion: s.getShipment(shipmentId).version,
  });
  s.reverseCollection(initialCollection, { reason: '合成核销撤销后重新分配' });
  const adjustmentId = adjust(s, -200, 'B2-RECOVERY-ADJUST', { attachments: [allowance] });
  const replacement = collect(s, 800);
  const raw = JSON.stringify(await s.exportDemoState());

  const manual = createSession();
  await manual.importDemoState(JSON.parse(raw));
  const startup = createSession({ storage: memoryStorage(raw) });
  assert.equal(startup.demoSaveStatus.phase, 'saved');
  for (const session of [manual, startup]) {
    assert.equal(session.getReceivable(draftId).sourceAmount, 10000);
    assert.throws(() => session.confirmReceivable(draftId), /来源|核对/);
    const shipment = session.getShipment(shipmentId);
    assert.equal(shipment.amount, 1000);
    assert.deepEqual(await fileContents(shipment.attachments), [
      [original.name, await original.text()], [corrected.name, await corrected.text()],
    ]);
    assert.equal(shipment.history.length, 1);
    assert.deepEqual(await fileContents(shipment.history[0].before.attachments), [[original.name, await original.text()]]);
    assert.deepEqual(await fileContents(shipment.history[0].after.attachments), await fileContents(shipment.attachments));
    const [adjustment] = session.getReceivable(receivableId).postConfirmationAdjustments;
    assert.equal(adjustment.id, adjustmentId);
    assert.deepEqual(await fileContents(adjustment.attachments), [[allowance.name, await allowance.text()]]);
    assert.deepEqual(session.getSettlement(v1), { ...frozen, status: 'stale' });
    assert.equal(session.getCollection(initialCollection).status, 'reversed');
    assert.equal(session.getCollection(replacement).amount, 800);
    assert.equal(session.getReceipt(receiptId).allocations[0].uncollectedAmount, 100);
    assert.equal(session.getFinancials().actualReceipts, 900);

    session.updateReceivable(draftId, draftInput);
    session.confirmReceivable(draftId);
    assert.equal(session.getReceivable(draftId).amount, 1000);
    assert.notEqual(adjust(session, 50, 'B2-RECOVERY-NEXT-ADJUST'), adjustmentId);
    assert.notEqual(collect(session, 50), replacement);
    assert.equal(session.getReceivableFinancials(receivableId).outstandingAmount, 0);
    assert.equal(session.getReceipt(receiptId).allocations[0].uncollectedAmount, 50);
    assert.equal(session.getFinancials().actualReceipts, 900);

    const next = createSession();
    await next.importDemoState(await session.exportDemoState());
    assert.deepEqual(next.getReceivable(draftId).sourceHistory, session.getReceivable(draftId).sourceHistory);
    assert.equal(next.getReceivable(draftId).sourceHistory[0].before[0].amount, 10000);
    assert.equal(next.getReceivable(draftId).sourceHistory[0].after[0].amount, 1000);
    assert.equal(next.getReceipt(receiptId).allocations[0].uncollectedAmount, 50);
  }
});

test('B2 C16: illegal archives preserve the current session and the original unreadable local backup', async () => {
  const { s, ship, receivableId, adjust } = fixture();
  const alternate = ship('B2-RECOVERY-VOID', 1000);
  s.voidShipment(alternate, { reason, expectedVersion: s.getShipment(alternate).version });
  adjust(s, -100, 'B2-RECOVERY-ALLOWANCE');
  const backup = await s.exportDemoState();
  assert.equal(s.getReceivableFinancials(receivableId).outstandingAmount, 0);
  const getReceivable = (bundle) => bundle.state.tables.receivables.find((row) => row.id === receivableId);

  const invalid = [
    [(bundle) => {
      getReceivable(bundle).postConfirmationAdjustments[0].amountCents = '-100001';
    }, /有效应收.*负/],
    [(bundle) => {
      getReceivable(bundle).postConfirmationAdjustments[0].amountCents = '-20000';
    }, /有效核销超过/],
    [(bundle) => {
      const receivable = getReceivable(bundle);
      const voided = bundle.state.tables.shipments.find((row) => row.id === alternate);
      receivable.shipmentIds = [alternate];
      Object.assign(receivable.sources[0], { id: alternate, number: voided.number, version: 1 });
    }, /确认应收引用了已作废/],
    [(bundle) => {
      getReceivable(bundle).postConfirmationAdjustments[0].reversesAdjustmentId = 'ar-adjustment-999999';
    }, /更正引用无效/],
  ];
  for (const [damage, message] of invalid) {
    const bundle = structuredClone(backup);
    damage(bundle);
    await assert.rejects(s.importDemoState(bundle), message);
    assert.deepEqual((await s.exportDemoState()).state, backup.state);

    const raw = JSON.stringify(bundle, null, 2);
    const storage = memoryStorage(raw);
    const failed = createSession({ storage });
    assert.equal(failed.demoSaveStatus.phase, 'recovery-failed');
    assert.match(failed.demoSaveStatus.detail, message);
    assert.equal(failed.getRejectedDemoBackup(), raw);
    assert.equal(storage.getItem(demoStorageKey), raw);
    await failed.importDemoState(backup);
    assert.equal(failed.getReceivableFinancials(receivableId).outstandingAmount, 0);
  }
});

test('B2 C13/C15: moving an unreferenced shipment preserves the prior order settlement source after recovery', async () => {
  const { s, saleId, ship } = fixture(2200);
  const customerId = s.createCustomer({ name: 'B2 合成改归客户' });
  const otherSaleId = s.createSale({ ...cny, customerId, number: 'B2-RECOVERY-OTHER-SALE', amount: 2000 }, { submit: true });
  s.approveSale(otherSaleId);
  const shipmentId = ship('B2-RECOVERY-MOVED-SHIP', 1200);
  const save = (id, number) => s.saveSettlement(id, { date, number,
    expectedSourceRevision: s.getSettlementSourceRevision(id),
  });
  const oldVersion = save(saleId, 'B2-RECOVERY-MOVE-SET-1');
  const otherVersion = save(otherSaleId, 'B2-RECOVERY-MOVE-SET-2');
  const oldSnapshot = s.getSettlement(oldVersion);
  assert.equal(oldSnapshot.unresolved.find((row) => row.sourceId === shipmentId).amount, 1200);
  s.updateShipment(shipmentId, {
    changes: { saleId: otherSaleId, amount: 1000 }, reason, expectedVersion: s.getShipment(shipmentId).version,
  });
  assert.equal(s.getOrderFinancials(saleId).shippedAmount, 1000);
  assert.equal(s.getOrderFinancials(otherSaleId).shippedAmount, 1000);
  assert.equal(s.getShipment(shipmentId).customerId, customerId);
  assert.equal(s.getSettlement(otherVersion).status, 'stale');
  const restored = createSession();
  await restored.importDemoState(await s.exportDemoState());
  assert.deepEqual(restored.getSettlement(oldVersion), { ...oldSnapshot, status: 'stale' });
  assert.equal(restored.getShipment(shipmentId).saleId, otherSaleId);
  assert.equal(restored.getShipment(shipmentId).history[0].before.saleId, saleId);
});
