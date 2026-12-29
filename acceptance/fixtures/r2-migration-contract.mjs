import assert from 'node:assert/strict';

// V3/V4 add stable IDs and source/receivable rows. Every old value remains.
// Permit additions only on affected objects and their archived references;
// cash, allocations, settlements and order revision values remain exact.
export function preserve(actual, expected, path) {
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), path);
    assert.equal(actual.length, expected.length, path + ' record count');
    expected.forEach((value, i) => preserve(actual[i], value, path + '[' + i + ']'));
  } else if (expected !== null && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', path);
    for (const [key, value] of Object.entries(expected)) {
      assert.ok(Object.hasOwn(actual, key), path + '.' + key + ' was lost');
      preserve(actual[key], value, path + '.' + key);
    }
  } else assert.deepEqual(actual, expected, path);
}
export function assertV2FactsPreserved(actual, expected) {
  assert.ok(Number.isSafeInteger(actual.nextId) && actual.nextId >= expected.nextId);
  assert.deepEqual(Object.keys(actual.tables).sort(), Object.keys(expected.tables).sort());
  for (const [key, oldRows] of Object.entries(expected.tables)) {
    if (['sales', 'shipments', 'receivables', 'collections'].includes(key)) preserve(actual.tables[key], oldRows, key);
    else if (key === 'changes') {
      assert.equal(actual.tables[key].length, oldRows.length);
      oldRows.forEach((old, i) => {
        const now = actual.tables[key][i];
        const { before, collections, ...rest } = old;
        const { before: newBefore, collections: newCollections, ...newRest } = now;
        assert.deepEqual(newRest, rest);
        if (old.kind === 'sales' || old.kind === 'receivables') preserve(newBefore, before, 'changes[' + i + '].before');
        else assert.deepEqual(newBefore, before);
        preserve(newCollections, collections, 'changes[' + i + '].collections');
      });
    } else assert.deepEqual(actual.tables[key], oldRows, key + ': old facts must be unchanged');
  }
}

export function expectedV2(state) {
  const copy = structuredClone(state);
  for (const row of copy.tables.customers) Object.assign(row, { accountName: '', accountNumber: '', bankName: '' });
  for (const row of copy.tables.applications) Object.assign(row, {
    payeeName: '', nameMissingInV1: true, payeeAccountName: '', paymentMethod: '',
  });
  for (const row of copy.tables.payments) Object.assign(row, {
    payeeAccountName: '', payeeBank: '', payeeAccount: '', paymentMethod: '', methodMissingInV1: true,
  });
  return copy;
}
