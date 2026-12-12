import { inputField } from './cash-fields.mjs';
import { e, money } from './view-components.mjs';

const factKey = (data) => JSON.stringify(['number', 'customerId', 'payerName', 'amount', 'currency', 'rate', 'date',
  'account', 'bankReference'].map((name) => data.get(name)));

export function incomeIdentityFields() {
  return '<input type="hidden" name="submissionId" value="' + crypto.randomUUID() + '">' +
    inputField('到账账户', 'account', '', 'maxlength="150"') +
    inputField('银行外部参考号', 'bankReference', '', 'maxlength="150"') +
    '<p class="muted full-width">内部登记编号与银行参考号分开填写。银行资料暂缺时仍可登记，到账计入现金并标记待核对。</p>' +
    `<fieldset class="sale-form-group full-width" data-income-conflicts hidden>
      <legend>核对已有到账</legend>
      <ul data-income-matches></ul>
      <label hidden>不同交易依据<textarea name="distinctReason" rows="2" maxlength="500" disabled></textarea></label>
    </fieldset>`;
}

export function incomeReviewInput(form, data) {
  const reviewedIncomeIds = data.getAll('reviewedIncomeIds');
  return {
    reviewedIncomeIds,
    confirmDistinct: reviewedIncomeIds.length > 0 && form.dataset.reviewedIncomeFacts === factKey(data),
  };
}

export function showIncomeConflicts(form, error) {
  if (!error.incomeMatches) return false;
  const fields = form.querySelector('[data-income-conflicts]');
  const key = factKey(new FormData(form));
  const previous = form.dataset.reviewedIncomeFacts === key ? new FormData(form).getAll('reviewedIncomeIds') : [];
  form.dataset.reviewedIncomeFacts = key;
  fields.querySelector('[data-income-matches]').innerHTML = error.incomeMatches.map((row) => {
    const page = row.saleId ? 'settlement' : 'receipts';
    const label = row.saleId ? '查看原退税' : '查看并复用水单';
    const checkbox = error.allowReview ? `<label class="check-label"><input type="checkbox" name="reviewedIncomeIds"
      value="${e(row.id)}"${previous.includes(row.id) ? ' checked' : ''}>已核实与 ${e(row.number)} 为不同交易</label>` : '';
    return `<li>登记号 · <a href="#/${page}/${e(row.id)}" data-reopen-editor>${label} ${e(row.number)}</a>
      ${row.bankReference ? ' · 银行参考号 ' + e(row.bankReference) : ''}
      · ${e(row.date)} · ${e(row.currency)} ${money(row.amount, row.currency)}
      <small class="cash-cell-note">账户 ${e(row.account || '未填写')}</small>
      ${checkbox}</li>`;
  }).join('');
  fields.hidden = false;
  const reason = form.elements.distinctReason;
  reason.disabled = !error.allowReview;
  reason.closest('label').hidden = !error.allowReview;
  const alert = form.querySelector('.form-error');
  alert.textContent = error.message;
  alert.hidden = false;
  fields.querySelector('a').focus();
  return true;
}
