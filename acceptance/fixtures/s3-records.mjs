import { createSession } from '../../src/demo-acceptance-adapter.mjs';

export const date = '2026-12-01';
export function orders(amount = 1000, second = 400) {
  const s = createSession();
  const customerId = s.createCustomer({ name: '合成客户甲', code: 'S3-C' });
  function sale(number, amount) {
    const id = s.createSale({ customerId, date, number, amount }, { submit: true });
    s.approveSale(id);
    return id;
  }
  const a = sale('S3-A', amount);
  const b = sale('S3-B', second);
  function due(saleId, number) {
    const id = s.createReceivable({ saleId, number, date, sourceType: 'sale' });
    s.confirmReceivable(id);
    return id;
  }
  return { s, a, b, customerId, due };
}

export function shipments() {
  const w = orders();
  const ids = ['INV-SINGLE', 'INV-SINGLE', 'INV-OTHER', ''].map((invoiceNumber, i) =>
    w.s.createShipment({ saleId: w.a, date, number: 'S3-SHIP-' + (i + 1), invoiceNumber, amount: 250, description: '合成批次' }));
  w.s.createShipment({ saleId: w.b, date, number: 'S3-SHIP-B', invoiceNumber: 'INV-B', amount: 400, description: '乙单批次' });
  return { ...w, ids };
}

export function payments() {
  const w = orders();
  const { s, a, due } = w;
  const ar = due(a, 'S3-AR-A');
  const payeeId = s.createCustomer({ name: '合成货代', type: 'forwarder' });
  const payment = { payeeId, date, number: 'PAY-TEST', amount: 180, account: 'S3-OUT', bankReference: 'BANK-TEST',
    reason: '合成运费', allocations: [{ saleId: a, amount: 180, type: 'direct', reason: '合成费用核对' }] };
  const id = s.recordExceptionalPayment({ ...payment, paymentMethod: '银行转账' });
  const other = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, number: 'PAY-OTHER', account: 'S3-OTHER', allocations: [] });
  const missing = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, number: 'PAY-MISSING', amount: 50, bankReference: '', allocations: [] });
  return { ...w, id, ar, payment, other, missing };
}
