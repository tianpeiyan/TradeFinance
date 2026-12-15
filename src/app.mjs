import './style.css';
import './compact.css';
import './settlement.css';
import { showSection, bindSections } from './sections.mjs';
import { contractAttachments } from './view-components.mjs';
import { historyDetails, correctionUi, correctionTools, voidedList } from './correction-ui.mjs';
import './ui-motion.css';
import { actualPaymentDetails, cashMovements, receiptDetails, receiptsPage } from './cash-views.mjs';
import { createCashUi } from './cash-ui.mjs';
import { cashFormError } from './cash-fields.mjs';
import { dateRange } from './cash-values.mjs';
import { createSettlementUi } from './settlement-ui.mjs';
import { settlementDetails, settlementPage, settlementReview, taxReceiptDetails } from './settlement-views.mjs';
import { receivableDetails, receivablesPage, shipmentDetails, shipmentsPage } from './shipping-views.mjs';
import { createShippingUi } from './shipping-ui.mjs';
import { paymentDetails, paymentsPage, procurementReview, purchaseDetails, purchasingPage } from './purchasing-views.mjs';
import { createPurchasingUi } from './purchasing-ui.mjs';
import { advanceAgreement, createSession, saleItemSummary } from './demo-session.mjs';
import { createDemoUi, updateDemoSaveStatus } from './demo-ui.mjs';
import { refreshFieldError, setFieldRequired, validateForm } from './form-validation.mjs';
import { captureContext, restoreContext, sourceReturnLabel } from './ui-context.mjs';
import { createEditorDrafts } from './ui-drafts.mjs';
import { playMotion } from './ui-motion.mjs';
import { markScrollableTables } from './table-layout.mjs';
import {
  customerDetails, customerForm, customersPage, dashboard, escapeHtml, moduleInfo, money,
  orderDetails, reviewDialog, saleForm, saleItemRow, salesPage, shell, workbench,
} from './views.mjs';

const app = document.querySelector('#app');
bindSections(app, markScrollableTables);
const dialog = document.querySelector('#dialog');
let pendingNotice;
const session = createSession({
  storage: {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
  },
  onSaveStatus(status) {
    updateDemoSaveStatus(app, status);
    if (status.phase === 'saved' && pendingNotice) showNotice(pendingNotice);
    if (status.phase !== 'saved') {
      const notice = app.querySelector('[data-notice]');
      if (notice) notice.textContent = '';
    }
    pendingNotice = undefined;
  },
});

let filters = {};
let filterTimer;
let noticeTimer;
let dataGeneration = crypto.randomUUID();
let dialogTrigger;
let dialogTitle;
let dialogContent;
let dialogOptions;
let dialogCleanup;
const drafts = createEditorDrafts(dialog, () => session.role);
const dialogLayers = [];
history.scrollRestoration = 'manual';

const detailPages = {
  sales: { title: '订单详情', read: session.getSale },
  purchasing: { title: '采购合同详情', read: session.getPurchase },
  payments: {
    title: (id) => id.startsWith('actual-') ? '付款单详情' : '付款申请详情',
    read: (id) => id.startsWith('actual-') ? session.getActualPayment(id) : session.getPaymentApplication(id),
  },
  shipping: { title: '出运单详情', read: session.getShipment },
  receivables: { title: '结汇单详情', read: session.getReceivable },
  receipts: { title: '收款单详情', read: session.getReceipt },
  settlement: {
    title: (id) => id.startsWith('tax-') ? '实际退税详情' : id.startsWith('sale-') ? '结算提取' : '结算详情',
    read: (id) => id.startsWith('tax-') ? session.getTaxReceipt(id) :
      id.startsWith('sale-') ? session.getSale(id) : session.getSettlement(id),
  },
};

const financePages = new Set(['dashboard', 'receipts', 'settlement']);

function routeFromHash() {
  const [, page, id, extra] = location.hash.split('/');
  if (!Object.hasOwn(moduleInfo, page) || extra || (id && !Object.hasOwn(detailPages, page)) ||
    (financePages.has(page) && session.role !== 'owner')) return { page: 'workbench', title: '工作台' };

  if (id) {
    const detail = detailPages[page];
    try {
      const title = typeof detail.title === 'function' ? detail.title(id) : detail.title;
      return { page, id, title, document: detail.read(id) };
    } catch {
      return { page, title: moduleInfo[page].title };
    }
  }
  return { page, title: moduleInfo[page].title };
}

