import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

const date = '2026-06-10';
const attachment = new File(['B1 synthetic payment evidence'], 'synthetic-b1-bank.txt', { type: 'text/plain', lastModified: 10 });

async function world() {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'B1 模拟客户', type: 'customer' });
  const supplierId = s.createCustomer({ name: 'B1 模拟供应商', type: 'supplier' });
  const otherSupplierId = s.createCustomer({ name: 'B1 另一模拟供应商', type: 'supplier' });
  const saleId = sale(s, customerId, 'B1-PAY-SALE');
  return { s, customerId, supplierId, otherSupplierId, saleId };
}

function sale(s, customerId, number, author = 'employeeA') {
  s.setRole(author);
  const id = s.createSale({ number, customerId, amount: 12000, currency: 'CNY', rate: 1, date }, { submit: true });
  s.setRole('owner');
  s.approveSale(id);
  return id;
}

function purchase({ s, saleId, supplierId }, number, amount, options = {}) {
  const { author = 'owner', ...fields } = options;
  s.setRole(author);
  const id = s.createPurchase({
    number, saleId, supplierId, amount, date, description: 'B1 模拟采购合同', attachments: [attachment], ...fields,
  }, { submit: true });
  s.setRole('owner');
  s.approvePurchase(id);
  return id;
}

function approvedApp({ s, saleId, supplierId }, number, amount, options = {}) {
  const { purchaseId, author = 'owner', payeeId = supplierId, currency = 'CNY', rate = 1 } = options;
  s.setRole(author);
  const id = s.createPaymentApplication({
    number, payeeId, date, purpose: 'B1 模拟付款', currency, rate,
    lines: [{ type: purchaseId ? 'goods' : 'direct', saleId, purchaseId, amount }],
  }, { submit: true });
  s.setRole('owner');
  s.approvePaymentApplication(id);
  return { applicationId: id, lineId: s.getPaymentApplication(id).lines[0].id, amount };
}

function earlyPayment({ s, saleId, supplierId }, { purchaseId, amount = 5000, fee = 20, facts } = {}) {
  const id = s.recordExceptionalPayment({ paymentMethod: '银行转账',
    number: 'B1-INTERNAL-EXCEPTION', bankReference: 'B1-BANK-EXCEPTION', account: 'B1 模拟付款账户',
    payeeId: supplierId, amount, fee, date, reason: '款已付，采购和付款手续待补', attachments: [attachment], ...facts,
  });
  const shareId = s.allocateExceptionalPayment(id, { type: 'goods', saleId, purchaseId, amount, reason: '业务确认归属' });
  return { id, shareId };
}

function testCash(s, payment, fee, total) {
  const facts = s.getFinancials();
  assert.equal(facts.actualPayments, payment);
  assert.equal(facts.paymentFees, fee);
  assert.equal(facts.cashPayments, total);
}

