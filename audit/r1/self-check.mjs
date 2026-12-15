// Product-side reproduction of R0 examples. No trusted acceptance or CI imports this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createSession } from '../../src/demo-session.mjs';
import { demoStorageKey, beforeUpgradeKey } from '../../src/demo-storage.mjs';

const date = '2026-12-03';
const attachment = new globalThis.File(['DEMO contract'], 'demo.txt', { type:'text/plain', lastModified:1780272000000 });
const bank = { accountName:'DEMO 持有人', accountNumber:'DEMO-ACCOUNT-001', bankName:'DEMO 开户行' };
const vendor = { name:'DEMO 供应商', type:'supplier', ...bank };
const wire = { date, amount:18000, paymentMethod:'银行转账', account:'DEMO OUT', bankReference:'DEMO-001', submissionId:'demo-first' };
const hash = text => createHash('sha256').update(text).digest('hex');
const output = (name, value) => globalThis.console.log(name, JSON.stringify(value));
const dump = async s => (await s.exportDemoState()).state;
const clone = value => globalThis.structuredClone(value);
async function reopen(s) {
  const fresh = createSession();
  const v2 = await s.exportDemoState();
  assert.equal(v2.schemaVersion, 2);
  await fresh.importDemoState(JSON.parse(JSON.stringify(v2)));
  assert.deepEqual(await dump(fresh), v2.state);
  return fresh;
}
function sale(s, number, approved = true) {
  const customerId = s.listCustomers().find(c => c.type === 'customer')?.id || s.createCustomer({ name:'DEMO 客户' });
  const id = s.createSale({ number, customerId, amount:number === 'A' ? 10000 : 5000, currency:'USD',rate:7,date }, { submit:true });
  if (approved) s.approveSale(id);
  return id;
}
function purchase(s) {
  const supplierId = s.createCustomer(vendor);
  const p = s.createPurchase({ number:'DEMO-P', supplierId, date, amount:42000, attachments:[attachment] });
  s.submitPurchase(p);
  s.approvePurchase(p);
  const a = s.createPaymentApplication({ number:'DEMO-R', payeeId:supplierId, date, paymentMethod:'现金',
    lines:[{type:'goods',purchaseId:p,amount:18000}] }, {submit:true});
  s.approvePaymentApplication(a);
  return {p, a, supplierId};
}
function totals(s,p,a,id) {
  const c=s.getFinancials();
  return { company:c.actualPayments, A:s.getOrderFinancials(id).actualPayments, waiting:c.unboundGoodsPayments,
    unpaid:s.getPurchase(p).unpaidAmount, pending:s.getPaymentApplication(a).remainingAmount,
    paid:s.getPurchase(p).paidAmount, records:s.listActualPayments().length, unallocated:c.unallocatedPayments };
}

