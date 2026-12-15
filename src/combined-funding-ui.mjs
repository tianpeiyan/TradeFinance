import { confirmedTargets, readTarget, targetValue } from './receivable-targets.mjs';
import { setFieldRequired } from './form-validation.mjs';
import { simpleAllocation, setSplit } from './simple-receipt.mjs';
import { centsInput } from './cash-fields.mjs';
import { sumCents, toAmount } from './money.mjs';
import { allocationSuggestion, collectionSuggestion, optionalCents } from './receipt-suggestions.mjs';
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
const shortcutAmount = (label, field, title) =>
  `<div class="field-with-action">${amountInput(label, field)}${action(title, 'suggest-receipt-amount')}</div>`;
const field = (parent, name) => parent.querySelector(`[data-funding-field="${name}"]`);
const choice = (prompt, items) => [['', prompt], ...items];
const headings = { receipt: '订单分配与收款核销', payment: '付款分配' };

function collectionRow() {
  return `<div class="form-grid funding-collection-row" data-funding-collection data-draft-row>
    ${select('结汇单', 'receivableId')}${shortcutAmount('核销金额', 'collectionAmount', '填入可核销金额')}
    <small class="full-width" data-amount-hint role="status" hidden></small>
    ${action('移除结汇单', 'remove-funding-collection', null, 'quiet')}
  </div>`;
}

function fundingRow(kind) {
  return `<fieldset class="sale-form-group funding-row" data-funding-row data-draft-row>
    <legend></legend><div class="form-grid">
      ${kind === 'payment' ? select('付款类型', 'type') : ''}
      ${select('销售订单', 'saleId')}${kind === 'receipt'
        ? shortcutAmount('分配金额', 'allocationAmount', '分配全部剩余') : amountInput('分配金额', 'allocationAmount')}
      ${kind === 'payment' ? select('采购合同', 'purchaseId', false) + select('付款申请明细', 'applicationLine', false) + paymentPreview() +
        '<label class="full-width">关联说明<textarea data-funding-field="reason" rows="2" maxlength="500"></textarea></label>' : ''}
    </div>
    ${kind === 'receipt' ? `<small data-amount-hint role="status" hidden></small>
      <p class="muted" data-receipt-waiting hidden></p><div data-funding-collections></div>
      ${action('添加收款核销', 'add-funding-collection', null, 'quiet')}` : ''}
    ${action(kind === 'receipt' ? '移除订单分配' : '移除付款分配', 'remove-funding-row', null, 'quiet')}
  </fieldset>`;
}

