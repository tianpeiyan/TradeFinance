import assert from 'node:assert/strict';

// V3 may add stable IDs and source rows, but must preserve every old value.
// Allow new metadata only on sales/shipment representations and old sales snapshots;
// all other tables (cash, allocations, settlements, revisions, etc.) compare exactly.
function preserve(actual, expected, path) {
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
    if (key === 'sales' || key === 'shipments') preserve(actual.tables[key], oldRows, key);
    else if (key === 'changes') {
      assert.equal(actual.tables[key].length, oldRows.length);
      oldRows.forEach((old, i) => {
        const now = actual.tables[key][i];
        if (old.kind === 'sales') {
          const { before, ...rest } = old;
          const { before: newBefore, ...newRest } = now;
          assert.deepEqual(newRest, rest);
          preserve(newBefore, before, 'changes[' + i + '].before');
        } else assert.deepEqual(now, old);
      });
    } else assert.deepEqual(actual.tables[key], oldRows, key + ': old facts must be unchanged');
  }
}
