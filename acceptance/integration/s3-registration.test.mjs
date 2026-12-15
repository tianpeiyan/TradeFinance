import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';
import { allocationSuggestion, collectionSuggestion } from '../../src/receipt-suggestions.mjs';
import { fundLabel } from '../../src/cash-values.mjs';
import { cashMovements, receiptsPage } from '../../src/cash-views.mjs';
import { purchaseForm, purchasingContext, paymentsPage } from '../../src/purchasing-views.mjs';
import { invoiceReference } from '../../src/shipping-views.mjs';
import { settlementDetails } from '../../src/settlement-views.mjs';
import { stage, save } from '../fixtures/s2-orders.mjs';
import { date, orders, payments, shipments } from '../fixtures/s3-records.mjs';

const proof = new File(['S3 逐字节核对'], 'S3.txt', { type: 'text/plain', lastModified: 100 });
const allocation = (saleId, amount, receivableId, collected = amount) =>
  ({ saleId, amount, collections: [{ receivableId, amount: collected }] });
async function restore(s) {
  const archive = JSON.parse(JSON.stringify(await s.exportDemoState()));
  const copy = createSession();
  await copy.importDemoState(archive);
  assert.deepEqual((await copy.exportDemoState()).state, archive.state);
  return copy;
}

test('S3-01/02: a first supplier becomes available immediately, without resetting the purchase agreement', async () => {
  const { s, a } = orders();
  const form = () => purchaseForm(purchasingContext(s), {}, s.getSale(a));
  assert.match(form(), /新建供应商/);
  assert.match(form(), /name="supplierId"/);
  assert.throws(() => s.createCustomer({ name: '合成供应商', code: 's3-c', type: 'supplier' }), /代码已存在/);
  assert.equal(s.listCustomers().length, 1);
  const supplierId = s.createCustomer({ name: '合成供应商', code: 'S3-S', type: 'supplier' });
  assert.ok(form().includes('value="' + supplierId + '">合成供应商'));
  const id = s.createPurchase({ saleId: a, supplierId, number: 'PO-1', date, amount: 130.05, currency: 'EUR', rate: 7.81,
    description: '合成配件', attachments: [proof] }, { submit: true });
  const doc = (await restore(s)).getPurchase(id);
  assert.deepEqual([doc.supplierId, doc.date, doc.amount, doc.currency, doc.rate, doc.description],
    [supplierId, date, 130.05, 'EUR', 7.81, '合成配件']);
  assert.deepEqual(await doc.attachments[0].bytes(), await proof.bytes());
});

test('S3-03/04: propose only a common, nonempty invoice, keep an explicit invoice through confirmation and import', async () => {
  const { s, a, ids } = shipments();
  const docs = ids.map((id) => s.getShipment(id));
  for (const list of [[docs[0]], docs.slice(0, 2)]) assert.equal(invoiceReference(list).suggested, 'INV-SINGLE');
  for (const list of [[], docs.slice(1, 3), docs.slice(2), [docs[3]]]) assert.equal(invoiceReference(list).suggested, '');
  assert.match(invoiceReference(docs).html, /INV-SINGLE.*INV-OTHER.*未填发票号/);
  const id = s.createReceivable({ saleId: a, date, number: 'AR-1', shipmentIds: ids.slice(0, 3),
    sourceType: 'shipment', invoiceNumber: 'INV-AGREED' });
  s.confirmReceivable(id);
  const doc = (await restore(s)).getReceivable(id);
  assert.deepEqual([doc.invoiceNumber, doc.amount], ['INV-AGREED', 750]);
  assert.equal(s.getShipment(ids[0]).invoiceNumber, 'INV-SINGLE');
});

test('S3-05: 1200 allocated against 1000 leaves 200 in the same share, including retry and restart', async () => {
  const { s, a, due, customerId } = orders();
  const ar = due(a, 'AR-A');
  const rows = [allocation(a, '', ar, '')];
  const row = rows[0];
  row.amount = allocationSuggestion(1200, rows, row);
  row.collections[0].amount = collectionSuggestion(1000, rows, row, row.collections[0]);
  assert.deepEqual(rows, [allocation(a, 1200, ar, 1000)]);
  const data = { customerId, date, number: 'IN-TEST', amount: 1200, account: 'CNY-1', bankReference: 'IN-BANK',
    submissionId: 'S3-retry', allocations: rows };
  const id = s.createReceipt(data);
  assert.equal(s.createReceipt(data), id);
  const copy = await restore(s);
  const cash = copy.getReceipt(id);
  assert.deepEqual([copy.getFinancials().actualReceipts, cash.unallocatedAmount, cash.allocations.length], [1200, 0, 1]);
  const [share] = cash.allocations;
  assert.deepEqual([share.saleId, share.collectedAmount, share.uncollectedAmount, share.sourceId], [a, 1000, 200, id]);
  assert.equal(copy.getReceivableFinancials(ar).outstandingAmount, 0);
});