test('B1-05: 5,000 assigned completely to an order can later pay two approved applications', async () => {
  const w = await world();
  const { s, saleId } = w;
  const { id, shareId } = earlyPayment(w);
  assert.equal(s.getActualPayment(id).unallocatedAmount, 0);
  const p1 = purchase(w, 'B1-PURCHASE-3000', 3000, { author: 'employeeA' });
  const p2 = purchase(w, 'B1-PURCHASE-2000', 2000, { author: 'employeeA' });
  const a = approvedApp(w, 'B1-APP-3000', 3000, { purchaseId: p1, author: 'employeeA' });
  const b = approvedApp(w, 'B1-APP-2000', 2000, { purchaseId: p2, author: 'employeeA' });
  const children = s.splitPaymentAllocation(shareId, { portions: [a, b], reason: '两张审批后补原银行事实' });

  assert.equal(s.listActualPayments().length, 1);
  testCash(s, 5000, 20, 5020);
  assert.equal(s.getOrderFinancials(saleId).actualGoodsPayments, 5000);
  assert.equal(s.getFinancials().unallocatedPayments, 0);
  for (const [app, purchaseId] of [[a, p1], [b, p2]]) {
    assert.equal(s.getPurchase(purchaseId).paidAmount, app.amount);
    assert.equal(s.getPurchase(purchaseId).unpaidAmount, 0);
    assert.equal(s.getPaymentApplication(app.applicationId).remainingAmount, 0);
    assert.equal(s.getPaymentApplication(app.applicationId).records[0].amount, app.amount);
  }
  const original = s.getActualPayment(id);
  assert.deepEqual(original.allocations.map(({ id, status, amount, splitFromId }) => [id, status, amount, splitFromId]), [
    [shareId, 'reversed', 5000, undefined], [children[0], 'active', 3000, shareId], [children[1], 'active', 2000, shareId],
  ]);
  assert.equal(original.allocations[0].history[0].reason, '业务确认归属');
  assert.equal(original.allocations[0].reversal.reason, '两张审批后补原银行事实');
  assert.equal(original.bankReference, 'B1-BANK-EXCEPTION');
  assert.equal(original.attachments[0].name, attachment.name);

  const reopened = createSession();
  await reopened.importDemoState(await s.exportDemoState());
  assert.deepEqual(reopened.getActualPayment(id).allocations, original.allocations);
  assert.equal(await reopened.getActualPayment(id).attachments[0].text(), 'B1 synthetic payment evidence');
  testCash(reopened, 5000, 20, 5020);
  reopened.setRole('employeeA');
  for (const own of [a, b]) {
    const [part] = reopened.getPaymentApplication(own.applicationId).records;
    assert.equal(part.amount, own.amount);
    assert.equal(part.originalAccessible, false);
    assert.equal(part.fee, undefined);
    assert.equal(part.account, undefined);
    assert.equal(part.reference, undefined);
    assert.deepEqual(part.attachments, []);
    assert.throws(() => reopened.getActualPayment(id));
    assert.throws(() => reopened.splitPaymentAllocation(children[0], { portions: [own], reason: '无权' }));
  }
  reopened.setRole('employeeB');
  assert.throws(() => reopened.getPaymentApplication(a.applicationId));
  assert.throws(() => reopened.getPaymentApplication(b.applicationId));
});

test('B1-06: two later applications can split the same completely paid purchase', async () => {
  const w = await world();
  const { s, saleId } = w;
  const purchaseId = purchase(w, 'B1-ONE-PURCHASE', 5000);
  const { id, shareId } = earlyPayment(w, { purchaseId });
  const a = approvedApp(w, 'B1-SAME-PURCHASE-3000', 3000, { purchaseId });
  const b = approvedApp(w, 'B1-SAME-PURCHASE-2000', 2000, { purchaseId });
  s.splitPaymentAllocation(shareId, { portions: [a, b], reason: '同采购下核实为两份申请' });

  assert.equal(s.getPurchase(purchaseId).paidAmount, 5000);
  assert.equal(s.getPurchase(purchaseId).unpaidAmount, 0);
  assert.equal(s.getActualPayment(id).unallocatedAmount, 0);
  assert.equal(s.getOrderFinancials(saleId).actualPayments, 5000);
  assert.equal(s.getPaymentApplication(a.applicationId).remainingAmount, 0);
  assert.equal(s.getPaymentApplication(b.applicationId).remainingAmount, 0);
  testCash(s, 5000, 20, 5020);
  assert.throws(() => s.splitPaymentAllocation(shareId, { portions: [a, b], reason: '重复提交' }), /找不到可拆分的有效付款明细/);
});

