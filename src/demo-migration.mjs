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
