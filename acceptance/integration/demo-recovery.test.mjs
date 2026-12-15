import archiveContract from '../fixtures/archive-contract.cjs';
const { CURRENT_BACKUP_VERSION } = archiveContract;
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// D6 independent acceptance through the UI's actual business session.
// The archive envelope is public; its internal state layout is deliberately
// not assumed. A JSON round trip is required, including real File contents.
// Existing acceptance, fixtures, business calculations and CI are unchanged.
const fixture = JSON.parse(readFileSync(new URL('../fixtures/finance.json', import.meta.url), 'utf8'));
const date = '2026-06-01';
const sorted = (rows) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
const cents = (amount) => Math.round(amount * 100);

async function expectAmounts(value, expected) {
  const actual = await value;
  for (const [key, amount] of Object.entries(expected)) assert.equal(actual[key], amount, key);
  return actual;
}

async function comparable(value) {
  if (value && typeof value.arrayBuffer === 'function' && typeof value.size === 'number') {
    // Downloadable content must survive; regenerated demo Files need not keep
    // an implementation-specific object identity or file creation timestamp.
    return { attachmentName: value.name, type: value.type, size: value.size,
      bytes: [...new Uint8Array(await value.arrayBuffer())] };
  }
  if (Array.isArray(value)) return Promise.all(value.map(comparable));
  if (value && typeof value === 'object') {
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await comparable(item)])));
  }
  return value;
}

async function snapshot(s) {
  const sales = sorted(await s.listSales());
  const receivables = sorted(await s.listReceivables());
  return comparable({
    customers: sorted(await s.listCustomers()), sales,
    purchases: sorted(await s.listPurchases()), applications: sorted(await s.listPaymentApplications()),
    payments: sorted(await s.listActualPayments()), receipts: sorted(await s.listReceipts()),
    shipments: sorted(await s.listShipments()), receivables, taxes: sorted(await s.listTaxReceipts()),
    financials: await s.getFinancials(),
    orders: await Promise.all(sales.map(async ({ id }) => ({ id, financials: await s.getOrderFinancials(id),
      sourceRevision: await s.getSettlementSourceRevision(id), settlements: sorted(await s.listSettlements(id)) }))),
    receivableDetails: await Promise.all(receivables.map(async ({ id }) => ({ id,
      financials: await s.getReceivableFinancials(id), collections: sorted(await s.listCollections(id)) }))),
  });
}

