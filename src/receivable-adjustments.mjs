import { orderRow, orderRows } from './receivable-lines.mjs';
import { active, activity, copyAttachments } from './cash-values.mjs';
import { isBusinessAttachment } from './copy-business-data.mjs';
import { clean, decimalUnits, requiredText, sumCents, toAmount, toCnyCents, withinRange } from './money.mjs';

export function effectiveReceivableAmounts(doc) {
  if (doc.lines) {
    const rows = orderRows(doc).map(effectiveReceivableAmounts);
    return Object.fromEntries(['amountCents', 'cnyCents', 'adjustmentCents'].map(key => [key, sumCents(rows, row => row[key])]));
  }
  const adjustmentCents = sumCents(doc.postConfirmationAdjustments ?? [], (row) => row.amountCents);
  const amountCents = doc.amountCents + adjustmentCents;
  return { amountCents, cnyCents: toCnyCents(amountCents, doc.rateUnits), adjustmentCents };
}

export function receivableAdjustmentSnapshot(doc) {
  const { amountCents, cnyCents, adjustmentCents } = effectiveReceivableAmounts(doc);
  return {
    originalAmount: toAmount(doc.amountCents), postConfirmationAdjustmentTotal: toAmount(adjustmentCents),
    amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
    postConfirmationAdjustments: (doc.postConfirmationAdjustments ?? []).map(({ amountCents, ...row }) =>
      ({ ...row, amount: toAmount(amountCents), attachments: copyAttachments(row) })),
  };
}

function adjustmentAmount(value) {
  const input = clean(value);
  const cents = decimalUnits(input.replace(/^[+-]/, ''), 2, '调整金额');
  return input.startsWith('-') ? -cents : cents;
}

export function createReceivableAdjustments({
  tables, getRole, requireOwner, readReceivable, nextId, touchOrder, confirmedCny,
}) {
  const { collections, receivables } = tables;

  function target(id, expectedVersion) {
    requireOwner();
    const doc = readReceivable(id);
    if (doc.status !== 'confirmed') throw new Error('仅已确认的结汇单可追加应收调整。');
    if (expectedVersion !== (doc.version ?? 1)) throw new Error('应收版本已变化，请重新打开后核对。');
    return doc;
  }

  function calculate(header, input) {
    const doc = orderRow(header, input.receivableLineId);
    const amountCents = adjustmentAmount(input.amount);
    const adjustments = doc.postConfirmationAdjustments ?? [];
    const reversesAdjustmentId = typeof input.reversesAdjustmentId === 'string' ? clean(input.reversesAdjustmentId) : '';
    if (input.reversesAdjustmentId != null && typeof input.reversesAdjustmentId !== 'string') {
      throw new Error('请选择本结汇单中有效的调整记录。');
    }
    if (reversesAdjustmentId) {
      const previous = adjustments.find((row) => row.id === reversesAdjustmentId);
      if (!previous || adjustments.some((row) => row.reversesAdjustmentId === reversesAdjustmentId)) {
        throw new Error('请选择本结汇单中尚未反向更正的调整记录。');
      }
      if (amountCents !== -previous.amountCents) throw new Error('反向更正金额须与原调整金额相反。');
    }
    const current = effectiveReceivableAmounts(doc);
    const projected = current.amountCents + amountCents;
    if (projected < 0n) throw new Error('调整后应收金额须大于或等于零。');
    withinRange(projected, '调整后应收金额超出可统计范围。');
    withinRange(header.amountCents + sumCents(header.postConfirmationAdjustments ?? [], row => row.amountCents) + amountCents,
      '调整后应收合计超出可统计范围。');
    const projectedCny = withinRange(toCnyCents(projected, doc.rateUnits), '调整后应收折算金额超出可统计范围。');
    withinRange(confirmedCny() - current.cnyCents + projectedCny, '累计确认应收超出可统计范围。');
    const receipts = [...collections.values()].filter((row) =>
      row.receivableLineId === doc.receivableLineId && row.kind === 'receipt' && active(row));
    const received = sumCents(receipts, (row) => row.amountCents);
    return { amountCents, projected, received, current, reversesAdjustmentId, line: doc };
  }

  function previewReceivableAdjustment(id, input) {
    const doc = target(id, input?.expectedVersion);
    const { current, projected, received, line } = calculate(doc, input);
    return {
      currency: doc.currency, originalAmount: toAmount(line.amountCents), currentAmount: toAmount(current.amountCents),
      effectiveAmount: toAmount(projected), receivedAmount: toAmount(received),
      outstandingAmount: toAmount(projected - received),
    };
  }

  function appendReceivableAdjustment(id, input) {
    const doc = target(id, input?.expectedVersion);
    const reason = requiredText(input.reason, '请填写调整原因。');
    const operationId = requiredText(input.operationId, '缺少本次调整的操作标识。');
    if ([...receivables.values()].some((row) =>
      row.postConfirmationAdjustments?.some((entry) => entry.operationId === operationId))) {
      throw new Error('本次应收调整已经登记，请刷新查看。');
    }
    const { amountCents, projected, received, reversesAdjustmentId, line } = calculate(doc, input);
    if (projected < received) {
      const describe = (amount) => toAmount(amount) + ' ' + doc.currency;
      throw new Error('调整后应收 ' + describe(projected) + ' 低于已核销 ' + describe(received) +
        '，须先处理超出的 ' + describe(received - projected) + '。');
    }
    if (input.attachments !== undefined &&
      (!Array.isArray(input.attachments) || !Array.from(input.attachments).every(isBusinessAttachment))) {
      throw new Error('请选择有效的调整凭证。');
    }
    const version = (doc.version ?? 1) + 1;
    if (!Number.isSafeInteger(version)) throw new Error('应收版本超出可登记范围。');
    const attachments = copyAttachments(input);
    const adjustment = {
      id: nextId('ar-adjustment'), receivableLineId: line.receivableLineId, operationId, amountCents, ...activity(getRole, reason), attachments,
      ...(reversesAdjustmentId ? { reversesAdjustmentId } : {}),
    };
    doc.postConfirmationAdjustments = [...(doc.postConfirmationAdjustments ?? []), adjustment];
    doc.version = version;
    touchOrder(line.saleId);
    return adjustment.id;
  }

  return { appendReceivableAdjustment, previewReceivableAdjustment };
}
