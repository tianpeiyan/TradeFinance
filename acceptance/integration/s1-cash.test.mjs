import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

const date = '2026-06-20';
const bank = { account: '6222 0000 1111 2222', bankReference: 'BANK-0001' };
const compact = { account: '6222000011112222', bankReference: 'BANK-0001' };
const other = { account: '06222000011112222', bankReference: 'BANK-0001' };
const reason = '合成对账单列出两笔独立交易，已逐条核对凭证';
const proof = new File(['synthetic S1 bank slip\n合成到账凭证\n'], 's1.txt', { type: 'text/plain', lastModified: 123 });
const review = (...reviewedIncomeIds) => ({ confirmDistinct: true, distinctReason: reason, reviewedIncomeIds });

function setup() {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'S1 合成客户' });
  const payeeId = s.createCustomer({ name: 'S1 合成供应商', type: 'supplier' });
  function order(number) {
    const id = s.createSale({ number, customerId, amount: 10000, date }, { submit: true });
    s.approveSale(id);
    return id;
  }
  const saleId = order('S1-A'), second = order('S1-B');
  const receivableId = s.createReceivable({ saleId, sourceType: 'sale', date, number: 'S1-AR' });
  s.confirmReceivable(receivableId);
  const receipt = { customerId, amount: 2500, date, number: 'S1-IN', ...bank };
  const payment = { paymentMethod: '银行转账', payeeId, amount: 2500, date, number: 'S1-OUT', reason: '合成采购预付', ...bank };
  const tax = { saleId, amount: 6000, date, number: 'S1-TAX', ...bank };
  return { s, saleId, second, receivableId, receipt, payment, tax };
}

// Compare the complete state, including the next ID, linked cash, source revisions,
// saved settlement versions, review history and original attachment bytes.
const state = async s => (await s.exportDemoState()).state;
async function blocked(s, operation, pattern = /重复|已有|存在|冲突|核对|提交身份|核实|复用/) {
  const before = await state(s);
  assert.throws(operation, pattern);
  assert.deepEqual(await state(s), before);
}

function startup(raw) {
  return createSession({ storage: { getItem: () => raw, setItem: () => {} } });
}

async function recover(s, backup) {
  backup ??= await s.exportDemoState();
  const raw = JSON.stringify(backup);
  const manual = createSession();
  assert.equal((await manual.importDemoState(JSON.parse(raw))).restored, true);
  const automatic = startup(raw);
  assert.equal(automatic.demoSaveStatus.phase, 'saved', automatic.demoSaveStatus.detail);
  for (const restored of [manual, automatic]) {
    assert.deepEqual(await state(restored), backup.state);
    assert.deepEqual(restored.getTeachingStage(), backup.scenario);
  }
  return [manual, automatic];
}

async function rejectedArchive(current, archive) {
  const raw = JSON.stringify(archive, null, 2) + '\n';
  const before = await state(current);
  await assert.rejects(current.importDemoState(JSON.parse(raw)), /重复|冲突|编号|账户|银行|身份|依据/);
  assert.deepEqual(await state(current), before);
  const failed = startup(raw);
  assert.equal(failed.demoSaveStatus.phase, 'recovery-failed');
  assert.equal(failed.getRejectedDemoBackup(), raw);
  assert.deepEqual(failed.listCashMovements(), []);
}

