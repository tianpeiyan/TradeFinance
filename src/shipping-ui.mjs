import { money } from './view-components.mjs';
import { readSources, sourceRows, previewSources } from './shipment-editor.mjs';
import {
  adjustmentRow, confirmReceivableForm, orderEditor, receivableForm, receivablePreview, shipmentChoices, shipmentForm, shippingContext,
  sourceReviewNotice, voidShipmentForm,
} from './shipping-views.mjs';
import { createReceivableAdjustmentUi } from './receivable-adjustment-ui.mjs';
import { playMotion } from './ui-motion.mjs';

const picked = form => [...form.querySelectorAll('[data-shipment]:checked')];
const selectedShipments = form => picked(form).map(field => field.value);

function adjustments(form) {
  return Array.from(form.querySelector('[data-adjustments]').children, (row) => ({
    amount: row.querySelector('[name="adjustmentAmount"]').value,
    reason: row.querySelector('[name="adjustmentReason"]').value,
  }));
}

const editors = form => [...form.querySelectorAll('[data-order-editor]')];
const adjustmentsByOrder = form => new Map(editors(form).map(row => [row.dataset.orderEditor, adjustments(row)]));

function renderOrders(form, context, values = adjustmentsByOrder(form)) {
  const ids = form.elements.sourceType.value === 'sale' ? [form.elements.saleId.value] :
    [...new Set(picked(form).map(field => field.dataset.sale))];
  form.querySelector('[data-order-editors]').innerHTML = ids.filter(Boolean)
    .map(id => orderEditor(context, id, values.get(id) ?? [])).join('');
}

function receivableInput(form) {
  const data = Object.fromEntries(new FormData(form));
  delete data.shipmentIds;
  delete data.otherShipmentIds;
  if (data.sourceType === 'sale') return { ...data, adjustments: editors(form).flatMap(adjustments) };
  const lines = editors(form).map(editor => {
    const saleId = editor.dataset.orderEditor;
    return { saleId, sourceType: 'shipment', adjustments: adjustments(editor),
      shipmentLineIds: picked(form).filter(field => field.dataset.sale === saleId).map(field => field.value) };
  });
  return { ...data, lines };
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
  const first = picked(form)[0]?.dataset.shipment;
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
    compareMoney(form, previous, editors(form).flatMap(adjustments));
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
    let incomplete = false;
    for (const row of input.lines ?? [input]) {
      const complete = row.adjustments.filter(({ amount, reason }) => amount.trim() && reason.trim());
      incomplete ||= complete.length !== row.adjustments.length;
      row.adjustments = complete;
    }
    for (const editor of editors(form)) editor.querySelector('[data-order-value]').textContent = '';
    try {
      const result = session.previewReceivable(input, form.dataset.id);
      for (const [i, editor] of editors(form).entries()) {
        const row = result.lines[i];
        editor.querySelector('[data-order-value]').textContent = ' · 货值 ' + money(row.sourceAmount, result.currency) +
          ' · 应收 ' + money(row.amount, result.currency);
      }
      if (result.currencyReviewRequired) showCurrencyReview(form, true);
      moneyContext.get(form).amount = result.sourceAmount;
      preview.innerHTML = '<p class="muted">应收预览</p>' + receivablePreview(result);
      form.dataset.sourceToken = result.sourceToken;
      if (incomplete) {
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
      if (shipment.status !== 'active' || !shipment.availableLineIds.length) return;
      const eligible = shipment.lines.filter(line => shipment.availableLineIds.includes(line.id));
      Object.assign(doc, {
        saleId: eligible[0].saleId, shipmentIds: [shipment.id], sourceType: 'shipment',
        lines: eligible.map(line => ({ saleId: line.saleId, sources: [{ shipmentLineId: line.id }], adjustments: [] })),
        currency: shipment.currency, rate: shipment.rate,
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

        }
        renderOrders(form, context, new Map(doc.lines?.map(row => [row.saleId, row.adjustments])));
        pickedCurrency(form, context, { currency: doc.currency, rate: doc.rate,
          amount: doc.sourceAmount, sourceRate: doc.sources?.[0]?.rate });
        renderPreview(form);
      },
      captureDraft: (form) => ({
        shipments: selectedShipments(form), adjustments: adjustmentsByOrder(form),
        money: moneyContext.get(form), sourceToken: form.dataset.sourceToken,
      }),
      restoreDraft(form, draft, _fill, warn) {
        const { saleId, sourceType } = form.elements;
        updateCustomer(form, context.sales.get(saleId.value));
        form.querySelector('[data-shipment-picker]').hidden = sourceType.value !== 'shipment';
        form.querySelector('[data-shipment-choices]').innerHTML = shipmentChoices(context, saleId.value, draft.shipments);
        if (selectedShipments(form).length !== draft.shipments.length) warn('原出运选择已失效，请重新核对有效出运。');
        renderOrders(form, context, draft.adjustments);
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
        renderOrders(form, context);
        pickedCurrency(form, context);
        renderPreview(form);
      },
      'add-receivable-adjustment'(button) {
        button.form.elements.currencyReviewed.checked = false;
        const list = button.closest('[data-order-editor]').querySelector('[data-adjustments]');
        list.insertAdjacentHTML('beforeend', adjustmentRow());
        list.lastElementChild.querySelector('input').focus();
        playMotion(list.lastElementChild, 'insert');
      },
      'remove-receivable-adjustment'(button) {
        const form = button.form;
        const row = button.closest('.receivable-adjustment');
        const add = row.closest('[data-order-editor]').querySelector('[data-action="add-receivable-adjustment"]');
        const nearby = row.nextElementSibling ?? row.previousElementSibling;
        row.remove();
        (nearby?.querySelector('input') ?? add).focus();
        renderPreview(form);
      },
      'open-confirm-receivable'(button) {
        const doc = session.getReceivable(button.dataset.id);
        if (doc.confirmable) openDialog('核对结汇单', confirmReceivableForm(doc, shippingContext(session)));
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
          if (!index && !form.elements.currency.disabled) {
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
      if (!['sourceType', 'shipmentIds', 'otherShipmentIds'].includes(target.name)) return;

      const context = shippingContext(session);
      if (target.name === 'sourceType') {
        const choices=form.querySelectorAll('[name="shipmentIds"]:enabled');
        if (target.value==='shipment' && choices.length===1) choices[0].checked=true;
        form.querySelector('[data-shipping-context]').hidden = true;
      }
      form.querySelector('[data-shipment-picker]').hidden = form.elements.sourceType.value !== 'shipment';
      form.querySelector('[data-shipment-error]').hidden = true;
      renderOrders(form, context);
      pickedCurrency(form, context);
      renderPreview(form);
    },

    input(target) {
      adjustmentUi.input(target);
      const form = target.form;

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
        if (input.sourceType === 'shipment' && !input.lines.length) {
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