test('B1-07: formal collection blocks splitting, and invalid multi-row plans roll back atomically', async () => {
  const w = await world();
  const { s, saleId, customerId, otherSupplierId } = w;
  const { id, shareId } = earlyPayment(w);
  const invoice = s.createReceivable({ saleId, number: 'B1-SPLIT-RECEIVABLE', sourceType: 'sale', currency: 'CNY', rate: 1, date });
  s.confirmReceivable(invoice);
  const [collectionId] = s.confirmCollections([{ fundAllocationId: shareId, receivableId: invoice, amount: 5000 }]);
  const preview = s.previewSettlement(saleId);
  const settlementId = s.saveSettlement(saleId, { number: 'B1-SPLIT-SAVED', date, expectedSourceRevision: preview.sourceRevision });
  assert.equal(s.getSettlement(settlementId).goodsPayments, 5000);

  const purchaseId = purchase(w, 'B1-SPLIT-SAME', 5000);
  const a = approvedApp(w, 'B1-SPLIT-APP1', 3000, { purchaseId });
  const b = approvedApp(w, 'B1-SPLIT-APP2', 2000, { purchaseId });
  assert.throws(() => s.splitPaymentAllocation(shareId, { portions: [a, b], reason: '先验证归集阻止' }), /先在结汇单详情撤销关联，再拆分/);
  s.reverseCollection(collectionId, { reason: '留痕撤销并补入两张申请' });

  const otherPurchase = purchase({ ...w, supplierId: otherSupplierId }, 'B1-WRONG-SUPPLIER', 3000);
  const otherOrder = sale(s, customerId, 'B1-WRONG-ORDER');
  const orderPurchase = purchase({ ...w, saleId: otherOrder }, 'B1-OTHER-ORDER-PURCHASE', 3000);
  const usdPurchase = purchase(w, 'B1-WRONG-CURRENCY', 3000, { currency: 'USD', rate: 7 });
  const problems = [
    [{ ...a, amount: 3001 }, { ...b, amount: 1999 }],
    [a, { ...a, amount: 2000 }],
    [{ amount: 3000, purchaseId: otherPurchase }, b],
    [{ amount: 3000, purchaseId: orderPurchase }, b],
    [{ amount: 3000, purchaseId: usdPurchase }, b],
    [{ ...a, saleId: otherOrder }, b],
    [a, { ...b, lineId: 'wrong-line' }],
    [a, { ...b, amount: 1900 }],
  ];
  const before = (await s.exportDemoState()).state;
  for (const portions of problems) {
    assert.throws(() => s.splitPaymentAllocation(shareId, { portions, reason: '应整批失败' }));
    assert.deepEqual((await s.exportDemoState()).state, before);
  }

  const [first, second] = s.splitPaymentAllocation(shareId, { portions: [a, b], reason: '用已批准的两项手续拆分' });
  const candidates = s.getCollectionCandidates(invoice);
  assert.deepEqual(candidates.map(({ fundAllocationId }) => fundAllocationId).sort(), [first, second].sort());
  s.confirmCollections([{ fundAllocationId: first, receivableId: invoice, amount: 3000 },
    { fundAllocationId: second, receivableId: invoice, amount: 2000 }]);
  assert.equal(s.getSettlement(settlementId).status, 'stale');
  assert.equal(s.getSettlement(settlementId).goodsPayments, 5000);
  assert.equal(s.getCollection(collectionId).status, 'reversed');
  assert.equal(s.getActualPayment(id).allocations[0].collections[0].id, collectionId);
  assert.equal(s.getOrderFinancials(saleId).formalPayments, 5000);
  testCash(s, 5000, 20, 5020);
  const restored = createSession();
  await restored.importDemoState(await s.exportDemoState());
  assert.equal(restored.getCollection(collectionId).status, 'reversed');
  assert.equal(restored.getSettlement(settlementId).goodsPayments, 5000);
});

test('B1-07: foreign-currency split preserves uneven rounded cent ranges and the original remainder', async () => {
  const w = await world();
  const { s, saleId } = w;
  const purchaseId = purchase(w, 'B1-CENT-PURCHASE', 0.03, { currency: 'USD', rate: 6.75 });
  const id = s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'B1-CENT-BANK', payeeId: w.supplierId, amount: 0.04,
    currency: 'USD', rate: 6.75, date, reason: '微额原币拆分' });
  const shareId = s.allocateExceptionalPayment(id, { type: 'goods', saleId, amount: 0.03, reason: '先归订单' });
  const opts = { purchaseId, currency: 'USD', rate: 6.75 };
  const a = approvedApp(w, 'B1-CENT-APP1', 0.01, opts);
  const b = approvedApp(w, 'B1-CENT-APP2', 0.02, opts);
  s.splitPaymentAllocation(shareId, { portions: [a, b], reason: '后补两张美元申请' });
  const reopened = createSession();
  await reopened.importDemoState(await s.exportDemoState());
  const payment = reopened.getActualPayment(id);
  assert.deepEqual(payment.allocations.map(({ amount, cnyAmount }) => [amount, cnyAmount]), [[0.03, 0.20], [0.01, 0.07], [0.02, 0.13]]);
  assert.equal(payment.unallocatedAmount, 0.01);
  assert.equal(payment.unallocatedCnyAmount, 0.07);
  assert.equal(payment.cnyAmount, 0.27);
  assert.equal(reopened.getPurchase(purchaseId).paidAmount, 0.03);
  assert.equal(reopened.getPaymentApplication(a.applicationId).remainingAmount, 0);
  assert.equal(reopened.getPaymentApplication(b.applicationId).remainingAmount, 0);
});

