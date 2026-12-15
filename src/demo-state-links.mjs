import { checkSettlementCash } from './settlement-archive.mjs';
import { checkReceivableLines } from './receivable-archive.mjs';
import { orderRow } from './receivable-lines.mjs';
import { checkShipmentLines, sameLines, shipmentShare } from './shipment-lines.mjs';
import { decimalUnits, rateScale, roundRatio, safeLimit, sumCents, toCnyCents } from './money.mjs';
import { bankMatch, bankReferenceOf, normalizeBankText } from './cash-values.mjs';
import { invalid } from './demo-state-schema.mjs';
import { effectiveReceivableAmounts } from './receivable-adjustments.mjs';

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

function checkPaymentLine(line, currency, payeeId, { sales, purchases }, path, version) {
  assert(line.type, path + '.type', '缺少付款类型');
  if (line.type === 'indirect') {
    assert(!line.saleId && !line.purchaseId, path, '间接费用不得引用订单或采购');
    return;
  }
  if (line.saleId || version === 1 || line.type !== 'goods' || !line.purchaseId) {
    reference(sales, line.saleId, path + '.saleId');
  }
  if (!line.purchaseId) return;
  const purchase = reference(purchases, line.purchaseId, path + '.purchaseId');
  const beforeBinding = line.status === 'reversed' && !line.saleId && purchase.binding &&
    sequence(line.id) < sequence(purchase.binding.id) && !purchase.binding.allocationIds.includes(line.id);
  assert(line.type === 'goods' && (purchase.saleId === line.saleId || beforeBinding) &&
    (purchase.supplierId === payeeId || (version >= 2 && !payeeId)) && purchase.currency === currency, path, '与采购合同归属、收款方或币种不符');
}

const activeShipment = (row) => row.status !== 'voided';
const shipmentSourceFields = ['saleId', 'customerId', 'number', 'currency', 'date', 'rateUnits', 'amountCents', 'status'];

function sameShipmentFields(snapshot, current) {
  return Object.keys(snapshot).every((key) => key === 'lines' ? sameLines(snapshot.lines, current.lines) : key === 'attachments'
    ? snapshot.attachments.length === current.attachments.length && snapshot.attachments.every((file, index) =>
      ['name', 'type', 'size', 'lastModified'].every((field) => file[field] === current.attachments[index][field]))
    : snapshot[key] === current[key]);
}

function checkShipmentHistory(row, { sales, customers }) {
  const history = row.history ?? [];
  const version = row.version ?? 1;
  assert(version === history.length + 1 && (history.length || (activeShipment(row) && (row.sourceVersion ?? 1) === 1)),
    row.id + '.history', '出运版本与更正历史不符');
  let previous;
  for (const [index, event] of history.entries()) {
    const { before, after } = event;
    const path = row.id + '.history[' + index + ']';
    assert(event.role === 'owner' || event.role === row.createdBy, path + '.role', '出运更正人无权维护该记录');
    for (const revision of [before, after]) {
      if (!revision.lines) reference(sales, revision.saleId, path + '.saleId');
      reference(customers, revision.customerId, path + '.customerId');
      money(revision, path);
    }
    const sourceChanged = !sameLines(before.lines, after.lines, true) || shipmentSourceFields.some((field) => before[field] !== after[field]);
    assert(before.status === 'active' && before.version === index + 1 && after.version === before.version + 1 &&
      (previous ? sameShipmentFields(previous, before) : before.sourceVersion === 1) &&
      after.sourceVersion === before.sourceVersion + Number(sourceChanged), path, '出运更正版本或前后值不连续');
    if (after.status === 'voided') {
      assert(event.reason.trim(), path + '.reason', '缺少出运作废原因');
      assert(sameShipmentFields(before, { ...after, status: before.status, version: before.version, sourceVersion: before.sourceVersion }),
        path, '作废不得改变原出运资料');
    }
    previous = after;
  }
  if (previous) assert(sameShipmentFields(previous, row), row.id + '.history', '当前出运与最后一次更正不符');
}

function checkReceivableSource(row, source, { shipments, sales }, path, confirmedShipment) {
  if (source.type === 'sale') {
    assert(source.id === row.saleId, path, '结汇来源与订单不符');
    reference(sales, source.id, path);
    return;
  }
  const linked = reference(shipments, source.id, path);
  const versions = confirmedShipment ? [linked] : [linked, ...(linked.history ?? []).map((event) => event.before)];
  assert(versions.some((shipment) =>
    activeShipment(shipment) && shipment.saleId === row.saleId && shipment.customerId === row.customerId &&
    shipment.number === source.number && shipment.currency === source.currency && shipment.date === source.date &&
    shipment.rateUnits === decimalUnits(source.rate, 6, '来源汇率') && shipment.amountCents === source.amountCents &&
    (shipment.sourceVersion ?? 1) === (source.version ?? 1)
  ), path, confirmedShipment ? '确认应收引用了已作废或发生变化的出运' : '结汇来源与出运历史不符');
}

