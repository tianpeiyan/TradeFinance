import { syncCashParty } from './cash-fields.mjs';
import { changePayee } from './payee-ui.mjs';
import { decimalUnits, sumCents, toAmount } from './money.mjs';
import { setFieldRequired, showFieldError } from './form-validation.mjs';
import { paymentReviewInput, showPaymentConflicts } from './payment-identity-ui.mjs';
import { balanceAfter } from './payment-line-ui.mjs';
import { purchaseDeposit } from './purchase-payment.mjs';
import { readDraftFields } from './ui-drafts.mjs';
import { playMotion } from './ui-motion.mjs';
import {
  actualPaymentForm, bindingForm, earlyPurchaseForm, eligiblePurchases, paymentForm, paymentLineForm, purchaseForm,
  purchaseOptions, purchaseSaleStatus, purchasingContext,
} from './purchasing-views.mjs';
import { money } from './view-components.mjs';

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

// Track the units behind the values separately from the currently selected sale.
const purchaseEditors = new WeakMap();
const purchaseMoneyFields = ['currency', 'rate', 'amount', 'depositAmount', 'depositRate'];

function showPurchaseReview(form, editor) {
  const review = form.querySelector('[data-currency-review]');
  const check = form.elements.currencyReviewed;
  review.hidden = check.disabled = !editor.comparisons.length;
  check.required = !check.disabled;
  check.checked = false;
  review.querySelector('[data-previous-amounts]').textContent = editor.comparisons.join('。');
}

function changePurchaseCurrency(form, editor) {
  const { currency, rate, amount, depositAmount } = form.elements;
  if (editor.currency === currency.value) return;
  if (form.dataset.id || amount.value || depositAmount.value || editor.comparisons.length) {
    const previous = '原 ' + editor.currency + ' 合同金额 ' + (amount.value || '未填') +
      ' · 汇率 ' + (rate.value || '未填') + ' · 定金 ' + (depositAmount.value || '未填');
    // A user may clear the old amount before selecting the new currency.
    const saved = form.dataset.id && '原 ' + editor.currency + ' 合同金额 ' + amount.defaultValue +
      ' · 汇率 ' + rate.defaultValue + ' · 定金 ' + (depositAmount.defaultValue || '未填');
    editor.comparisons = [...new Set([editor.comparisons[0] || saved || previous, previous])];
    showPurchaseReview(form, editor);
  }
  editor.currency = currency.value;
  rate.readOnly = currency.value === 'CNY';
  rate.value = rate.readOnly ? '1' : '';
}

