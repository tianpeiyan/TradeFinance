import { assertV2FactsPreserved } from '../fixtures/r2-migration-contract.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession } from '../../src/demo-session.mjs';
import { order, save } from '../fixtures/s2-orders.mjs';

const date = '2026-12-10',
  reason = '合成对账更正';
const restore = async (s) => {
  const state = await s.exportDemoState();
  const copy = createSession();
  await copy.importDemoState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual((await copy.exportDemoState()).state, state.state);
  return copy;
};
async function unchanged(s, action) {
  const initial = await s.exportDemoState();
  assert.throws(action);
  assert.deepEqual((await s.exportDemoState()).state, initial.state);
}
function business() {
  const w = order({ currency: 'CNY', rate: 1, amount: 100000 });
  const { s, saleId, supplierId, purchase, application, pay, receipt, receivable } = w;
  const ar = receivable({ adjustments: [{ amount: -2000, reason }] });
  receipt('定金', 30000, [{ saleId, amount: 30000, collections: [{ receivableId: ar, amount: 30000 }] }]);
  const tail = receipt('尾款', 68000, [{ saleId, amount: 68000, collections: [{ receivableId: ar, amount: 68000 }] }]);
  const po = purchase({ amount: 50000 });
  const goods = application('货款', [{ type: 'goods', purchaseId: po, amount: 50000 }], { purpose: '' });
  pay(goods, 30000, '第一笔');
  pay(goods, 20000, '第二笔');
  const cost = (number, amount) =>
    s.recordExceptionalPayment({ paymentMethod: '银行转账',
      number,
      date,
      payeeId: supplierId,
      reason,
      amount,
      allocations: [{ type: 'direct', saleId, amount, reason }],
    });
  const logistics = cost('物流', 2500);
  assert.equal(s.previewSettlement(saleId).result, 45500);
  const tax = s.recordTaxReceipt({ date, saleId, amount: 5000, number: '退税' });
  const first = save(s, saleId, '第一版');
  assert.deepEqual([first.result, first.actualRefund], [50500, 5000]);
  assert.equal(first.theoreticalRefund, undefined);
  const service = cost('售后', 2000);
  const app = application('售后申请', [{ type: 'direct', saleId, amount: 2000 }]);
  const candidate = s.paymentCandidates(app).find((i) => i.id === service);
  assert.equal(s.paymentCandidates(app).length, 2);
  const before = s.getFinancials();
  s.associatePayment(app, candidate);
  assert.equal(before.pendingDirectPayments, 2000);
  assert.deepEqual(s.getFinancials(), { ...before, pendingDirectPayments: 0 });
  assert.throws(() => s.associatePayment(app, candidate));
  assert.equal(s.listActualPayments().length, 4);
  assert.equal(save(s, saleId, '第二版').result, 48500);
  return { ...w, ar, tail, po, goods, logistics, tax, service, app };
}

