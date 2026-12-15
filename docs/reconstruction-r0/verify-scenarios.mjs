// Checks the arithmetic and references of the R0 design fixture only.
// It does not load the product, execute user actions, or replace acceptance tests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stdout } from 'node:process';
import { URL } from 'node:url';

const fixture = JSON.parse(await readFile(new URL('./scenarios.json', import.meta.url), 'utf8'));
const integer = value => {
  assert.match(value, /^-?\d+$/, 'Amounts must be integer strings');
  return BigInt(value);
};
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0n);
const encode = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item));
let comparisons = 0;
const check = (actual, expected, label) => {
  assert.deepEqual(encode(actual), expected, label);
  comparisons += 1;
};
const ratioRound = (numerator, denominator) => {
  assert.ok(numerator >= 0n && denominator > 0n);
  return (2n * numerator + denominator) / (2n * denominator);
};
const convertedCents = (amount, rate) => {
  assert.match(rate, /^\d+(?:\.\d+)?$/);
  const [whole, fraction = ''] = rate.split('.');
  return ratioRound(integer(amount) * BigInt(whole + fraction), 10n ** BigInt(fraction.length));
};
const phaseOrder = { orphan: 0, deposit: 1, v1: 2, v2: 3 };
const through = (phase, rows, field = 'phase') => rows.filter(row => phaseOrder[row[field]] <= phaseOrder[phase]);

check(fixture.format, 'tradefinance-r0-design-scenarios', 'Design data must not masquerade as a product backup');
check(fixture.caseIds.length, 32, 'Acceptance matrix contains 32 cases');
check(new Set(fixture.caseIds).size, 32, 'Case identifiers are unique');
const ids = new Set();
const inspect = value => {
  if (Array.isArray(value)) return value.forEach(inspect);
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key.endsWith('Cents') && typeof child === 'string') integer(child);
    if (key === 'id') {
      assert.ok(!ids.has(child), `Duplicate entity identifier: ${child}`);
      ids.add(child);
    }
    inspect(child);
  }
};
// Amount arrays are checked by the calculations that consume them below.
inspect(fixture);

const orders = new Map(fixture.orders.map(order => [order.id, order]));
const shipmentLines = new Map();
for (const order of fixture.orders) {
  check(sum(order.items, item => integer(item.amountCents)), order.amountCents, `${order.id}: contract item total`);
  for (const item of order.items) {
    check(integer(item.quantity) * integer(item.unitPriceCents), item.amountCents, `${item.id}: quantity × unit price`);
  }
}
for (const shipment of fixture.shipments) {
  check(sum(shipment.lines, line => integer(line.amountCents)), shipment.amountCents, `${shipment.id}: line total`);
  for (const line of shipment.lines) {
    const order = orders.get(line.saleId);
    assert.ok(order, `${line.id}: existing sales order`);
    check(shipment.customerId, order.customerId, `${line.id}: customer`);
    check(shipment.currency, order.currency, `${line.id}: currency`);
    const item = order.items.find(candidate => candidate.id === line.itemId);
    assert.ok(item, `${line.id}: item belongs to its order`);
    check(integer(line.quantity) * integer(item.unitPriceCents), line.amountCents, `${line.id}: shipped value`);
    shipmentLines.set(line.id, { ...line, customerId: shipment.customerId, currency: shipment.currency });
  }
}
const shipmentProgress = shipments => {
  const shippedBySale = {};
  const remainingBySale = {};
  for (const order of fixture.orders) {
    const lines = shipments.flatMap(shipment => shipment.lines).filter(line => line.saleId === order.id);
    shippedBySale[order.id] = sum(lines, line => integer(line.amountCents));
    remainingBySale[order.id] = integer(order.amountCents) - shippedBySale[order.id];
    assert.ok(remainingBySale[order.id] >= 0n);
    for (const item of order.items) {
      assert.ok(sum(lines.filter(line => line.itemId === item.id), line => integer(line.quantity)) <= integer(item.quantity));
    }
  }
  return { shippedBySale, remainingBySale };
};
check(shipmentProgress(fixture.shipments.slice(0, 1)), fixture.expected.shipment1, 'First partial shipment');
check(shipmentProgress(fixture.shipments), fixture.expected.allShipments, 'Both shipments');