function checkEnvelope(bundle) {
  assert.equal(bundle.kind, 'trade-finance-demo');
  assert.equal(bundle.schemaVersion, CURRENT_BACKUP_VERSION);
  assert.match(bundle.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(Number.isFinite(Date.parse(bundle.exportedAt)));
  assert.ok(bundle.state && typeof bundle.state === 'object' && !Array.isArray(bundle.state));
  const serialized = JSON.stringify(bundle);
  const decoded = JSON.parse(serialized);
  assert.deepEqual(decoded, bundle, 'Exports must contain ordinary JSON data, not BigInt, Map, File or undefined values.');
  return decoded;
}

function scenario(scenarioId, stage) {
  return { scenarioId, stage, fixtureVersion: 1 };
}

async function importRoundTrip(from, to) {
  const bundle = checkEnvelope(await from.exportDemoState());
  const result = await to.importDemoState(bundle);
  assert.equal(result.restored, true);
  assert.deepEqual(result.scenario, bundle.scenario);
  return bundle;
}

async function rejectUnchanged(s, operation) {
  const before = await snapshot(s);
  const metadata = (await s.exportDemoState()).scenario;
  await assert.rejects(operation);
  assert.deepEqual(await snapshot(s), before);
  assert.deepEqual((await s.exportDemoState()).scenario, metadata);
}

function recordedIds(value, result = new Set()) {
  if (!value || typeof value !== 'object') return result;
  if (typeof value.id === 'string') result.add(value.id);
  for (const child of Object.values(value)) recordedIds(child, result);
  return result;
}

function changeOneLeaf(object) {
  for (const [key, value] of Object.entries(object)) {
    if (value && typeof value === 'object') {
      if (changeOneLeaf(value)) return true;
    } else {
      object[key] = '__edited_export_only__';
      return true;
    }
  }
  return false;
}

function attemptMutation(change) {
  try { change(); } catch (error) { assert.ok(error instanceof TypeError); }
}

async function simpleOrder(s, number, amount = 100, currency = 'CNY', rate = 1, attachments = []) {
  const customerId = await s.createCustomer({ name: 'D6合成客户', code: number + '-C', type: 'customer' });
  const supplierId = await s.createCustomer({ name: 'D6合成供应商', code: number + '-S', type: 'supplier' });
  const saleId = await s.createSale({ customerId, number, date, amount, currency, rate, attachments }, { submit: true });
  await s.approveSale(saleId);
  return { customerId, supplierId, saleId };
}

async function approvedDirect(s, supplierId, saleId, number, amount, currency = 'CNY', rate = 1) {
  const id = await s.createPaymentApplication({ payeeId: supplierId, number, date, currency, rate,
    purpose: 'D6合成售后费用', lines: [{ type: 'direct', saleId, amount }] }, { submit: true });
  await s.approvePaymentApplication(id);
  return id;
}

test('D6: complete A history survives JSON recovery and can continue with new IDs and settlement versions', async () => {
  for (const stage of ['stale', 'updated']) {
    const original = await createSession();
    const manifest = await original.loadTeachingScenario({ scenarioId: 'A', stage });
    const saleId = manifest.saleIds[0];
    assert.equal((await original.getSale(saleId)).number, 'DEMO-D6-A');
    const originalView = await snapshot(original);
    const originalVersions = await original.listSettlements(saleId);
    const count = stage === 'stale' ? 1 : 2;
    assert.equal(originalVersions.length, count);
    assert.equal(originalVersions.find(item => item.version === 1).number, 'DEMO-D6-A-SET-1');
    assert.equal(originalVersions.find(item => item.version === 1).result, fixture.A.savedResult);
    assert.equal(originalVersions.find(item => item.version === 1).status, 'stale');
    if (stage === 'updated') {
      assert.equal(originalVersions.find(item => item.version === 2).number, 'DEMO-D6-A-SET-2');
      assert.equal(originalVersions.find(item => item.version === 2).result, fixture.A.updatedResult);
      assert.equal(originalVersions.find(item => item.version === 2).status, 'saved');
    }
    const exported = await original.exportDemoState();
    const archive = checkEnvelope(exported);
    assert.deepEqual(archive.scenario, scenario('A', stage));
    attemptMutation(() => changeOneLeaf(exported.state));
    attemptMutation(() => { exported.scenario.stage = 'edited'; });
    assert.deepEqual(await snapshot(original), originalView);
    assert.deepEqual(checkEnvelope(await original.exportDemoState()).state, archive.state);
    assert.deepEqual((await original.exportDemoState()).scenario, scenario('A', stage));

    const restored = await createSession();
    const imported = await restored.importDemoState(archive);
    assert.equal(imported.restored, true);
    assert.deepEqual(imported.scenario, scenario('A', stage));
    assert.deepEqual(await snapshot(restored), originalView,
      'IDs, dates, approval history, links, source revisions and saved amounts must survive without replaying actions.');
    attemptMutation(() => changeOneLeaf(archive.state));
    assert.deepEqual(await snapshot(restored), originalView, 'The imported object must not remain live application state.');

    const beforeIds = recordedIds(originalView);
    const newCustomer = await restored.createCustomer({ name: '恢复后新增客户', code: 'D6-CONTINUED-' + stage, type: 'customer' });
    assert.ok(!beforeIds.has(newCustomer), 'The first new record after restoring into an empty session must not reuse an old ID.');
    const supplier = (await restored.listCustomers()).find(item => item.type === 'supplier');
    assert.ok(supplier);
    const app = await approvedDirect(restored, supplier.id, saleId, 'DEMO-D6-CONTINUE-' + stage, 500);
    const payment = await restored.recordPayment(app, { paymentMethod: '银行转账', date: '2026-09-01', amount: 500, currency: 'CNY', rate: 1 });
    const share = (await restored.getActualPayment(payment)).allocations[0];
    const receivable = (await restored.listReceivables()).find(item => item.saleId === saleId && item.status === 'confirmed');
    assert.equal(receivable.number, 'DEMO-D6-A-RECEIVABLE');
    const [collection] = await restored.confirmCollections([{ fundAllocationId: share.id, receivableId: receivable.id, amount: 500 }]);
    await expectAmounts(restored.getOrderFinancials(saleId), { actualPayments: 71500, currentCashDifference: 32500 });
    const preview = await restored.previewSettlement(saleId);
    const settlement = await restored.saveSettlement(saleId, { number: 'DEMO-D6-CONTINUED-SET-' + stage,
      date: '2026-09-01', expectedSourceRevision: preview.sourceRevision });
    assert.equal((await restored.getSettlement(settlement)).version, count + 1);
    assert.equal((await restored.getSettlement(settlement)).result, 32500);
    for (const id of [app, payment, share.id, collection, settlement]) {
      assert.ok(!beforeIds.has(id), 'A restored ID counter must not overwrite a prior record: ' + id);
    }
    for (const old of originalVersions) {
      const current = await restored.getSettlement(old.id);
      assert.equal(current.result, old.result);
      assert.equal(current.savedAt, old.savedAt);
      assert.deepEqual(current.sourceIds, old.sourceIds);
      assert.deepEqual(current.options, old.options);
      assert.equal(current.status, 'stale');
    }
    assert.deepEqual(await snapshot(original), originalView, 'Two sessions must not share recovered objects.');
  }
});

test('D6: invalid archive envelopes and unsupported versions reject atomically; valid imports replace rather than append', async () => {
  const s = await createSession();
  await s.loadTeachingScenario({ scenarioId: 'A', stage: 'updated' });
  const bundle = checkEnvelope(await s.exportDemoState());
  const invalid = [
    null, [], {}, 'not an archive object',
    { ...bundle, kind: 'another-application' },
    { ...bundle, schemaVersion: 0 },
    { ...bundle, schemaVersion: 999 },
    { ...bundle, state: null },
    { ...bundle, state: [] },
    { ...bundle, state: 'missing business state' },
    { ...bundle, state: {} },
  ];
  for (const item of invalid) await rejectUnchanged(s, async () => s.importDemoState(item));
  const before = await snapshot(s);
  await simpleOrder(s, 'DEMO-D6-REPLACE-ME');
  assert.ok((await s.listSales()).some(item => item.number === 'DEMO-D6-REPLACE-ME'));
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await s.importDemoState(JSON.parse(JSON.stringify(bundle)));
    assert.equal(result.restored, true);
    assert.deepEqual(await snapshot(s), before);
    assert.deepEqual(result.scenario, scenario('A', 'updated'));
  }
});