function sameSources(first, second) {
  return first.length === second.length && first.every((source, index) =>
    Object.keys(source).every((key) => source[key] === second[index][key]) &&
    Object.keys(second[index]).length === Object.keys(source).length);
}

function checkReceivable(row, tables) {
  const ids = row.sourceType === 'sale' ? [row.saleId] : row.shipmentIds;
  assert(row.sources.length && (row.sourceType !== 'sale' || !row.shipmentIds.length) &&
    ids.length === row.sources.length, row.id + '.sources', '结汇来源不完整');
  unique(ids, row.id + '.sources');
  for (const [index, source] of row.sources.entries()) {
    assert(source.id === ids[index] && row.sourceType === source.type && row.currency === source.currency,
      row.id + '.sources', '结汇来源与订单或币种不符');
    checkReceivableSource(row, source, tables, row.id + '.sources', row.status === 'confirmed');
    if (source.type === 'shipment') {
      assert(tables.shipments.get(source.id).saleId === row.saleId, row.id + '.sources', '当前引用的出运属于其他销售订单');
    }
  }
  const sourceHistory = row.sourceHistory ?? [];
  for (const [index, entry] of sourceHistory.entries()) {
    const path = row.id + '.sourceHistory[' + index + ']';
    assert(entry.role === 'owner' || entry.role === row.createdBy, path, '结汇来源复核人无权维护该草稿');
    for (const side of ['before', 'after']) {
      const snapshots = entry[side];
      assert(snapshots.length > 0, path, '结汇来源历史为空');
      unique(snapshots.map((source) => source.id), path);
      for (const source of snapshots) checkReceivableSource(row, source, tables, path, false);
      const review = entry.currencyReview?.[side];
      if (review) {
        money(review, path + '.currencyReview.' + side);
        assert(snapshots.every((source) => source.currency === review.currency) &&
          review.adjustments.every((item) => item.amountCents !== 0n) &&
          sumCents(snapshots, (source) => source.amountCents) + sumCents(review.adjustments, (item) => item.amountCents) === review.amountCents,
        path, '换币核对金额与来源或调整不符');
      }
    }
    if (index > 0) assert(sameSources(sourceHistory[index - 1].after, entry.before), path, '结汇来源历史前后不连续');
  }
  if (sourceHistory.length) assert(sameSources(sourceHistory.at(-1).after, row.sources), row.id + '.sourceHistory', '当前结汇来源与复核历史不符');
  assert(sumCents(row.sources, (source) => source.amountCents) === row.sourceCents &&
    sumCents(row.adjustments, (item) => item.amountCents) === row.adjustedCents &&
    row.sourceCents + row.adjustedCents === row.amountCents, row.id + '.amountCents', '与来源及调整金额不符');
  const confirmed = row.status === 'confirmed';
  assert(confirmed ? row.confirmedBy === 'owner' && row.confirmedAt : !row.confirmedBy && !row.confirmedAt,
    row.id + '.confirmedAt', '与结汇确认状态不符');
}

function checkReceivableAdjustments(row, register, usedOperations) {
  const entries = row.postConfirmationAdjustments ?? [];
  const previous = new Map();
  const reversed = new Set();
  let effective = row.amountCents;
  const balances = new Map(row.lines?.map(line => [line.id, line.amountCents]));
  assert(!entries.length || (row.status === 'confirmed' && (row.version ?? 1) > entries.length),
    row.id + '.postConfirmationAdjustments', '应收调整需要已确认单据及有效版本');
  for (const entry of entries) {
    register(entry, 'ar-adjustment');
    const operation = entry.operationId.trim();
    assert(!usedOperations.has(operation), entry.id + '.operationId', '应收调整提交编号重复');
    usedOperations.add(operation);
    assert(entry.amountCents !== 0n, entry.id + '.amountCents', '应收调整金额不能为零');
    if (entry.reversesAdjustmentId) {
      const original = previous.get(entry.reversesAdjustmentId);
      assert(original && original.receivableLineId === entry.receivableLineId && original.amountCents === -entry.amountCents && !reversed.has(original.id),
        entry.id + '.reversesAdjustmentId', '调整更正引用无效、金额不相反或已经更正');
      reversed.add(original.id);
    }
    previous.set(entry.id, entry);
    effective += entry.amountCents;
    if (row.lines) {
      assert(balances.has(entry.receivableLineId), entry.id, '应收调整归属无效');
      const balance = balances.get(entry.receivableLineId) + entry.amountCents;
      assert(balance >= 0n && balance <= safeLimit, entry.id, '调整后有效应收不能为负或超出范围');
      balances.set(entry.receivableLineId, balance);
    }
    const cny = row.lines ? sumCents([...balances.values()], n => toCnyCents(n, row.rateUnits)) : toCnyCents(effective, row.rateUnits);
    assert(effective >= 0n && effective <= safeLimit && cny <= safeLimit,
      entry.id + '.amountCents', '调整后有效应收不能为负或超出可统计范围');
  }
}

