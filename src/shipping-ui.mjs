import { readSources, sourceRows, previewSources } from './shipment-editor.mjs';
import {
  adjustmentRow, confirmReceivableForm, invoiceReference, receivableForm, receivablePreview, shipmentChoices, shipmentForm, shippingContext,
  sourceReviewNotice, voidShipmentForm,
} from './shipping-views.mjs';
import { createReceivableAdjustmentUi } from './receivable-adjustment-ui.mjs';
import { playMotion } from './ui-motion.mjs';

function selectedShipments(form) {
  return Array.from(form.querySelectorAll('[name="shipmentIds"]:checked'), (field) => field.value);
}

function refreshInvoice(form, context) {
  const { sourceType, invoiceNumber, saleId } = form.elements;
  const ids = new Set(sourceType.value === 'shipment' ? selectedShipments(form) : []);
  const shipments = context.shipments.filter((item) => item.saleId === saleId.value && item.status === 'active' && ids.has(item.id));
  const { suggested, html } = invoiceReference(shipments);
  // A deliberate edit (including clearing the field) belongs to this order.
  const manual = invoiceNumber.hasAttribute('data-manual-invoice');
  if (!manual) invoiceNumber.value = suggested;
  const note = form.querySelector('[data-invoice-source]');
  note.hidden = !html;
  note.innerHTML = html + (manual && shipments.length && invoiceNumber.value !== suggested
    ? '<p>已保留本单填写的发票号，请与当前来源核对。</p>' : '');
}

function adjustments(form) {
  return Array.from(form.querySelector('[data-adjustments]').children, (row) => ({
    amount: row.querySelector('[name="adjustmentAmount"]').value,
    reason: row.querySelector('[name="adjustmentReason"]').value,
  }));
}

function receivableInput(form) {
  const data = Object.fromEntries(new FormData(form));
  return {
    ...data, shipmentIds: data.sourceType === 'shipment' ? selectedShipments(form) : [],
    adjustments: adjustments(form),
  };
}

// Keep the denomination even while the source selector is temporarily
// empty. Otherwise deselecting CNY and then selecting USD bypasses review.
const moneyContext = new WeakMap();

function compareMoney(form, previous, rows = []) {
  const { currency, rate, amount } = previous;
  const oldRows = rows.filter((row) => row.amount !== '').map((row) =>
    `调整 ${currency} ${row.amount} · ${row.reason || '未填原因'}`);
  const summary = [`原金额 ${currency} ${amount || '待定'}`, `汇率 ${rate || '未填'}`, ...oldRows].join('，');
  const state = moneyContext.get(form);
  state.comparisons = [...new Set([...(previous.comparisons ?? []), summary])];
}

function showCurrencyReview(form, required = false) {
  const { comparisons = [] } = moneyContext.get(form);
  const block = form.querySelector('[data-currency-review]');
  const checkbox = form.elements.currencyReviewed;
  checkbox.checked = false;
  checkbox.disabled = block.hidden = !required && !comparisons.length;
  block.querySelector('[data-currency-comparison]').textContent = comparisons.length
    ? comparisons.join('。') + '。原金额仅供对照，未自动换算。'
    : '出运曾更正币种，请按当前原币核对金额和调整。';
}

function trackShipment(form, draft) {
  const { currency, rate } = form.elements;
  const previous = moneyContext.get(form);
  const fields = [...form.querySelectorAll('[name=amount], [name=quantity]')];
  const state = { currency: currency.value, rate: rate.value, amount: fields.map(f => f.value).join(' / '),
    comparisons: draft?.comparisons ?? previous?.comparisons };
  moneyContext.set(form, state);
  if (!draft && previous?.currency && previous.currency !== currency.value) {
    if (previous.amount) compareMoney(form, previous);
    fields.forEach(field => { field.value = ''; });
    state.amount = '';
  }
  showCurrencyReview(form);
}