const receivableLines = new Map();
const coveredShipmentLines = new Set();
for (const receivable of fixture.receivables) {
  check(sum(receivable.lines, line => integer(line.amountCents)), receivable.amountCents, `${receivable.id}: confirmed amount`);
  for (const line of receivable.lines) {
    const source = shipmentLines.get(line.shipmentLineId);
    assert.ok(source, `${line.id}: existing source line`);
    assert.ok(!coveredShipmentLines.has(source.id), `${line.id}: no duplicate source coverage in the main fixture`);
    coveredShipmentLines.add(source.id);
    check(line.saleId, source.saleId, `${line.id}: sales ownership`);
    check(receivable.customerId, source.customerId, `${line.id}: receivable customer`);
    check(receivable.currency, source.currency, `${line.id}: receivable currency`);
    check(line.sourceCents, source.amountCents, `${line.id}: source value`);
    check(integer(line.sourceCents) + integer(line.adjustmentCents), line.amountCents, `${line.id}: signed adjustment`);
    assert.ok(integer(line.amountCents) >= 0n);
    assert.ok(integer(line.adjustmentCents) === 0n || line.adjustmentReason.trim());
    receivableLines.set(line.id, { ...line, receivableId: receivable.id, currency: receivable.currency });
  }
}
const allReceivableLines = [...receivableLines.values()];
const receivablesBySale = Object.fromEntries(fixture.orders.map(order => [order.id,
  sum(allReceivableLines.filter(line => line.saleId === order.id), line => integer(line.amountCents))]));
check({
  sourceCents: sum(allReceivableLines, line => integer(line.sourceCents)),
  adjustmentCents: sum(allReceivableLines, line => integer(line.adjustmentCents)),
  confirmedCents: sum(allReceivableLines, line => integer(line.amountCents)),
  bySale: receivablesBySale,
}, fixture.expected.receivables, 'Confirmed receivables: sources plus attributed adjustments');

for (const receipt of fixture.receipts) {
  check(convertedCents(receipt.amountCents, receipt.rate), receipt.cnyCents, `${receipt.id}: historical cash conversion`);
  check(sum(receipt.allocations, allocation => integer(allocation.amountCents)), receipt.amountCents, `${receipt.id}: original currency conserved`);
  check(sum(receipt.allocations, allocation => integer(allocation.cnyCents)), receipt.cnyCents, `${receipt.id}: CNY conserved`);
  for (const allocation of receipt.allocations) {
    const order = orders.get(allocation.saleId);
    assert.ok(order);
    check(receipt.customerId, order.customerId, `${allocation.id}: cash customer`);
    check(receipt.currency, order.currency, `${allocation.id}: cash currency`);
    check(sum(allocation.matches, match => integer(match.amountCents)), allocation.amountCents, `${allocation.id}: original amount matched once`);
    check(sum(allocation.matches, match => integer(match.cnyCents)), allocation.cnyCents, `${allocation.id}: CNY slices conserved`);
    for (const match of allocation.matches) {
      const line = receivableLines.get(match.receivableLineId);
      assert.ok(line);
      check(line.saleId, allocation.saleId, `${allocation.id}: matching sales ownership`);
      check(line.currency, receipt.currency, `${allocation.id}: matching currency`);
      assert.ok(phaseOrder[match.matchedPhase] >= phaseOrder[receipt.recordedPhase]);
    }
  }
}

const matchesThrough = (phase, receipts = fixture.receipts) => through(phase, receipts, 'recordedPhase')
  .flatMap(receipt => receipt.allocations.flatMap(allocation => allocation.matches
    .filter(match => phaseOrder[match.matchedPhase] <= phaseOrder[phase])
    .map(match => ({ ...match, saleId: allocation.saleId }))));
const outstandingByReceivable = matches => Object.fromEntries(fixture.receivables.map(receivable => {
  const lineIds = new Set(receivable.lines.map(line => line.id));
  const matched = sum(matches.filter(match => lineIds.has(match.receivableLineId)), match => integer(match.amountCents));
  assert.ok(matched <= integer(receivable.amountCents));
  return [receivable.id, integer(receivable.amountCents) - matched];
}));
const deposit = fixture.receipts[0];
for (const line of allReceivableLines) {
  assert.ok(sum(matchesThrough('v2').filter(match => match.receivableLineId === line.id), match => integer(match.amountCents)) <= integer(line.amountCents), `${line.id}: matches cannot exceed its confirmed amount`);
}
check({
  actualReceiptCents: integer(deposit.amountCents), actualReceiptCnyCents: integer(deposit.cnyCents),
  confirmedReceivableCents: 0n, matchedReceiptCents: sum(matchesThrough('deposit'), match => integer(match.amountCents)),
  unmatchedReceiptCents: integer(deposit.amountCents),
}, fixture.expected.depositBeforeReceivable, 'Deposit recorded before receivable confirmation');
const depositMatches = matchesThrough('v1', [deposit]);
check({
  outstandingByReceivable: outstandingByReceivable(depositMatches),
  outstandingBySale: Object.fromEntries(fixture.orders.map(order => [order.id,
    receivablesBySale[order.id] - sum(depositMatches.filter(match => match.saleId === order.id), match => integer(match.amountCents))])),
  outstandingCents: sum(allReceivableLines, line => integer(line.amountCents)) - integer(deposit.amountCents),
}, fixture.expected.afterDepositMatching, 'Matching a deposit adds no new receipt');