test('S3-06: two independent rows, then shared receivable and shared allocation, always exclude self', () => {
  const first = allocation('A', 600, 'AR-A');
  const second = allocation('B', 400, 'AR-B');
  const rows = [first, second];
  const suggest = (limit, row, i = 0) => collectionSuggestion(limit, rows, row, row.collections[i]);
  assert.deepEqual([suggest(600, first), suggest(400, second)], [600, 400]);
  assert.deepEqual([allocationSuggestion(1000, rows, first), allocationSuggestion(1000, rows, second)], [600, 400]);
  second.saleId = 'A';
  second.collections[0].receivableId = 'AR-A';
  first.collections[0].amount = '364.99';
  assert.equal(suggest(600, second), 235.01);
  first.collections.push({ receivableId: 'AR-C', amount: '119.98' });
  assert.equal(suggest(800, first, 1), 235.01);
  assert.equal(suggest(1000, first), 480.02);
  assert.equal(suggest(400, first), 0);
  assert.equal(suggest(300, second), 0);
  assert.equal(allocationSuggestion(200, rows, first), 0);
  assert.equal(first.collections[0].amount, '364.99');
  assert.equal(allocationSuggestion('400.01', rows, first), 0.01);
  assert.throws(() => allocationSuggestion(1000, [...rows, { amount: '-1' }], first), /金额/);
});

test('S3-06: prior allocation and collection count once, invalid rows leave no receipt, collection or revision', async () => {
  const { s, a, b, due, customerId } = orders(600);
  const ar = due(a, 'AR-A');
  const other = due(b, 'AR-B');
  const id = s.createReceipt({ customerId, number: 'FIRST', date, amount: 700, allocations: [allocation(a, 200, ar, 150)] });
  const rows = [allocation(a, '', ar, '')];
  rows[0].amount = allocationSuggestion(s.getReceipt(id).unallocatedAmount, rows, rows[0]);
  rows[0].collections[0].amount = collectionSuggestion(s.getReceivableFinancials(ar).outstandingAmount, rows, rows[0], rows[0].collections[0]);
  assert.deepEqual(rows, [allocation(a, 500, ar, 450)]);
  const before = (await s.exportDemoState()).state;
  for (const bad of [allocation(a, 501, ar, 300), allocation(a, 400, ar, 351),
    allocation(a, 100, ar, 101), allocation(a, 100, other, 50)]) {
    assert.throws(() => s.createReceipt({ customerId, number: 'NEXT', date, amount: 600,
      allocations: [allocation(a, 100, ar), bad] }), /余额|剩余应收|同一销售订单/);
    assert.deepEqual((await s.exportDemoState()).state, before);
  }
  assert.throws(() => s.allocateReceipt(id, allocation(a, 500, ar, 451)), /剩余应收/);
  assert.deepEqual((await s.exportDemoState()).state, before);
  s.allocateReceipt(id, rows[0]);
  assert.deepEqual([s.getFinancials().actualReceipts, s.getReceipt(id).unallocatedAmount,
    s.getReceivableFinancials(ar).outstandingAmount, s.getOrderFinancials(a).uncollectedReceipts], [700, 0, 0, 100]);
});

test('S3-06: suggestions confer no right to collect against an unrelated, draft or foreign-currency target', async () => {
  const { s, a, b, due, customerId } = orders();
  const ar = due(a, 'AR');
  const draft = s.createReceivable({ saleId: b, date, sourceType: 'sale', number: 'DRAFT' });
  const wrong = s.createCustomer({ name: '合成客户乙' });
  const base = { date, customerId, number: 'TEST', amount: 100, allocations: [allocation(a, 100, ar)] };
  const before = (await s.exportDemoState()).state;
  assert.throws(() => s.createReceipt({ ...base, customerId: wrong }), /客户/);
  assert.throws(() => s.createReceipt({ ...base, currency: 'USD', rate: 7.2 }), /币种/);
  assert.throws(() => s.createReceipt({ ...base, allocations: [allocation(b, 100, draft)] }), /结汇单确认应收/);
  assert.deepEqual((await s.exportDemoState()).state, before);
});

