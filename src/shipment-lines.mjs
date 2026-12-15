import { decimalUnits, roundRatio, sumCents, toAmount, toCnyCents, withinRange } from './money.mjs';

const qty = (value) => decimalUnits(value, 6, '商品数量');
const cents = (value) => decimalUnits(value, 2, '金额', { allowZero: true });
const quantity = (units) => Number(units) / 1_000_000;
const amountOf = (line) => line.amountCents;
const ordered = (lines) => [...lines].sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id));

export const shipmentSales = (doc) => [...new Set(doc.lines.map(line => line.saleId))];
export const saleLines = (doc, saleId) => doc.lines.filter(line => line.saleId === saleId);
export function shipmentShare(doc, saleId) {
  // Old settlement snapshots predate the line schema.
  if (!doc.lines) return doc.saleId === saleId ? doc : null;
  const lines = saleLines(doc, saleId);
  return lines.length ? { amountCents: sumCents(lines, amountOf), cnyCents: sumCents(lines, line => line.cnyCents) } : null;
}

export function sameLines(left, right, ignoreOrder = false) {
  if (!left || !right) return left === right;
  const a = ignoreOrder ? ordered(left) : left;
  const b = ignoreOrder ? ordered(right) : right;
  return a.length === b.length && a.every((line, i) =>
    ['id', 'saleId', 'mode', 'itemId', 'quantityUnits', 'amountCents', 'cnyCents', 'migratedFrom',
      'itemName', 'contractUnits', 'contractCents', 'priorUnits', 'priorCents']
      .every(key => line[key] === b[i][key]));
}

export function publicLines(lines) {
  return lines.map(({ id, saleId, mode, itemId, itemName, quantityUnits, amountCents, cnyCents }) => ({
    id, saleId, mode, amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
    ...(itemId && { itemId, itemName, quantity: quantity(quantityUnits) }),
  }));
}

// Assign the difference between rounded cumulative amounts in stable identity
// order. A visual reorder can never move a cent between orders.
export function translatedLines(lines, rateUnits) {
  let total = 0n;
  const shares = new Map();
  for (const line of ordered(lines)) {
    const start = total;
    total += line.amountCents;
    shares.set(line.id, toCnyCents(total, rateUnits) - toCnyCents(start, rateUnits));
  }
  return lines.map(line => ({ ...line, cnyCents: shares.get(line.id) }));
}

function balance(sale, shipments, exceptId) {
  const items = new Map(sale.items.map(item => [item.id, {
    name: item.name, units: qty(item.quantity), value: cents(item.amount), used: 0n, shipped: 0n,
  }]));
  const totals = new Map();
  let mode;
  for (const doc of shipments.values()) {
    if (doc.status === 'voided' || doc.id === exceptId) continue;
    for (const line of saleLines(doc, sale.id)) {
      if (mode && mode !== line.mode) throw new Error('同一订单不能混用出运登记方式。');
      mode = line.mode;
      totals.set(doc.currency, (totals.get(doc.currency) ?? 0n) + line.amountCents);
      if (mode === 'quantity') {
        const item = items.get(line.itemId);
        if (!item) throw new Error('出运引用的商品明细不存在。');
        item.used += line.quantityUnits;
        item.shipped += line.amountCents;
        if (item.used > item.units || item.shipped > item.value) throw new Error('出运超过商品数量或金额。');
      }
    }
  }
  const shipped = totals.get(sale.currency) ?? 0n;
  const remaining = cents(sale.amount) - shipped;
  const foreign = [...totals.keys()].some(code => code !== sale.currency);
  return { mode, items, totals, shipped, remaining, foreign, requiresReview: foreign || remaining < 0n };
}

export function shipmentProgress(sale, shipments, exceptId) {
  const b = balance(sale, shipments, exceptId);
  return {
    currency: sale.currency, mode: b.mode, requiresReview: b.requiresReview,
    shippedAmount: toAmount(b.shipped), remainingAmount: b.foreign ? null : toAmount(b.remaining),
    totals: [...b.totals].map(([currency, value]) => ({ currency, amount: toAmount(value) })),
    items: [...b.items].map(([id, item]) => ({
      id, shippedQuantity: b.mode === 'amount' ? null : quantity(item.used),
      remainingQuantity: b.mode === 'amount' ? null : quantity(item.units - item.used),
    })),
  };
}

