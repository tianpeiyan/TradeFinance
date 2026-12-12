import { clean, toAmount } from './money.mjs';
import { active, activity, bankMatch, bankText, normalizeAccount, normalizeBankText, reviewedAll } from './cash-values.mjs';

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
    row.attachments.length === proposed.attachments.length &&
    row.attachments.every((file, i) => ['name', 'type', 'size', 'lastModified']
      .every((field) => file[field] === proposed.attachments[i][field]));
}

function conflict(message, records, allowReview = false) {
  const incomeMatches = records.map(({ id, number, date, currency, amountCents, account, bankReference, saleId }) =>
    ({ id, number, date, currency, amount: toAmount(amountCents), account, bankReference, saleId }));
  throw Object.assign(new Error(message), { incomeMatches, allowReview });
}

// Customer receipts and tax refunds share one incoming bank ledger. Their
// internal document numbers are independent. Neither number identifies a bank entry.
export function checkIncomeIdentity(tables, proposed, input, getRole, requested = []) {
  const records = [...tables.receipts.values(), ...tables.taxReceipts.values()];
  const known = proposed.submissionId && records.find((row) => row.submissionId === proposed.submissionId);
  if (known) {
    if (sameSubmission(known, proposed, input)) return { existingId: known.id };
    conflict('同一提交身份的到账资料或分配已变更，存在冲突。请查看原登记。', [known]);
  }

  const possible = [];
  let numberMatch;
  for (const row of records) {
    const match = bankMatch(row, proposed);
    if (match === 'same') {
      const originalOrders = new Set(row.allocations?.filter(active).map((share) => share.saleId));
      const otherOrder = requested.some((share) => !originalOrders.has(share.saleId));
      const differences = [
        ['金额', row.amountCents !== proposed.amountCents], ['币种', row.currency !== proposed.currency],
        ['实际到账日期', row.date !== proposed.date], ['汇率', row.rateUnits !== proposed.rateUnits],
        ['登记类型', Boolean(row.saleId) !== Boolean(proposed.saleId)],
        ['订单', row.saleId && proposed.saleId && row.saleId !== proposed.saleId],
        ['客户', row.customerId && proposed.customerId && row.customerId !== proposed.customerId],
        ['订单分配', otherOrder || row.submissionAllocations !== proposed.submissionAllocations],
      ].filter(([, changed]) => changed).map(([name]) => name);
      const reason = differences.length ? '资料冲突（' + differences.join('、') + '）。' : '重复登记已阻止。';
      const guidance = row.saleId || proposed.saleId
        ? '同一笔到账不能重复登记为退税和收款，目前一笔退税仅能关联一个订单。' : '请复用原水单办理分配或核销。';
      conflict('同一到账账户和银行参考号已有记录 ' + row.number + '。' + reason + guidance, [row]);
    }
    if (Boolean(row.saleId) === Boolean(proposed.saleId) &&
        normalizeBankText(row.number) === normalizeBankText(proposed.number)) numberMatch = row;
    if (match === 'possible') possible.push(row);
  }
  if (numberMatch) {
    const label = proposed.saleId ? '退税流水号' : '水单编号';
    conflict(label + '已存在。请核对已有记录 ' + numberMatch.number + '。', [numberMatch]);
  }
  if (!possible.length) return {};
  const relatedIncomeIds = possible.map((row) => row.id);
  if (input.confirmDistinct !== true || !reviewedAll(input.reviewedIncomeIds, relatedIncomeIds) || !clean(input.distinctReason)) {
    conflict('银行标识不完整，疑似重复到账。请逐项核对已有记录，确认为不同交易后填写核实依据。', possible, true);
  }
  return { distinctTransaction: { ...activity(getRole, clean(input.distinctReason)), relatedIncomeIds } };
}
