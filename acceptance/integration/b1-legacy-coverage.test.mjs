import { assertV2FactsPreserved } from '../fixtures/r2-migration-contract.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { demoStorageKey } from '../../src/demo-storage.mjs';

// The fixture is the direct export of public API operations on main@22150c4:
// settle a fully collected first batch, add another shipment and draft, then export.
// It also contains an unrelated order and a delivery covered by a whole-sale receivable.
const archiveText = readFileSync(new URL('../fixtures/b1-legacy-coverage.json', import.meta.url), 'utf8');
const archive = JSON.parse(archiveText);
const version = (number) => archive.state.tables.settlements.find((row) => row.number === number);
const v1 = version('LEG-SET-1');
const unrelated = version('LEG-OTHER-SET');
const whole = version('LEG-WHOLE-SET');
const pendingDelivery = [
  ['shipment', 'LEG-SHIP-2', 400, 400, 'CNY'],
  ['receivable-draft', 'LEG-INV-2', 400, 400, 'CNY'],
];

function coverageRows(rows) {
  return rows.map(({ kind, number, amount, cnyAmount, currency }) => [kind, number, amount, cnyAmount, currency]);
}

const restore = {
  async 'manual import'(text) {
    const session = createSession();
    assert.equal((await session.importDemoState(JSON.parse(text))).restored, true);
    return session;
  },
  'startup recovery'(text) {
    const values = new Map([[demoStorageKey, text]]);
    const session = createSession({ storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    } });
    assert.equal(session.demoSaveStatus.phase, 'saved');
    return session;
  },
};

for (const [entry, reopen] of Object.entries(restore)) {
  test('B1 R1: ' + entry + ' reveals legacy delivery pending review and preserves both settlement histories', async () => {
    let session = await reopen(archiveText);
    assert.equal(session.getSettlement(v1.id).status, 'stale');
    assert.equal(session.getSettlement(v1.id).result, 600);
    assert.equal(session.getSettlement(v1.id).receipts, 600);
    assert.equal(session.getSettlement(v1.id).sourceRevision, v1.sourceRevision);
    assert.equal(session.getSettlementSourceRevision(v1.saleId), v1.sourceRevision);
    assert.deepEqual(session.getSettlement(v1.id).unresolved, []);
    assert.deepEqual(coverageRows(session.getSettlementCoverage(v1.saleId)), pendingDelivery);
    assertV2FactsPreserved((await session.exportDemoState()).state, expectedV2(archive.state));
    assert.equal(session.getFinancials().actualReceipts, 600);
    assert.equal(session.getOrderFinancials(v1.saleId).outstandingReceivablesCny, 0);

    assert.equal(session.getSettlement(unrelated.id).status, 'saved');
    assert.equal(session.getSettlement(whole.id).status, 'saved');
    assert.equal(session.getOrderFinancials(whole.saleId).shippedAmount, 400);
    assert.equal(session.getOrderFinancials(whole.saleId).outstandingReceivablesCny, 0);
    assert.deepEqual(session.getSettlementCoverage(whole.saleId), []);
    assert.deepEqual(session.previewSettlement(whole.saleId).unresolved, []);

    const preview = session.previewSettlement(v1.saleId);
    assert.equal(preview.result, 600);
    assert.deepEqual(coverageRows(preview.unresolved), pendingDelivery);
    const v2 = session.saveSettlement(v1.saleId, {
      number: 'LEG-SET-2', date: '2026-06-20', expectedSourceRevision: preview.sourceRevision,
    });
    const reviewed = session.getSettlement(v2);
    assert.equal(reviewed.status, 'saved');
    assert.equal(reviewed.result, 600);
    assert.deepEqual(coverageRows(reviewed.unresolved), pendingDelivery);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const exported = await session.exportDemoState();
      assert.deepEqual(exported.state.tables.settlements.find((row) => row.id === v1.id), v1);
      session = await reopen(JSON.stringify(exported));
      assert.deepEqual(session.getSettlement(v2), reviewed);
      assert.equal(session.getSettlement(v1.id).status, 'stale');
      assert.equal(session.getSettlement(unrelated.id).status, 'saved');
      assert.equal(session.getSettlement(whole.id).status, 'saved');
      assert.equal(session.getFinancials().actualReceipts, 600);
    }
  });
}

function expectedV2(state) {
  const copy = structuredClone(state);
  for (const row of copy.tables.customers) Object.assign(row, { accountName: '', accountNumber: '', bankName: '' });
  for (const row of copy.tables.applications) Object.assign(row, {
    payeeName: '', nameMissingInV1: true, payeeAccountName: '', paymentMethod: '',
  });
  for (const row of copy.tables.payments) Object.assign(row, {
    payeeAccountName: '', payeeBank: '', payeeAccount: '', paymentMethod: '', methodMissingInV1: true,
  });
  return copy;
}
