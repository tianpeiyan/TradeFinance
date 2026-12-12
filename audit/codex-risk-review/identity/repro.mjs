import { createSession } from '../../../src/demo-acceptance-adapter.mjs';
const out = {};
const date = '2026-06-20';
function world() {
  const s = createSession();
  const customerId = s.createCustomer({ name: '合成客户 A', type: 'customer' });
  const saleId = s.createSale({ customerId, number: 'SYN-A', date, currency: 'CNY', rate: 1, amount: 10000 }, {submit:true});
  s.approveSale(saleId);
  return {s,customerId,saleId};
}
{
  const {s,customerId,saleId} = world();
  const shipmentId = s.createShipment({saleId,number:'SHIP-A',date,currency:'CNY',rate:1,amount:10000,description:'合成出运'});
  const arInput = {saleId,number:'AR-A',date,currency:'CNY',rate:1,sourceType:'shipment',shipmentIds:[shipmentId],adjustments:[{amount:-720,reason:'合成人民币折让'}]};
  const arId = s.createReceivable(arInput);
  s.updateShipment(shipmentId,{changes:{currency:'USD'},reason:'测试遗漏新汇率',expectedVersion:s.getShipment(shipmentId).version});
  out.B01_api_currency_only = s.getShipment(shipmentId);
  s.updateReceivable(arId,{...arInput,currency:'USD'});
  s.confirmReceivable(arId);
  out.B01_confirmed_without_rechecked_rate_adjustments = s.getReceivable(arId);
}
{
  const {s,customerId,saleId} = world();
  const b = s.createCustomer({name:'合成客户 B'});
  const other = s.createSale({customerId:b,number:'SYN-B',date,currency:'CNY',rate:1,amount:10000},{submit:true});
  s.approveSale(other);
  const input = {saleId,number:'AR-LOCK',date,currency:'CNY',rate:1,sourceType:'sale',adjustments:[{amount:-500,reason:'A折让'}]};
  const ar = s.createReceivable(input);
  try {s.updateReceivable(ar,{...input,saleId:other});}
  catch (error) {out.B02_existing_ar_order_guard=error.message;}
  out.B02_ar_preserved={saleId:s.getReceivable(ar).saleId,customerId:s.getReceivable(ar).customerId};
}
{
  const {s,customerId,saleId} = world();
  const receipt = {customerId,date,currency:'CNY',rate:1,amount:2500,bankReference:'BANK-0001'};
  const first = s.createReceipt({...receipt,number:'RCPT-1',account:'6222 0000 1111 2222'});
  const second = s.createReceipt({...receipt,number:'RCPT-2',account:'6222000011112222'});
  const fresh = createSession();
  const restore = await fresh.importDemoState(await s.exportDemoState());
  out.B03 = {first,second,accounts:s.listReceipts().map(x=>x.account),cash:s.getFinancials().actualReceipts,restored:restore.restored,restoredCash:fresh.getFinancials().actualReceipts};
  try {s.createReceipt({...receipt,number:'RCPT-3',account:' 6222000011112222 '});}
  catch (e) {out.B03_trim_control=e.message;}
}
{
  const s = createSession();
  const sample = await s.loadTeachingScenario({scenarioId:'A',stage:'settled'});
  const saleId = sample.saleIds[0];
  const before = s.previewSettlement(saleId).result;
  const tax = s.listTaxReceipts(saleId)[0];
  const fullWidth = tax.number.replace(/[A-Z0-9-]/g,c=>String.fromCharCode(c.charCodeAt(0)+0xFEE0));
  const id = s.recordTaxReceipt({saleId,number:fullWidth,date:tax.date,currency:'CNY',rate:1,amount:tax.amount,attachments:tax.attachments});
  const fresh = createSession();
  const restore = await fresh.importDemoState(await s.exportDemoState());
  out.B04={before,after:s.previewSettlement(saleId).result,taxBefore:tax.number,taxAfter:s.getTaxReceipt(id).number,actualTaxReceipts:s.getOrderFinancials(saleId).actualTaxReceipts,restored:restore.restored,restoredResult:fresh.previewSettlement(saleId).result};
}
console.log(JSON.stringify(out,null,2));
