import { decimalUnits, toAmount } from './money.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { e, money } from './view-components.mjs';

const cents = (amount) => decimalUnits(amount, 2, '分配金额', { allowZero: true });

export function paymentLineLabel(doc, index, purchase, available) {
  const line = doc.lines[index];
  const contract = line.purchaseId ? '采购合同 ' + purchase : '无采购合同';
  return [doc.number, '明细 ' + (index + 1), contract, paymentTypes[line.type],
    doc.currency + ' 可付 ' + money(toAmount(available), doc.currency)].join(' · ');
}

export function paymentLineOptions(session, { payee, currency, type, saleId, contracts, purchaseId, minimum = 0, release }) {
  if (!type) return '';
  const order = saleId ? session.getSale(saleId).number : '';
  const numbers = new Map(contracts.map((doc) => [doc.id, doc.number]));
  const choices = [];
  for (const doc of session.listPaymentApplications()) {
    if (doc.status !== 'approved' || (payee && doc.payeeId && doc.payeeId !== payee) || doc.currency !== currency) continue;
    for (const [index, line] of doc.lines.entries()) {
      if (line.type !== type || line.saleId !== saleId || (purchaseId && line.purchaseId !== purchaseId)) continue;
      if (line.purchaseId && !numbers.has(line.purchaseId)) continue;
      // A split releases its own previous commitment before reserving the new portions.
      const released = doc.id === release?.applicationId && line.id === release.lineId ? cents(release.amount) : 0n;
      const available = cents(line.remainingAmount) + released;
      if (!available || available < cents(minimum)) continue;
      const label = paymentLineLabel(doc, index, numbers.get(line.purchaseId), available);
      choices.push(`<option value="${e(doc.id + '/' + line.id)}" data-credit="${available}" data-code="${e(currency)}"
        data-purchase="${e(line.purchaseId)}" data-order="${e(order)}">${e(label)} · ${e(doc.payeeName || '未记录')}${doc.purpose ? ' · ' + e(doc.purpose) : ''}</option>`);
    }
  }
  return choices.join('');
}

export function setPaymentLines(control, prompt, lines) {
  const selected = control.value;
  control.innerHTML = `<option value="">${e(prompt)}</option>` + lines;
  if (control.hasAttribute('data-draft-reselect')) control.selectedIndex = -1;
  else if (selected) control.value = selected;
  if (selected && !control.value) {
    control.selectedIndex = 0;
    return true;
  }
  return false;
}

export const paymentPreview = (fixedAmount = '') =>
  `<p class="d2-reference full-width" data-payment-preview="${e(fixedAmount)}" role="status" hidden></p>`;

export function balanceAfter(available, allocated, currency) {
  if (allocated === null) return '请核对分配金额';
  const difference = available - allocated;
  return difference >= 0n ? '分配后剩余 ' + money(toAmount(difference), currency)
    : '超出可付额度 ' + money(toAmount(-difference), currency);
}

export function previewPaymentLines(form, changed) {
  const selected = [];
  const totals = new Map();
  for (const preview of form.querySelectorAll('[data-payment-preview]')) {
    const row = preview.closest('[data-funding-row], [data-split-row], form');
    const control = row.querySelector('[name="applicationLine"], [data-funding-field="applicationLine"]');
    preview.hidden = !control.value;
    if (preview.hidden) {
      preview.textContent = '';
      continue;
    }
    const option = control.selectedOptions[0];
    const purchase = row.querySelector('[name="purchaseId"], [data-funding-field="purchaseId"]');
    if (changed === purchase) delete purchase.dataset.fromApplication;
    if (changed === control && purchase && !purchase.disabled && option.dataset.purchase &&
        (!purchase.value || purchase.value === purchase.dataset.fromApplication)) {
      purchase.value = option.dataset.purchase;
      purchase.dataset.fromApplication = option.dataset.purchase;
      delete purchase.dataset.draftReselect;
    }
    const input = row.querySelector('[name="amount"], [data-funding-field="allocationAmount"]');
    const value = preview.dataset.paymentPreview || input?.value;
    const total = totals.get(control.value);
    try {
      totals.set(control.value, total === null || input?.validity.badInput ? null : (total ?? 0n) + cents(value || 0));
    } catch {
      totals.set(control.value, null);
    }
    selected.push({ preview, option, purchase });
  }
  for (const { preview, option, purchase } of selected) {
    const { order, code, credit, purchase: contract } = option.dataset;
    const balance = balanceAfter(BigInt(credit), totals.get(option.value), code);
    const mismatch = purchase?.value && purchase.value !== contract;
    preview.textContent = [order ? '销售订单 ' + order : '无销售订单', option.textContent,
      mismatch ? '所选采购合同与申请明细不符，请重新选择' : balance].join(' · ');
  }
}
