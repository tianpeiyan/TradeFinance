import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { demoStorageKey } from '../../src/demo-storage.mjs';

const date = '2026-06-01';
const cny = { date, currency: 'CNY', rate: 1 };
const payerName = 'B1 合成原始汇款人';
const reason = 'B1 合成认领依据：已核对交易资料';
const mockAttachment = 'Synthetic B1 water slip. CNY 2000.00.\n';

async function sourceRecords() {
  const s = createSession();
  const a = s.createCustomer({ name: 'B1 合成客户 A' });
  const b = s.createCustomer({ name: 'B1 合成客户 B' });
  const sale = s.createSale({ ...cny, customerId: a, number: 'B1-RECOVERY-SALE', amount: 1000 }, { submit: true });
  s.approveSale(sale);
  const due = s.createReceivable({ ...cny, saleId: sale, number: 'B1-RECOVERY-AR', sourceType: 'sale' });
  s.confirmReceivable(due);
  const known = s.createReceipt({ ...cny, customerId: a, payerName, amount: 1000, number: 'B1-RECOVERY-KNOWN' });
  s.allocateReceipt(known, { saleId: sale, receivableId: due, amount: 1000 });
  const unknown = s.createReceipt({ ...cny, payerName, amount: 2000, number: 'B1-RECOVERY-UNKNOWN',
    reason: '银行原文待核对', account: 'B1 合成收款账户',
    attachments: [new File([mockAttachment], 'synthetic-b1-receipt.txt', { type: 'text/plain' })] });
  const allocation = s.allocateReceipt(unknown, { saleId: sale, amount: 700 });
  return { s, a, b, sale, due, known, unknown, allocation };
}

function storedWith(raw) {
  let value = raw;
  let writes = 0;
  return {
    get writes() { return writes; },
    getItem(key) {
      assert.equal(key, demoStorageKey);
      return value;
    },
    setItem(key, next) {
      assert.equal(key, demoStorageKey);
      writes += 1;
      value = next;
    },
  };
}

test('B1-13: a claimed water slip, reversal history, attachment bytes and settlement remain usable after import', async () => {
  const { s, a, due, sale, known, unknown, allocation } = await sourceRecords();
  const preview = s.previewSettlement(sale);
  const saved = s.saveSettlement(sale, { includedUncollected: [], number: 'B1-RECOVERY-SET', date, expectedSourceRevision: preview.sourceRevision });
  const [prior] = s.listCollections(due);
  s.reverseCollection(prior.id, { reason: '合成撤销归集记录' });
  s.reverseReceiptAllocation(s.getReceipt(known).allocations[0].id, { reason: '合成撤销订单归属' });
  s.claimReceipt(unknown, { customerId: a, reason });
  s.confirmCollections([{ fundAllocationId: allocation, receivableId: due, amount: 700 }]);
  const bundle = await s.exportDemoState();
  const restored = createSession();
  await restored.importDemoState(JSON.parse(JSON.stringify(bundle)));
  const receipt = restored.getReceipt(unknown);
  assert.equal(receipt.customerId, a);
  assert.equal(receipt.payerName, payerName);
  assert.equal(receipt.claim.reason, reason);
  assert.equal(receipt.attachments[0].name, 'synthetic-b1-receipt.txt');
  assert.equal(await receipt.attachments[0].text(), mockAttachment);
  assert.equal(restored.getCollection(prior.id).status, 'reversed');
  assert.equal(restored.getReceipt(known).allocations[0].status, 'reversed');
  assert.equal(restored.getSettlement(saved).result, 1000);
  assert.equal(restored.getSettlement(saved).status, 'stale');
  assert.equal(restored.getReceivableFinancials(due).outstandingAmount, 300);
  restored.allocateReceipt(unknown, { saleId: sale, receivableId: due, amount: 300 });
  assert.equal(restored.getReceivableFinancials(due).outstandingAmount, 0);
  assert.equal(restored.getFinancials().actualReceipts, 3000);
});

test('B1-16: manual and automatic recovery accept legal old identities and retain original invalid backups', async () => {
  const { s, a, b, due, known, unknown } = await sourceRecords();
  const legacy = await s.exportDemoState();
  for (const water of legacy.state.tables.receipts) {
    delete water.claim;
    for (const share of water.allocations) delete share.customerId;
  }
  const validRaw = JSON.stringify(legacy);
  const manual = createSession();
  await manual.importDemoState(JSON.parse(validRaw));
  const automatic = createSession({ storage: storedWith(validRaw) });
  for (const restored of [manual, automatic]) {
    assert.equal(restored.getReceipt(known).customerId, a);
    assert.equal(restored.getReceipt(unknown).customerId, '');
    assert.equal(restored.getReceipt(known).claim, undefined);
    assert.equal(restored.getReceipt(unknown).claim, undefined);
    assert.equal(restored.getReceivableFinancials(due).receivedAmount, 1000);
    assert.equal(restored.getFinancials().actualReceipts, 3000);
  }
  assert.equal(automatic.demoSaveStatus.phase, 'saved');
  assert.equal(automatic.getRejectedDemoBackup(), null);

  for (const invalid of [
    (bundle) => {
      const water = bundle.state.tables.receipts.find((row) => row.id === known);
      water.customerId = '';
      water.reason = '旧版登记，客户待确认';
    },
    (bundle) => { bundle.state.tables.receipts.find((row) => row.id === known).customerId = b; },
    (bundle) => { bundle.state.tables.receivables.find((row) => row.id === due).customerId = b; },
  ]) {
    const invalidBackup = JSON.parse(validRaw);
    invalid(invalidBackup);
    const raw = JSON.stringify(invalidBackup, null, 2) + '\n';
    const prior = await manual.exportDemoState();
    await assert.rejects(manual.importDemoState(JSON.parse(raw)), /客户|认领/);
    assert.deepEqual((await manual.exportDemoState()).state, prior.state);
    const storage = storedWith(raw);
    const failed = createSession({ storage });
    assert.equal(failed.demoSaveStatus.phase, 'recovery-failed');
    assert.match(failed.demoSaveStatus.detail, /客户|认领/);
    assert.equal(failed.getRejectedDemoBackup(), raw);
    assert.deepEqual(failed.listSales(), []);
    failed.createCustomer({ name: 'B1 合成恢复待办' });
    failed.retryDemoSave();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(storage.writes, 0);
    assert.equal(storage.getItem(demoStorageKey), raw);
    failed.setRole('employeeA');
    assert.throws(() => failed.getRejectedDemoBackup(), /老板/);
  }
});
