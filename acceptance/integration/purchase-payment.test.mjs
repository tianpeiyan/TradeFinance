import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// Public acceptance boundary only; adapter and UI share the actual session.
// Existing D1 operations remain compatible. New create* methods return IDs.
// createPurchase({saleId,supplierId,number,amount,currency,rate,description,depositRate,attachments})
// submitPurchase(id), approvePurchase(id), rejectPurchase(id,reason), getPurchase(id)
// Purchase paidAmount/unpaidAmount use original purchase currency.
// createPaymentApplication({payeeId,number,currency,rate,purpose,lines:[{type:'goods'|'direct'|'indirect',saleId?,purchaseId?,amount}]})
// submitPaymentApplication(id), approvePaymentApplication(id), rejectPaymentApplication(id,reason)
// getPaymentApplication(id) -> {status,paymentStatus:'unpaid'|'partial'|'paid',paidAmount,remainingAmount,lines:[{id,...}]}
// recordPayment(id,{date,amount,currency,rate,allocations?:[{lineId,amount}]}) -> actual record ID.
// Applications use one payee/currency; tests use same-currency actuals. No formal settlement attribution in D2.
// getFinancials(): existing fields + indirectExpenses (CNY).
// getOrderFinancials(saleId): existing fields + payableGoods, actualGoodsPayments, actualDirectExpenses (CNY).
const date='2026-06-01';
async function setup(s,orders) {
  await s.setRole('employeeA');
  const customerId=await s.createCustomer({name:'演示客户D2',code:'D2-C',type:'customer'});
  const supplierId=await s.createCustomer({name:'演示供应商D2',code:'D2-S',type:'supplier'});
  const ids=[];
  for(const [number,amount,currency='CNY',rate=1] of orders){
    const saleId=await s.createSale({customerId,number:'DEMO-'+number,amount:100000,currency:'CNY',rate:1});
    await s.submitSale(saleId);
    await s.setRole('owner');await s.approveSale(saleId);await s.setRole('employeeA');
    const purchaseId=await s.createPurchase({saleId,supplierId,number:'DEMO-'+number+'-1',amount,currency,rate,description:'模拟采购',depositRate:30,attachments:[{name:'synthetic-contract.txt',size:1}]});
    await s.submitPurchase(purchaseId);
    ids.push({saleId,purchaseId,amount});
  }
  return {supplierId,ids};
}
async function company(s,amount,indirect=0){
  const f=await s.getFinancials();assert.equal(f.actualReceipts,0);assert.equal(f.actualPayments,amount);assert.equal(f.indirectExpenses,indirect);
}
async function order(s,id,goods,direct=0){
  const f=await s.getOrderFinancials(id);assert.equal(f.actualGoodsPayments,goods);assert.equal(f.actualDirectExpenses,direct);assert.equal(f.actualPayments,goods+direct);
}
async function application(s,payeeId,number,lines,currency='CNY',rate=1){
  const id=await s.createPaymentApplication({payeeId,number,currency,rate,purpose:'模拟付款',lines});
  await s.submitPaymentApplication(id);
  return id;
}
test('D2: two approved purchases, shared payment, partial allocation, exact balances and no double count',async()=>{
  const s=await createSession();
  const {supplierId,ids:[b,c]}=await setup(s,[['B',20000],['C',30000]]);
  await assert.rejects(async()=>s.approvePurchase(b.purchaseId));
  await s.setRole('owner'); await company(s,0);
  assert.equal((await s.getOrderFinancials(b.saleId)).payableGoods,0);
  await s.approvePurchase(b.purchaseId); await s.approvePurchase(c.purchaseId);
  assert.equal((await s.getOrderFinancials(b.saleId)).payableGoods,20000);
  assert.equal((await s.getOrderFinancials(c.saleId)).payableGoods,30000);
  await s.setRole('employeeA');
  const id=await application(s,supplierId,'DEMO-PAY-B-C',[
    {type:'goods',saleId:b.saleId,purchaseId:b.purchaseId,amount:20000},
    {type:'goods',saleId:c.saleId,purchaseId:c.purchaseId,amount:30000},
  ]);
  await assert.rejects(async()=>s.approvePaymentApplication(id));
  await s.setRole('employeeB');await assert.rejects(async()=>s.getPaymentApplication(id));
  await s.setRole('owner');
  await assert.rejects(async()=>s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:30000,currency:'CNY',rate:1}));
  await s.approvePaymentApplication(id);await company(s,0);
  const pending=await s.getPaymentApplication(id);
  assert.equal(pending.paymentStatus,'unpaid');
  assert.equal(pending.remainingAmount,50000);
  const [bLine,cLine]=pending.lines;
  await assert.rejects(async()=>s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:30000,currency:'CNY',rate:1}));
  await assert.rejects(async()=>s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:30000,currency:'CNY',rate:1,allocations:[{lineId:bLine.id,amount:25000},{lineId:cLine.id,amount:5000}]}));
  await company(s,0);
  await s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:30000,currency:'CNY',rate:1,allocations:[{lineId:bLine.id,amount:20000},{lineId:cLine.id,amount:10000}]});
  await company(s,30000);await order(s,b.saleId,20000);await order(s,c.saleId,10000);
  assert.equal((await s.getPaymentApplication(id)).paymentStatus,'partial');
  assert.equal((await s.getPaymentApplication(id)).remainingAmount,20000);
  assert.equal((await s.getPurchase(b.purchaseId)).unpaidAmount,0);
  assert.equal((await s.getPurchase(c.purchaseId)).unpaidAmount,20000);
  await assert.rejects(async()=>s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:20001,currency:'CNY',rate:1}));
  await company(s,30000);
  // Full remaining amount must allocate automatically, without repetitive user input.
  await s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:20000,currency:'CNY',rate:1});
  await company(s,50000);await order(s,b.saleId,20000);await order(s,c.saleId,30000);
  const final=await s.getPaymentApplication(id);
  assert.equal(final.paymentStatus,'paid');assert.equal(final.remainingAmount,0);assert.equal(final.paidAmount,50000);
  assert.equal((await s.getPurchase(c.purchaseId)).unpaidAmount,0);
  await assert.rejects(async()=>s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:1,currency:'CNY',rate:1}));
  await company(s,50000);
  await s.setRole('employeeA');assert.equal((await s.getPaymentApplication(id)).paymentStatus,'paid');
});
test('D2: direct and indirect expenses, rejected payment, single-line auto allocation and role boundary',async()=>{
  const s=await createSession();const {supplierId,ids:[a]}=await setup(s,[['A',50000]]);
  await s.setRole('owner');await s.approvePurchase(a.purchaseId);
  await s.setRole('employeeA');
  const rejected=await application(s,supplierId,'DEMO-PAY-REJECT',[{type:'goods',saleId:a.saleId,purchaseId:a.purchaseId,amount:1000}]);
  const direct=await application(s,supplierId,'DEMO-PAY-DIRECT',[{type:'direct',saleId:a.saleId,amount:8000}]);
  const indirect=await application(s,supplierId,'DEMO-PAY-INDIRECT',[{type:'indirect',amount:1000}]);
  await s.setRole('owner');await s.rejectPaymentApplication(rejected,'补充依据');
  await s.approvePaymentApplication(direct);await s.approvePaymentApplication(indirect);await company(s,0);
  await assert.rejects(async()=>s.recordPayment(rejected,{ paymentMethod: '银行转账', date,amount:1000,currency:'CNY',rate:1}));
  await s.setRole('employeeA');await assert.rejects(async()=>s.recordPayment(direct,{ paymentMethod: '银行转账', date,amount:8000,currency:'CNY',rate:1}));
  assert.equal((await s.getPaymentApplication(rejected)).status,'rejected');
  await s.setRole('owner');
  await s.recordPayment(direct,{ paymentMethod: '银行转账', date,amount:8000,currency:'CNY',rate:1});
  await s.recordPayment(indirect,{ paymentMethod: '银行转账', date,amount:1000,currency:'CNY',rate:1});
  await company(s,9000,1000);await order(s,a.saleId,0,8000);
  assert.equal((await s.getPurchase(a.purchaseId)).paidAmount,0);
  assert.equal((await s.getPurchase(a.purchaseId)).unpaidAmount,50000);
});
test('D2: original-currency purchase balance and actual CNY rate are independent',async()=>{
  const s=await createSession();const {supplierId,ids:[a]}=await setup(s,[['FX',1000,'USD',6.7]]);
  await s.setRole('owner');await s.approvePurchase(a.purchaseId);
  assert.equal((await s.getOrderFinancials(a.saleId)).payableGoods,6700);
  await s.setRole('employeeA');const id=await application(s,supplierId,'DEMO-PAY-FX',[{type:'goods',saleId:a.saleId,purchaseId:a.purchaseId,amount:1000}],'USD',6.7);
  await s.setRole('owner');await s.approvePaymentApplication(id);
  await s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:400,currency:'USD',rate:6.8});
  assert.equal((await s.getPurchase(a.purchaseId)).unpaidAmount,600);
  await company(s,2720);
  await s.recordPayment(id,{ paymentMethod: '银行转账', date,amount:600,currency:'USD',rate:6.9});
  await company(s,6860);await order(s,a.saleId,6860);
  assert.equal((await s.getPurchase(a.purchaseId)).unpaidAmount,0);
  assert.equal((await s.getPaymentApplication(id)).paymentStatus,'paid');
  assert.equal((await s.getOrderFinancials(a.saleId)).payableGoods,6700);
});
