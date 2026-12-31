import { showFieldError } from '../src/form-validation.mjs';
import { button, escape, ownerField, required } from './ui.js';

export const note = '<label class="full-width">货物概述<input name="description" maxlength="128"></label>';
export const amount = `<label>${required('合同金额')}<input name="amount" required type="number"
  inputmode="decimal" step="0.01" min="0.01"></label>`;
const money = 'type="number" inputmode="decimal" min="0" step="0.01"';
const deposit = `<label>定金方式<select name="deposit_basis">
  <option value="percent">按比例（%）</option><option value="amount">按金额</option></select></label>
  <label><span data-basis>定金比例（%）</span><input name="deposit_value" ${money} placeholder="可暂不约定"></label>
  <div class="full-width rule-preview" data-deposit aria-live="polite"></div>`;

export const correction = amount + deposit;
export const reason = `<label class="full-width">${required('原因')}<input name="reason" required maxlength="128"></label>`;

// Use integer cents even in the preview. PostgreSQL computes the persisted amounts.
export function fixed(value, scale = 2) {
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  const [whole, digits = ''] = value.split('.');
  if (digits.length > scale || whole.length > 16) return null;
  return BigInt(whole + digits.padEnd(scale, '0'));
}

export function format(value) {
  const digits = String(value < 0n ? -value : value).padStart(3, '0');
  return (value < 0n ? '−' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
}

export function depositAmount(amount, basis, value) {
  const total = fixed(amount), input = fixed(value);
  if (input == null || total == null) return null;
  return format(basis === 'percent' ? (total * input + 5000n) / 10000n : input);
}

export function bindDeposit(form, row = {}) {
  const { amount, deposit_basis: basis, deposit_value: value, currency, rate } = form.elements;
  amount.value = row.amount ?? '';
  basis.value = row.deposit_basis || 'percent';
  value.value = row.deposit_value ?? '';
  function preview() {
    const percent = basis.value === 'percent';
    form.querySelector('[data-basis]').textContent = percent ? '定金比例（%）' : '约定定金';
    value.max = percent ? '100' : amount.value;
    const total = fixed(amount.value);
    const fx = fixed(rate?.value ?? row.rate, 6);
    const cny = total == null || fx == null ? '—' : format((total * fx + 500000n) / 1000000n);
    const due = depositAmount(amount.value, basis.value, value.value);
    const result = due == null ? '未约定' : (currency?.value || row.currency) + ' ' + due;
    form.querySelector('[data-deposit]').textContent = '合同折合人民币 ' + cny + ' 元　·　约定定金 ' + result;
  }
  basis.onchange = () => { value.value = ''; preview(); value.focus(); };
  form.addEventListener('input', preview);
  form.addEventListener('change', preview);
  preview();
}

export function itemSummary(row) {
  if (!row.items.length || !row.amount) return '';
  const total = row.items.reduce((sum, item) => sum + fixed(item.amount), 0n);
  return '商品合计 ' + row.currency + ' ' + format(total) + (total === fixed(row.amount) ? '' : '，与合同金额不一致，请核对。');
}

function lines(form, items) {
  const list = form.querySelector('[data-items]');
  function drawTotal() {
    const quantities = [...list.querySelectorAll('[name=itemAmount]')].map(node => fixed(node.value));
    const total = fixed(form.elements.amount.value);
    const sum = quantities.reduce((a, b) => a + (b ?? 0n), 0n);
    const diff = quantities.length && !quantities.includes(null) && total != null && sum !== total;
    form.querySelector('[data-sum]').textContent = !quantities.length ? '' :
      '明细合计 ' + form.elements.currency.value + ' ' + format(sum) +
      (diff ? '，与合同金额不一致，请核对或填写差异说明。' : '');
    form.elements.item_total_reason.closest('label').hidden = !diff && !form.elements.item_total_reason.value;
    for (const node of list.children) {
      node.querySelector('[data-up]').disabled = !node.previousElementSibling;
      node.querySelector('[data-down]').disabled = !node.nextElementSibling;
    }
  }
  function append(item = {}) {
    const node = document.createElement('div');
    node.className = 'sale-line';
    node.innerHTML = `<input type="hidden" name="itemId">
      <label>${required('商品名称')}<input required maxlength="128" name="itemName"></label>
      <label>${required('数量')}<input name="quantity" required type="number" min="0.000001" step="0.000001"></label>
      <label>${required('金额')}<input name="itemAmount" required ${money}></label>
      <div class="row-actions"><button type="button" class="button quiet" data-up>上移</button>
      <button type="button" class="button quiet" data-down>下移</button>
      <button type="button" class="button quiet" data-remove>移除</button></div>`;
    const [identity, name, quantity, cost] = node.querySelectorAll('input');
    identity.value = item.id ?? '';
    name.defaultValue = item.name ?? '';
    quantity.defaultValue = item.quantity ?? '';
    cost.defaultValue = item.amount ?? '';
    list.append(node);
    node.querySelector('[data-up]').onclick = () => { node.previousElementSibling.before(node); drawTotal(); name.focus(); };
    node.querySelector('[data-down]').onclick = () => { node.nextElementSibling.after(node); drawTotal(); name.focus(); };
    node.querySelector('[data-remove]').onclick = () => { node.remove(); drawTotal(); };
    return name;
  }
  items.forEach(append);
  form.querySelector('[data-append]').onclick = () => { append().focus(); drawTotal(); };
  form.addEventListener('input', drawTotal);
  drawTotal();
}

export function formPayload(form, data) {
  if (form.querySelector('[data-items]')) {
    data.items = [...form.querySelectorAll('.sale-line')].map(node => {
      const inputs = [...node.querySelectorAll('input')];
      const [id, name, quantity, amount] = inputs.map(input => input.value);
      // Reordering a saved line should cost less than creating it, even with its UUID.
      if (id && inputs.every(input => input.value === input.defaultValue)) return id;
      return { id, name, quantity, amount };
    });
    for (const key of ['itemId', 'itemName', 'quantity', 'itemAmount', 'clientName', 'clientCode']) delete data[key];
  }
  if (data.deposit_value === '') data.deposit_basis = '';
  return data;
}

export async function editor({ me, api, modal, dialog, refresh }, control, row) {
  const owner = row ? '' : await ownerField(api, me);
  const { rows, accessVersion } = await api('customers');
  if (accessVersion !== me.accessVersion) return refresh('权限已变更');
  if (!control.isConnected || dialog.open) return;
  const quick = me.access.includes('customer.create') ? `<details class="full-width quick-customer">
    <summary>新增客户</summary><div class="form-grid">
    <label>客户名称<input name="clientName" maxlength="128"></label>
    <label>客户编码<input name="clientCode" placeholder="留空自动生成" maxlength="128"></label>
    <p class="muted">客户单独保存，由本人负责。</p>${button('保存客户并选用', 'quick-customer')}
    </div></details>` : '';
  const content = `<label>${required('客户')}<select name="customer" required autofocus>
    <option value="">请选择客户</option>${rows.map(p =>
      `<option value="${p.id}">${escape(p.name)} · ${escape(p.code)}</option>`).join('')}</select></label>
    ${owner || `<div class="read-field">负责人<strong>${escape(row.owner)}</strong></div>`}${quick}
    <label>订单号<input name="number" maxlength="128" placeholder="${row ? '留空保留原号' : '留空自动编号'}"></label>
    <label>客户合同号<input name="customer_contract_number" maxlength="128"></label>
    <label>${required('签约日')}<input name="date" type="date" required></label>
    <label>${required('合同币种')}<select name="currency" required>
      ${['CNY','USD','EUR','HKD','GBP'].map(c => `<option>${c}</option>`).join('')}</select></label>
    ${amount}<label>${required('对人民币汇率')}<input name="rate" type="number" inputmode="decimal"
      value="1" required min="0.000001" step="0.000001"></label>
    <label class="full-width">付款约定<input name="payment_terms" maxlength="128"></label>
    ${deposit}${note}
    <section class="full-width sale-lines"><strong>商品明细（选填）</strong>
      <div data-items></div><button type="button" class="button secondary" data-append>添加商品明细</button>
      <p class="muted" data-sum aria-live="polite"></p></section>
    <label class="full-width">差异说明<input name="item_total_reason" maxlength="128"></label>
    <p class="full-width muted">合同附件选填。保存后可在订单列表上传。</p>`;
  modal(row ? '编辑草稿' : '新增销售草稿', content, row ? 'edit-sale' : 'add', null, row ? '保存' : '保存草稿');
  const form = dialog.querySelector('form');
  form.dataset.key = crypto.randomUUID();
  const { customer, currency, rate, date } = form.elements;
  if (row) {
    form.dataset.id = row.id;
    form.dataset.revision = row.revision;
    for (const key of ['number','customer_contract_number','date','currency','rate','payment_terms','description','item_total_reason']) {
      form.elements.namedItem(key).value = row[key] ?? '';
    }
    customer.value = row.customer_id;
    if (!customer.value) customer.options[0].textContent = '原客户已停用，请重新选择';
  } else {
    const today = new Date();
    date.valueAsDate = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  }
  rate.readOnly = currency.value === 'CNY';
  currency.onchange = () => {
    rate.readOnly = currency.value === 'CNY';
    rate.value = rate.readOnly ? '1' : '';
  };
  bindDeposit(form, row);
  lines(form, row?.items || []);
}

export async function quickCustomer(control, api, me) {
  const form = control.form;
  const { clientName, clientCode, customer } = form.elements;
  if (!clientName.value.trim()) return showFieldError(clientName, '请填写客户名称');
  const key = control.dataset.key ||= crypto.randomUUID();
  const { id } = await api('customers', { key, name: clientName.value, code: clientCode.value,
    owner: me.id, contact: '' }, { headers: { 'X-TradeFinance-Access': me.accessVersion } });
  delete control.dataset.key;
  const list = await api('customers');
  if (list.accessVersion !== me.accessVersion) throw Object.assign(new Error(), { status: 403 });
  if (!form.isConnected) return;
  const added = list.rows.find(row => row.id === id);
  if (!added) return showFieldError(clientName, '客户已保存，当前没有查看权限，请联系老板。');
  customer.add(new Option(added.name + ' · ' + added.code, added.id));
  customer.value = added.id;
  clientName.value = clientCode.value = '';
  control.closest('details').open = false;
  customer.focus();
}

export function estimateForm(row) {
  return `<div class="full-width rule-preview">本次收入默认按合同金额 × 汇率折算，可按预计收入调整。
    试算独立保存，不计入现金、应收或结算。</div>
    <label>${required('预计人民币收入')}<input name="revenue_cny" ${money} required></label>
    <label>预计采购成本（元）<input name="purchase_cny" ${money}></label>
    <label>预计直接费用（元）<input name="direct_cost_cny" ${money}></label>
    <div class="read-field">预计毛利（元）<strong data-profit aria-live="polite"></strong></div>
    <label class="full-width">${required('试算依据')}<input name="assumption" maxlength="128" required></label>
    <p class="full-width muted">任一成本留空即为「未估算」。确认为零请填写 0。${row.estimates.length ? '保存将新增一版。' : ''}</p>`;
}

export function bindEstimate(form, row) {
  const { revenue_cny, purchase_cny, direct_cost_cny, assumption } = form.elements;
  revenue_cny.value = row.contract_cny;
  purchase_cny.value = row.estimates[0]?.purchase_cny ?? '';
  direct_cost_cny.value = row.estimates[0]?.direct_cost_cny ?? '';
  assumption.value = '按合同折算收入';
  form.dataset.previous = row.estimates[0]?.version_no ?? 0;
  revenue_cny.oninput = () => { if (assumption.value === '按合同折算收入') assumption.value = ''; };
  function preview() {
    const values = [revenue_cny, purchase_cny, direct_cost_cny].map(field => fixed(field.value));
    form.querySelector('[data-profit]').textContent = values.includes(null) ? '未估算' : format(values[0] - values[1] - values[2]);
  }
  form.addEventListener('input', preview);
  preview();
}
