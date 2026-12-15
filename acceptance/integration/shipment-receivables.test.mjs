import test from 'node:test';
import assert from 'node:assert/strict';
import {createSession} from '../../src/demo-acceptance-adapter.mjs';

// D3 acceptance boundary. All methods use the UI's real session.
// createShipment({saleId,number,date,currency,rate,amount,description,attachments}) -> id
// getShipment(id), listShipments()
// createReceivable({saleId,number,date,sourceType:'shipment'|'sale',shipmentIds?:[],currency,rate,
//   adjustments?:[{amount,reason}],attachments}) -> draft id; source amount is derived, not supplied.
// confirmReceivable(id), getReceivable(id), listReceivables()
// getReceivable returns {status:'draft'|'confirmed',sourceAmount,amount,currency,rate,shipmentIds}.
// getOrderFinancials(id): existing fields + shippedAmount, receivableAmount (CNY).
// getFinancials(): existing fields + receivableAmount (CNY).
// Drafts never count as confirmed receivables. Default confirmation of overlapping source must reject;
// deliberate exceptions, if supported, must require separate explicit acknowledgement and explanation.
const date='2026-06-01';
async function setup(s, currency='CNY', rate=1){
  await s.setRole('employeeA');
  const customerId=await s.createCustomer({name:'D3演示客户',type:'customer',code:'D3-C'});
  const ids=[];
  for(const number of ['A','B']){
    const id=await s.createSale({customerId,number:'DEMO-D3-'+number,amount:100000,currency,rate});
    await s.submitSale(id);await s.setRole('owner');await s.approveSale(id);await s.setRole('employeeA');ids.push(id);
  }
  return ids;
}
const shipment=(s,saleId,number,amount,currency='CNY',rate=1)=>s.createShipment({saleId,number,date,currency,rate,amount,description:'模拟出运',attachments:[]});
const receivable=(s,saleId,number,shipmentIds,adjustments=[],currency='CNY',rate=1)=>s.createReceivable({saleId,number,date,sourceType:'shipment',shipmentIds,adjustments,currency,rate,attachments:[]});
async function finance(s,id,shipped,receivableAmount){
  const f=await s.getOrderFinancials(id);
  assert.equal(f.shippedAmount,shipped);
  assert.equal(f.receivableAmount,receivableAmount);
  assert.equal(f.actualReceipts,0);
  assert.equal(f.actualPayments,0);
}
test('D3: split shipment, independent receivable drafts, signed adjustments, confirmation and duplicate-source protection',async()=>{
  const s=await createSession(),[a,b]=await setup(s);
  const first=await shipment(s,a,'DEMO-SHIP-A1',60000);
  const second=await shipment(s,a,'DEMO-SHIP-A2',40000);
  const other=await shipment(s,b,'DEMO-SHIP-B1',100000);
  await assert.rejects(async()=>{await receivable(s,a,'DEMO-CROSS',[first,other])});
  const r1=await receivable(s,a,'DEMO-INV-A1',[first],[{amount:3000,reason:'客户承担额外费用'},{amount:-1000,reason:'约定优惠'}]);
  const d=await s.getReceivable(r1);
  assert.equal(d.sourceAmount,60000);assert.equal(d.amount,62000);assert.equal(d.status,'draft');
  await assert.rejects(async()=>s.confirmReceivable(r1));
  await s.setRole('employeeB');
  await assert.rejects(async()=>s.getReceivable(r1));
  await assert.rejects(async()=>s.getShipment(first));
  await s.setRole('owner');
  await finance(s,a,100000,0);
  await s.confirmReceivable(r1);
  await finance(s,a,100000,62000);
  const r2=await receivable(s,a,'DEMO-INV-A2',[second]);
  await s.confirmReceivable(r2);
  await finance(s,a,100000,102000);
  const f=await s.getFinancials();assert.equal(f.receivableAmount,102000);assert.equal(f.actualReceipts,0);
  // Either block duplicate creation or block default confirmation; existing totals must stay unchanged.
  await assert.rejects(async()=>{const dup=await receivable(s,a,'DEMO-DUP',[first]);await s.confirmReceivable(dup)});
  await assert.rejects(async()=>s.confirmReceivable(r1));
  await finance(s,a,100000,102000);
  await finance(s,b,100000,0);
});
test('D3: direct sales source, no shipment prerequisite, no implicit receipt, prevent overlapping sources',async()=>{
  const s=await createSession(),[a,b]=await setup(s);
  const direct=await s.createReceivable({saleId:a,number:'DEMO-DIRECT',date,sourceType:'sale',currency:'CNY',rate:1,adjustments:[{amount:-5000,reason:'实际交付差异'}],attachments:[]});
  assert.equal((await s.getReceivable(direct)).sourceAmount,100000);
  await s.setRole('owner');await finance(s,a,0,0);
  await s.confirmReceivable(direct);await finance(s,a,0,95000);
  const later=await shipment(s,a,'DEMO-SHIP-LATER',95000);
  await assert.rejects(async()=>{const dup=await receivable(s,a,'DEMO-DIRECT-DUP',[later]);await s.confirmReceivable(dup)});
  await finance(s,a,95000,95000);
  // A single receivable can combine two shipments of the same order.
  const b1=await shipment(s,b,'DEMO-SHIP-B1',30000),b2=await shipment(s,b,'DEMO-SHIP-B2',70000);
  const combined=await receivable(s,b,'DEMO-INV-B',[b1,b2]);
  assert.equal((await s.getReceivable(combined)).sourceAmount,100000);
  await s.confirmReceivable(combined);await finance(s,b,100000,100000);
  assert.equal((await s.getFinancials()).receivableAmount,195000);
});
test('D3: preserve original currency and per-document rates; reject mixed-order/invalid amounts without changing finance',async()=>{
  const s=await createSession(),[a]=await setup(s,'USD',6.7);
  const first=await shipment(s,a,'DEMO-SHIP-FX',1000,'USD',6.7);
  await assert.rejects(async()=>shipment(s,a,'DEMO-SHIP-FX',1000,'USD',6.7));
  await assert.rejects(async()=>shipment(s,a,'DEMO-SHIP-NEG',-1000,'USD',6.7));
  await assert.rejects(async()=>receivable(s,a,'DEMO-INV-NEG',[first],[{amount:-2000,reason:'超出原额'}],'USD',6.8));
  const r=await receivable(s,a,'DEMO-INV-FX',[first],[{amount:100,reason:'客户承担费用'}],'USD',6.8);
  const d=await s.getReceivable(r);assert.equal(d.sourceAmount,1000);assert.equal(d.amount,1100);assert.equal(d.currency,'USD');assert.equal(d.rate,6.8);
  await s.setRole('owner');await s.confirmReceivable(r);
  await finance(s,a,6700,7480);
  assert.equal((await s.getShipment(first)).rate,6.7);
  await s.reset();await s.setRole('owner');assert.equal((await s.getFinancials()).receivableAmount,0);
  assert.equal((await s.listShipments()).length,0);assert.equal((await s.listReceivables()).length,0);
});
