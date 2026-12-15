import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { demoStorageKey } from '../../src/demo-storage.mjs';
import { assertV2FactsPreserved } from '../fixtures/r2-migration-contract.mjs';
import archiveContract from '../fixtures/archive-contract.cjs';

const {CURRENT_BACKUP_VERSION}=archiveContract;
const date='2026-12-15', usd={date,currency:'USD',rate:7};
const proof=new File(['R3 independent contract evidence'],'r3-proof.txt',{type:'text/plain',lastModified:1781913600000});
const state=async s=>(await s.exportDemoState()).state;
async function unchanged(s,action,pattern) {
  const before=await state(s);
  await assert.rejects(async()=>action(),error=>error instanceof Error && !(error instanceof TypeError) && pattern.test(error.message));
  assert.deepEqual(await state(s),before,'Reject the whole business operation, including IDs, cash, occupancy and revisions');
}
function sale(s,customerId,number,amount,values=usd,items=[]) {
  const id=s.createSale({...values,customerId,number,amount,items},{submit:true});
  s.approveSale(id);return id;
}
const amountLine=(saleId,amount,id)=>({saleId,mode:'amount',amount,...(id?{id}:{})});
const ship=(s,number,lines,values=usd)=>s.createShipment({...values,number,lines,description:'Independent synthetic shipment',attachments:[proof]});
const source=(saleId,shipmentLineIds,adjustments=[],id)=>({saleId,sourceType:'shipment',shipmentLineIds,adjustments,...(id?{id}:{})});
const draft=(s,number,lines,values=usd)=>s.createReceivable({...values,number,lines,attachments:[proof]});
const line=(s,id,saleId)=> {
  const rows=s.getReceivable(id).lines.filter(r=>r.saleId===saleId);
  assert.equal(rows.length,1);
  assert.ok(typeof rows[0].id==='string'&&rows[0].id.length);
  return rows[0];
};
function confirm(s,number,lines,values=usd) {
  const id=draft(s,number,lines,values);
  s.confirmReceivable(id);
  return id;
}
function balances(s,id,saleId,amount,received,outstanding) {
  const row=line(s,id,saleId);
  const f=s.getReceivableFinancials(id,row.id);
  assert.equal(f.receivableAmount,amount);
  assert.equal(f.receivedAmount,received);
  assert.equal(f.outstandingAmount,outstanding);
  return row.id;
}
function wholeBalance(s,id,amount,received,outstanding) {
  const f=s.getReceivableFinancials(id);
  assert.deepEqual([f.receivableAmount,f.receivedAmount,f.outstandingAmount],[amount,received,outstanding]);
}
function orderBalance(s,id,amount,received,outstanding) {
  const b=s.getOrderReceivableBalances(id).find(x=>x.currency==='USD');
  assert.deepEqual([b.receivableAmount,b.receivedAmount,b.outstandingAmount],[amount,received,outstanding]);
}
function world(){
  const s=createSession(),customerId=s.createCustomer({name:'R3 independent customer'});
  const a=sale(s,customerId,'R3-A',10000), b=sale(s,customerId,'R3-B',5000);
  return {s,customerId,a,b};
}
function twoBatches(s,a,b) {
  const one=ship(s,'R3-SHIP-1',[amountLine(a,4000),amountLine(b,3000)]);
  const two=ship(s,'R3-SHIP-2',[amountLine(a,6000),amountLine(b,2000)]);
  return [one,two].map(id=>({id,a:s.getShipment(id).lines.find(x=>x.saleId===a).id,b:s.getShipment(id).lines.find(x=>x.saleId===b).id}));
}
const target=(receivableId,receivableLineId,amount)=>({receivableId,receivableLineId,amount});
const applied=(fundAllocationId,receivableId,receivableLineId,amount)=>({fundAllocationId,...target(receivableId,receivableLineId,amount)});
const fee=(amount,reason)=>({amount,reason});
async function restored(s) {
  const archive=await s.exportDemoState(), copy=createSession();
  assert.equal(archive.schemaVersion,CURRENT_BACKUP_VERSION);
  await copy.importDemoState(archive);assert.deepEqual(await state(copy),archive.state);
  return copy;
}

