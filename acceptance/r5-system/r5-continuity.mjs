// R5 independent cross-stage evidence. Run from the tested TradeFinance root with Node 22+.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const fromRoot = path => import(pathToFileURL(resolve(path)));
const {createSession}=await fromRoot('src/demo-acceptance-adapter.mjs');
const {buildV1,collectMiddle,saveVersion,addTail}=await fromRoot('acceptance/fixtures/r4-world.mjs');

async function crossStage() {
const w=buildV1(),{s,a,b,two,middle,costA}=w;
collectMiddle(w);
const a1=saveVersion(s,a,'verify-A-1'),b1=saveVersion(s,b,'verify-B-1');
const prior=await s.exportDemoState();
const id=s.getReceipt(middle).allocations.find(x=>x.saleId===b).id;
const link=s.listCollections(two.id).find(x=>x.fundAllocationId===id);
s.reverseCollection(link.id,{reason:'R5 audit after snapshot'});
assert.equal(s.getReceivableFinancials(two.id).outstandingAmount,6000);
assert.equal(s.getFinancials().actualReceipts,70640);
assert.equal(s.getOrderFinancials(b).uncollectedReceipts,7200);
const part=saveVersion(s,b,'verify-B-after-reversal',{includedUncollected:s.previewSettlement(b).options.includedUncollected.filter(x=>x.fundAllocationId!==id)});
assert.deepEqual([part.result,part.scope.excludedReceipts,part.scope.cashDifference],[460,7200,7660]);
s.confirmCollections([{fundAllocationId:id,receivableId:two.id,receivableLineId:two.b,amount:1000}]);
s.confirmCollections([{fundAllocationId:s.getActualPayment(costA).allocations[0].id,receivableId:two.id,receivableLineId:two.a,amount:1800}]);
assert.equal(s.getReceivableFinancials(two.id).outstandingAmount,5000);
addTail(w);
assert.equal(saveVersion(s,a,'verify-A-2').result,28180);
assert.equal(saveVersion(s,b,'verify-B-3').result,14760);
const before=await s.exportDemoState(),reader=createSession();
await reader.importDemoState(before);
assert.deepEqual((await reader.exportDemoState()).state,before.state);
assert.deepEqual(before.state.tables.settlements.slice(0,2),prior.state.tables.settlements);
assert.deepEqual([reader.getSettlement(a1.id).result,reader.getSettlement(b1.id).result,reader.getSettlement(part.id).result,reader.getFinancials().netCash],[23580,7660,460,42340]);
console.log('PASS B USD 1000 reversal after V1, partial CNY 460 excludes 7200, rematch on another ID, A 1800 payment attribution, V2 restores and V1 intact');
for (const fn of [d=>{d.actualRefund+=1;d.result+=1},d=>{d.includedSources[0].amount-=1},d=>{d.formalSources[0].collectionId=link.id}]) {
  const broken=structuredClone(before); fn(broken.state.tables.settlements[0]); let problem;
  try { await reader.importDemoState(broken) } catch(e){problem=e}
  assert.ok(problem);assert.deepEqual((await reader.exportDemoState()).state,before.state);
  console.log('PASS reject with state retained',problem.message);
}
}

async function continueOldBook(){
  const bytes=await readFile('acceptance/fixtures/delivery31/legacy-b2.json');
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'ff81ba4333d8e2009565704441e68f22df7c446db0fef79c78f0681ea2408371');
  const input=JSON.parse(bytes), original=structuredClone(input.state.tables.settlements);
  assert.equal(input.schemaVersion,1);
  const s=createSession();
  await s.importDemoState(input);
  const sale='sale-4', ar='receivable-5', receipt='receipt-7';
  const line=s.getReceivable(ar).lines[0].id;
  const due=()=>s.getReceivableFinancials(ar,line).outstandingAmount;
  assert.deepEqual([due(),s.getFinancials().netCash,s.getSettlement('settlement-10').result],[0,900,800]);
  const body='R5 synthetic correction, V1 to V5';
  s.correctFund('receipts',receipt,{date:'2026-12-10',reason:'R5 correct receipt date',attachments:[new File([body],'r5-proof.txt',{type:'text/plain',lastModified:1781913600000})]});
  s.reverseCollection('collection-9',{reason:'R5 recheck actual bank attribution'});
  assert.equal(due(),800);
  assert.equal(s.getFinancials().actualReceipts,900);
  const apply=amount=>s.confirmCollections([{fundAllocationId:'fund-8',receivableId:ar,receivableLineId:line,amount}]);
  const reversed=await s.exportDemoState();
  assert.throws(()=>apply(800.01),/应收|超|余额/);
  assert.deepEqual((await s.exportDemoState()).state,reversed.state);
  apply(800);
  assert.equal(due(),0);
  const fresh=saveVersion(s,sale,'R5-B2-NEW');
  assert.deepEqual([fresh.result,fresh.actualRefund,fresh.receipts,fresh.version],[900,0,900,2]);
  assert.equal(fresh.theoreticalRefund,undefined);
  const final=await s.exportDemoState();
  assert.equal(final.schemaVersion,5);
  assert.deepEqual(final.state.tables.settlements.slice(0,1),original);
  assert.equal(final.state.tables.collections.filter(c=>c.status==='active').length,1);
  const data=new Map();
  const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  await createSession({storage}).importDemoState(final);
  const restored=createSession({storage});
  assert.equal(restored.demoSaveStatus.phase,'saved');
  assert.deepEqual((await restored.exportDemoState()).state,final.state);
  assert.equal(restored.getReceipt(receipt).date,'2026-12-10');
  assert.equal(await restored.getReceipt(receipt).attachments.at(-1).text(),body);
  assert.equal(restored.getCollection('collection-9').status,'reversed');
  assert.deepEqual(restored.listSettlements(sale).map(d=>d.result),[800,900]);
  const broken=structuredClone(final), previous=[...data];
  broken.state.tables.collections.find(c=>c.status==='active').receivableLineId='missing-r5';
  await assert.rejects(async()=>restored.importDemoState(broken),e=>e instanceof Error && !(e instanceof TypeError));
  assert.deepEqual([...data],previous);
  assert.deepEqual((await restored.exportDemoState()).state,final.state);
  console.log('PASS frozen V1 B2 to V5, corrected date + proof, reverse, reject overmatch, rematch, versions 800/900, restart, reject broken line without mutation');
}
await crossStage();
await continueOldBook();