for (const [kind, key, amount, result, due] of [
  ['payments', 'service', 1800, 48700, 200],
  ['receipts', 'tail', 67000, 47500, 0],
  ['payments', 'service', null, 50500, 2000],
  ['taxReceipts', 'tax', 4500, 48000, 0],
  ['taxReceipts', 'tax', null, 43500, 0],
  ['payments', 'service', 2300, 48200, 0],
])
  test('31 independent correction ' + key + ' ' + amount, async () => {
    // Keep each monetary expectation and exercise both empty and supplied explanations.
    for (const explanation of amount ? ['', reason] : [reason]) {
      const w = business(),
        { s, saleId, app, ar } = w,
        id = w[key];
      const input = { reason: explanation, amount };
      if (key === 'service')
        input.allocations = [{ saleId, amount, type: 'direct', applicationId: app, lineId: 'line-1' }];
      if (key === 'tail') input.allocations = [{ saleId, amount, collections: [{ receivableId: ar, amount }] }];
      if (amount) s.correctFund(kind, id, input);
      else {
        await unchanged(s, () => s.voidFund(kind, id, { reason: '' }));
        s.voidFund(kind, id, { reason });
      }
      for (const x of [s, await restore(s)]) {
        assert.equal(x.previewSettlement(saleId).result, result);
        assert.equal(x.getFinancials().netCash, result);
        assert.equal(x.getOrderFinancials(saleId).currentCashDifference, result);
        assert.equal(x.getPaymentApplication(app).remainingAmount, due);
        assert.equal(x.getReceivableFinancials(ar).outstandingAmount, key === 'tail' ? 1000 : 0);
        assert.deepEqual(
          x.listSettlements(saleId).map((v) => [v.result, v.status]),
          [
            [50500, 'stale'],
            [48500, 'stale'],
          ],
        );
        const change = x.correctionHistory(id)[0];
        assert.equal(change.reason, explanation);
        assert.equal(change.role, 'owner');
        assert.ok(change.date);
        if (!amount) assert.throws(() => x.voidFund(kind, id, { reason }));
        if (amount === 2300) assert.equal(x.getActualPayment(id).allocations[1].amount, 300);
      }
    }
  });

test('31 contracts, stale sources, reassign and atomic multi-split', async () => {
  const { s, saleId, po, logistics, sale, tail } = business();
  const b = sale('B');
  save(s, b, 'B1');
  s.correctDocument('purchases', po, { amount: 49000, reason });
  assert.equal(s.getPurchase(po).overpaidAmount, 1000);
  s.correctDocument('sales', saleId, { amount: 95000, advanceRate: 30, number: '改名', reason });
  assert.equal(s.getSale(saleId).advanceAmount, 28500);
  assert.equal(s.listReceivables()[0].amount, 98000);
  assert.equal(s.listSettlements(saleId)[0].saleNumber, 'S2-SALE');
  const part = (saleId, amount) => ({ type: 'direct', saleId, amount });
  s.correctFund('payments', logistics, { reason, allocations: [part(b, 2500)] });
  assert.equal(s.getOrderFinancials(b).currentCashDifference, -2500);
  assert.equal(s.getOrderFinancials(saleId).currentCashDifference, 51000);
  assert.equal(s.listSettlements(b)[0].status, 'stale');
  s.correctFund('payments', logistics, { reason, allocations: [part(b, 1000), part(saleId, 1500)] });
  await unchanged(s, () => s.correctFund('payments', logistics, { amount: 2200, reason }));
  await unchanged(s, () => s.correctFund('receipts', tail, { amount: 67000, reason }));
  await unchanged(s, () => s.deleteDraft('sales', saleId));
  s.correctFund('payments', logistics, { reason, amount: 2200, allocations: [part(b, 700), part(saleId, 1500)] });
  const copy = await restore(s);
  assert.equal(copy.getFinancials().netCash, 48800);
  copy.setRole('employeeA');
  for (const fn of [
    () => copy.correctDocument('sales', saleId, { reason }),
    () => copy.correctionHistory(logistics),
    () => copy.voidFund('payments', logistics, { reason }),
    () => copy.listVoidedFunds(),
    () => copy.paymentCandidates(''),
  ])
    assert.throws(fn);
});

for (const [name, expected, result] of [
  ['s2', [15480, 5480], -47800],
  ['b2', [800], 900],
])
  test('31 d55cf76 ' + name, async () => {
    const old = JSON.parse(await readFile(new URL('../fixtures/delivery31/legacy-' + name + '.json', import.meta.url)));
    const s = createSession();
    await s.importDemoState(old);
    const id = s.listSales()[0].id;
    assertV2FactsPreserved((await s.exportDemoState()).state, expectedV2(old.state));
    const fresh = s.previewSettlement(id);
    assert.equal(fresh.result, result);
    assert.equal(fresh.scope.excludedPayments, 0);
    assert.equal(fresh.scope.provisional, true);
    if (name === 'b2') assert.ok(fresh.unresolved.some((r) => r.message?.includes('多收') && r.amount === 100));
    else {
      const [p] = s.listActualPayments();
      s.correctFund('payments', p.id, { date, account: '更正账户', reason });
      assert.equal(s.getReceivableFinancials(s.listReceivables()[0].id).paymentCnyAmount, 27120);
    }
    save(s, id, '全单');
    const copy = await restore(s);
    assert.deepEqual(
      copy.listSettlements(id).map((v) => v.result),
      [...expected, result],
    );
    assert.deepEqual(
      (await copy.exportDemoState()).state.tables.settlements.slice(0, -1),
      old.state.tables.settlements,
    );
  });

