import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { demoStorageKey } from '../../src/demo-storage.mjs';
import { assertV2FactsPreserved } from '../fixtures/r2-migration-contract.mjs';
import archiveContract from '../fixtures/archive-contract.cjs';

const { CURRENT_BACKUP_VERSION } = archiveContract;
const date = '2026-12-15';
const proof = new File(['Synthetic R2 shipment'], 'r2-proof.txt', {type:'text/plain', lastModified:1781913600000});
const state = async s => (await s.exportDemoState()).state;
const noSideEffects = async (s, action, error) => {
  const before = await state(s);
  await assert.rejects(async () => action(), cause => cause instanceof Error && !(cause instanceof TypeError) && error.test(cause.message));
  assert.deepEqual(await state(s), before, 'Failure must not consume IDs, update revisions or leave a partial record');
};
function approved(s, customerId, number, amount, items = [], currency = 'USD') {
  const id = s.createSale({ customerId, number, amount, items, date, currency, rate: currency === 'CNY' ? 1 : 7 }, {submit:true});
  s.approveSale(id);
  return id;
}
function world() {
  const s = createSession(), customerId = s.createCustomer({name:'Synthetic R2 customer'});
  const a = approved(s, customerId, 'R2-A', 10000, [{name:'A custom cabinets',quantity:100,amount:10000}]);
  const b = approved(s, customerId, 'R2-B', 5000, [{name:'B custom cabinets',quantity:50,amount:5000}]);
  return {s,customerId,a,b};
}
function item(s,saleId) {
  const rows=s.getSale(saleId).items;
  assert.equal(rows.length,1);
  assert.ok(typeof rows[0].id==='string' && rows[0].id.length>0,'Sales goods need a stable ID');
  return rows[0].id;
}
const q=(saleId,itemId,quantity,id)=>({...(id?{id}:{}),saleId,mode:'quantity',itemId,quantity});
const m=(saleId,amount,id)=>({...(id?{id}:{}),saleId,mode:'amount',amount});
const ship=(s,number,lines,extra={})=>s.createShipment({number,date,currency:'USD',rate:7,description:'Synthetic batch',lines,...extra});
const update=(s,id,changes)=>s.updateShipment(id,{changes,expectedVersion:s.getShipment(id).version,reason:'Synthetic correction'});
function progress(s,id,shipped,remaining) {
  const p=s.getShipmentProgress(id);
  assert.equal(p.currency,'USD');
  assert.equal(p.shippedAmount,shipped);
  assert.equal(p.remainingAmount,remaining);
}
function quantityProgress(s,saleId,itemId,shippedQuantity,remainingQuantity) {
  const p=s.getShipmentProgress(saleId);
  const row=p.items.find(x=>x.id===itemId);
  assert.ok(row, 'Item progress must be traceable by its stable ID');
  assert.equal(row.shippedQuantity,shippedQuantity);
  assert.equal(row.remainingQuantity,remainingQuantity);
}
const lineFacts=d=>d.lines.map(x=>[x.saleId,x.itemId,x.quantity,x.amount]);
function noMoney(s) {
  const f=s.getFinancials();
  assert.equal(f.actualReceipts,0);
  assert.equal(f.actualPayments,0);
  assert.equal(f.receivableAmount,0);
}

