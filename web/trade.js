import { showFieldError } from '../src/form-validation.mjs';
import { markScrollableTables } from '../src/table-layout.mjs';
import { captureContext, restoreContext } from '../src/ui-context.mjs';
import { attachments } from './attachments.js';
import { paymentList, paymentStates } from './payment-details.js';
import { payments } from './payments.js';
import { linkedPurchases, purchaseList } from './purchase-details.js';
import { purchases } from './purchases.js';
import { detail, impact, operation, states, titles } from './sale-details.js';
import { amount, bindDeposit, bindEstimate, correction, editor, estimateForm, formPayload,
  note, quickCustomer, reason } from './sale-editor.js';
import { button, escape, newPurchase, ownerField, panel, required, reviewPurchases, reviewSales, table } from './ui.js';

function actions(row, inbox) {
  const buttons = [button('详情', 'detail-sale', 'secondary', row.id)];
  if (inbox) return buttons.join('') + operation(row, 'approve', 'primary');
  if (row.contract_files) buttons.push(button('合同附件', 'contract-sale', 'secondary', row.id));
  buttons.push(operation(row, 'submit', 'primary'), operation(row, 'withdraw'), operation(row, 'edit'),
    operation(row, 'transfer'), operation(row, 'delete', 'danger'));
  if (row.status === 'draft' && row.operations.delete) buttons.push(`<small>${escape(row.operations.delete)}</small>`);
  return buttons.join('');
}

function saleList(result, inbox) {
  const totals = result.total_cny == null ? '' :
    `<span>可见合同金额（${result.priced_count} 笔）<b>人民币 ${escape(result.total_cny)} 元</b></span>` +
    (inbox ? '' : `<span>其中已批准有效合同额<b>人民币 ${escape(result.effective_cny)} 元</b></span>`);
  return `<div class="facts"><span>共 ${result.count} 笔</span>${totals}</div>` +
    table(inbox ? '销售审批' : '销售订单', ['销售单号', '客户', '负责人', '状态', '合同金额', '操作'], result.rows.map(row => `
      <tr><th scope="row">${escape(row.number)}<small>${escape(row.date)}</small></th>
      <td>${escape(row.customer_name || '—')}<small>${escape(row.customer_contract_number || '')}</small>
        <small>${escape(row.description || '')}</small></td>
      <td>${escape(row.owner)}</td><td><span class="badge ${row.status === 'approved' ? 'active' : row.status === 'pending' ? 'pending' : 'off'}">${states[row.status]}</span></td>
      <td>${row.amount ? escape(row.currency + ' ' + row.amount) : '—'}</td>
      <td><div class="row-actions sale-actions">${actions(row, inbox)}</div></td></tr>`));
}