test('T03–T05 | empty sales book → approve → pay → create USD A → bind once', async () => {
  const s=createSession();
  const {p,a}=purchase(s);
  assert.equal(s.listSales().length,0);
  assert.equal(s.getFinancials().pendingGoodsPayments,18000);
  const id=s.recordPayment(a,wire);
  const approved=s.getActualPayment(id);
  assert.equal(approved.allocations[0].saleId,'');
  assert.equal(s.listFinanceTasks().unassigned.length,0);
  assert.equal((await dump(s)).tables.orderRevisions.length,0);
  const A=sale(s,'A'), B=sale(s,'B'), pending=sale(s,'PENDING',false);
  const draft=s.createPaymentApplication({ number:'DEMO-D', date, payeeName:'DEMO 代收', lines:[{type:'goods',purchaseId:p,amount:10}] });
  const v1=s.saveSettlement(A,{number:'DEMO-SET',date,expectedSourceRevision:s.getSettlementSourceRevision(A)});
  const former=s.getSettlement(v1), before=await dump(s);
  output('Before',totals(s,p,a,A));
  assert.deepEqual(totals(s,p,a,A), {company:18000,A:0,waiting:18000,unpaid:24000,pending:0,paid:18000,records:1,unallocated:0});
  assert.throws(()=>s.bindPurchaseToSale(p,'sale-9999'),/销售订单/);
  assert.throws(()=>s.bindPurchaseToSale(p,pending),/审批/);
  s.setRole('employeeA');
  assert.throws(()=>s.bindPurchaseToSale(p,A),/老板/);
  s.setRole('owner');
  assert.deepEqual(await dump(s),before);
  const rev=s.getSettlementSourceRevision(A);
  assert.equal(s.bindPurchaseToSale(p,A),true);
  assert.notEqual(s.getSettlementSourceRevision(A),rev);
  assert.equal(s.getPaymentApplication(draft).lines[0].saleId,A);
  assert.equal(s.getPaymentApplication(a).lines[0].saleId,A);
  const linked=s.getActualPayment(id);
  assert.equal(linked.allocations[0].saleId,A);
  const top=doc=>{ const copy=clone(doc); delete copy.allocations; delete copy.collectionStatus; return copy; };
  assert.deepEqual(top(linked),top(approved));
  assert.deepEqual(s.getSettlement(v1),{...former,status:'stale'});
  assert.equal(s.previewSettlement(A).result,-18000);
  assert.deepEqual(totals(s,p,a,A),{company:18000,A:18000,waiting:0,unpaid:24000,pending:0,paid:18000,records:1,unallocated:0});
  output('After',{...totals(s,p,a,A),paymentId:id,share:linked.allocations[0].id,date:linked.date,rate:linked.rate,binding:s.getPurchase(p).binding});
  const after=await dump(s);
  assert.equal(s.bindPurchaseToSale(p,A),false);
  assert.throws(()=>s.bindPurchaseToSale(p,B),/其他销售/);
  assert.equal(s.recordPayment(a,wire),id);
  assert.throws(()=>s.recordPayment(a,{...wire,paymentMethod:'现金'}),/提交身份/);
  assert.deepEqual(await dump(s),after);
  const fresh=await reopen(s);
  assert.deepEqual(totals(fresh,p,a,A),totals(s,p,a,A));
  assert.equal(await fresh.getPurchase(p).attachments[0].text(),'DEMO contract');
});

test('T01 | three independent strings, snapshot at approval, actual and settlement, correction history', async () => {
  const s=createSession(), {p,a,supplierId}=purchase(s);
  const A=sale(s,'A');
  s.updateCustomer(supplierId,{...vendor,name:'DEMO 改名',accountNumber:'0000123',accountName:'DEMO 新账户'});
  assert.equal(s.listCustomers().find(x=>x.id===supplierId).accountNumber,'0000123');
  const id=s.recordPayment(a,wire);
  s.bindPurchaseToSale(p,A);
  const v=s.saveSettlement(A,{number:'BANK-V1',date,expectedSourceRevision:s.getSettlementSourceRevision(A)});
  const snapshot=s.getSettlement(v);
  const fact=snapshot.includedSources.find(x=>x.sourceId===id);
  assert.equal(fact.payeeAccount,bank.accountNumber);
  assert.equal(fact.paymentMethod,'银行转账');
  assert.equal(s.getPaymentApplication(a).paymentMethod,'现金');
  for (const doc of [s.getPaymentApplication(a),s.getActualPayment(id)]) {
    assert.equal(doc.payeeName,vendor.name);
    assert.equal(doc.payeeAccountName,bank.accountName);
    assert.equal(doc.payeeAccount,bank.accountNumber);
    assert.equal(doc.payeeBank,bank.bankName);
  }
  s.correctFund('payments',id,{paymentMethod:'自定义支付',payeeAccount:'0000001'});
  const fresh=await reopen(s);
  assert.deepEqual(fresh.getSettlement(v),{...snapshot,status:'stale'});
  assert.equal(fresh.correctionHistory(id)[0].before.payeeAccount,bank.accountNumber);
  assert.equal(fresh.getActualPayment(id).paymentMethod,'自定义支付');
  assert.equal(fresh.getActualPayment(id).payeeAccount,'0000001');
  s.setRole('employeeB');
  assert.equal(s.listCustomers().find(x=>x.id===supplierId).accountNumber,'');
});

