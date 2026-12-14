import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { date, order, paidContract, save, stage } from '../fixtures/s2-orders.mjs';

async function recover(s) {
  const backup = await s.exportDemoState();
  const raw = JSON.stringify(backup);
  const manual = createSession();
  await manual.importDemoState(JSON.parse(raw));
  const startup = createSession({ storage: { getItem: () => raw, setItem() {} } });
  assert.equal(startup.demoSaveStatus.phase, 'saved', startup.demoSaveStatus.detail);
  for (const copy of [manual, startup]) {
    assert.deepEqual((await copy.exportDemoState()).state, backup.state);
    assert.deepEqual(copy.listFinanceTasks(), s.listFinanceTasks());
    for (const { id } of s.listSales()) {
      assert.deepEqual(copy.getOrderReceivableBalances(id), s.getOrderReceivableBalances(id));
      assert.deepEqual(copy.listSettlements(id), s.listSettlements(id));
    }
  }
  return [manual, startup];
}

test('S2-01/12: a supplement leaves 600 authorized, 0 owed, 400 over the contract and 10400 actually paid', async () => {
  const { s, saleId, purchaseId, supplierId, pay, receivableId } = paidContract();
  const before = save(s, saleId, 'S2-CLEAR');
  assert.deepEqual(before.unresolved, []);
  const extra = s.createPaymentApplication({ number: 'S2-EXTRA', payeeId: supplierId, purpose: '运价补差',
    lines: [{ type: 'goods', purchaseId, amount: 1000 }], date }, { submit: true });
  assert.equal(s.getSettlement(before.id).status, 'stale');
  const submitted = save(s, saleId, 'S2-PENDING');
  assert.equal(s.getOrderFinancials(saleId).pendingGoodsPayments, 0);
  s.approvePaymentApplication(extra);
  assert.equal(s.getSettlement(submitted.id).status, 'stale');
  const approved = save(s, saleId, 'S2-APPROVED');
  assert.equal(approved.unresolved[0].amount, 1000);
  assert.equal(s.getFinancials().actualPayments, 10000);
  const share = pay(extra, 400, 'S2-BANK-400');
  assert.equal(s.getSettlement(approved.id).status, 'stale');
  s.confirmCollections([{ fundAllocationId: share.id, receivableId, amount: 400 }]);
  const current = save(s, saleId, 'S2-REMAINING');
  assert.equal(current.result, 349600);
  assert.equal(current.scope.provisional, true);
  assert.deepEqual(current.unresolved.map(row => [row.kind, row.number, row.lineId, row.purchaseNumber, row.purpose,
    row.amount, row.cnyAmount]), [['authorization', 'S2-EXTRA', 'line-1', 'S2-PO', '运价补差', 600, 600]]);
  for (const session of [s, ...await recover(s)]) {
    const p = session.getPurchase(purchaseId);
    assert.deepEqual([p.paidAmount, p.unpaidAmount, p.approvedRemainingAmount, p.overpaidAmount], [10400, 0, 600, 400]);
    for (const f of [session.getOrderFinancials(saleId), session.getFinancials()]) {
      assert.deepEqual([f.unpaidGoods, f.pendingGoodsPayments, f.overpaidGoods, f.actualPayments], [0, 600, 400, 10400]);
    }
    assert.deepEqual(session.getSettlement(approved.id), { ...approved, status: 'stale' });
    assert.equal(session.getSettlement(current.id).obligations.find(item => item.kind === 'goods').overpaidAmount, 400);
  }
  const archive = await s.exportDemoState();
  const corrupted = structuredClone(archive);
  corrupted.state.tables.settlements.at(-1).unresolved[0].purchaseNumber = 'OTHER';
  await assert.rejects(s.importDemoState(corrupted));
  assert.deepEqual((await s.exportDemoState()).state, archive.state);
});

test('S2-02: a 1000 contract and matching 1000 authorization remain separate and never create cash or a second debt', () => {
  const { s, saleId, purchase, application, pay } = order();
  const id = purchase({ amount: 1000 });
  const app = application('S2-PAY', [{ type: 'goods', purchaseId: id, amount: 1000 }]);
  const fields = () => {
    const f = s.getOrderFinancials(saleId);
    return [f.payableGoods, f.unpaidGoods, f.pendingGoodsPayments, f.actualPayments, f.currentCashDifference];
  };
  assert.deepEqual(fields(), [1000, 1000, 1000, 0, 0]);
  assert.equal(s.previewSettlement(saleId).result, 0);
  pay(app, 400, 'S2-PART');
  assert.deepEqual(fields(), [1000, 600, 600, 400, -400]);
});

