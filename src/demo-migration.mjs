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