function nameForCustomer(id) {
  return session.listCustomers().find((customer) => customer.id === id)?.name ?? '—';
}

function render({ refreshResults = false, forceShell = false } = {}) {
  if (!refreshResults) settlement.stash();
  const route = routeFromHash();
  const target = '#/' + route.page + (route.id ? '/' + route.id : '');
  if (location.hash !== target) history.replaceState(null, '', target);

  const customers = session.listCustomers();
  const names = new Map(customers.map(({ id, name }) => [id, name]));
  const customerName = (id) => names.get(id) ?? '—';
  const activeFilters = { query: '', type: '', status: '', createdBy: '', date: '', ...filters[route.page] };
  let html;
  switch (route.page) {
    case 'workbench':
      html = workbench(session, customerName);
      break;
    case 'dashboard':
      html = dashboard(session, customerName, activeFilters, history.state?.cashKind);
      break;
    case 'customers':
      html = customersPage(customers, activeFilters);
      break;
    case 'sales':
      html = route.document
        ? orderDetails(session, route.document, customerName(route.document.customerId))
        : salesPage(session, customerName, activeFilters);
      break;
    case 'purchasing':
      html = route.document ? purchaseDetails(session, route.document) : purchasingPage(session, activeFilters);
      break;
    case 'payments':
      if (!route.document) html = paymentsPage(session, activeFilters);
      else html = route.id.startsWith('actual-') ? actualPaymentDetails(session, route.document) : paymentDetails(session, route.document);
      break;
    case 'shipping':
      html = route.document ? shipmentDetails(session, route.document) : shipmentsPage(session, activeFilters);
      break;
    case 'receivables':
      html = route.document ? receivableDetails(session, route.document) : receivablesPage(session, activeFilters);
      break;
    case 'receipts':
      html = route.document ? receiptDetails(session, route.document) : receiptsPage(session, activeFilters);
      break;
    case 'settlement':
      if (!route.document) html = settlementPage(session);
      else if (route.id.startsWith('tax-')) html = taxReceiptDetails(session, route.document);
      else if (route.id.startsWith('sale-')) {
        html = settlementReview(session, route.document, settlement.review(route.id));
      } else html = settlementDetails(session, route.document);
      break;
  }
  const tools = correctionTools(session, route);
  if (tools) {
    if (route.document.voided) html = '<a href="#/' + route.page + '">返回列表</a><h1>已作废 · ' +
      escapeHtml(route.document.number) + '</h1>' + tools + contractAttachments(route.document);
    else html = html.replace('</header>', () => '</header>' + tools);
  }
  if (!route.id && ['receipts','payments','settlement'].includes(route.page)) {
    html += voidedList(session, [route.page === 'settlement' ? 'taxReceipts' : route.page]);
  }
  if (refreshResults) {
    const view = document.createElement('template');
    view.innerHTML = html;
    const results = view.content.querySelector('[data-filter-results]');
    app.querySelector('[data-filter-results]').replaceWith(results);
    showSection();
    markScrollableTables(results);
    const counts = [...results.querySelectorAll('[data-result-count]')].map((table) => Number(table.dataset.resultCount));
    if (route.page === 'dashboard') showNotice('资金筛选已更新。');
    else if (counts.length) showNotice('找到 ' + counts.reduce((sum, count) => sum + count, 0) + ' 条记录。');
    return;
  }
  const origin = history.state?.origin;
  if (route.id && origin?.label && origin.role === session.role && history.state.generation === dataGeneration) {
    html = `<a class="back-link task-return" href="${escapeHtml(origin.hash)}" data-return-context>${origin.label}</a>` + html;
  }
  const outlet = app.querySelector('#main-content');
  if (!outlet || forceShell) app.innerHTML = shell(session, route, html);
  else {
    outlet.innerHTML = html;
    app.querySelector('.breadcrumb strong').textContent = route.title;
    for (const link of app.querySelectorAll('nav a[href^="#/"]')) {
      if (link.hash === '#/' + route.page) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    updateDemoSaveStatus(app, session.demoSaveStatus);
  }
  const taskFilter=app.querySelector('[data-task-filter]');
  if(taskFilter && history.state?.task){
    taskFilter.value=history.state.task;
    taskFilter.dispatchEvent(new Event('change',{bubbles:true}));
  }
  settlement.restoreAttachments();
  showSection();
  markScrollableTables(app.querySelector('#main-content'));
  document.title = route.title + ' · 外贸财务';
}

function applyFilters(form, delay = 0) {
  const page = form.dataset.form.slice('filter-'.length);
  const { query = '', ...fields } = Object.fromEntries(new FormData(form));
  clearTimeout(filterTimer);
  if (page === 'dashboard') {
    form.querySelector('.form-error').hidden = true;
    refreshFieldError(form.elements.to);
    try {
      dateRange(fields);
    } catch (error) {
      cashFormError(form, error.message, form.elements.to);
      return;
    }
  }
  filters[page] = { ...fields, query: query.trim() };
  const refresh = () => {
    if (form.isConnected && routeFromHash().page === page) render({ refreshResults: true });
  };
  if (delay) filterTimer = setTimeout(refresh, delay);
  else refresh();
}

function openDialog(title, content, options = {}) {
  clearTimeout(dialogCleanup);
  drafts.open();
  const wasOpen = dialog.open;
  if (wasOpen && options.returnToPrevious) dialogLayers.push({
    title: dialogTitle, content: dialogContent, options: dialogOptions,
    action: options.returnFocusAction ?? document.activeElement?.dataset.action, top: dialog.scrollTop,
  });
  dialogTitle = title;
  dialogContent = content;
  dialogOptions = options;
  dialog.innerHTML = `<header class="dialog-heading">
    <h2 id="dialog-title">${escapeHtml(title)}</h2>
    <button type="button" data-action="close-dialog" class="icon-button" aria-label="关闭窗口">×</button>
  </header><div class="dialog-body">${typeof content === 'function' ? content() : content}</div>`;
  const form=dialog.querySelector('form[data-form]');
  const prefix = { 'save-sale':'XS','save-customer':'WL','save-purchase':'CG','save-payment':'FK',
    'save-shipment':'CY','save-receivable':'JH','cash-receipt':'SK','exceptional-payment':'ZF','record-payment':'ZF',
    'new-tax-receipt':'TS','save-settlement':'JS' }[form?.dataset.form];
  if(prefix) {
    const field=form.elements.number ?? form.elements.code;
    if(field && !field.value && (!form.dataset.id || !form.dataset.form.startsWith('save-') || prefix==='JS')) {
      field.value=field.defaultValue=prefix+'-'+crypto.randomUUID().slice(0,8).toUpperCase();
    }
    const rate=form.querySelector('input[name=rate]');
    if(rate) {
      rate.title='1 原币折合人民币金额，外币请核对实际汇率';
      rate.placeholder='1 原币 = 多少人民币';
      if (['record-payment','exceptional-payment','cash-receipt'].includes(form.dataset.form)) {
        if (form.elements.currency?.value !== 'CNY' && !rate.readOnly) rate.value='';
      }
    }
  }
  options.initialize?.(form);
  drafts.restore(dialogTrigger?.dataset, options);
  dialog.inert = false;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  if (wasOpen) playMotion(dialog.querySelector('.dialog-body'), 'content');
  (dialog.querySelector('[autofocus]') ?? dialog.querySelector('button')).focus();
  markScrollableTables(dialog);
}

function closeDialog({ saveDraft = true, removeContents = false } = {}) {
  if (!dialog.open && !removeContents) return;
  drafts.close(saveDraft);
  dialog.close();
  dialog.inert = true;
  clearTimeout(dialogCleanup);
  if (removeContents) dialog.replaceChildren();
  else dialogCleanup = setTimeout(() => { if (!dialog.open) dialog.replaceChildren(); }, 145);
  if (dialogTrigger?.isConnected) dialogTrigger.focus({ preventScroll: true });
  dialogTrigger = undefined;
  dialogTitle = undefined;
  dialogContent = undefined;
  dialogOptions = undefined;
  dialogLayers.length = 0;
}

function dismissDialog() {
  const parent = dialogLayers.pop();
  if (!parent) {
    closeDialog();
    return;
  }
  const { title, content, options, action, top } = parent;
  openDialog(title, content, { ...options, returnToPrevious: false });
  dialog.scrollTop = top;
  [...dialog.querySelectorAll('[data-action]')].find((button) => button.dataset.action === action)?.focus({ preventScroll: true });
}

function showSaleForm(id, customerId) {
  const sale = id ? session.getSale(id) : { customerId };
  if (id && !sale.editable) return;
  openDialog(id ? '编辑销售订单' : '新建销售订单', saleForm(session.listCustomers(), session.role, sale), {
    captureDraft: saleItems,
    onDraftField(field) {
      if (field.name === 'advanceBasis') updateAdvanceFields(field.form);
    },
    restoreDraft(form, items) {
      form.querySelector('[data-sale-items]').innerHTML = items.map(saleItemRow).join('');
      updateAdvanceFields(form);
      updateItemSummary(form);
    },
  });
}

function showCustomerForm(id, options) {
  const customer = id ? session.listCustomers().find((item) => item.id === id) : undefined;
  if (id && !customer?.editable) return;
  openDialog(id ? '编辑往来单位' : '新建往来单位', customerForm(customer), options);
}

const documentTypes = {
  sale: { title: '销售审批', read: session.getSale, approve: session.approveSale, reject: session.rejectSale },
  purchase: { title: '采购审批', read: session.getPurchase, approve: session.approvePurchase, reject: session.rejectPurchase },
  shipment: { read: session.getShipment },
  receivable: { read: session.getReceivable },
  receipt: { read: session.getReceipt },
  actual: { read: session.getActualPayment },
  tax: { read: session.getTaxReceipt },
  payment: { title: '付款审批', read: session.getPaymentApplication,
    approve: session.approvePaymentApplication, reject: session.rejectPaymentApplication },
};

function typeFor(id) {
  return documentTypes[id.split('-')[0]];
}

function openReview(id) {
  const type = typeFor(id);
  const doc = type.read(id);
  if (!doc.reviewable) return;
  const content = doc.customerId ? reviewDialog(session, doc, nameForCustomer(doc.customerId)) : procurementReview(session, doc);
  openDialog(type.title, content, {
    restoreDraft(form) {
      if (form.elements.reason.value) showRejectionField();
    },
  });
}

function showRejectionField() {
  const field = dialog.querySelector('[data-rejection]');
  const decision = dialog.querySelector('[data-decision]');
  field.hidden = false;
  decision.hidden = true;
  decision.querySelector('[value="approve"]').disabled = true;
  dialog.querySelector('[data-confirm-rejection]').hidden = false;
  const reason = field.querySelector('textarea');
  reason.required = true;
  reason.focus();
  playMotion(field, 'insert');
}

function downloadAttachment({ id, index, record }) {
  const doc = typeFor(id).read(id);
  const source = record ? doc.records.find((actual) => actual.id === record) : doc;
  downloadFile(source?.attachments[Number(index)]);
}

function downloadFile(file) {
  if (!(file instanceof Blob)) return;
  const href = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = href;
  link.download = file.name || '附件';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1_000);
}