test('S2-01/02: foreign payment, approval and contract use separate rates and distinct line balances', async () => {
  const { s, saleId, purchase, application, pay } = order();
  const purchaseId = purchase({ amount: 1000, currency: 'USD', rate: 7 });
  const app = application('S2-FX', [{ type: 'goods', purchaseId, amount: 700 },
    { type: 'goods', purchaseId, amount: 300 }], { currency: 'USD', rate: 7.2 });
  pay(app, 400, 'S2-FX-PAID', { rate: 7.5, allocations: [{ lineId: 'line-1', amount: 400 }] });
  const f = s.getOrderFinancials(saleId);
  assert.deepEqual([f.unpaidGoods, f.pendingGoodsPayments, f.actualPayments], [4200, 4320, 3000]);
  const v = save(s, saleId, 'S2-FX-SET');
  assert.deepEqual(v.unresolved.filter(i => i.kind === 'authorization').map(i => [i.lineId, i.currency, i.amount, i.rate, i.cnyAmount]),
    [['line-1', 'USD', 300, 7.2, 2160], ['line-2', 'USD', 300, 7.2, 2160]]);
  await recover(s);
});

test('S2-03/12: mixed order and company payment follows active portions through reversal and reallocation', async () => {
  const { s, saleId, receivable, application, pay } = order();
  const receivableId = receivable();
  const direct = { type: 'direct', saleId, amount: 500 };
  const app = application('S2-MIX', [direct, { type: 'indirect', amount: 100 }]);
  const other = application('S2-SECOND', [direct]);
  const share = pay(app, 600, 'S2-MIX-BANK');
  function state(value) {
    const current = s.getPaymentApplication(app);
    assert.equal(current.collectionStatus, value);
    assert.deepEqual(current.lines.map(row => row.collectionStatus), [value, 'notApplicable']);
    assert.equal(s.getFinancials().cashPayments, 600);
    assert.equal(s.getOrderFinancials(saleId).actualPayments, 500);
  }
  state('uncollected');
  const collect = (amount, id = share.id) => s.confirmCollections([{ fundAllocationId: id, receivableId, amount }])[0];
  const first = collect(100);
  state('partial');
  const last = collect(400);
  state('collected');
  assert.equal(s.listFinanceTasks().collections.length, 0);
  s.reverseCollection(last, { reason: '调整归属' });
  state('partial');
  s.reverseCollection(first, { reason: '重新分配' });
  state('uncollected');
  const portions = [app, other].map(applicationId => ({ amount: 250, lineId: 'line-1', applicationId }));
  const [a, b] = s.splitPaymentAllocation(share.id, { portions, reason: '分摊至两张申请' });
  collect(250, b);
  state('uncollected');
  assert.equal(s.getPaymentApplication(other).collectionStatus, 'collected');
  assert.equal(s.getActualPayment(share.sourceId).collectionStatus, 'partial');
  assert.deepEqual(s.listFinanceTasks().collections, []);
  assert.deepEqual(s.getCollectionCandidates(receivableId).filter(i => i.kind === 'payment').map(i => [i.fundAllocationId, i.availableAmount, i.eligible]), [[a, 250, true]]);
  for (const restored of await recover(s)) {
    assert.equal(restored.getPaymentApplication(other).collectionStatus, 'collected');
    const original = restored.getActualPayment(share.sourceId);
    assert.equal(await original.attachments[0].text(), 'S2 synthetic order evidence');
    assert.equal(original.amount, 600);
    assert.deepEqual(restored.listFinanceTasks().collections, []);
    assert.deepEqual(restored.getCollectionCandidates(receivableId).filter(i => i.kind === 'payment').map(i => [i.fundAllocationId, i.availableAmount, i.eligible]), [[a, 250, true]]);
  }
});

