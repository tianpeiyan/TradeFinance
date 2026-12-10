import './style.css';
import { createSession } from './demo-session.mjs';
import {
  customerDetails, customerForm, customersPage, dashboard, escapeHtml, moduleInfo,
  orderDetails, reviewDialog, saleForm, salesPage, shell, upcoming, workbench,
} from './views.mjs';

const session = createSession();
const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');

let notice = '';
let filters = {};
let returnToSale = false;

function routeFromHash() {
  const [, page, saleId, extra] = location.hash.split('/');
  if (!Object.hasOwn(moduleInfo, page) || extra || (saleId && page !== 'sales') ||
    (page === 'dashboard' && session.role !== 'owner')) return { page: 'workbench' };

  if (saleId) {
    try {
      return { page, saleId, sale: session.getSale(saleId) };
    } catch {
      return { page: 'sales' };
    }
  }
  return { page };
}

function nameForCustomer(id) {
  return session.listCustomers().find((customer) => customer.id === id)?.name ?? '—';
}

function render() {
  const route = routeFromHash();
  const target = '#/' + route.page + (route.saleId ? '/' + route.saleId : '');
  if (location.hash !== target) history.replaceState(null, '', target);

  const activeFilters = { query: '', type: '', status: '', createdBy: '', date: '', ...filters[route.page] };
  let html;
  switch (route.page) {
    case 'workbench':
      html = workbench(session, nameForCustomer);
      break;
    case 'dashboard':
      html = dashboard(session, nameForCustomer);
      break;
    case 'customers':
      html = customersPage(session.listCustomers(), activeFilters);
      break;
    case 'sales':
      html = route.sale
        ? orderDetails(session, route.sale, nameForCustomer(route.sale.customerId))
        : salesPage(session, nameForCustomer, activeFilters);
      break;
    default:
      html = upcoming(moduleInfo[route.page]);
  }
  app.innerHTML = shell(session, route, html, notice);
  const pageTitle = route.saleId ? '订单详情' : moduleInfo[route.page].title;
  document.title = pageTitle + ' · 外贸财务';
}

function openDialog(title, content) {
  dialog.innerHTML = `<header class="dialog-heading">
    <h2 id="dialog-title">${escapeHtml(title)}</h2>
    <button type="button" data-action="close-dialog" class="icon-button" aria-label="关闭窗口">×</button>
  </header><div class="dialog-body">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  else (dialog.querySelector('[autofocus]') ?? dialog.querySelector('button')).focus();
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

function openReview(id) {
  const sale = session.getSale(id);
  if (sale.reviewable) openDialog('销售审批', reviewDialog(session, sale, nameForCustomer(sale.customerId)));
}

function showRejectionField() {
  const field = dialog.querySelector('[data-rejection]');
  field.hidden = false;
  dialog.querySelector('[data-decision]').hidden = true;
  dialog.querySelector('[data-confirm-rejection]').hidden = false;
  const reason = field.querySelector('textarea');
  reason.required = true;
  reason.focus();
}

function downloadAttachment(id, index) {
  const file = session.getSale(id).attachments[Number(index)];
  if (!file) return;

  const href = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = href;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1_000);
}

function finish(message, page) {
  closeDialog();
  notice = message;
  if (page) history.pushState(null, '', '#/' + page);
  render();
  document.querySelector('main').focus();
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

function saveSale(form, data, intent) {
  const id = form.dataset.id;
  const indicesToRemove = new Set(data.getAll('removeAttachment'));
  const existing = id ? session.getSale(id).attachments.filter((_, index) => !indicesToRemove.has(String(index))) : [];
  const input = {
    ...Object.fromEntries(data), attachments: [...existing, ...form.elements.attachments.files],
  };
  const submit = intent === 'submit';
  if (id) session.updateSale(id, input, { submit });
  else session.createSale(input, { submit });
  delete filters.sales;
  const message = submit ? '销售订单已提交，等待老板审批。' : (id ? '订单修改已保存。' : '草稿已保存。');
  finish(message, id ? 'sales/' + id : 'sales');
}

function reviewSale(id, intent, reason) {
  if (intent === 'reject') session.rejectSale(id, reason);
  else session.approveSale(id);
  finish(intent === 'reject' ? '销售订单已驳回，申请人可查看原因。' : '审批通过，合同已计入有效合同金额。');
}

const actions = {
  'reset'() {
    session.reset();
    filters = {};
    finish('演示已重置。', 'workbench');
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
  'review': (button) => openReview(button.dataset.id),
  'show-rejection': showRejectionField,
  'close-dialog': closeDialog,
  'download': (button) => downloadAttachment(button.dataset.id, button.dataset.index),
  'clear-filters'() {
    delete filters[routeFromHash().page];
    render();
    document.querySelector('.filters input').focus();
  },
};

document.addEventListener('click', (event) => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    document.querySelector('main').focus();
    return;
  }

  const button = event.target.closest('button[data-action]');
  if (button) actions[button.dataset.action](button);
});

document.addEventListener('change', (event) => {
  if (event.target.matches('[data-role]')) {
    closeDialog();
    session.setRole(event.target.value);
    notice = '';
    filters = {};
    render();
    document.querySelector('[data-role]').focus();
  }
  if (event.target.matches('[data-currency]')) {
    const rate = event.target.form.elements.rate;
    rate.readOnly = event.target.value === 'CNY';
    rate.value = rate.readOnly ? '1' : '';
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const data = new FormData(form);
  const intent = event.submitter?.value;

  if (form.dataset.form.startsWith('filter-')) {
    const page = form.dataset.form.slice('filter-'.length);
    filters[page] = { ...Object.fromEntries(data), query: data.get('query').trim() };
    render();
    document.querySelector('.filters input').focus();
    return;
  }

  try {
    switch (form.dataset.form) {
      case 'save-customer':
        saveCustomer(form, Object.fromEntries(data));
        break;
      case 'save-sale':
        saveSale(form, data, intent);
        break;
      case 'review-sale':
        reviewSale(form.dataset.id, intent, data.get('reason'));
        break;
    }
  } catch (error) {
    const message = form.querySelector('.form-error');
    message.textContent = error.message;
    message.hidden = false;
  }
});

dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeDialog();
});

window.addEventListener('hashchange', () => {
  closeDialog();
  notice = '';
  render();
  document.querySelector('main').focus();
});

render();