export function checkSaleCapacity(previous, next, shipments) {
  const b = balance(previous, shipments);
  if (!b.mode) return;
  if (previous.currency !== next.currency) throw new Error('订单已有出运，不能直接更换合同币种。');
  if (previous.amount !== next.amount && cents(next.amount) < b.shipped) throw new Error('合同金额不能低于已出运金额。');
  for (const old of previous.items) {
    const current = next.items.find(item => item.id === old.id);
    if (b.items.get(old.id).used && (!current || current.quantity !== old.quantity || current.amount !== old.amount)) {
      throw new Error('商品已有出运，请先更正出运再变更数量、金额或删除明细。');
    }
  }
}

function lineValue(input, b, old) {
  if (b.mode && b.mode !== input.mode) throw new Error('同一订单有有效出运，请沿用原登记方式。');
  b.mode = input.mode;
  if (input.mode === 'amount') {
    if (input.quantity != null || input.itemId) throw new Error('请按金额或数量选择一种出运方式。');
    return { amountCents: decimalUnits(input.amount, 2, '出运金额') };
  }
  const item = b.items.get(input.itemId);
  if (input.mode !== 'quantity' || !item) throw new Error('请选择本订单有效的出运商品明细。');
  const quantityUnits = qty(input.quantity);
  const end = item.used + quantityUnits;
  if (end > item.units) throw new Error('本次出运数量超过商品剩余数量。');
  // Preserve a previously saved batch (including its cent residual) on re-entry.
  const unchanged = old?.itemId === input.itemId && old.quantityUnits === quantityUnits;
  const basis = unchanged ? old : { itemName: item.name, contractUnits: item.units, contractCents: item.value,
    priorUnits: item.used, priorCents: item.shipped };
  const { itemName, contractUnits, contractCents, priorUnits, priorCents } = basis;
  const amountCents = roundRatio(contractCents * (priorUnits + quantityUnits), contractUnits) - priorCents;
  if (amountCents < 0n || (input.amount != null && cents(input.amount) !== amountCents)) {
    throw new Error('数量出运的货值由商品明细计算，请核对数量或按金额登记。');
  }
  item.used = end;
  item.shipped += amountCents;
  return { itemId: input.itemId, quantityUnits, amountCents, itemName, contractUnits, contractCents, priorUnits, priorCents };
}

export function buildShipmentLines(inputs, { readSale, shipments, currency, rateUnits, previous, id }) {
  if (!Array.isArray(inputs) || !inputs.length) throw new Error('请至少添加一条出运来源。');
  const balances = new Map();
  const usedIds = new Set();
  let customerId;
  // Keep retained quantities first so new or changed slices absorb the
  // remainder even if inserted ahead of an existing line in the editor.
  const entries = Array.from(inputs, (input, index) => {
    const old = previous?.lines.find(line => line.id === input?.id);
    const retained = old?.mode === 'quantity' && old.itemId === input?.itemId && old.quantityUnits === qty(input.quantity);
    return { input, index, old, retained };
  });
  const lines = [];
  for (const { input, index, old } of entries.sort((a, b) => Number(b.retained) - Number(a.retained))) {
    if (!input || typeof input !== 'object') throw new Error('请核对出运来源。');
    const sale = readSale(input.saleId);
    customerId ??= sale.customerId;
    if (sale.customerId !== customerId) throw new Error('合并出运必须属于同一客户。');
    if (input.id != null && (!old || usedIds.has(input.id))) throw new Error('出运来源行不属于本单或已重复。');
    const lineId = old?.id ?? id + ':line:' + ((previous?.version ?? 0) + 1) + ':' + (index + 1);
    usedIds.add(lineId);
    if (!balances.has(sale.id)) balances.set(sale.id, balance(sale, shipments, previous?.id));
    const b = balances.get(sale.id);
    const value = lineValue(input, b, old);
    const legacy = old?.migratedFrom && inputs.length === 1 && sale.id === old.saleId &&
      currency === previous.currency && input.mode === 'amount' && value.amountCents === old.amountCents;
    if (!legacy) {
      if (sale.currency !== currency) throw new Error('出运币种须与所有销售订单的币种一致。');
      if (b.requiresReview) throw new Error('订单有跨币或超额的历史出运，请先核对。');
      if (value.amountCents > b.remaining) throw new Error('本次出运金额超过合同剩余金额。');
    }
    b.remaining -= value.amountCents;
    lines[index] = { id: lineId, saleId: sale.id, mode: input.mode, ...value, ...(legacy && { migratedFrom: old.migratedFrom }) };
  }
  const amountCents = withinRange(sumCents(lines, amountOf), '出运合计超出范围。');
  if (!amountCents) throw new Error('出运金额须大于零，请合并登记数量。');
  return { lines: translatedLines(lines, rateUnits), customerId, saleId: balances.size === 1 ? lines[0].saleId : '',
    amountCents, cnyCents: toCnyCents(amountCents, rateUnits) };
}