test('R3 T11-T16 | actual deposit, two combined receivables, one bank receipt across four targets, reversal and payment trace',async()=>{
  const {s,customerId,a,b}=world();
  const deposit=s.createReceipt({...usd,customerId,number:'R3-DEPOSIT',amount:5000,allocations:[{saleId:a,amount:3000},{saleId:b,amount:2000}]});
  assert.equal(s.getFinancials().actualReceipts,35000);
  assert.equal(s.getFinancials().receivableAmount,0);
  assert.equal(s.getOrderFinancials(a).actualReceipts,21000);
  assert.equal(s.getOrderFinancials(b).actualReceipts,14000);
  const [one,two]=twoBatches(s,a,b);
  const inputs=[source(a,[one.a],[fee(-100,'A quality deduction')]),source(b,[one.b],[fee(50,'B packing charge')])];
  const first=draft(s,'R3-AR1',inputs);
  const competing=draft(s,'R3-DUPLICATE',inputs);
  assert.equal(s.getFinancials().receivableAmount,0,'Drafts do not occupy confirmed receivable');
  assert.equal(s.getReceivable(first).amount,6950);
  s.confirmReceivable(first);
  await unchanged(s,()=>s.confirmReceivable(competing),/重复|覆盖|确认|来源|出运/);
  const second=confirm(s,'R3-AR2',[source(a,[two.a]),source(b,[two.b])]);
  const a1=balances(s,first,a,3900,0,3900), b1=balances(s,first,b,3050,0,3050);
  const a2=balances(s,second,a,6000,0,6000), b2=balances(s,second,b,2000,0,2000);
  assert.equal(new Set([a1,b1,a2,b2]).size,4);
  assert.equal(s.getFinancials().receivableAmount,104650);
  assert.equal(s.getOrderFinancials(a).receivableAmount,69300);
  assert.equal(s.getOrderFinancials(b).receivableAmount,35350);
  const shares=s.getReceipt(deposit).allocations;
  s.confirmCollections([applied(shares[0].id,first,a1,3000),applied(shares[1].id,first,b1,2000)]);
  wholeBalance(s,first,6950,5000,1950);
  orderBalance(s,a,9900,3000,6900);orderBalance(s,b,5050,2000,3050);
  assert.equal(s.getFinancials().actualReceipts,35000);

  // The document's combined remaining amount is 1,950, but A itself has only 900.
  await unchanged(s,()=>s.createReceipt({...usd,customerId,number:'R3-ROW-OVER',amount:1000,allocations:[
    {saleId:a,amount:1000,collections:[target(first,a1,1000)]}
  ]}),/剩余|超|应收|金额|核销/);
  await unchanged(s,()=>s.createReceipt({...usd,currency:'EUR',rate:7.8,customerId,number:'R3-FX-MISMATCH',amount:100,allocations:[
    {saleId:a,amount:100,collections:[target(first,a1,100)]}
  ]}),/币种/);
  const outsider=s.createCustomer({name:'R3 independent other payer'});
  await unchanged(s,()=>s.createReceipt({...usd,customerId:outsider,number:'R3-CUSTOMER-MISMATCH',amount:100,allocations:[
    {saleId:a,amount:100,collections:[target(first,a1,100)]}
  ]}),/客户|归属/);
  // A later invalid target must not leave the valid first allocation or a new cash record.
  await unchanged(s,()=>s.createReceipt({...usd,rate:7.2,customerId,number:'R3-BAD',amount:4950,allocations:[
    {saleId:a,amount:2900,collections:[target(first,a1,900),target(second,a2,2000)]},
    {saleId:b,amount:2050,collections:[target(first,b1,1050),target(second,a2,1000)]}
  ]}),/销售|归属|订单|核销|应收/);
  const middle=s.createReceipt({...usd,rate:7.2,customerId,number:'R3-MIDDLE',amount:4950,allocations:[
    {saleId:a,amount:2900,collections:[target(first,a1,900),target(second,a2,2000)]},
    {saleId:b,amount:2050,collections:[target(first,b1,1050),target(second,b2,1000)]}
  ]});
  assert.equal(s.listReceipts().length,2);
  assert.equal(s.getReceipt(middle).amount,4950);
  assert.equal(s.getReceipt(middle).cnyAmount,35640);
  assert.equal(s.getFinancials().actualReceipts,70640);
  assert.deepEqual([s.getOrderFinancials(a).actualReceipts,s.getOrderFinancials(b).actualReceipts],[41880,28760]);
  wholeBalance(s,first,6950,6950,0);
  wholeBalance(s,second,8000,3000,5000);
  balances(s,second,a,6000,2000,4000);balances(s,second,b,2000,1000,1000);
  orderBalance(s,a,9900,5900,4000);orderBalance(s,b,5050,4050,1000);
  assert.equal(s.listFinanceTasks().receivables.reduce((sum,t)=>sum+t.outstandingAmount,0),5000);
  assert.deepEqual(s.listFinanceTasks().receivables.map(t=>[t.saleId,t.outstandingAmount]).sort(),[[a,4000],[b,1000]].sort());
  const midShares=s.getReceipt(middle).allocations;
  const reversal=s.listCollections(second).find(c=>c.fundAllocationId===midShares[1].id&&c.receivableLineId===b2&&c.status==='active');
  assert.ok(reversal);
  s.reverseCollection(reversal.id,{reason:'Synthetic recheck'});
  wholeBalance(s,second,8000,2000,6000);
  assert.equal(s.getOrderFinancials(b).uncollectedReceipts,7200);
  assert.equal(s.getFinancials().actualReceipts,70640);
  await unchanged(s,()=>s.confirmCollections([applied(midShares[1].id,second,a2,1000)]),/销售|归属|订单|核销/);
  await unchanged(s,()=>s.confirmCollections([applied(midShares[1].id,second,b2,1000.01)]),/余额|金额|超/);
  await unchanged(s,()=>s.confirmCollections([{fundAllocationId:midShares[1].id,receivableId:second,amount:1000}]),/明细|订单|来源|结汇|核销/);
  s.confirmCollections([applied(midShares[1].id,second,b2,1000)]);
  wholeBalance(s,second,8000,3000,5000);

  const payment=s.recordExceptionalPayment({date,number:'R3-PAYMENT',payeeName:'Synthetic temporary recipient',paymentMethod:'现金',amount:100,allocations:[{saleId:a,type:'direct',amount:100}]});
  const payShare=s.getActualPayment(payment).allocations[0].id;
  s.confirmCollections([applied(payShare,second,a2,100)]);
  assert.equal(s.getReceivableFinancials(second,a2).paymentCnyAmount,100);
  assert.equal(s.getReceivableFinancials(second,b2).paymentCnyAmount,0);
  assert.equal(s.getFinancials().actualPayments,100);
  wholeBalance(s,second,8000,3000,5000);
  await unchanged(s,()=>s.appendReceivableAdjustment(first,{receivableLineId:a1,amount:-1,reason:'Below collected',operationId:'R3-BAD-ADJ',expectedVersion:s.getReceivable(first).version}),/已核销|核销|应收/);
  const copy=await restored(s);
  wholeBalance(copy,second,8000,3000,5000);
  assert.equal(copy.getCollection(reversal.id).status,'reversed');
  const final=copy.createReceipt({...usd,rate:7.1,customerId,number:'R3-FINAL',amount:5000,allocations:[
    {saleId:a,amount:4000,collections:[target(second,a2,4000)]},
    {saleId:b,amount:1000,collections:[target(second,b2,1000)]}
  ]});
  assert.equal(copy.getReceipt(final).cnyAmount,35500);
  wholeBalance(copy,second,8000,8000,0);
  orderBalance(copy,a,9900,9900,0);orderBalance(copy,b,5050,5050,0);
  assert.equal(copy.getFinancials().actualReceipts,106140);
  assert.equal(copy.getFinancials().actualPayments,100);
  assert.deepEqual([copy.getOrderFinancials(a).actualReceipts,copy.getOrderFinancials(b).actualReceipts],[70280,35860]);
  assert.equal(copy.listFinanceTasks().receivables.length,0);
  await restored(copy);
});

