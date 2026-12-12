import { centsInput } from './cash-fields.mjs';
import { decimalUnits, sumCents, toAmount } from './money.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { paymentLineOptions, paymentPreview, previewPaymentLines, setPaymentLines } from './payment-line-ui.mjs';
import { readDraftFields } from './ui-drafts.mjs';
import { playMotion } from './ui-motion.mjs';
import { action, e, money, options, requiredLabel } from './view-components.mjs';

let nextFundingLabel = 0;

function select(label, field, required = true) {
  const id = 'funding-field-' + ++nextFundingLabel;
  return `<div class="field${field === 'applicationLine' ? ' full-width' : ''}" data-funding-control><label for="${id}">${requiredLabel(label, required)}</label>
    <select id="${id}" data-funding-field="${field}"${required ? ' required' : ''}></select></div>`;
}
const amountInput = (label, field) =>
  `<label>${requiredLabel(label)}<input data-funding-field="${field}" ${centsInput} required></label>`;
const field = (parent, name) => parent.querySelector(`[data-funding-field="${name}"]`);
const choice = (prompt, items) => [['', prompt], ...items];
const headings = { receipt: '订单分配和应收核销', payment: '实付归属' };

function collectionRow() {
  return `<div class="form-grid funding-collection-row" data-funding-collection data-draft-row>
    ${select('已确认应收', 'receivableId')}${amountInput('核销金额', 'collectionAmount')}
    ${action('移除应收', 'remove-funding-collection', null, 'quiet')}
  </div>`;
}

function fundingRow(kind) {
  return `<fieldset class="sale-form-group funding-row" data-funding-row data-draft-row>
    <legend></legend><div class="form-grid">
      ${kind === 'payment' ? select('付款性质', 'type') : ''}
      ${select('销售订单', 'saleId')}${amountInput('分配金额', 'allocationAmount')}
      ${kind === 'payment' ? select('采购合同', 'purchaseId', false) + select('付款申请明细', 'applicationLine', false) + paymentPreview() +
        `<label class="full-width">${requiredLabel('关联说明')}<textarea data-funding-field="reason" rows="2" maxlength="500" required></textarea></label>` : ''}
    </div>
    ${kind === 'receipt' ? `<div data-funding-collections></div>${action('添加应收核销', 'add-funding-collection', null, 'quiet')}` : ''}
    ${action(kind === 'receipt' ? '移除订单分配' : '移除实付份额', 'remove-funding-row', null, 'quiet')}
  </fieldset>`;
}

export function fundingSection(kind, source = {}, { existing = false } = {}) {
  const { sale, purchase, receivable } = source;
  const help = kind === 'receipt'
    ? '订单分配和应收核销金额可以不同。仅同币种已确认应收可以核销，余额保留待处理。跨币种核销、原始流水更正和实际退款目前不支持。'
    : '货款和直接费用计入所选订单。公司间接费用不归属订单。实付归属不冲减客户应收。';
  return `<section class="funding-section" data-funding-editor="${kind}" data-sale-id="${e(sale?.id)}"
    data-purchase-id="${e(purchase?.id)}" data-receivable-id="${e(receivable?.id)}"${existing ? ' data-existing-funding' : ''}>
    <h3>${headings[kind]}</h3><p class="muted">${help}</p>
    ${receivable ? `<p class="d2-reference">${e(receivable.number)} · 按核销口径，客户原币未收 ${money(source.outstanding, receivable.currency)}。登记前请先核对已有到账，避免重复登记。</p>` : ''}
    ${!existing ? '<p class="muted">用途尚未确认时，可留空并仅保存原始资金。</p>' : ''}
    <p class="approval-note" data-funding-notice role="status" hidden></p>
    <fieldset class="funding-editor-fields" data-funding-fields>
      <legend class="sr-only">${headings[kind]}</legend>
      <div data-funding-rows></div>
      ${existing ? '' : action(kind === 'receipt' ? '添加订单分配' : '添加实付归属', 'add-funding-row')}
    </fieldset>
    ${!existing ? `<div data-funding-only hidden>${action(kind === 'receipt' ? '改为仅保存到账' : '改为仅保存实付', 'toggle-funding-only', null, 'quiet')}</div>` : ''}
    <p class="muted" data-funding-totals></p>
  </section>`;
}

function setChoices(control, entries, defaultValue = control.value) {
  if (control.options.length !== entries.length || entries.some(([value, label], index) =>
    control.options[index].value !== value || control.options[index].textContent !== label)) {
    control.innerHTML = options(entries, defaultValue);
    if (control.hasAttribute('data-draft-reselect')) control.selectedIndex = -1;
  } else if (control.value !== defaultValue) control.value = defaultValue;
  return !!defaultValue && control.value !== defaultValue;
}

