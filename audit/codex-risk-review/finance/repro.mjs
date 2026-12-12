import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createSession } from '../../../src/demo-session.mjs';
import { workbench, dashboard, orderDetails } from '../../../src/views.mjs';
import { settlementReview, settlementDetails } from '../../../src/settlement-views.mjs';
globalThis.window = { matchMedia: () => ({ matches:true, addEventListener(){} }) };
const { createShippingUi } = await import('../../../src/shipping-ui.mjs');
const out = new URL('./', import.meta.url);
const s = createSession();
const date = '2026-11-01';
const attachments = [new File(['synthetic audit evidence'], 'synthetic.txt')];
const customerId = s.createCustomer({name:'审查客户 A',type:'customer'});
const supplierId = s.createCustomer({name:'审查供应商',type:'supplier'});
const saleId = s.createSale({customerId,number:'AUDIT-SALE',date,amount:20200,currency:'USD',rate:7.1}, {submit:true});
s.approveSale(saleId);
const purchaseId = s.createPurchase({saleId,supplierId,number:'AUDIT-PURCHASE',date,amount:90400,currency:'CNY',rate:1,description:'合成采购',attachments},{submit:true});
s.approvePurchase(purchaseId);
const applicationId = s.createPaymentApplication({payeeId:supplierId,number:'AUDIT-APPLICATION',date,purpose:'合成货款',currency:'CNY',rate:1,lines:[{type:'goods',saleId,purchaseId,amount:90400}]},{submit:true});
s.approvePaymentApplication(applicationId);
const paymentId = s.recordPayment(applicationId,{date:'2026-12-10',reference:'AUDIT-BANK-PAY',amount:90400,currency:'CNY',rate:1,fee:0});
const receivableId = s.createReceivable({saleId,number:'AUDIT-AR',date,sourceType:'sale',currency:'USD',rate:7.1,expectedReceiptDate:'2026-11-30'});
s.confirmReceivable(receivableId);
const receiptId = s.createReceipt({customerId,number:'AUDIT-RECEIPT',date:'2026-12-09',amount:6000,currency:'USD',rate:7.1});
s.allocateReceipt(receiptId,{saleId,amount:6000,receivableId});
const fundAllocationId = s.getActualPayment(paymentId).allocations[0].id;
s.confirmCollections([{fundAllocationId,receivableId,amount:27120}]);
const preview = s.previewSettlement(saleId);
assert.equal(preview.result,15480);
assert.equal(preview.uncollectedPayments,63280);
assert.equal(s.getOrderFinancials(saleId).currentCashDifference,-47800);
assert.equal(s.getReceivableFinancials(receivableId).outstandingAmount,14200);
const settlementId = s.saveSettlement(saleId,{number:'AUDIT-SETTLEMENT',date:'2026-11-30',expectedSourceRevision:preview.sourceRevision});
const saved = s.getSettlement(settlementId);
const names = (id) => s.listCustomers().find(c=>c.id===id)?.name;
const pages = {
  workbench:workbench(s,names),
  dashboard:dashboard(s,names,{}),
  order:orderDetails(s,s.getSale(saleId),names(customerId)),
  preview:settlementReview(s,s.getSale(saleId),{preview}),
  saved:settlementDetails(s,saved),
};
for (const [name,html] of Object.entries(pages)) writeFileSync(new URL(name+'.html',out),html);
const text = (html) => html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
const summary = {
  commit:'5bb0a7d6790832a3c200801b2b911f9b2db1418a',
  facts:{receipts:s.getOrderFinancials(saleId).actualReceipts,payments:s.getOrderFinancials(saleId).actualPayments,formalPayments:s.getOrderFinancials(saleId).formalPayments,uncollectedPayments:preview.uncollectedPayments,settlementResult:preview.result,cashDifference:s.getOrderFinancials(saleId).currentCashDifference},
  F01:{expectedReceiptDate:s.getReceivable(receivableId).expectedReceiptDate,receivableBalance:s.getReceivableFinancials(receivableId),workbenchText:text(pages.workbench)},
  F02:{eligibleCandidates:s.getCollectionCandidates(receivableId),workbenchSaysClear:text(pages.workbench).includes('暂无待办')},
  F03:{previewHasPhase:text(pages.preview).includes('阶段性结果'),previewHasExcludedCosts:text(pages.preview).includes('未纳入成本'),savedHasPhase:text(pages.saved).includes('阶段性结果'),dashboardHasPhase:text(pages.dashboard).includes('阶段性结果'),orderHasPhase:text(pages.order).includes('阶段性结果'),dashboardHasExcludedCosts:text(pages.dashboard).includes('未纳入成本'),orderHasExcludedCosts:text(pages.order).includes('未纳入成本')},
  F04:{savedDate:saved.date,includedSources:saved.formalSources.map(x=>({kind:x.kind,amount:x.amount,cnyAmount:x.cnyAmount,date:x.date})),result:saved.result},
  F05:{orderText:text(pages.order),allOrderFinancials:s.getOrderFinancials(saleId)},
};
writeFileSync(new URL('fixture-f01-f05.json',out),JSON.stringify(await s.exportDemoState(),null,2));
const taxId=s.recordTaxReceipt({saleId,number:'AUDIT-TAX',date:'2026-12-11',amount:9500});
const taxPreview=s.previewSettlement(saleId);
summary.F06={theoretical:taxPreview.theoreticalRefund,actual:taxPreview.actualRefund,estimatedDifference:taxPreview.theoreticalRefund-taxPreview.actualRefund,unresolved:taxPreview.unresolved.map(x=>({kind:x.kind,amount:x.amount,message:x.message})),taxRecord:s.getTaxReceipt(taxId)};
const sale2=s.createSale({customerId,number:'AUDIT-SALE-2',date,amount:1000,currency:'CNY',rate:1},{submit:true});
s.approveSale(sale2);
const shipmentId=s.createShipment({saleId:sale2,number:'AUDIT-SHIPMENT',invoiceNumber:'INV-SINGLE',date,amount:1000,currency:'CNY',rate:1,description:'合成出运'});
let captured;
const ui=createShippingUi(s,{openDialog(title,html,opts){captured={title,html};},finish(){},downloadFile(){}});
ui.actions['receivable-from-shipment']({dataset:{id:shipmentId}});
writeFileSync(new URL('u04-form.html',out),captured.html);
summary.U04={shipmentInvoice:s.getShipment(shipmentId).invoiceNumber,receivableInvoiceField:captured.html.match(/<input[^>]*name="invoiceNumber"[^>]*>/)?.[0],title:captured.title};
writeFileSync(new URL('results.json',out),JSON.stringify(summary,null,2));
writeFileSync(new URL('fixture.json',out),JSON.stringify(await s.exportDemoState(),null,2));
console.log(JSON.stringify({...summary,F05:{orderHasOriginalCurrencyOutstanding:text(pages.order).includes('14,200'),...summary.F05,orderText:undefined},F01:{...summary.F01,workbenchText:summary.F01.workbenchText.slice(0,1000)}},null,2));