test('S1-03/07: same receipt cannot duplicate cash, order allocations or collections after a format change', async () => {
  const { s, saleId, second, receivableId, receipt } = setup();
  const input = { ...receipt, submissionId: 'S1-ONCE', attachments: [proof],
    allocations: [{ saleId, amount: 2500, collections: [{ receivableId, amount: 2000 }] }] };
  const id = s.createReceipt(input);
  const saved = s.saveSettlement(saleId, { includedUncollected: [], number: 'S1-SET', date, expectedSourceRevision: s.getSettlementSourceRevision(saleId) });
  const duplicate = { ...input, number: 'S1-IN-2', submissionId: 'S1-OTHER', ...compact };
  for (const change of [
    { amount: 2600 }, { currency: 'USD', rate: 7.2, allocations: [] },
    { date: '2026-06-21' }, { allocations: [{ saleId: second, amount: 2500 }] },
  ]) {
    await blocked(s, () => s.createReceipt({ ...duplicate, ...change }), /冲突/);
  }
  for (const change of [
    {},
    { account: '６２２２\u30000000\u00a01111\u20092222', bankReference: ' ｂａｎｋ－０００１ ' },
    review(id), { ...other, number: 'Ｓ１－ＩＮ' },
  ]) {
    await blocked(s, () => s.createReceipt({ ...duplicate, ...change }));
  }
  await blocked(s, () => s.createReceipt({ ...input, allocations: [] }), /提交身份/);
  for (const session of [s, ...await recover(s)]) {
    const before = await state(session);
    assert.equal(session.createReceipt(input), id);
    assert.deepEqual(await state(session), before);
    await blocked(session, () => session.createReceipt(duplicate));
    assert.equal(session.getReceipt(id).account, bank.account);
    assert.equal(await session.getReceipt(id).attachments[0].text(), await proof.text());
    assert.equal(session.getFinancials().actualReceipts, 2500);
    assert.equal(session.getOrderFinancials(saleId).actualReceipts, 2500);
    assert.equal(session.getOrderFinancials(second).actualReceipts, 0);
    assert.equal(session.getReceivableFinancials(receivableId).outstandingAmount, 8000);
    assert.equal(session.listCollections(receivableId).length, 1);
    assert.equal(session.getSettlement(saved).result, 2000);
    assert.equal(session.getSettlement(saved).status, 'saved');
  }
});

test('S1-03: preserve leading zeros, punctuation and internal reference spaces, keep receipt and payment directions separate', async () => {
  const { s, receipt, payment } = setup();
  s.createReceipt(receipt);
  s.createReceipt({ ...receipt, ...other, number: 'S1-IN-2' });
  assert.equal(s.getFinancials().actualReceipts, 5000);
  s.createReceipt({ ...receipt, account: '6222-0000-1111-2222', number: 'S1-IN-3' });
  s.createReceipt({ ...receipt, bankReference: 'BANK-00 01', number: 'S1-IN-4' });
  s.createReceipt({ ...receipt, bankReference: 'BANK0001', number: 'S1-IN-5' });
  s.createReceipt({ ...receipt, account: '00Ab c', number: 'S1-IN-6' });
  await blocked(s, () => s.createReceipt({ ...receipt, account: '００ＡＢＣ', number: 'S1-IN-7' }));
  s.recordExceptionalPayment({ ...payment, paymentMethod: '银行转账' });
  assert.equal(s.getFinancials().actualReceipts, 15000);
  assert.equal(s.getFinancials().actualPayments, 2500);
  await recover(s);
});

test('S1-03: moving a bank receipt to another order is a conflict even without a submission ID', async () => {
  const { s, saleId, second, receipt } = setup();
  s.createReceipt({ ...receipt, allocations: [{ saleId, amount: 2500 }] });
  for (const session of [s, ...await recover(s)]) {
    await blocked(session, () => session.createReceipt({
      ...receipt, ...compact, number: 'S1-IN-2', allocations: [{ saleId: second, amount: 2500 }],
    }), /冲突.*订单/);
    assert.equal(session.getFinancials().actualReceipts, 2500);
    assert.equal(session.getOrderFinancials(saleId).actualReceipts, 2500);
    assert.equal(session.getOrderFinancials(second).actualReceipts, 0);
  }
});

test('S1-03/04: equal dates and amounts do not identify a bank transaction or require extra confirmation', async () => {
  const { s, receipt, tax } = setup();
  const input = { ...receipt, amount: 500, bankReference: '' };
  const first = s.createReceipt(input);
  const next = { ...input, number: 'S1-IN-2' };
  const second = s.createReceipt(next);
  assert.equal(s.listReceipts().length, 2);
  assert.equal(s.getFinancials().actualReceipts, 1000);
  s.correctFund('receipts', second, { date: '2026-06-21', reason: '修正登记日期' });
  s.correctFund('receipts', second, { date, reason: '核对原回单日期' });
  assert.equal(s.getFinancials().actualReceipts, 1000);
  const third = { ...tax, bankReference: '', amount: 500, submissionId: 'S1-INDEPENDENT-TAX' };
  const id = s.recordTaxReceipt(third);
  for (const restored of await recover(s)) {
    assert.equal(restored.recordTaxReceipt(third), id);
    await blocked(restored, () => restored.recordTaxReceipt({ ...third, amount: 501 }), /提交身份|冲突/);
    assert.equal(restored.getReceipt(first).date, date);
    assert.equal(restored.getReceipt(second).date, date);
    assert.equal(restored.listReceipts().length, 2);
    assert.equal(restored.getFinancials().actualReceipts, 1000);
    assert.equal(restored.getFinancials().actualTaxReceipts, 500);
    assert.equal(restored.getFinancials().cashReceipts, 1500);
    assert.equal(restored.getReceipt(second).distinctTransaction, undefined);
    assert.equal(restored.getTaxReceipt(id).distinctTransaction, undefined);
    await blocked(restored, () => restored.createReceipt({ ...input, number: next.number }), /编号|已有|存在/);
  }
});

