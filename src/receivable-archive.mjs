import { decimalUnits, rateScale, sumCents, toCnyCents } from './money.mjs';
import { currentSource, sourceProjection, sourceRevision } from './receivable-lines.mjs';

function sameEntries(a, b) {
  return a.length === b.length && a.every((row, i) =>
    Object.keys(row).length === Object.keys(b[i]).length && Object.keys(row).every(k => row[k] === b[i][k]));
}

function sameBases(a, b) {
  return a.length === b.length && a.every((row, i) => row.id === b[i].id && row.saleId === b[i].saleId &&
    sameEntries(row.sources, b[i].sources));
}

// V4 stores the exact source lines as well as a backwards-compatible summary.
// Reconcile both independently of the order in which collections were made.
export function checkReceivableLines(doc, tables, assert) {
  const check = (ok, message) => assert(ok, doc.id, message);
  const owners = new Map();
  const confirmed = doc.status === 'confirmed';
  function checkBasis(lines, sources, live = false) {
    const seen = new Set();
    check(lines.length && new Set(lines.map(row => row.saleId)).size === lines.length, '结汇订单行为空或重复');
    for (const row of lines) {
      const sale = tables.sales.get(row.saleId);
      check(sale && (!live || sale.customerId === doc.customerId), '结汇来源与销售客户不一致');

      const [parent, kind, created, ordinal, extra] = row.id.split(':');
      check(parent === doc.id && kind === 'order' && extra === undefined && /^(0|[1-9]\d*)$/.test(created) &&
        Number(created) <= (doc.version ?? 1) && /^[1-9]\d*$/.test(ordinal) && (created !== '0' || ordinal === '1') &&
        (!owners.has(row.id) || owners.get(row.id) === row.saleId),
        '结汇订单行身份与销售归属不符');
      owners.set(row.id, row.saleId);
      check(row.sources.length && (row.sourceType === 'shipment' || (lines.length === 1 && row.sources.length === 1)),
        '结汇来源不完整或混合了整合同与出运');
      for (const source of row.sources) {
        check(source.type === row.sourceType && source.currency === sources[0]?.currency, '结汇来源类型或币种不符');
        if (source.type === 'sale') {
          check(source.id === row.saleId && !source.shipmentId && !source.shipmentLineId, '整合同来源与销售不符');
          continue;
        }
        const docShip = tables.shipments.get(source.shipmentId);
        const ship = docShip && sourceRevision(docShip, source.version);
        const line = ship?.lines.find(item => item.id === source.shipmentLineId);
        check(line && source.id === docShip.id && ship.status !== 'voided' && line.saleId === row.saleId &&
          line.amountCents === source.amountCents && ship.customerId === doc.customerId && ship.number === source.number &&
          ship.currency === source.currency && ship.date === source.date && ship.rateUnits === decimalUnits(source.rate, 6, '汇率') &&
          (!live || !confirmed || currentSource(docShip, source)), '结汇来源与出运历史或当前确认行不符');
        if (live && docShip.status !== 'voided' && lines.length > 1 && line.migratedFrom) check(sale.currency === source.currency, '合并结汇的销售币种不一致');
        check(!seen.has(line.id), '同一来源行不能重复确认');
        seen.add(line.id);
      }
    }
    check(sameEntries(sourceProjection(lines), sources), '结汇来源与出运明细不一致');
  }

  let previous;
  for (const event of doc.sourceHistory ?? []) {
    check(event.role === 'owner' || event.role === doc.createdBy, '无权复核结汇来源');
    if (previous) check(sameBases(previous, event.beforeLines), '结汇来源历史前后不连续');
    for (const side of ['before', 'after']) {
      const sources = event[side];
      checkBasis(event[side + 'Lines'], sources, false);
      const review = event.currencyReview?.[side];
      if (review) {
        const lines = event[side + 'Lines'];
        let expected = toCnyCents(review.amountCents, review.rateUnits);
        if (review.orders) {
          check(review.orders.length === lines.length &&
            sameEntries(review.orders.flatMap(row => row.adjustments), review.adjustments), '换币核对调整归属不符');
          expected = sumCents(lines.map((line, i) => {
            const row = review.orders[i];
            const amount = sumCents(line.sources, s => s.amountCents) + sumCents(row.adjustments, a => a.amountCents);
            check(row.id === line.id && amount >= 0n, '换币核对订单或金额不符');
            return amount;
          }), amount => toCnyCents(amount, review.rateUnits));
        } else check(lines.length === 1 && lines[0].id === doc.id + ':order:0:1', '换币核对缺少订单归属');
        check(sources.every(item => item.currency === review.currency) &&
          (review.currency !== 'CNY' || review.rateUnits === rateScale) &&
          review.adjustments.every(item => item.amountCents !== 0n) &&
          sumCents(sources, item => item.amountCents) + sumCents(review.adjustments, item => item.amountCents) === review.amountCents &&
          expected === review.cnyCents, '换币核对金额与来源或调整不符');
      }
    }
    previous = event.afterLines;
  }
  if (previous) check(sameBases(previous, doc.lines), '当前结汇来源与复核历史不符');
  if (confirmed) check(doc.shipmentIds.every(id => tables.shipments.get(id)?.status !== 'voided'), '确认应收引用了已作废的出运');
  checkBasis(doc.lines, doc.sources, true);
  const ids = doc.sources.filter(source => source.type === 'shipment').map(source => source.id);
  check(doc.saleId === (doc.lines.length > 1 ? '' : doc.lines[0].saleId) && doc.sourceType === doc.lines[0].sourceType &&
    doc.currency === doc.sources[0].currency && ids.length === doc.shipmentIds.length && ids.every((id, i) => id === doc.shipmentIds[i]) &&
    (doc.currency !== 'CNY' || doc.rateUnits === rateScale), '结汇表头与订单行不符');
  for (const row of doc.lines) {
    check(sumCents(row.sources, source => source.amountCents) === row.sourceCents &&
      row.adjustments.every(item => item.amountCents !== 0n) &&
      sumCents(row.adjustments, item => item.amountCents) === row.adjustedCents &&
      row.sourceCents + row.adjustedCents === row.amountCents &&
      toCnyCents(row.amountCents, doc.rateUnits) === row.cnyCents, '应收订单行与来源、调整或汇率不符');
  }
  check(['amountCents', 'adjustedCents', 'sourceCents', 'cnyCents'].every(key =>
    doc[key] === sumCents(doc.lines, row => row[key])) &&
    sameEntries(doc.lines.flatMap(row => row.adjustments), doc.adjustments), '结汇表头与订单行金额不符');
  check(confirmed ? doc.confirmedBy === 'owner' && doc.confirmedAt : !doc.confirmedBy && !doc.confirmedAt,
    '与结汇确认状态或确认人不符');
}