test('T01 | an identical retry survives a later master data update, substitutions fail', async()=>{
  const s=createSession(), payeeId=s.createCustomer(vendor);
  const input={...wire,number:'RETRY',payeeId};
  const id=s.recordExceptionalPayment(input);
  s.updateCustomer(payeeId,{...vendor,name:'DEMO OTHER',accountNumber:'0000002'});
  assert.equal(s.recordExceptionalPayment(input),id);
  assert.throws(()=>s.recordExceptionalPayment({...input,payeeAccount:'0000002'}),/提交身份/);
  assert.throws(()=>s.recordExceptionalPayment({...input,payeeId:'',payeeName:vendor.name}),/提交身份/);
  assert.equal((await reopen(s)).getActualPayment(id).payeeAccount,bank.accountNumber);
});

test('T02 | manual direct and indirect payments, custom method, fees, missing method, explicit association',async()=>{
  const s=createSession(), A=sale(s,'A'), B=sale(s,'B');
  for(const [saleId,amount,method] of [[A,1800,'微信付款'],[B,900,'二维码付款']]){
    const a=s.createPaymentApplication({number:'APP-'+saleId,payeeName:'合成临时收款方',date,lines:[{type:'direct',saleId,amount}]},{submit:true});
    s.approvePaymentApplication(a);
    assert.throws(()=>s.recordPayment(a,{date,amount}),/方式/);
    const id=s.recordPayment(a,{date,amount,paymentMethod:method});
    assert.equal(s.getActualPayment(id).payeeName,'合成临时收款方');
    assert.equal(s.getOrderFinancials(saleId).actualDirectExpenses,amount);
  }
  const other={number:'DEMO-IND',date,amount:600,fee:15,payeeName:'合成临时单位',allocations:[{type:'indirect',amount:600}]};
  assert.throws(()=>s.recordExceptionalPayment({...other,paymentMethod:'  '}),/方式/);
  s.recordExceptionalPayment({...other,paymentMethod:'自定义支付'});
  assert.equal(s.listCustomers().length,1);
  assert.equal(s.getFinancials().cashPayments,3315);
  assert.equal(s.getFinancials().indirectExpenses,600);
  const fresh=await reopen(s);
  assert.deepEqual(fresh.listActualPayments().map(r=>r.paymentMethod).sort(),['微信付款','二维码付款','自定义支付'].sort());
  const {p,a}=purchase(fresh);
  const id=fresh.recordExceptionalPayment({date,amount:18000,payeeName:'合成实际收款人',number:'MANUAL',paymentMethod:'现金'});
  fresh.allocateExceptionalPayment(id,{type:'goods',applicationId:a,lineId:'line-1',amount:18000});
  assert.equal(fresh.getActualPayment(id).payeeName,'合成实际收款人');
  assert.equal(fresh.getPaymentApplication(a).remainingAmount,0);
  fresh.bindPurchaseToSale(p,A);
  await reopen(fresh);
});

test('T04–T05 | split before and after binding, archived ranges and forged relations',async()=>{
  const s=createSession(), {p,a,supplierId}=purchase(s), A=sale(s,'A'), B=sale(s,'B');
  const id=s.recordPayment(a,wire), parent=s.getActualPayment(id).allocations[0];
  const portion=amount=>({amount,applicationId:a,lineId:'line-1'});
  const [one]=s.splitPaymentAllocation(parent.id,{portions:[portion(6000),portion(12000)]});
  const reversed=(await dump(s)).tables.payments[0].allocations[0];
  const before=await dump(s);
  const wrong=s.listCustomers().find(c=>c.id!==supplierId);
  assert.throws(()=>s.recordExceptionalPayment({date,number:'WRONG',payeeId:wrong.id,paymentMethod:'现金',amount:100,
    allocations:[{type:'goods',purchaseId:p,amount:100}]}),/收款方/);
  assert.throws(()=>s.recordExceptionalPayment({date,number:'WRONG',payeeId:supplierId,paymentMethod:'现金',amount:100,
    allocations:[{type:'goods',purchaseId:p,saleId:B,amount:100}]}),/归属订单/);
  assert.deepEqual(await dump(s),before);
  s.bindPurchaseToSale(p,A);
  assert.deepEqual((await dump(s)).tables.payments[0].allocations[0],reversed);
  assert.equal(s.getOrderFinancials(A).actualPayments,18000);
  s.splitPaymentAllocation(one,{portions:[portion(2000),portion(4000)]});
  const fresh=await reopen(s), current=await dump(fresh);
  for (const mutate of [
    t=>t.payments[0].allocations[0].saleId=A,
    t=>t.payments[0].allocations[2].saleId=B,
    t=>t.purchases[0].binding.allocationIds.pop(),
    t=>t.payments[0].allocations[2].ranges[0].end='111',
    t=>t.payments[0].paymentMethod='',
    t=>t.applications[0].lines[0].saleId='',
  ]){
    const bad=await fresh.exportDemoState();
    mutate(bad.state.tables);
    await assert.rejects(fresh.importDemoState(bad));
    assert.deepEqual(await dump(fresh),current);
  }
  fresh.correctFund('payments',id,{amount:17000,allocations:[{type:'goods',purchaseId:p,saleId:A,applicationId:a,lineId:'line-1',amount:17000}]});
  assert.equal((await reopen(fresh)).getPurchase(p).unpaidAmount,25000);
});

