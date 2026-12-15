import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { demoStorageKey } from '../../src/demo-storage.mjs';
import archiveContract from '../fixtures/archive-contract.cjs';
import {buildV1,collectMiddle,addTail,saveVersion,date,proof} from '../fixtures/r4-world.mjs';

const {CURRENT_BACKUP_VERSION}=archiveContract;
const state=async s=>(await s.exportDemoState()).state;
async function restored(s){
  const backup=await s.exportDemoState(), copy=createSession();
  await copy.importDemoState(backup);
  assert.deepEqual(await state(copy),backup.state);
  return copy;
}
function checkFields(doc){
  for(const key of ['theoreticalRefund','taxBaseGoodsPayments','refundDifference']) assert.equal(doc[key],undefined,key+' must be absent on new settlement');
  for(const key of ['taxDivisor','taxMultiplier','refundReview']) assert.equal(doc.options[key],undefined,key+' must be absent on new settlement');
}
function result(doc,receipts,goods,direct,refund,expected){
  assert.deepEqual([doc.receipts,doc.goodsPayments,doc.directExpenses,doc.actualRefund,doc.result],[receipts,goods,direct,refund,expected]);
}
function company(s,receipts,payments,refund,net){
  const f=s.getFinancials();
  assert.deepEqual([f.actualReceipts,f.actualPayments,f.actualTaxReceipts,f.netCash],[receipts,payments,refund,net]);
  assert.equal(f.indirectExpenses,600);
}
function due(s,id,amount){
  assert.equal(s.getOrderReceivableBalances(id).find(x=>x.currency==='USD').outstandingAmount,amount);
}
function row(state,id){return state.tables.settlements.find(x=>x.id===id);}
async function unchanged(s,fn){
  const before=await state(s);
  await assert.rejects(async()=>fn());
  assert.deepEqual(await state(s),before);
}

