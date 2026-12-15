import { inputField, selectField, syncCashParty } from './cash-fields.mjs';
import { action, e } from './view-components.mjs';
import { payeeBankDetails } from './payee.mjs';

export function payeeFields(parties, doc, { purchase, approved = false } = {}) {
  const id = doc.payeeId ?? purchase?.supplierId ?? '';
  const lockedId = purchase?.supplierId || (approved && id);
  const choices = parties.filter((item) => !lockedId || item.id === lockedId)
    .map((item) => [item.id, approved && item.id === id && doc.payeeName ? doc.payeeName : item.name]);
  const create = purchase || approved ? '' : action('新建收款方', 'new-payee', null, 'quiet');
  return '<div class="field-with-action">' +
    selectField('收款方', 'payeeId', [['', '直接填写收款方'], ...choices], id) + create + '</div>' +
    inputField('收款方名称', 'payeeName', id ? '' : doc.payeeName, 'maxlength="120"', !id,
      'data-unknown-party' + (id ? ' hidden' : ''));
}

export function methodField(value, { planned = false, historical = false } = {}) {
  const choices = ['银行转账', '微信付款', '二维码付款', '现金'];
  return inputField(planned ? '计划付款方式' : '付款方式', 'paymentMethod',
    value || (planned || historical ? '' : choices[0]),
    'list="payment-methods" maxlength="80" placeholder="选择或自填"', !planned && !historical) +
    '<datalist id="payment-methods">' + choices.map((name) => '<option value="' + e(name) + '"></option>').join('') + '</datalist>';
}

export function recipientFields(doc = {}) {
  const bank = payeeBankDetails({}, doc);
  return inputField('收款账户名', 'payeeAccountName', bank.payeeAccountName, 'maxlength="120"') +
    inputField('收款账号', 'payeeAccount', bank.payeeAccount, 'maxlength="150"') +
    inputField('收款开户行', 'payeeBank', bank.payeeBank, 'maxlength="120"');
}

export function recipientFacts(doc) {
  return [['收款账户名', e(doc.payeeAccountName || '未记录')], ['收款账号', e(doc.payeeAccount || '未记录')],
    ['收款开户行', e(doc.payeeBank || '未记录')]];
}

export function changePayee(control, session, defaults) {
  syncCashParty(control);
  const fields = control.form.elements;
  const selected = session.listCustomers().find((party) => party.id === control.value);
  const bank = payeeBankDetails({}, defaults ?? selected ?? {});
  for (const [key, value] of Object.entries(bank)) fields[key].value = value;
  if (control.value) fields.payeeName.value = '';
}
