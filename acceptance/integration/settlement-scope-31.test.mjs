import assert from 'node:assert/strict';
import test from 'node:test';
import { order, stage, save, date, evidence } from '../fixtures/s2-orders.mjs';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { settlementDetails } from '../../src/settlement-views.mjs';

const formal = { includedUncollected: [] };
const cny = (amount) => order({ currency: 'CNY', rate: 1, amount });
async function restore(s) {
  const copy = createSession();
  await copy.importDemoState(JSON.parse(JSON.stringify(await s.exportDemoState())));
  return copy;
}

test('31 B1-13: a pending payer is a lead, never recognized order income before claim', async () => {
  const { s, saleId, customerId, receipt, receivable } = cny(1000);
  const receivableId = receivable();
  receipt('MATCHED', 1000, [{ saleId, amount: 1000, collections: [{ receivableId, amount: 1000 }] }]);
  const id = receipt('PENDING', 2000, [], {
    customerId: '', payerName: '待核实汇款人', reason: '确认客户前只记线索', attachments: [evidence],
  });
  const portion = s.allocateReceipt(id, { saleId, amount: 700 });
  for (const session of [s, await restore(s)]) {
    assert.equal(session.getFinancials().actualReceipts, 3000);
    assert.equal(session.getReceipt(id).unallocatedAmount, 1300);
    assert.equal(session.getOrderReceivableBalances(saleId)[0].uncollectedAmount, 0);
    assert.equal(session.getOrderFinancials(saleId).actualReceipts, 1000);
    assert.equal(session.listOrderCashSummaries().get(saleId).actualReceipts, 1000);
    const version = save(session, saleId, 'PENDING-CHECK');
    assert.equal(version.result, 1000);
    assert.equal(version.scope.cashDifference, 1000);
    assert.equal(version.scope.provisional, true);
    assert.ok(version.unresolved.some(x => x.sourceId === id && x.amount === 700 && /待认领/.test(x.message)));
    assert.throws(() => session.previewSettlement(saleId, {
      includedUncollected: [{ fundAllocationId: portion, amount: 700, reason: '不可越过认领' }],
    }));
    session.claimReceipt(id, { customerId, reason: '合成凭证确认客户' });
    assert.equal(session.getFinancials().actualReceipts, 3000);
    assert.equal(session.getOrderFinancials(saleId).actualReceipts, 1700);
    assert.equal(session.listOrderCashSummaries().get(saleId).actualReceipts, 1700);
    assert.equal(session.previewSettlement(saleId).result, 1700);
    assert.equal(session.previewSettlement(saleId, formal).result, 1000);
    assert.equal(session.getSettlement(version.id).status, 'stale');
    assert.equal((await restore(session)).getSettlement(version.id).result, 1000);
    session.reverseReceiptAllocation(portion, { reason: '撤销归属' });
    assert.equal(session.previewSettlement(saleId).result, 1000);
    assert.equal(session.getFinancials().actualReceipts, 3000);
  }
});

test('31 D4-D5: the extra 25 affects new full-order previews, without copying a prior adjustment', () => {
  const { s, saleId, receivable, receipt } = cny(100);
  const receivableId = receivable();
  receipt('ORIGINAL', 100, [{ saleId, amount: 100, collections: [{ receivableId, amount: 100 }] }]);
  const historic = save(s, saleId, 'ORIGINAL-V1', { adjustments: [{ amount: 5, reason: '合成调整' }] });
  receipt('EXTRA', 25, [{ saleId, amount: 25 }]);
  assert.equal(s.previewSettlement(saleId).result, 125);
  assert.equal(s.previewSettlement(saleId, formal).result, 100);
  assert.equal(s.getSettlement(historic.id).result, 105);
  assert.equal(s.getSettlement(historic.id).status, 'stale');
  assert.equal(s.getFinancials().actualReceipts, 125);
});