function counts(view) {
  return {
    customers: view.customers.length, sales: view.sales.length, purchases: view.purchases.length,
    applications: view.applications.length, payments: view.payments.length, receipts: view.receipts.length,
    shipments: view.shipments.length, receivables: view.receivables.length, taxes: view.taxes.length,
    receiptAllocations: view.receipts.reduce((sum, item) => sum + item.allocations.length, 0),
    paymentAllocations: view.payments.reduce((sum, item) => sum + item.allocations.length, 0),
    collections: view.receivableDetails.reduce((sum, item) => sum + item.collections.length, 0),
    settlements: view.orders.reduce((sum, item) => sum + item.settlements.length, 0),
  };
}

async function checkStage(s, manifest, scenarioId, stage) {
  assert.equal(manifest.scenarioId, scenarioId);
  assert.equal(manifest.stage, stage);
  assert.equal(manifest.fixtureVersion, 1);
  for (const key of ['saleIds', 'receiptIds', 'settlementIds']) {
    assert.ok(Array.isArray(manifest[key]));
    assert.equal(new Set(manifest[key]).size, manifest[key].length);
  }
  assert.deepEqual((await s.exportDemoState()).scenario, scenario(scenarioId, stage));
  for (const id of manifest.receiptIds) assert.equal((await s.getReceipt(id)).id, id);
  for (const id of manifest.settlementIds) assert.equal((await s.getSettlement(id)).id, id);
  if (scenarioId === 'A') {
    assert.equal(manifest.saleIds.length, 1);
    const saleId = manifest.saleIds[0];
    const sale = await s.getSale(saleId);
    assert.equal(sale.number, 'DEMO-D6-A');
    assert.equal(sale.amount, fixture.A.contract);
    const early = ['prepayment', 'receivable_ready'].includes(stage);
    const later = ['stale', 'updated'].includes(stage);
    const paid = early ? 30000 : later ? 71000 : 69000;
    const income = early ? 30000 : 98000;
    const tax = early ? 0 : fixture.A.actualRefund;
    const result = early ? 0 : later ? fixture.A.updatedResult : fixture.A.savedResult;
    await expectAmounts(s.getFinancials(), { actualReceipts: income, actualPayments: paid,
      actualTaxReceipts: tax, netCash: result });
    await expectAmounts(s.getOrderFinancials(saleId), { payableGoods: 60000,
      actualReceipts: income, actualGoodsPayments: early ? 30000 : fixture.A.goodsPaid,
      actualDirectExpenses: early ? 0 : later ? 11000 : 9000,
      actualTaxReceipts: tax, currentCashDifference: result,
      formalReceipts: early ? 0 : 98000, formalPayments: early ? 0 : paid,
      uncollectedReceipts: early ? 30000 : 0, uncollectedPayments: early ? 30000 : 0,
      receivableAmount: stage === 'prepayment' ? 0 : fixture.A.receivable,
    });
    const purchases = (await s.listPurchases()).filter(item => item.saleId === saleId).sort((a, b) => b.amount - a.amount);
    assert.deepEqual(purchases.map(item => item.amount), fixture.A.procurements);
    assert.deepEqual(purchases.map(item => item.unpaidAmount), early ? [20000, 10000] : [0, 0]);
    const receivables = await s.listReceivables();
    if (stage === 'prepayment') {
      assert.equal(receivables.length, 0);
      assert.equal((await s.listShipments()).length, 0);
    } else {
      const receivable = receivables.find(item => item.saleId === saleId && item.status === 'confirmed');
      assert.ok(receivable);
      assert.equal(receivable.number, 'DEMO-D6-A-RECEIVABLE');
      await expectAmounts(s.getReceivableFinancials(receivable.id), { receivableAmount: 98000,
        receivedAmount: early ? 0 : 98000, outstandingAmount: early ? 98000 : 0 });
    }
    const versions = await s.listSettlements(saleId);
    assert.equal(versions.length, early ? 0 : stage === 'updated' ? 2 : 1);
    assert.equal(manifest.settlementIds.length, versions.length);
    if (!early) {
      const first = versions.find(item => item.version === 1);
      assert.equal(first.number, 'DEMO-D6-A-SET-1');
      assert.equal(first.result, fixture.A.savedResult);
      assert.equal(first.status, later ? 'stale' : 'saved');
      assert.equal(first.actualRefund, 6000);
      assert.equal(first.theoreticalRefund, undefined);
      if (stage === 'updated') {
        const second = versions.find(item => item.version === 2);
        assert.equal(second.number, 'DEMO-D6-A-SET-2');
        assert.equal(second.result, fixture.A.updatedResult);
        assert.equal(second.status, 'saved');
      }
    }
  } else if (scenarioId === 'B') {
    assert.equal(manifest.saleIds.length, 2);
    assert.deepEqual(await Promise.all(manifest.saleIds.map(async id => (await s.getSale(id)).number)), ['DEMO-D6-B', 'DEMO-D6-C']);
    assert.equal(manifest.receiptIds.length, 1);
    const receipt = await s.getReceipt(manifest.receiptIds[0]);
    assert.equal(receipt.number, 'DEMO-D6-BC-RECEIPT');
    assert.equal(receipt.amount, fixture.B.receipt);
    assert.equal(receipt.unallocatedAmount, fixture.B.unallocated);
    await expectAmounts(s.getFinancials(), { actualReceipts: 100000, actualPayments: fixture.B.companyPaid,
      indirectExpenses: fixture.B.indirectPaid, unallocatedReceipts: 20000, netCash: 49000 });
    for (let index = 0; index < 2; index++) await expectAmounts(s.getOrderFinancials(manifest.saleIds[index]), {
      actualReceipts: fixture.B.allocations[index], formalReceipts: fixture.B.allocations[index],
      actualGoodsPayments: fixture.B.details[index], actualPayments: fixture.B.details[index],
    });
  } else {
    assert.equal(manifest.saleIds.length, 1);
    assert.equal((await s.getSale(manifest.saleIds[0])).number, 'DEMO-D6-FX');
    const receivable = (await s.listReceivables()).find(item => item.number === 'DEMO-D6-FX-RECEIVABLE');
    assert.ok(receivable);
    await expectAmounts(s.getReceivableFinancials(receivable.id), { currency: 'USD', receivableAmount: fixture.FX.receivableUSD,
      receivedAmount: 10000, outstandingAmount: fixture.FX.outstandingUSD, receivedCnyAmount: fixture.FX.receiptsCNY,
      receivableCnyAmount: fixture.FX.receivableCNY, exchangeDifferenceCny: 1200 });
    await expectAmounts(s.getFinancials(), { actualReceipts: fixture.FX.receiptsCNY, actualPayments: 0,
      actualTaxReceipts: 0, netCash: fixture.FX.receiptsCNY });
  }
}

