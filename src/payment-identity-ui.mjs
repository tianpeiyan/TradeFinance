import { e } from './view-components.mjs';

const identityFields = ['number', 'bankReference', 'reference', 'account', 'payeeId', 'payeeName', 'date', 'amount', 'currency', 'rate', 'fee'];
const factKey = (data) => JSON.stringify(identityFields.map((field) => data.get(field)));

export function paymentIdentityFields() {
  const submissionId = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('');
  return `<input type="hidden" name="submissionId" value="${e(submissionId)}">
    <fieldset class="sale-form-group full-width" data-payment-conflicts hidden>
      <legend>核对已有付款</legend>
      <ul data-payment-matches></ul>
      <label class="check-label"><input type="checkbox" name="confirmDistinct" disabled>已核实为不同真实交易</label>
      <label>不同交易核实依据<textarea name="distinctReason" rows="2" maxlength="500" disabled></textarea></label>
    </fieldset>`;
}

export function showPaymentConflicts(form, error) {
  if (!error.paymentMatches) return false;
  const fields = form.querySelector('[data-payment-conflicts]');
  fields.querySelector('[data-payment-matches]').innerHTML = error.paymentMatches.map(({ id, number, explanation }) =>
    `<li><a href="#/payments/${e(id)}" data-reopen-editor>查看并复用实付 ${e(number)}</a> ${e(explanation)}</li>`).join('');
  fields.hidden = false;
  form.dataset.reviewedPaymentFacts = factKey(new FormData(form));
  form.dataset.reviewedPaymentIds = error.paymentMatches.map(({ id }) => id).join(',');
  form.elements.confirmDistinct.checked = false;
  form.elements.confirmDistinct.disabled = false;
  form.elements.distinctReason.disabled = false;
  const alert = form.querySelector('.form-error');
  alert.textContent = '请核对已有记录。登记不同真实交易时请确认并提供依据。';
  alert.hidden = false;
  fields.querySelector('a').focus();
  return true;
}

export function paymentReviewInput(form, data) {
  return {
    confirmDistinct: data.has('confirmDistinct') && form.dataset.reviewedPaymentFacts === factKey(data),
    reviewedPaymentIds: form.dataset.reviewedPaymentIds?.split(','),
  };
}
