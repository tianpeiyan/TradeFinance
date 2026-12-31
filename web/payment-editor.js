import { showFieldError } from '../src/form-validation.mjs';
import { currencies, today } from '../src/money.mjs';
import { methods, natures, titles } from './payment-details.js';
import { bindPayee, payeeFields, payeePayload } from './payment-payee.js';
import { fixed, format } from './sale-editor.js';
import { escape, required } from './ui.js';

const editors = new WeakMap();
const choices = labels => Object.entries(labels).map(([value, text]) => `<option value="${value}">${text}</option>`).join('');
const supplier = p => [p.current_supplier_name, p.supplier_code].join(' · ');
const contract = p => [p.number, supplier(p), p.currency, p.sale_number || '暂未关联销售'].join(' · ');

async function candidates(read, access) {
  const filter = { query: '', status: 'approved' };
  const [orders, contracts] = await Promise.all([
    access.includes('sale.read') && read('purchases/sales', filter),
    access.includes('purchase.read') && access.includes('purchase.amount') && read('purchases/search', filter),
  ]);
  return {
    sales: orders.rows || [],
    purchases: (contracts.rows || []).filter(p => p.amount != null && p.supplier_id && (!p.linked || p.sale_id)),
  };
}

function fields(canSearch) {
  return `<div class="full-width" data-lines></div>
    <div class="full-width sale-section">
      <button class="button secondary" type="button" data-append>添加付款明细</button>
      <strong aria-live="polite" data-total></strong>
    </div>
    <label>${required('申请币种')}<select name="currency" required>${currencies.map(c => '<option>' + c + '</option>').join('')}</select></label>
    <label>${required('对人民币汇率')}<input name="rate" required type="number" inputmode="decimal" min="0.000001" step="0.000001"></label>
    <p class="muted full-width" data-conversion aria-live="polite"></p>
    <p class="full-width impact" data-currency-change hidden></p>
    <label>${required('申请日期')}<input name="date" type="date" required></label>
    <label>应付日期<input name="due_date" type="date"></label>
    <label>${required('用途')}<input name="purpose" required placeholder="如定金、尾款、运费" maxlength="128"></label>
    <label>${required('计划付款方式')}<select name="method" required>${choices(methods)}</select></label>
    ${payeeFields(canSearch)}
    <label class="full-width">备注<input name="notes" maxlength="128"></label>
    <p class="muted full-width">申请号自动生成。保存后可上传申请附件，再提交审批。</p>`;
}

function lineFields(container, sale, purchase, { sales, purchases }, entry = {}) {
  const node = document.createElement('div');
  node.className = 'payment-line';
  if (entry.id) node.dataset.id = entry.id;
  const contracts = purchases.filter(p => (!sale || p.sale_id === sale.id) && (!purchase || p.id === purchase.id));
  const orders = sales.filter(s => !sale || s.id === sale.id);
  const kinds = {};
  if (contracts.length) kinds.goods = natures.goods;
  if (orders.length && !purchase) kinds.direct = natures.direct;
  if (!sale && !purchase) kinds.indirect = natures.indirect;
  node.innerHTML = `<label>${required('付款类型')}<select name="nature" required>
      <option value="">请选择</option>${choices(kinds)}</select></label>
    <label data-source><span></span><select name="target"></select></label>
    <label>${required('申请金额')}<input name="line_amount" required min="0.01" step="0.01" type="number" inputmode="decimal"></label>
    <button type="button" class="button quiet" data-remove>移除</button>
    <p class="muted full-width" data-basis></p>
    <details class="full-width" ${entry.notes ? 'open' : ''}><summary>明细说明</summary>
      <label>本行说明<input name="line_notes" maxlength="128"></label></details>`;
  container.append(node);
  const nature = node.querySelector('[name=nature]');
  const target = node.querySelector('[name=target]');
  const notes = node.querySelector('[name=line_notes]');
  const amount = node.querySelector('[name=line_amount]');
  const label = node.querySelector('[data-source]');
  const hint = node.querySelector('[data-basis]');
  function fill(source) {
    const goods = nature.value === 'goods', direct = nature.value === 'direct';
    label.hidden = target.disabled = !(goods || direct);
    target.required = !target.disabled;
    const name = goods ? '采购合同' : '销售订单';
    label.firstElementChild.innerHTML = required(name);
    target.setAttribute('aria-label', name);
    target.replaceChildren(new Option('请选择' + name, ''));
    if (goods) for (const p of contracts) target.add(new Option(contract(p), p.id));
    if (direct) for (const s of orders) target.add(new Option(s.number, s.id));
    if (source) target.value = source;
    else if (sale && target.options.length === 2) target.selectedIndex = 1;
    draw();
  }
  function draw() {
    const p = nature.value === 'goods' && contracts.find(c => c.id === target.value);
    hint.textContent = p ? contract(p) + ' · 合同未付 ' + p.unpaid_amount :
      nature.value === 'indirect' ? '仅计公司，不归入订单。' : '';
    hint.hidden = !hint.textContent;
  }
  nature.onchange = () => fill();
  target.onchange = draw;
  nature.value = entry.nature || (Object.keys(kinds).length === 1 ? Object.keys(kinds)[0] : '');
  if (purchase) nature.value = 'goods';
  fill(purchase?.id || entry.purchase_id || entry.sale_id);
  notes.value = entry.notes || '';
  amount.value = entry.amount || '';
  return node;
}

