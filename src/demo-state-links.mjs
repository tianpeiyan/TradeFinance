import { decimalUnits, rateScale, roundRatio, safeLimit, sumCents, toCnyCents } from './money.mjs';
import { invalid } from './demo-state-schema.mjs';

const active = (row) => row.status === 'active';
const centsOf = (amount) => decimalUnits(Math.abs(amount), 2, '金额', { allowZero: true }) * (amount < 0 ? -1n : 1n);

function assert(condition, path, message) {
  if (!condition) invalid(path, message);
}

function reference(table, id, path) {
  const row = table.get(id);
  assert(row, path, '引用了不存在的记录');
  return row;
}

function unique(values, path) {
  assert(new Set(values).size === values.length, path, '存在重复记录');
}

function money(row, path) {
  assert(row.currency !== 'CNY' || row.rateUnits === rateScale, path + '.rateUnits', '人民币汇率应为 1');
  assert(row.cnyCents === toCnyCents(row.amountCents, row.rateUnits), path + '.cnyCents', '与原币金额及历史汇率不符');
}

function approval(row) {
  const last = row.history.at(-1);
  assert(row.status === (last?.status ?? 'draft') && row.rejectionReason === (last?.reason ?? '') &&
    row.history.every((event) => event.role === (event.status === 'pending' ? row.createdBy : 'owner')),
  row.id + '.history', '与审批状态或操作人不符');
}

function sortedRanges(ranges) {
  return [...ranges].sort((a, b) => a.start < b.start ? -1 : Number(a.start > b.start));
}

function checkOverlap(ranges, path) {
  const sorted = sortedRanges(ranges);
  assert(sorted.every((range, index) => index === 0 || range.start >= sorted[index - 1].end), path, '分币区间重叠');
}

function checkSlice(row, parent) {
  const allowed = parent.ranges ?? [{ start: 0n, end: parent.amountCents }];
  const path = row.id + '.ranges';
  checkOverlap(row.ranges, path);
  assert(row.ranges.every(({ start, end }, i) => start < end &&
    (i === 0 || start >= row.ranges[i - 1].end) &&
    allowed.some((range) => start >= range.start && end <= range.end)), path, '分币区间超出来源');
  assert(sumCents(row.ranges, ({ start, end }) => end - start) === row.amountCents &&
    sumCents(row.ranges, ({ start, end }) => toCnyCents(end, parent.rateUnits) - toCnyCents(start, parent.rateUnits)) === row.cnyCents &&
    row.currency === parent.currency && row.rateUnits === parent.rateUnits, path, '与来源币种、汇率或分配金额不符');
  assert(Boolean(row.reversal) === (row.status === 'reversed'), row.id + '.reversal', '与撤销状态不符');
}

function checkPaymentLine(line, currency, payeeId, { sales, purchases }, path) {
  assert(line.type, path + '.type', '缺少付款性质');
  if (line.type === 'indirect') {
    assert(!line.saleId && !line.purchaseId, path, '间接费用不得引用订单或采购');
    return;
  }
  reference(sales, line.saleId, path + '.saleId');
  if (!line.purchaseId) return;
  const purchase = reference(purchases, line.purchaseId, path + '.purchaseId');
  assert(line.type === 'goods' && purchase.saleId === line.saleId &&
    purchase.supplierId === payeeId && purchase.currency === currency, path, '与采购合同归属、收款方或币种不符');
}

function checkReceivable(row, { shipments, sales }) {
  const ids = row.sourceType === 'sale' ? [row.saleId] : row.shipmentIds;
  assert(row.sources.length && (row.sourceType !== 'sale' || !row.shipmentIds.length) &&
    ids.length === row.sources.length, row.id + '.sources', '结汇来源不完整');
  unique(ids, row.id + '.sources');
  for (const [index, source] of row.sources.entries()) {
    const linked = reference(source.type === 'sale' ? sales : shipments, source.id, row.id + '.sources');
    assert(source.id === ids[index] && row.sourceType === source.type && row.currency === source.currency &&
      (source.type === 'sale' || linked.saleId === row.saleId), row.id + '.sources', '结汇来源与订单或币种不符');
  }
  assert(sumCents(row.sources, (source) => source.amountCents) === row.sourceCents &&
    sumCents(row.adjustments, (item) => item.amountCents) === row.adjustedCents &&
    row.sourceCents + row.adjustedCents === row.amountCents, row.id + '.amountCents', '与来源及调整金额不符');
  const confirmed = row.status === 'confirmed';
  assert(confirmed ? row.confirmedBy === 'owner' && row.confirmedAt : !row.confirmedBy && !row.confirmedAt,
    row.id + '.confirmedAt', '与结汇确认状态不符');
}