function showNotice(message) {
  const notice = app.querySelector('[data-notice]');
  clearTimeout(noticeTimer);
  notice.textContent = message;
  playMotion(notice, 'feedback');
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 5_500);
}

function finish(message, page, clearFilters, { focusId, forceShell = false } = {}) {
  const previousHash = location.hash;
  const target = page ? '#/' + page : previousHash;
  const context = captureContext(dialogTrigger ?? document.activeElement);
  closeDialog({ saveDraft: false, removeContents: forceShell });
  if (clearFilters) delete filters[clearFilters];
  if (target === previousHash && page?.startsWith('sales/')) {
    const view = /采购|付款申请/.test(message) ? '1' : /出运|结汇草稿/.test(message) ? '2' : '0';
    history.replaceState({...history.state,view},'',location.hash);
  }
  if (target !== previousHash) {
    changeRoute(target, context, session.role);
  }
  if (page==='payments' && message.includes('申请')) history.replaceState({...history.state,view:'1'},'',location.hash);
  render({ forceShell });
  restoreContext(target === previousHash && !forceShell ? context : null, focusId && document.getElementById(focusId));
  // A successful edit can still fail when the browser writes its attachments.
  const { phase } = session.demoSaveStatus;
  if (phase === 'saving') pendingNotice = message;
  else if (phase === 'saved' || phase === 'empty') showNotice(message);
}

