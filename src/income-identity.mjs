import { clean, toAmount } from './money.mjs';
import { sameAttachments } from './copy-business-data.mjs';
import { active, bankMatch, bankText, normalizeAccount, normalizeBankText, reviewedAll } from './cash-values.mjs';

export function incomeBankFacts(input) {
  const bankReference = bankText(input.bankReference);
  const submissionId = clean(input.submissionId);
  return {
    account: bankText(input.account), identityVersion: 1,
    ...(bankReference ? { bankReference } : {}), ...(submissionId ? { submissionId } : {}),
  };
}

function sameSubmission(row, proposed, input) {
  const review = row.distinctTransaction;
  if (review && (input.confirmDistinct !== true || clean(input.distinctReason) !== review.reason ||
      !reviewedAll(input.reviewedIncomeIds, review.relatedIncomeIds))) return false;
  return row.number === proposed.number && row.saleId === proposed.saleId &&
    (row.claim ? '' : row.customerId) === proposed.customerId &&
    ['date', 'currency', 'amountCents', 'rateUnits', 'notes', 'payerName', 'reason', 'submissionAllocations']
      .every((key) => row[key] === proposed[key]) &&
    normalizeAccount(row.account) === normalizeAccount(proposed.account) &&
    normalizeBankText(row.bankReference) === normalizeBankText(proposed.bankReference) &&
    sameAttachments(row.attachments, proposed.attachments);
}

function conflict(message, records) {
  const incomeMatches = records.map(({ id, number, date, currency, amountCents, account, bankReference, saleId }) =>
    ({ id, number, date, currency, amount: toAmount(amountCents), account, bankReference, saleId }));
  throw Object.assign(new Error(message), { incomeMatches });
}

// Customer receipts and tax refunds share one incoming bank ledger. Their
// internal document numbers are independent. Neither number identifies a bank entry.
export function checkIncomeIdentity(tables, proposed, input, requested = []) {
  const records = [...tables.receipts.values(), ...tables.taxReceipts.values()];
  const known = proposed.submissionId && records.find((row) => row.submissionId === proposed.submissionId);
  if (known?.voided) conflict('本次登记已作废。', [known]);
  if (known) {
    if (sameSubmission(known, proposed, input)) return { existingId: known.id };
    conflict('同一提交身份的到账资料或分配已变更，存在冲突。请查看原登记。', [known]);
  }

  let numberMatch;
  for (const row of records) {
    const match = row.voided ? '' : bankMatch(row, proposed);
    if (match === 'same') {
      const originalOrders = new Set(row.allocations?.filter(active).map((share) => share.saleId));
      const otherOrder = requested.some((share) => !originalOrders.has(share.saleId));
      const differences = [
        ['金额', row.amountCents !== proposed.amountCents], ['币种', row.currency !== proposed.currency],
        ['收款日期', row.date !== proposed.date], ['汇率', row.rateUnits !== proposed.rateUnits],
        ['登记类型', Boolean(row.saleId) !== Boolean(proposed.saleId)],
        ['订单', row.saleId && proposed.saleId && row.saleId !== proposed.saleId],
        ['客户', row.customerId && proposed.customerId && row.customerId !== proposed.customerId],
        ['订单分配', otherOrder || row.submissionAllocations !== proposed.submissionAllocations],
      ].filter(([, changed]) => changed).map(([name]) => name);
      const reason = differences.length ? '资料冲突（' + differences.join('、') + '）。' : '重复登记已阻止。';
      const guidance = row.saleId || proposed.saleId
        ? '请核对原单据。' : '请在原收款单分配或核销。';
      conflict('同一收款账户和银行流水号已有记录 ' + row.number + '。' + reason + guidance, [row]);
    }
    if (Boolean(row.saleId) === Boolean(proposed.saleId) &&
        normalizeBankText(row.number) === normalizeBankText(proposed.number)) numberMatch = row;
  }
  if (numberMatch) {
    const label = proposed.saleId ? '退税单号' : '收款单号';
    conflict(label + '已存在。请核对 ' + numberMatch.number + ' 或换用新编号。', [numberMatch]);
  }
  return {};
}