function checkSettlements(tables, allRecords, funds) {
  const { sales, settlements, orderRevisions } = tables;
  const bySale = Map.groupBy(settlements.values(), (row) => row.saleId);
  for (const row of settlements.values()) {
    reference(sales, row.saleId, row.id + '.saleId');
    const revision = Number(row.sourceRevision.slice(row.saleId.length + 1));
    assert(row.sourceRevision === row.saleId + ':' + revision && Number.isSafeInteger(revision) &&
      revision > 0 && revision <= orderRevisions.get(row.saleId).revision, row.id + '.sourceRevision', '来源版本不一致');
    const sources = [row.saleId];
    for (const source of [...row.formalSources, ...row.includedSources, ...row.uncollectedSources,
      ...row.taxSources, ...row.obligations, ...row.unresolved]) {
      for (const key of ['sourceId', 'fundAllocationId', 'collectionId', 'receivableId', 'purchaseId', 'applicationId']) {
        if (!source[key]) continue;
        const linked = reference(allRecords, source[key], row.id + '.' + key);
        assert(!linked.saleId || linked.saleId === row.saleId, row.id + '.' + key, '引用了其他订单的结算来源');
        sources.push(source[key]);
      }
    }
    unique(row.sourceIds, row.id + '.sourceIds');
    assert(new Set(sources).size === row.sourceIds.length && row.sourceIds.every((id) => sources.includes(id)),
      row.id + '.sourceIds', '与历史结算来源不符');
    unique(row.options.includedUncollected.map((item) => item.fundAllocationId), row.id + '.options.includedUncollected');
    for (const { fundAllocationId } of row.options.includedUncollected) {
      assert(reference(funds, fundAllocationId, row.id + '.includedUncollected').saleId === row.saleId,
        row.id + '.includedUncollected', '引用了其他订单的资金分配');
    }
    const { receipts, actualRefund, goodsPayments, directExpenses, adjustmentTotal, result } = row;
    const { taxDivisor, taxMultiplier, adjustments } = row.options;
    assert(sumCents(adjustments, (item) => centsOf(item.amount)) === centsOf(adjustmentTotal) &&
      centsOf(receipts) + centsOf(actualRefund) - centsOf(goodsPayments) - centsOf(directExpenses) +
      centsOf(adjustmentTotal) === centsOf(result) &&
      roundRatio(centsOf(row.taxBaseGoodsPayments) * decimalUnits(taxMultiplier, 6, '退税乘数', { allowZero: true }),
        decimalUnits(taxDivisor, 6, '退税除数')) === centsOf(row.theoreticalRefund),
    row.id + '.result', '历史结算金额与当时的资金及调整不符');
  }
  for (const [saleId, rows] of bySale) {
    assert(rows.every((row, index) => row.version === index + 1),
      saleId + '.settlements', '结算版本不连续');
  }
}