test('R3 T11/T12/T15/T29/T30 | one receivable over two shipments, correct per-sale adjustments, stable row IDs and atomic rejection',async()=>{
  const {s,customerId,a,b}=world(),[one,two]=twoBatches(s,a,b);
  const other=sale(s,s.createCustomer({name:'Other customer'}),'R3-X',1000);
  const foreign=sale(s,customerId,'R3-EUR',1000,{date,currency:'EUR',rate:7.8});
  const x=s.getShipment(ship(s,'R3-X-S',[amountLine(other,500)])).lines[0].id;
  const y=s.getShipment(ship(s,'R3-EUR-S',[amountLine(foreign,500)],{date,currency:'EUR',rate:7.8})).lines[0].id;
  await unchanged(s,()=>draft(s,'R3-WRONG-OWNER',[source(a,[one.a]),source(other,[x])]),/客户|往来/);
  await unchanged(s,()=>draft(s,'R3-WRONG-FX',[source(a,[one.a]),source(foreign,[y])]),/币种/);
  await unchanged(s,()=>draft(s,'R3-WRONG-SOURCE',[source(a,[one.b])]),/来源|销售|订单/);
  await unchanged(s,()=>draft(s,'R3-DUP-SOURCE',[source(a,[one.a,one.a])]),/重复|来源|一次/);
  await unchanged(s,()=>draft(s,'R3-NEGATIVE',[source(a,[one.a],[fee(-4050,'negative row')]),source(b,[one.b])]),/负|应收|调整/);
  const first=source(a,[one.a,two.a],[fee(-100,'A deduction')]), second=source(b,[one.b,two.b],[fee(50,'B charge')]);
  const id=draft(s,'R3-ALL',[first,second]);
  const ai=line(s,id,a).id,bi=line(s,id,b).id;
  s.updateReceivable(id,{...usd,number:'R3-ALL',attachments:[proof],lines:[{...second,id:bi},{...first,id:ai}]});
  assert.deepEqual(s.getReceivable(id).lines.map(r=>r.id),[bi,ai]);
  assert.equal(s.getReceivable(id).amount,14950);
  assert.equal(s.getReceivable(id).cnyAmount,104650);
  assert.equal(line(s,id,a).sourceAmount,10000);
  assert.equal(line(s,id,b).sourceAmount,5000);
  assert.deepEqual(line(s,id,a).sources.map(r=>r.shipmentLineId),[one.a,two.a]);
  assert.equal(s.getFinancials().receivableAmount,0);
  s.confirmReceivable(id);
  balances(s,id,a,9900,0,9900);balances(s,id,b,5050,0,5050);
  assert.equal(s.getFinancials().receivableAmount,104650);
  // A confirmed adjustment must affect only its selected sale.
  s.appendReceivableAdjustment(id,{receivableLineId:bi,amount:-50,reason:'B correction',operationId:'R3-B-ONLY',expectedVersion:s.getReceivable(id).version});
  assert.equal(line(s,id,a).amount,9900);
  assert.equal(line(s,id,b).amount,5000);
  assert.equal(s.getReceivable(id).amount,14900);
  assert.equal(s.getFinancials().actualReceipts,0);
  await restored(s);
});

