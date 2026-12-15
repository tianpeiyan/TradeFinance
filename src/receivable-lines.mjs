import { sumCents } from './money.mjs';

// Keep the document ID for links. Monetary reads use the selected order's
// original figures and only its own subsequent adjustments.
export function orderRow(doc, id) {
  const line = id === undefined && doc.lines.length === 1 ? doc.lines[0] : doc.lines.find(row => row.id === id);
  if (!line) throw new Error('请选择本结汇单中对应的订单明细。');
  return {
    ...doc, ...line, id: doc.id, lines: undefined, receivableLineId: line.id,
    postConfirmationAdjustments: doc.postConfirmationAdjustments?.filter(row => row.receivableLineId === line.id),
  };
}

export function orderRows(doc, saleId) {
  return doc.lines.filter(row => !saleId || row.saleId === saleId).map(row => orderRow(doc, row.id));
}

export function overlaps(left, right) {
  return left.lines.some(a => right.lines.some(b => a.saleId === b.saleId &&
    (a.sourceType === 'sale' || b.sourceType === 'sale' ||
      a.sources.some(source => b.sources.some(other => source.shipmentLineId === other.shipmentLineId)))));
}

export function sourceProjection(lines) {
  const sources = lines.flatMap(line => line.sources);
  return [...Map.groupBy(sources, source => source.id).values()].map(group => {
    const { id, type, number, currency, date, rate, version } = group[0];
    return { id, type, number, currency, date, rate, ...(version && { version }),
      amountCents: sumCents(group, source => source.amountCents) };
  });
}

export function sourceRevision(doc, version) {
  return [doc, ...(doc.history ?? []).map(event => event.before)]
    .find(row => (row.sourceVersion ?? 1) === (version ?? 1));
}

// The shipment's translated share can move by one cent with the other
// rows. AR uses its own rate, never that residual. Check all intervening
// revisions, so even a change followed by a rollback invalidates a preview.
export function sameBasis(before, after, id) {
  const a = before.lines.find(line => line.id === id);
  const b = after.lines.find(line => line.id === id);
  return a && b && ['number', 'date', 'customerId', 'currency', 'rateUnits'].every(k => before[k] === after[k]) &&
    ['saleId', 'mode', 'itemId', 'quantityUnits', 'amountCents', 'contractUnits', 'contractCents',
      'priorUnits', 'priorCents', 'itemName'].every(k => a[k] === b[k]);
}

export function lineVersion(doc, id) {
  return (doc.history ?? []).findLast(({ before, after }) => !sameBasis(before, after, id))?.after.sourceVersion ?? 1;
}

export function currentSource(doc, source) {
  return doc.status !== 'voided' && lineVersion(doc, source.shipmentLineId) <= (source.version ?? 1);
}