test('S1-04: a full-width internal tax number cannot turn 6,000 into 12,000 or a saved 35,000 into 41,000', async () => {
  const s = createSession();
  const { saleIds: [saleId], settlementIds: [saved] } = await s.loadTeachingScenario({ scenarioId: 'A', stage: 'settled' });
  const [tax] = s.listTaxReceipts(saleId);
  const original = s.getSettlement(saved);
  const retry = { saleId, amount: 6000, date: '2026-07-06', number: 'ＤＥＭＯ－Ｄ６－Ａ－ＴＡＸ', attachments: tax.attachments };
  for (const session of [s, ...await recover(s)]) {
    await blocked(session, () => session.recordTaxReceipt({ ...retry, ...review(tax.id) }), /编号|流水号/);
    assert.equal(session.getFinancials().actualTaxReceipts, 6000);
    assert.equal(session.getOrderFinancials(saleId).actualTaxReceipts, 6000);
    assert.equal(session.previewSettlement(saleId).result, 35000);
    assert.deepEqual(session.getSettlement(saved), original);
  }
});

test('S1-04/07: same submission is idempotent, different bank references permit two genuine 6,000 credits', async () => {
  const { s, saleId, second, tax } = setup();
  const input = { ...tax, submissionId: 'TAX-SUB-1', notes: '模拟到账 A', attachments: [proof] };
  const id = s.recordTaxReceipt(input);
  const alternate = { ...input, ...compact, submissionId: 'TAX-SUB-2', number: 'S1-TAX-2' };
  for (const change of [{ amount: 6001 }, { saleId: second }, { number: 'S1-TAX-X' }, { notes: '不同备注' },
    { bankReference: 'BANK-0002' }, { date: '2026-06-21' }]) {
    await blocked(s, () => s.recordTaxReceipt({ ...input, ...change }), /提交身份|冲突/);
  }
  await blocked(s, () => s.recordTaxReceipt(alternate));
  await blocked(s, () => s.recordTaxReceipt({ ...alternate, ...review(id) }));
  await blocked(s, () => s.recordTaxReceipt({ ...alternate, amount: 6001 }), /冲突/);
  await blocked(s, () => s.recordTaxReceipt({ ...alternate, saleId: second }), /冲突.*订单/);
  assert.equal(s.getFinancials().actualTaxReceipts, 6000);
  assert.equal(s.getOrderFinancials(second).actualTaxReceipts, 0);
  const third = { ...alternate, bankReference: 'BANK-0002' };
  const otherId = s.recordTaxReceipt(third);
  for (const session of [s, ...await recover(s)]) {
    const before = await state(session);
    assert.equal(session.recordTaxReceipt(input), id);
    assert.equal(session.recordTaxReceipt(third), otherId);
    assert.deepEqual(await state(session), before);
    assert.equal(session.listTaxReceipts(saleId).length, 2);
    assert.equal(session.getFinancials().actualTaxReceipts, 12000);
    assert.equal(session.getTaxReceipt(id).account, bank.account);
    assert.equal(await session.getTaxReceipt(id).attachments[0].text(), await proof.text());
    await blocked(session, () => session.recordTaxReceipt({ ...alternate, submissionId: 'TAX-SUB-3' }));
  }
});

test('S1-03/04: one complete incoming bank identity cannot be used in both receipt and tax ledgers in either order', async () => {
  for (const taxFirst of [true, false]) {
    const { s, receipt, tax } = setup();
    const receive = () => s.createReceipt({ ...receipt, ...compact });
    const refund = () => s.recordTaxReceipt(tax);
    if (taxFirst) refund(); else receive();
    await blocked(s, taxFirst ? receive : refund);
    assert.equal(s.getFinancials().cashReceipts, taxFirst ? 6000 : 2500);
    await recover(s);
  }
});