function finishReplacement(message) {
  dataGeneration = crypto.randomUUID();
  settlement.reset();
  drafts.clear();
  clearTimeout(filterTimer);
  filters = {};
  history.replaceState(null, '', location.hash);
  finish(message, 'workbench', undefined, { forceShell: true });
}

function saveCustomer(form, input) {
  const id = form.dataset.id;
  const savedId = id ? session.updateCustomer(id, input) : session.createCustomer(input);
  if (dialogOptions?.afterCustomerSave) {
    const continueEditing = dialogOptions.afterCustomerSave;
    drafts.close(false);
    continueEditing(savedId);
    return;
  }
  delete filters.customers;
  finish(id ? '往来单位已更新。' : '往来单位已保存。', 'customers');
}

function saleItems(form) {
  return Array.from(form.querySelectorAll('[data-sale-item]'), (row) => ({
    id: row.dataset.id,
    name: row.querySelector('[name="itemName"]').value,
    quantity: row.querySelector('[name="itemQuantity"]').value,
    amount: row.querySelector('[name="itemAmount"]').value,
  }));
}

function updateAdvanceFields(form) {
  const { amount, advanceBasis, advanceRate, advanceAmount } = form.elements;
  const byAmount = advanceBasis.value === 'amount';
  advanceRate.readOnly = byAmount;
  advanceAmount.readOnly = !byAmount;
  const calculatedField = byAmount ? advanceRate : advanceAmount;

  try {
    const agreement = advanceAgreement(amount.value, {
      advanceBasis: advanceBasis.value, advanceRate: advanceRate.value, advanceAmount: advanceAmount.value,
    });
    calculatedField.value = agreement[calculatedField.name] ?? '';
  } catch {
    calculatedField.value = '';
  }
}