export function fundingSection(kind, source = {}, { existing = false } = {}) {
  const { sale, purchase, receivable } = source;
  const line = receivable?.lines.find(row => row.saleId === sale?.id);
  const target = line && targetValue(receivable, line.id);
  const note = kind === 'receipt' && receivable ? '未核销金额 ' + money(source.outstanding, receivable.currency)
    : '所选付款仅用于追溯，不冲减应收。';
  return `<section class="funding-section" data-funding-editor="${kind}" data-sale-id="${e(sale?.id)}"
    data-purchase-id="${e(purchase?.id)}" data-receivable-id="${e(target)}"${existing ? ' data-existing-funding' : ''}>
    <h3>${headings[kind]}</h3>
    ${receivable ? `<p class="d2-reference">${e(receivable.number)} · ${e(sale.number)} · ${note}</p>` : ''}
    <p class="approval-note" data-funding-notice role="status" hidden></p>
    <fieldset class="funding-editor-fields" data-funding-fields>
      <legend class="sr-only">${headings[kind]}</legend>
      <div data-funding-rows></div>
      ${existing ? '' : action(kind === 'receipt' ? '添加订单分配' : '添加付款分配', 'add-funding-row')}
    </fieldset>
    ${!existing ? `<div data-funding-only hidden>${action(kind === 'receipt' ? '改为仅保存到账' : '改为仅保存付款', 'toggle-funding-only', null, 'quiet')}</div>` : ''}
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
    row.querySelector('legend').textContent = (editor.dataset.fundingEditor === 'receipt' ? '订单分配 ' : '付款分配 ') + (index + 1);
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

function receiptTargets(session, saleId, funds) {
  if (!saleId || !funds.partyId || funds.existingUnselected) return [];
  return confirmedTargets(session).filter(doc => doc.saleId === saleId && doc.currency === funds.currency &&
    doc.customerId === funds.partyId && doc.outstandingAmount > 0);
}

function receiptChoices(session, row, funds, data) {
  const saleId = field(row, 'saleId').value;
  const dueChoices = receiptTargets(session, saleId, funds).map((doc) =>
    [doc.value, doc.number + ' · 未核销金额 ' + money(doc.outstandingAmount, funds.currency)]);
  const add = row.querySelector('[data-action="add-funding-collection"]');
  const waiting = row.querySelector('[data-receipt-waiting]');
  add.disabled = !dueChoices.length;
  waiting.hidden = !add.disabled;
  waiting.textContent = dueChoices.length ? '' : funds.existingUnselected ? '请选择仍有未分配余额的收款单。'
    : !funds.partyId ? '请先确认客户。' : !saleId ? '选择销售订单后可查看同币种结汇单。'
      : '暂无同币种且有余额的结汇单。可先分配，确认应收后再核销。';
  let cleared = false;
  for (const collection of row.querySelectorAll('[data-funding-collection]')) {
    cleared = setChoices(field(collection, 'receivableId'), choice('请选择结汇单', dueChoices),
      data.receivableId ?? field(collection, 'receivableId').value) || cleared;
  }
  return cleared;
}

function paymentChoices(session, row, funds, data) {
  const type = field(row, 'type');
  const order = field(row, 'saleId');
  const purchase = field(row, 'purchaseId');
  const application = field(row, 'applicationLine');
  const trace = row.closest('[data-funding-editor]').dataset.receivableId;
  const types = Object.entries(paymentTypes).filter(([key]) => !trace || key !== 'indirect');
  setChoices(type, choice('请选择付款类型', types), data.type ?? type.value);
  const needsOrder = type.value === 'goods' || type.value === 'direct';
  setAvailable(order, needsOrder);
  setFieldRequired(order, type.value === 'direct');
  order.options[0].textContent = type.value === 'goods' ? '未关联销售订单' : '请选择销售订单';
  const saleId = needsOrder ? order.value : '';
  const contracts = type.value === 'goods' ? session.listPurchases().filter((doc) =>
    doc.status === 'approved' && doc.saleId === saleId && (!funds.partyId || doc.supplierId === funds.partyId) && doc.currency === funds.currency) : [];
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

function suggestAmount(session, button) {
  const form = button.form;
  const editor = editorFor(form);
  const funds = getFunding(session, form, editor);
  const rows = fundingInput(form);
  const container = button.closest('[data-funding-row]');
  const collection = button.closest('[data-funding-collection]');
  const row = rows[rowsFor(editor).indexOf(container)];
  const hint = (collection ?? container).querySelector('[data-amount-hint]');
  function show(message) {
    hint.textContent = message;
    hint.hidden = false;
  }
  if (funds.existingUnselected) return show('请先选择仍有未分配余额的收款单。');
  if (!funds.available) return show('请先填写收款金额。');
  if (!row.saleId) return show('请先确认客户并选择销售订单。');
  const input = collection ? field(collection, 'collectionAmount') : field(container, 'allocationAmount');
  let value;
  try {
    if (collection) {
      const entry = row.collections[[...container.querySelectorAll('[data-funding-collection]')].indexOf(collection)];
      const target = receiptTargets(session, row.saleId, funds).find((doc) => doc.id === entry.receivableId);
      if (!target) return show('请选择本单同币种且有余额的结汇单。');
      if (!row.amount) return show('请先填写本行分配金额。');
      value = collectionSuggestion(target.outstandingAmount, rows, row, entry);
    } else {
      value = allocationSuggestion(funds.available, rows, row);
    }
  } catch (error) {
    return show('请核对相关金额。' + error.message);
  }
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  show(value ? '已填入 ' + money(value, funds.currency)
    : '剩余额度为 0，请调整其他行或移除此行。');
  input.focus();
}

export function fundingInput(form) {
  const editor = editorFor(form);
  if (!editor || editor.querySelector('[data-funding-fields]').disabled) return [];
  const receipt = editor.dataset.fundingEditor === 'receipt';
  return rowsFor(editor).map((row) => {
    const saleId = field(row, 'saleId').value;
    const amount = field(row, 'allocationAmount').value;
    if (receipt) return { saleId, amount, collections: [...row.querySelectorAll('[data-funding-collection]')].map((collection) => ({
      ...readTarget(field(collection, 'receivableId').value), amount: field(collection, 'collectionAmount').value,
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
    const principal = editor.dataset.fundingEditor === 'payment' ? '付款金额 '
      : editor.hasAttribute('data-existing-funding') ? '未分配金额 ' : '收款金额 ';
    totals.textContent = principal + display(total) +
      ' · 本次分配 ' + display(allocated) + (total < allocated ? ' · 分配超出可用余额 ' + display(allocated - total) : ' · 保存后未分配 ' + display(total - allocated)) +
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
  if (editor.dataset.fundingEditor === 'receipt' && data.receivableId && session.getReceivableFinancials(...data.receivableId.split('/')).outstandingAmount > 0) {
    row.querySelector('[data-funding-collections]').insertAdjacentHTML('beforeend', collectionRow());
  }
  rowChoices(session, editor, row, getFunding(session, form, editor), data);
  updateLegends(editor);
  return row;
}

export function initializeFunding(form, session) {
  const editor = editorFor(form);
  if (!editor || rowsFor(editor).length || (!editor.dataset.saleId && !editor.dataset.purchaseId)) return;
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
  button.textContent = fields.disabled ? '恢复分配编辑' : receipt ? '改为仅保存到账' : '改为仅保存付款';
  const notice = editor.querySelector('[data-funding-notice]');
  notice.hidden = !fields.disabled;
  notice.textContent = receipt ? '本次只登记收款。' : '本次只登记付款。';
  refreshFunding(form, button, session);
}

export function refreshFunding(form, control, session) {
  const editor = editorFor(form);
  if (!editor) return;
  for (const hint of editor.querySelectorAll('[data-amount-hint]:not([hidden])')) hint.hidden = true;
  const funds = getFunding(session, form, editor);
  if (control.name === 'fundRecord') {
    if (control.value) initializeFunding(form, session);
    else if (editor.dataset.fundingEditor === 'payment') editor.querySelector('[data-funding-rows]').replaceChildren();
  }
  if (control.matches('select') && control.dataset.fundingField !== 'receivableId' && control.dataset.fundingField !== 'applicationLine') {
    let cleared = false;
    for (const row of rowsFor(editor)) cleared = rowChoices(session, editor, row, funds) || cleared;
    const notice = editor.querySelector('[data-funding-notice]');
    if(control.dataset.fundingField==='saleId' && control.value && form.querySelector('[data-reselect-notice]')) {
      form.querySelector('[data-reselect-notice]').hidden=true;
    }
    if (cleared) {
      notice.textContent = '上次选择与当前客户、付款类型、订单或币种不匹配，已清除失效关联。请重新核对关系和金额。';
      notice.hidden = false;
    }
  }
  if (editor.dataset.fundingEditor === 'payment') {
    const rows=rowsFor(editor);
    if(rows.length===1 && form.dataset.form==='exceptional-payment') {
      const amount=field(rows[0],'allocationAmount');
      if(control===amount) amount.dataset.manual='true';
      if(control.name==='amount' && !amount.dataset.manual) amount.value=control.value;
    }
    previewPaymentLines(form, control);
  }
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
    [/申请/, 'applicationLine'], [/原因|说明/, 'reason'], [/类型/, 'type']].find(([pattern]) => pattern.test(error.message));
  return (matched && field(row, matched[1])) || field(row, 'saleId');
}

export function fundingActions(session) {
  return {
    'split-receipt'(button) {
      const form=button.form;
      const [allocation]=simpleAllocation(form);
      const saleId=form.elements.order.value;
      const receivableId=form.elements.due.value;
      setSplit(form,true);
      if(saleId) {
        const row=insertRow(form,session,{saleId,receivableId});
        field(row,'allocationAmount').value=allocation?.amount ?? '';
        if(receivableId) field(row,'collectionAmount').value=allocation?.collections[0]?.amount ?? '';
      }
      refreshFunding(form,button,session);
      form.querySelector('[data-action="add-funding-row"]').focus();
    },
    'suggest-receipt-amount': (button) => suggestAmount(session, button),
    'add-funding-row'(button) {
      const row = insertRow(button.form, session);
      if(button.form.dataset.form==='exceptional-payment' && !row.previousElementSibling) {
        field(row,'allocationAmount').value=button.form.elements.amount.value;
      }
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
