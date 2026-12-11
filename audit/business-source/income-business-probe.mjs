import console from 'node:console';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { createCashUi } from '../../src/cash-ui.mjs';
import { receiptDetails } from '../../src/cash-views.mjs';
import { receivableDetails, receivablesPage } from '../../src/shipping-views.mjs';
import { orderDetails } from '../../src/views.mjs';
import { isDeepStrictEqual } from 'node:util';

// Independent synthetic probes. No product/test code or persistent storage is changed.
// All state transitions below use the public createSession API used by the UI.
const date = '2026-12-11';
const outputs = [];
const attempt = (fn) => {
  try { return { ok: true, result: fn() }; }
  catch (error) { return { ok: false, error: error.message }; }
};
function world() {
  const s = createSession();
  const a = s.createCustomer({ name: '合成客户 A', code: 'AUDIT-A', type: 'customer' });
  const b = s.createCustomer({ name: '合成客户 B', code: 'AUDIT-B', type: 'customer' });
  return { s, a, b };
}
const saleInput = (customerId, number, extra = {}) => ({ customerId, number, date, amount: 1000, currency: 'CNY', rate: 1, ...extra });
const receiptInput = (number, extra = {}) => ({ number, date, amount: 1000, currency: 'CNY', rate: 1, attachments: [], ...extra });
const receivableInput = (saleId, number, extra = {}) => ({ saleId, number, date, sourceType: 'sale', currency: 'CNY', rate: 1, attachments: [], ...extra });
const methods = (s) => Object.keys(s).filter((key) => typeof s[key] === 'function' && /Receipt|Customer|Collection/.test(key));
const approve = (s, saleId) => { s.submitSale(saleId); s.approveSale(saleId); };
const snapshot = (s, receiptId, receivableId) => ({ receipt: s.getReceipt(receiptId), receivable: receivableId ? s.getReceivable(receivableId) : null, finances: s.getFinancials() });
const actionNames = (html) => [...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
async function roundtrip(s) {
  const state = (session) => ({ customers: session.listCustomers(), sales: session.listSales(),
    receivables: session.listReceivables(), receipts: session.listReceipts(), finances: session.getFinancials() });
  try {
    const original = state(s);
    const archive = await s.exportDemoState();
    const fresh = createSession();
    const result = await fresh.importDemoState(archive);
    const recovered = state(fresh);
    return { ok: true, result, identicalPublicData: isDeepStrictEqual(original, recovered),
      recoveredCustomerReferences: { sales: recovered.sales.map(({ id, customerId }) => ({ id, customerId })),
        receivables: recovered.receivables.map(({ id, customerId, saleId }) => ({ id, customerId, saleId })),
        receipts: recovered.receipts.map(({ id, customerId, allocations }) => ({ id, customerId,
          allocationSales: allocations.map(({ saleId }) => saleId) })) } };
  } catch (error) { return { ok: false, error: error.message }; }
}

// P1. An unidentified original payer can close receivables for two different customers.
{
  const { s, a, b } = world();
  const saleA = s.createSale(saleInput(a, 'P1-SALE-A'));
  const saleB = s.createSale(saleInput(b, 'P1-SALE-B'));
  approve(s, saleA); approve(s, saleB);
  const dueA = s.createReceivable(receivableInput(saleA, 'P1-DUE-A'));
  const dueB = s.createReceivable(receivableInput(saleB, 'P1-DUE-B'));
  s.confirmReceivable(dueA); s.confirmReceivable(dueB);
  const receipt = s.createReceipt(receiptInput('P1-UNKNOWN', { amount: 2000, payerName: '合成待认领汇款人', reason: '待核实汇款用途' }));
  const allocA = attempt(() => s.allocateReceipt(receipt, { saleId: saleA, amount: 1000, receivableId: dueA }));
  const allocB = attempt(() => s.allocateReceipt(receipt, { saleId: saleB, amount: 1000, receivableId: dueB }));
  const doc = s.getReceipt(receipt);
  const html = receiptDetails(s, doc);
  outputs.push({ id: 'P1-unidentified-cross-customer-collection', ids: { a, b, saleA, saleB, dueA, dueB, receipt }, allocA, allocB,
    receipt: doc, financialA: s.getReceivableFinancials(dueA), financialB: s.getReceivableFinancials(dueB),
    customerStatusStillUnmatched: html.includes('付款人尚未匹配往来客户'), receiptActions: actionNames(html), publicMethods: methods(s),
    roundtrip: await roundtrip(s) });
}

// P2. Customer changes in the sale draft do not invalidate the receivable debtor snapshot.
{
  const { s, a, b } = world();
  const sale = s.createSale(saleInput(a, 'P2-SALE'));
  const due = s.createReceivable(receivableInput(sale, 'P2-DUE'));
  const update = attempt(() => s.updateSale(sale, saleInput(b, 'P2-SALE')));
  approve(s, sale);
  const confirmation = attempt(() => s.confirmReceivable(due));
  const receipt = s.createReceipt(receiptInput('P2-B-CASH', { customerId: b }));
  const allocateAndCollect = attempt(() => s.allocateReceipt(receipt, { saleId: sale, amount: 1000, receivableId: due }));
  outputs.push({ id: 'P2-stale-receivable-customer-after-sale-change', ids: { a, b, sale, due, receipt }, update, confirmation, allocateAndCollect,
    sale: s.getSale(sale), receivable: s.getReceivable(due), receipt: s.getReceipt(receipt), financials: s.getReceivableFinancials(due),
    roundtrip: await roundtrip(s) });
}

// P3. An unidentified receipt allocation has no customer identity snapshot and no mutation history on a sale customer change.
{
  const { s, a, b } = world();
  const sale = s.createSale(saleInput(a, 'P3-SALE'));
  const receipt = s.createReceipt(receiptInput('P3-UNKNOWN', { payerName: '合成客户 A 自由文本名称', reason: '暂未匹配客户档案' }));
  const share = s.allocateReceipt(receipt, { saleId: sale, amount: 1000 });
  const before = { sale: s.getSale(sale), receipt: s.getReceipt(receipt) };
  const update = attempt(() => s.updateSale(sale, saleInput(b, 'P3-SALE')));
  outputs.push({ id: 'P3-unidentified-prepayment-customer-reassignment', ids: { a, b, sale, receipt, share }, update, before,
    after: { sale: s.getSale(sale), receipt: s.getReceipt(receipt) }, roundtrip: await roundtrip(s) });
}

// P4. Known-party guard, atomic combined allocate/collect, foreign-currency boundary and reversal invariant are present.
{
  const { s, a, b } = world();
  const saleA = s.createSale(saleInput(a, 'P4-SALE-A'));
  const saleB = s.createSale(saleInput(b, 'P4-SALE-B'));
  const known = s.createReceipt(receiptInput('P4-KNOWN', { customerId: a }));
  const crossCustomer = attempt(() => s.allocateReceipt(known, { saleId: saleB, amount: 100 }));
  const allocation = s.allocateReceipt(known, { saleId: saleA, amount: 500 });
  const changeKnownSaleCustomer = attempt(() => s.updateSale(saleA, saleInput(b, 'P4-SALE-A')));
  const beforeCombinedFailure = snapshot(s, known);
  const invalidCombined = attempt(() => s.allocateReceipt(known, { saleId: saleA, amount: 500, receivableId: 'missing-due' }));
  const afterCombinedFailure = snapshot(s, known);
  approve(s, saleA); approve(s, saleB);
  const dueA = s.createReceivable(receivableInput(saleA, 'P4-DUE-A'));
  s.confirmReceivable(dueA);
  const collections = s.confirmCollections([{ fundAllocationId: allocation, receivableId: dueA, amount: 500 }]);
  const prematureAllocationReverse = attempt(() => s.reverseReceiptAllocation(allocation, { reason: '错误次序' }));
  const beforeReverseCash = s.getFinancials().actualReceipts;
  s.reverseCollection(collections[0], { reason: '演示撤销正式归集' });
  s.reverseReceiptAllocation(allocation, { reason: '演示撤销订单分配' });
  const afterReverseCash = s.getFinancials().actualReceipts;
  const usd = s.createReceipt(receiptInput('P4-USD', { customerId: a, currency: 'USD', rate: 7 }));
  const usdShare = s.allocateReceipt(usd, { saleId: saleA, amount: 1000 });
  const crossCurrency = attempt(() => s.confirmCollections([{ fundAllocationId: usdShare, receivableId: dueA, amount: 1000 }]));
  outputs.push({ id: 'P4-correct-existing-guards', crossCustomer, changeKnownSaleCustomer, invalidCombined,
    combinedFailureAtomic: JSON.stringify(beforeCombinedFailure) === JSON.stringify(afterCombinedFailure),
    prematureAllocationReverse, beforeReverseCash, afterReverseCash, receiptAfterReverse: s.getReceipt(known), crossCurrency,
    usdRecordSurvives: s.getReceipt(usd), candidatesAfterFx: s.getCollectionCandidates(dueA) });
}

// P5. UI form contracts omit fields supported by public combined allocation API.
{
  const { s, a } = world();
  const sale = s.createSale(saleInput(a, 'P5-SALE')); approve(s, sale);
  const due = s.createReceivable(receivableInput(sale, 'P5-DUE')); s.confirmReceivable(due);
  const receipt = s.createReceipt(receiptInput('P5-CASH', { customerId: a }));
  let opened;
  const ui = createCashUi(s, { dialog: {}, openDialog: (title, html) => { opened = { title, html }; }, finish: () => {} });
  ui.actions['new-cash-receipt']();
  const createForm = opened;
  ui.actions['allocate-cash-receipt']({ dataset: { id: receipt } });
  const allocateForm = opened;
  const names = (html) => [...new Set([...html.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]))];
  const apiResult = attempt(() => s.allocateReceipt(receipt, { saleId: sale, amount: 1000, receivableId: due }));
  outputs.push({ id: 'P5-ui-capability-gap', createForm: { title: createForm.title, fields: names(createForm.html) },
    allocateForm: { title: allocateForm.title, fields: names(allocateForm.html) }, publicCombinedApi: apiResult,
    saleActions: actionNames(orderDetails(s, s.getSale(sale), '合成客户 A')),
    receivableActions: actionNames(receivableDetails(s, s.getReceivable(due))),
    obsoleteReceivableCopy: receivablesPage(s, { query: '', date: '', status: '', sourceType: '' }).includes('收款将在后续阶段登记'),
    financials: s.getReceivableFinancials(due) });
}