test('B1-08: both entry points identify one bank fact and allow reuse rather than paying again', async () => {
  const w = await world();
  const { s, supplierId } = w;
  const a = approvedApp(w, 'B1-BANK-APP1', 1000);
  const b = approvedApp(w, 'B1-BANK-APP2', 1000);
  const bank = { date, amount: 1000, fee: 5, account: 'B1-MOCK-ACCOUNT-A', bankReference: 'B1-MOCK-REF' };
  const id = s.recordPayment(a.applicationId, { ...bank, paymentMethod: '银行转账' });
  const duplicate = (error) => error.paymentMatches?.[0]?.id === id && /复用/.test(error.message);
  assert.throws(() => s.recordPayment(b.applicationId, { ...bank, paymentMethod: '银行转账' }), duplicate);
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...bank, number: 'B1-DUP-MANUAL', payeeId: supplierId, reason: '补录重复验证' }), duplicate);
  testCash(s, 1000, 5, 1005);
  assert.equal(s.listActualPayments().length, 1);

  const oldShare = s.getActualPayment(id).allocations[0];
  s.splitPaymentAllocation(oldShare.id, { portions: [{ ...a, amount: 700 }, { ...b, amount: 300 }], reason: '银行实付由两张申请共同使用' });
  assert.equal(s.getPaymentApplication(a.applicationId).remainingAmount, 300);
  assert.equal(s.getPaymentApplication(b.applicationId).remainingAmount, 700);
  testCash(s, 1000, 5, 1005);
  const c = approvedApp(w, 'B1-BANK-APP3', 1000);
  const independent = s.recordPayment(c.applicationId, { paymentMethod: '银行转账', ...bank, bankReference: 'B1-DIFFERENT-REF' });
  assert.notEqual(s.getActualPayment(independent).number, s.getActualPayment(id).number);
  testCash(s, 2000, 10, 2010);
  const restored = createSession();
  await restored.importDemoState(await s.exportDemoState());
  assert.throws(() => restored.recordPayment(b.applicationId, { ...bank, paymentMethod: '银行转账' }), duplicate);
});

test('B1-09: account scope, incomplete or conflicting bank facts, reviewed overrides, and retry identities', async () => {
  const w = await world();
  const { s, supplierId, otherSupplierId } = w;
  const input = { number: 'B1-BOOK-A', bankReference: 'B1-REF-SHARED', account: 'B1-ACCT-A',
    date, amount: 1000, fee: 5, payeeId: supplierId, reason: '支付模拟交易' };
  const id = s.recordExceptionalPayment({ ...input, paymentMethod: '银行转账' });
  const second = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-BOOK-B', account: 'B1-ACCT-B' });
  const state = (await s.exportDemoState()).state;
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-BOOK-B', bankReference: 'different' }), /内部登记编号.*已存在/);
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-BOOK-C', amount: 999, payeeId: otherSupplierId }), /冲突.*收款方.*本金/);
  const independent = createSession();
  await independent.importDemoState(await s.exportDemoState());
  independent.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-INDEPENDENT', bankReference: '' });
  assert.equal(independent.listActualPayments().length, 3);
  testCash(independent, 3000, 15, 3015);
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-BOOK-C', confirmDistinct: true }), /核实依据/);
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-BOOK-C', confirmDistinct: true,
    distinctReason: '另一笔资金', reviewedPaymentIds: [second] }), /核对已有实付/);
  assert.deepEqual((await s.exportDemoState()).state, state);

  const third = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...input, number: 'B1-BOOK-C', confirmDistinct: true,
    distinctReason: '银行对账时核实为两条，不同的交易凭证', reviewedPaymentIds: [id] });
  assert.deepEqual(s.getActualPayment(third).distinctTransaction.relatedPaymentIds, [id]);
  assert.equal(s.getActualPayment(third).distinctTransaction.role, 'owner');
  assert.match(s.getActualPayment(third).distinctTransaction.reason, /不同的交易凭证/);
  const noReference = { ...input, number: 'B1-NO-REF', amount: 123, fee: 0, bankReference: '', submissionId: 'B1-RETRY-EXCEPTION' };
  const first = s.recordExceptionalPayment({ ...noReference, paymentMethod: '银行转账' });
  assert.equal(s.recordExceptionalPayment({ ...noReference, paymentMethod: '银行转账' }), first);
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...noReference, amount: 124 }), /提交身份/);
  const app = approvedApp(w, 'B1-RETRY-APP', 111);
  const ordinary = { date, amount: 111, reference: '', submissionId: 'B1-RETRY-APP-NO-REF' };
  const paid = s.recordPayment(app.applicationId, { ...ordinary, paymentMethod: '银行转账' });
  assert.equal(s.recordPayment(app.applicationId, { ...ordinary, paymentMethod: '银行转账' }), paid);
  assert.equal(s.listActualPayments().length, 5);
  testCash(s, 3234, 15, 3249);
  const restored = createSession();
  await restored.importDemoState(await s.exportDemoState());
  assert.equal(restored.recordExceptionalPayment({ ...noReference, paymentMethod: '银行转账' }), first);
  assert.equal(restored.recordPayment(app.applicationId, { ...ordinary, paymentMethod: '银行转账' }), paid);
  assert.deepEqual(restored.getActualPayment(third).distinctTransaction.relatedPaymentIds, [id]);
  testCash(restored, 3234, 15, 3249);
});