function snapshot(phase) {
  const receipts = through(phase, fixture.receipts, 'recordedPhase');
  const allocations = receipts.flatMap(receipt => receipt.allocations);
  const payments = through(phase, fixture.payments);
  const taxes = through(phase, fixture.actualTaxReceipts);
  const matches = matchesThrough(phase);
  const perSale = Object.fromEntries(fixture.orders.map(order => {
    const ownedReceipts = allocations.filter(allocation => allocation.saleId === order.id);
    const ownedPayments = payments.filter(payment => payment.saleId === order.id);
    const receiptCnyCents = sum(ownedReceipts, allocation => integer(allocation.cnyCents));
    const actualTaxCnyCents = sum(taxes.filter(tax => tax.saleId === order.id), tax => integer(tax.cnyCents));
    const goodsCnyCents = sum(ownedPayments.filter(payment => payment.type === 'goods'), payment => integer(payment.cnyCents));
    const directCnyCents = sum(ownedPayments.filter(payment => payment.type === 'direct'), payment => integer(payment.cnyCents));
    const matchedReceiptCents = sum(matches.filter(match => match.saleId === order.id), match => integer(match.amountCents));
    const purchases = fixture.purchases.filter(purchase => purchase.finalSaleId === order.id);
    const purchaseUnpaidCnyCents = sum(purchases, purchase => integer(purchase.amountCents)
      - sum(payments.filter(payment => payment.purchaseId === purchase.id), payment => integer(payment.cnyCents)));
    const approvedApplicationUnpaidCnyCents = sum(purchases.flatMap(purchase => purchase.approvedApplications), application => integer(application.amountCents)
      - sum(payments.filter(payment => payment.applicationId === application.id), payment => integer(payment.cnyCents)));
    return [order.id, {
      receiptCents: sum(ownedReceipts, allocation => integer(allocation.amountCents)), receiptCnyCents,
      actualTaxCnyCents, goodsCnyCents, directCnyCents,
      settlementResultCnyCents: receiptCnyCents + actualTaxCnyCents - goodsCnyCents - directCnyCents,
      confirmedReceivableCents: receivablesBySale[order.id], matchedReceiptCents,
      outstandingReceivableCents: receivablesBySale[order.id] - matchedReceiptCents,
      purchaseUnpaidCnyCents, approvedApplicationUnpaidCnyCents,
    }];
  }));
  const receiptCnyCents = sum(receipts, receipt => integer(receipt.cnyCents));
  const actualTaxCnyCents = sum(taxes, tax => integer(tax.cnyCents));
  const goodsCnyCents = sum(payments.filter(payment => payment.type === 'goods'), payment => integer(payment.cnyCents));
  const directCnyCents = sum(payments.filter(payment => payment.type === 'direct'), payment => integer(payment.cnyCents));
  const indirectCnyCents = sum(payments.filter(payment => payment.type === 'indirect'), payment => integer(payment.cnyCents));
  const cashOutCnyCents = goodsCnyCents + directCnyCents + indirectCnyCents;
  return {
    perSale,
    company: {
      receiptCents: sum(receipts, receipt => integer(receipt.amountCents)), receiptCnyCents, actualTaxCnyCents,
      goodsCnyCents, directCnyCents, indirectCnyCents, cashOutCnyCents,
      netCashCnyCents: receiptCnyCents + actualTaxCnyCents - cashOutCnyCents,
      sumOrderSettlementCnyCents: sum(Object.values(perSale), sale => sale.settlementResultCnyCents),
      outstandingReceivableCents: sum(Object.values(perSale), sale => sale.outstandingReceivableCents),
    },
    outstandingByReceivable: outstandingByReceivable(matches),
  };
}
const v1 = snapshot('v1');
const v2 = snapshot('v2');
check(v1, fixture.expected.v1, 'V1: pending receivables and purchase balance are not profit or new cash');
check(v2, fixture.expected.v2, 'V2: final cash, actual tax, direct costs and company expenses');
const firstPayment = fixture.payments.find(payment => payment.id === 'PAYMENT-A1');
const firstPurchase = fixture.purchases.find(purchase => purchase.id === 'PURCHASE-A');
check({
  cashRecordCount: 1, companyPaymentCnyCentsBefore: integer(firstPayment.cnyCents),
  companyPaymentCnyCentsAfter: integer(firstPayment.cnyCents), saleAPaymentCnyCentsBefore: 0n,
  saleAPaymentCnyCentsAfter: integer(firstPayment.cnyCents), unassignedGoodsCnyCentsBefore: integer(firstPayment.cnyCents),
  unassignedGoodsCnyCentsAfter: 0n, purchaseUnpaidCnyCents: integer(firstPurchase.amountCents) - integer(firstPayment.cnyCents),
  firstApplicationUnpaidCnyCents: integer(firstPurchase.approvedApplications[0].amountCents) - integer(firstPayment.cnyCents),
}, fixture.expected.orphanPayment, 'An order association changes ownership, not actual payment');