function updateItemSummary(form) {
  const total = form.querySelector('[data-item-total]');
  const mismatch = form.querySelector('[data-item-mismatch]');
  try {
    const summary = saleItemSummary(form.elements.amount.value, saleItems(form));
    total.hidden = summary.itemTotal === null;
    total.textContent = total.hidden ? '' : '明细合计 ' + money(summary.itemTotal, form.elements.currency.value);
    mismatch.hidden = !summary.itemTotalMismatch;
  } catch {
    total.hidden = true;
    total.textContent = '';
    mismatch.hidden = true;
  }
}

function saveSale(form, data, intent) {
  const id = form.dataset.id;
  const indicesToRemove = new Set(data.getAll('removeAttachment'));
  const existing = id ? session.getSale(id).attachments.filter((_, index) => !indicesToRemove.has(String(index))) : [];
  const input = {
    ...Object.fromEntries(data), attachments: [...existing, ...form.elements.attachments.files], items: saleItems(form),
  };
  const submit = intent === 'submit';
  if (id) session.updateSale(id, input, { submit });
  else session.createSale(input, { submit });
  delete filters.sales;
  const message = submit ? '销售订单已提交，等待老板审批。' : (id ? '订单修改已保存。' : '草稿已保存。');
  finish(message, id ? 'sales/' + id : 'sales');
}

function reviewDocument(id, intent, reason) {
  const type = typeFor(id);
  if (intent === 'reject') type.reject(id, reason);
  else if (intent === 'approve') type.approve(id);
  else return;
  finish(intent === 'reject' ? '申请已驳回，申请人可查看原因。' : '审批通过。');
}

const procurement = createPurchasingUi(session, { openDialog, finish });
const shipping = createShippingUi(session, { openDialog, finish, downloadFile });
const cash = createCashUi(session, { openDialog, finish });
const settlement = createSettlementUi(session, { openDialog, finish, downloadFile });
const demo = createDemoUi(session, { openDialog, downloadFile, finishReplacement });
const corrections = correctionUi(session, { openDialog, finish, routeFromHash });
const documentForms = { ...corrections.forms, ...procurement.forms, ...shipping.forms, ...cash.forms, ...settlement.forms };