test('B1-12: application principal and original fee, account and credential are separately traceable', async () => {
  const w = await world();
  const { s, saleId } = w;
  const { id, shareId } = earlyPayment(w, { amount: 1000, fee: 60 });
  const purchaseId = purchase(w, 'B1-DOC-PURCHASE', 1000, { author: 'employeeA' });
  const app = approvedApp(w, 'B1-DOC-APPLICATION', 1000, { purchaseId, author: 'employeeA' });
  s.linkPaymentAllocation(shareId, { ...app, purchaseId, reason: '补齐申请及采购合同' });

  const [record] = s.getPaymentApplication(app.applicationId).records;
  assert.equal(record.id, id);
  assert.equal(record.amount, 1000);
  assert.equal(record.originalAccessible, true);
  assert.equal(record.feeNotAllocated, true);
  assert.equal(record.fee, 60);
  assert.equal(record.feeCnyAmount, 60);
  assert.equal(record.account, 'B1 模拟付款账户');
  assert.equal(record.attachments[0].name, 'synthetic-b1-bank.txt');
  assert.equal(await record.attachments[0].text(), 'B1 synthetic payment evidence');
  assert.equal(s.getOrderFinancials(saleId).actualPayments, 1000);
  testCash(s, 1000, 60, 1060);
  s.setRole('employeeA');
  const [own] = s.getPaymentApplication(app.applicationId).records;
  assert.equal(own.amount, 1000);
  assert.equal(own.originalAccessible, false);
  assert.equal(own.fee, undefined);
  assert.equal(own.account, undefined);
  assert.deepEqual(own.attachments, []);

  const otherSale = sale(s, w.customerId, 'B1-PRIVATE-FOR-EMPLOYEE-B', 'employeeB');
  const a = approvedApp(w, 'B1-PART-300', 300, { author: 'employeeA' });
  const b = approvedApp({ ...w, saleId: otherSale }, 'B1-PART-200', 200, { author: 'employeeB' });
  const shared = s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'B1-MIXED-EMPLOYEES', bankReference: 'B1-REF-MIXED',
    payeeId: w.supplierId, amount: 500, fee: 8, account: 'B1 两员工原始款项账户', date,
    reason: '同一笔原付款核对到两个员工订单', attachments: [attachment] });
  s.allocateExceptionalPayment(shared, { ...a, saleId, type: 'direct', reason: '归属 A 的订单' });
  s.allocateExceptionalPayment(shared, { ...b, saleId: otherSale, type: 'direct', reason: '归属 B 的订单' });
  for (const [role, ownApp, differentApp] of [['employeeA', a, b], ['employeeB', b, a]]) {
    s.setRole(role);
    const [share] = s.getPaymentApplication(ownApp.applicationId).records;
    assert.equal(share.amount, ownApp.amount);
    assert.equal(share.account, undefined);
    assert.equal(share.fee, undefined);
    assert.equal(share.number, undefined);
    assert.deepEqual(share.attachments, []);
    assert.throws(() => s.getActualPayment(shared));
    assert.throws(() => s.getPaymentApplication(differentApp.applicationId));
  }
});
