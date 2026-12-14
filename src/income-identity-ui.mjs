import { inputField } from './cash-fields.mjs';
import { e, money } from './view-components.mjs';

export function incomeIdentityFields() {
  return '<input type="hidden" name="submissionId" value="' + crypto.randomUUID() + '">' +
    inputField('收款账户', 'account', '', 'maxlength="150"') +
    inputField('银行流水号', 'bankReference', '', 'maxlength="150"') +
    '<ul data-income-conflicts hidden class="full-width"></ul>';
}

export function showIncomeConflicts(form, error) {
  if (!error.incomeMatches) return false;
  const fields = form.querySelector('[data-income-conflicts]');
  const details = fields.closest('details');
  if (details) details.open = true;
  fields.innerHTML = error.incomeMatches.map((row) => {
    const page = row.saleId ? 'settlement' : 'receipts';
    const label = row.saleId ? '查看退税收款单' : '查看收款单';
    return `<li><a href="#/${page}/${e(row.id)}" data-reopen-editor>${label} ${e(row.number)}</a>
      ${row.bankReference ? ' · 银行流水号 ' + e(row.bankReference) : ''}
      · ${e(row.date)} · ${money(row.amount, row.currency)}</li>`;
  }).join('');
  fields.hidden = false;
  const alert = form.querySelector('.form-error');
  alert.textContent = error.message;
  alert.hidden = false;
  alert.classList.add('full-width');
  if (details) details.after(alert, fields);
  else fields.before(alert);
  fields.querySelector('a').focus();
  alert.scrollIntoView({ block: 'center' });
  return true;
}
