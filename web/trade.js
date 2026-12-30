import { markScrollableTables } from '../src/table-layout.mjs';
import { captureContext, restoreContext } from '../src/ui-context.mjs';
import { button, escape, panel, required, table } from './ui.js';

const states = { draft: '草稿', pending: '待审批', approved: '已批准', rejected: '已驳回' };
const controls = { edit: '编辑', transfer: '更改负责人', delete: '删除草稿' };
const amountField = `<label>${required('合同金额')}<input name="amount" required type="number"
  inputmode="decimal" step="0.01" min="0.01"></label>`;
const description = '<label class="full-width">订单说明<input name="description" maxlength="128"></label>';

function actions(row) {
  const buttons = [];
  const blocked = new Set();
  for (const [key, label] of Object.entries(controls)) {
    if (!Object.hasOwn(row.operations, key)) continue;
    const reason = row.operations[key];
    if (reason) blocked.add(reason);
    else buttons.push(button(label, key + '-sale', key === 'delete' ? 'danger' : 'secondary', row.id));
  }
  return buttons.join('') + [...blocked].map(text => `<span class="muted">${escape(text)}</span>`).join('');
}

function saleList(result) {
  const totals = result.total_cny == null ? '' :
    `<span>可见合同金额（${result.priced_count} 笔）<b>人民币 ${escape(result.total_cny)} 元</b></span>`;
  return `<div class="facts"><span>共 ${result.count} 笔</span>${totals}</div>` +
    table('销售订单', ['销售单号', '客户', '负责人', '状态', '合同金额', '操作'], result.rows.map(row => `
      <tr><th scope="row">${escape(row.number)}<small>${escape(row.date)}</small></th>
      <td>${escape(row.customer_name || '—')}<small>${escape(row.description || '')}</small></td>
      <td>${escape(row.owner)}</td><td><span class="badge ${row.status === 'approved' ? 'active' : 'off'}">${states[row.status]}</span></td>
      <td>${row.amount ? escape(row.currency + ' ' + row.amount) : '—'}</td>
      <td><div class="row-actions">${actions(row) || '—'}</div></td></tr>`));
}

function customerList(result) {
  return `<div class="facts">共 ${result.count} 家</div>` +
    table('客户档案', ['客户名称', '客户编码', '联系人', '负责人'], result.rows.map(row => `
      <tr><th scope="row">${escape(row.name)}</th><td>${escape(row.code)}</td>
        <td>${escape(row.contact || '—')}</td><td>${escape(row.owner)}</td></tr>`));
}