function items(form) {
  return [...form.querySelectorAll('.payment-line')].map(node => {
    const nature = node.querySelector('[name=nature]').value;
    const target = node.querySelector('[name=target]').value;
    return { id: node.dataset.id, nature, sale: nature === 'direct' ? target : '', purchase: nature === 'goods' ? target : '',
      amount: node.querySelector('[name=line_amount]').value, notes: node.querySelector('[name=line_notes]').value };
  });
}

export async function paymentEditor(options, control, row, from) {
  const { dialog, modal, me, read } = options;
  const nested = dialog.contains(control);
  const records = await candidates(read, me.access);
  if (!control.isConnected || nested !== dialog.open) return;
  const { id } = control.dataset;
  const sale = from === 'sale' && await read('sales/' + id);
  if (!control.isConnected || nested !== dialog.open) return;
  const purchase = from === 'purchase' && records.purchases.find(p => p.id === id);
  if (from && String((purchase || sale)?.revision) !== control.closest('[data-payment-revision]').dataset.paymentRevision) {
    throw Object.assign(new Error('来源单据已变更，请重新打开核对。'), { status: 409 });
  }
  if (sale && ![...records.sales, ...records.purchases].some(s => s.id === id || s.sale_id === id)) {
    throw Object.assign(new Error('暂无可用的已批采购或销售订单。'), { status: 409 });
  }

  const op = row ? 'edit' : 'add';
  const origin = sale ? '销售订单 · ' + sale.number : row?.number;
  modal(titles[op], (origin ? `<strong class="sale-subject full-width">${escape(origin)}</strong>` : '') +
    fields(me.access.includes('payee.select')), op + '-payment', null, row ? '保存修改' : '保存草稿');
  const form = dialog.querySelector('form');
  form.autocomplete = 'off';
  form.dataset.key = crypto.randomUUID();
  if (row) Object.assign(form.dataset, { id, revision: row.revision });
  const { currency, rate, date } = form.elements;
  const list = form.querySelector('[data-lines]');
  const add = form.querySelector('[data-append]');
  const payee = bindPayee(form, options, row);
  const contractById = new Map(records.purchases.map(p => [p.id, p]));
  let source;
  date.value = today();
  rate.value = '1';
  if (row) {
    for (const name of ['currency', 'rate', 'date', 'due_date', 'method', 'purpose', 'notes']) {
      form.elements.namedItem(name).value = row[name] ?? '';
    }
  }
  function preview() {
    const lines = items(form);
    const amounts = lines.map(item => fixed(item.amount));
    const total = amounts.includes(null) ? null : amounts.reduce((a, b) => a + b, 0n);
    const fx = fixed(rate.value, 6);
    form.querySelector('[data-total]').textContent = '申请合计 ' + currency.value + ' ' + (total == null ? '—' : format(total));
    form.querySelector('[data-conversion]').textContent = '折合人民币 ' +
      (total == null || !fx ? '—' : format((total * fx + 500000n) / 1000000n)) + ' 元';
    return total;
  }
  let previous = currency.value;
  function sync() {
    const lines = items(form);
    const first = lines.find(item => item.purchase);
    const selected = first && contractById.get(first.purchase);
    if (selected && currency.value !== selected.currency) {
      currency.value = selected.currency;
      rate.value = selected.rate;
    }
    if (previous !== currency.value && lines.some(item => item.amount)) {
      const warning = form.querySelector('[data-currency-change]');
      warning.hidden = false;
      warning.textContent = `币种由 ${previous} 改为 ${currency.value}，金额未自动换算。请核对各行金额和汇率。`;
    }
    previous = currency.value;
    source = selected;
    currency.disabled = !!selected;
    rate.readOnly = currency.value === 'CNY';
    payee(source, lines.some(l => l.nature === 'goods') ? 'goods' : lines.some(l => l.nature === 'direct') ? 'freight' : '');
    add.disabled = lines.length >= 20;
    preview();
  }
  function append(entry, initial = false) {
    const node = lineFields(list, initial && sale, initial && purchase, records, entry);
    const remove = node.querySelector('[data-remove]');
    remove.hidden = initial;
    remove.onclick = () => { node.remove(); sync(); add.focus(); };
    return node;
  }
  if (row) row.lines.forEach((line, index) => append(line, index === 0));
  else append({}, true);
  add.onclick = () => { const node = append(); sync(); node.querySelector('select').focus(); };
  list.onchange = event => { if (event.target.matches('select')) sync(); };
  currency.onchange = () => { rate.value = currency.value === 'CNY' ? '1' : ''; sync(); };
  form.addEventListener('input', event => { if (['line_amount', 'rate'].includes(event.target.name)) preview(); });
  sync();

  editors.set(form, () => {
    const lines = items(form);
    for (const [i, line] of lines.entries()) {
      if (!fixed(line.amount)) return showFieldError(list.children[i].querySelector('[name=line_amount]'), '金额须为正数，最多两位小数。');
      const p = contractById.get(line.purchase);
      if (p && (p.supplier_id !== source.supplier_id || p.currency !== currency.value)) {
        return showFieldError(list.children[i].querySelector('[name=target]'), '请选用同一供应商、同一币种的采购。');
      }
    }
    const recipient = payeePayload(form, source);
    if (!recipient) return;
    const { method, purpose, notes, due_date } = form.elements;
    return { ...recipient, items: lines, amount: format(preview()), currency: currency.value, rate: rate.value,
      date: date.value, due_date: due_date.value, method: method.value, purpose: purpose.value, notes: notes.value };
  });
}

export function paymentPayload(form) {
  return editors.get(form)();
}
