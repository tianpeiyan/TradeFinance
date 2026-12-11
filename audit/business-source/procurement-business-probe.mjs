import console from 'node:console';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-session.mjs';
import { createCashUi } from '../../src/cash-ui.mjs';
import { paymentDetails } from '../../src/purchasing-views.mjs';

const date = '2026-06-15';
const evidence = [{ name: 'synthetic-evidence.txt', size: 1 }];
const textOnly = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const financials = s => {
  const all = s.getFinancials();
  return Object.fromEntries(['actualPayments','paymentFees','cashPayments','unallocatedPayments','netCash'].map(k => [k, all[k]]));
};
function world() {
  const s = createSession();
  const customerId = s.createCustomer({ name: '审查模拟客户', type: 'customer' });
  const supplierId = s.createCustomer({ name: '审查模拟供应商', type: 'supplier' });
  const saleId = s.createSale({ customerId, number: 'AUDIT-SALE', date, amount: 10000, currency: 'CNY', rate: 1 }, { submit: true });
  s.approveSale(saleId);
  return { s, customerId, supplierId, saleId };
}
function purchase(w, number, amount, currency = 'CNY', rate = 1) {
  const id = w.s.createPurchase({ saleId: w.saleId, supplierId: w.supplierId, number, date, amount, currency, rate,
    description: '合成审查采购', attachments: evidence }, { submit: true });
  w.s.approvePurchase(id);
  return id;
}
function application(w, number, lines, currency = 'CNY', rate = 1) {
  const id = w.s.createPaymentApplication({ payeeId: w.supplierId, number, date, purpose: '合成审查付款', currency, rate, lines }, { submit: true });
  w.s.approvePaymentApplication(id);
  return id;
}
function fail(operation) {
  try { return { rejected: false, result: operation() }; }
  catch (error) { return { rejected: true, error: error.message }; }
}

const result = { baseline: '22150c496fff0802433570b93ef2186dd0fb24c9', probes: {} };

// A valid late-document scenario: original cash and known order are correct;
// two purchase contracts become available after the full order allocation.
{
  const w = world(), { s } = w;
  const paymentId = s.recordExceptionalPayment({ number: 'AUDIT-LATE-BANK', payeeId: w.supplierId, date,
    amount: 5000, currency: 'CNY', rate: 1, fee: 20, account: '合成账户', reason: '先支付后补采购资料' });
  const shareId = s.allocateExceptionalPayment(paymentId, { type: 'goods', saleId: w.saleId,
    amount: 5000, reason: '总额已知，先确认订单归属' });
  const p1 = purchase(w, 'AUDIT-PC-3000', 3000), p2 = purchase(w, 'AUDIT-PC-2000', 2000);
  const a1 = application(w, 'AUDIT-APP-3000', [{ type: 'goods', purchaseId: p1, amount: 3000 }]);
  const a2 = application(w, 'AUDIT-APP-2000', [{ type: 'goods', purchaseId: p2, amount: 2000 }]);
  const before = JSON.stringify(s.getActualPayment(paymentId));
  const linkFirst = fail(() => s.linkPaymentAllocation(shareId, { purchaseId: p1, applicationId: a1,
    lineId: s.getPaymentApplication(a1).lines[0].id, reason: '补充其中3000的手续' }));
  const linkSecond = fail(() => s.linkPaymentAllocation(shareId, { purchaseId: p2, applicationId: a2,
    lineId: s.getPaymentApplication(a2).lines[0].id, reason: '补充其中2000的手续' }));
  const tryAllocateAgain = fail(() => s.allocateExceptionalPayment(paymentId, { type: 'goods', saleId: w.saleId,
    amount: 3000, purchaseId: p1, reason: '尝试拆出3000' }));
  assert.ok(linkFirst.rejected && linkSecond.rejected && tryAllocateAgain.rejected);
  assert.equal(JSON.stringify(s.getActualPayment(paymentId)), before);
  result.probes.lateSplit = {
    paymentId, shareId, linkFirst, linkSecond, tryAllocateAgain,
    allocation: s.getActualPayment(paymentId).allocations[0],
    unallocated: s.getActualPayment(paymentId).unallocatedAmount,
    publicCorrectionMethods: Object.keys(s).filter(k => /reverse.*payment|split.*payment|amend.*payment|correct.*payment|reallocate.*payment/i.test(k)),
    applications: [a1,a2].map(id => ({ id, remaining: s.getPaymentApplication(id).remainingAmount })),
    company: financials(s), orderPayments: s.getOrderFinancials(w.saleId).actualPayments,
  };
}

