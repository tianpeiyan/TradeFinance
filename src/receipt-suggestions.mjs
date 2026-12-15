import { decimalUnits, sumCents, toAmount } from './money.mjs';

export function optionalCents(value) {
  return value ? decimalUnits(value, 2, '金额', { allowZero: true }) : 0n;
}

// Persisted usage is already deducted from the live balance. Subtract only
// other pending entries in the same pool, even for repeated clicks on a row.
function remaining(balance, items, current) {
  const cents = optionalCents(balance) - sumCents(items, (item) => item === current ? 0n : optionalCents(item.amount));
  return cents > 0n ? cents : 0n;
}

export function allocationSuggestion(available, rows, row) {
  return toAmount(remaining(available, rows, row));
}

export function collectionSuggestion(outstanding, rows, row, entry) {
  const sameTarget = rows.flatMap((item) => item.collections).filter((item) => item.receivableId === entry.receivableId && item.receivableLineId === entry.receivableLineId);
  const source = remaining(row.amount, row.collections, entry);
  const target = remaining(outstanding, sameTarget, entry);
  return toAmount(source < target ? source : target);
}
