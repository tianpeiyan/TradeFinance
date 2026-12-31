import { showFieldError } from '../src/form-validation.mjs';
import { states } from './sale-details.js';
import { bindDeposit, correction, depositAmount } from './sale-editor.js';
import { button, escape, required } from './ui.js';

const suppliers = (read, query = '', cursor = '') =>
  read('parties/search', { query, kind: 'supplier', status: 'active', cursor });

// A matching code or name can occur in other fields, even across pages.
async function selectedSupplier(read, query, id) {
  let result, selected;
  do {
    result = await suppliers(read, query, result?.next);
    selected = result.rows.find(row => row.id === id);
  } while (!selected && result.next);
  return { rows: selected ? [selected] : [], count: selected ? 1 : 0 };
}

export function saleOptions(rows) {
  return rows.map(s => `<option value="${s.id}" data-revision="${s.revision}">${escape(s.number)} · ${states[s.status]}</option>`).join('');
}

function supplierOptions(form, result, append, selected = '') {
  const { supplier } = form.elements;
  if (!append) supplier.replaceChildren(new Option(result.count ? '请选择供应商' : '暂无匹配的供应商', ''));
  for (const { name, code, categories, id } of result.rows) {
    supplier.add(new Option([name, code, ...categories].join(' · '), id));
  }
  if (selected) {
    supplier.value = selected;
    if (!supplier.value) supplier.options[0].textContent = '原供应商已停用，请重新选择';
  }
  supplier.dispatchEvent(new Event('input', { bubbles: true }));
  const more = form.querySelector('[data-action=more-purchase]');
  more.dataset.cursor = result.next || '';
  more.hidden = !result.next;
}

export async function findSuppliers(control, read) {
  const { form } = control;
  const input = form.querySelector('[data-filter]');
  const query = input.value;
  const cursor = control.dataset.cursor;
  const token = form.dataset.search = crypto.randomUUID();
  const result = await suppliers(read, query, cursor);
  if (!form.isConnected || form.dataset.search !== token || input.value !== query) return;
  supplierOptions(form, result, !!cursor);
  form.elements.supplier.focus();
}

function quickForm(categories) {
  if (!categories) return '';
  const tags = categories.rows.filter(c => !c.disabled).map(c =>
    `<label><input type="checkbox" name="tags" value="${c.id}">${escape(c.name)}</label>`).join('');
  return `<details class="full-width quick-customer"><summary>新增供应商</summary><div class="form-grid">
    <label>供应商名称<input name="vendorName" maxlength="128"></label>
    <label>单位编码<input name="vendorCode" placeholder="留空自动生成" maxlength="128"></label>
    ${tags ? `<div class="full-width">供货类别<div class="object-list">${tags}</div></div>` : ''}
    <p class="muted">供应商单独保存，由本人负责。</p>${button('保存供应商并选用', 'vendor-purchase')}
    </div></details>`;
}

export async function quickSupplier(control, { me, api, headers, read }) {
  const form = control.form;
  const { vendorName, vendorCode, supplier } = form.elements;
  const name = vendorName.value.trim(), code = vendorCode.value.trim();
  if (!name) return showFieldError(vendorName, '请填写供应商名称');
  const categories = new FormData(form).getAll('tags');
  const key = control.dataset.key ||= crypto.randomUUID();
  const locked = form.querySelectorAll('[type=submit], [data-vendor] :is(input,button,select), [name=tags], [name=vendorName], [name=vendorCode]');
  for (const node of locked) node.disabled = true;
  delete form.dataset.search;
  try {
    const { id } = await api('parties', { key, kind: 'supplier', name, code, short_name: '', contact: '',
      owner: me.id, categories }, { headers });
    const result = await selectedSupplier(read, code || name, id);
    if (!form.isConnected) return;
    if (!result.count) return showFieldError(vendorName, '供应商已保存，当前没有查看权限，请联系老板。');
    delete control.dataset.key;
    vendorName.value = vendorCode.value = '';
    for (const tag of form.querySelectorAll('[name=tags]')) tag.checked = false;
    control.closest('details').open = false;
    form.querySelector('[data-filter]').value = result.rows[0].code;
    supplierOptions(form, result, false, id);
  } finally {
    for (const node of locked) node.disabled = false;
    supplier.focus();
  }
}