test('R3 T10/T12/T17/T18 | partial source confirmation locks only the selected line; stale draft requires fresh review',async()=>{
  const {s,a,b}=world();
  const sh=ship(s,'R3-LOCK',[amountLine(a,100),amountLine(b,500)]);
  const [al,bl]=s.getShipment(sh).lines;
  const ar=confirm(s,'R3-LOCK-A',[source(a,[al.id])]);
  const frozen=structuredClone(s.getReceivable(ar).lines[0].sources);
  const staleInput={...usd,number:'R3-LOCK-B',lines:[source(b,[bl.id])]};
  const token=s.previewReceivable(staleInput).sourceToken;
  assert.ok(token);
  const br=s.createReceivable(staleInput);
  const change=changes=>s.updateShipment(sh,{changes,expectedVersion:s.getShipment(sh).version,reason:'Independent correction'});
  await unchanged(s,()=>change({lines:[amountLine(a,101,al.id),amountLine(b,500,bl.id)]}),/引用|确认|结汇|来源/);
  await unchanged(s,()=>s.voidShipment(sh,{reason:'Invalid void',expectedVersion:s.getShipment(sh).version}),/引用|确认|结汇|来源/);
  await unchanged(s,()=>change({rate:7.2}),/引用|确认|结汇|来源/);
  change({lines:[amountLine(a,100,al.id),amountLine(b,450,bl.id)]});
  await unchanged(s,()=>s.createReceivable({...staleInput,number:'R3-STALE-PREVIEW',expectedSourceToken:token}),/变化|核对|来源/);
  assert.deepEqual(s.getReceivable(ar).lines[0].sources,frozen,'Unrelated row change must not rewrite the confirmed source');
  assert.equal(s.getReceivable(ar).amount,100);
  await unchanged(s,()=>s.confirmReceivable(br),/变化|核对|来源/);
  s.updateReceivable(br,{...staleInput,lines:[{...staleInput.lines[0],id:line(s,br,b).id}]});
  s.confirmReceivable(br);
  assert.equal(s.getReceivable(br).amount,450);
  change({notes:'Transport reference only'});
  assert.equal(s.getFinancials().receivableAmount,3850);
  assert.equal(s.getFinancials().actualReceipts,0);
  await restored(s);
  // A full contract confirmation blocks A sources, but never B.
  const w=world();
  const both=ship(w.s,'R3-DIRECT-SHIP',[amountLine(w.a,100),amountLine(w.b,500)]);
  const [aa,bb]=w.s.getShipment(both).lines;
  const direct=w.s.createReceivable({...usd,saleId:w.a,sourceType:'sale',number:'R3-DIRECT'});
  w.s.confirmReceivable(direct);
  const conflict=draft(w.s,'R3-DIRECT-CONFLICT',[source(w.a,[aa.id])]);
  await unchanged(w.s,()=>w.s.confirmReceivable(conflict),/重复|覆盖|确认|来源|出运/);
  confirm(w.s,'R3-B-INDEPENDENT',[source(w.b,[bb.id])]);
  assert.equal(w.s.getFinancials().receivableAmount,73500);
});

