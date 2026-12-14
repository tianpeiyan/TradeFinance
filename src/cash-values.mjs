import {
  checkedDate, clean, decimalUnits, exchangeRate, rateScale, requiredText,
  sumCents, toAmount, toCnyCents, withinRange,
} from './money.mjs';
import { copyBusinessData } from './copy-business-data.mjs';

export const copyAttachments = (record) => copyBusinessData(Array.from(record.attachments ?? []));
export const rateNumber = (units) => Number(units) / Number(rateScale);
// Keep the original bank text on the voucher. Only comparison keys are folded.
export const bankText = (value) => normalizeBankText(value) ? String(value) : '';
export const normalizeBankText = (value) => String(value ?? '').normalize('NFKC')
  .replace(/^[\s\p{White_Space}]+|[\s\p{White_Space}]+$/gu, '').toUpperCase();
export const normalizeAccount = (value) => normalizeBankText(value).replace(/[\s\p{White_Space}]/gu, '');
export const bankReferenceOf = (row) => row.bankReference ?? (row.origin === 'approved' ? row.reference : '');
export const fundIdentity = (row) => ({ id: row.id, number: row.number || row.id, bankReference: bankReferenceOf(row) || '' });
export function fundLabel(row) {
  const { number, bankReference } = fundIdentity(row);
  const label = { receipt: '收款单号', actual: '付款单号', tax: '退税单号' }[row.id?.split('-')[0]] ?? '单据号';
  return label + ' ' + number + (bankReference ? ' · 银行流水号 ' + bankReference : '');
}
export const completeBankId = (row) => Boolean(normalizeAccount(row.account) && normalizeBankText(bankReferenceOf(row)));

export function bankMatch(first, second) {
  const a = normalizeAccount(first.account);
  const b = normalizeAccount(second.account);
  const x = normalizeBankText(bankReferenceOf(first));
  const y = normalizeBankText(bankReferenceOf(second));
  if ((a && b && a !== b) || (x && y && x !== y)) return '';
  if (a && b && x && y) return 'same';
  if ((x && y) || (first.date === second.date && first.currency === second.currency &&
      first.amountCents === second.amountCents)) return 'possible';
  return '';
}

export function reviewedAll(reviewed, ids) {
  return Array.isArray(reviewed) && reviewed.length === ids.length && ids.every((id) => reviewed.includes(id));
}

export function fundingRow(fieldPath, label, apply) {
  try {
    return apply();
  } catch (cause) {
    throw Object.assign(new Error(label + '：' + cause.message, { cause }), { fieldPath: cause.fieldPath ?? fieldPath });
  }
}

export function fundingRows(items, fieldPath, label, apply) {
  if (!Array.isArray(items)) throw Object.assign(new Error('请核对' + label + '明细。'), { fieldPath });
  return Array.from(items, (item, index) => {
    const path = [...fieldPath, index];
    return fundingRow(path, label + '第 ' + (index + 1) + ' 项', () => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('请填写明细。');
      return apply(item, path);
    });
  });
}

export function fundingSubmission(rows) {
  return rows.length ? JSON.stringify(rows, (_key, value) => typeof value === 'bigint' ? value.toString() : value) : '';
}

export function bankNumber(input, label) {
  if (!normalizeBankText(input)) throw new Error('请填写' + label + '。');
  return String(input);
}

export function cashNumber(input, records, label, key = (value) => value.toUpperCase()) {
  const number = requiredText(input, '请填写' + label + '。');
  const match = [...records].find((record) => key(record.number) === key(number));
  if (match) {
    throw Object.assign(new Error(label + '已存在。请核对已有记录 ' + match.number + '。'), { existingNumberId: match.id });
  }
  return number;
}

export function cashFields(input, amountLabel, dateLabel, defaultCurrency = 'CNY') {
  const currency = input.currency ?? defaultCurrency;
  const rateUnits = exchangeRate(currency, input.rate);
  const amountCents = decimalUnits(input.amount, 2, amountLabel);
  const cnyCents = withinRange(toCnyCents(amountCents, rateUnits), '资金折算金额超出可录入范围。');
  return {
    date: checkedDate(input.date, dateLabel), currency, rateUnits, amountCents, cnyCents,
    attachments: copyAttachments(input),
  };
}

export function feeFields(input, rateUnits) {
  const feeCents = clean(input) ? decimalUnits(input, 2, '手续费', { allowZero: true }) : 0n;
  return { feeCents, feeCnyCents: toCnyCents(feeCents, rateUnits) };
}

export function moneyFields({ amountCents, cnyCents, currency, rateUnits }) {
  return { amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents), currency, rate: rateNumber(rateUnits) };
}

export function dateRange({ from, to } = {}) {
  const start = clean(from) ? checkedDate(from, '资金起始日期') : '';
  const end = clean(to) ? checkedDate(to, '资金截止日期') : '';
  if (start && end && start > end) throw new Error('资金截止日期不能早于起始日期。');
  return (record) => (!start || record.date >= start) && (!end || record.date <= end);
}

export const active = (item) => item.status === 'active';

export function cashBalance(source, shares) {
  return {
    amountCents: source.amountCents - sumCents(shares, (share) => share.amountCents),
    cnyCents: source.cnyCents - sumCents(shares, (share) => share.cnyCents),
  };
}

function* freeRanges(source, shares) {
  const taken = shares.flatMap((share) => share.ranges).sort((a, b) => a.start < b.start ? -1 : 1);
  for (const { start, end } of source.ranges ?? [{ start: 0n, end: source.amountCents }]) {
    let cursor = start;
    for (const range of taken) {
      if (range.end <= cursor) continue;
      if (range.start >= end) break;
      if (range.start > cursor) yield { start: cursor, end: range.start };
      cursor = range.end;
    }
    if (cursor < end) yield { start: cursor, end };
  }
}

// Split along the original cash record's cent positions. Each slice takes the
// difference of two cumulatively rounded amounts. Reversing a slice releases
// those positions without revaluing any surviving allocation or collection.
export function cashSlice(source, shares, amountCents) {
  const { currency, rateUnits } = source;
  const ranges = [];
  let remaining = amountCents;
  let cnyCents = 0n;
  for (const range of freeRanges(source, shares)) {
    const length = range.end - range.start;
    const used = length < remaining ? length : remaining;
    const end = range.start + used;
    ranges.push({ start: range.start, end });
    cnyCents += toCnyCents(end, rateUnits) - toCnyCents(range.start, rateUnits);
    remaining -= used;
    if (remaining === 0n) break;
  }
  if (remaining !== 0n) throw new Error('分配金额超过来源余额。');
  return { amountCents, cnyCents, currency, rateUnits, ranges };
}

export function activity(getRole, reason) {
  return { reason, role: getRole(), date: new Date().toISOString() };
}
