import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { purchaseScenario, date } from '../fixtures/s1-purchase.mjs';

test('S1-03/05: retries cannot divert the same approved payment from B to A', async () => {
  const { s, applicationId, lineA, lineB, a, b } = purchaseScenario();
  const payment = {
    submissionId: 'approval-payment-B', amount: 4000, date, account: '００ １２', bankReference: ' EＸ-０9 ',
    allocations: [{ lineId: lineB.id, amount: 4000 }],
  };
  const before = await s.exportDemoState();
  assert.throws(() => s.recordPayment(applicationId, {
    ...payment, allocations: [{ lineId: lineB.id, amount: 4000, purchaseId: a }],
  }), /采购合同/);
  assert.deepEqual((await s.exportDemoState()).state, before.state);
  const id = s.recordPayment(applicationId, payment);
  const backup = await s.exportDemoState();
  const fresh = createSession();
  await fresh.importDemoState(backup);
  for (const session of [s, fresh]) {
    assert.equal(session.recordPayment(applicationId, { ...payment, account: '0012', bankReference: 'ex-09' }), id);
    for (const allocations of [[{ lineId: lineA.id, amount: 4000 }], [{ lineId: lineB.id, amount: 4001 }], []]) {
      assert.throws(() => session.recordPayment(applicationId, { ...payment, allocations }), /提交身份/);
    }
    const original = session.getActualPayment(id);
    assert.equal(original.account, '００ １２');
    assert.equal(original.bankReference, ' EＸ-０9 ');
    assert.equal(session.getPurchase(a).unpaidAmount, 10000);
    assert.equal(session.getPurchase(b).unpaidAmount, 6000);
    assert.equal(session.getFinancials().actualPayments, 4000);
    assert.deepEqual((await session.exportDemoState()).state, backup.state);
  }
});

test('S1-03/07: an unknown payee and an internal number are not external bank identities', async () => {
  const s = createSession();
  const input = { date, amount: 2500, account: '０１ 23', payeeName: '合成收款人', reason: '待补合同' };
  const first = s.recordExceptionalPayment({ ...input, number: 'OUT-1' });
  assert.equal(s.getActualPayment(first).bankReference, '');
  const second = { ...input, account: '0123', number: 'OUT-2', bankReference: 'REF-S' };
  const before = await s.exportDemoState();
  assert.throws(() => s.recordExceptionalPayment(second), /疑似重复/);
  assert.deepEqual((await s.exportDemoState()).state, before.state);
  const next = s.recordExceptionalPayment({ ...second, reviewedPaymentIds: [first], confirmDistinct: true,
    distinctReason: '第二笔已另附凭证' });
  const third = { ...second, number: 'OUT-3', bankReference: 'REF-T', reviewedPaymentIds: [first],
    confirmDistinct: true, distinctReason: '第三笔付款凭证已核对' };
  s.recordExceptionalPayment(third);
  const backup = await s.exportDemoState();
  const restored = createSession();
  await restored.importDemoState(backup);
  assert.deepEqual(restored.getActualPayment(next).distinctTransaction.relatedPaymentIds, [first]);
  backup.state.tables.payments[2].bankReference = 'ＲＥＦ－Ｓ';
  await assert.rejects(restored.importDemoState(backup), /银行|重复/);
  assert.equal(restored.getFinancials().actualPayments, 7500);
  assert.equal(restored.listActualPayments().at(-1).bankReference, 'REF-T');
});