test('R3 T17/T31 | confirmed whole contract stays frozen across contract changes and only explicit adjustment changes debt',async()=>{
  const s=createSession(),customerId=s.createCustomer({name:'R3 direct customer'}), cny={date,currency:'CNY',rate:1};
  const a=sale(s,customerId,'R3-DIRECT-ORDER',100000,cny);
  const id=s.createReceivable({...cny,saleId:a,sourceType:'sale',number:'R3-WHOLE'});
  s.confirmReceivable(id);
  const saved=s.saveSettlement(a,{date,number:'R3-DIRECT-SNAPSHOT',expectedSourceRevision:s.getSettlementSourceRevision(a)});
  const original=s.getSettlement(saved);
  s.correctDocument('sales',a,{amount:120000,reason:'Contract change'});
  assert.equal(s.getReceivable(id).amount,100000);
  assert.equal(s.getFinancials().receivableAmount,100000);
  assert.deepEqual(s.getSettlement(saved),{...original,status:'stale'});
  s.appendReceivableAdjustment(id,{receivableLineId:line(s,id,a).id,amount:20000,reason:'Agreed supplement',operationId:'R3-DIRECT-ADD',expectedVersion:s.getReceivable(id).version});
  assert.equal(s.getFinancials().receivableAmount,120000);
  const shipment=ship(s,'R3-DIRECT-DELIVERY',[amountLine(a,40000)],cny);
  const bad=draft(s,'R3-DIRECT-DOUBLE',[source(a,[s.getShipment(shipment).lines[0].id])],cny);
  await unchanged(s,()=>s.confirmReceivable(bad),/重复|覆盖|确认|来源|出运/);
  assert.equal(s.getFinancials().actualReceipts,0);
  const b=sale(s,customerId,'R3-SHIP-FIRST',100000,cny);
  const first=ship(s,'R3-SHIP-FIRST-1',[amountLine(b,40000)],cny);
  confirm(s,'R3-SHIP-FIRST-AR',[source(b,[s.getShipment(first).lines[0].id])],cny);
  const double=s.createReceivable({...cny,saleId:b,sourceType:'sale',number:'R3-WHOLE-DOUBLE'});
  await unchanged(s,()=>s.confirmReceivable(double),/重复|覆盖|确认|来源|出运/);
  assert.equal(s.getOrderFinancials(b).receivableAmount,40000);
  await restored(s);
});