const reversal = fixture.expected.reverseOneMatchAtV1;
const reversedAllocation = fixture.receipts.flatMap(receipt => receipt.allocations).find(allocation => allocation.id === reversal.allocationId);
const reversedMatch = reversedAllocation.matches.find(match => match.receivableLineId === reversal.receivableLineId);
check(integer(reversedMatch.amountCents), reversal.reversedMatchCents, 'Reversal amount comes from the selected matching record');
check(v1.company.outstandingReceivableCents + integer(reversedMatch.amountCents), reversal.outstandingReceivableCents, 'Undo matching restores only receivable balance');
check(v1.company.receiptCents, reversal.companyReceiptCentsUnchanged, 'Undo matching does not reverse the actual receipt');
check(v1.company.receiptCnyCents, reversal.companyReceiptCnyCentsUnchanged, 'Undo matching does not redo currency conversion');
check(v1.perSale['SALE-B'].receiptCents, reversal.saleBReceiptCentsUnchanged, 'Undo matching does not undo sales ownership');
check(integer(reversedMatch.amountCents), reversal.unmatchedReceiptCents, 'Undone matching becomes available again');
const partial = fixture.expected.partialSnapshotAtV1;
const partialReceipts = fixture.receipts.flatMap(receipt => receipt.allocations).filter(allocation => partial.receiptAllocationIds.includes(allocation.id));
const partialPayments = fixture.payments.filter(payment => partial.paymentIds.includes(payment.id));
const partialTaxes = fixture.actualTaxReceipts.filter(tax => partial.taxReceiptIds.includes(tax.id));
const partialIncome = sum(partialReceipts, allocation => integer(allocation.cnyCents));
const partialTax = sum(partialTaxes, tax => integer(tax.cnyCents));
check(partialIncome, partial.receiptCnyCents, 'Partial snapshot: selected income');
check(partialTax, partial.actualTaxCnyCents, 'Partial snapshot: selected actual tax');
check(sum(partialPayments.filter(payment => payment.type === 'goods'), payment => integer(payment.cnyCents)), partial.goodsCnyCents, 'Partial snapshot: selected goods');
check(sum(partialPayments.filter(payment => payment.type === 'direct'), payment => integer(payment.cnyCents)), partial.directCnyCents, 'Partial snapshot: selected direct costs');
check(partialIncome + partialTax - sum(partialPayments, payment => integer(payment.cnyCents)), partial.settlementResultCnyCents, 'Partial snapshot: 2,700 CNY');
check(v1.perSale['SALE-A'].receiptCnyCents - partialIncome, partial.excludedReceiptCnyCents, 'Partial snapshot: excluded income remains visible');