test('R2 T06/T07/T10/T30 | actual session: two sales, two partial shipments, stable source rows, no double counting',async()=>{
  const {s,a,b}=world();
  const ai=item(s,a), bi=item(s,b);
  const first=ship(s,'R2-S1',[q(a,ai,40),q(b,bi,30)],{attachments:[proof]});
  const initial=s.getShipment(first);
  assert.equal(initial.amount,7000);
  assert.equal(initial.cnyAmount,49000);
  assert.deepEqual(lineFacts(initial),[[a,ai,40,4000],[b,bi,30,3000]]);
  const ids=initial.lines.map(x=>x.id);
  assert.equal(new Set(ids).size,2);
  assert.ok(ids.every(id=>typeof id==='string' && id.length>0));
  progress(s,a,4000,6000);progress(s,b,3000,2000);
  quantityProgress(s,a,ai,40,60);quantityProgress(s,b,bi,30,20);
  assert.equal(s.getOrderFinancials(a).shippedAmount,28000);
  assert.equal(s.getOrderFinancials(b).shippedAmount,21000);
  assert.equal(s.getFinancials().shippedAmount,49000);
  for (const [saleId, amount] of [[a,4000],[b,3000]]) {
    const rows=s.getSettlementCoverage(saleId).filter(x=>x.kind==='shipment');
    assert.equal(rows.reduce((sum,x)=>sum+x.amount,0),amount,'Coverage must use this sale share');
  }
  // R2 must not let the still-single-sale R3 predecessor count the whole combined header.
  await noSideEffects(s,()=>s.createReceivable({saleId:a,number:'R2-UNSAFE',date,sourceType:'shipment',shipmentIds:[first],currency:'USD',rate:7}),/出运|来源|结汇|多/);
  noMoney(s);
  await noSideEffects(s,()=>s.correctDocument('sales',a,{amount:3000,reason:'Too small'}),/出运|合同|金额|余额/);
  await noSideEffects(s,()=>ship(s,'R2-MIXED',[m(a,1)]),/方式|明细|出运|数量/);
  // Reorder while updating transport notes; retained lines must retain identity.
  update(s,first,{lines:[q(b,bi,30,ids[1]),q(a,ai,40,ids[0])],notes:'Synthetic transport update'});
  const ordered=s.getShipment(first);
  assert.deepEqual(ordered.lines.map(x=>x.id),[ids[1],ids[0]]);
  assert.equal(ordered.amount,7000);
  const second=ship(s,'R2-S2',[q(a,ai,60),q(b,bi,20)]);
  progress(s,a,10000,0);progress(s,b,5000,0);
  quantityProgress(s,a,ai,100,0);quantityProgress(s,b,bi,50,0);
  assert.equal(s.getShipment(second).amount,8000);
  assert.equal(s.getFinancials().shippedAmount,105000);
  await noSideEffects(s,()=>ship(s,'R2-TOO-MUCH',[q(a,ai,1)]),/余额|剩余|超|数量|出运/);
  await noSideEffects(s,()=>ship(s,'R2-TOO-MUCH-2',[m(b,0.01)]),/余额|剩余|超|金额|方式|出运/);
  const lines=s.getShipment(second).lines;
  await noSideEffects(s,()=>update(s,second,{lines:[q(a,ai,61,lines[0].id),q(b,bi,20,lines[1].id)]}),/余额|剩余|超|数量|出运/);
  // Re-save exactly the same quantity with a non-financial change: no self double-counting.
  update(s,second,{lines:[q(a,ai,60,lines[0].id),q(b,bi,20,lines[1].id)],notes:'Additional evidence'});
  assert.deepEqual(s.getShipment(second).lines.map(x=>x.id),lines.map(x=>x.id));
  noMoney(s);
  const archive=await s.exportDemoState();
  assert.equal(archive.schemaVersion,CURRENT_BACKUP_VERSION);
  const fresh=createSession();await fresh.importDemoState(archive);
  assert.deepEqual(await state(fresh),archive.state);
  assert.equal(await fresh.getShipment(first).attachments[0].text(),'Synthetic R2 shipment');
  assert.deepEqual(fresh.getShipment(first).lines.map(x=>x.id),[ids[1],ids[0]]);
  fresh.voidShipment(second,{reason:'Synthetic void',expectedVersion:fresh.getShipment(second).version});
  progress(fresh,a,4000,6000);progress(fresh,b,3000,2000);
  assert.equal(fresh.getShipment(second).status,'voided');
  assert.equal(fresh.getShipment(second).amount,8000);
  assert.equal(fresh.getFinancials().shippedAmount,49000);
  noMoney(fresh);
});

test('R2 T08/T09 | free-form amount shipments, customer/currency/remaining balance constraints and no SKU requirement',async()=>{
  const {s,a,b,customerId}=world();
  const c=approved(s,customerId,'R2-MANUAL',10000);
  const eur=approved(s,customerId,'R2-EUR',10000,[],'EUR');
  const other=approved(s,s.createCustomer({name:'Different customer'}),'R2-OTHER',10000);
  await noSideEffects(s,()=>ship(s,'R2-WRONG-CUSTOMER',[m(c,2500),m(other,100)]),/客户|往来/);
  await noSideEffects(s,()=>ship(s,'R2-WRONG-CURRENCY',[m(c,2500),m(eur,100)]),/币种/);
  await noSideEffects(s,()=>ship(s,'R2-WRONG-CURRENCY-2',[m(c,2500)],{currency:'CNY',rate:1}),/币种/);
  const first=ship(s,'R2-M1',[m(c,2500)],{voyage:'SYNTHETIC-VOYAGE'});
  progress(s,c,2500,7500);
  const second=ship(s,'R2-M2',[m(c,7500)],{attachments:[proof]});
  progress(s,c,10000,0);
  await noSideEffects(s,()=>ship(s,'R2-OVER',[m(c,0.01)]),/余额|剩余|超|金额|出运/);
  const separate=ship(s,'R2-M3',[m(other,100)],{voyage:'SYNTHETIC-VOYAGE'});
  assert.equal(s.getShipment(first).voyage,s.getShipment(separate).voyage);
  assert.equal(s.getShipment(second).amount,7500);
  assert.equal(s.getSale(c).items.length,0);
  ship(s,'R2-ITEM-AMOUNT',[m(a,100)]);
  await noSideEffects(s,()=>ship(s,'R2-MIX',[q(a,item(s,a),1)]),/方式|明细|数量|出运/);
  assert.equal(s.getOrderFinancials(b).shippedAmount,0);
  noMoney(s);
});

