export const currencies = Object.freeze(['CNY', 'USD', 'EUR', 'HKD', 'GBP']);

export const rateScale = 1_000_000n;
// Preserve the smallest accepted decimal unit when converting stored values for display.
export const safeLimit = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 2));
const todayFormat = new Intl.DateTimeFormat('sv-SE');
export const today = () => todayFormat.format(new Date());
export const clean = (value) => String(value ?? '').trim();

export function requiredText(value, message) {
  const result = clean(value);
  if (!result) throw new Error(message);
  return result;
}

export function decimalUnits(value, decimals, label, { allowZero = false } = {}) {
  const input = clean(value);
  if (!input) throw new Error('请填写' + label + '。');
  const parts = /^(\d*)(?:\.(\d+))?$/.exec(input);
  if (!parts || (parts[2]?.length ?? 0) > decimals) {
    throw new Error(label + (allowZero ? '必须为非负数' : '必须大于 0') + '，最多 ' + decimals + ' 位小数。');
  }
  const units = BigInt(parts[1] + (parts[2] ?? '').padEnd(decimals, '0'));
  if ((!allowZero && units === 0n) || units > safeLimit) throw new Error(label + '超出可录入范围。');
  return units;
}

export const toAmount = (cents) => Number(cents) / 100;
export const roundRatio = (numerator, denominator) => (numerator + denominator / 2n) / denominator;
export const sumCents = (items, cents) => items.reduce((sum, item) => sum + cents(item), 0n);
export const toCnyCents = (cents, rateUnits) => roundRatio(cents * rateUnits, rateScale);

export function withinRange(cents, message) {
  if (cents > safeLimit) throw new Error(message);
  return cents;
}

export function exchangeRate(currency, input) {
  if (!currencies.includes(currency)) throw new Error('请选择支持的币种。');
  const units = decimalUnits(input ?? (currency === 'CNY' ? 1 : ''), 6, '人民币汇率');
  if (currency === 'CNY' && units !== rateScale) throw new Error('人民币汇率应为 1。');
  return units;
}

export function checkedDate(input, label) {
  const date = clean(input);
  const timestamp = Date.parse(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== date) throw new Error('请填写有效的' + label + '。');
  return date;
}