export function trade(options) {
  const { me, api, app, dialog, showPage, modal, refresh, page } = options;
  const inbox = page === 'workbench';
  const buying = page === 'purchases';
  const paying = page === 'payments';
  const salesVisible = inbox ? reviewSales(me.access) : page === 'sales' && me.access.includes('sale.read');
  const paymentsVisible = (inbox || paying) && me.access.includes('payment.read');
  const canReviewPayments = ['payment.approve', 'payment.amount'].every(key => me.access.includes(key));
  const purchasesVisible = inbox ? reviewPurchases(me.access) : buying && me.access.includes('purchase.read');
  const canCreate = !inbox && (paying ? me.access.includes('payment.create') : buying ? newPurchase(me.access) :
    me.access.includes('sale.create') && me.access.includes('customer.read'));
  const headers = { 'X-TradeFinance-Access': me.accessVersion };
  const purchase = purchases({ ...options, headers, context, download });
  const payment = payments({ ...options, headers, context, read: purchase.read });
  let filters, listedFilters, searchVersion = 0;
  let listedOwners = new Map();
  let active;

  function context(control) {
    return { filters: filters && Object.fromEntries(new FormData(filters)), focus: captureContext(control) };
  }

  async function search(values) {
    const version = ++searchVersion;
    const container = app.querySelector('[data-list]');
    if (values.query !== listedFilters?.query || values.status !== listedFilters?.status) {
      listedFilters = undefined;
      container.innerHTML = '<div class="empty" role="status">正在查询…</div>';
    }
    let sales, contracts, requests, due;
    const read = purchase.read;
    try {
      [sales, contracts, requests, due] = await Promise.all([
        salesVisible && (purchasesVisible || paymentsVisible ? read : api)(page + '/search', values),
        purchasesVisible && read(inbox ? 'workbench/purchases' : 'purchases/search', values),
        paymentsVisible && (inbox ? canReviewPayments && read('workbench/payment-requests', { ...values, status: 'pending' }) :
          read('payment-requests/search', values)),
        inbox && paymentsVisible && read('workbench/payment-requests', { ...values, status: 'due' }),
      ]);
    } catch (error) {
      if (version !== searchVersion && ![401, 403].includes(error.status)) return;
      listedFilters = undefined;
      container.innerHTML = '<div class="empty">查询失败，请重新查询。</div>';
      throw error;
    }
    if (sales && sales.accessVersion !== me.accessVersion) return refresh('权限已变更', context());
    if (version !== searchVersion) return;
    listedFilters = values;
    if (sales) listedOwners = new Map(sales.rows.map(row => [row.id, row.owner_id]));
    container.innerHTML = (sales ? (inbox ? '<h3 class="inbox-title">销售订单</h3>' : '') + saleList(sales, inbox) : '') +
      (contracts ? purchaseList(contracts, inbox) : '') +
      (requests ? paymentList(requests, inbox ? 'pending' : '') : '') +
      (due ? paymentList(due, 'due') : '');
    markScrollableTables(container);
    return true;
  }

  async function show(state) {
    const title = paying ? '付款管理' : inbox ? '工作台' : buying ? '采购管理' : '销售订单';
    const caption = paying ? '付款申请' : inbox ? (paymentsVisible ? '待我审批与已批待付' : '待我审批') : buying ? '采购合同' : '订单列表';
    const hint = paying ? '申请号 / 收款方 / 采购号 / 销售号' :
      inbox ? '单号 / 客户 / 供应商 / 收款方' : buying ? '采购合同号 / 销售订单号 / 供应商' : '订单号 / 客户合同号 / 客户 / 说明';
    const condition = inbox ? '' : `<label>${buying ? '审批状态' : '状态'}<select name="status"><option value="">全部状态</option>
      ${Object.entries(paying ? paymentStates : states).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>`;
    const body = `<form class="filters" data-form="search" autocomplete="off">
      <label>搜索<input type="search" name="query" maxlength="${buying || inbox || paying ? 160 : 128}" placeholder="${hint}"></label>${condition}
      <button class="button secondary" type="submit">查询</button>
      ${button('清除筛选', 'reset-search', 'quiet')}</form><div data-list></div>`;
    const canRead = salesVisible || purchasesVisible || paymentsVisible;
    const create = paying ? button('新建付款申请', 'add-payment', 'primary') : buying ? button('新增采购', 'add-purchase', 'primary') : button('新增销售草稿', 'add', 'primary');
    showPage(title, panel(caption, canRead ? body : '<div class="empty muted">当前没有查看权限。</div>'),
      canCreate ? create : '');
    if (!canRead) return;
    filters = app.querySelector('.filters');
    for (const [key, value] of Object.entries(state.filters || {})) filters.elements.namedItem(key).value = value;
    const rows = await search(Object.fromEntries(new FormData(filters)));
    if (!rows || !state.focus) return;
    const opener = restoreContext(state.focus);
    if (state.openPayment) return payment.openCreated(state.openPayment);
    if (state.resume && opener instanceof HTMLButtonElement) await act(opener);
    if (opener === app.querySelector('main')) {
      const fallback = [...app.querySelectorAll('[data-action="detail-sale"],[data-action="detail-purchase"],[data-action="detail-payment"]')].find(b => b.dataset.id === state.focus.button?.id);
      (fallback || filters.elements.query).focus();
    }
  }

  async function download(control, row = active, kind = 'sale') {
    const { id, event } = control.dataset;
    const files = event ? row.events.find(e => e.id === event)?.files : row.files;
    const file = files?.find(f => f.id === id);
    if (!file) return;
    const path = `attachments/${kind}/${row.id}/contract/` + (event ? 'round/' + event : 'current');
    const result = await api(path + '/' + id, null, { headers, download: true });
    const current = kind === 'sale' ? await api('sales/' + row.id, null, { headers }) :
      await purchase.read('purchases/' + row.id);
    if (!control.isConnected) return;
    if (current.revision !== row.revision || current.accessVersion !== me.accessVersion) return refresh('订单或权限已变更');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(result.blob);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function act(control) {
    const { action, id } = control.dataset;
    if (action === 'reset-search') {
      filters.reset();
      filters.elements.query.focus();
      return search(Object.fromEntries(new FormData(filters)));
    }
    if (action.endsWith('-payment')) {
      if (!dialog.contains(control)) searchVersion++;
      return payment.act(control);
    }
    if (action.endsWith('-purchase')) {
      if (!dialog.contains(control)) searchVersion++;
      return purchase.act(control, active, payment.related);
    }
    if (action === 'add') return editor(options, control);
    if (action === 'quick-customer') return quickCustomer(control, api, me);
    if (action === 'original') return download(control);
    const fromPurchase = action === 'related-sale';
    const key = fromPurchase ? 'detail' : action.split('-')[0];
    const nested = dialog.contains(control);
    // A same-filter refresh must not detach the opener while we recheck this order.
    if (!nested) searchVersion++;
    const row = fromPurchase ? await purchase.read('sales/' + id) : await api('sales/' + id);
    if (!control.isConnected || dialog.open !== nested) return;
    const blocked = key === 'contract' ? !row.contract_files : key !== 'detail' && row.operations[key] !== '';
    const stale = nested ? !fromPurchase && (active?.id !== id || active.revision !== row.revision) :
      listedOwners.get(id) !== row.owner_id;
    if (blocked || row.accessVersion !== me.accessVersion || stale) {
      return refresh(row.operations[key] || '权限或订单已变更', {
        ...context(control), resume: !blocked && !nested,
      });
    }
    active = row;
    const subject = `<p class="full-width sale-subject"><strong>${escape(row.number)}</strong>&emsp;${escape(row.customer_name || '')}</p>`;
    if (key === 'contract') {
      const state = context(control);
      return attachments({ api, dialog, modal, me, subject, title: '合同附件',
        path: `attachments/sale/${id}/contract`,
        contextHeaders: { 'X-Sale-Context': encodeURIComponent(row.customer_id + ':' + row.number) },
        invalidate: () => refresh('登录状态或权限已变更', state),
        onChange: () => {
          const remove = control.closest('tr')?.querySelector('[data-action="delete-sale"]');
          if (remove) remove.replaceWith('已有引用，不能删除');
        },
      });
    }
    if (key === 'edit' && row.amount && row.customer_id) return editor(options, control, row);
    if (key === 'detail') {
      const [linked, requests] = await Promise.all([
        me.access.includes('purchase.read') ? purchase.read('sales/' + id + '/purchases') : null,
        payment.related(row, 'sale'),
      ]);
      if (control.isConnected && dialog.open === nested) {
        modal(titles.detail, detail(row, key, linkedPurchases(row, linked, me.access) + requests));
      }
      return;
    }
    let content;
    if (['approve', 'withdraw', 'submit'].includes(key)) content = detail(row, key);
    if (key === 'edit') content = subject + (row.amount ? amount : '') + note;
    if (key === 'transfer') content = subject + `<div class="read-field">原负责人<strong>${escape(row.owner)}</strong></div>` +
      await ownerField(api, me, row.owner_id, row.owner);
    if (key === 'delete') content = subject + '<p class="full-width">删除后将从订单列表移除，系统保留原草稿和操作记录。</p>';
    if (key === 'estimate') content = subject + estimateForm(row);
    if (key === 'renumber') content = subject + impact(row) +
      `<label class="full-width">${required('新订单号')}<input name="number" required maxlength="128"></label>` + reason;
    if (key === 'correct') content = subject + impact(row) +
      `<p class="full-width">原合同 ${escape(row.currency + ' ' + row.amount)} 原定金 ${escape(row.deposit_amount ?? '未约定')}</p>` +
      correction + reason;
    if (key === 'void') content = subject + impact(row) +
      `<p class="full-width">仅限选错客户且确属误录。作废后该单不再计入有效合同额，原单与原件保留。请另建新单并重新审批。</p>
       <label class="full-width">${required('输入误录订单号确认')}<input name="confirm" required maxlength="128"></label>` + reason;
    if (!control.isConnected || dialog.open !== nested) return;
    const submit = { delete: '确认删除', approve: '确认审批', submit: '确认提交', withdraw: '确认撤回',
      estimate: '保存试算', void: '确认作废', correct: '确认更正', renumber: '确认更正' };
    modal(key === 'edit' ? '编辑草稿' : titles[key], content, action, null, submit[key] || '保存');
    const form = dialog.querySelector('form');
    Object.assign(form.dataset, { id, revision: row.revision, key: crypto.randomUUID() });
    if (key === 'edit') {
      form.elements.description.value = row.description || '';
      if (row.amount) form.elements.amount.value = row.amount;
    }
    if (key === 'correct') bindDeposit(form, row);
    if (key === 'estimate') bindEstimate(form, row);
    if (key === 'approve') form.elements.decision.onchange = () => {
      form.elements.opinion.required = form.elements.decision.value === 'reject';
    };
  }

  async function save(form, data, trigger) {
    const { form: action, id, revision, key, previous } = form.dataset;
    if (action === 'search') return search(data);
    if (action.endsWith('-purchase')) return purchase.save(form, data, trigger);
    if (action.endsWith('-payment')) return payment.save(form, data, trigger);
    if (data.clientName?.trim() || data.clientCode?.trim()) {
      return showFieldError(form.elements.clientName, '请先保存新客户，或清空新增客户资料后再保存订单。');
    }
    const state = context(trigger);
    const op = data.decision || action.split('-')[0];
    delete data.decision;
    if (op === 'submit') data.customer_revision = String(active.customer_revision);
    if (op === 'estimate') data.previous = previous;
    if (op === 'add') data.owner ||= me.id;
    else data.revision = Number(revision);
    try {
      await api(op === 'add' ? 'sales' : `sales/${id}/${op}`, { ...formPayload(form, data), key }, { headers });
    } catch (error) {
      if (error.status === 413 && data.items) {
        error.message = '订单内容过长，尚未保存。请精简文字或分次保存商品明细。';
      }
      if (error.status === 409 && error.message.includes('订单号已使用')) return showFieldError(form.elements.number, error.message);
      throw error;
    }
    const messages = { delete: '已删除草稿', approve: '已批准，合同生效', reject: '已驳回', withdraw: '已撤回',
      submit: '已提交至工作台', correct: '合同已更正', renumber: '订单号已更正', void: '已作废，请新增正确的销售草稿',
      estimate: '已保存新版预计毛利' };
    await refresh(messages[op] || '销售草稿已保存', state);
  }

  return { show, act, save, stop: purchase.stop };
}
