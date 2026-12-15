import { clean, requiredText } from './money.mjs';

// The outgoing account (account) identifies the bank transaction. These
// separate fields describe the recipient as recorded on the document.
export function payeeBankDetails(input, defaults = {}) {
  return {
    payeeAccountName: clean(input.payeeAccountName ?? defaults.payeeAccountName ?? defaults.accountName),
    payeeAccount: clean(input.payeeAccount ?? defaults.payeeAccount ?? defaults.accountNumber),
    payeeBank: clean(input.payeeBank ?? defaults.payeeBank ?? defaults.bankName),
  };
}

export function payeeSnapshot(input, getCustomer, application, previous) {
  const payeeId = clean(input.payeeId ?? (input.payeeName == null ? application?.payeeId : ''));
  const party = payeeId && getCustomer(payeeId);
  if (payeeId && !party) throw new Error('请选择有效的收款方。');
  if (application?.payeeId && payeeId && application.payeeId !== payeeId) {
    throw new Error('收款方与已审批的付款申请不一致。');
  }
  const same = application && application.payeeId === payeeId;
  const payeeName = payeeId
    ? (same && application.payeeName) || party.name
    : requiredText(input.payeeName ?? (same ? application.payeeName : ''), '请填写收款方名称。');
  const reuse = same && (!application.payeeName || payeeName === application.payeeName);
  // A retry may arrive after the customer was edited. Compare explicit
  // overrides with the original payment, without re-reading its defaults.
  const retry = previous && previous.payeeId === payeeId;
  return {
    payeeId, payeeName,
    ...payeeBankDetails(input, retry ? previous : reuse ? application : party || {}),
    paymentMethod: clean(input.paymentMethod ?? application?.paymentMethod),
  };
}