function local(raw) {
  const values=new Map(raw ? [[demoStorageKey,raw]] : []);
  return {
    getItem:key=>values.get(key) ?? null,
    setItem(key,value) {
      if(this.fail===key) throw new Error('QuotaExceededError');
      values.set(key,value);
    },
  };
}
const sample = name => readFileSync(new globalThis.URL(name,import.meta.url),'utf8');
function compareFacts(v1,v2) {
  assert.equal(v1.schemaVersion,1);
  assert.equal(v2.schemaVersion,2);
  assert.deepEqual(v1.scenario,v2.scenario);
  const old=clone(v1.state);
  const defaults={
    customers:{accountName:'',accountNumber:'',bankName:''},
    applications:{payeeName:'',nameMissingInV1:true,paymentMethod:'',payeeAccountName:''},
    payments:{payeeAccountName:'',payeeAccount:'',payeeBank:'',paymentMethod:'',methodMissingInV1:true},
  };
  for (const [kind,fields] of Object.entries(defaults)) {
    for (const row of old.tables[kind]) Object.assign(row,fields);
  }
  for(const {before,kind} of old.tables.changes ?? []) Object.assign(before,defaults[kind] ?? {});
  assert.deepEqual(v2.state,old);
}
for(const name of ['../../acceptance/fixtures/b1-legacy-coverage.json','../../acceptance/fixtures/delivery31/legacy-b2.json',
  '../../acceptance/fixtures/delivery31/legacy-s2.json','synthetic-v1.json']){
  test('T24–T25 | '+name+' | every raw fact, history, byte and range; manual and automatic upgrade',async()=>{
    const raw=sample(name), v1=JSON.parse(raw);
    const manual=createSession();
    await manual.importDemoState(v1);
    const upgraded=await manual.exportDemoState();
    compareFacts(v1,upgraded);
    assert.equal(JSON.stringify(v1),JSON.stringify(JSON.parse(raw)));
    const storage=local(raw);
    const auto=createSession({storage});
    assert.equal(auto.demoSaveStatus.phase,'saved');
    assert.equal(storage.getItem(beforeUpgradeKey),raw);
    assert.deepEqual(await dump(auto),upgraded.state);
    const serialized=storage.getItem(demoStorageKey);
    compareFacts(v1,JSON.parse(serialized));
    const again=createSession({storage});
    assert.equal(again.getOriginalDemoBackup(),raw);
    assert.equal(storage.getItem(demoStorageKey),serialized);
    assert.deepEqual(await dump(again),upgraded.state);
    const t=v1.state.tables;
    const facts=t=>[...t.receipts,...t.payments,...t.taxReceipts].map(({id,currency,amountCents,cnyCents,rateUnits,date,feeCnyCents})=>
      [id,currency,amountCents,cnyCents,rateUnits,date,feeCnyCents]);
    output(name,{sha256:hash(raw),from:v1.schemaVersion,to:upgraded.schemaVersion,
      before:facts(t),after:facts(upgraded.state.tables),settlements:t.settlements.map(v=>v.result),
      amounts:again.getFinancials(),allFieldsAndFileBytesEqual:true});
    if(name==='synthetic-v1.json'){
      assert.equal(hash(raw),'f80a5faa1901b693d2327de82c9fc30e1b16bfbe004738c4a04f59c7dc22dbe3');
      assert.equal(again.getFinancials().actualPayments,71005.23);
      assert.equal(again.getFinancials().paymentFees,0.08);
      assert.deepEqual(t.settlements.map(v=>v.result),[35000,33000]);
      const app=again.listPaymentApplications().find(x=>x.number==='DEMO-V1-APP');
      assert.equal(app.payeeAccount,'0001');
      const id=again.recordPayment(app.id,{date,amount:2,paymentMethod:'微信付款'});
      assert.equal(again.getActualPayment(id).payeeBank,'合成开户行');
      assert.equal(again.getActualPayment(id).payeeAccount,'0001');
      assert.equal(again.getPaymentApplication(app.id).remainingAmount,0);
      assert.equal((await reopen(again)).getFinancials().actualPayments,71007.23);
    }
  });
}

