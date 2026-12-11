import { clean, requiredText } from './money.mjs';
import { activity } from './cash-values.mjs';

const normalized = (value) => clean(value).normalize('NFKC').toUpperCase();

export const paymentDisplayNumber = (record) =>
  (record.origin === 'approved' ? record.reference : record.number) || record.number || record.id;

function samePayee(first, second) {
  const firstId = first.payeeId || first.confirmedPayeeId;
  const secondId = second.payeeId || second.confirmedPayeeId;
  return firstId && secondId ? firstId === secondId : normalized(first.payeeName) === normalized(second.payeeName);
}

function factDifferences(first, second) {
  return [
    ['实际付款日期', first.date === second.date],
    ['收款方', samePayee(first, second)],
    ['币种', first.currency === second.currency],
    ['本金', first.amountCents === second.amountCents],
  ].filter(([, matches]) => !matches).map(([label]) => label);
}

export function paymentConflicts(records, proposed) {
  const account = normalized(proposed.account);
  const reference = normalized(proposed.bankReference);
  return records.flatMap((record) => {
    const previousAccount = normalized(record.account);
    const previousReference = normalized(record.bankReference ?? record.reference);
    if (account && previousAccount && account !== previousAccount) return [];
    if (reference && previousReference && reference !== previousReference) return [];

    const different = factDifferences(record, proposed);
    const sameReference = reference && reference === previousReference;
    const sameAccount = account && account === previousAccount;
    let explanation;
    if (sameAccount && sameReference) {
      if (record.feeCents !== proposed.feeCents) different.push('手续费');
      if (record.rateUnits !== proposed.rateUnits) different.push('历史汇率');
      explanation = different.length ? '同账户银行参考号的资料冲突：' + different.join('、') : '同账户、银行参考号及付款事实均一致';
    } else if (sameReference || !different.length) {
      const missing = [!sameAccount && '付款账户', !sameReference && '银行参考号'].filter(Boolean);
      explanation = '疑似重复，缺少可核对的' + missing.join('及') +
        (different.length ? '，已有资料不同：' + different.join('、') : '，日期、收款方、币种和本金一致');
    }
    return explanation ? [{ id: record.id, number: paymentDisplayNumber(record), explanation }] : [];
  });
}

export function checkPaymentIdentity(records, proposed, input, getRole) {
  const known = proposed.submissionId && records.find((record) => record.submissionId === proposed.submissionId);
  if (known) {
    const same = known.origin === proposed.origin && known.applicationId === proposed.applicationId &&
      (known.origin !== 'exceptional' || known.number === proposed.number) &&
      normalized(known.account) === normalized(proposed.account) &&
      normalized(known.bankReference) === normalized(proposed.bankReference) &&
      !factDifferences(known, proposed).length && known.feeCents === proposed.feeCents && known.rateUnits === proposed.rateUnits;
    if (same) return { existingId: known.id };
    throw new Error('同一提交身份的付款资料已变更。请查看原登记，再核对是否为另一笔付款。');
  }

  const matches = paymentConflicts(records, proposed);
  if (!matches.length) return {};
  const relatedPaymentIds = matches.map(({ id }) => id);
  const reviewed = input.reviewedPaymentIds;
  const currentReview = reviewed == null || (Array.isArray(reviewed) &&
    reviewed.length === relatedPaymentIds.length && relatedPaymentIds.every((id) => reviewed.includes(id)));
  if (input.confirmDistinct === true && currentReview && clean(input.distinctReason)) {
    return { distinctTransaction: {
      ...activity(getRole, requiredText(input.distinctReason, '请填写不同真实交易的核实依据。')),
      relatedPaymentIds,
    } };
  }
  const details = matches.map(({ number, explanation }) => `${number}（${explanation}）`).join('；');
  const error = new Error('请核对已有实付并复用其关联。确认为不同真实交易时，需填写核实依据。' + details);
  error.paymentMatches = matches;
  throw error;
}
