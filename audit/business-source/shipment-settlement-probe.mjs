import console from 'node:console';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-session.mjs';
import { settlementSummary, settlementBreakdown } from '../../src/settlement-views.mjs';

const date = '2026-12-01';
const out = { baseline: '22150c496fff0802433570b93ef2186dd0fb24c9', evidence: [] };
const errorOf = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k,o[k]]));
const api = (s, match) => Object.keys(s).filter(k => match.test(k));
function world(amount = 1000) {
  const s = createSession();
  const customerId = s.createCustomer({ name: '合成审查客户', type: 'customer' });
  const supplierId = s.createCustomer({ name: '合成审查供应商', type: 'supplier' });
  const saleId = s.createSale({ customerId, number: 'AUDIT-SALE', amount, date, currency: 'CNY', rate: 1 }, { submit: true });
  s.approveSale(saleId);
  return { s, customerId, supplierId, saleId };
}
function shipment(s,saleId,number,amount) {
  return s.createShipment({saleId,number,amount,date,currency:'CNY',rate:1,description:'合成出运'});
}
function receivable(s,saleId,number,shipmentIds=[], adjustments=[], confirm=true) {
  const input={saleId,number,date,sourceType:shipmentIds.length?'shipment':'sale',shipmentIds,currency:'CNY',rate:1,adjustments};
  const id=s.createReceivable(input); if(confirm) s.confirmReceivable(id); return {id,input};
}
function receipt(s,customerId,saleId,receivableId,amount) {
  const id=s.createReceipt({customerId,number:'AUDIT-RECEIPT-'+s.listReceipts().length,amount,date,currency:'CNY',rate:1});
  return {id,allocationId:s.allocateReceipt(id,{saleId,receivableId,amount})};
}
function save(s,saleId,number,opts={}) {
  const preview=s.previewSettlement(saleId,opts);
  const id=s.saveSettlement(saleId,{...opts,number,date,expectedSourceRevision:preview.sourceRevision});
  return {id,preview,snapshot:s.getSettlement(id)};
}

// S1: A price allowance after confirmation is not a cash refund.
{
  const {s,saleId,customerId}=world();
  const {id,input}=receivable(s,saleId,'AUDIT-AR');
  const updateError=errorOf(()=>s.updateReceivable(id,{...input,adjustments:[{amount:-100,reason:'确认后约定折让'}]}));
  const replacement=receivable(s,saleId,'AUDIT-AR-REVISED',[],[{amount:-100,reason:'确认后约定折让'}],false);
  const confirmReplacementError=errorOf(()=>s.confirmReceivable(replacement.id));
  receipt(s,customerId,saleId,id,900);
  const adjusted=save(s,saleId,'AUDIT-SET-ADJUST',{adjustments:[{amount:-100,reason:'独立核算调整无法代替应收折让'}]});
  const f=s.getReceivableFinancials(id);
  assert.equal(f.outstandingAmount,100);
  assert.ok(updateError&&confirmReplacementError);
  out.evidence.push({case:'S1-confirmed-receivable-correction',updateError,confirmReplacementError,
    receivableFinancials:f,settlementAdjustedResult:adjusted.snapshot.result,unresolved:adjusted.snapshot.unresolved,
    availableRelatedApi:api(s,/Receivable|Credit|Cancel|Void/)});
}

// S2: Saving a shipment immediately counts it; no draft/amend/cancel path exists.
{
  const {s,saleId}=world();
  const wrong=shipment(s,saleId,'AUDIT-WRONG-SHIP',10000);
  const afterWrong=s.getOrderFinancials(saleId).shippedAmount;
  const negativeCorrectionError=errorOf(()=>shipment(s,saleId,'AUDIT-CORRECTION-SHIP',-9000));
  const replacement=shipment(s,saleId,'AUDIT-CORRECT-SHIP',1000);
  assert.equal(s.getOrderFinancials(saleId).shippedAmount,11000);
  out.evidence.push({case:'S2-shipment-correction',wrong,replacement,afterWrong,
    afterReplacement:s.getOrderFinancials(saleId).shippedAmount,negativeCorrectionError,
    availableRelatedApi:api(s,/Shipment|Cancel|Void/)});
}

// S3: A delivered but unbilled second batch is not an unresolved settlement item.
{
  const {s,saleId,customerId}=world();
  const first=shipment(s,saleId,'AUDIT-SHIP-1',600);
  const {id}=receivable(s,saleId,'AUDIT-AR-1',[first]);
  receipt(s,customerId,saleId,id,600);
  const firstSave=save(s,saleId,'AUDIT-SET-1');
  const revisionBefore=s.getSettlementSourceRevision(saleId);
  const second=shipment(s,saleId,'AUDIT-SHIP-2',400);
  const draft=receivable(s,saleId,'AUDIT-AR-2',[second],[],false);
  const current=s.previewSettlement(saleId);
  const html=settlementSummary(current)+settlementBreakdown(current);
  const stillSaved=s.getSettlement(firstSave.id);
  assert.equal(current.unresolved.length,0);
  assert.equal(stillSaved.status,'saved');
  assert.equal(current.sourceRevision,revisionBefore);
  out.evidence.push({case:'S3-unbilled-delivery-not-in-settlement-warnings',revisionBefore,
    revisionAfter:s.getSettlementSourceRevision(saleId),currentFinancials:s.getOrderFinancials(saleId),
    firstSavedResult:firstSave.snapshot.result,savedStatusAfterNewShipment:stillSaved.status,
    draftReceivable:pick(s.getReceivable(draft.id),['number','status','amount']),unresolved:current.unresolved,
    shownNoUnresolved:html.includes('暂无未结事项'),shownStageWarning:html.includes('阶段性结果')});
}