// The purchase keeps its own denomination. A confirmation applies only to the figures reviewed.
function figures(form) {
  const { currency, rate, amount, deposit_basis, deposit_value } = form.elements;
  return JSON.stringify([currency.value, rate.value, amount.value, deposit_value.value ? deposit_basis.value : '', deposit_value.value]);
}

function comparison(row) {
  const { currency, rate, amount, deposit_basis: basis, deposit_value: value } = row;
  const deposit = basis === 'percent' && value ?
    (depositAmount(amount, basis, value) || '未填') + '（' + value + '%）' : value || '未约定';
  return `原 ${currency} ${amount || '未填'} · 汇率 ${rate || '未填'} · 定金 ${deposit}`;
}

function currencyReview(form, row) {
  const { currency, rate, amount, deposit_basis, deposit_value, sale, supplier } = form.elements;
  const review = form.querySelector('[data-review]');
  const checkbox = review.querySelector('input');
  let previous = currency.value, original = row && comparison(row);
  rate.readOnly = previous === 'CNY';
  currency.onchange = () => {
    // Keep the saved figures and the latest input, even on a round trip to the saved currency.
    if (original || amount.value || deposit_value.value) {
      const current = comparison({ currency: previous, amount: amount.value, rate: rate.value,
        deposit_basis: deposit_basis.value, deposit_value: deposit_value.value });
      original ||= current;
      review.querySelector('p').textContent = original === current ? original : original + '。' + current;
      review.hidden = checkbox.disabled = false;
    }
    previous = currency.value;
    rate.readOnly = previous === 'CNY';
    rate.value = rate.readOnly ? '1' : '';
  };
  for (const field of [currency, rate, amount, deposit_basis, deposit_value, sale, supplier]) {
    field.addEventListener('input', () => {
      checkbox.checked = false;
      delete checkbox.dataset.confirmed;
    });
  }
  checkbox.onchange = () => { checkbox.dataset.confirmed = checkbox.checked ? figures(form) : ''; };
}

export function purchasePayload(form, data, editing) {
  const { sale, vendorName, vendorCode, invoice_required } = form.elements;
  if (vendorName?.value.trim() || vendorCode?.value.trim() || data.tags) {
    return showFieldError(vendorName, '请先保存新增供应商，或清空新增资料。');
  }
  const checkbox = form.querySelector('[data-review] input');
  if (!checkbox.disabled && (!checkbox.checked || checkbox.dataset.confirmed !== figures(form))) {
    return showFieldError(checkbox, '请重新核对采购币种、汇率、合同金额和定金。');
  }
  if (editing) data.currency_confirm = checkbox.disabled ? '' : checkbox.dataset.confirmed;
  delete data.vendorName;
  delete data.vendorCode;
  data.sale_revision = sale.selectedOptions[0]?.dataset.revision || '';
  data.invoice_required = invoice_required.checked;
  if (!data.deposit_value) data.deposit_basis = '';
  return data;
}