test('31 S1: one assigned receipt for 2500 with 2000 collected stays one receipt in both scopes', async () => {
  const { s, saleId, receivable, receipt } = cny(10000);
  const receivableId = receivable();
  const allocation = [{ saleId, amount: 2500, collections: [{ receivableId, amount: 2000 }] }];
  receipt('S1-IN', 2500, allocation, { bankReference: 'BANK-01', account: '6222 0000' });
  const full = save(s, saleId, 'FULL');
  const old = save(s, saleId, 'FORMAL', formal);
  for (const session of [s, await restore(s)]) {
    assert.throws(() => session.createReceipt({ number: 'S1-DUP', customerId: session.getSale(saleId).customerId,
      account: '62220000', bankReference: 'ｂａｎｋ－０１', amount: 2500, date: '2026-12-09', allocations: allocation }));
    assert.equal(session.getSettlement(full.id).result, 2500);
    assert.equal(session.getSettlement(old.id).result, 2000);
    assert.equal(session.listReceipts().length, 1);
    assert.equal(session.getFinancials().actualReceipts, 2500);
    assert.equal(session.getReceivableFinancials(receivableId).outstandingAmount, 8000);
    assert.equal(session.listCollections(receivableId).length, 1);
  }
});

test('31 D4-D5: 400 uncollected is included once and assigned expenses need no second allocation', () => {
  const { s, saleId, receivable, receipt, purchase, application, pay } = cny(1000);
  const receivableId = receivable();
  receipt('INCLUDE', 1000, [{ saleId, amount: 1000, collections: [{ receivableId, amount: 600 }] }]);
  pay(application('COST', [{ type: 'direct', saleId, amount: 200 }]), 200, 'COST-OUT');
  const preview = s.previewSettlement(saleId);
  assert.equal(preview.result, 800);
  assert.equal(preview.scope.provisional, true);
  assert.ok(preview.unresolved.some(x => x.amount === 400 && x.kind === 'receipt'));
  assert.equal(s.previewSettlement(saleId, formal).result, 600);
  const purchaseId = purchase({ amount: 60000 });
  pay(application('GOODS', [{ type: 'goods', purchaseId, amount: 60000 }]), 60000, 'GOODS-OUT');
  assert.equal(s.previewSettlement(saleId).result, -59200);
  assert.equal(s.previewSettlement(saleId, formal).result, 600);
  assert.equal(s.getFinancials().actualPayments, 60200);
});

test('31 S2/S3: keep both historical scopes and tax notes apart from the current full-order result', async () => {
  const { s, saleId, share } = stage();
  const old = save(s, saleId, 'FORMAL', formal);
  const partial = save(s, saleId, 'PARTIAL', {
    includedUncollected: [{ fundAllocationId: share.id, amount: 10000, reason: '部分纳入' }],
  });
  assert.deepEqual([old.result, partial.result, s.previewSettlement(saleId).result], [15480, 5480, -47800]);
  assert.equal(partial.uncollectedPayments, 63280);
  assert.equal(partial.scope.excludedPayments, 53280);
  const pending = partial.unresolved.find(row => row.kind === 'payment' && row.fundAllocationId === share.id);
  assert.deepEqual([pending.amount, pending.cnyAmount], [53280, 53280]);
  const id = s.recordTaxReceipt({ saleId, date, amount: 9500, number: 'TAX-OLD',
    notes: '初次到账说明', attachments: [evidence], account: 'REFUND', bankReference: 'BANK-OLD' });
  const version = save(s, saleId, 'V1');
  assert.deepEqual([version.actualRefund, version.result], [9500, -38300]);
  assert.equal(version.theoreticalRefund, undefined);
  assert.equal(version.refundDifference, undefined);
  assert.equal(s.previewSettlement(saleId, formal).result, 24980);
  s.correctFund('taxReceipts', id, {
    number: 'TAX-NEW', notes: '改后到账说明', bankReference: 'BANK-NEW', reason: '更正编号与备注', attachments: [evidence],
  });
  for (const session of [s, await restore(s)]) {
    const saved = session.getSettlement(version.id);
    const html = settlementDetails(session, saved);
    assert.equal(saved.result, -38300);
    assert.equal(saved.status, 'stale');
    assert.match(html, /初次到账说明/);
    assert.match(html, /原始凭证 1 份/);
    assert.match(html, /BANK-OLD/);
    assert.doesNotMatch(html, /改后到账说明/);
    assert.match(html, /TAX-OLD/);
    assert.equal(session.getTaxReceipt(id).notes, '改后到账说明');
    assert.equal(session.getTaxReceipt(id).attachments.length, 2);
    assert.equal(session.getSettlement(old.id).result, 15480);
    assert.equal(session.getSettlement(partial.id).result, 5480);
  }
});
