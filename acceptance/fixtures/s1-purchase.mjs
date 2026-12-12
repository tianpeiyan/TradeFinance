import { createSession } from '../../src/demo-acceptance-adapter.mjs';

export const date = '2026-10-20';
export const supplier = '合成核对供应商';
export function purchaseScenario() {
  const s = createSession();
  const customerId = s.createCustomer({ name: '合成出口客户' });
  const supplierId = s.createCustomer({ name: supplier, type: 'supplier' });
  const order = (number, currency, rate) => {
    const id = s.createSale({ number, currency, rate, date, amount: 20000, customerId }, { submit: true });
    s.approveSale(id);
    return id;
  };
  const saleId = order('S1-SALE', 'CNY', 1);
  const usd = order('S1-USD', 'USD', 7.2);
  const eur = order('S1-EUR', 'EUR', 7.8);
  const contract = (number) => {
    const id = s.createPurchase({ date, number, amount: 10000, supplierId, saleId, description: '合成采购',
      attachments: [new File(['Synthetic contract ' + number], number + '.txt', { type: 'text/plain' })],
    }, { submit: true });
    s.approvePurchase(id);
    return id;
  };
  const a = contract('S1-PO-A');
  const b = contract('S1-PO-B');
  const applicationId = s.createPaymentApplication({
    number: 'S1-AP', date, payeeId: supplierId, purpose: '两份等额采购',
    lines: [a, b].map((purchaseId) => ({ type: 'goods', purchaseId, amount: 10000 })),
  }, { submit: true });
  s.approvePaymentApplication(applicationId);
  const [lineA, lineB] = s.getPaymentApplication(applicationId).lines;
  return { s, saleId, supplierId, usd, eur, a, b, lineA, lineB, applicationId };
}