// The same dead end also happens with just ONE known procurement contract and
// two later approved applications, so it does not depend on cross-contract scope.
{
  const w = world(), { s } = w;
  const p = purchase(w, 'AUDIT-SINGLE-PC', 5000);
  const paymentId = s.recordExceptionalPayment({ number:'AUDIT-SINGLE-PC-BANK', payeeId:w.supplierId,
    date, amount:5000, currency:'CNY', rate:1, reason:'同合同先付后补两张申请' });
  const shareId = s.allocateExceptionalPayment(paymentId, { type:'goods', purchaseId:p,
    amount:5000, reason:'采购合同和订单已知' });
  const a1 = application(w, 'AUDIT-SINGLE-APP1', [{type:'goods',purchaseId:p,amount:3000}]);
  const a2 = application(w, 'AUDIT-SINGLE-APP2', [{type:'goods',purchaseId:p,amount:2000}]);
  const attempts = [a1,a2].map(applicationId => fail(()=>s.linkPaymentAllocation(shareId,
    {applicationId,lineId:s.getPaymentApplication(applicationId).lines[0].id,reason:'补手续'})));
  assert.ok(attempts.every(r=>r.rejected));
  result.probes.lateSplitOnePurchase = { attempts, purchasePaid:s.getPurchase(p).paidAmount,
    purchaseUnpaid:s.getPurchase(p).unpaidAmount, applicationsRemaining:[a1,a2].map(id=>s.getPaymentApplication(id).remainingAmount),
    company:financials(s), currentShare:s.getActualPayment(paymentId).allocations[0] };
}

// Same bank fact may be registered in separate approved applications and then
// in exceptional capture. Existing per-application duplicate protection works.
{
  const w = world(), { s } = w;
  const a1 = application(w, 'AUDIT-DUP-APP1', [{ type: 'direct', saleId: w.saleId, amount: 2000 }]);
  const a2 = application(w, 'AUDIT-DUP-APP2', [{ type: 'direct', saleId: w.saleId, amount: 2000 }]);
  const fact = { reference: 'AUDIT-SAME-BANK-REFERENCE', date, amount: 1000, currency: 'CNY', rate: 1,
    fee: 5, account: '审查银行账户', attachments: evidence };
  const firstId = s.recordPayment(a1, fact);
  const sameApplication = fail(() => s.recordPayment(a1, fact));
  const afterFirst = financials(s);
  const secondId = s.recordPayment(a2, fact);
  const afterSecond = financials(s);
  const thirdId = s.recordExceptionalPayment({ ...fact, number: fact.reference, payeeId: w.supplierId, reason: '重复导入同一银行流水' });
  const afterThird = financials(s);
  assert.ok(sameApplication.rejected);
  assert.deepEqual([afterFirst.actualPayments, afterSecond.actualPayments, afterThird.actualPayments], [1000, 2000, 3000]);
  result.probes.duplicateFacts = { firstId, secondId, thirdId, sameApplication, afterFirst, afterSecond, afterThird,
    records: s.listActualPayments().map(r => ({ id:r.id, number:r.number, payeeId:r.payeeId, amount:r.amount, fee:r.fee, date:r.date, account:r.account })) };
}