function setAvailable(control, available) {
  control.disabled = !available;
  control.closest('[data-funding-control]').hidden = !available;
}

function editorFor(form) {
  return form.querySelector('[data-funding-editor]');
}

function rowsFor(editor) {
  return [...editor.querySelectorAll('[data-funding-row]')];
}

function updateLegends(editor) {
  const rows = rowsFor(editor);
  const toggle = editor.querySelector('[data-funding-only]');
  if (toggle) toggle.hidden = !rows.length;
  for (const [index, row] of rows.entries()) {
    row.querySelector('legend').textContent = (editor.dataset.fundingEditor === 'receipt' ? '订单分配 ' : '实付份额 ') + (index + 1);
    const remove = row.querySelector('[data-action="remove-funding-row"]');
    if (editor.hasAttribute('data-existing-funding')) remove.hidden = true;
  }
}

function getFunding(session, form, editor) {
  const { fundRecord, currency, customerId, payeeId, amount } = form.elements;
  const payment = editor.dataset.fundingEditor === 'payment';
  const record = fundRecord?.value ? (payment ? session.getActualPayment(fundRecord.value) : session.getReceipt(fundRecord.value)) : null;
  // A depleted receipt requires another bank record, but the order from
  // which this editor was opened still determines the eligible customer.
  const sourceCustomer = fundRecord && !record && !payment ? session.getSale(editor.dataset.saleId).customerId : undefined;
  return {
    currency: record?.currency ?? currency?.value,
    partyId: record ? (payment ? record.confirmedPayeeId || record.payeeId : record.customerId) :
      (payment ? payeeId?.value : customerId?.value ?? sourceCustomer),
    available: record?.unallocatedAmount ?? amount?.value,
    existingUnselected: Boolean(fundRecord && !record),
  };
}

function receiptChoices(session, row, funds, data) {
  const saleId = field(row, 'saleId').value;
  const dueChoices = session.listReceivables().filter((doc) => doc.saleId === saleId && doc.status === 'confirmed' &&
    doc.currency === funds.currency && doc.customerId === funds.partyId).flatMap((doc) => {
    const balance = session.getReceivableFinancials(doc.id);
    if (!balance.outstandingAmount) return [];
    return [[doc.id, doc.number + ' · 原币未核销 ' + money(balance.outstandingAmount, doc.currency)]];
  });
  const add = row.querySelector('[data-action="add-funding-collection"]');
  add.disabled = !dueChoices.length;
  add.title = dueChoices.length ? '' : '请选择有同币种已确认应收的订单';
  let cleared = false;
  for (const collection of row.querySelectorAll('[data-funding-collection]')) {
    cleared = setChoices(field(collection, 'receivableId'), choice('请选择已确认应收', dueChoices),
      data.receivableId ?? field(collection, 'receivableId').value) || cleared;
  }
  return cleared;
}

function paymentChoices(session, row, funds, data) {
  const type = field(row, 'type');
  const order = field(row, 'saleId');
  const purchase = field(row, 'purchaseId');
  const application = field(row, 'applicationLine');
  setChoices(type, choice('请选择付款性质', Object.entries(paymentTypes)), data.type ?? type.value);
  const needsOrder = type.value === 'goods' || type.value === 'direct';
  setAvailable(order, needsOrder);
  const saleId = needsOrder ? order.value : '';
  const contracts = type.value === 'goods' && saleId && funds.partyId ? session.listPurchases().filter((doc) =>
    doc.status === 'approved' && doc.saleId === saleId && doc.supplierId === funds.partyId && doc.currency === funds.currency) : [];
  setAvailable(purchase, type.value === 'goods');
  let cleared = setChoices(purchase, choice('稍后补充采购合同', contracts.map((doc) => [doc.id, doc.number])),
    data.purchaseId ?? purchase.value);
  const lines = paymentLineOptions(session, {
    payee: funds.partyId, currency: funds.currency, type: type.value, saleId, contracts, purchaseId: purchase.value,
  });
  setAvailable(application, Boolean(type.value));
  cleared = setPaymentLines(application, '稍后补充付款申请', lines) || cleared;
  return cleared;
}

function rowChoices(session, editor, row, funds, data = {}) {
  const receipt = editor.dataset.fundingEditor === 'receipt';
  const existing = editor.hasAttribute('data-existing-funding');
  const sales = session.listSales().filter((sale) => sale.status === 'approved' && (!receipt || sale.customerId === funds.partyId) &&
    (!existing || editor.dataset.saleId === sale.id));
  const sale = field(row, 'saleId');
  const cleared = setChoices(sale, choice(receipt && !funds.partyId ? '请先确认客户' : '请选择销售订单',
    sales.map((doc) => [doc.id, doc.number])), data.saleId ?? sale.value);
  const otherCleared = receipt ? receiptChoices(session, row, funds, data) : paymentChoices(session, row, funds, data);
  return cleared || otherCleared;
}