function changeRoute(target, context, role, trigger, editor) {
  const hash = location.hash;
  const current = history.state ?? {};
  const leaving = { ...current, context, reopenEditor: editor, generation: dataGeneration };
  const next = { generation: dataGeneration };
  if (trigger?.dataset.focusId === 'cash-movements') next.cashKind = trigger.dataset.kind ?? '';
  if (trigger?.hasAttribute('data-return-context') && current.origin?.hash === target &&
    current.origin.role === role && current.generation === dataGeneration) {
    Object.assign(next, current.origin.state);
  } else {
    const label = editor ? '返回' + editor.title : sourceReturnLabel(hash, target);
    if (hash.startsWith(target + '/') && trigger?.classList.contains('back-link') && current.origin?.hash === target) {
      Object.assign(next, current.origin.state);
    } else if (target.startsWith(hash + '/') || label) {
      next.origin = { hash, label, role, state: leaving };
    }
  }
  history.replaceState(leaving, '', hash);
  history.pushState(next, '', target);
}

function restoreRoute(explicitFocus) {
  const state = history.state;
  const current = state?.generation === dataGeneration ? state : undefined;
  const focus = restoreContext(current?.context, explicitFocus);
  const editor = current?.reopenEditor;
  if (editor?.role === session.role && focus instanceof HTMLButtonElement) {
    history.replaceState({ ...current, reopenEditor: undefined }, '', location.hash);
    focus.click();
    if (!dialog.open) return;
    const link = [...dialog.querySelectorAll('a[data-reopen-editor]')]
      .find((candidate) => candidate.hash === editor.hash && candidate.textContent.trim() === editor.label);
    for (let detail = link?.closest('details'); detail; detail = detail.parentElement?.closest('details')) {
      detail.open = true;
    }
    link?.focus({ preventScroll: true });
    dialog.scrollTop = editor.top;
  }
}