test('D6: all seven teaching checkpoints have independent fixed amounts and repeated loading never adds transactions', async () => {
  const s = await createSession();
  const expected = [
    { scenarioId: 'A', defaultStage: 'settled', stages: ['prepayment', 'receivable_ready', 'settled', 'stale', 'updated'] },
    { scenarioId: 'B', defaultStage: 'ready', stages: ['ready'] },
    { scenarioId: 'FX', defaultStage: 'settled', stages: ['settled'] },
  ];
  const catalog = await s.listTeachingScenarios();
  assert.equal(catalog.length, 3);
  for (const item of expected) {
    const entry = catalog.find(candidate => candidate.scenarioId === item.scenarioId);
    assert.ok(entry);
    assert.ok(typeof entry.title === 'string' && entry.title.trim());
    assert.equal(entry.fixtureVersion, 1);
    assert.equal(entry.defaultStage, item.defaultStage);
    assert.deepEqual(new Set(entry.stages.map(candidate => candidate.stage)), new Set(item.stages));
    for (const checkpoint of entry.stages) assert.ok(typeof checkpoint.title === 'string' && checkpoint.title.trim());
    for (const stage of item.stages) {
      const first = await s.loadTeachingScenario({ scenarioId: item.scenarioId, stage });
      await checkStage(s, first, item.scenarioId, stage);
      const firstView = await snapshot(s);
      const repeated = await s.loadTeachingScenario({ scenarioId: item.scenarioId, stage });
      await checkStage(s, repeated, item.scenarioId, stage);
      const repeatedView = await snapshot(s);
      assert.deepEqual(counts(repeatedView), counts(firstView));
      assert.deepEqual(repeatedView.financials, firstView.financials);
    }
    const defaults = await s.loadTeachingScenario({ scenarioId: item.scenarioId });
    await checkStage(s, defaults, item.scenarioId, item.defaultStage);
  }
  await rejectUnchanged(s, async () => s.loadTeachingScenario({ scenarioId: 'unknown' }));
  await rejectUnchanged(s, async () => s.loadTeachingScenario({ scenarioId: 'A', stage: 'not-a-checkpoint' }));
});