function optionalCents(value) {
  return value ? decimalUnits(value, 2, '金额', { allowZero: true }) : 0n;
}

export function fundingInput(form) {
  const editor = editorFor(form);
  if (!editor || editor.querySelector('[data-funding-fields]').disabled) return [];
  const receipt = editor.dataset.fundingEditor === 'receipt';
  return rowsFor(editor).map((row) => {
    const saleId = field(row, 'saleId').value;
    const amount = field(row, 'allocationAmount').value;
    if (receipt) return { saleId, amount, collections: [...row.querySelectorAll('[data-funding-collection]')].map((collection) => ({
      receivableId: field(collection, 'receivableId').value, amount: field(collection, 'collectionAmount').value,
    })) };
    const [applicationId, lineId] = field(row, 'applicationLine').value.split('/');
    return { saleId: field(row, 'saleId').disabled ? '' : saleId, amount, type: field(row, 'type').value,
      purchaseId: field(row, 'purchaseId').disabled ? '' : field(row, 'purchaseId').value, applicationId, lineId, reason: field(row, 'reason').value };
  });
}

function updateTotals(form, editor, funds) {
  const totals = editor.querySelector('[data-funding-totals]');
  const rows = fundingInput(form);
  if (!funds.currency || !funds.available || !rows.length) {
    totals.textContent = '';
    return;
  }
  try {
    const total = optionalCents(funds.available);
    const allocated = sumCents(rows, (row) => optionalCents(row.amount));
    const collected = sumCents(rows.flatMap((row) => row.collections ?? []), (entry) => optionalCents(entry.amount));
    const display = (cents) => money(toAmount(cents), funds.currency);
    totals.textContent = '本次录入预览 · ' + (editor.dataset.fundingEditor === 'receipt' ? '到账 ' : '待分配本金 ') + display(total) +
      ' · 本次分配 ' + display(allocated) + (total < allocated ? ' · 分配超出可用本金 ' + display(allocated - total) : ' · 保存后未分配 ' + display(total - allocated)) +
      (editor.dataset.fundingEditor === 'receipt' ? ' · 本次核销 ' + display(collected) +
        (allocated < collected ? ' · 核销超出分配额 ' + display(collected - allocated) : ' · 分配后待核销 ' + display(allocated - collected)) : '');
  } catch {
    totals.textContent = '请核对金额格式。';
  }
}

function insertRow(form, session, data = {}) {
  const editor = editorFor(form);
  const list = editor.querySelector('[data-funding-rows]');
  list.insertAdjacentHTML('beforeend', fundingRow(editor.dataset.fundingEditor));
  const row = list.lastElementChild;
  if (data.receivableId && session.getReceivableFinancials(data.receivableId).outstandingAmount > 0) {
    row.querySelector('[data-funding-collections]').insertAdjacentHTML('beforeend', collectionRow());
  }
  rowChoices(session, editor, row, getFunding(session, form, editor), data);
  updateLegends(editor);
  return row;
}

export function initializeFunding(form, session) {
  const editor = editorFor(form);
  if (!editor || rowsFor(editor).length || !editor.dataset.saleId) return;
  const funds = getFunding(session, form, editor);
  if (funds.existingUnselected) return;
  insertRow(form, session, {
    saleId: editor.dataset.saleId, purchaseId: editor.dataset.purchaseId, receivableId: editor.dataset.receivableId,
    type: editor.dataset.purchaseId ? 'goods' : undefined,
  });
}

export function captureFunding(form) {
  const editor = editorFor(form);
  return {
    cashOnly: editor.querySelector('[data-funding-fields]').disabled,
    rows: rowsFor(editor).map((row) => ({
      fields: readDraftFields(row),
      collections: [...row.querySelectorAll('[data-funding-collection]')].map(readDraftFields),
    })),
  };
}

export function restoreFunding(form, draft, fill, session) {
  const editor = editorFor(form);
  editor.querySelector('[data-funding-rows]').replaceChildren();
  const funds = getFunding(session, form, editor);
  for (const item of draft.rows) {
    // Let the same cascading filters as a new entry resolve the old IDs
    // against current records before restoring amounts and checking labels.
    const row = insertRow(form, session, {
      type: item.fields.get('type')?.value, saleId: item.fields.get('saleId').value,
      purchaseId: item.fields.get('purchaseId')?.value,
    });
    fill(row, item.fields);
    if (item.collections.length) {
      const list = row.querySelector('[data-funding-collections]');
      list.innerHTML = item.collections.map(collectionRow).join('');
      receiptChoices(session, row, funds, {});
      [...list.children].forEach((collection, index) => fill(collection, item.collections[index]));
    }
  }
  updateLegends(editor);
  if (editor.dataset.fundingEditor === 'payment') previewPaymentLines(form);
  if (draft.cashOnly) toggleCashOnly(form, session);
  else updateTotals(form, editor, funds);
}