// Validate every stored revision as well as the active portfolio. Historical
// amounts are compared as stored; only live sources consume capacity.
export function checkShipmentLines({ sales, shipments, changes }, assert) {
  const versions = [...sales.values(), ...[...changes.values()].filter(e => e.kind === 'sales').map(e => e.before)];
  for (const sale of versions) {
    const ids = new Set();
    for (const item of sale.items) {
      assert(item.id.startsWith(sale.id + ':item:') && !ids.has(item.id), sale.id, '商品明细身份无效或重复');
      ids.add(item.id);
    }
  }
  for (const doc of shipments.values()) {
    const path = doc.id + '.lines';
    const seen = new Set();
    let previous;
    for (const row of [...(doc.history ?? []).flatMap(event => [event.before, event.after]), doc]) {
      const lines = row.lines;
      const ids = new Set();
      const orders = shipmentSales(row);
      assert(lines.length && row.saleId === (orders.length === 1 ? orders[0] : '') &&
        sumCents(lines, amountOf) === row.amountCents && sameLines(lines, translatedLines(lines, row.rateUnits)),
      path, '出运来源与表头订单、货值或折算份额不符');
      for (const line of lines) {
        const old = previous?.lines.find(entry => entry.id === line.id);
        const sale = sales.get(line.saleId);
        assert(sale && !ids.has(line.id) && (old || !seen.has(line.id)) &&
          (old || line.id.startsWith(doc.id + ':line:' + (row.version ?? 1) + ':') ||
            (line.migratedFrom && line.id === doc.id + ':line:0:1')), path, '出运来源身份重复、已失效或销售不存在');
        ids.add(line.id);
        seen.add(line.id);
        if (line.migratedFrom) {
          assert(lines.length === 1 && line.id === doc.id + ':line:0:1' && line.mode === 'amount' &&
            (!previous || old?.migratedFrom === line.migratedFrom), path, '原版单销售出运来源不符');
        }
        if (line.mode === 'amount') {
          assert(!line.quantityUnits && !line.itemId && !line.itemName && line.contractUnits === undefined &&
            line.contractCents === undefined && line.priorUnits === undefined && line.priorCents === undefined &&
            line.amountCents > 0n, path, '金额出运不能同时记录数量');
        } else {
          const { itemName, contractUnits, contractCents, priorUnits, priorCents, quantityUnits } = line;
          assert(quantityUnits && itemName && line.itemId?.startsWith(sale.id + ':item:') && contractUnits &&
            contractCents !== undefined && priorUnits !== undefined && priorCents !== undefined &&
            priorUnits + quantityUnits <= contractUnits &&
            roundRatio(contractCents * (priorUnits + quantityUnits), contractUnits) === line.amountCents + priorCents,
          path, '数量出运与原商品、数量或货值不符');
          if (row === doc && doc.status !== 'voided') {
            const item = sale.items.find(it => it.id === line.itemId);
            assert(item && qty(item.quantity) === contractUnits && cents(item.amount) === contractCents,
              path, '出运商品与销售明细不一致');
          }
        }
        if (row === doc && doc.status !== 'voided') {
          assert(sale.customerId === row.customerId && (line.migratedFrom || sale.currency === row.currency),
            path, '出运与销售客户或币种不一致');
        }
      }
      previous = row;
    }
  }
  for (const sale of sales.values()) {
    const b = balance(sale, shipments);
    if (b.requiresReview) {
      assert([...shipments.values()].every(doc => doc.status === 'voided' ||
        saleLines(doc, sale.id).every(line => line.migratedFrom)), sale.id, '出运存在未核对的跨币或超额来源');
    }
    for (const item of b.items.values()) {
      assert(item.used < item.units || item.shipped === item.value, sale.id, '已出完商品的累计货值与合同不符');
    }
  }
}