const actions = {
  ...corrections.actions,
  ...procurement.actions,
  ...shipping.actions,
  ...cash.actions,
  ...settlement.actions,
  ...demo.actions,
  'reset'() {
    session.reset();
    finishReplacement('演示已重置。');
  },
  'discard-editor-draft'() {
    const title = dialogTitle;
    const content = dialogContent;
    const options = dialogOptions;
    drafts.close(false);
    openDialog(title, content, { ...options, returnToPrevious: false });
  },
  'cash-movements'({ dataset }) {
    history.replaceState({ ...history.state, cashKind: dataset.kind ?? '' }, '', location.hash);
    showSection('0');
    const current = document.getElementById('cash-movements');
    const view = document.createElement('template');
    const activeFilters = filters.dashboard ?? {};
    view.innerHTML = cashMovements(session, activeFilters, history.state.cashKind);
    current.replaceWith(view.content.querySelector('#cash-movements'));
    const movements = document.getElementById('cash-movements');
    markScrollableTables(movements);
    movements.focus();
    movements.scrollIntoView({ block: 'start' });
  },
  'new-customer': () => showCustomerForm(),
  'new-sale-customer'() {
    openDialog('新建客户', customerForm({type:'customer'},{fixedType:true}), {
      returnToPrevious: true,
      returnFocusAction: 'new-sale-customer',
      afterCustomerSave(id) {
        dismissDialog();
        const saleCustomer=dialog.querySelector('[name=customerId]');
        if(!saleCustomer){showSaleForm(null,id);return;}
        if(![...saleCustomer.options].some(o=>o.value===id))saleCustomer.add(new Option(nameForCustomer(id),id));
        saleCustomer.value=id;
        saleCustomer.focus();
      },
    });
  },
  'new-receipt-customer'() {
    openDialog('新建客户',customerForm({type:'customer'},{fixedType:true}),{
      returnToPrevious:true,returnFocusAction:'new-receipt-customer',draftScope:()=> 'receiptCustomer',
      afterCustomerSave(id){
        dismissDialog();
        const customer=dialog.querySelector('select[name=customerId]');
        customer.add(new Option(nameForCustomer(id),id));
        customer.value=id;
        customer.dispatchEvent(new Event('input',{bubbles:true}));
        customer.dispatchEvent(new Event('change',{bubbles:true}));
        customer.focus();
      },
    });
  },
  'new-payee'() {
    openDialog('新建收款方',customerForm({type:'forwarder'}),{
      returnToPrevious:true,returnFocusAction:'new-payee',draftScope:()=> 'payee',
      afterCustomerSave(id){
        dismissDialog();
        const payee=dialog.querySelector('select[name=payeeId]');
        if(![...payee.options].some(o=>o.value===id)) payee.add(new Option(nameForCustomer(id),id));
        payee.value=id;
        payee.dispatchEvent(new Event('change',{bubbles:true}));
        payee.focus();
      },
    });
  },
  'new-supplier'() {
    openDialog('新建供应商', customerForm({ type: 'supplier' }, { fixedType: true }), {
      returnToPrevious: true,
      returnFocusAction: 'new-supplier',
      draftScope: () => 'supplier',
      afterCustomerSave(id) {
        // Restore the purchase first. Selecting afterwards overrides only the
        // previous supplier and counts as an edit even in a blank purchase.
        dismissDialog();
        const supplier = dialog.querySelector('[name="supplierId"]');
        supplier.value = id;
        delete supplier.dataset.draftReselect;
        supplier.form.querySelector('[data-purchase-upstream-notice]').textContent = '已选中新供应商。';
        supplier.focus();
      },
    });
  },
  'edit-customer': (button) => showCustomerForm(button.dataset.id),
  'view-customer'(button) {
    const customer = session.listCustomers().find((item) => item.id === button.dataset.id);
    if (customer) openDialog('往来单位详情', customerDetails(customer)+historyDetails(session,customer.id));
  },
  'review-order-receipts'({ dataset }) {
    const choices = session.listFinanceTasks().receivables.filter(r => r.saleId === dataset.id && r.hasReceipt);
    if (choices.length === 1) {
      cash.actions['review-cash-collections']({ dataset: { id: choices[0].id, kind: 'receipt' } });
      return;
    }
    openDialog('选择结汇单', choices.map(r => `<p>
      <button class="button secondary" data-action="review-cash-collections" data-kind="receipt"
        data-id="${escapeHtml(r.id)}">${escapeHtml(r.number)} · 未核销 ${money(r.outstandingAmount, r.currency)}</button>
    </p>`).join(''));
  },
  'new-sale': () => showSaleForm(),
  'edit-sale': (button) => showSaleForm(button.dataset.id),
  'add-sale-item'(button) {
    const list = button.form.querySelector('[data-sale-items]');
    list.insertAdjacentHTML('beforeend', saleItemRow());
    list.lastElementChild.querySelector('input').focus();
    playMotion(list.lastElementChild, 'insert');
  },
  'remove-sale-item'(button) {
    const form = button.form;
    const row = button.closest('[data-sale-item]');
    const neighbor = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    updateItemSummary(form);
    (neighbor?.querySelector('input') ?? form.querySelector('[data-action="add-sale-item"]')).focus();
  },
  'review': (button) => openReview(button.dataset.id),
  'show-rejection': showRejectionField,
  'close-dialog': dismissDialog,
  'download': (button) => downloadAttachment(button.dataset),
  'clear-filters'(button) {
    for (const control of button.form.querySelectorAll('input, select')) control.value = '';
    if (button.form.dataset.form === 'filter-dashboard') history.replaceState({ ...history.state, cashKind: '' }, '', location.hash);
    applyFilters(button.form);
  },
};

document.addEventListener('click', (event) => {
  if (!event.target.closest('.toolbox summary')) document.querySelector('.toolbox[open]')?.removeAttribute('open');
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    document.querySelector('main').focus();
    return;
  }

  const link = event.target.closest('a[href^="#/"]');
  if (link && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault();
    const wasOpen = dialog.open;
    const context = captureContext(wasOpen ? dialogTrigger : link);
    const editor = wasOpen && link.hasAttribute('data-reopen-editor') ? {
      title: dialogTitle, hash: link.hash, label: link.textContent.trim(), top: dialog.scrollTop, role: session.role,
    } : undefined;
    const sameRoute = link.hash === location.hash;
    closeDialog({ removeContents: !sameRoute });
    if (!sameRoute) changeRoute(link.hash, context, session.role, link, editor);
    if(link.dataset.focusId==='cash-movements')history.replaceState({...history.state,view:'0'},'',location.hash);
    if (sameRoute && link.dataset.focusId === 'cash-movements') {
      actions['cash-movements'](link);
      return;
    }
    render();
    const explicitFocus = link.dataset.focusId && document.getElementById(link.dataset.focusId);
    if (sameRoute && link.closest('nav')) restoreContext();
    else restoreRoute(explicitFocus);
    playMotion(app.querySelector('#main-content h1'), 'content');
    return;
  }

  const button = event.target.closest('button[data-action]');
  if (button && !button.closest('dialog:not([open])')) {
    if (!dialog.open) dialogTrigger = button;
    actions[button.dataset.action]?.(button);
    if (!dialog.open) dialogTrigger = undefined;
  }
});