test('S2-04/05: 20200 USD less 6000 leaves 14200. Only same-order, same-currency confirmed receipts can clear it', async () => {
  const { s, saleId, sale, receivableId, receipt } = stage();
  const elsewhere = sale('S2-OTHER');
  receipt('S2-ELSEWHERE', 14200, [{ saleId: elsewhere, amount: 14200 }]);
  receipt('S2-CNY', 14200, [{ saleId, amount: 14200 }], { currency: 'CNY', rate: 1 });
  receipt('S2-UNASSIGNED', 14200);
  const check = (pending, remaining) => {
    const usd = s.getOrderReceivableBalances(saleId).find(row => row.currency === 'USD');
    assert.deepEqual([usd.receivableAmount, usd.receivedAmount, usd.outstandingAmount, usd.uncollectedAmount],
      [20200, remaining ? 6000 : 20200, remaining, pending]);
  };
  check(0, 14200);
  const [due] = s.listFinanceTasks().receivables;
  assert.equal(due.expectedReceiptDate, '2026-11-30');
  assert.equal(due.hasReceipt, false);
  assert.equal(due.outstandingAmount, 14200);
  const id = receipt('S2-REST', 14200, [{ saleId, amount: 14200 }]);
  check(14200, 14200);
  assert.equal(s.listFinanceTasks().receivables[0].hasReceipt, true);
  s.confirmCollections([{ fundAllocationId: s.getReceipt(id).allocations[0].id, receivableId, amount: 14200 }]);
  check(0, 0);
  assert.deepEqual(s.listFinanceTasks().receivables, []);
  assert.deepEqual(s.listFinanceTasks().collections.map(i => [i.status, i.number]), [['currency', 'S2-CNY']]);
  assert.deepEqual(s.listFinanceTasks().unassigned.map(i => [i.status, i.number, i.unallocatedAmount]), [['allocate', 'S2-UNASSIGNED', 14200]]);
  await recover(s);
});

test('S2-06: two possible targets count once per share, with pending claims, missing dates, FX cost and overcollection isolated', () => {
  const { s, saleId, customerId, receipt, receivable, application, pay } = order();
  const docs = [1, 2].map(i => {
    const id = s.createShipment({ saleId, number: 'SHIP-' + i, currency: 'USD', rate: 7.1, amount: 100, date, description: '分批出运' });
    return receivable({ number: 'AR-' + i, sourceType: 'shipment', shipmentIds: [id], expectedReceiptDate: i === 1 ? '2000-01-01' : '' });
  });
  const unknown = receipt('S2-CLAIM', 80, [], { customerId: '', payerName: '合成汇款人', reason: '待认领' });
  s.allocateReceipt(unknown, { saleId, amount: 80 });
  receipt('S2-OPEN', 250, [{ saleId, amount: 250 }]);
  const app = application('COST', [{ type: 'direct', saleId, amount: 1800 }]);
  const cost = pay(app, 1800, 'CNY-COST');
  const tasks = s.listFinanceTasks();
  assert.deepEqual(tasks.receivables.map(i => i.dueStatus), ['overdue', 'unset']);
  assert.deepEqual(tasks.unassigned.map(i => i.status), ['claim']);
  assert.deepEqual(tasks.collections.map(i => [i.amount, i.targets.map(t => t.id)]), [[250, docs]]);
  for (const doc of docs) {
    const candidates = s.getCollectionCandidates(doc).filter(i => i.kind === 'payment');
    assert.deepEqual(candidates.map(i => [i.fundAllocationId, i.availableAmount, i.eligible]), [[cost.id, 1800, true]]);
  }
  assert.equal(s.getOrderReceivableBalances(saleId)[0].uncollectedAmount, 250);
  const [cash] = tasks.collections;
  s.confirmCollections([...docs.map(receivableId => ({ receivableId, amount: 100, fundAllocationId: cash.fundAllocationId })),
    { receivableId: docs[0], amount: 1800, fundAllocationId: cost.id }]);
  assert.deepEqual(s.listFinanceTasks().collections.map(i => [i.status, i.amount]), [['surplus', 50]]);
  s.claimReceipt(unknown, { customerId, reason: '合成银行回执核对' });
  assert.deepEqual(s.listFinanceTasks().unassigned, []);
  assert.equal(s.getOrderReceivableBalances(saleId)[0].uncollectedAmount, 130);
  assert.equal(s.getReceivableFinancials(docs[0]).paymentCnyAmount, 1800);
});