test('S1-03/07: normalized payment matches block both entry points, audited B1 exceptions remain recoverable', async () => {
  const { s, saleId, payment } = setup();
  const applicationId = s.createPaymentApplication({ payeeId: payment.payeeId, number: 'S1-AP', purpose: '合成费用', date,
    lines: [{ saleId, amount: 5000, type: 'direct' }] }, { submit: true });
  s.approvePaymentApplication(applicationId);
  const id = s.recordExceptionalPayment({ ...payment, paymentMethod: '银行转账' });
  const input = { ...payment, ...compact, number: 'S1-OUT-2' };
  await blocked(s, () => s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' }));
  const independent = createSession();
  await independent.importDemoState(await s.exportDemoState());
  independent.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, bankReference: undefined });
  assert.equal(independent.getFinancials().actualPayments, 5000);
  assert.equal(independent.listActualPayments().length, 2);
  await recover(independent);
  await blocked(s, () => s.recordPayment(applicationId, { paymentMethod: '银行转账', ...input, bankReference: 'ｂａｎｋ－０００１' }));
  await blocked(s, () => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, confirmDistinct: true, distinctReason: reason }));
  assert.equal(s.getPaymentApplication(applicationId).remainingAmount, 5000);
  assert.equal(s.getFinancials().actualPayments, 2500);
  const second = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, confirmDistinct: true, distinctReason: reason, reviewedPaymentIds: [id] });
  await blocked(s, () => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, bankReference: 'OTHER', number: 'Ｓ１－ＯＵＴ' }));
  for (const session of await recover(s)) {
    assert.equal(session.getFinancials().actualPayments, 5000);
    assert.deepEqual(session.getActualPayment(second).distinctTransaction.relatedPaymentIds, [id]);
    assert.equal(session.getActualPayment(second).distinctTransaction.reason, reason);
    await blocked(session, () => session.recordPayment(applicationId, { ...input, paymentMethod: '银行转账' }));
  }
  const legacy = await s.exportDemoState();
  for (const row of legacy.state.tables.payments) delete row.identityVersion;
  for (const session of await recover(s, legacy)) {
    assert.equal(session.getActualPayment(second).distinctTransaction.reason, reason);
    assert.equal(session.getFinancials().actualPayments, 5000);
  }
  delete legacy.state.tables.payments[1].distinctTransaction;
  await rejectedArchive(s, legacy);
});

test('S1-07: historical cash without bank identifiers remains counted and permits independent new registrations', async () => {
  const { s, receipt, tax } = setup();
  const first = s.createReceipt({ ...receipt, account: '', bankReference: '' });
  const second = s.createReceipt({ ...receipt, number: 'S1-IN-2', account: '', bankReference: '', ...review(first) });
  const refund = s.recordTaxReceipt({ ...tax, account: '', bankReference: '' });
  const legacy = await s.exportDemoState();
  const { receipts, taxReceipts } = legacy.state.tables;
  for (const row of [...receipts, ...taxReceipts]) {
    delete row.identityVersion;
    delete row.distinctTransaction;
  }
  delete taxReceipts[0].account;
  for (const restored of await recover(s, legacy)) {
    assert.equal(restored.getFinancials().cashReceipts, 11000);
    for (const row of [restored.getReceipt(first), restored.getReceipt(second), restored.getTaxReceipt(refund)]) {
      assert.ok(!row.account && !row.bankReference && !row.submissionId && !row.distinctTransaction);
    }
    restored.createReceipt({ ...receipt, number: 'NEW' });
    restored.recordTaxReceipt({ ...tax, number: 'NEW-TAX', bankReference: 'NEW-TAX-REF' });
    assert.equal(restored.getFinancials().actualReceipts, 7500);
    assert.equal(restored.getFinancials().actualTaxReceipts, 12000);
    assert.equal(restored.getFinancials().cashReceipts, 19500);
    await recover(restored);
  }
});