test('T05/T25 | failed bind, upgrade, import or re-entry preserves session, IDs and disk',async()=>{
  const raw=sample('synthetic-v1.json'), old=JSON.parse(raw);
  for(const fail of [beforeUpgradeKey,demoStorageKey]){
    const storage=local(raw);
    storage.fail=fail;
    const failed=createSession({storage});
    assert.equal(failed.demoSaveStatus.phase,'recovery-failed');
    assert.equal(storage.getItem(demoStorageKey),raw);
    assert.equal(failed.getRejectedDemoBackup(),raw);
    assert.equal(failed.listSales().length,0);
  }
  const storage=local();
  const s=createSession({storage});
  const {p,a}=purchase(s), A=sale(s,'A');
  s.recordPayment(a,wire);
  await new Promise(resolve=>globalThis.setTimeout(resolve,30));
  const before=await dump(s), localBytes=storage.getItem(demoStorageKey);
  assert.ok(localBytes);
  storage.setItem(beforeUpgradeKey,'prior backup');
  storage.fail=demoStorageKey;
  await assert.rejects(s.bindPurchaseToSale(p,A),/保存失败/);
  await assert.rejects(s.importDemoState(old),/保存失败/);
  assert.equal(storage.getItem(beforeUpgradeKey),'prior backup');
  storage.fail=null;
  for(const change of [
    x=>x.schemaVersion=999,
    x=>x.state.tables.purchases[0].saleId='',
    x=>x.state.tables.purchases[0].saleId='missing',
    x=>x.state.tables.payments[0].allocations[0].ranges[0].start='1',
    x=>x.state.tables.payments[0].paymentMethod='现金',
    x=>x.state.tables.sales[0].attachments[0].bytes='bad!',
  ]){
    const broken=clone(old);
    change(broken);
    await assert.rejects(s.importDemoState(broken));
  }
  assert.deepEqual(await dump(s),before);
  assert.equal(storage.getItem(demoStorageKey),localBytes);
  const results=await Promise.all([s.bindPurchaseToSale(p,A),s.bindPurchaseToSale(p,A)]);
  assert.deepEqual(results.sort(),[false,true]);
  const bound=await dump(s);
  assert.equal(bound.nextId,before.nextId+1);
  assert.equal(bound.tables.orderRevisions[0].revision,before.tables.orderRevisions[0].revision+1);
  assert.deepEqual(await dump(createSession({storage})),bound);
  assert.equal(s.getFinancials().actualPayments,18000);
  assert.equal(s.getOrderFinancials(A).actualPayments,18000);
});