test('31 metadata-only correction preserves IDs, original timestamps and converted slices', async () => {
  const { s, tail, service, ar, saleId } = business();
  const receipt = s.getReceipt(tail);
  const payment = s.getActualPayment(service);
  const links = s.listCollections(ar);
  s.correctFund('receipts', tail, {
    date: '2026-12-02',
    account: '合成户',
    reason,
    allocations: [{ saleId, amount: '68000.00', collections: [{ receivableId: ar, amount: 68000 }] }],
  });
  s.correctFund('payments', service, { number: '重编号', reason, fee: 2.01 });
  for (const copy of [s, await restore(s)]) {
    assert.deepEqual(copy.getReceipt(tail).allocations, receipt.allocations);
    assert.deepEqual(copy.getActualPayment(service).allocations, payment.allocations);
    assert.deepEqual(copy.listCollections(ar), links);
    assert.equal(copy.previewSettlement(saleId).result, 48500);
    assert.equal(copy.getFinancials().netCash, 48497.99);
  }
});
test('31 no revision, allocation, cash or mutation on preview; void a collected receipt and reject double void', async () => {
  const { s, tail, ar, saleId } = business();
  const old = await s.exportDemoState();
  const rows = s.previewCorrection('receipts', tail, { reason }, true);
  assert.equal(rows.find((x) => x.label === '公司净收支').after, -19500);
  assert.deepEqual((await s.exportDemoState()).state, old.state);
  s.voidFund('receipts', tail, { reason });
  await unchanged(s, () => s.voidFund('receipts', tail, { reason }));
  await unchanged(s, () => s.correctFund('receipts', tail, { reason, amount: 1 }));
  const copy = await restore(s);
  assert.equal(copy.previewSettlement(saleId).result, -19500);
  assert.equal(copy.getReceivableFinancials(ar).outstandingAmount, 68000);
  assert.equal(copy.listReceipts().length, 1);
  assert.equal(copy.listVoidedFunds()[0].number, '尾款');
  const bad = await copy.exportDemoState();
  bad.state.tables.changes = [];
  await assert.rejects(copy.importDemoState(bad));
  assert.equal(copy.getFinancials().netCash, -19500);
});
test('31 guards: corrected wire cannot occupy another bank transaction; employees cannot view or change funds', async () => {
  const { s, tail, service, tax, po, app } = business();
  s.correctFund('receipts', tail, { account: 'Bank', bankReference: 'IN001', reason });
  await unchanged(s, () => s.correctFund('taxReceipts', tax, { account: 'Bank', bankReference: 'IN001', reason }));
  s.setRole('employeeA');
  assert.throws(() => s.paymentCandidates(app));
  assert.throws(() => s.associatePayment(app, { shareId: 'fund-1', lineId: 'line-1', amount: 1 }));
  assert.throws(() => s.correctionHistory(tail));
  assert.throws(() => s.listVoidedFunds());
  assert.throws(() => s.previewCorrection('payments', service, { reason }, true));
  assert.throws(() => s.correctDocument('purchases', po, { reason, amount: 1 }));
  assert.throws(() => s.correctFund('receipts', tail, { reason, amount: 1 }));
  assert.throws(() => s.voidFund('taxReceipts', tax, { reason }));
  s.setRole('owner');
  assert.equal(s.getFinancials().netCash, 48500);
});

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