function updatePaymentTotal(form) {
  const total = form.querySelector('[data-payment-total]');
  const lines = paymentLines(form).filter((line) => line.amount);
  try {
    const cents = sumCents(lines, (line) => decimalUnits(line.amount, 2, '申请金额'));
    total.textContent = '申请合计 ' + money(toAmount(cents), form.elements.currency.value);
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
  row.querySelector('[data-payment-line-scope]').hidden = true;
}

function previewApprovedLines(form) {
  const fieldset = form.querySelector('[data-manual-allocation]');
  const summary = form.querySelector('[data-approved-preview]');
  summary.hidden = !fieldset.hidden;
  const inputs = [...fieldset.querySelectorAll('[data-allocation]')];
  const targets = (fieldset.hidden ? summary : fieldset).querySelectorAll('strong');
  const amount = form.elements.amount;
  for (const [index, input] of inputs.entries()) {
    const value = !fieldset.hidden ? input.value : inputs.length === 1 ? amount.value
      : amount.value && amount.valueAsNumber === Number(amount.max) ? input.max : '';
    try {
      targets[index].textContent = value ? balanceAfter(decimalUnits(input.max, 2, '明细剩余'),
        decimalUnits(value, 2, '分配金额', { allowZero: true }), fieldset.dataset.currencyCode) : '';
    } catch {
      targets[index].textContent = '请核对分配金额';
    }
  }
}

function updateSuggestedAllocations(form) {
  const fieldset = form.querySelector('[data-manual-allocation]');
  const inputs = Array.from(fieldset.querySelectorAll('[data-allocation]'));
  const amount = form.elements.amount;
  let rest = 0n;
  if (amount.validity.valid && /^\d*(?:\.\d{1,2})?$/.test(amount.value)) {
    rest = decimalUnits(amount.value, 2, '付款金额');
  }
  const partial = inputs.length > 1 && rest > 0n && rest < decimalUnits(amount.max, 2, '申请待付');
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
  previewApprovedLines(form);
}

export function createPurchasingUi(session, { openDialog, finish }) {
  function openPurchase({ id, saleId } = {}) {
    const doc = id ? session.getPurchase(id) : {};
    if (id && !doc.editable) return;
    const sale = saleId ? session.getSale(saleId) : null;
    openDialog(id ? '编辑采购合同' : '新增采购合同', () => purchaseForm(purchasingContext(session), doc, sale), {
      initialize(form) {
        if (form) purchaseEditors.set(form, {
          currency: form.elements.currency.value, comparisons: [], token: doc.currencyToken,
        });
      },
      captureDraft: (form) => purchaseEditors.get(form),
      onDraftField(field) {
        if (field.name === 'depositBasis') updateDeposit(field.form);
      },
      restoreDraft(form, saved, fill, warn) {
        const editor = purchaseEditors.get(form);
        if (saved.token !== editor.token) {
          for (const key of ['currency', 'rate', 'amount', 'depositBasis', 'depositRate', 'depositAmount']) {
            form.elements[key].value = doc[key] ?? '';
          }
          form.elements.rate.readOnly = doc.currency === 'CNY';
          warn('采购依据已变化，金额和汇率以最新合同为准，请重新核对。');
        } else {
          editor.currency = form.elements.currency.value;
          editor.comparisons = saved.comparisons;
          showPurchaseReview(form, editor);
        }
        const order = session.listSales().find((item) => item.id === form.elements.saleId.value);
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
    openDialog(id ? '编辑付款申请' : '新建付款申请', paymentForm(context, doc, purchase, sale), {
      initialize(form) {
        syncCashParty(form.elements.payeeId);
        reviewSupplement(form, context);
      },
      onDraftField(field) {
        if (field.name === 'payeeId') syncCashParty(field);
      },
      captureDraft: (form) => ({
        lines: [...form.querySelectorAll('[data-payment-line]')].map(readDraftFields), autoPayee: form.dataset.autoPayee,
      }),
      restoreDraft(form, { lines, autoPayee }, fill) {
        if (autoPayee) form.dataset.autoPayee = autoPayee;
        const list = form.querySelector('[data-payment-lines]');
        const payment = { payeeId: form.elements.payeeId.value, currency: form.elements.currency.value };
        list.innerHTML = lines.map((_, i) => paymentLineForm(context, payment, i, {},
          i === 0 ? purchase : null, i === 0 ? sale?.id : '')).join('');
        form.dataset.lineSequence = lines.length;
        [...list.children].forEach((row, i) => fill(row, lines[i], (field) => {
          if (field.hasAttribute('data-line-type')) showLineSource(row);
        }));
        updatePaymentTotal(form);
        reviewSupplement(form, context);
      },
    });
  }

  function reviewSupplement(form, context) {
    const notice = form.querySelector('[data-extra-payment]');
    const check = form.elements.supplementReviewed;
    const paid = new Set(paymentLines(form).flatMap((line) => {
      const contract = context.purchases.get(line.purchaseId);
      return contract?.unpaidAmount === 0 ? [contract.number] : [];
    }));
    notice.hidden = check.disabled = !paid.size;
    check.required = !check.disabled;
    setFieldRequired(form.elements.purpose, !check.disabled);
    check.checked = false;
    notice.querySelector('[data-paid-contracts]').textContent = paid.size
      ? '采购合同 ' + [...paid].join('、') + ' 已付清。请核对补差或追加用途，避免重复申请。' : '';
  }

  function refreshPurchases(form) {
    const context = purchasingContext(session);
    const { payeeId, currency } = form.elements;
    if (form.dataset.autoPayee && !paymentLines(form).some((line) => line.purchaseId)) {
      payeeId.value = '';
      changePayee(payeeId, session);
      delete form.dataset.autoPayee;
    }
    for (const select of form.querySelectorAll('select[data-line-purchase]')) {
      const available = eligiblePurchases(context, payeeId.value, currency.value, select.closest('[data-payment-line]').dataset.saleScope);
      const current = select.value;
      select.innerHTML = purchaseOptions(available, current);
      if (select.hasAttribute('data-draft-reselect')) select.selectedIndex = -1;
      const notice = select.closest('[data-payment-line]').querySelector('[data-payment-line-scope]');
      if (select.value) notice.hidden = true;
      if (current && !select.value) {
        notice.hidden = false;
        notice.textContent =
          '原采购合同与当前收款方或币种不匹配，已清除选择。请选择对应采购合同。';
      }
    }
    reviewSupplement(form, context);
  }

  function setPurchaseDefaults(form, id) {
    if (!id || form.elements.payeeId.value) return;
    const purchase = session.getPurchase(id);
    const { payeeId, currency, rate } = form.elements;
    if (!form.elements.payeeName.value.trim() && !form.dataset.manualPayee) {
      payeeId.value = purchase.supplierId;
      changePayee(payeeId, session);
      form.dataset.autoPayee = purchase.supplierId;
    }
    currency.value = purchase.currency;
    rate.value = purchase.rate;
    rate.readOnly = purchase.currency === 'CNY';
  }

  return {
    actions: {
      'new-purchase': () => openPurchase(),
      'new-purchase-for-sale': ({ dataset }) => openPurchase({ saleId: dataset.id }),
      'bind-purchase'({ dataset }) {
        const doc = session.getPurchase(dataset.id);
        if (session.role === 'owner' && !doc.saleId) openDialog('关联销售订单', bindingForm(session, doc));
      },
      'edit-purchase': ({ dataset }) => openPurchase({ id: dataset.id }),
      'new-payment': () => openPayment(),
      'new-payment-for-sale': ({ dataset }) => openPayment({ saleId: dataset.id }),
      'new-payment-for-purchase': ({ dataset }) => openPayment({ purchaseId: dataset.id }),
      'edit-payment': ({ dataset }) => openPayment({ id: dataset.id }),
      'open-early-purchase'({ dataset }) {
        const doc = session.getPurchase(dataset.id);
        if (doc.reviewable && doc.saleId && doc.saleStatus !== 'approved') {
          openDialog('提前采购', earlyPurchaseForm(doc, purchasingContext(session)), { returnToPrevious: true });
        }
      },
      'record-payment'({ dataset }) {
        const doc = session.getPaymentApplication(dataset.id);
        if (session.role === 'owner' && doc.status === 'approved' && doc.remainingAmount > 0) {
          openDialog('登记付款', actualPaymentForm(session, doc), {
            initialize: (form) => syncCashParty(form.elements.payeeId),
            onDraftField(field) {
              if (field.name === 'payeeId') syncCashParty(field);
            },
            captureDraft: (form) => readDraftFields(form.querySelector('[data-manual-allocation]')),
            restoreDraft(form, allocations, fill, warn) {
              updateSuggestedAllocations(form);
              const section = form.querySelector('[data-manual-allocation]');
              const current = readDraftFields(section);
              const changed = allocations.size !== current.size ||
                [...allocations].some(([key, entry]) => !current.has(key) || current.get(key).max !== entry.max);
              if (!section.hidden) fill(section, allocations);
              previewApprovedLines(form);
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
        refreshPurchases(form);
        updatePaymentTotal(form);
        (nearby?.querySelector('[data-line-amount]') ?? form.querySelector('[data-action="add-payment-line"]')).focus();
      },
    },

    change(target) {
      const form = target.form;
      if (form?.dataset.form === 'save-purchase') {
        const editor = purchaseEditors.get(form);
        if (target.name === 'currency') changePurchaseCurrency(form, editor);
        if (target.name === 'depositBasis') updateDeposit(form);
        if (target.name === 'saleId') {
          const sale = target.value ? session.getSale(target.value) : null;
          form.querySelector('[data-testid="purchase-upstream-status"]').innerHTML = purchaseSaleStatus(sale?.status);
          const note = form.querySelector('[data-purchase-upstream-notice]');
          note.textContent = sale ? '已保留采购币种、汇率和金额，请按供应商合同核对。' : '';
        }
      }
      if (form?.dataset.form === 'record-payment' && target.name === 'payeeId') {
        const doc = session.getPaymentApplication(form.dataset.id);
        changePayee(target, session, target.value === doc.payeeId ? doc : undefined);
      }
      if (form?.dataset.form !== 'save-payment') return;
      if (target.name === 'payeeId') {
        delete form.dataset.autoPayee;
        form.dataset.manualPayee = target.value ? '' : 'true';
        changePayee(target, session);
      }
      if (target.matches('[data-line-type]')) {
        const row = target.closest('[data-payment-line]');
        showLineSource(row);
        if (target.value !== 'goods') row.querySelector('[data-line-purchase]').value = '';
        refreshPurchases(form);
      }
      if (target.matches('select[data-line-purchase]')) setPurchaseDefaults(form, target.value);
      if (target.name === 'currency' || target.name === 'payeeId' || target.matches('select[data-line-purchase]')) {
        refreshPurchases(form);
        updatePaymentTotal(form);
      }
    },

    input(target) {
      const form = target.form;
      if (form?.dataset.form === 'save-purchase') {
        if (purchaseMoneyFields.includes(target.name) || ['depositBasis', 'saleId', 'supplierId'].includes(target.name)) {
          form.elements.currencyReviewed.checked = false;
        }
        if (['amount', 'depositRate', 'depositAmount'].includes(target.name)) updateDeposit(form);
      }
      if (form?.dataset.form === 'save-payment' && target.name !== 'supplementReviewed') {
        form.elements.supplementReviewed.checked = false;
        if (target.matches('[data-line-amount]')) updatePaymentTotal(form);
      }
      if (form?.dataset.form === 'record-payment') {
        if (target.name === 'amount') updateSuggestedAllocations(form);
        if (target.matches('[data-allocation]')) {
          form.elements.allocationConfirmed.checked = false;
          previewApprovedLines(form);
        }
      }
    },

    forms: {
      async 'bind-purchase'(form, data) {
        await session.bindPurchaseToSale(form.dataset.id, data.get('saleId'));
        if (form.isConnected) finish('已关联销售订单，相关付款归属已更新。', 'purchasing/' + form.dataset.id);
      },
      'approve-early-purchase'(form, data) {
        session.approvePurchase(form.dataset.id, { allowUnapprovedSale: true, reason: data.get('reason') });
        finish('提前采购已确认。');
      },
      'save-purchase'(form, data, intent) {
        const { id, sourceSale } = form.dataset;
        const previous = id ? session.getPurchase(id) : undefined;
        const input = {
          ...Object.fromEntries(data), invoiceRequired: form.elements.invoiceRequired.checked,
          currencyReviewed: form.elements.currencyReviewed.checked, expectedCurrencyToken: purchaseEditors.get(form).token,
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
        finish('付款已保存。');
      },
    },
  };
}