const sequence = (id) => Number(id.split('-')[1]);

function checkPaymentSplits(row, purchases) {
  const shares = new Map(row.allocations.map((share) => [share.id, share]));
  const children = Map.groupBy(row.allocations.filter((share) => share.splitFromId), (share) => share.splitFromId);
  for (const [parentId, portions] of children) {
    const parent = reference(shares, parentId, row.id + '.splitFromId');
    assert(!active(parent) && parent.reversal?.role === 'owner',
      parent.id + '.reversal', '拆分原份额缺少撤销记录');
    for (const share of portions) {
      assert(Number(share.id.slice(5)) > Number(parentId.slice(5)), share.id + '.splitFromId', '拆分来源顺序无效');
      const binding = purchases.get(share.purchaseId)?.binding;
      const moved = binding?.allocationIds.includes(share.id);
      const originalSale = moved ? '' : share.saleId;
      assert(share.type === parent.type && originalSale === parent.saleId &&
        (parent.saleId || share.purchaseId === parent.purchaseId) &&
        (!binding || parent.saleId || sequence(share.id) < sequence(binding.id)),
        share.id + '.splitFromId', '拆分份额与原付款类型或订单不符');
      checkSlice(share, parent);
    }
    checkOverlap(portions.flatMap((share) => share.ranges), parent.id + '.splits');
    assert(sumCents(portions, (share) => share.amountCents) === parent.amountCents &&
      sumCents(portions, (share) => share.cnyCents) === parent.cnyCents,
    parent.id + '.splits', '拆分明细与原份额金额不符');
  }
  assert(row.allocations.every((share) => active(share) || children.has(share.id)),
    row.id + '.allocations', '已拆分份额缺少后续分配');
}

// Legacy evidence links earlier records by ID, independent of archive order.
function checkBankIdentities(records, outgoing, revised) {
  const sequence = (row) => Number(row.id.split('-')[1]);
  const rows = records.sort((a, b) => sequence(a) - sequence(b));
  const previous = new Map();
  const index = new Map();
  unique(rows.map((row) => row.submissionId).filter(Boolean), outgoing ? '付款提交身份' : '到账提交身份');
  for (const row of rows) {
    assert(!row.submissionAllocations || (row.submissionId && (!outgoing || row.origin === 'exceptional')),
      row.id + '.submissionAllocations', '组合登记缺少提交身份');
    if (outgoing && row.bankReference === undefined) {
      assert(!row.identityVersion && !row.submissionId && !row.distinctTransaction,
        row.id + '.bankReference', '付款识别资料不完整');
    }
    if (outgoing && row.bankReference !== undefined) {
      assert(row.number.trim(), row.id + '.number', '内部登记编号缺失');
    }
    const review = row.distinctTransaction;
    const related = (outgoing ? review?.relatedPaymentIds : review?.relatedIncomeIds) ?? [];
    if (review) {
      unique(related, row.id + '.distinctTransaction');
      assert(review.role === 'owner' && related.length && related.every((id) => previous.has(id)),
        row.id + '.distinctTransaction', '核实依据缺少原资金流水');
    }
    // Two transactions are the same only with a complete bank identity.
    const ref = normalizeBankText(bankReferenceOf(row));
    if (ref && !row.voided) {
      if (!index.has(ref)) index.set(ref, []);
      const bucket = index.get(ref);
      for (const other of bucket) {
        if (bankMatch(other, row) === 'same') {
          assert(outgoing && related.includes(other.id), row.id + '.bankReference',
            '同账户银行流水重复或缺少核实依据（' + other.number + '、' + row.number + '）');
        }
      }
      bucket.push(row);
    }
    // Only check similarity when validating evidence saved by an older version.
    for (const id of related) {
      if (!revised.has(id) && !revised.has(row.id)) {
        assert(bankMatch(previous.get(id), row), row.id + '.distinctTransaction', '原核实依据与关联记录不符');
      }
    }
    previous.set(row.id, row);
  }
}