function realFile(name, contents) {
  return new File([contents], name, { type: 'text/plain;charset=utf-8', lastModified: 1780272000000 });
}

async function assertFile(actual, expected) {
  assert.equal(actual.name, expected.name);
  assert.equal(actual.type, expected.type);
  assert.equal(actual.size, expected.size);
  assert.equal(typeof actual.arrayBuffer, 'function', 'Restored attachments must contain downloadable bytes.');
  assert.deepEqual(new Uint8Array(await actual.arrayBuffer()), new Uint8Array(await expected.arrayBuffer()));
}

test('D6: real attachment bytes survive JSON recovery in ordinary documents, cash records and nested settlement adjustments', async () => {
  const s = await createSession();
  const files = Object.fromEntries(['sale', 'purchase', 'application', 'payment', 'shipment', 'receivable', 'receipt', 'tax', 'adjustment']
    .map(kind => [kind, realFile('demo-' + kind + '.txt', '仅供演示 / ' + kind + '\n金额与附件内容独立保存。\n')]));
  const { customerId, supplierId, saleId } = await simpleOrder(s, 'DEMO-D6-FILE-SALE', 100, 'CNY', 1, [files.sale]);
  const purchaseId = await s.createPurchase({ saleId, supplierId, number: 'DEMO-D6-FILE-PURCHASE', date,
    amount: 50, currency: 'CNY', rate: 1, description: '模拟采购', attachments: [files.purchase] }, { submit: true });
  await s.approvePurchase(purchaseId);
  const applicationId = await s.createPaymentApplication({ payeeId: supplierId, number: 'DEMO-D6-FILE-APP', date,
    currency: 'CNY', rate: 1, purpose: '模拟货款', lines: [{ type: 'goods', saleId, purchaseId, amount: 50 }],
    attachments: [files.application] }, { submit: true });
  await s.approvePaymentApplication(applicationId);
  const paymentId = await s.recordPayment(applicationId, { paymentMethod: '银行转账', date, amount: 50, currency: 'CNY', rate: 1, attachments: [files.payment] });
  const shipmentId = await s.createShipment({ saleId, number: 'DEMO-D6-FILE-SHIP', date, amount: 100,
    currency: 'CNY', rate: 1, description: '模拟出运', attachments: [files.shipment] });
  const receivableId = await s.createReceivable({ saleId, number: 'DEMO-D6-FILE-INV', date, sourceType: 'shipment',
    shipmentIds: [shipmentId], currency: 'CNY', rate: 1, attachments: [files.receivable] });
  await s.confirmReceivable(receivableId);
  const receiptId = await s.createReceipt({ customerId, number: 'DEMO-D6-FILE-RECEIPT', date, amount: 100,
    currency: 'CNY', rate: 1, attachments: [files.receipt] });
  await s.allocateReceipt(receiptId, { saleId, amount: 100, receivableId });
  await s.confirmCollections([{ fundAllocationId: (await s.getActualPayment(paymentId)).allocations[0].id, receivableId, amount: 50 }]);
  const taxId = await s.recordTaxReceipt({ saleId, number: 'DEMO-D6-FILE-TAX', date, amount: 1,
    currency: 'CNY', rate: 1, attachments: [files.tax] });
  const options = { adjustments: [{ amount: -2, reason: '模拟独立核算依据', attachments: [files.adjustment] }] };
  const preview = await s.previewSettlement(saleId, options);
  const settlementId = await s.saveSettlement(saleId, { ...options, number: 'DEMO-D6-FILE-SET', date,
    expectedSourceRevision: preview.sourceRevision });
  const restored = await createSession();
  const bundle = await importRoundTrip(s, restored);
  assert.equal(bundle.scenario, null);
  const getters = {
    sale: () => restored.getSale(saleId), purchase: () => restored.getPurchase(purchaseId),
    application: () => restored.getPaymentApplication(applicationId), payment: () => restored.getActualPayment(paymentId),
    shipment: () => restored.getShipment(shipmentId), receivable: () => restored.getReceivable(receivableId),
    receipt: () => restored.getReceipt(receiptId), tax: () => restored.getTaxReceipt(taxId),
  };
  for (const [kind, get] of Object.entries(getters)) await assertFile((await get()).attachments[0], files[kind]);
  const settlement = await restored.getSettlement(settlementId);
  await assertFile(settlement.options.adjustments[0].attachments[0], files.adjustment);
  assert.equal(settlement.result, 49);
  assert.equal(settlement.status, 'saved');
  assert.deepEqual(await snapshot(restored), await snapshot(s));
});

