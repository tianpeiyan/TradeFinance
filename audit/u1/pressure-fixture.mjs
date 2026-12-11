import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { log } from 'node:console';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const [product, destination] = process.argv.slice(2);
if (!product || !destination) throw new Error('用法：node audit/u1/pressure-fixture.mjs <产品目录> <输出目录>');
const { createSession } = await import(pathToFileURL(resolve(product, 'src/demo-session.mjs')).href);
const session = createSession();
const clients = Array.from({ length: 15 }, (_, i) => session.createCustomer({
  code: `U1-PERF-C-${i + 1}`, name: `U1 压力测试合成客户 ${i + 1}`, type: 'customer',
}));
const vendor = session.createCustomer({ name: 'U1 压力测试合成供应商', type: 'supplier' });
const date = '2026-12-01';
const currency = 'CNY';
const totals = { approvedOrders: 0, confirmedReceivables: 0, rawReceipts: 0, rawPayments: 0,
  orderAllocations: 0, formalCollections: 0, approvedCny: 0, confirmedCny: 0,
  receiptCny: 0, paymentCny: 0, formalReceiptCny: 0, formalPaymentCny: 0 };

for (let i = 1; i <= 300; i++) {
  const suffix = String(i).padStart(4, '0');
  const customerId = clients[(i - 1) % clients.length];
  const contract = 10000 + i;
  const received = 200 + i;
  const collected = received - 30;
  const paid = 50 + i;
  const saleId = session.createSale({ customerId, number: `U1-PERF-S-${suffix}`, amount: contract, currency, date }, { submit: true });
  session.approveSale(saleId);
  const receivableId = session.createReceivable({ saleId, number: `U1-PERF-AR-${suffix}`, sourceType: 'sale', currency, date });
  session.confirmReceivable(receivableId);
  const receiptId = session.createReceipt({ customerId, number: `U1-PERF-IN-${suffix}`, currency, date, amount: received });
  const receiptShare = session.allocateReceipt(receiptId, { saleId, amount: received, reason: '订单到账预先分配' });
  session.confirmCollections([{ fundAllocationId: receiptShare, receivableId, amount: collected }]);
  const recordId = session.recordExceptionalPayment({ number: `U1-PERF-OUT-${suffix}`, payeeId: vendor, date, currency,
    amount: paid, account: '合成付款账户', bankReference: `U1-PERF-BANK-${suffix}`, reason: '合成订单报关服务费' });
  const paymentShare = session.allocateExceptionalPayment(recordId, { type: 'direct', saleId, amount: paid, reason: '订单报关服务费' });
  session.confirmCollections([{ fundAllocationId: paymentShare, receivableId, amount: paid }]);
  const order = session.getOrderFinancials(saleId);
  assert.equal(order.actualReceipts, received);
  assert.equal(order.actualPayments, paid);
  assert.equal(order.formalReceipts, collected);
  assert.equal(order.formalPayments, paid);
  assert.equal(session.getReceivableFinancials(receivableId).outstandingAmount, contract - collected);
  totals.approvedOrders++;
  totals.confirmedReceivables++;
  totals.rawReceipts++;
  totals.rawPayments++;
  totals.orderAllocations += 2;
  totals.formalCollections += 2;
  totals.approvedCny += contract;
  totals.confirmedCny += contract;
  totals.receiptCny += received;
  totals.paymentCny += paid;
  totals.formalReceiptCny += collected;
  totals.formalPaymentCny += paid;
}

const verify = async (s) => {
  assert.equal(s.listSales().filter((sale) => sale.status === 'approved').length, totals.approvedOrders);
  assert.equal(s.listReceivables().filter((row) => row.status === 'confirmed').length, totals.confirmedReceivables);
  assert.equal(s.listCashMovements({}).length, totals.rawReceipts + totals.rawPayments);
  const finance = s.getFinancials({});
  assert.equal(finance.effectiveContractAmount, totals.approvedCny);
  assert.equal(finance.receivableAmount, totals.confirmedCny);
  assert.equal(finance.actualReceipts, totals.receiptCny);
  assert.equal(finance.actualPayments, totals.paymentCny);
  assert.equal(finance.netCash, totals.receiptCny - totals.paymentCny);
};
await verify(session);
const archive = await session.exportDemoState();
const restored = createSession();
await restored.importDemoState(archive);
await verify(restored);
const payload = JSON.stringify(archive);
const manifest = { ...totals, nativeCurrency: currency, customers: clients.length, source: 'public business APIs plus export/import',
  documentDate: date, bytes: Buffer.byteLength(payload), sha256: createHash('sha256').update(payload).digest('hex'),
  netCny: totals.receiptCny - totals.paymentCny,
  traceOrder: 'U1-PERF-S-0040', traceReceivable: 'U1-PERF-AR-0040', traceReceipt: 'U1-PERF-IN-0040', tracePayment: 'U1-PERF-OUT-0040',
};
await mkdir(destination, { recursive: true });
await writeFile(resolve(destination, 'pressure-backup.json'), payload);
await writeFile(resolve(destination, 'pressure-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
log(JSON.stringify(manifest, null, 2));