test('T02/T04 | manual approved goods split, partial payment and correction retain the recorded recipient',async()=>{
  const s=createSession(), {p,supplierId}=purchase(s);
  const a=s.createPaymentApplication({number:'DEMO-FREE',date,payeeName:'合成代收人',
    lines:[{type:'goods',purchaseId:p,amount:12000}]},{submit:true});
  s.approvePaymentApplication(a);
  const id=s.recordPayment(a,{date,amount:10000,paymentMethod:'现金'});
  const share=s.getActualPayment(id).allocations[0];
  const part=amount=>({amount,applicationId:a,lineId:'line-1'});
  s.splitPaymentAllocation(share.id,{portions:[part(8000),part(2000)]});
  const fresh=await reopen(s);
  assert.equal(fresh.getActualPayment(id).confirmedPayeeId,supplierId);
  assert.equal(fresh.getActualPayment(id).payeeName,'合成代收人');
  const A=sale(fresh,'A');
  fresh.bindPurchaseToSale(p,A);
  fresh.correctFund('payments',id,{fee:3});
  assert.equal((await reopen(fresh)).getOrderFinancials(A).actualGoodsPayments,10000);
  assert.equal(fresh.getPaymentApplication(a).remainingAmount,2000);
  assert.equal(fresh.getFinancials().cashPayments,10003);
});

test('T03/T04 | two independent contracts, one USD payment, historical rounding and fees',async()=>{
  const s=createSession(), supplierId=s.createCustomer(vendor), A=sale(s,'A'), B=sale(s,'B');
  const purchases=['P1','P2'].map(number=>{
    const id=s.createPurchase({number,supplierId,date,amount:5,currency:'USD',rate:7,attachments:[attachment]},{submit:true});
    s.approvePurchase(id);
    return id;
  });
  const lines=purchases.map((purchaseId,i)=>({purchaseId,type:'goods',amount:[0.01,0.02][i]}));
  const app=s.createPaymentApplication({number:'FX',date,currency:'USD',rate:7,payeeId:supplierId,lines},{submit:true});
  s.approvePaymentApplication(app);
  const id=s.recordPayment(app,{date,paymentMethod:'现金',amount:0.03,currency:'USD',rate:7.5,fee:0.01});
  const original=(await dump(s)).tables.payments[0];
  assert.equal(s.getFinancials().unboundGoodsPayments,0.23);
  s.bindPurchaseToSale(purchases[0],A);
  assert.equal(s.getFinancials().unboundGoodsPayments,0.15);
  assert.equal(s.getOrderFinancials(A).actualGoodsPayments,0.08);
  assert.equal(s.getOrderFinancials(B).actualGoodsPayments,0);
  const next=await reopen(s);
  next.bindPurchaseToSale(purchases[1],B);
  const last=await reopen(next);
  const current=(await dump(last)).tables.payments[0];
  original.allocations[0].saleId=A;
  original.allocations[1].saleId=B;
  assert.deepEqual(current,original);
  assert.equal(last.getFinancials().unboundGoodsPayments,0);
  assert.equal(last.getOrderFinancials(A).actualPayments,0.08);
  assert.equal(last.getOrderFinancials(B).actualPayments,0.15);
  assert.equal(last.getFinancials().actualPayments,0.23);
  assert.equal(last.getFinancials().paymentFees,0.08);
  assert.equal(last.getFinancials().cashPayments,0.31);
  output('FX',{id,values:current.allocations.map(x=>[x.id,x.saleId,x.amountCents,x.cnyCents]),fee:current.feeCnyCents});
});

test('T03/T05 | employee draft, contract attachment and sales approval prevent a bypass',async()=>{
  const s=createSession(), A=sale(s,'A',false);
  s.setRole('employeeA');
  const supplierId=s.createCustomer(vendor);
  const input={number:'DRAFT',date,supplierId,amount:42000};
  assert.throws(()=>s.createPurchase(input,{submit:true}),/附件/);
  const id=s.createPurchase(input);
  assert.throws(()=>s.submitPurchase(id),/附件/);
  s.setRole('owner');
  s.bindPurchaseToSale(id,A);
  s.setRole('employeeA');
  assert.throws(()=>s.updatePurchase(id,{...input,saleId:''}),/保留/);
  s.updatePurchase(id,{...input,saleId:A,attachments:[attachment]},{submit:true});
  s.setRole('owner');
  assert.throws(()=>s.approvePurchase(id),/尚未通过/);
  assert.equal(s.getFinancials().actualPayments,0);
  s.approveSale(A);
  s.approvePurchase(id);
  assert.equal((await reopen(s)).getPurchase(id).saleId,A);
});