test('D6: fragmented foreign-currency allocation and reversal ranges survive recovery without losing or creating a cent', async () => {
  const s = await createSession();
  const { customerId, supplierId, saleId } = await simpleOrder(s, 'DEMO-D6-RANGES', 10, 'USD', 6.333333);
  const r = await s.createReceivable({ saleId, number: 'DEMO-D6-RANGES-INV', date, sourceType: 'sale', currency: 'USD', rate: 6.333333 });
  await s.confirmReceivable(r);
  const water = await s.createReceipt({ customerId, number: 'DEMO-D6-RANGES-RECEIPT', date, amount: 1.37, currency: 'USD', rate: 6.333333 });
  const first = await s.allocateReceipt(water, { saleId, amount: 0.41 });
  const middle = await s.allocateReceipt(water, { saleId, amount: 0.39 });
  await s.allocateReceipt(water, { saleId, amount: 0.57 });
  const [oldCollection] = await s.confirmCollections([{ fundAllocationId: first, receivableId: r, amount: 0.20 }]);
  await s.reverseCollection(oldCollection, { reason: '模拟撤销保留历史' });
  await s.reverseReceiptAllocation(middle, { reason: '模拟释放中间分币区间' });
  const fragmented = await s.allocateReceipt(water, { saleId, amount: 0.10 });
  await s.confirmCollections([{ fundAllocationId: fragmented, receivableId: r, amount: 0.05 }]);
  const app = await approvedDirect(s, supplierId, saleId, 'DEMO-D6-RANGES-PAY', 0.03, 'USD', 6.75);
  const payment = await s.recordPayment(app, { paymentMethod: '银行转账', date, amount: 0.03, currency: 'USD', rate: 6.75 });
  const paymentShare = (await s.getActualPayment(payment)).allocations[0].id;
  const [oldCost] = await s.confirmCollections([{ fundAllocationId: paymentShare, receivableId: r, amount: 0.01 }]);
  await s.reverseCollection(oldCost, { reason: '模拟成本归集撤销' });
  await s.confirmCollections([{ fundAllocationId: paymentShare, receivableId: r, amount: 0.02 }]);
  const before = await snapshot(s);
  const restored = await createSession();
  await importRoundTrip(s, restored);
  assert.deepEqual(await snapshot(restored), before);
  assert.equal((await restored.getCollection(oldCollection)).status, 'reversed');
  assert.equal((await restored.getCollection(oldCost)).status, 'reversed');
  assert.equal((await restored.getReceipt(water)).allocations.find(item => item.id === middle).status, 'reversed');
  await expectAmounts(restored.getReceipt(water), { amount: 1.37, cnyAmount: 8.68, unallocatedAmount: 0.29 });
  const tail = await restored.allocateReceipt(water, { saleId, amount: 0.29 });
  assert.ok(!recordedIds(before).has(tail));
  for (const share of (await restored.getReceipt(water)).allocations.filter(item => item.status === 'active')) {
    if (share.uncollectedAmount > 0) await restored.confirmCollections([
      { fundAllocationId: share.id, receivableId: r, amount: share.uncollectedAmount },
    ]);
  }
  const activeShares = (await restored.getReceipt(water)).allocations.filter(item => item.status === 'active');
  assert.equal(activeShares.reduce((sum, share) => sum + cents(share.amount), 0), 137);
  assert.equal(activeShares.reduce((sum, share) => sum + cents(share.cnyAmount), 0), 868);
  assert.equal(activeShares.reduce((sum, share) => sum + cents(share.collectedCnyAmount), 0), 868);
  const remainingCost = (await restored.getActualPayment(payment)).allocations[0].uncollectedAmount;
  assert.equal(remainingCost, 0.01);
  await restored.confirmCollections([{ fundAllocationId: paymentShare, receivableId: r, amount: remainingCost }]);
  await expectAmounts(restored.getReceivableFinancials(r), { receivedAmount: 1.37, receivedCnyAmount: 8.68,
    outstandingAmount: 8.63, paymentCnyAmount: 0.20 });
  await expectAmounts(restored.getFinancials(), { actualReceipts: 8.68, actualPayments: 0.20, netCash: 8.48 });
  await rejectUnchanged(restored, async () => restored.confirmCollections([{ fundAllocationId: paymentShare, receivableId: r, amount: 0.01 }]));
  const again = await createSession();
  await importRoundTrip(restored, again);
  assert.deepEqual(await snapshot(again), await snapshot(restored));
});