test('R3 T19/T32 | receivable line rounding and real bank slices are distinct, with exact zero original-currency balance',async()=>{
  const s=createSession(),customerId=s.createCustomer({name:'R3 rounding customer'}), fx={date,currency:'USD',rate:7.5};
  const a=sale(s,customerId,'R3-ROUND-A',100.01,fx),b=sale(s,customerId,'R3-ROUND-B',100.01,fx);
  const sh=ship(s,'R3-ROUND-SHIP',[amountLine(a,100.01),amountLine(b,100.01)],fx);
  const [al,bl]=s.getShipment(sh).lines;
  const ar=confirm(s,'R3-ROUND-AR',[source(a,[al.id]),source(b,[bl.id])],fx);
  const ai=line(s,ar,a).id,bi=line(s,ar,b).id;
  assert.equal(s.getReceivable(ar).cnyAmount,1500.16);
  assert.equal(line(s,ar,a).cnyAmount,750.08);
  assert.equal(line(s,ar,b).cnyAmount,750.08);
  const bank=s.createReceipt({...fx,customerId,number:'R3-ROUND-BANK',amount:200.02,allocations:[
    {saleId:a,amount:100.01,collections:[target(ar,ai,100.01)]},{saleId:b,amount:100.01,collections:[target(ar,bi,100.01)]}
  ]});
  assert.equal(s.getReceipt(bank).cnyAmount,1500.15);
  assert.deepEqual(s.getReceipt(bank).allocations.map(x=>x.cnyAmount),[750.08,750.07]);
  wholeBalance(s,ar,200.02,200.02,0);
  assert.equal(s.getOrderFinancials(a).outstandingReceivablesCny,0);
  assert.equal(s.getOrderFinancials(b).outstandingReceivablesCny,0);
  const c=sale(s,customerId,'R3-ROUND-C',300.03,fx);
  const id=s.createReceipt({...fx,customerId,number:'R3-ROUND-THREE',amount:300.03,allocations:[1,2,3].map(()=>({saleId:c,amount:100.01}))});
  assert.deepEqual(s.getReceipt(id).allocations.map(x=>x.cnyAmount),[750.08,750.07,750.08]);
  assert.equal(s.getReceipt(id).cnyAmount,2250.23);
  const copy=await restored(s);
  wholeBalance(copy,ar,200.02,200.02,0);
  assert.deepEqual(copy.getReceipt(id).allocations.map(x=>x.cnyAmount),[750.08,750.07,750.08]);
  assert.equal(copy.getFinancials().actualReceipts,3750.38);
});

test('R3 R2 boundary | zero value source is fulfillment only, never a new receivable or outstanding task',async()=>{
  const s=createSession(),customerId=s.createCustomer({name:'R3 replacement customer'});
  const a=sale(s,customerId,'R3-ZERO-A',100,usd,[{name:'Normal product',quantity:1,amount:100},{name:'Free spare part',quantity:1,amount:0}]);
  const [item,free]=s.getSale(a).items;
  const sh=ship(s,'R3-ZERO-SHIP',[{saleId:a,mode:'quantity',itemId:item.id,quantity:1},{saleId:a,mode:'quantity',itemId:free.id,quantity:1}]);
  const lines=s.getShipment(sh).lines;
  assert.deepEqual(lines.map(x=>x.amount),[100,0]);
  const id=confirm(s,'R3-POSITIVE',[source(a,[lines[0].id])]);
  assert.equal(s.getReceivable(id).amount,100);
  assert.equal(s.getSettlementCoverage(a).filter(x=>x.kind==='shipment').length,0);
  await unchanged(s,()=>draft(s,'R3-ZERO-ONLY',[source(a,[lines[1].id])]),/零|金额|来源|出运|应收/);
  assert.equal(s.getFinancials().receivableAmount,700);
});