function toggleCashOnly(form, session) {
  const editor = editorFor(form);
  const fields = editor.querySelector('[data-funding-fields]');
  fields.disabled = !fields.disabled;
  fields.hidden = fields.disabled;
  const receipt = editor.dataset.fundingEditor === 'receipt';
  const button = editor.querySelector('[data-action="toggle-funding-only"]');
  button.textContent = fields.disabled ? '恢复分配编辑' : receipt ? '改为仅保存到账' : '改为仅保存实付';
  const notice = editor.querySelector('[data-funding-notice]');
  notice.hidden = !fields.disabled;
  notice.textContent = receipt ? '本次保存只登记到账，分配和核销会留待办理。' : '本次保存只补录实付，归属会留待办理。';
  refreshFunding(form, button, session);
}

export function refreshFunding(form, control, session) {
  const editor = editorFor(form);
  if (!editor) return;
  const funds = getFunding(session, form, editor);
  if (control.name === 'fundRecord') {
    if (!control.value) editor.querySelector('[data-funding-rows]').replaceChildren();
    else initializeFunding(form, session);
  }
  if (control.matches('select') && control.dataset.fundingField !== 'receivableId' && control.dataset.fundingField !== 'applicationLine') {
    let cleared = false;
    for (const row of rowsFor(editor)) cleared = rowChoices(session, editor, row, funds) || cleared;
    const notice = editor.querySelector('[data-funding-notice]');
    if (cleared) {
      notice.textContent = '上次选择与当前客户、付款性质、订单或币种不匹配，已清除失效关联。请重新核对关系和金额。';
      notice.hidden = false;
    }
  }
  if (editor.dataset.fundingEditor === 'payment') previewPaymentLines(form, control);
  updateTotals(form, editor, funds);
}

export function fundingErrorField(form, error) {
  const path = error.fieldPath;
  if (!Array.isArray(path)) return;
  if (path.length === 1) return form.elements[path[0]];
  const editor = editorFor(form);
  const row = editor && rowsFor(editor)[path[0] === 'collections' ? 0 : path[1]];
  if (!row) return;
  if (path[2] === 'collections' || path[0] === 'collections') {
    const collection = row.querySelectorAll('[data-funding-collection]')[path[0] === 'collections' ? path[1] : path[3]];
    if (collection) return field(collection, /金额|余额|未收|超出/.test(error.message) ? 'collectionAmount' : 'receivableId');
  }
  const matched = [[/分配金额|超出|余额/, 'allocationAmount'], [/确认应收|核销|币种/, 'saleId'], [/采购|供应商/, 'purchaseId'],
    [/申请/, 'applicationLine'], [/原因|说明/, 'reason'], [/性质/, 'type']].find(([pattern]) => pattern.test(error.message));
  return (matched && field(row, matched[1])) || field(row, 'saleId');
}

export function fundingActions(session) {
  return {
    'add-funding-row'(button) {
      const row = insertRow(button.form, session);
      row.querySelector('select').focus();
      playMotion(row, 'insert');
    },
    'remove-funding-row'(button) {
      const form = button.form;
      const editor = editorFor(form);
      const row = button.closest('[data-funding-row]');
      const nearby = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      updateLegends(editor);
      refreshFunding(form, button, session);
      (nearby?.querySelector('select:enabled') ?? editor.querySelector('[data-action="add-funding-row"]')).focus();
    },
    'add-funding-collection'(button) {
      const row = button.closest('[data-funding-row]');
      const list = row.querySelector('[data-funding-collections]');
      list.insertAdjacentHTML('beforeend', collectionRow());
      const form = button.form;
      const editor = editorFor(form);
      receiptChoices(session, row, getFunding(session, form, editor), {});
      list.lastElementChild.querySelector('select').focus();
      playMotion(list.lastElementChild, 'insert');
    },
    'remove-funding-collection'(button) {
      const form = button.form;
      const row = button.closest('[data-funding-row]');
      const entry = button.closest('[data-funding-collection]');
      const nearby = entry.nextElementSibling ?? entry.previousElementSibling;
      entry.remove();
      refreshFunding(form, button, session);
      (nearby?.querySelector('select') ?? row.querySelector('[data-action="add-funding-collection"]')).focus();
    },
    'toggle-funding-only'(button) {
      toggleCashOnly(button.form, session);
    },
  };
}
