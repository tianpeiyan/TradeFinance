import { decimalUnits, sumCents, toAmount } from './money.mjs';
import { setFieldRequired, showFieldError } from './form-validation.mjs';
import { paymentReviewInput, showPaymentConflicts } from './payment-identity-ui.mjs';
import { purchaseDeposit } from './purchase-payment.mjs';
import { readDraftFields } from './ui-drafts.mjs';
import { playMotion } from './ui-motion.mjs';
import {
  actualPaymentForm, earlyPurchaseForm, eligiblePurchases, paymentForm, paymentLineForm, purchaseForm,
  paymentScopeText, purchaseSaleStatus, purchasingContext,
} from './purchasing-views.mjs';
import { money, options } from './view-components.mjs';

const fieldValue = (row, field) => row.querySelector('[data-line-' + field + ']')?.value ?? '';

function paymentLines(form) {
  return Array.from(form.querySelectorAll('[data-payment-line]'), (row) => {
    const type = fieldValue(row, 'type');
    const line = { type, amount: fieldValue(row, 'amount') };
    if (type === 'goods') line.purchaseId = fieldValue(row, 'purchase');
    if (type === 'direct') line.saleId = fieldValue(row, 'sale');
    return line;
  });
}

function filesFor(form, data, previous) {
  const removed = new Set(data.getAll('removeAttachment'));
  return [
    ...(previous?.attachments ?? []).filter((_, index) => !removed.has(String(index))),
    ...form.elements.attachments.files,
  ];
}

function updateDeposit(form) {
  const { amount, depositBasis, depositAmount, depositRate } = form.elements;
  const byAmount = depositBasis.value === 'amount';
  depositRate.readOnly = byAmount;
  depositAmount.readOnly = !byAmount;
  const calculated = byAmount ? depositRate : depositAmount;
  try {
    const deposit = purchaseDeposit(amount.value, {
      depositBasis: depositBasis.value, depositRate: depositRate.value, depositAmount: depositAmount.value,
    });
    calculated.value = deposit[calculated.name] ?? '';
  } catch {
    calculated.value = '';
  }
}

function updatePaymentTotal(form) {
  const total = form.querySelector('[data-payment-total]');
  const lines = paymentLines(form).filter((line) => line.amount);
  try {
    const cents = sumCents(lines, (line) => decimalUnits(line.amount, 2, '申请金额'));
    total.textContent = '本次申请合计（未保存）' + money(toAmount(cents), form.elements.currency.value);
  } catch {
    total.textContent = '请核对申请金额';
  }
}

function showLineSource(row) {
  const type = fieldValue(row, 'type');
  for (const [container, active] of [['goods', type === 'goods'], ['direct', type === 'direct']]) {
    const group = row.querySelector('[data-' + container + '-field]');
    if (!group) continue;
    const select = group.querySelector('select');
    group.hidden = !active;
    select.disabled = !active;
    setFieldRequired(select, active);
  }
  row.querySelector('[data-payment-line-scope]').textContent = paymentScopeText(type);
}

function updateSuggestedAllocations(form) {
  const fieldset = form.querySelector('[data-manual-allocation]');
  const inputs = Array.from(fieldset.querySelectorAll('[data-allocation]'));
  const amount = form.elements.amount;
  let rest = 0n;
  if (amount.validity.valid && /^\d*(?:\.\d{1,2})?$/.test(amount.value)) {
    rest = decimalUnits(amount.value, 2, '实付金额');
  }
  const partial = inputs.length > 1 && rest > 0n && rest < decimalUnits(amount.max, 2, '批准待付');
  fieldset.hidden = !partial;
  form.elements.allocationConfirmed.disabled = !partial;
  form.elements.allocationConfirmed.required = partial;
  form.elements.allocationConfirmed.checked = false;
  for (const input of inputs) {
    input.disabled = !partial;
    if (!partial) continue;
    const limit = decimalUnits(input.max, 2, '明细剩余');
    const suggested = limit > rest ? rest : limit;
    input.value = toAmount(suggested);
    rest -= suggested;
  }
}