test('S3-07: different accounts may share a bank reference, never an identity or duplicate payment', async () => {
  const { s, id, other, payment, missing } = payments();
  const before = (await s.exportDemoState()).state;
  assert.throws(() => s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, number: 'PAY-DUP' }), /复用/);
  assert.deepEqual((await s.exportDemoState()).state, before);
  const copy = await restore(s);
  assert.equal(fundLabel(copy.getActualPayment(missing)), '付款单号 PAY-MISSING');
  assert.equal(fundLabel(copy.getActualPayment(id)), '付款单号 PAY-TEST · 银行流水号 BANK-TEST');
  for (const render of [paymentsPage, cashMovements]) {
    const both = render(copy, { query: 'bank-test' });
    for (const key of [id, other]) assert.ok(both.includes('#/payments/' + key + '"'));
    assert.doesNotMatch(both, /PAY-MISSING|undefined/);
    assert.doesNotMatch(render(copy, { query: 'pay-test' }), /PAY-OTHER|PAY-MISSING/);
  }
  assert.equal(copy.getFinancials().actualPayments, 410);
  copy.setRole('employeeA');
  assert.throws(() => copy.getFundIdentity('payment', id));
});

test('S3-07: recover historic reference-only sources by stable ID, leave the original settlement snapshot untouched', async () => {
  const { s, saleId, share } = stage();
  const version = save(s, saleId, 'S3-HISTORY', { includedUncollected: [] });
  const old = await s.exportDemoState();
  const snapshot = old.state.tables.settlements[0];
  for (const item of [...snapshot.formalSources, ...snapshot.uncollectedSources, ...snapshot.unresolved]) {
    if (item.kind === 'payment') item.number = 'S2-PAID';
  }
  const copy = createSession();
  await copy.importDemoState(old);
  const doc = copy.getSettlement(version.id);
  assert.equal(doc.result, 15480);
  const html = settlementDetails(copy, doc);
  const href = 'href="#/payments/' + share.sourceId + '">';
  assert.ok(html.includes(href + copy.getActualPayment(share.sourceId).number + '</a>'));
  assert.ok(html.includes(href + 'S2-PAID</a>'));
  assert.match(html.replace(/<[^>]+>/g, ''), /银行流水号 S2-PAID/);
  assert.deepEqual((await copy.exportDemoState()).state, old.state);
  for (const query of ['S2-IN-6000', 'BANK-S2-IN-6000']) {
    const receipts = receiptsPage(copy, { query });
    assert.ok(receipts.includes('收款单号'));
    assert.ok(receipts.includes('>S2-IN-6000</a>'));
  }
});

test('S3-08/09: 10400 less 9500 is informational. New notes, receipts, zero and negative differences cannot revise history', async () => {
  const { s, saleId } = stage();
  const due = s.listReceivables();
  const add = (number, amount) => s.recordTaxReceipt({ saleId, number, amount, date, notes: '合成到账说明',
    attachments: [proof], account: 'TAX', bankReference: 'BANK-' + number });
  const first = add('REF-1', 9500);
  const funds = s.getFinancials();
  const one = save(s, saleId, 'V1', { includedUncollected: [], refundReview: '分批到账，核对凭证 REF-1' });
  assert.deepEqual([one.theoreticalRefund, one.actualRefund, one.refundDifference, one.result, one.scope.cashDifference],
    [10400, 9500, 900, 24980, -38300]);
  assert.deepEqual(s.getFinancials(), funds);
  assert.deepEqual(s.listReceivables(), due);
  add('REF-2', 900);
  const two = save(s, saleId, 'V2', { includedUncollected: [], refundReview: '第二次核对' });
  assert.deepEqual([two.refundDifference, two.result], [0, 25880]);
  add('REF-3', 1.01);
  const three = save(s, saleId, 'V3', { includedUncollected: [], refundReview: '待核对' });
  assert.deepEqual([three.refundDifference, three.result], [-1.01, 25881.01]);
  const copy = await restore(s);
  assert.deepEqual(copy.listSettlements(saleId).map(d => [d.actualRefund, d.refundDifference, d.options.refundReview]),
    [[9500, 900, '分批到账，核对凭证 REF-1'], [10400, 0, '第二次核对'], [10401.01, -1.01, '待核对']]);
  assert.equal(copy.getTaxReceipt(first).notes, '合成到账说明');
  assert.deepEqual(await copy.getTaxReceipt(first).attachments[0].bytes(), await proof.bytes());
  assert.equal(copy.getFinancials().actualTaxReceipts, 10401.01);
  assert.deepEqual(copy.listReceivables(), due);
  const revised = copy.previewSettlement(saleId, { includedUncollected: [], taxMultiplier: 0 });
  assert.deepEqual([revised.refundDifference, revised.result], [-10401.01, 25881.01]);
  const bad = await copy.exportDemoState();
  bad.state.tables.settlements[0].options.refundReview = { amount: 900 };
  await assert.rejects(copy.importDemoState(bad));
  assert.equal(copy.getSettlement(one.id).options.refundReview, '分批到账，核对凭证 REF-1');
});