const branches = fixture.independentBranches;
const direct = branches.directContract;
check(sum(direct.subsequentShipmentCents, integer), direct.contractCents, 'Direct-contract branch: later shipments exhaust the same contract');
for (const expected of direct.expectedConfirmedCentsAfterEachShipment) check(direct.directConfirmedCents, expected, 'Direct-contract branch: shipment evidence adds no new receivable');
check(direct.reverseOrder.shipmentConfirmedCents, direct.reverseOrder.expectedConfirmedCentsAfterRejection, 'Reverse order: rejected direct confirmation leaves prior amount intact');
let manualRemaining = integer(branches.manualShipmentValue.contractCents);
branches.manualShipmentValue.shipmentCents.forEach((amount, index) => {
  manualRemaining -= integer(amount);
  check(manualRemaining, branches.manualShipmentValue.expectedRemainingCents[index], 'Manual value branch: remaining contract value');
});
const combined = branches.oneReceivableManyShipmentLines;
const combinedSource = sum(combined.sourceLineIds, id => integer(shipmentLines.get(id).amountCents));
check(new Set(combined.sourceLineIds).size, combined.sourceLineIds.length, 'One receivable can cover several distinct shipment lines');
check(combinedSource, combined.expectedSourceCents, 'Combined receivable source total');
check(combinedSource + integer(combined.adjustmentCents), combined.expectedReceivableCents, 'Combined receivable adjusted total');
const rounding = branches.rounding;
check(convertedCents(rounding.receiptCents, rounding.rate), rounding.cnyCents, 'Small cash transaction rounds once');
check(sum(rounding.allocations, allocation => integer(allocation.amountCents)), rounding.receiptCents, 'Small original-currency allocations conserve total');
check(sum(rounding.allocations, allocation => integer(allocation.cnyCents)), rounding.cnyCents, 'Small CNY allocations conserve total');
check(sum(rounding.allocations, allocation => convertedCents(allocation.amountCents, rounding.rate)), rounding.independentlyRoundedPiecesCnyCents, 'Independent rounding would incorrectly produce 24 cents');
let end = 0n;
let priorCny = 0n;
for (const allocation of rounding.allocations) {
  end += integer(allocation.amountCents);
  const cumulativeCny = ratioRound(end * integer(rounding.cnyCents), integer(rounding.receiptCents));
  check(cumulativeCny - priorCny, allocation.cnyCents, 'Fixed 8/7/8 cent slices preserve the whole transaction');
  priorCny = cumulativeCny;
}

const nonNegative = branches.nonNegativeReceivableLines;
for (const line of nonNegative.lines) {
  check(integer(line.sourceCents) + integer(line.adjustmentCents), line.resultCents, `${line.id}: independent signed amount`);
}
check(sum(nonNegative.lines, line => integer(line.resultCents)), nonNegative.headerCents, 'A positive header can hide a negative sales line');
const negativeLineIds = nonNegative.lines.filter(line => integer(line.resultCents) < 0n).map(line => line.id);
check(negativeLineIds, nonNegative.expectedNegativeLineIds, 'The negative A line must be identified');
check(negativeLineIds.length === 0, nonNegative.expectedAccepted, 'Acceptance requires every sales line to be nonnegative');
const arCash = branches.receivableVersusCashRounding;
for (const line of arCash.receivableLines) {
  check(convertedCents(line.amountCents, arCash.confirmationRate), line.cnyCents, `${line.id}: receivable line converted at the confirmation rate`);
}
const arOriginal = sum(arCash.receivableLines, line => integer(line.amountCents));
const arCny = sum(arCash.receivableLines, line => integer(line.cnyCents));
const actualCashCny = convertedCents(arCash.actualReceiptCents, arCash.actualReceiptRate);
check(arOriginal, arCash.expectedReceivableCents, 'Small receivable header: original currency sums lines');
check(arCny, arCash.expectedReceivableCnyCents, 'Small receivable header: 8 + 8 = 16 CNY cents');
check(actualCashCny, arCash.actualReceiptCnyCents, 'Actual cash: one 2-cent USD receipt converts to 15 CNY cents');
check(sum(arCash.actualReceiptAllocations, allocation => integer(allocation.amountCents)), arCash.actualReceiptCents, 'Small cash allocation preserves USD cents');
check(sum(arCash.actualReceiptAllocations, allocation => integer(allocation.cnyCents)), arCash.actualReceiptCnyCents, 'Small cash allocation preserves the actual 15 CNY cents');
check(arOriginal - integer(arCash.actualReceiptCents), arCash.expectedOutstandingOriginalCents, 'Full original-currency matching leaves zero receivable balance');
check(arCny - actualCashCny, arCash.expectedPresentationDifferenceCnyCents, 'The one-cent display difference is not an additional receipt');
check(actualCashCny - integer(arCash.actualReceiptCnyCents), arCash.expectedAdditionalCashOrGainCnyCents, 'No new cash or gain is created to equalize receivable and cash displays');

// Existing CNY business example is retained as an inherited arithmetic baseline.
check(9800000n + 500000n - 5000000n - 250000n, '5050000', 'Inherited CNY settlement before later expense');
check(5050000n - 200000n, '4850000', 'Inherited CNY settlement after later expense');
stdout.write(`R0 design fixture verified: ${comparisons} reference/arithmetic comparisons; ${fixture.caseIds.length} acceptance scenarios specified.\n`);
stdout.write('This verifies documentation data only. No product integration, browser, migration, or deployment acceptance was executed by this script.\n');