document.addEventListener('change', (event) => {
  if(event.target.matches('[data-task-filter]')){
    history.replaceState({...history.state,task:event.target.value},'',location.hash);
    for(const row of app.querySelectorAll('[data-task]')) row.hidden=event.target.value!=='全部' && row.dataset.task!==event.target.value;
  }
  if (event.target.matches('[data-role]')) {
    closeDialog({ saveDraft: false, removeContents: true });
    drafts.clear();
    settlement.reset();
    session.setRole(event.target.value);
    clearTimeout(filterTimer);
    filters = {};
    history.replaceState(null, '', location.hash);
    render({ forceShell: true });
    document.querySelector('[data-role]').focus();
    showNotice('当前身份已切换为' + event.target.selectedOptions[0].textContent + '。');
  }
  if (event.target.form?.matches('.filters') && event.target.matches('select, input[type="date"]')) {
    applyFilters(event.target.form);
    return;
  }
  if (event.target.matches('[data-currency]') && event.target.form.dataset.form !== 'save-purchase') {
    const rate = event.target.form.elements.rate;
    rate.readOnly = event.target.value === 'CNY';
    rate.value = rate.readOnly ? '1' : '';
    if (event.target.form.dataset.form === 'save-sale') updateItemSummary(event.target.form);
  }
  if (event.target.matches('[name="advanceBasis"]')) updateAdvanceFields(event.target.form);
  procurement.change(event.target);
  shipping.change(event.target);
  cash.change(event.target);
  settlement.change(event.target);
  demo.change(event.target);
});

document.addEventListener('input', ({ target, isComposing }) => {
  if (target.matches('.filters input[type="search"]') && !isComposing) applyFilters(target.form, 140);
  if (target.form?.dataset.form === 'settlement-options') refreshFieldError(target);
});

document.addEventListener('compositionstart', ({ target }) => {
  if (target.matches('.filters input[type="search"]')) clearTimeout(filterTimer);
});

document.addEventListener('compositionend', ({ target }) => {
  if (target.matches('.filters input[type="search"]')) applyFilters(target.form, 140);
});

dialog.addEventListener('input', ({ target }) => {
  procurement.input(target);
  shipping.input(target);
  cash.input?.(target);
  const form = target.form;
  if (form?.dataset.form === 'save-sale') {
    if (['amount', 'advanceRate', 'advanceAmount'].includes(target.name)) updateAdvanceFields(form);
    const row = target.closest('[data-sale-item]');
    if (row) {
      const fields = Array.from(row.querySelectorAll('input'));
      const required = fields.some((field) => field.value.trim());
      for (const field of fields) setFieldRequired(field, required);
    }
    if (target.name === 'amount' || row) updateItemSummary(form);
  }
  refreshFieldError(target);
});

dialog.addEventListener('change', ({ target }) => {
  delete target.dataset.draftReselect;
  refreshFieldError(target);
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  if (form.closest('dialog:not([open])')) return;
  if (form.matches('.filters')) {
    applyFilters(form);
    return;
  }

  const message = form.querySelector('.form-error');
  if (message) message.hidden = true;
  if (!validateForm(form)) return;
  const data = new FormData(form);
  const intent = event.submitter?.value;
  try {
    switch (form.dataset.form) {
      case 'save-customer':
        saveCustomer(form, Object.fromEntries(data));
        break;
      case 'save-sale':
        saveSale(form, data, intent);
        break;
      case 'review-document':
        reviewDocument(form.dataset.id, intent, data.get('reason'));
        break;
      default:
        await documentForms[form.dataset.form]?.(form, data, intent);
    }
  } catch (error) {
    cashFormError(form, error.message);
  }
});

dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  dismissDialog();
});

window.addEventListener('hashchange', () => {
  closeDialog({ removeContents: true });
  render();
  restoreRoute();
});

render();