test('R4 T20-T23 | full R0 chain, partial scope, two saved versions, real refunds and immutable history',async()=>{
  const w=buildV1(),{s,a,b,pa,tailApp,firstPayment,costA,supplierId,customerId}=w;
  assert.deepEqual(w.beforeLink,{actualPayments:18000,unboundGoodsPayments:18000});
  assert.deepEqual(w.afterLink,{actualPayments:18000,unboundGoodsPayments:0});
  company(s,70640,42300,2300,30640);
  assert.equal(s.getFinancials().receivableAmount,104650);
  result(s.previewSettlement(a),41880,18000,1800,1500,23580);
  result(s.previewSettlement(b),28760,21000,900,800,7660);
  // Preserve the existing partial-settlement contract: formal collections
  // remain included; the later uncollected order receipt may be excluded.
  const partial=await restored(s);
  const chosen=[firstPayment,costA].map(id=>partial.getActualPayment(id).allocations[0]).map(share=>({
    fundAllocationId:share.id,amount:share.amount,reason:'Explicit scope'
  }));
  const p=saveVersion(partial,a,'R4-PARTIAL',{includedUncollected:chosen});
  result(p,21000,18000,1800,1500,2700);
  assert.equal(p.scope.excludedReceipts,20880);
  assert.equal(p.scope.excludedPayments,0);
  assert.equal(p.scope.cashDifference,23580);
  company(partial,70640,42300,2300,30640);
  result(partial.previewSettlement(a),41880,18000,1800,1500,23580);
  await unchanged(partial,()=>partial.previewSettlement(a,{includedUncollected:[...chosen,chosen[0]]}));
  // Continue the separate normal full-order flow.
  collectMiddle(w);
  due(s,a,4000);due(s,b,1000);
  assert.equal(s.getOrderFinancials(a).unpaidGoods,24000);
  assert.equal(s.getOrderFinancials(a).pendingGoodsPayments,24000);
  assert.equal(s.getPurchase(pa).unpaidAmount,24000);
  assert.equal(s.getPaymentApplication(tailApp).remainingAmount,24000);
  const v1=saveVersion(s,a,'R4-A-V1'), b1=saveVersion(s,b,'R4-B-V1');
  result(v1,41880,18000,1800,1500,23580);
  result(b1,28760,21000,900,800,7660);
  assert.equal(v1.scope.provisional,true);assert.equal(b1.scope.provisional,true);
  assert.deepEqual(v1.obligations.filter(x=>x.kind==='receivable'&&x.amount>0).map(x=>[x.receivableLineId,x.amount]),[[w.two.a,4000]]);
  assert.deepEqual(b1.obligations.filter(x=>x.kind==='receivable'&&x.amount>0).map(x=>[x.receivableLineId,x.amount]),[[w.two.b,1000]]);
  assert.equal(v1.obligations.find(x=>x.kind==='goods').cnyAmount,24000);
  assert.equal(v1.obligations.filter(x=>x.kind==='authorization').reduce((sum,x)=>sum+x.cnyAmount,0),24000);
  assert.ok(v1.formalSources.filter(x=>x.kind==='receipt').every(x=>[w.one.a,w.two.a].includes(x.receivableLineId)));
  assert.ok(b1.formalSources.filter(x=>x.kind==='receipt').every(x=>[w.one.b,w.two.b].includes(x.receivableLineId)));
  const historical=await state(s);
  const savedRevision=s.getSettlementSourceRevision(a);
  // Rename master data after saving; the old customer name and payee's bank
  // information remain as originally saved, not current master data.
  s.updateCustomer(customerId,{name:'R4 合成客户改名'});
  s.updateCustomer(supplierId,{name:'R4 合成供应商改名',type:'supplier',accountName:'R4 changed beneficiary',accountNumber:'000999',bankName:'R4 changed bank'});
  addTail(w);
  await unchanged(s,()=>s.saveSettlement(a,{date,number:'R4-STALE-REJECT',expectedSourceRevision:savedRevision}));
  company(s,106140,66600,2800,42340);
  due(s,a,0);due(s,b,0);
  assert.equal(s.getOrderFinancials(a).unpaidGoods,0);
  assert.equal(s.getOrderFinancials(a).pendingGoodsPayments,0);
  assert.equal(s.listReceipts().length,3);
  assert.equal(s.listActualPayments().length,7);
  assert.equal(s.listTaxReceipts().length,3);
  const summary=s.listOrderCashSummaries();
  assert.deepEqual([summary.get(a).currentCashDifference,summary.get(b).currentCashDifference],[28180,14760]);
  const v2=saveVersion(s,a,'R4-A-V2'), b2=saveVersion(s,b,'R4-B-V2');
  result(v2,70280,42000,2100,2000,28180);
  result(b2,35860,21000,900,800,14760);
  assert.equal(v2.version,2);assert.equal(b2.version,2);
  assert.equal(v2.result+b2.result-s.getFinancials().netCash,600);
  assert.equal(s.getSettlement(v1.id).status,'stale');
  assert.equal(s.getSettlement(b1.id).status,'stale');
  assert.equal(s.getSettlement(v1.id).customerName,'R4 合成客户');
  assert.equal(v2.customerName,'R4 合成客户改名');
  const paymentV1=v1.includedSources.find(x=>x.sourceId===firstPayment);
  assert.equal(paymentV1.payeeAccountName,'R4 original beneficiary');
  assert.equal(paymentV1.payeeAccount,'000420');
  assert.equal(paymentV1.payeeBank,'R4 original bank');
  const final=await state(s);
  assert.deepEqual(row(final,v1.id),row(historical,v1.id));
  assert.deepEqual(row(final,b1.id),row(historical,b1.id));
  assert.equal(s.getSettlement(v1.id).result,23580);
  assert.equal(s.getSettlement(b1.id).result,7660);
  const copy=await restored(s);
  company(copy,106140,66600,2800,42340);
  assert.deepEqual(copy.listSettlements(a).map(x=>x.result),[23580,28180]);
  assert.deepEqual(copy.listSettlements(b).map(x=>x.result),[7660,14760]);
  assert.equal(await copy.getTaxReceipt(w.taxA).attachments[0].text(),await proof.text());
  assert.equal(copy.getActualPayment(firstPayment).payeeAccount,'000420');
  // Saving settlement is a report, not a cash event.
  assert.deepEqual((await state(copy)).tables.receipts,final.tables.receipts);
  assert.deepEqual((await state(copy)).tables.payments,final.tables.payments);
  for(const doc of [p,v1,b1,v2,b2,copy.previewSettlement(a)]) checkFields(doc);
  assert.equal((await copy.exportDemoState()).schemaVersion,CURRENT_BACKUP_VERSION);
});

