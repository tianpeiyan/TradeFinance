import {
  adjustmentRow, confirmReceivableForm, receivableForm, receivablePreview, shipmentChoices, shipmentForm, shippingContext,
} from './shipping-views.mjs';

function selectedShipments(form) {
  return Array.from(form.querySelectorAll('[name="shipmentIds"]:checked'), (field) => field.value);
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

function pickedCurrency(form, context) {
  const { saleId, sourceType, currency, rate } = form.elements;
  const first = selectedShipments(form)[0];
  const source = sourceType.value === 'shipment'
    ? context.shipments.find((shipment) => shipment.id === first)
    : context.sales.get(saleId.value);
  const previous = currency.value;
  currency.value = source?.currency ?? '';
  if (previous !== currency.value || !rate.value) rate.value = source?.rate ?? '';
  rate.disabled = !source;
  rate.readOnly = currency.value === 'CNY';
  if (rate.readOnly) rate.value = '1';
}

function fileAttachments(form, data, previous) {
  const removed = new Set(data.getAll('removeAttachment'));
  return [
    ...(previous?.attachments ?? []).filter((_, index) => !removed.has(String(index))),
    ...form.elements.attachments.files,
  ];
}

export function createShippingUi(session, { dialog, openDialog, finish }) {
  function showShipment(saleId) {
    const context = shippingContext(session);
    const sale = saleId ? session.getSale(saleId) : null;
    openDialog('新增出运', shipmentForm(context, sale));
  }

  function renderPreview(form) {
    const preview = form.querySelector('[data-receivable-preview]');
    const input = receivableInput(form);
    if (!input.saleId) {
      preview.textContent = '选择销售订单后查看应收预览。';
      return;
    }
    const complete = input.adjustments.filter(({ amount, reason }) => amount.trim() && reason.trim());
    try {
      preview.innerHTML = receivablePreview(session.previewReceivable({ ...input, adjustments: complete }, form.dataset.id));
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
      Object.assign(doc, {
        saleId: shipment.saleId, shipmentIds: [shipment.id], sourceType: 'shipment',
        currency: shipment.currency, rate: shipment.rate,
      });
    }
    openDialog(id ? '编辑结汇草稿' : '生成结汇', receivableForm(context, doc, Boolean(id || saleId || shipmentId)));
    const form = dialog.querySelector('[data-form="save-receivable"]');
    if (form) {
      pickedCurrency(form, context);
      renderPreview(form);
    }
  }

  function updateCustomer(form, sale) {
    const customer = session.listCustomers().find((item) => item.id === sale?.customerId);
    form.querySelector('[data-shipping-customer]').textContent = customer?.name ?? '—';
  }

  return {
    actions: {
      'new-shipment': () => showShipment(),
      'shipment-from-sale': (button) => showShipment(button.dataset.id),
      'new-receivable': () => showReceivable(),
      'receivable-from-sale': (button) => showReceivable({ saleId: button.dataset.id }),
      'receivable-from-shipment': (button) => showReceivable({ shipmentId: button.dataset.id }),
      'edit-receivable': (button) => showReceivable({ id: button.dataset.id }),
      'add-receivable-adjustment'(button) {
        const list = button.form.querySelector('[data-adjustments]');
        list.insertAdjacentHTML('beforeend', adjustmentRow());
        list.lastElementChild.querySelector('input').focus();
      },
      'remove-receivable-adjustment'(button) {
        const form = button.form;
        button.closest('.receivable-adjustment').remove();
        form.querySelector('[data-action="add-receivable-adjustment"]').focus();
        renderPreview(form);
      },
      'open-confirm-receivable'(button) {
        const doc = session.getReceivable(button.dataset.id);
        if (doc.confirmable) openDialog('核对结汇', confirmReceivableForm(doc));
      },
    },

    change(target) {
      const form = target.form;
      if (form?.dataset.form === 'save-shipment' && target.name === 'saleId') {
        const sale = target.value ? session.getSale(target.value) : null;
        updateCustomer(form, sale);
        form.elements.currency.value = sale?.currency ?? 'CNY';
        form.elements.rate.value = sale?.rate ?? '1';
        form.elements.rate.readOnly = form.elements.currency.value === 'CNY';
        form.elements.paymentTerms.value = sale?.paymentTerms ?? '';
      }
      if (form?.dataset.form !== 'save-receivable') return;
      if (!['saleId', 'sourceType', 'shipmentIds'].includes(target.name)) return;

      const context = shippingContext(session);
      if (target.name === 'saleId') {
        updateCustomer(form, context.sales.get(target.value));
        form.querySelector('[data-shipment-choices]').innerHTML = shipmentChoices(context, target.value);
      }
      form.querySelector('[data-shipment-picker]').hidden = form.elements.sourceType.value !== 'shipment';
      form.querySelector('[data-shipment-error]').hidden = true;
      pickedCurrency(form, context);
      renderPreview(form);
    },

    input(target) {
      const form = target.form;
      if (form?.dataset.form === 'save-receivable' && ['rate', 'adjustmentAmount', 'adjustmentReason'].includes(target.name)) {
        renderPreview(form);
      }
    },

    forms: {
      'save-shipment'(form, data) {
        const id = session.createShipment({ ...Object.fromEntries(data), attachments: fileAttachments(form, data) });
        const saleId = form.dataset.sourceSale;
        finish('出运单已登记。', saleId ? 'sales/' + saleId : 'shipping/' + id);
      },
      'save-receivable'(form, data) {
        const id = form.dataset.id;
        const previous = id ? session.getReceivable(id) : null;
        const input = { ...receivableInput(form), attachments: fileAttachments(form, data, previous) };
        if (input.sourceType === 'shipment' && !input.shipmentIds.length) {
          const error = form.querySelector('[data-shipment-error]');
          error.hidden = false;
          (form.querySelector('[name="shipmentIds"]') ?? error).focus();
          return;
        }
        if (id) session.updateReceivable(id, input);
        const saved = id || session.createReceivable(input);
        finish('结汇草稿已保存，等待老板确认。', 'receivables/' + saved);
      },
      'confirm-receivable'(form) {
        session.confirmReceivable(form.dataset.id);
        finish('结汇已确认，应收汇总已更新。');
      },
    },
  };
}