// A linked exceptional payment retains fee/account/evidence in the original;
// application projection replaces its fee with zero and blanks other facts.
{
  const w = world(), { s } = w;
  const p = purchase(w, 'AUDIT-FEE-PC', 1000);
  const a = application(w, 'AUDIT-FEE-APP', [{ type: 'goods', purchaseId: p, amount: 1000 }]);
  const paymentId = s.recordExceptionalPayment({ number: 'AUDIT-FEE-BANK', payeeId: w.supplierId, date,
    amount: 1000, currency: 'CNY', rate: 1, fee: 60, account: '合成付款账户', attachments: evidence, reason: '银行付款后补手续' });
  s.allocateExceptionalPayment(paymentId, { type: 'goods', purchaseId: p, applicationId: a,
    lineId: s.getPaymentApplication(a).lines[0].id, amount: 1000, reason: '已核实对应申请' });
  const original = s.getActualPayment(paymentId), app = s.getPaymentApplication(a);
  const html = paymentDetails(s, app), plain = textOnly(html);
  assert.equal(original.fee, 60); assert.equal(app.records[0].fee, 0);
  assert.equal(original.account, '合成付款账户'); assert.equal(app.records[0].account, '');
  assert.equal(original.attachments.length, 1); assert.equal(app.records[0].attachments.length, 0);
  result.probes.exceptionalProjection = { original: { fee:original.fee, feeCnyAmount:original.feeCnyAmount,
    account:original.account, attachments:original.attachments }, applicationRecord: app.records[0],
    renderedExcerpt: plain.slice(plain.indexOf('实际付款记录'), plain.indexOf('申请附件')),
    company: financials(s), order: s.getOrderFinancials(w.saleId) };
}

// The existing form always captures cash before asking any already-known
// order/purchase/application information; ordinary approved flow is separate.
{
  const w = world(), { s } = w;
  let captured;
  const ui = createCashUi(s, { openDialog:(title,html) => captured={title,html}, finish(){} });
  ui.actions['new-exceptional-payment']();
  const fields = [...captured.html.matchAll(/name="([^"]+)"/g)].map(m=>m[1]);
  assert.ok(!fields.includes('saleId') && !fields.includes('purchaseId') && !fields.includes('applicationId'));
  result.probes.captureForm = { title:captured.title, fields, text:textOnly(captured.html) };
}

// Scope / safeguards: many suppliers on one order; normal approved application
// may contain multiple order/contract lines but only one payee/currency.
{
  const w = world(), { s } = w;
  const p1 = purchase(w, 'AUDIT-MULTI-PC1', 2000);
  const secondSupplier = s.createCustomer({ name:'另一合成供应商', type:'supplier' });
  const p2 = s.createPurchase({ saleId:w.saleId, supplierId:secondSupplier, number:'AUDIT-MULTI-PC2', date,
    amount:3000, currency:'CNY', rate:1, description:'第二家供应商', attachments:evidence }, { submit:true });
  s.approvePurchase(p2);
  const mixedPayee = fail(()=>application(w, 'AUDIT-MULTI-WRONG', [
    { type:'goods', purchaseId:p1, amount:2000 }, { type:'goods', purchaseId:p2, amount:3000 }]));
  const sale2 = s.createSale({ customerId:w.customerId, number:'AUDIT-SALE2', date, amount:20000, currency:'CNY', rate:1 }, {submit:true});
  s.approveSale(sale2);
  const p3 = s.createPurchase({ saleId:sale2, supplierId:w.supplierId, number:'AUDIT-MULTI-PC3', date,
    amount:3000,currency:'CNY',rate:1,description:'第二订单同供应商',attachments:evidence }, {submit:true});
  s.approvePurchase(p3);
  const app = application(w, 'AUDIT-MULTI-APP', [{type:'goods',purchaseId:p1,amount:2000},{type:'goods',purchaseId:p3,amount:3000}]);
  const lines = s.getPaymentApplication(app).lines;
  const payment = s.recordPayment(app,{date,amount:3500,currency:'CNY',rate:1,fee:10,
    allocations:[{lineId:lines[0].id,amount:2000},{lineId:lines[1].id,amount:1500}]});
  assert.ok(mixedPayee.rejected);
  assert.equal(s.getOrderFinancials(w.saleId).actualGoodsPayments,2000);
  assert.equal(s.getOrderFinancials(sale2).actualGoodsPayments,1500);
  result.probes.correctRules = { mixedPayee, oneOrderMultipleSuppliers:s.listPurchases().filter(p=>p.saleId===w.saleId).map(p=>p.supplierId),
    sharedPaymentAllocations:s.getActualPayment(payment).allocations, company:financials(s),
    order1Payments:s.getOrderFinancials(w.saleId).actualGoodsPayments, order2Payments:s.getOrderFinancials(sale2).actualGoodsPayments };
}

console.log(JSON.stringify(result, null, 2));