function pickedCurrency(form, context, previous = moneyContext.get(form)) {
  const { saleId, sourceType, currency, rate } = form.elements;
  const first = selectedShipments(form)[0];
  const source = sourceType.value === 'shipment'
    ? context.shipments.find((shipment) => shipment.id === first)
    : context.sales.get(saleId.value);
  currency.value = source?.currency ?? '';
  rate.disabled = !source;
  rate.readOnly = currency.value === 'CNY';
  if (!source) {
    moneyContext.set(form, previous);
    rate.value = '';
    return;
  }
  const changed = previous.currency && previous.currency !== source.currency;
  const previousRateWasDefault = previous.sourceRate !== undefined && Number(previous.rate) === Number(previous.sourceRate);
  rate.value = changed || previousRateWasDefault || !previous.currency ? source.rate : previous.rate;
  if (rate.readOnly) rate.value = '1';
  moneyContext.set(form, { currency: currency.value, rate: rate.value, sourceRate: source.rate,
    amount: source.amount, comparisons: previous.comparisons });
  if (changed) {
    compareMoney(form, previous, adjustments(form));
    for (const field of form.querySelectorAll('[name="adjustmentAmount"]')) field.value = '';
  }
}

function fileAttachments(form, data, previous) {
  const removed = new Set(data.getAll('removeAttachment'));
  return [
    ...(previous?.attachments ?? []).filter((_, index) => !removed.has(String(index))),
    ...form.elements.attachments.files,
  ];
}

