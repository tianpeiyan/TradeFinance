import { bankReferenceOf, cashBalance, cashSlice, rateNumber } from './cash-values.mjs';
import { sumCents } from './money.mjs';

// Reconcile a saved version against its own sources. Today's active
// collections, scope and refund amounts may all be different.
export function checkSettlementCash(row, { tables, past, funds, allRecords, assert, centsOf, checkOverlap }) {
  const check = (condition, message) => assert(condition, row.id, message);
  const actual = row.refundBasis === 'actual';
  const total = (items, field, value) => sumCents(items.filter(item => item[field] === value), item => centsOf(item.cnyAmount));
  const selected = [...row.formalSources, ...row.includedSources];
  const available = row.uncollectedSources;
  check(total(selected, 'kind', 'receipt') === centsOf(row.receipts) &&
    total(selected, 'type', 'goods') === centsOf(row.goodsPayments) &&
    total(selected, 'type', 'direct') === centsOf(row.directExpenses) &&
    total(available, 'kind', 'receipt') === centsOf(row.uncollectedReceipts) &&
    total(available, 'kind', 'payment') === centsOf(row.uncollectedPayments),
  '结算收支与当时选入或待归集的资金份额不符');

  const taxes = new Set();
  for (const source of row.taxSources) {
    const tax = tables.taxReceipts.get(source.sourceId);
    check(source.kind === 'tax' && tax && !taxes.has(tax.id) &&
      [tax, ...past(tax.id)].some(record => !record.voided && record.saleId === row.saleId &&
        (record.number === source.number || (!actual && bankReferenceOf(record) === source.number)) &&
        record.date === source.date && source.currency === 'CNY' && source.rate === 1 &&
        record.amountCents === centsOf(source.amount) && record.cnyCents === centsOf(source.cnyAmount) &&
        (!actual || (record.notes === source.taxNotes && record.attachments.length === source.attachmentCount &&
          (bankReferenceOf(record) || '') === source.bankReference))),
    '实际退税重复或与历史到账记录不符');
    taxes.add(tax.id);
  }
  check(total(row.taxSources, 'kind', 'tax') === centsOf(row.actualRefund), '退税合计与实际到账明细不符');
  if (!actual) {
    check(total([...row.formalSources, ...available], 'type', 'goods') === centsOf(row.taxBaseGoodsPayments),
      '历史退税货款基数与当时实付货款不符');
    return;
  }

  // Formal slices are mandatory. The user may choose a further part of
  // the remaining ranges, never the same cent twice.
  const choices = new Map(row.options.includedUncollected.map(item => [item.fundAllocationId, item]));
  const included = new Map(row.includedSources.map(item => [item.fundAllocationId, item]));
  const balances = new Map(available.map(item => [item.fundAllocationId, item]));
  check(included.size === row.includedSources.length && included.size === choices.size &&
    balances.size === available.length && [...included.keys()].every(id => balances.has(id)),
  '自选结算范围重复或缺少可选来源');
  const collected = Map.groupBy(row.formalSources, source => source.fundAllocationId);
  for (const source of [...selected, ...available]) {
    const share = funds.get(source.fundAllocationId);
    check(share && share.saleId === row.saleId && share.sourceId === source.sourceId && share.kind === source.kind &&
      share.type === source.type && (share.kind === 'receipt' || ['goods', 'direct'].includes(share.type)) &&
      share.currency === source.currency && rateNumber(share.rateUnits) === source.rate && source.amount > 0 &&
      source.transactionAmount !== undefined && source.attachmentCount !== undefined &&
      (share.kind !== 'payment' || source.paymentMethod !== undefined), '结算来源与订单资金分配不符');
  }
  for (const id of new Set([...collected.keys(), ...balances.keys()])) {
    const share = funds.get(id);
    const links = (collected.get(id) ?? []).map(source => {
      const link = allRecords.get(source.collectionId);
      check(link && source.receivableId && source.receivableLineId && link.fundAllocationId === id,
        '结算缺少历史核销或付款关联');
      return link;
    });
    checkOverlap(links.flatMap(link => link.ranges), row.id);
    const rest = cashBalance(share, links);
    const balance = balances.get(id);
    check(balance ? rest.amountCents === centsOf(balance.amount) && rest.cnyCents === centsOf(balance.cnyAmount)
      : rest.amountCents === 0n && rest.cnyCents === 0n, '结算可选余额与历史核销不符');
    const part = included.get(id);
    if (row.options.scopeMode === 'order' && balance) check(part?.amount === balance.amount, '全单结算缺少本单收支');
    if (!part) continue;
    const choice = choices.get(id);
    check(choice && choice.amount === part.amount && choice.reason === part.reason && part.amount <= balance.amount &&
      cashSlice(share, links, centsOf(part.amount)).cnyCents === centsOf(part.cnyAmount), '自选结算金额与原资金切片不符');
  }
}
