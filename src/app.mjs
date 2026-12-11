import './style.css';
import { actualPaymentDetails, receiptDetails, receiptsPage } from './cash-views.mjs';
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
import {
  customerDetails, customerForm, customersPage, dashboard, escapeHtml, moduleInfo, money,
  orderDetails, reviewDialog, saleForm, saleItemRow, salesPage, shell, upcoming, workbench,
} from './views.mjs';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const session = createSession({
  storage: {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
  },
  onSaveStatus: (status) => updateDemoSaveStatus(app, status),
});

let filters = {};
let filterTimer;
let returnToSale = false;

const detailPages = {
  sales: { title: '订单详情', read: session.getSale },
  purchasing: { title: '采购详情', read: session.getPurchase },
  payments: {
    title: (id) => id.startsWith('actual-') ? '实际付款详情' : '付款申请详情',
    read: (id) => id.startsWith('actual-') ? session.getActualPayment(id) : session.getPaymentApplication(id),
  },
  shipping: { title: '出运详情', read: session.getShipment },
  receivables: { title: '结汇详情', read: session.getReceivable },
  receipts: { title: '收款详情', read: session.getReceipt },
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

function render({ refreshResults = false } = {}) {
  const route = routeFromHash();
  const target = '#/' + route.page + (route.id ? '/' + route.id : '');
  if (location.hash !== target) history.replaceState(null, '', target);

  const activeFilters = { query: '', type: '', status: '', createdBy: '', date: '', ...filters[route.page] };
  let html;
  switch (route.page) {
    case 'workbench':
      html = workbench(session, nameForCustomer);
      break;
    case 'dashboard':
      html = dashboard(session, nameForCustomer, activeFilters);
      break;
    case 'customers':
      html = customersPage(session.listCustomers(), activeFilters);
      break;
    case 'sales':
      html = route.document
        ? orderDetails(session, route.document, nameForCustomer(route.document.customerId))
        : salesPage(session, nameForCustomer, activeFilters);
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
        const { preview, lastTaxId } = settlement.review(route.id);
        html = settlementReview(session, route.document, preview, lastTaxId);
      } else html = settlementDetails(session, route.document);
      break;
    default:
      html = upcoming(moduleInfo[route.page]);
  }
  if (refreshResults) {
    const view = document.createElement('template');
    view.innerHTML = html;
    app.querySelector('[data-filter-results]').replaceWith(view.content.querySelector('[data-filter-results]'));
    return;
  }
  app.innerHTML = shell(session, route, html);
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

function openDialog(title, content) {
  dialog.innerHTML = `<header class="dialog-heading">
    <h2 id="dialog-title">${escapeHtml(title)}</h2>
    <button type="button" data-action="close-dialog" class="icon-button" aria-label="关闭窗口">×</button>
  </header><div class="dialog-body">${content}</div>`;
  const form = dialog.querySelector('form[data-form]');
  if (form) form.noValidate = true;
  if (!dialog.open) dialog.showModal();
  else {
    dialog.scrollTop = 0;
    (dialog.querySelector('[autofocus]') ?? dialog.querySelector('button')).focus();
  }
}

function closeDialog() {
  if (dialog.open) dialog.close();
  dialog.replaceChildren();
  returnToSale = false;
}

function showSaleForm(id, customerId) {
  const sale = id ? session.getSale(id) : { customerId };
  if (id && !sale.editable) return;
  openDialog(id ? '编辑销售订单' : '新建销售订单', saleForm(session.listCustomers(), session.role, sale));
}

function showCustomerForm(id) {
  const customer = id ? session.listCustomers().find((item) => item.id === id) : undefined;
  if (id && !customer?.editable) return;
  openDialog(id ? '编辑客户资料' : '新建客户', customerForm(customer));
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
  openDialog(type.title, content);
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

function finish(message, page, clearFilters) {
  closeDialog();
  if (clearFilters) delete filters[clearFilters];
  if (page) history.pushState(null, '', '#/' + page);
  render();
  document.querySelector('main').focus();
  const notice = app.querySelector('[data-notice]');
  requestAnimationFrame(() => {
    notice.textContent = message;
    setTimeout(() => { notice.textContent = ''; }, 3_500);
  });
}

function finishReplacement(message) {
  settlement.reset();
  shipping.resetAdjustmentForms();
  clearTimeout(filterTimer);
  filters = {};
  finish(message, 'workbench');
}

function saveCustomer(form, input) {
  const id = form.dataset.id;
  const savedId = id ? session.updateCustomer(id, input) : session.createCustomer(input);
  if (returnToSale) {
    returnToSale = false;
    showSaleForm(null, savedId);
    return;
  }
  delete filters.customers;
  finish(id ? '客户资料已更新。' : '客户已保存，可在销售订单中引用。', 'customers');
}

function saleItems(form) {
  return Array.from(form.querySelectorAll('[data-sale-item]'), (row) => ({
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
const shipping = createShippingUi(session, { dialog, openDialog, finish, downloadFile });
const cash = createCashUi(session, { dialog, openDialog, finish });
const settlement = createSettlementUi(session, { openDialog, finish, downloadFile });
const demo = createDemoUi(session, { openDialog, downloadFile, finishReplacement });
const documentForms = { ...procurement.forms, ...shipping.forms, ...cash.forms, ...settlement.forms };

const actions = {
  ...procurement.actions,
  ...shipping.actions,
  ...cash.actions,
  ...settlement.actions,
  ...demo.actions,
  'reset'() {
    session.reset();
    finishReplacement('演示已重置。');
  },
  'new-customer': () => showCustomerForm(),
  'new-sale-customer'() {
    returnToSale = true;
    showCustomerForm();
  },
  'edit-customer': (button) => showCustomerForm(button.dataset.id),
  'view-customer'(button) {
    const customer = session.listCustomers().find((item) => item.id === button.dataset.id);
    if (customer) openDialog('客户详情', customerDetails(customer));
  },
  'new-sale': () => showSaleForm(),
  'edit-sale': (button) => showSaleForm(button.dataset.id),
  'add-sale-item'(button) {
    const list = button.form.querySelector('[data-sale-items]');
    list.insertAdjacentHTML('beforeend', saleItemRow());
    list.lastElementChild.querySelector('input').focus();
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
  'close-dialog': closeDialog,
  'download': (button) => downloadAttachment(button.dataset),
  'clear-filters'(button) {
    for (const control of button.form.querySelectorAll('input, select')) control.value = '';
    applyFilters(button.form);
  },
};

document.addEventListener('click', (event) => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    document.querySelector('main').focus();
    return;
  }

  const link = event.target.closest('a[href^="#/"]');
  if (link && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault();
    closeDialog();
    if (link.hash !== location.hash) history.pushState(null, '', link.hash);
    render();
    (document.getElementById(link.dataset.focusId) ?? document.querySelector('main')).focus();
    return;
  }

  const button = event.target.closest('button[data-action]');
  if (button) actions[button.dataset.action](button);
});

document.addEventListener('change', (event) => {
  if (event.target.matches('[data-role]')) {
    closeDialog();
    shipping.resetAdjustmentForms();
    session.setRole(event.target.value);
    filters = {};
    render();
    document.querySelector('[data-role]').focus();
  }
  if (event.target.form?.matches('.filters') && event.target.matches('select, input[type="date"]')) {
    applyFilters(event.target.form);
    return;
  }
  if (event.target.matches('[data-currency]')) {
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

document.addEventListener('input', ({ target }) => {
  if (target.matches('.filters input[type="search"]')) applyFilters(target.form, 180);
  if (target.form?.dataset.form === 'settlement-options') refreshFieldError(target);
});

dialog.addEventListener('input', ({ target }) => {
  procurement.input(target);
  shipping.input(target);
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

dialog.addEventListener('change', ({ target }) => refreshFieldError(target));

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  if (form.matches('.filters')) {
    applyFilters(form);
    return;
  }

  const message = form.querySelector('.form-error');
  message.hidden = true;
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
        documentForms[form.dataset.form]?.(form, data, intent);
    }
  } catch (error) {
    if (Object.hasOwn(cash.forms, form.dataset.form) || Object.hasOwn(settlement.forms, form.dataset.form)) {
      cashFormError(form, error.message);
    } else {
      message.textContent = error.message;
      message.hidden = false;
    }
  }
});

dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeDialog();
});

window.addEventListener('hashchange', () => {
  closeDialog();
  render();
  document.querySelector('main').focus();
});

render();