test('R3 T24-T26/T30 | real frozen V3 history: migrate exact old facts and resolve each source at its saved version',async()=>{
  const raw=await readFile(new URL('../fixtures/r3/legacy-v3-history.json',import.meta.url),'utf8'),old=JSON.parse(raw);
  assert.equal(old.schemaVersion,3);
  const s=createSession();await s.importDemoState(old);
  const archive=await s.exportDemoState();
  assert.equal(archive.schemaVersion,CURRENT_BACKUP_VERSION);
  assertV2FactsPreserved(archive.state,old.state);
  const map=new Map([[demoStorageKey,raw]]);
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const auto=createSession({storage});
  assert.equal(auto.demoSaveStatus.phase,'saved');assert.equal(auto.getOriginalDemoBackup(),raw);
  assert.deepEqual(await state(auto),archive.state);
  const doc=s.listReceivables().find(x=>x.number==='R3-V3-CONFIRMED');
  const stale=s.listReceivables().find(x=>x.number==='R3-V3-DRAFT');
  const first=s.listShipments().find(x=>x.number==='R3-V3-FIRST');
  const latest=s.listShipments().find(x=>x.number==='R3-V3-DRAFT-SHIP');
  const a=s.listSales().find(x=>x.number==='R3-V3-A').id;
  const row=line(s,doc.id,a), savedRow=line(s,stale.id,a);
  assert.equal(doc.invoiceNumber,'OLD-INV-47');assert.equal(doc.settlementMethod,'OLD-METHOD-47');
  assert.equal(row.sourceAmount,500);assert.equal(row.amount,520);
  assert.deepEqual(row.sources.map(x=>x.shipmentLineId),first.lines.map(x=>x.id));
  assert.deepEqual(row.sources.map(x=>x.amount),[300,200]);
  assert.equal(savedRow.sourceAmount,160);
  assert.deepEqual(savedRow.sources.map(x=>x.amount),[120,40]);
  assert.deepEqual(latest.lines.map(x=>x.amount),[120,80]);
  balances(s,doc.id,a,520,250,270);
  assert.equal(s.getReceivableFinancials(doc.id,row.id).paymentCnyAmount,50);
  assert.equal(s.listCollections(doc.id).length,3);
  assert.ok(s.listCollections(doc.id).every(x=>x.receivableLineId===row.id));
  assert.equal(s.getFinancials().actualReceipts,2130);assert.equal(s.getFinancials().actualPayments,50);
  assert.equal(s.listSettlements(a)[0].result,2080);
  assert.equal(await doc.attachments[0].text(),'Frozen V3 receivable attachment');
  await unchanged(s,()=>s.confirmReceivable(stale.id),/来源|变化|核对/);
  s.updateReceivable(stale.id,{...usd,saleId:a,number:stale.number,sourceType:'shipment',shipmentIds:[latest.id],attachments:stale.attachments});
  s.confirmReceivable(stale.id);
  assert.equal(s.getReceivable(stale.id).amount,200);
  assert.equal(s.getFinancials().actualReceipts,2130);
  await restored(s);
  // Damaged new mapping and damaged original source both fail atomically.
  const broken=structuredClone(archive);
  broken.state.tables.collections[0].receivableLineId='missing-line';
  const before=await state(s);
  await assert.rejects(s.importDemoState(broken));
  assert.deepEqual(await state(s),before);
  const invalid=structuredClone(old);
  invalid.state.tables.receivables[0].sources[0].id='missing-shipment';
  await assert.rejects(s.importDemoState(invalid));
  assert.deepEqual(await state(s),before);
});