// P6. Reversing relationships never removes an erroneously entered original cash fact.
{
  const { s, a } = world();
  const sale = s.createSale(saleInput(a, 'P6-SALE'));
  const receipt = s.createReceipt(receiptInput('P6-TYPO', { customerId: a, amount: 10000 }));
  const share = s.allocateReceipt(receipt, { saleId: sale, amount: 1000 });
  s.reverseReceiptAllocation(share, { reason: '合成演示：原始金额多录一个零' });
  let opened;
  const ui = createCashUi(s, { dialog: {}, openDialog: (_title, html) => { opened = html; }, finish: () => {} });
  ui.actions['new-cash-receipt']();
  outputs.push({ id: 'P6-deferred-original-correction-boundary', receipt: s.getReceipt(receipt), actualReceipts: s.getFinancials().actualReceipts,
    correctionMethods: Object.keys(s).filter((k) => /Receipt/.test(k) && /update|edit|correct|void|cancel|freeze|delete/.test(k)),
    receiptActions: actionNames(receiptDetails(s, s.getReceipt(receipt))),
    registrationWarnsNoCorrection: /(?:无法|不支持|暂不).{0,12}(?:修改|更正|纠错|撤销|退款)/.test(opened) });
}

console.log(JSON.stringify({ baseline: '22150c496fff0802433570b93ef2186dd0fb24c9', synthetic: true, probeCount: outputs.length, outputs },
  (_key, value) => typeof value === 'bigint' ? value.toString() : value, 2));
