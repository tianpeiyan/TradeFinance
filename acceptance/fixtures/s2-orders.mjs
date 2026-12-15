import { createSession } from '../../src/demo-acceptance-adapter.mjs';

export const date = '2026-11-01';
export const evidence = new File(['S2 synthetic order evidence'], 's2-proof.txt', { type: 'text/plain', lastModified: 100 });
export function order({ currency = 'USD', rate = 7.1, amount = 20200 } = {}) {
  const s = createSession();
  const customerId = s.createCustomer({ name: 'S2 合成客户' });
  const supplierId = s.createCustomer({ name: 'S2 合成供应商', type: 'supplier' });
  s.createCustomer({ name: 'S2 合成货代', type: 'forwarder' });
  function sale(number) {
    const id = s.createSale({ customerId, number, date, amount, currency, rate, paymentTerms: '到货后付款' }, { submit: true });
    s.approveSale(id);
    return id;
  }
  const saleId = sale('S2-SALE');
  function receivable(options = {}) {
    const id = s.createReceivable({ saleId, number: 'S2-AR', sourceType: 'sale', date, currency, rate, ...options });
    s.confirmReceivable(id);
    return id;
  }
  function receipt(number, value, allocations = [], fields = {}) {
    return s.createReceipt({ customerId, number, date: '2026-12-09', amount: value, currency, rate,
      account: 'S2-IN', bankReference: 'BANK-' + number, allocations, ...fields });
  }
  function purchase(fields = {}) {
    const id = s.createPurchase({ saleId, supplierId, number: 'S2-PO', amount: 10000, currency: 'CNY', rate: 1,
      date, description: '合成货物', attachments: [evidence], ...fields }, { submit: true });
    s.approvePurchase(id);
    return id;
  }
  function application(number, lines, fields = {}) {
    const id = s.createPaymentApplication({ payeeId: supplierId, number, purpose: '合成货款', lines, date, ...fields }, { submit: true });
    s.approvePaymentApplication(id);
    return id;
  }
  function pay(applicationId, value, reference, fields = {}) {
    const id = s.recordPayment(applicationId, { paymentMethod: '银行转账', date: '2026-12-10', amount: value, account: 'S2-OUT', reference,
      attachments: [evidence], ...fields });
    return s.getActualPayment(id).allocations[0];
  }
  return { s, saleId, customerId, supplierId, sale, receivable, receipt, purchase, application, pay };
}

export function stage() {
  const w = order();
  const { s, saleId, purchase, application, pay, receivable, receipt } = w;
  const purchaseId = purchase({ amount: 90400 });
  const applicationId = application('S2-COST', [{ type: 'goods', purchaseId, amount: 90400 }]);
  const share = pay(applicationId, 90400, 'S2-PAID');
  const receivableId = receivable({ expectedReceiptDate: '2026-11-30' });
  const receiptId = receipt('S2-IN-6000', 6000);
  s.allocateReceipt(receiptId, { saleId, amount: 6000, receivableId });
  const [collectionId] = s.confirmCollections([{ fundAllocationId: share.id, receivableId, amount: 27120 }]);
  return { ...w, purchaseId, applicationId, share, receivableId, collectionId };
}

export function paidContract() {
  const w = order({ amount: 50000, rate: 7.2 });
  const { s, saleId, purchase, application, pay, receivable, receipt } = w;
  const receivableId = receivable();
  const receiptId = receipt('S2-IN-50000', 50000);
  s.allocateReceipt(receiptId, { saleId, amount: 50000, receivableId });
  const purchaseId = purchase();
  const base = application('S2-BASE', [{ type: 'goods', purchaseId, amount: 10000 }]);
  const share = pay(base, 10000, 'S2-PAID-BASE');
  s.confirmCollections([{ fundAllocationId: share.id, receivableId, amount: 10000 }]);
  return { ...w, purchaseId, base, receivableId };
}

export function save(s, saleId, number, options = {}) {
  const preview = s.previewSettlement(saleId, options);
  const id = s.saveSettlement(saleId, { ...options, number, date: '2026-11-30', expectedSourceRevision: preview.sourceRevision });
  return s.getSettlement(id);
}