export function trade({ me, api, app, dialog, showPage, modal, refresh, message, page }) {
  const sales = page === 'sales';
  const canRead = me.access.includes(sales ? 'sale.read' : 'customer.read');
  const canCreate = sales ? me.access.includes('sale.create') && me.access.includes('customer.read') :
    me.access.includes('customer.create');
  const boss = me.role === 'owner';
  const title = sales ? '销售订单' : '客户管理';
  const add = sales ? '新增销售草稿' : '新增客户';
  let filters, searchVersion = 0;
  let listedOwners = new Map();

  function context(control) {
    return { filters: filters && Object.fromEntries(new FormData(filters)), focus: captureContext(control) };
  }

  async function search(values) {
    const version = ++searchVersion;
    const result = await api(page + '/search', values);
    if (result.accessVersion !== me.accessVersion) {
      await refresh('权限已变更', context());
      return;
    }
    if (version !== searchVersion) return;
    if (sales) listedOwners = new Map(result.rows.map(row => [row.id, row.owner_id]));
    const container = app.querySelector('[data-list]');
    container.innerHTML = sales ? saleList(result) : customerList(result);
    markScrollableTables(container);
    return result.rows;
  }

  async function show(state) {
    const condition = sales ? `<label>状态<select name="status"><option value="">全部状态</option>
      ${Object.entries(states).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>` : '';
    const body = `<form class="filters" data-form="search" autocomplete="off">
      <label>搜索<input type="search" name="query" maxlength="128"
        placeholder="${sales ? '单号 / 客户 / 说明' : '名称 / 编码 / 联系人'}"></label>${condition}
      <button class="button secondary" type="submit">查询</button>
      ${button('清除筛选', 'reset-search', 'quiet')}</form><div data-list></div>`;
    showPage(title, panel(sales ? '订单列表' : '客户档案', canRead ? body :
      '<div class="empty muted">当前没有查看权限。</div>'), canCreate ? button(add, 'add', 'primary') : '');
    if (!canRead) return;
    filters = app.querySelector('.filters');
    for (const [key, value] of Object.entries(state.filters || {})) filters.elements.namedItem(key).value = value;
    const rows = await search(Object.fromEntries(new FormData(filters)));
    if (!rows || !state.focus) return;
    const opener = restoreContext(state.focus);
    // Only resume an operation that still has a button in the newly authorized list.
    if (state.resume && opener instanceof HTMLButtonElement) {
      const row = rows.find(item => item.id === opener.dataset.id);
      if (row) await openSale(opener, row);
    }
  }

  async function owners(current) {
    if (!boss) return `<div class="read-field">负责人<strong>${escape(me.display_name)}</strong></div>`;
    const people = (await api('people')).filter(p => !p.disabled_at);
    return `<label>${required('负责人')}<select name="owner" required>
      ${people.map(p => `<option value="${p.id}" ${p.id === current ? 'selected' : ''}>
        ${escape(p.display_name)} · ${escape(p.login)}</option>`).join('')}</select></label>`;
  }

  async function addRecord() {
    const owner = await owners(me.id);
    let fields = `<label>${required('客户名称')}<input name="name" maxlength="128" required autofocus></label>
      <label>${required('客户编码')}<input name="code" maxlength="128" required></label>
      <label>联系人<input name="contact" maxlength="128"></label>${owner}`;
    if (sales) {
      const { rows, accessVersion } = await api('customers');
      if (accessVersion !== me.accessVersion) return refresh('权限已变更', context());
      if (!rows.length) return message('没有可选客户，请先建档或核对客户查看范围。', true);
      fields = `<label>${required('客户')}<select name="customer" required autofocus>
        <option value="">请选择客户</option>${rows.map(p =>
          `<option value="${p.id}">${escape(p.name)} · ${escape(p.code)}</option>`).join('')}</select></label>
        ${owner}<label>${required('合同日期')}<input type="date" name="date" required></label>
        <label>${required('合同币种')}<select name="currency" required>
          ${['CNY', 'USD', 'EUR', 'HKD', 'GBP'].map(c => `<option>${c}</option>`).join('')}</select></label>
        ${amountField}<label>${required('对人民币汇率')}<input name="rate" type="number" inputmode="decimal"
          value="1" required min="0.000001" step="0.000001" readonly></label>${description}`;
    }
    if (dialog.open) return;
    modal(add, fields, 'add', null, sales ? '保存草稿' : '保存客户');
    const form = dialog.querySelector('form');
    form.dataset.key = crypto.randomUUID();
    if (sales) {
      const { currency, rate, date } = form.elements;
      const today = new Date();
      date.valueAsDate = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
      currency.onchange = () => {
        rate.readOnly = currency.value === 'CNY';
        rate.value = rate.readOnly ? '1' : '';
      };
    }
  }

  async function act(control) {
    const { action, id } = control.dataset;
    if (action === 'reset-search') {
      filters.reset();
      filters.elements.query.focus();
      return search(Object.fromEntries(new FormData(filters)));
    }
    if (action === 'add') return addRecord();
    const key = action.split('-')[0];
    const row = await api('sales/' + id);
    const blocked = !Object.hasOwn(row.operations, key) || row.operations[key];
    // A 200 response can hide fields while still allowing edits. Drop the entire
    // old view (and its in-flight requests) before showing any part of the new one.
    if (blocked || row.accessVersion !== me.accessVersion || listedOwners.get(id) !== row.owner_id) {
      return refresh(row.operations[key] || '权限或订单已变更', {
        ...context(control), resume: !blocked && control.isConnected && !dialog.open,
      });
    }
    return openSale(control, row);
  }

  async function openSale(control, row) {
    const { action, id } = control.dataset;
    const key = action.split('-')[0];
    const subject = `<p class="full-width"><strong>${escape(row.number)}</strong>&emsp;${escape(row.customer_name || '')}</p>`;
    let fields;
    if (key === 'edit') fields = (row.amount ? amountField + `<div class="read-field">币种 / 汇率
        <strong>${escape(row.currency + ' / ' + row.rate)}</strong></div>` : '') + description;
    if (key === 'transfer') fields = `<div class="read-field">原负责人<strong>${escape(row.owner)}</strong></div>` + await owners(row.owner_id);
    if (key === 'delete') fields = '<p class="full-width">删除后将从订单列表移除，系统保留原草稿和操作记录。</p>';
    if (!control.isConnected || dialog.open) return;
    modal(controls[key] + (key === 'edit' ? '草稿' : ''), subject + fields, action, null,
      key === 'delete' ? '确认删除' : '保存');
    const form = dialog.querySelector('form');
    form.dataset.id = id;
    form.dataset.revision = row.revision;
    if (key === 'edit') {
      form.elements.description.value = row.description || '';
      if (row.amount) form.elements.amount.value = row.amount;
    }
  }

  async function save(form, data, trigger) {
    const { form: action, id, revision, key } = form.dataset;
    if (action === 'search') return search(data);
    const state = context(trigger);
    if (action === 'add') {
      await api(page, { ...data, key, owner: data.owner || me.id });
    } else {
      await api(`sales/${id}/${action.split('-')[0]}`, { ...data, revision: Number(revision) });
    }
    await refresh(action === 'delete-sale' ? '已删除草稿' : sales ? '销售草稿已保存' : '客户已保存', state);
  }

  return { show, act, save };
}
