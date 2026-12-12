import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createSession } from '../../../src/demo-session.mjs';
import { purchasingContext, purchaseForm, purchaseDetails, paymentsPage, eligiblePurchases } from '../../../src/purchasing-views.mjs';
import { orderCashDetails, actualPaymentsTable } from '../../../src/cash-views.mjs';
import { settlementBreakdown } from '../../../src/settlement-views.mjs';
globalThis.window = { matchMedia: () => ({ matches: true, addEventListener() {} }) };
const { createPurchasingUi } = await import('../../../src/purchasing-ui.mjs');
const output = new URL('./', import.meta.url);
const date = '2026-12-10';
const filters = { query: '', status: '', type: '', paymentStatus: '', allocation: '', date: '' };
const plain = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const row = (html, number) => plain(html.match(new RegExp('<tr data-testid="payment-row-' + number + '">([\\s\\S]*?)</tr>'))?.[1] || '');
function world(currency = 'CNY', rate = 1) {
  const s = createSession();
  const customer = s.createCustomer({ name: '独立复核客户', type: 'customer' });
  const vendor = s.createCustomer({ name: '独立复核供应商', type: 'supplier' });
  const sale = s.createSale({ customerId: customer, number: 'RISK-SALE', date, amount: 50000, currency, rate }, { submit: true });
  s.approveSale(sale);
  const due = s.createReceivable({ saleId: sale, number: 'RISK-AR', date, sourceType: 'sale', currency, rate });
  s.confirmReceivable(due);
  s.createReceipt({ customerId: customer, number: 'RISK-RECEIPT', date, amount: 50000, currency, rate,
    allocations: [{ saleId: sale, amount: 50000, collections: [{ receivableId: due, amount: 50000 }] }] });
  const purchase = (number, amount = 10000, purchaseCurrency = 'CNY', purchaseRate = 1) => {
    const id = s.createPurchase({ saleId: sale, supplierId: vendor, number, date, amount,
      currency: purchaseCurrency, rate: purchaseRate, description: '复核采购',
      attachments: [new File(['synthetic contract'], 'synthetic.txt', { type: 'text/plain' })] }, { submit: true });
    s.approvePurchase(id);
    return id;
  };
  const application = (number, lines) => {
    const id = s.createPaymentApplication({ number, date, payeeId: vendor, currency: 'CNY', rate: 1,
      purpose: '复核货款', lines }, { submit: true });
    s.approvePaymentApplication(id);
    return id;
  };
  const pay = (id, amount, reference) => {
    const actual = s.recordPayment(id, { date, amount, rate: 1, account: 'RISK-ACCOUNT', reference });
    s.confirmCollections(s.getActualPayment(actual).allocations.map((share) => ({
      receivableId: due, fundAllocationId: share.id, amount: share.amount,
    })));
    return actual;
  };
  return { s, customer, vendor, sale, due, purchase, application, pay };
}

const b06 = world();
const pc = b06.purchase('RISK-PC');
const base = b06.application('RISK-BASE', [{ type: 'goods', purchaseId: pc, amount: 10000 }]);
const payment = b06.pay(base, 10000, 'BANK-BASE-10000');
const extra = b06.application('RISK-EXTRA', [{ type: 'goods', purchaseId: pc, amount: 1000 }]);
b06.pay(extra, 400, 'BANK-EXTRA-400');
const preview = b06.s.previewSettlement(b06.sale);
const purchase = b06.s.getPurchase(pc);
const app = b06.s.getPaymentApplication(extra);
assert.equal(purchase.unpaidAmount, 0);
assert.equal(app.remainingAmount, 600);
assert.equal(preview.unresolved.length, 0);
assert.ok(settlementBreakdown(b06.s, preview).includes('暂无未结事项'));
const manage = row(paymentsPage(b06.s, filters), 'RISK-BASE');
const detail = row(purchaseDetails(b06.s, purchase), 'RISK-BASE');
assert.ok(manage.includes('已归集'));
assert.ok(detail.includes('待正式归集'));
const cash = b06.s.getActualPayment(payment);
const orderHtml = orderCashDetails(b06.s, b06.sale);
const actualHtml = actualPaymentsTable([cash]);
assert.ok(orderHtml.includes('>' + cash.number + '</a>'));
assert.ok(actualHtml.includes('>BANK-BASE-10000</a>'));
const results = {
  commit: '5bb0a7d6790832a3c200801b2b911f9b2db1418a',
  B06: { contractAmount: purchase.amount, paidAmount: purchase.paidAmount, contractUnpaid: purchase.unpaidAmount,
    overpaidAmount: purchase.overpaidAmount, occupiedAmount: purchase.occupiedAmount,
    extraApplicationTotal: app.amount, extraPaid: app.paidAmount, extraRemaining: app.remainingAmount,
    unresolved: preview.unresolved, obligations: preview.obligations,
    uiEmptyMessage: '暂无未结事项' },
  B07: { paymentManagement: manage, purchaseRelatedApplication: detail,
    actualUncollected: cash.allocations.map(x => x.uncollectedAmount) },
  U06: { internalNumber: cash.number, bankReference: cash.bankReference,
    orderLinkText: cash.number, actualPaymentListText: 'BANK-BASE-10000',
    dashboardMovementText: b06.s.listCashMovements().find(x => x.id === payment).number },
};
await fs.writeFile(new URL('b06-b07.json', output), JSON.stringify(await b06.s.exportDemoState(), null, 2));
await fs.writeFile(new URL('payments.html', output), paymentsPage(b06.s, filters));
await fs.writeFile(new URL('purchase.html', output), purchaseDetails(b06.s, purchase));