test('D6: exports, replacement and teaching loads require the owner; reset clears current data and leaves a prior backup usable', async () => {
  const s = await createSession();
  assert.deepEqual(await s.listSales(), []);
  assert.equal((await s.exportDemoState()).scenario, null);
  await s.loadTeachingScenario({ scenarioId: 'A' });
  const archive = checkEnvelope(await s.exportDemoState());
  const before = await snapshot(s);
  const catalog = await s.listTeachingScenarios();
  for (const role of ['employeeA', 'employeeB']) {
    await s.setRole(role);
    assert.deepEqual(await s.listTeachingScenarios(), catalog);
    await assert.rejects(async () => s.exportDemoState());
    await assert.rejects(async () => s.importDemoState(JSON.parse(JSON.stringify(archive))));
    await assert.rejects(async () => s.loadTeachingScenario({ scenarioId: 'FX' }));
    await s.setRole('owner');
    assert.deepEqual(await snapshot(s), before);
    assert.deepEqual((await s.exportDemoState()).scenario, scenario('A', 'settled'));
  }
  await s.reset();
  const empty = await snapshot(s);
  for (const key of ['customers', 'sales', 'purchases', 'applications', 'payments', 'receipts', 'shipments', 'receivables', 'taxes']) {
    assert.deepEqual(empty[key], []);
  }
  await expectAmounts(s.getFinancials(), { actualReceipts: 0, actualPayments: 0, actualTaxReceipts: 0, netCash: 0 });
  assert.equal((await s.exportDemoState()).scenario, null);
  assert.deepEqual(archive.scenario, scenario('A', 'settled'));
  const result = await s.importDemoState(JSON.parse(JSON.stringify(archive)));
  assert.equal(result.restored, true);
  assert.deepEqual(await snapshot(s), before);
  await expectAmounts(s.getFinancials(), { netCash: fixture.A.savedResult });
});