test('S2-07/08/09/12: only explicitly included slices reduce exclusions. Later receipts and reversals leave historical disclosures intact', async () => {
  const { s, saleId, share, receipt, collectionId, receivableId } = stage();
  const full = s.previewSettlement(saleId);
  assert.deepEqual([full.receipts, full.goodsPayments, full.result, full.scope.excludedPayments], [42600, 90400, -47800, 0]);
  const v1 = save(s, saleId, 'S2-V1', { includedUncollected: [] });
  assert.deepEqual([v1.receipts, v1.goodsPayments, v1.result, v1.date], [42600, 27120, 15480, '2026-11-30']);
  assert.deepEqual(v1.scope, { excludedPayments: 63280, excludedReceipts: 0, cashDifference: -47800,
    firstDate: '2026-12-09', lastDate: '2026-12-10', provisional: true });
  assert.ok(v1.extractedAt && v1.savedAt);
  const includedUncollected = [{ fundAllocationId: share.id, amount: 10000, reason: '合成暂估纳入依据' }];
  const v2 = save(s, saleId, 'S2-V2', { includedUncollected });
  assert.deepEqual([v2.result, v2.uncollectedPayments, v2.scope.excludedPayments, v2.scope.cashDifference], [5480, 63280, 53280, -47800]);
  assert.deepEqual(s.getSettlement(v1.id), v1);
  const incoming = receipt('S2-LATER', 1000, [{ saleId, amount: 1000 }], { date: '2026-12-15' });
  const portion = s.getReceipt(incoming).allocations[0];
  const v3 = save(s, saleId, 'S2-V3', { includedUncollected: [{ fundAllocationId: portion.id, amount: 400, reason: '仅纳入部分收款' }],
    adjustments: [{ amount: 20, reason: '合成调整' }] });
  assert.deepEqual([v3.scope.excludedReceipts, v3.scope.cashDifference, v3.scope.lastDate, v3.result], [4260, -40700, '2026-12-15', 18340]);
  s.reverseCollection(collectionId, { reason: '重新分配' });
  for (const copy of [s, ...await recover(s)]) {
    for (const doc of [v1, v2, v3]) assert.deepEqual(copy.getSettlement(doc.id), { ...doc, status: 'stale' });
    assert.equal(copy.listFinanceTasks().collections.some(i => i.kind === 'payment'), false);
    assert.deepEqual(copy.getCollectionCandidates(receivableId).filter(i => i.kind === 'payment').map(i => [i.fundAllocationId, i.availableAmount, i.eligible]), [[share.id, 90400, true]]);
    assert.equal(copy.previewSettlement(saleId).scope.cashDifference, -40700);
  }
});

test('S2-09/12: no included dates without funding and no inferred historic reminders or extraction time', async () => {
  const { s, saleId } = order();
  const version = save(s, saleId, 'EMPTY');
  assert.deepEqual([version.scope.firstDate, version.scope.lastDate], [null, null]);
  const old = await s.exportDemoState();
  delete old.state.tables.settlements[0].extractedAt;
  const legacy = createSession();
  await legacy.importDemoState(old);
  legacy.recordTaxReceipt({ saleId, number: 'TAX', amount: 100, date: '2026-12-20' });
  const frozen = legacy.getSettlement(version.id);
  assert.equal(frozen.extractedAt, undefined);
  assert.equal(frozen.scope.lastDate, null);
  assert.equal(frozen.scope.cashDifference, 0);
  assert.deepEqual((await legacy.exportDemoState()).state.tables.settlements, old.state.tables.settlements);
  assert.equal(legacy.previewSettlement(saleId).scope.lastDate, '2026-12-20');
});

test('S2-01/12: a legacy snapshot missing the supplement stays untouched but requires a fresh extraction', async () => {
  const { s, saleId, application, purchaseId } = paidContract();
  const id = application('OLD-EXTRA', [{ type: 'goods', purchaseId, amount: 1000 }]);
  const v = save(s, saleId, 'OLD-VERSION');
  const archive = await s.exportDemoState();
  const [legacy] = archive.state.tables.settlements;
  delete legacy.extractedAt;
  legacy.obligations = legacy.obligations.filter(item => item.kind !== 'authorization');
  for (const item of legacy.obligations) {
    delete item.rate;
    delete item.overpaidAmount;
  }
  legacy.sourceIds = legacy.sourceIds.filter(key => key !== id);
  legacy.unresolved = [];
  const restored = createSession();
  await restored.importDemoState(archive);
  const past = restored.getSettlement(v.id);
  assert.equal(past.status, 'stale');
  assert.deepEqual(past.unresolved, []);
  assert.equal(past.extractedAt, undefined);
  const fresh = restored.previewSettlement(saleId);
  assert.deepEqual(fresh.unresolved.map(item => [item.number, item.amount]), [['OLD-EXTRA', 1000]]);
  assert.deepEqual((await restored.exportDemoState()).state.tables.settlements, [legacy]);
});

test('S2-10/12: purchasing defaults are independent of sales and employee access remains scoped', () => {
  const { s, saleId, supplierId } = stage();
  const input = { number: 'NEW-PO', description: '合成采购', saleId, supplierId, amount: 80 };
  const id = s.createPurchase(input);
  assert.deepEqual([s.getPurchase(id).currency, s.getPurchase(id).rate], ['CNY', 1]);
  assert.throws(() => s.createPurchase({ ...input, number: 'USD-PO', currency: 'USD' }), /汇率/);
  for (const role of ['employeeA', 'employeeB']) {
    s.setRole(role);
    assert.throws(() => s.listFinanceTasks(), /老板/);
    assert.throws(() => s.getOrderReceivableBalances(saleId), /老板/);
    assert.throws(() => s.listLatestSettlements(), /老板/);
  }
});