export function checkDemoLinks(tables, nextId) {
  const { customers, sales, purchases, applications, payments, shipments, receivables,
    receipts, collections, taxReceipts, settlements, orderRevisions } = tables;
  const allRecords = new Map();
  const suffixes = new Set();

  function register(row, prefix) {
    const suffix = Number(row.id.slice(prefix.length + 1));
    assert(row.id === prefix + '-' + suffix && Number.isSafeInteger(suffix) && suffix > 0 && suffix < nextId,
      row.id, '记录 ID 无效或超出下一个可分配的 ID');
    assert(!suffixes.has(suffix), row.id, '记录 ID 重复');
    suffixes.add(suffix);
    allRecords.set(row.id, row);
  }

  const prefixes = { customers: 'customer', sales: 'sale', purchases: 'purchase', applications: 'payment', payments: 'actual',
    shipments: 'shipment', receivables: 'receivable', receipts: 'receipt', collections: 'collection', taxReceipts: 'tax',
    settlements: 'settlement' };
  for (const [table, prefix] of Object.entries(prefixes)) {
    for (const row of tables[table].values()) register(row, prefix);
  }
  for (const table of [sales, purchases, applications, shipments, receivables, receipts, taxReceipts, settlements]) {
    unique([...table.values()].map((row) => row.number.toUpperCase()), '单据编号');
  }
  unique([...customers.values()].map((row) => row.code.toUpperCase()).filter(Boolean), '客户代码');
  unique([...payments.values()].filter((row) => row.origin === 'exceptional').map((row) => row.number.toUpperCase()), '补录付款流水号');
  assert(orderRevisions.size === sales.size, 'orderRevisions', '订单来源版本数量不符');
  for (const row of sales.values()) {
    reference(orderRevisions, row.id, row.id + '.sourceRevision');
    assert(reference(customers, row.customerId, row.id + '.customerId').type === 'customer', row.id + '.customerId', '往来类型不符');
    const rateUnits = decimalUnits(row.rate, 6, '人民币汇率');
    money({ ...row, rateUnits, amountCents: centsOf(row.amount) }, row.id);
    approval(row);
  }
  for (const row of purchases.values()) {
    reference(sales, row.saleId, row.id + '.saleId');
    assert(reference(customers, row.supplierId, row.id + '.supplierId').type === 'supplier', row.id + '.supplierId', '往来类型不符');
    money(row, row.id);
    approval(row);
    if (row.approvalException) {
      const event = row.history.at(-1);
      assert(row.status === 'approved' && row.approvalException.approvedBy === event.role &&
        row.approvalException.approvedAt === event.date && row.approvalException.saleStatusAtApproval !== 'approved',
      row.id + '.approvalException', '与提前采购的审批历史不符');
    }
  }
  for (const row of applications.values()) {
    reference(customers, row.payeeId, row.id + '.payeeId');
    assert((row.currency !== 'CNY' || row.rateUnits === rateScale) && toCnyCents(row.amountCents, row.rateUnits) <= safeLimit,
      row.id + '.rateUnits', '付款申请折算金额或汇率无效');
    assert(sumCents(row.lines, (line) => line.amountCents) === row.amountCents, row.id + '.amountCents', '与申请明细合计不符');
    for (const [i, line] of row.lines.entries()) {
      assert(line.id === 'line-' + (i + 1) && (line.type !== 'goods' || line.purchaseId), row.id + '.lines', '付款明细无效');
      checkPaymentLine(line, row.currency, row.payeeId, tables, row.id + '.' + line.id);
    }
    approval(row);
  }
  for (const table of [shipments, receivables, taxReceipts]) {
    for (const row of table.values()) {
      reference(sales, row.saleId, row.id + '.saleId');
      if (row.customerId) reference(customers, row.customerId, row.id + '.customerId');
      money(row, row.id);
    }
  }
  for (const row of receivables.values()) checkReceivable(row, tables);
  const confirmed = [...receivables.values()].filter((row) => row.status === 'confirmed');
  for (const [saleId, rows] of Map.groupBy(confirmed, (row) => row.saleId)) {
    unique(rows.flatMap((row) => row.shipmentIds), saleId + '.receivables');
    assert(rows.length === 1 || rows.every((row) => row.sourceType === 'shipment'), saleId + '.receivables', '确认应收的来源重叠');
  }

  const funds = new Map();
  const paidByLine = new Map();
  for (const row of [...receipts.values(), ...payments.values()]) {
    money(row, row.id);
    const kind = receipts.has(row.id) ? 'receipt' : 'payment';
    if (kind === 'receipt') {
      if (row.customerId) {
        assert(reference(customers, row.customerId, row.id + '.customerId').type === 'customer', row.id + '.customerId', '往来类型不符');
      } else {
        assert(row.reason, row.id + '.reason', '缺少待确认原因');
      }
    } else {
      for (const key of ['payeeId', 'confirmedPayeeId']) {
        if (row[key]) reference(customers, row[key], row.id + '.' + key);
      }
      assert(row.feeCnyCents === toCnyCents(row.feeCents, row.rateUnits), row.id + '.feeCnyCents', '手续费折算金额无效');
      assert(row.origin === 'approved' ? row.applicationId : row.number && row.reason && !row.applicationId,
        row.id + '.origin', '付款来源不完整');
      assert(Boolean(row.confirmedPayeeId) === Boolean(row.payeeConfirmation) &&
        (!row.confirmedPayeeId || (row.origin === 'exceptional' && !row.payeeId)),
      row.id + '.payeeConfirmation', '收款方核实资料不完整');
      if (row.applicationId) reference(applications, row.applicationId, row.id + '.applicationId');
    }
    for (const share of row.allocations) {
      register(share, 'fund');
      funds.set(share.id, share);
      assert(share.kind === kind && share.sourceId === row.id, share.id + '.sourceId', '与实际资金来源不符');
      checkSlice(share, row);
      if (kind === 'receipt') {
        const sale = reference(sales, share.saleId, share.id + '.saleId');
        assert(!active(share) || !row.customerId || row.customerId === sale.customerId, share.id + '.saleId', '水单客户与订单不符');
      } else {
        const payeeId = row.payeeId || row.confirmedPayeeId || '';
        checkPaymentLine(share, row.currency, payeeId, tables, share.id);
        assert(active(share) && Boolean(share.applicationId) === Boolean(share.lineId) &&
          (row.origin !== 'approved' || share.applicationId === row.applicationId),
        share.id + '.applicationId', '付款明细关联不完整');
        if (!share.applicationId) continue;
        const app = reference(applications, share.applicationId, share.id + '.applicationId');
        const line = app.lines.find((entry) => entry.id === share.lineId);
        assert(line && app.status === 'approved' && app.currency === row.currency && app.payeeId === payeeId &&
          ['type', 'saleId', 'purchaseId'].every((key) => share[key] === line[key]), share.id + '.lineId', '与已批准付款明细不符');
        const key = app.id + '/' + line.id;
        const paid = (paidByLine.get(key) ?? 0n) + share.amountCents;
        assert(paid <= line.amountCents, share.id + '.amountCents', '超过已批准的付款额度');
        paidByLine.set(key, paid);
      }
    }
    checkOverlap(row.allocations.filter(active).flatMap((item) => item.ranges), row.id + '.allocations');
    if (row.origin === 'approved') {
      assert(sumCents(row.allocations, (share) => share.amountCents) === row.amountCents,
        row.id + '.allocations', '与实付金额不符');
    }
  }
  for (const row of collections.values()) {
    const share = reference(funds, row.fundAllocationId, row.id + '.fundAllocationId');
    const receivable = reference(receivables, row.receivableId, row.id + '.receivableId');
    assert(row.kind === share.kind && row.sourceId === share.sourceId && row.saleId === share.saleId &&
      row.saleId === receivable.saleId && receivable.status === 'confirmed' &&
      (!active(row) || active(share)) && (row.kind !== 'receipt' || row.currency === receivable.currency),
    row.id + '.receivableId', '归集关系与已确认结汇或资金来源不符');
    checkSlice(row, share);
  }
  const effective = [...collections.values()].filter(active);
  for (const [id, rows] of Map.groupBy(effective, (row) => row.fundAllocationId)) {
    checkOverlap(rows.flatMap((row) => row.ranges), id + '.collections');
  }
  for (const [id, rows] of Map.groupBy(effective.filter((row) => row.kind === 'receipt'), (row) => row.receivableId)) {
    assert(sumCents(rows, (row) => row.amountCents) <= receivables.get(id).amountCents, id + '.collections', '超过应收余额');
  }
  checkSettlements(tables, allRecords, funds);
}