export async function purchaseEditor({ me, modal, dialog, read }, control, row, source) {
  const nested = dialog.contains(control);
  const [sales, choices, categories] = await Promise.all([
    me.access.includes('sale.read') ? read('purchases/sales', { query: '', status: '' }) : { rows: [] },
    row ? selectedSupplier(read, row.supplier_code, row.supplier_id) : suppliers(read),
    me.access.includes('party.create') ? read('categories') : null,
  ]);
  if (!control.isConnected || nested !== dialog.open) return;
  const selected = source?.id || row?.sale_id;
  const upstream = sales.rows.find(s => s.id === selected);
  if ((selected || row?.linked) && (!upstream || source && source.revision !== upstream.revision)) {
    throw Object.assign(new Error('销售订单已变更，请重新打开核对'), { status: 409 });
  }
  modal(row ? '编辑采购' : '新增采购', `
    <label>销售订单<select name="sale"><option value="">暂不关联销售订单</option>${saleOptions(sales.rows)}</select></label>
    <label>采购合同号<input name="number" maxlength="160" placeholder="${row ? '留空保留原号' : '留空自动编号'}"></label>
    <div class="full-width vendor-search" data-vendor>
      <label>搜索供应商<input type="search" data-filter placeholder="名称 / 编码 / 供货类别" maxlength="128"></label>
      ${button('查找', 'find-purchase')}
      <label>${required('供应商')}<select name="supplier" required></select></label>
      ${button('更多', 'more-purchase', 'quiet')}
      <p class="full-width muted sale-subject" data-selected-vendor hidden></p>
    </div>${quickForm(categories)}
    <label>${required('签约日')}<input name="date" type="date" required></label>
    <label>${required('采购币种')}<select name="currency" required>
      ${['CNY','USD','EUR','HKD','GBP'].map(c => `<option>${c}</option>`).join('')}</select></label>
    <label>${required('对人民币汇率')}<input name="rate" type="number" inputmode="decimal" value="1"
      required min="0.000001" step="0.000001"></label>
    ${correction}
    <div class="full-width impact" data-review hidden>
      <p></p><p>金额未自动换算。请按新币种填写，或确认沿用当前数字。</p>
      <label class="bank-default"><input type="checkbox" required disabled>${required('已核对采购币种、汇率、合同金额和定金')}</label>
    </div>
    <label class="full-width">采购内容<input name="description" maxlength="128"></label>
    <details class="full-width quick-customer"><summary>交付及联系信息</summary>
      <div class="form-grid">
        <label>交货日期<input name="delivery_date" type="date"></label>
        <label>交货地点<input name="delivery_place" maxlength="128"></label>
        <label>联系人<input name="contact" maxlength="128"></label>
        <label>邮箱<input name="email" type="email" maxlength="128"></label>
        <label>跟单员<input name="coordinator" maxlength="128"></label>
        <label class="bank-default"><input name="invoice_required" type="checkbox">需要开票</label>
        <label class="full-width">备注<input name="notes" maxlength="128"></label>
      </div>
    </details>
    <p class="full-width muted">保存草稿后可上传合同。提交审批前须至少有一份有效原件。</p>`,
  row ? 'edit-purchase' : 'add-purchase', null, row ? '保存修改' : '保存草稿');
  const form = dialog.querySelector('form');
  form.dataset.key = crypto.randomUUID();
  const { sale, date, supplier } = form.elements;
  sale.value = selected || '';
  const input = form.querySelector('[data-filter]');
  input.value = row?.supplier_code || '';
  input.oninput = () => { form.querySelector('[data-action=more-purchase]').hidden = true; };
  input.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    form.querySelector('[data-action=find-purchase]').click();
  };
  supplier.oninput = () => {
    const text = supplier.selectedOptions[0]?.text || '';
    const label = form.querySelector('[data-selected-vendor]');
    label.hidden = !supplier.value || text.length <= 20;
    label.textContent = label.hidden ? '' : text;
  };
  supplierOptions(form, choices, false, row?.supplier_id);
  if (row) {
    Object.assign(form.dataset, { id: row.id, revision: row.revision });
    for (const name of ['number', 'date', 'currency', 'rate', 'description', 'delivery_date', 'delivery_place',
      'contact', 'email', 'coordinator', 'notes']) form.elements.namedItem(name).value = row[name] ?? '';
    form.elements.invoice_required.checked = row.invoice_required;
  } else {
    const today = new Date();
    date.valueAsDate = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  }
  currencyReview(form, row);
  bindDeposit(form, row);
}