const b05 = world();
const pcA = b05.purchase('RISK-PC-A');
const pcB = b05.purchase('RISK-PC-B');
const both = b05.application('RISK-TWO-CONTRACTS', [
  { type: 'goods', purchaseId: pcA, amount: 10000 },
  { type: 'goods', purchaseId: pcB, amount: 10000 },
]);
await fs.writeFile(new URL('b05-two-contracts.json', output), JSON.stringify(await b05.s.exportDemoState(), null, 2));
results.B05 = { saleId: b05.sale, vendorId: b05.vendor, applicationId: both,
  lines: b05.s.getPaymentApplication(both).lines,
  note: 'Live browser verification requested; application number, purpose and remaining are identical; purchase IDs differ.' };

const u03 = world('USD', 7.2);
const paidPc = u03.purchase('RISK-PAID-PC');
const paidApp = u03.application('RISK-PAID-APP', [{ type: 'goods', purchaseId: paidPc, amount: 10000 }]);
u03.pay(paidApp, 10000, 'BANK-PAID-PC');
let captured;
const ui = createPurchasingUi(u03.s, { openDialog: (title, html) => { captured = { title, html }; }, finish() {} });
ui.actions['new-payment-for-sale']({ dataset: { id: u03.sale } });
const context = purchasingContext(u03.s);
const selected = (html, name) => html.match(new RegExp('<select[^>]*(?:name="' + name + '"|' + name + ')[^>]*>([\\s\\S]*?)</select>'))?.[1];
assert.ok(captured.html.includes('<option value="goods" selected>'));
assert.ok(captured.html.includes('<option value="' + paidPc + '" selected>'));
const purchaseHtml = purchaseForm(context, {}, u03.s.getSale(u03.sale));
assert.ok(purchaseHtml.includes('<option value="USD" selected>'));
const emptyContext = { ...context, parties: new Map([...context.parties].filter(([, doc]) => doc.type !== 'supplier')) };
results.U01 = { noSuppliersForm: plain(purchaseForm(emptyContext, {}, u03.s.getSale(u03.sale))),
  inlineCreateActionPresent: /data-action="new-(customer|supplier)/.test(purchaseHtml) };
results.U02 = { saleCurrency: 'USD', purchaseCurrencyOptions: selected(purchaseHtml, 'currency'), supplierPreferredCurrencyField: Object.keys(u03.s.listCustomers().find(x=>x.id===u03.vendor)).filter(x=>/currency/i.test(x)) };
results.U03 = { paidContractUnpaid: u03.s.getPurchase(paidPc).unpaidAmount,
  eligibleContractIds: eligiblePurchases(context, '', '', u03.sale).map(x=>x.id),
  selectedGoods: captured.html.includes('<option value="goods" selected>'),
  selectedPaidContract: captured.html.includes('<option value="' + paidPc + '" selected>'),
  selectedSupplier: captured.html.includes('<option value="' + u03.vendor + '" selected>') };
await fs.writeFile(new URL('u03-paid-contract.json', output), JSON.stringify(await u03.s.exportDemoState(), null, 2));
await fs.writeFile(new URL('u03-payment-form.html', output), captured.html);
await fs.writeFile(new URL('results.json', output), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
