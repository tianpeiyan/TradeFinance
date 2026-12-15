import { createSession } from '../../src/demo-acceptance-adapter.mjs';

export const date='2026-12-15';
const usd={date,currency:'USD',rate:7}, cny={date,currency:'CNY',rate:1};
export const proof=new File(['R4 synthetic contract and payment evidence'],'r4-proof.txt',{type:'text/plain',lastModified:1781913600000});
export function saveVersion(s,saleId,number,options={}){
  const preview=s.previewSettlement(saleId,options);
  const id=s.saveSettlement(saleId,{...options,number,date,expectedSourceRevision:preview.sourceRevision});
  return s.getSettlement(id);
}
function purchase(s,supplierId,number,amount,saleId){
  const id=s.createPurchase({...cny,supplierId,number,amount,...(saleId?{saleId}:{}),description:'Synthetic customized goods',attachments:[proof]},{submit:true});
  s.approvePurchase(id);
  return id;
}
function application(s,supplierId,number,purchaseId,amount){
  const id=s.createPaymentApplication({...cny,number,payeeId:supplierId,purpose:'Synthetic goods payment',lines:[{type:'goods',purchaseId,amount}]},{submit:true});
  s.approvePaymentApplication(id);return id;
}
function pay(s,app,number,amount){
  return s.recordPayment(app,{...cny,amount,paymentMethod:'银行转账',submissionId:number,reference:number,attachments:[proof]});
}
function expense(s,number,amount,saleId){
  return s.recordExceptionalPayment({...cny,number,payeeName:'Synthetic service recipient',paymentMethod:'银行转账',amount,reason:'Synthetic actual expense',allocations:[{type:saleId?'direct':'indirect',...(saleId?{saleId}:{}),amount}],attachments:[proof]});
}
export function tax(s,saleId,number,amount){
  return s.recordTaxReceipt({...cny,saleId,number,amount,notes:'Synthetic refund '+number,attachments:[proof]});
}
const target=(receivableId,receivableLineId,amount)=>({receivableId,receivableLineId,amount});

// Build the R0 main-chain business facts through the same session API used
// by the application. No direct edits to product state or mocked calculators.
export function buildV1(){
  const s=createSession();
  const customerId=s.createCustomer({name:'R4 合成客户'});
  const supplierId=s.createCustomer({name:'R4 合成供应商',type:'supplier',accountName:'R4 original beneficiary',accountNumber:'000420',bankName:'R4 original bank'});
  const pa=purchase(s,supplierId,'R4-PO-A',42000);
  const initial=application(s,supplierId,'R4-APP-A-FIRST',pa,18000);
  const firstPayment=pay(s,initial,'R4-PAY-A-FIRST',18000);
  const beforeLink={actualPayments:s.getFinancials().actualPayments,unboundGoodsPayments:s.getFinancials().unboundGoodsPayments};
  function sale(number,amount){
    const id=s.createSale({...usd,customerId,number,amount,attachments:[proof]},{submit:true});
    s.approveSale(id);return id;
  }
  const a=sale('R4-A',10000),b=sale('R4-B',5000);
  s.bindPurchaseToSale(pa,a);
  const afterLink={actualPayments:s.getFinancials().actualPayments,unboundGoodsPayments:s.getFinancials().unboundGoodsPayments};
  const tailApp=application(s,supplierId,'R4-APP-A-TAIL',pa,24000);
  const pb=purchase(s,supplierId,'R4-PO-B',21000,b);
  pay(s,application(s,supplierId,'R4-APP-B',pb,21000),'R4-PAY-B',21000);
  const costA=expense(s,'R4-COST-A',1800,a);
  expense(s,'R4-COST-B',900,b);expense(s,'R4-INDIRECT',600);
  const deposit=s.createReceipt({...usd,customerId,number:'R4-DEPOSIT',amount:5000,allocations:[{saleId:a,amount:3000},{saleId:b,amount:2000}],attachments:[proof]});
  function batch(number,aa,bb,adjustments){
    const ship=s.createShipment({...usd,number,description:'Synthetic combined shipment',lines:[
      {saleId:a,mode:'amount',amount:aa},{saleId:b,mode:'amount',amount:bb}],attachments:[proof]});
    const lines=s.getShipment(ship).lines;
    const id=s.createReceivable({...usd,number:number+'-AR',lines:lines.map((line,i)=>({
      saleId:line.saleId,sourceType:'shipment',shipmentLineIds:[line.id],adjustments:adjustments[i]??[]})),attachments:[proof]});
    s.confirmReceivable(id);
    return {id,a:s.getReceivable(id).lines.find(x=>x.saleId===a).id,b:s.getReceivable(id).lines.find(x=>x.saleId===b).id};
  }
  const one=batch('R4-S1',4000,3000,[[{amount:-100,reason:'A quality deduction'}],[{amount:50,reason:'B packing charge'}]]);
  const two=batch('R4-S2',6000,2000,[]);
  const dep=s.getReceipt(deposit).allocations;
  s.confirmCollections([{fundAllocationId:dep[0].id,...target(one.id,one.a,3000)},{fundAllocationId:dep[1].id,...target(one.id,one.b,2000)}]);
  const middle=s.createReceipt({...usd,rate:7.2,customerId,number:'R4-MIDDLE',amount:4950,allocations:[{saleId:a,amount:2900},{saleId:b,amount:2050}],attachments:[proof]});
  const taxA=tax(s,a,'R4-TAX-A-1',1500), taxB=tax(s,b,'R4-TAX-B-1',800);
  return {s,a,b,customerId,supplierId,pa,pb,tailApp,firstPayment,costA,deposit,middle,one,two,taxA,taxB,beforeLink,afterLink};
}
export function collectMiddle(w){
  const {s,middle,one,two}=w;
  const shares=s.getReceipt(middle).allocations;
  s.confirmCollections([
    {fundAllocationId:shares[0].id,...target(one.id,one.a,900)},
    {fundAllocationId:shares[0].id,...target(two.id,two.a,2000)},
    {fundAllocationId:shares[1].id,...target(one.id,one.b,1050)},
    {fundAllocationId:shares[1].id,...target(two.id,two.b,1000)},
  ]);
}
export function addTail(w,{includeRefund=true}={}){
  const {s,a,b,customerId,two,tailApp}=w;
  s.createReceipt({...usd,rate:7.1,customerId,number:'R4-FINAL',amount:5000,allocations:[
    {saleId:a,amount:4000,collections:[target(two.id,two.a,4000)]},
    {saleId:b,amount:1000,collections:[target(two.id,two.b,1000)]}],attachments:[proof]});
  pay(s,tailApp,'R4-PAY-A-TAIL',24000);
  expense(s,'R4-COST-A-LATER',300,a);
  if(includeRefund)tax(s,a,'R4-TAX-A-2',500);
}