export function createPurchasingUi(session, { openDialog, finish }) {
  function openPurchase({ id, saleId } = {}) {
    const doc = id ? session.getPurchase(id) : {};
    if (id && !doc.editable) return;
    const context = purchasingContext(session);
    const sale = saleId ? session.getSale(saleId) : null;
    openDialog(id ? '编辑采购合同' : '新增采购合同', purchaseForm(context, doc, sale), {
      onDraftField(field) {
        if (field.name === 'depositBasis') updateDeposit(field.form);
      },
      restoreDraft(form) {
        const order = context.sales.get(form.elements.saleId.value);
        form.querySelector('[data-testid="purchase-upstream-status"]').innerHTML = purchaseSaleStatus(order?.status);
        updateDeposit(form);
      },
    });
  }

  function openPayment({ id, purchaseId, saleId } = {}) {
    const doc = id ? session.getPaymentApplication(id) : {};
    if (id && !doc.editable) return;
    const context = purchasingContext(session);
    const purchase = purchaseId ? session.getPurchase(purchaseId) : null;
    const sale = saleId ? session.getSale(saleId) : null;
    if (purchase && purchase.status !== 'approved') return;
    if (sale) {
      const eligible = eligiblePurchases(context, '', '', sale.id);
      if (eligible.length === 1) {
        const [match] = eligible;
        Object.assign(doc, {
          payeeId: match.supplierId, currency: match.currency, rate: match.rate,
          lines: [{ type: 'goods', purchaseId: match.id }],
        });
      }
    }
    openDialog(id ? '编辑付款申请' : '新建付款申请', paymentForm(context, doc, purchase, sale), {
      captureDraft: (form) => [...form.querySelectorAll('[data-payment-line]')].map(readDraftFields),
      restoreDraft(form, lines, fill) {
        const list = form.querySelector('[data-payment-lines]');
        const payment = { payeeId: form.elements.payeeId.value, currency: form.elements.currency.value };
        list.innerHTML = lines.map((_, i) => paymentLineForm(context, payment, i, {},
          i === 0 ? purchase : null, i === 0 ? sale?.id : '')).join('');
        form.dataset.lineSequence = lines.length;
        [...list.children].forEach((row, i) => fill(row, lines[i], (field) => {
          if (field.hasAttribute('data-line-type')) showLineSource(row);
        }));
        updatePaymentTotal(form);
      },
    });
  }

  function refreshPurchases(form) {
    const context = purchasingContext(session);
    const { payeeId, currency } = form.elements;
    for (const select of form.querySelectorAll('select[data-line-purchase]')) {
      const available = eligiblePurchases(context, payeeId.value, currency.value, select.closest('[data-payment-line]').dataset.saleScope);
      const current = select.value;
      select.innerHTML = options([['', '请选择采购合同'], ...available.map((purchase) => [purchase.id, purchase.number])], current);
      if (select.hasAttribute('data-draft-reselect')) select.selectedIndex = -1;
      if (current && !select.value) {
        select.closest('[data-payment-line]').querySelector('[data-payment-line-scope]').textContent =
          '原采购合同与当前收款方或币种不匹配，已清除选择。请选择对应采购合同。';
      }
    }
  }

  function setPurchaseDefaults(form, id) {
    if (!id || form.elements.payeeId.value) return;
    const purchase = session.getPurchase(id);
    const { payeeId, currency, rate } = form.elements;
    payeeId.value = purchase.supplierId;
    currency.value = purchase.currency;
    rate.value = purchase.rate;
    rate.readOnly = purchase.currency === 'CNY';
  }

  return {
    actions: {
      'new-purchase': () => openPurchase(),
      'new-purchase-for-sale': ({ dataset }) => openPurchase({ saleId: dataset.id }),
      'edit-purchase': ({ dataset }) => openPurchase({ id: dataset.id }),
      'new-payment': () => openPayment(),
      'new-payment-for-sale': ({ dataset }) => openPayment({ saleId: dataset.id }),
      'new-payment-for-purchase': ({ dataset }) => openPayment({ purchaseId: dataset.id }),
      'edit-payment': ({ dataset }) => openPayment({ id: dataset.id }),
      'open-early-purchase'({ dataset }) {
        const doc = session.getPurchase(dataset.id);
        if (doc.reviewable && doc.saleStatus !== 'approved') {
          openDialog('提前采购', earlyPurchaseForm(doc, purchasingContext(session)), { returnToPrevious: true });
        }
      },
      'record-payment'({ dataset }) {
        const doc = session.getPaymentApplication(dataset.id);
        if (session.role === 'owner' && doc.status === 'approved' && doc.remainingAmount > 0) {
          openDialog('登记实付', actualPaymentForm(session, doc), {
            captureDraft: (form) => readDraftFields(form.querySelector('[data-manual-allocation]')),
            restoreDraft(form, allocations, fill, warn) {
              updateSuggestedAllocations(form);
              const section = form.querySelector('[data-manual-allocation]');
              const current = readDraftFields(section);
              const changed = allocations.size !== current.size ||
                [...allocations].some(([key, entry]) => !current.has(key) || current.get(key).max !== entry.max);
              if (!section.hidden) fill(section, allocations);
              if (changed) {
                form.elements.allocationConfirmed.checked = false;
                warn('付款明细可付余额已变化，请重新核对本次分配。');
              }
            },
          });
        }
      },
      'add-payment-line'(button) {
        const form = button.form;
        const context = purchasingContext(session);
        const list = form.querySelector('[data-payment-lines]');
        const index = Number(form.dataset.lineSequence);
        form.dataset.lineSequence = index + 1;
        list.insertAdjacentHTML('beforeend', paymentLineForm(context, {
          payeeId: form.elements.payeeId.value, currency: form.elements.currency.value,
        }, index));
        list.lastElementChild.querySelector('select').focus();
        playMotion(list.lastElementChild, 'insert');
      },
      'remove-payment-line'(button) {
        const form = button.form;
        const row = button.closest('[data-payment-line]');
        const nearby = row.nextElementSibling ?? row.previousElementSibling;
        row.remove();
        updatePaymentTotal(form);
        (nearby?.querySelector('[data-line-amount]') ?? form.querySelector('[data-action="add-payment-line"]')).focus();
      },
    },

    change(target) {
      const form = target.form;
      if (form?.dataset.form === 'save-purchase') {
        if (target.name === 'depositBasis') updateDeposit(form);
        if (target.name === 'saleId') {
          const sale = target.value ? session.getSale(target.value) : null;
          form.querySelector('[data-testid="purchase-upstream-status"]').innerHTML = purchaseSaleStatus(sale?.status);
          if (sale) {
            form.elements.currency.value = sale.currency;
            form.elements.rate.value = sale.rate;
            form.elements.rate.readOnly = sale.currency === 'CNY';
            const note = form.querySelector('[data-purchase-upstream-notice]');
            if (note) note.textContent = '币种及汇率已带入本销售订单的值，请核对采购合同中的约定。';
          }
        }
      }
      if (form?.dataset.form !== 'save-payment') return;
      if (target.matches('[data-line-type]')) showLineSource(target.closest('[data-payment-line]'));
      if (target.matches('select[data-line-purchase]')) setPurchaseDefaults(form, target.value);
      if (target.name === 'currency' || target.name === 'payeeId' || target.matches('select[data-line-purchase]')) {
        refreshPurchases(form);
        updatePaymentTotal(form);
      }
    },

    input(target) {
      const form = target.form;
      if (form?.dataset.form === 'save-purchase' && ['amount', 'depositRate', 'depositAmount'].includes(target.name)) {
        updateDeposit(form);
      }
      if (form?.dataset.form === 'save-payment' && target.matches('[data-line-amount]')) updatePaymentTotal(form);
      if (form?.dataset.form === 'record-payment') {
        if (target.name === 'amount') updateSuggestedAllocations(form);
        if (target.matches('[data-allocation]')) form.elements.allocationConfirmed.checked = false;
      }
    },

    forms: {
      'approve-early-purchase'(form, data) {
        session.approvePurchase(form.dataset.id, { allowUnapprovedSale: true, reason: data.get('reason') });
        finish('提前采购已确认。');
      },
      'save-purchase'(form, data, intent) {
        const { id, sourceSale } = form.dataset;
        const previous = id ? session.getPurchase(id) : undefined;
        const input = {
          ...Object.fromEntries(data), invoiceRequired: form.elements.invoiceRequired.checked,
          attachments: filesFor(form, data, previous),
        };
        const submit = intent === 'submit';
        if (submit && !input.attachments.length) {
          showFieldError(form.elements.attachments, '请添加采购合同附件。');
          return;
        }
        if (id) session.updatePurchase(id, input, { submit });
        else session.createPurchase(input, { submit });
        finish(submit ? '采购合同已提交审批。' : '采购合同已保存。', id ? 'purchasing/' + id : sourceSale ? 'sales/' + sourceSale : 'purchasing');
      },
      'save-payment'(form, data, intent) {
        const { id, sourcePurchase, sourceSale } = form.dataset;
        const previous = id ? session.getPaymentApplication(id) : undefined;
        const input = {
          ...Object.fromEntries(data), lines: paymentLines(form), attachments: filesFor(form, data, previous),
        };
        const submit = intent === 'submit';
        if (id) session.updatePaymentApplication(id, input, { submit });
        else session.createPaymentApplication(input, { submit });
        const back = sourcePurchase ? 'purchasing/' + sourcePurchase : sourceSale ? 'sales/' + sourceSale : 'payments';
        finish(submit ? '付款申请已提交审批。' : '付款申请已保存。', id ? 'payments/' + id : back);
      },
      'record-payment'(form, data) {
        const input = { ...Object.fromEntries(data), attachments: filesFor(form, data), ...paymentReviewInput(form, data) };
        if (!form.querySelector('[data-manual-allocation]').hidden) {
          if (!form.elements.allocationConfirmed.checked) throw new Error('请确认本次分配金额。');
          input.allocations = Array.from(form.querySelectorAll('[data-allocation]'))
            .filter((field) => Number(field.value) > 0)
            .map((field) => ({ lineId: field.dataset.allocation, amount: field.value }));
        }
        try {
          session.recordPayment(form.dataset.id, input);
        } catch (error) {
          if (showPaymentConflicts(form, error)) return;
          throw error;
        }
        finish('实付已登记，付款进度与财务统计已更新。');
      },
    },
  };
}