test('S1-07: normalized collisions reject import atomically and preserve the exact unreadable local backup', async () => {
  const { s, receipt, tax, payment } = setup();
  s.createReceipt(receipt);
  s.createReceipt({ ...receipt, ...other, number: 'S1-IN-2' });
  s.recordTaxReceipt({ ...tax, bankReference: 'REF-T', submissionId: 'T1' });
  s.recordTaxReceipt({ ...tax, bankReference: 'REF-T2', number: 'S1-TAX-2', submissionId: 'T2' });
  s.recordExceptionalPayment({ ...payment, paymentMethod: '银行转账' });
  s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, ...other, number: 'S1-OUT-2' });
  const [current] = await recover(s);
  current.createCustomer({ name: '当前数据不能被覆盖' });
  for (const tamper of [
    ({ receipts }) => { receipts[1].account = compact.account; },
    ({ receipts }) => { receipts[1].number = 'Ｓ１－ＩＮ'; },
    ({ taxReceipts }) => { taxReceipts[1].number = 'Ｓ１－ＴＡＸ'; },
    ({ taxReceipts }) => { taxReceipts[1].bankReference = 'ＲＥＦ－Ｔ'; },
    ({ taxReceipts }) => { taxReceipts[1].submissionId = 'T1'; },
    ({ taxReceipts }) => { Object.assign(taxReceipts[0], compact); },
    ({ payments }) => { payments[1].number = 'Ｓ１－ＯＵＴ'; },
    ({ payments }) => { payments[1].account = compact.account; },
  ]) {
    const archive = await s.exportDemoState();
    tamper(archive.state.tables);
    await rejectedArchive(current, archive);
  }
});

test('S1-07: all seven teaching stages retain cash, settlement history and original credentials through import and startup', async () => {
  for (const [scenarioId, stage, received, paid, refunded, results] of [
    ['A', 'prepayment', 30000, 30000, 0, []],
    ['A', 'receivable_ready', 30000, 30000, 0, []],
    ['A', 'settled', 98000, 69000, 6000, [35000]],
    ['A', 'stale', 98000, 71000, 6000, [35000]],
    ['A', 'updated', 98000, 71000, 6000, [35000, 33000]],
    ['B', 'ready', 100000, 51000, 0, []],
    ['FX', 'settled', 68200, 0, 0, []],
  ]) {
    const s = createSession();
    const { settlementIds } = await s.loadTeachingScenario({ scenarioId, stage });
    for (const restored of await recover(s)) {
      const f = restored.getFinancials();
      assert.deepEqual([f.actualReceipts, f.actualPayments, f.actualTaxReceipts], [received, paid, refunded]);
      assert.deepEqual(settlementIds.map(id => restored.getSettlement(id).result), results);
      for (const doc of restored.listTaxReceipts()) {
        assert.ok(!doc.account && !doc.bankReference && !doc.submissionId);
      }
    }
  }
});

test('S1-03/04/07: a retry cannot replace evidence with different bytes under identical metadata', async () => {
  const file = (bytes) => new File([bytes], 'slip.txt', { type: 'text/plain', lastModified: 123 });
  for (const [command, kind] of [['recordTaxReceipt', 'tax'], ['createReceipt', 'receipt'], ['recordExceptionalPayment', 'payment']]) {
    const world = setup();
    const input = { ...world[kind], submissionId: 'S1-' + kind, attachments: [file('aaa')] };
    const original = world.s[command](input);
    assert.equal(world.s[command](input), original);
    const changed = { ...input, attachments: [file('bbb')] };
    assert.throws(() => world.s[command](changed), /提交身份/);
    for (const session of [world.s, ...await recover(world.s)]) {
      assert.equal(session[command](input), original);
      await session.prepareSubmissionAttachments(changed);
      await blocked(session, () => session[command](changed), /提交身份/);
      const reselected = { ...input, attachments: [file('aaa')] };
      await session.prepareSubmissionAttachments(reselected);
      assert.equal(session[command](reselected), original);
      if (kind === 'payment') await blocked(session, () => session[command]({ ...input, reason: '新的补录说明' }), /提交身份/);
    }
  }
});

test('S1-03/07: an old exceptional payment can be retried without inventing a new bank reference', async () => {
  const { s, payment } = setup();
  const input = { ...payment, bankReference: undefined, submissionId: 'S1-LEGACY-PAYMENT' };
  const id = s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' });
  const backup = await s.exportDemoState();
  const [row] = backup.state.tables.payments;
  delete row.identityVersion;
  row.bankReference = row.number;
  for (const session of await recover(s, backup)) {
    assert.equal(session.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' }), id);
    await blocked(session, () => session.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, bankReference: 'OTHER' }), /提交身份/);
    assert.equal(session.getFinancials().actualPayments, 2500);
    assert.deepEqual(await state(session), backup.state);
  }
});
