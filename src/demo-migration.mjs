import { sourceRevision } from './receivable-lines.mjs';

// Called only on a validated v1 JSON bundle. Keep all original attachments,
// settlement sources and cash slices in their original serialized form.
function upgradeRow(kind, row) {
  switch (kind) {
    case 'customers':
      return { ...row, accountName: '', accountNumber: '', bankName: '' };
    case 'applications':
      return { ...row, payeeName: '', nameMissingInV1: true, payeeAccountName: '', paymentMethod: '' };
    case 'payments':
      return { ...row, paymentMethod: '', methodMissingInV1: true, payeeAccountName: '', payeeAccount: '', payeeBank: '' };
    case 'changes':
      return { ...row, before: upgradeRow(row.kind, row.before) };
    default:
      return row;
  }
}

export function upgradeV1ToV2(bundle) {
  const tables = Object.fromEntries(Object.entries(bundle.state.tables).map(([name, rows]) =>
    [name, rows.map((row) => upgradeRow(name, row))]));
  return { ...bundle, schemaVersion: 2, state: { ...bundle.state, tables } };
}

// Only validated old scalar shipments enter this path. Never infer a quantity
// from a contract amount or rebuild a past revision from today's header.
export function upgradeV2ToV3(bundle, originalVersion) {
  const tables = { ...bundle.state.tables };
  const sale = row => ({ ...row, items: row.items.map((item, index) => ({
    ...item, id: row.id + ':item:0:' + (index + 1),
  })) });
  tables.sales = tables.sales.map(sale);
  if (tables.changes) tables.changes = tables.changes.map(event =>
    event.kind === 'sales' ? { ...event, before: sale(event.before) } : event);
  tables.shipments = tables.shipments.map(row => {
    const revision = doc => ({ ...doc, lines: [{
      id: row.id + ':line:0:1', mode: 'amount', saleId: doc.saleId, amountCents: doc.amountCents,
      cnyCents: doc.cnyCents, migratedFrom: originalVersion,
    }] });
    return {
      ...revision(row),
      ...(row.history && { history: row.history.map(event => ({
        ...event, before: revision(event.before), after: revision(event.after),
      })) }),
    };
  });
  return { ...bundle, schemaVersion: 3, state: { ...bundle.state, tables } };
}

// Run only after V3 and its full source history have passed validation.
// Keep old document projections, ledger slices and settlement snapshots intact.
export function upgradeV3ToV4(bundle) {
  const tables = { ...bundle.state.tables };
  const shipments = new Map(tables.shipments.map(row => [row.id, row]));
  const lineId = id => id + ':order:0:1';
  const target = row => ({ ...row, receivableLineId: lineId(row.receivableId) });
  function expand(sources) {
    return sources.flatMap(source => {
      if (source.type === 'sale') return [source];
      const revision = sourceRevision(shipments.get(source.id), source.version);
      if (!revision) throw new Error('旧结汇来源缺少对应出运版本。');
      return revision.lines.filter(line => BigInt(line.amountCents) > 0n).map(line => ({
        ...source, shipmentId: source.id, shipmentLineId: line.id, amountCents: line.amountCents,
      }));
    });
  }
  function receivable(doc) {
    const { saleId, sourceCents, adjustments, adjustedCents, amountCents, cnyCents } = doc;
    const id = lineId(doc.id);
    const basis = sources => ({ id, saleId, sourceType: sources[0].type, sources: expand(sources) });
    return {
      ...doc, lines: [{ ...basis(doc.sources), sourceCents, adjustments, adjustedCents, amountCents, cnyCents }],
      ...(doc.sourceHistory && { sourceHistory: doc.sourceHistory.map(event => ({
        ...event, beforeLines: [basis(event.before)], afterLines: [basis(event.after)],
      })) }),
      ...(doc.postConfirmationAdjustments && { postConfirmationAdjustments: doc.postConfirmationAdjustments.map(entry =>
        ({ ...entry, receivableLineId: id })) }),
    };
  }
  tables.receivables = tables.receivables.map(receivable);
  tables.collections = tables.collections.map(target);
  if (tables.changes) tables.changes = tables.changes.map(event => ({
    ...event, before: event.kind === 'receivables' ? receivable(event.before) : event.before,
    collections: event.collections.map(target),
  }));
  return { ...bundle, schemaVersion: 4, state: { ...bundle.state, tables } };
}