function validShipmentShare(shipment, saleId, source) {
  const ids = source.shipmentLineIds;
  const lines = ids && shipment.lines?.filter(line => ids.includes(line.id) && line.saleId === saleId && line.amountCents);
  if (ids && (!ids.length || lines?.length !== ids.length)) return false;
  const share = shipmentShare(lines ? { lines } : shipment, saleId);
  return share?.amountCents === centsOf(source.amount) && share?.cnyCents === centsOf(source.cnyAmount);
}

function checkSettlements(tables, allRecords, funds) {
  const { sales, settlements, orderRevisions } = tables;
  const past = (id) => [...tables.changes.values()].filter((change) => change.before.id === id).map((change) => change.before);
  const named = (doc, number) => doc.number === number || past(doc.id).some((before) => before.number === number);
  const bySale = Map.groupBy(settlements.values(), (row) => row.saleId);
  for (const row of settlements.values()) {
    reference(sales, row.saleId, row.id + '.saleId');
    const revision = Number(row.sourceRevision.slice(row.saleId.length + 1));
    assert(row.sourceRevision === row.saleId + ':' + revision && Number.isSafeInteger(revision) &&
      revision > 0 && revision <= orderRevisions.get(row.saleId).revision, row.id + '.sourceRevision', '来源版本不一致');
    const sources = [row.saleId];
    for (const source of [...row.formalSources, ...row.includedSources, ...row.uncollectedSources,
      ...row.taxSources, ...row.obligations, ...row.unresolved]) {
      if (source.shipmentLineIds) assert(source.kind === 'shipment', row.id, '结算出运明细归属有误');
      if (source.receivableLineId) assert(source.receivableId || ['receivable', 'receivable-draft'].includes(source.kind),
        row.id, '结算应收明细归属有误');
      if (source.receivableId || ['receivable', 'receivable-draft'].includes(source.kind)) {
        const doc = reference(tables.receivables, source.receivableId || source.sourceId, row.id);
        if (doc.lines) {
          const snapshots = source.kind === 'receivable-draft'
            ? [doc.lines, ...(doc.sourceHistory ?? []).map(event => event.beforeLines)] : [doc.lines];
          assert(snapshots.some(lines => lines.some(line => line.saleId === row.saleId &&
            (source.receivableLineId ? line.id === source.receivableLineId : line.id === doc.id + ':order:0:1'))),
          row.id, '结算应收与订单行不符');
          if (source.collectionId) {
            const link = reference(allRecords, source.collectionId, row.id);
            assert(link.receivableId === doc.id && (!source.receivableLineId || link.receivableLineId === source.receivableLineId) &&
              link.fundAllocationId === source.fundAllocationId && link.amountCents === centsOf(source.amount) &&
              link.cnyCents === centsOf(source.cnyAmount), row.id, '结算核销与应收行或金额不符');
          }
        }
      }
      if (source.kind === 'shipment') reference(tables.shipments, source.sourceId, row.id + '.unresolved');
      if (source.kind === 'receivable-draft') reference(tables.receivables, source.sourceId, row.id + '.unresolved');
      // The whole payment/receipt may have been corrected since this version.
      // Validate new display facts against one real revision, not today's values alone.
      if (source.transactionAmount !== undefined || source.partyName !== undefined) {
        const incoming = source.kind === 'receipt';
        const book = incoming ? tables.receipts : tables.payments;
        const record = reference(book, source.sourceId, row.id + '.sourceId');
        assert((incoming || source.kind === 'payment') && source.transactionAmount >= source.amount &&
          [record, ...past(record.id)].some((revision) =>
            revision.amountCents === centsOf(source.transactionAmount) && source.currency === revision.currency &&
            (row.refundBasis !== 'actual' || revision.attachments.length === source.attachmentCount) &&
            source.date === revision.date && source.rate === Number(revision.rateUnits) / Number(rateScale) &&
            source.partyName === (incoming ? revision.payerName : revision.payeeName) &&
            (source.paymentMethod === undefined || ['paymentMethod', 'payeeBank', 'payeeAccount', 'payeeAccountName']
              .every((field) => source[field] === revision[field])) &&
            source.bankReference === (bankReferenceOf(revision) || '') &&
            (source.number === (revision.number || revision.id) || source.number === source.bankReference)),
        row.id + '.transactionAmount', '结算收付明细与原单据不符');
      }
      if (source.kind === 'authorization' || (source.kind === 'direct' && row.extractedAt)) {
        const app = reference(tables.applications, source.sourceId, row.id + '.obligations');
        const line = app.lines.find((entry) => entry.id === source.lineId);
        const purchase = tables.purchases.get(line?.purchaseId);
        assert(app.status === 'approved' && line?.saleId === row.saleId && named(app, source.number) &&
          app.currency === source.currency && app.purpose === source.purpose && centsOf(source.amount) <= line.amountCents &&
          source.rate === Number(app.rateUnits) / Number(rateScale) &&
          centsOf(source.cnyAmount) === toCnyCents(centsOf(source.amount), app.rateUnits) &&
          (source.kind === 'direct' ? line.type === 'direct' && !source.purchaseId :
            line.type === 'goods' && purchase && purchase.id === source.purchaseId && named(purchase, source.purchaseNumber)),
        row.id + '.obligations', '与批准明细、订单、采购或历史汇率不符');
      }
      for (const key of ['sourceId', 'fundAllocationId', 'collectionId', 'receivableId', 'purchaseId', 'applicationId']) {
        if (!source[key]) continue;
        const linked = reference(allRecords, source[key], row.id + '.' + key);
        const sameOrder = source.kind === 'shipment' && key === 'sourceId'
          ? [linked, ...(linked.history ?? []).map((entry) => entry.before)].some((shipment) =>
            activeShipment(shipment) && shipment.number === source.number && shipment.currency === source.currency &&
            validShipmentShare(shipment, row.saleId, source))
          : (source.kind === 'receivable-draft' && linked.lines) || !linked.saleId || linked.saleId === row.saleId || (source.kind === 'tax' && past(linked.id).some((r) => r.saleId === row.saleId));
        assert(sameOrder, row.id + '.' + key, '引用了其他订单或未记录的历史结算来源');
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
    checkSettlementCash(row, { tables, past, funds, allRecords, assert, centsOf, checkOverlap });
    const { receipts, actualRefund, goodsPayments, directExpenses, adjustmentTotal, result } = row;
    const { taxDivisor, taxMultiplier, adjustments } = row.options;
    assert(sumCents(adjustments, (item) => centsOf(item.amount)) === centsOf(adjustmentTotal) &&
      centsOf(receipts) + centsOf(actualRefund) - centsOf(goodsPayments) - centsOf(directExpenses) +
      centsOf(adjustmentTotal) === centsOf(result), row.id + '.result', '历史结算金额与当时的资金及调整不符');
    if (row.refundBasis !== 'actual') {
      assert(roundRatio(centsOf(row.taxBaseGoodsPayments) * decimalUnits(taxMultiplier, 6, '退税乘数', { allowZero: true }),
        decimalUnits(taxDivisor, 6, '退税除数')) === centsOf(row.theoreticalRefund),
      row.id, '历史退税估算与当时参数不符');
    }
  }
  for (const [saleId, rows] of bySale) {
    assert(rows.every((row, index) => row.version === index + 1),
      saleId + '.settlements', '结算版本不连续');
  }
}

function checkPayeeSnapshot(row, kind) {
  if (kind === 'applications') {
    assert(row.nameMissingInV1 ? row.payeeId && row.payeeName === '' : row.payeeName.trim(),
      row.id, '缺少付款申请收款方名称');
  }
  if (kind === 'payments') {
    assert(row.methodMissingInV1 ? row.paymentMethod === '' : row.paymentMethod.trim(), row.id, '缺少付款方式');
  }
}

export function checkDemoLinks(tables, nextId, version = 5) {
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
  for (const table of [sales, purchases, applications, shipments, receivables, settlements]) {
    unique([...table.values()].map((row) => row.number.toUpperCase()), '单据编号');
  }
  unique([...customers.values()].map((row) => row.code.toUpperCase()).filter(Boolean), '客户代码');
  for (const table of [receipts, taxReceipts, payments]) {
    unique([...table.values()].filter((row) => row.number).map((row) => normalizeBankText(row.number)), '资金内部登记编号');
  }
  const revised = new Set([...tables.changes.values()].map((change) => change.before.id));
  checkBankIdentities([...payments.values()], true, revised);
  checkBankIdentities([...receipts.values(), ...taxReceipts.values()], false, revised);
  assert(orderRevisions.size === sales.size, 'orderRevisions', '订单来源版本数量不符');
  for (const row of sales.values()) {
    reference(orderRevisions, row.id, row.id + '.sourceRevision');
    assert(reference(customers, row.customerId, row.id + '.customerId').type === 'customer', row.id + '.customerId', '往来类型不符');
    const rateUnits = decimalUnits(row.rate, 6, '人民币汇率');
    money({ ...row, rateUnits, amountCents: centsOf(row.amount) }, row.id);
    approval(row);
  }
  for (const row of purchases.values()) {
    const sale = row.saleId || version === 1 ? reference(sales, row.saleId, row.id + '.saleId') : null;
    const binding = row.binding;
    if (binding) {
      register(binding, 'binding');
      unique(binding.allocationIds, binding.id);
      assert(sale && sale.id === binding.saleId && sequence(row.id) < sequence(binding.id) &&
        sequence(sale.id) < sequence(binding.id) && (binding.purchaseStatus === 'draft' ||
          (row.history.some((event) => event.status === binding.purchaseStatus) && sale.status === 'approved')) &&
        (!binding.allocationIds.length || sale.status === 'approved'), row.id, '采购关联与销售订单或审批记录不符');
    }
    assert(reference(customers, row.supplierId, row.id + '.supplierId').type === 'supplier', row.id + '.supplierId', '往来类型不符');
    money(row, row.id);
    approval(row);
    if (row.approvalException) {
      const event = row.history.at(-1);
      assert(sale && row.status === 'approved' && row.approvalException.approvedBy === event.role &&
        row.approvalException.approvedAt === event.date && row.approvalException.saleStatusAtApproval !== 'approved',
      row.id + '.approvalException', '与提前采购的审批历史不符');
    }
  }
  for (const row of applications.values()) {
    if (row.payeeId || version === 1) reference(customers, row.payeeId, row.id + '.payeeId');
    if (version >= 2) checkPayeeSnapshot(row, 'applications');
    const suppliers = new Set();
    assert((row.currency !== 'CNY' || row.rateUnits === rateScale) && toCnyCents(row.amountCents, row.rateUnits) <= safeLimit,
      row.id + '.rateUnits', '付款申请折算金额或汇率无效');
    assert(sumCents(row.lines, (line) => line.amountCents) === row.amountCents, row.id + '.amountCents', '与申请明细合计不符');
    for (const [i, line] of row.lines.entries()) {
      assert(line.id === 'line-' + (i + 1) && (line.type !== 'goods' || line.purchaseId), row.id + '.lines', '付款明细无效');
      checkPaymentLine(line, row.currency, row.payeeId, tables, row.id + '.' + line.id, version);
      if (line.purchaseId) {
        const purchase = purchases.get(line.purchaseId);
        assert(purchase.status === 'approved', row.id, '货款申请须引用已批准采购');
        suppliers.add(purchase.supplierId);
      }
      assert(suppliers.size <= 1, row.id, '付款申请的采购供应商不同');
    }
    approval(row);
  }
  if (version >= 3) checkShipmentLines(tables, assert);
  for (const table of [shipments, receivables, taxReceipts]) {
    for (const row of table.values()) {
      if (table === receivables && version >= 4) continue;
      if (table === shipments && version >= 3) {
        reference(customers, row.customerId, row.id + '.customerId');
        money(row, row.id);
        continue;
      }
      const sale = reference(sales, row.saleId, row.id + '.saleId');
      if (table === shipments && !activeShipment(row)) {
        reference(customers, row.customerId, row.id + '.customerId');
      } else if (table !== taxReceipts) {
        assert(row.customerId === sale.customerId, row.id + '.customerId', '交付或应收的客户与当前销售客户不一致');
      }
      money(row, row.id);
    }
  }
  for (const row of shipments.values()) checkShipmentHistory(row, tables);
  assert(sumCents([...shipments.values()].filter(activeShipment), (row) => row.cnyCents) <= safeLimit,
    'shipments', '有效出运合计超出可统计范围');
  const adjustmentOperations = new Set();
  for (const row of receivables.values()) {
    if (version >= 4) checkReceivableLines(row, tables, assert);
    else checkReceivable(row, tables);
    checkReceivableAdjustments(row, register, adjustmentOperations);
  }
  const confirmed = [...receivables.values()].filter((row) => row.status === 'confirmed');
  assert(sumCents(confirmed, (row) => effectiveReceivableAmounts(row).cnyCents) <= safeLimit,
    'receivables', '有效确认应收合计超出可统计范围');
  for (const [saleId, rows] of Map.groupBy(confirmed.flatMap(row => row.lines ?? [row]), (row) => row.saleId)) {
    unique(rows.flatMap(row => row.shipmentIds ?? row.sources.map(source => source.shipmentLineId)), saleId + '.receivables');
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
        assert(row.reason || revised.has(row.id), row.id + '.reason', '缺少待确认原因');
      }
      if (row.claim) {
        assert(row.claim.role === 'owner' && row.claim.customerId === row.customerId,
          row.id + '.claim', '认领依据与有效收款客户不符');
      }
    } else {
      for (const key of ['payeeId', 'confirmedPayeeId']) {
        if (row[key]) reference(customers, row[key], row.id + '.' + key);
      }
      assert(row.feeCnyCents === toCnyCents(row.feeCents, row.rateUnits), row.id + '.feeCnyCents', '手续费折算金额无效');
      assert(row.origin === 'approved' ? row.applicationId : row.number && !row.applicationId,
        row.id + '.origin', '付款来源不完整');
      // In v2 an approved payment can also start with a manual payee.
      // Splitting it, or correcting its links, can confirm a party later.
      const confirmedOnAllocation = version >= 2 && row.payeeConfirmation?.role === 'owner' &&
        (row.voided || row.allocations.some((share) => share.payeeId === row.confirmedPayeeId));
      assert(Boolean(row.confirmedPayeeId) === Boolean(row.payeeConfirmation) &&
        (!row.confirmedPayeeId || (!row.payeeId && (row.origin === 'exceptional' || confirmedOnAllocation))),
      row.id + '.payeeConfirmation', '收款方核实资料不完整');
      if (row.applicationId) reference(applications, row.applicationId, row.id + '.applicationId');
      if (version >= 2) checkPayeeSnapshot(row, 'payments');
      checkPaymentSplits(row, purchases);
    }
    for (const share of row.allocations) {
      register(share, 'fund');
      funds.set(share.id, share);
      assert(share.kind === kind && share.sourceId === row.id, share.id + '.sourceId', '与实际资金来源不符');
      checkSlice(share, row);
      if (kind === 'receipt') {
        const sale = reference(sales, share.saleId, share.id + '.saleId');
        assert(!share.splitFromId, share.id + '.splitFromId', '收款分配不能引用实付拆分');
        if (share.customerId) {
          reference(customers, share.customerId, share.id + '.customerId');
          assert(!active(share) || share.customerId === sale.customerId, share.id + '.customerId', '分配时的客户与订单不符');
        }
        assert(!active(share) || !row.customerId || row.customerId === sale.customerId, share.id + '.saleId', '收款单客户与订单不符');
      } else {
        const payeeId = row.payeeId || row.confirmedPayeeId || '';
        if (share.payeeId) assert(share.payeeId === payeeId, share.id, '付款份额与核实的收款方不符');
        checkPaymentLine(share, row.currency, payeeId, tables, share.id, version);
        const binding = purchases.get(share.purchaseId)?.binding;
        if (binding && active(share) && sequence(share.id) < sequence(binding.id) &&
          !share.history.some((event) => event.date >= binding.date)) {
          assert(binding.allocationIds.includes(share.id), share.id, '缺少采购关联时的有效付款记录');
        }
        assert(!share.customerId && Boolean(share.applicationId) === Boolean(share.lineId) &&
          (row.origin !== 'approved' || share.splitFromId || share.applicationId === row.applicationId),
        share.id + '.applicationId', '付款明细关联不完整');
        if (!share.applicationId) continue;
        const app = reference(applications, share.applicationId, share.id + '.applicationId');
        const line = app.lines.find((entry) => entry.id === share.lineId);
        assert(line && app.status === 'approved' && app.currency === row.currency &&
          (app.payeeId === payeeId || (version >= 2 && (!app.payeeId || !payeeId))) &&
          share.type === line.type && share.purchaseId === line.purchaseId &&
          (share.saleId === line.saleId || (!active(share) && !share.saleId && binding?.saleId === line.saleId)), share.id + '.lineId', '与已批准付款明细不符');
        if (!active(share)) continue;
        const key = app.id + '/' + line.id;
        const paid = (paidByLine.get(key) ?? 0n) + share.amountCents;
        assert(paid <= line.amountCents, share.id + '.amountCents', '超过已批准的付款额度');
        paidByLine.set(key, paid);
      }
    }
    checkOverlap(row.allocations.filter(active).flatMap((item) => item.ranges), row.id + '.allocations');
    if (row.origin === 'approved' && !row.voided) {
      assert(sumCents(row.allocations.filter(active), (share) => share.amountCents) === row.amountCents,
        row.id + '.allocations', '与实付金额不符');
    }
  }
  for (const row of collections.values()) {
    const share = reference(funds, row.fundAllocationId, row.id + '.fundAllocationId');
    const receivable = reference(receivables, row.receivableId, row.id + '.receivableId');
    assert(row.kind === share.kind && row.sourceId === share.sourceId && row.saleId === share.saleId &&
      (version >= 4 ? orderRow(receivable, row.receivableLineId) : receivable).saleId === row.saleId && receivable.status === 'confirmed' &&
      (!active(row) || active(share)) && (row.kind !== 'receipt' || row.currency === receivable.currency),
    row.id + '.receivableId', '归集关系与已确认结汇或资金来源不符');
    if (row.kind === 'receipt' && active(row)) {
      const water = reference(receipts, row.sourceId, row.id + '.sourceId');
      const sale = reference(sales, row.saleId, row.id + '.saleId');
      assert(water.customerId && water.customerId === sale.customerId && water.customerId === receivable.customerId,
        row.id + '.receivableId', '有效收款核销的收款单、销售与应收客户不一致，或收款单客户尚未认领');
    }
    checkSlice(row, share);
  }
  const effective = [...collections.values()].filter(active);
  for (const [id, rows] of Map.groupBy(effective, (row) => row.fundAllocationId)) {
    checkOverlap(rows.flatMap((row) => row.ranges), id + '.collections');
  }
  for (const [id, rows] of Map.groupBy(effective.filter((row) => row.kind === 'receipt'), (row) => row.receivableLineId ?? row.receivableId)) {
    const header = receivables.get(rows[0].receivableId);
    assert(sumCents(rows, (row) => row.amountCents) <= effectiveReceivableAmounts(version >= 4 ? orderRow(header, id) : header).amountCents,
      id + '.collections', '有效核销超过调整后的有效应收');
  }
  // Archived IDs are resolvable by historical versions only. They never
  // participate in live collection, application or cash balances above.
  const voids = new Set();
  for (const event of tables.changes.values()) {
    register(event, 'change');
    const before = event.before;
    if (version >= 2) checkPayeeSnapshot(before, event.kind);
    if (event.kind === 'payments' && version >= 2) checkPaymentSplits(before, purchases);
    const original = reference(tables[event.kind], before.id, event.id);
    assert(!before.voided && !voids.has(before.id), event.id, '作废后不能继续更正');
    if (event.linksRetained) assert(event.action === 'correct' && before.allocations?.length === 0 &&
      !event.collections.length, event.id, '保留归属的更正不能重复存入历史份额');
    if (event.action === 'void') {
      assert(original.voided && ['receipts', 'payments', 'taxReceipts'].includes(event.kind), event.id, '作废记录与原资金不符');
      voids.add(before.id);
    }
    if (version >= 4 && event.kind === 'receivables') {
      checkReceivableLines(before, tables, assert);
      checkReceivableAdjustments(before, () => {}, new Set());
      assert(before.status === 'confirmed' && before.lines.every(line => orderRow(original, line.id).saleId === line.saleId),
        event.id, '更正前应收与原单不符');
    } else if (before.rateUnits && before.cnyCents !== undefined) money(before, event.id);
    const archived = new Map();
    for (const share of before.allocations ?? []) {
      register(share, 'fund');
      assert(share.sourceId === before.id && share.kind === (event.kind === 'receipts' ? 'receipt' : 'payment'), share.id, '历史分配来源不符');
      checkSlice(share, before);
      if (share.saleId) reference(sales, share.saleId, share.id);
      if (share.purchaseId) reference(purchases, share.purchaseId, share.id);
      if (share.applicationId) reference(applications, share.applicationId, share.id);
      archived.set(share.id, share);
      funds.set(share.id, share);
    }
    checkOverlap([...archived.values()].filter(active).flatMap((s) => s.ranges), event.id);
    for (const item of event.collections) {
      register(item, 'collection');
      const share = reference(archived, item.fundAllocationId, event.id);
      const header = reference(receivables, item.receivableId, item.id);
      assert(header.status === 'confirmed' && (item.kind !== 'receipt' || header.currency === item.currency) &&
        item.sourceId === before.id && share.saleId === item.saleId && item.kind === share.kind &&
        (version >= 4 ? orderRow(header, item.receivableLineId) : header).saleId === item.saleId, event.id, '历史核销来源不符');
      checkSlice(item, share);
    }
  }
  for (const row of [...receipts.values(), ...payments.values(), ...taxReceipts.values()]) {
    if (row.voided) assert(voids.has(row.id) && !row.allocations?.length, row.id, '作废记录缺失或仍有占用');
  }
  for (const purchase of purchases.values()) {
    const binding = purchase.binding;
    if (!binding) continue;
    for (const id of binding.allocationIds) {
      const share = reference(funds, id, binding.id);
      assert(share.kind === 'payment' && share.type === 'goods' && share.purchaseId === purchase.id &&
        share.saleId === binding.saleId && sequence(id) < sequence(binding.id),
      binding.id, '采购关联记录与原付款份额不符');
    }
  }
  checkSettlements(tables, allRecords, funds);
}