export function createShippingUi(session, { openDialog, finish, downloadFile }) {
  const adjustmentUi = createReceivableAdjustmentUi(session, { openDialog, finish, downloadFile });
  function renderSources(form, lines, focusIndex, focusName) {
    const doc = form.dataset.id ? session.getShipment(form.dataset.id) : null;
    const context = shippingContext(session);
    form.querySelector('[data-source-rows]').innerHTML = sourceRows(context, lines, doc, form.dataset.sourceSale);
    updateCustomer(form, context.sales.get(lines[0].saleId));
    previewSources(form, session);
    form.querySelectorAll('[data-source-line]')[focusIndex]?.querySelector('[name="' + focusName + '"]')?.focus();
  }

  function showShipment({ saleId, id } = {}) {
    const context = shippingContext(session);
    const doc = id ? session.getShipment(id) : null;
    if (doc && !doc.editable) return;
    const order = doc?.saleId ?? saleId;
    const sale = context.sales.get(order);
    const title = doc ? (doc.sourceLocked ? '补充船务信息' : '更正出运') : '新增出运';
    openDialog(title, shipmentForm(context, sale, doc), {
      initialize(form) {
        if (form) { trackShipment(form); previewSources(form, session); }
      },
      captureDraft: form => ({ ...moneyContext.get(form), lines: readSources(form), version: form.dataset.version }),
      restoreDraft(form, draft, _fill, warn) {
        if (doc && draft.version !== form.dataset.version) {
          warn('出运已更正，请放弃原编辑并重新核对。');
          form.dataset.version = draft.version;
          return;
        }
        renderSources(form, draft.lines);
        trackShipment(form, draft);
      },
    });
  }

  function renderPreview(form) {
    showCurrencyReview(form);
    const preview = form.querySelector('[data-receivable-preview]');
    const input = receivableInput(form);
    delete form.dataset.sourceToken;
    if (!input.saleId) {
      preview.textContent = '选择销售订单后查看应收预览。';
      return;
    }
    const complete = input.adjustments.filter(({ amount, reason }) => amount.trim() && reason.trim());
    try {
      const result = session.previewReceivable({ ...input, adjustments: complete }, form.dataset.id);
      if (result.currencyReviewRequired) showCurrencyReview(form, true);
      moneyContext.get(form).amount = result.sourceAmount;
      preview.innerHTML = '<p class="muted">应收预览</p>' + receivablePreview(result);
      form.dataset.sourceToken = result.sourceToken;
      if (complete.length !== input.adjustments.length) {
        preview.insertAdjacentHTML('beforeend', '<p class="muted document-section">补齐调整金额及原因后计入预览。</p>');
      }
    } catch (error) {
      preview.textContent = error.message;
    }
  }

  function showReceivable({ saleId, shipmentId, id } = {}) {
    const context = shippingContext(session);
    const doc = id ? session.getReceivable(id) : { saleId, sourceType: 'sale' };
    if (id && !doc.editable) return;
    if (shipmentId) {
      const shipment = session.getShipment(shipmentId);
      if (shipment.status !== 'active' || !shipment.saleId) return;
      Object.assign(doc, {
        saleId: shipment.saleId, shipmentIds: [shipment.id], sourceType: 'shipment',
        currency: shipment.currency, rate: shipment.rate, invoiceNumber: shipment.invoiceNumber,
      });
    }
    const title = doc.sourceReviewNeeded ? '重新核对来源' : id ? '编辑结汇草稿' : '生成结汇单';
    const locked = Boolean(id || saleId || shipmentId);
    openDialog(title, receivableForm(context, doc, locked), {
      draftSelector: (form) => !locked && form.elements.saleId,
      draftScope(form) {
        const order = form.elements.saleId.value;
        return [order, context.sales.get(order)?.customerId];
      },
      initialize(form) {
        if (!form) return;
        if (!locked) {
          const order = form.elements.saleId.value;
          updateCustomer(form, context.sales.get(order));
          form.querySelector('[data-shipment-picker]').hidden = true;
          form.querySelector('[data-shipment-error]').hidden = true;
          form.querySelector('[data-shipping-context]').hidden = true;
          form.querySelector('[data-shipment-choices]').innerHTML = shipmentChoices(context, order);
          form.querySelector('[data-adjustments]').replaceChildren();
        }
        pickedCurrency(form, context, { currency: doc.currency, rate: doc.rate,
          amount: doc.sourceAmount, sourceRate: doc.sources?.[0]?.rate });
        form.elements.invoiceNumber.toggleAttribute('data-manual-invoice', Boolean(id && (doc.invoiceNumber || doc.sourceType === 'shipment')));
        refreshInvoice(form, context);
        renderPreview(form);
      },
      captureDraft: (form) => ({
        shipments: selectedShipments(form), adjustments: adjustments(form),
        manualInvoice: form.elements.invoiceNumber.hasAttribute('data-manual-invoice'),
        money: moneyContext.get(form), sourceToken: form.dataset.sourceToken,
      }),
      restoreDraft(form, draft, _fill, warn) {
        const { saleId, sourceType } = form.elements;
        updateCustomer(form, context.sales.get(saleId.value));
        form.querySelector('[data-shipment-picker]').hidden = sourceType.value !== 'shipment';
        form.querySelector('[data-shipment-choices]').innerHTML = shipmentChoices(context, saleId.value, draft.shipments);
        if (selectedShipments(form).length !== draft.shipments.length) warn('原出运选择已失效，请重新核对有效出运。');
        form.querySelector('[data-adjustments]').innerHTML = draft.adjustments.map(adjustmentRow).join('');
        form.elements.invoiceNumber.toggleAttribute('data-manual-invoice', draft.manualInvoice);
        refreshInvoice(form, context);
        pickedCurrency(form, context, draft.money);
        renderPreview(form);
        if (draft.sourceToken && draft.sourceToken !== form.dataset.sourceToken) warn('应收来源已有变化，请核对最新预览。');
      },
    });
  }

  function updateCustomer(form, sale) {
    const customer = session.listCustomers().find((item) => item.id === sale?.customerId);
    form.querySelector('[data-shipping-customer]').textContent = customer?.name ?? '—';
  }

  function announceContext(form, message) {
    const note = form.querySelector('[data-shipping-context]');
    note.textContent = message;
    note.hidden = false;
  }

  return {
    actions: {
      ...adjustmentUi.actions,
      'add-shipment-source'(button) {
        const form = button.form;
        const lines = readSources(form);
        const doc = form.dataset.id ? session.getShipment(form.dataset.id) : null;
        const saleId = doc?.orderLocked ? doc.saleId : '';
        lines.push({ saleId, mode: saleId ? lines[0].mode : 'amount' });
        renderSources(form, lines, lines.length - 1, 'saleId');
      },
      'remove-shipment-source'(button) {
        const form = button.form;
        const lines = readSources(form);
        lines.splice([...form.querySelectorAll('[data-source-line]')].indexOf(button.closest('[data-source-line]')), 1);
        renderSources(form, lines);
      },
      'new-shipment': () => showShipment(),
      'shipment-from-sale': (button) => showShipment({ saleId: button.dataset.id }),
      'edit-shipment': (button) => showShipment({ id: button.dataset.id }),
      'void-shipment'(button) {
        const doc = session.getShipment(button.dataset.id);
        if (doc.voidable) openDialog('作废出运', voidShipmentForm(doc));
      },
      'new-receivable': () => showReceivable(),
      'receivable-from-sale': (button) => showReceivable({ saleId: button.dataset.id }),
      'receivable-from-shipment': (button) => showReceivable({ shipmentId: button.dataset.id }),
      'edit-receivable': (button) => showReceivable({ id: button.dataset.id }),
      'use-invoice'(button) {
        const input = button.form.elements.invoiceNumber;
        input.value = button.value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      },
      'refresh-receivable-preview'(button) {
        const form = button.form;
        const context = shippingContext(session);
        form.querySelector('[data-shipment-choices]').innerHTML =
          shipmentChoices(context, form.elements.saleId.value, selectedShipments(form));
        if (form.dataset.id) {
          const doc = session.getReceivable(form.dataset.id);
          form.querySelector('[data-source-review]').innerHTML = sourceReviewNotice(doc);
          form.querySelector('[type="submit"]').textContent = doc.sourceReviewNeeded ? '保存核对结果' : '保存草稿';
        }
        refreshInvoice(form, context);
        pickedCurrency(form, context);
        renderPreview(form);
      },
      'add-receivable-adjustment'(button) {
        button.form.elements.currencyReviewed.checked = false;
        const list = button.form.querySelector('[data-adjustments]');
        list.insertAdjacentHTML('beforeend', adjustmentRow());
        list.lastElementChild.querySelector('input').focus();
        playMotion(list.lastElementChild, 'insert');
      },
      'remove-receivable-adjustment'(button) {
        const form = button.form;
        const row = button.closest('.receivable-adjustment');
        const nearby = row.nextElementSibling ?? row.previousElementSibling;
        row.remove();
        (nearby?.querySelector('input') ?? form.querySelector('[data-action="add-receivable-adjustment"]')).focus();
        renderPreview(form);
      },
      'open-confirm-receivable'(button) {
        const doc = session.getReceivable(button.dataset.id);
        if (doc.confirmable) openDialog('核对结汇单', confirmReceivableForm(doc));
      },
    },

    change(target) {
      adjustmentUi.change(target);
      const form = target.form;
      if (form?.dataset.form === 'save-shipment' && target.name === 'currency') {
        const previous = moneyContext.get(form);
        if (previous.currency === target.value) form.elements.rate.value = previous.rate;
        trackShipment(form);
        previewSources(form, session);
      }
      if (form?.dataset.form === 'save-shipment' && target.closest('[data-source-line]') && target.tagName === 'SELECT') {
        const lines = readSources(form);
        const index = [...form.querySelectorAll('[data-source-line]')].indexOf(target.closest('[data-source-line]'));
        const line = lines[index];
        if (target.name === 'saleId') {
          const sale = target.value ? session.getSale(target.value) : null;
          const mode = sale && (session.getShipmentProgress(sale.id, form.dataset.id).mode ||
            lines.find(other => other !== line && other.saleId === sale.id)?.mode);
          line.mode = mode || 'amount';
          delete line.itemId;
          delete line.quantity;
          if (!index) {
            form.elements.currency.value = sale?.currency ?? 'CNY';
            form.elements.rate.value = sale?.rate ?? '1';
            form.elements.rate.readOnly = form.elements.currency.value === 'CNY';
            form.elements.paymentTerms.value = sale?.paymentTerms ?? '';
            announceContext(form, sale ? '已带入客户、币种、汇率及付款方式。可合并同客户、同币种的订单。' : '请选择销售订单。');
          }
        }
        renderSources(form, lines, index, target.name);
        trackShipment(form);
        previewSources(form, session);
      }
      if (form?.dataset.form !== 'save-receivable') return;
      if (!['sourceType', 'shipmentIds'].includes(target.name)) return;

      const context = shippingContext(session);
      if (target.name === 'sourceType') {
        const choices=form.querySelectorAll('[name="shipmentIds"]:enabled');
        if (target.value==='shipment' && choices.length===1) choices[0].checked=true;
        form.querySelector('[data-shipping-context]').hidden = true;
      }
      form.querySelector('[data-shipment-picker]').hidden = form.elements.sourceType.value !== 'shipment';
      form.querySelector('[data-shipment-error]').hidden = true;
      refreshInvoice(form, context);
      pickedCurrency(form, context);
      renderPreview(form);
    },

    input(target) {
      adjustmentUi.input(target);
      const form = target.form;
      if (form?.dataset.form === 'save-receivable' && target.name === 'invoiceNumber') target.dataset.manualInvoice = '';
      if (form?.dataset.form === 'save-shipment' && ['quantity', 'amount', 'rate'].includes(target.name)) {
        trackShipment(form);
        previewSources(form, session);
      }
      if (form?.dataset.form === 'save-receivable' && ['rate', 'adjustmentAmount', 'adjustmentReason'].includes(target.name)) {
        if (target.name === 'rate') moneyContext.get(form).rate = target.value;
        renderPreview(form);
      }
    },

    forms: {
      ...adjustmentUi.forms,
      'save-shipment'(form, data) {
        const input = Object.fromEntries(data);
        for (const name of ['amount', 'saleId', 'itemId', 'mode', 'quantity']) delete input[name];
        input.lines = readSources(form);
        if (form.dataset.id) {
          const { reason, currencyReviewed, ...changes } = input;
          changes.attachments = [...form.elements.attachments.files];
          const id = session.updateShipment(form.dataset.id, { changes, reason, expectedVersion: Number(form.dataset.version),
            currencyReviewed: currencyReviewed === 'on' });
          finish('出运更正已保存。', 'shipping/' + id);
          return;
        }
        const id = session.createShipment({ ...input, attachments: fileAttachments(form, data) });
        const saleId = form.dataset.sourceSale;
        finish('出运单已登记。', saleId ? 'sales/' + saleId : 'shipping/' + id);
      },
      'void-shipment'(form, data) {
        const id = session.voidShipment(form.dataset.id, { reason: data.get('reason'), expectedVersion: Number(form.dataset.version) });
        finish('出运单已作废，原单和历史已保留。', 'shipping/' + id);
      },
      'save-receivable'(form, data) {
        const id = form.dataset.id;
        const previous = id ? session.getReceivable(id) : null;
        const input = {
          ...receivableInput(form), attachments: fileAttachments(form, data, previous),
          currencyReviewed: data.get('currencyReviewed') === 'on',
          expectedVersion: id ? Number(form.dataset.version) : undefined, expectedSourceToken: form.dataset.sourceToken,
        };
        if (input.sourceType === 'shipment' && !input.shipmentIds.length) {
          const error = form.querySelector('[data-shipment-error]');
          error.hidden = false;
          (form.querySelector('[name="shipmentIds"]') ?? error).focus();
          return;
        }
        if (id) session.updateReceivable(id, input);
        const saved = id || session.createReceivable(input);
        finish('结汇单草稿已保存。', 'receivables/' + saved);
      },
      'confirm-receivable'(form) {
        session.confirmReceivable(form.dataset.id, { expectedVersion: Number(form.dataset.version) });
        finish('已确认应收。');
      },
    },
  };
}
