import { e } from './view-components.mjs';

const identityFields = ['number', 'bankReference', 'reference', 'account', 'payeeId', 'payeeName', 'payeeAccountName', 'payeeAccount', 'payeeBank', 'paymentMethod', 'date', 'amount', 'currency', 'rate', 'fee'];
const factKey = (data) => JSON.stringify(identityFields.map((field) => data.get(field)));

export function paymentIdentityFields() {
  const submissionId = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('');
  return `<input type="hidden" name="submissionId" value="${e(submissionId)}">
    <fieldset class="sale-form-group full-width" data-payment-conflicts hidden>
      <legend>核对已有付款</legend>
      <ul data-payment-matches></ul>
      <label>不同交易核实依据<textarea name="distinctReason" rows="2" maxlength="500" disabled></textarea></label>
    </fieldset>`;
}

export function showPaymentConflicts(form, error) {
  const existingId = error.existingPaymentId ?? error.existingNumberId;
  if (!error.paymentMatches && !existingId) return false;
  const fields = form.querySelector('[data-payment-conflicts]');
  const key = factKey(new FormData(form));
  const checked = form.dataset.reviewedPaymentFacts === key ? new FormData(form).getAll('reviewedPaymentIds') : [];
  const matches = fields.querySelector('[data-payment-matches]');
  matches.innerHTML = existingId
    ? `<li><a href="#/payments/${e(existingId)}" data-reopen-editor>查看付款单</a></li>`
    : error.paymentMatches.map(({ id, number, bankReference, explanation }) =>
      `<li>付款单号 · <a href="#/payments/${e(id)}" data-reopen-editor>查看并复用付款单 ${e(number)}</a>
        ${bankReference ? ' · 银行流水号 ' + e(bankReference) : ''} · ${e(explanation)}
        <label class="check-label"><input type="checkbox" name="reviewedPaymentIds" value="${e(id)}"
          ${checked.includes(id) ? 'checked' : ''}>已核实与 ${e(number)} 为不同真实交易</label></li>`).join('');
  fields.hidden = false;
  form.dataset.reviewedPaymentFacts = key;
  form.elements.distinctReason.disabled = Boolean(existingId);
  form.elements.distinctReason.closest('label').hidden = Boolean(existingId);
  const alert = form.querySelector('.form-error');
  alert.textContent = existingId ? error.message.replace('内部登记编号', '付款单号') : '该账户及银行流水号已有付款。请逐项核对原付款单。';
  alert.hidden = false;
  fields.before(alert);
  fields.querySelector('a').focus();
  return true;
}

export function paymentReviewInput(form, data) {
  return {
    confirmDistinct: data.has('reviewedPaymentIds') && form.dataset.reviewedPaymentFacts === factKey(data),
    reviewedPaymentIds: data.getAll('reviewedPaymentIds'),
  };
}