test('R2 T07/T30 | quantity rounding closes final remainder; stable sales item IDs survive reorder',async()=>{
  const s=createSession(), customerId=s.createCustomer({name:'Synthetic quantity customer'});
  const items=[{name:'fractional value',quantity:3,amount:10},{name:'another item',quantity:2,amount:20}];
  const saleId=s.createSale({customerId,number:'R2-FRACTION',date,currency:'USD',rate:7,amount:30,items});
  const original=s.getSale(saleId);
  const originalIds=original.items.map(x=>x.id);
  assert.equal(new Set(originalIds).size,2);
  assert.ok(originalIds.every(x=>typeof x==='string'&&x));
  s.updateSale(saleId,{...original,items:[original.items[1],original.items[0]]});
  assert.deepEqual(s.getSale(saleId).items.map(x=>x.id),[originalIds[1],originalIds[0]]);
  s.submitSale(saleId);s.approveSale(saleId);
  const amounts=[];
  for(let i=1;i<=3;i++){
    const id=ship(s,'R2-FRAC-'+i,[q(saleId,originalIds[0],1)]);
    amounts.push(s.getShipment(id).amount);
  }
  // The first two can use the existing cents rounding policy; the third closes the exact 10.
  assert.equal(Math.round(amounts.reduce((sum,x)=>sum+x,0)*100),1000);
  assert.ok(amounts.every(x=>x===3.33||x===3.34));
  await noSideEffects(s,()=>ship(s,'R2-FRAC-4',[q(saleId,originalIds[0],0.01)]),/数量|余额|剩余|超|出运/);
  const other=ship(s,'R2-FRAC-OTHER',[q(saleId,originalIds[1],2)]);
  assert.equal(s.getShipment(other).amount,20);
  progress(s,saleId,30,0);
  noMoney(s);
});

test('R2 T24–T26 | genuine frozen V2 exceptions migrate to V3 without rewriting money, history or source values',async()=>{
  const raw=await readFile(new URL('../fixtures/r2/legacy-v2-exceptions.json',import.meta.url),'utf8');
  const old=JSON.parse(raw);
  assert.equal(old.schemaVersion,2);
  const storageMap=new Map([[demoStorageKey,raw]]);
  const storage={getItem:key=>storageMap.get(key)??null,setItem:(key,value)=>storageMap.set(key,value),removeItem:key=>storageMap.delete(key)};
  const manual=createSession();await manual.importDemoState(old);
  const automatic=createSession({storage});
  assert.equal(automatic.demoSaveStatus.phase,'saved');
  assert.equal(automatic.getOriginalDemoBackup(),raw);
  const archive=await manual.exportDemoState();
  assert.equal(archive.schemaVersion,CURRENT_BACKUP_VERSION);
  assertV2FactsPreserved(archive.state,old.state);
  assert.deepEqual(await state(automatic),archive.state,'Migration must allocate deterministic identities');
  const ids=[];
  for(const [number, saleNumber, currency, amount] of [
    ['R2-OLD-OVER-SHIP','R2-OLD-OVER','USD',120],['R2-OLD-FX-SHIP','R2-OLD-FX','CNY',700]
  ]){
    const sale=manual.listSales().find(x=>x.number===saleNumber);
    const doc=manual.listShipments().find(x=>x.number===number);
    assert.equal(doc.amount,amount);assert.equal(doc.currency,currency);
    assert.equal(doc.lines.length,1);
    assert.equal(doc.lines[0].saleId,sale.id);
    assert.equal(doc.lines[0].amount,amount);
    ids.push(doc.lines[0].id);
    assert.ok(manual.getShipmentProgress(sale.id).requiresReview);
    if(currency==='CNY') assert.equal(manual.getShipmentProgress(sale.id).remainingAmount,null,'Cannot subtract unlike currencies');
    await noSideEffects(manual,()=>ship(manual,'R2-LEGACY-BYPASS',[m(sale.id,1)]),/余额|核对|超|币种|出运/);
  }
  assert.equal(new Set(ids).size,2);
  assert.ok(ids.every(x=>typeof x==='string'&&x));
  assert.equal(manual.getFinancials().actualReceipts,213);
  const oldSet=manual.listSettlements(manual.listSales().find(x=>x.number==='R2-OLD-OVER').id)[0];
  assert.equal(oldSet.result,213);
  const restored=createSession();await restored.importDemoState(archive);
  assert.deepEqual(await state(restored),archive.state);
  assert.equal(await restored.getShipment(manual.listShipments().find(x=>x.number==='R2-OLD-OVER-SHIP').id).attachments[0].text(),'Historical shipment attachment');
  const before=await state(restored);
  const invalid=structuredClone(old);
  invalid.state.tables.shipments[0].saleId='missing-sale';
  await assert.rejects(restored.importDemoState(invalid));
  assert.deepEqual(await state(restored),before);
  const bad=structuredClone(archive);
  bad.state.tables.shipments[0].lines=[];
  await assert.rejects(restored.importDemoState(bad));
  assert.deepEqual(await state(restored),before);
});