// S4: One known order's paid cost remains absent by default until formally collected.
{
  const {s,saleId,customerId,supplierId}=world();
  const {id}=receivable(s,saleId,'AUDIT-AR');
  receipt(s,customerId,saleId,id,1000);
  const purchaseId=s.createPurchase({saleId,supplierId,number:'AUDIT-PO',amount:600,date,currency:'CNY',rate:1,description:'合成采购',attachments:[{name:'synthetic-contract.txt',size:1}]},{submit:true});
  s.approvePurchase(purchaseId);
  const applicationId=s.createPaymentApplication({payeeId:supplierId,number:'AUDIT-PAY-APPLICATION',date,currency:'CNY',rate:1,purpose:'货款',lines:[{type:'goods',saleId,purchaseId,amount:600}]},{submit:true});
  s.approvePaymentApplication(applicationId);
  const paymentId=s.recordPayment(applicationId,{date,amount:600,currency:'CNY',rate:1,fee:10,reference:'AUDIT-PAYMENT'});
  const allocation=s.getActualPayment(paymentId).allocations[0];
  const def=s.previewSettlement(saleId);
  const inc=s.previewSettlement(saleId,{includedUncollected:[{fundAllocationId:allocation.id,amount:600,reason:'货款已按订单实际支付'}]});
  assert.equal(def.result,1000); assert.equal(inc.result,400);
  out.evidence.push({case:'S4-formal-only-default-is-policy-not-implementation-bug',
    currentCashDifference:s.getOrderFinancials(saleId).currentCashDifference,
    defaultSettlement:pick(def,['receipts','goodsPayments','result','uncollectedPayments','taxBaseGoodsPayments','theoreticalRefund']),
    defaultUnresolved:def.unresolved,explicitlyIncludingPaidGoodsResult:inc.result,
    company:pick(s.getFinancials(),['actualPayments','paymentFees','cashPayments','netCash']),
    order:pick(s.getOrderFinancials(saleId),['actualPayments','currentCashDifference'])});
  // Known good behavior: saved source changes stale it, no repeat cash, caller cannot rewrite history.
  const v1=save(s,saleId,'AUDIT-SET-V1');
  const taxId=s.recordTaxReceipt({saleId,number:'AUDIT-TAX',date,amount:50,currency:'CNY',rate:1});
  const staleSaveError=errorOf(()=>s.saveSettlement(saleId,{number:'AUDIT-STALE',date,expectedSourceRevision:v1.preview.sourceRevision}));
  const v2=save(s,saleId,'AUDIT-SET-V2');
  const external=s.getSettlement(v1.id);external.result=999999;
  assert.equal(s.getSettlement(v1.id).result,1000);
  assert.equal(s.getSettlement(v1.id).status,'stale');
  assert.equal(s.getSettlement(v2.id).status,'saved');
  assert.equal(s.listTaxReceipts().length,1);
  out.evidence.push({case:'P1-positive-settlement-history-and-tax',staleSaveError,taxId,
    oldVersion:pick(s.getSettlement(v1.id),['result','status','version']),
    newVersion:pick(s.getSettlement(v2.id),['result','status','version']),
    taxRecordCount:s.listTaxReceipts().length,actualTaxReceipts:s.getFinancials().actualTaxReceipts});
}

// S5: Batch tax refund allocation currently has no model (a design limitation).
{
  const {s,saleId,customerId}=world();
  const second=s.createSale({customerId,number:'AUDIT-SALE-2',amount:1000,date,currency:'CNY',rate:1},{submit:true});s.approveSale(second);
  s.recordTaxReceipt({saleId,number:'BANK-TAX-ONE',date,amount:60,currency:'CNY',rate:1});
  const secondPartError=errorOf(()=>s.recordTaxReceipt({saleId:second,number:'BANK-TAX-ONE',date,amount:40,currency:'CNY',rate:1}));
  assert.ok(secondPartError);
  out.evidence.push({case:'S5-tax-batch-allocation-design-limitation',secondPartError,
    records:s.listTaxReceipts().map(t=>pick(t,['number','saleId','amount'])),
    availableTaxApi:api(s,/Tax/)});
}

// Known good behavior: advance receipts are cash, never automatically receivable/profit.
{
  const {s,saleId,customerId}=world();
  receipt(s,customerId,saleId,undefined,300);
  const preview=s.previewSettlement(saleId);
  out.evidence.push({case:'P2-positive-prepayment-boundary',financials:s.getOrderFinancials(saleId),
    preview:pick(preview,['result','uncollectedReceipts','unresolved']),
    mislabeledProfit:/(?:利润|已实现收益)/.test(settlementSummary(preview))});
}

console.log(JSON.stringify(out,null,2));