test('R4 T24-T26 | genuine V4 historical estimates survive V5 without any rewrite; new snapshots contain actual refunds only',async()=>{
  const raw=await readFile(new URL('../fixtures/r4/legacy-v4-settlements.json',import.meta.url),'utf8'), old=JSON.parse(raw);
  assert.equal(old.schemaVersion,4);
  const s=createSession();await s.importDemoState(old);
  // Only the envelope version must change. Do not touch any old saved fields.
  const upgraded=await s.exportDemoState();
  assert.deepEqual(upgraded.state,old.state);
  const storageMap=new Map([[demoStorageKey,raw]]);
  const storage={getItem:k=>storageMap.get(k)??null,setItem:(k,v)=>storageMap.set(k,v),removeItem:k=>storageMap.delete(k)};
  const automatic=createSession({storage});
  assert.equal(automatic.demoSaveStatus.phase,'saved');
  assert.deepEqual(await state(automatic),old.state);
  const saleId=s.listSales()[0].id;
  const [one,two]=s.listSettlements(saleId);
  assert.deepEqual([one.theoreticalRefund,one.actualRefund,one.refundDifference,one.result],[10400,9500,900,24980]);
  assert.deepEqual([two.theoreticalRefund,two.actualRefund,two.refundDifference,two.result],[18080,10400,7680,25880]);
  assert.deepEqual([two.options.taxDivisor,two.options.taxMultiplier,two.options.refundReview],[1,0.2,'Historical custom parameters']);
  const historicalCash=s.getFinancials();
  const current=saveVersion(s,saleId,'R4-NEW-FROM-LEGACY');
  result(current,42600,90400,0,10400,-37400);
  assert.deepEqual(s.getFinancials(),historicalCash);
  assert.deepEqual((await state(s)).tables.settlements.slice(0,2),old.state.tables.settlements);
  const copy=await restored(s);
  assert.deepEqual(copy.listSettlements(saleId).map(x=>x.result),[24980,25880,-37400]);
  assert.equal(copy.getSettlement(one.id).options.refundReview,'Historical comparison only');
  assert.equal(copy.getSettlement(two.id).theoreticalRefund,18080);
  assert.equal(await copy.listTaxReceipts(saleId)[0].attachments[0].text(),'S2 synthetic order evidence');
  const bad=await copy.exportDemoState();
  bad.state.tables.settlements[1].options.taxDivisor=0;
  await unchanged(copy,()=>copy.importDemoState(bad));
  const partial=await copy.exportDemoState();
  partial.state.tables.settlements[0].options.taxMultiplier=undefined;
  await unchanged(copy,()=>copy.importDemoState(JSON.parse(JSON.stringify(partial))));
  checkFields(current);
  checkFields(copy.getSettlement(current.id));
  assert.equal(upgraded.schemaVersion,CURRENT_BACKUP_VERSION);
  assert.equal(automatic.getOriginalDemoBackup(),raw);
});

test('R4 T32 | rounded debt, actual cash slices and company-only bank fees remain separate in settlement',async()=>{
  const s=createSession(),customerId=s.createCustomer({name:'R4 rounding customer'});
  const fx={date,currency:'USD',rate:7.5};
  const sale=(number)=>{
    const id=s.createSale({...fx,customerId,number,amount:100.01},{submit:true});
    s.approveSale(id);return id;
  };
  const a=sale('R4-FX-A'),b=sale('R4-FX-B');
  const sh=s.createShipment({...fx,number:'R4-FX-SHIP',lines:[{saleId:a,mode:'amount',amount:100.01},{saleId:b,mode:'amount',amount:100.01}]});
  const ar=s.createReceivable({...fx,number:'R4-FX-AR',lines:s.getShipment(sh).lines.map(x=>({saleId:x.saleId,sourceType:'shipment',shipmentLineIds:[x.id]}))});
  s.confirmReceivable(ar);
  const lines=s.getReceivable(ar).lines;
  s.createReceipt({...fx,customerId,number:'R4-FX-BANK',amount:200.02,allocations:lines.map(x=>({saleId:x.saleId,amount:100.01,collections:[{receivableId:ar,receivableLineId:x.id,amount:100.01}]}))});
  s.recordExceptionalPayment({date,number:'R4-FX-COST',amount:10,fee:1,payeeName:'Synthetic expense',paymentMethod:'银行转账',allocations:[{saleId:a,type:'direct',amount:10}]});
  assert.equal(s.getFinancials().receivableAmount,1500.16);
  assert.equal(s.getReceivableFinancials(ar).outstandingAmount,0);
  assert.equal(s.getFinancials().actualReceipts,1500.15);
  assert.equal(s.getFinancials().actualPayments,10);
  assert.equal(s.getFinancials().paymentFees,1);
  assert.equal(s.getFinancials().cashPayments,11);
  assert.equal(s.getFinancials().netCash,1489.15);
  const av=saveVersion(s,a,'R4-FX-A-V1'),bv=saveVersion(s,b,'R4-FX-B-V1');
  result(av,750.08,0,10,0,740.08);
  result(bv,750.07,0,0,0,750.07);
  const copy=await restored(s);
  assert.equal(copy.getFinancials().netCash,1489.15);
  assert.equal(copy.getSettlement(av.id).result,740.08);
  assert.equal(copy.getSettlement(bv.id).result,750.07);
  checkFields(av);checkFields(bv);
});
