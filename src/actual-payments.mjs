import { clean, decimalUnits, requiredText, sumCents, toAmount, withinRange } from './money.mjs';
import {
  active, activity, bankNumber, bankText, cashBalance, cashFields, cashNumber, cashSlice, copyAttachments, feeFields,
  fundingRow, fundingRows, fundingSubmission, moneyFields, normalizeBankText,
} from './cash-values.mjs';
import { payeeSnapshot } from './payee.mjs';
import { checkPaymentIdentity } from './payment-identity.mjs';
import { copyBusinessData } from './copy-business-data.mjs';

export const paymentTypes = Object.freeze({ goods: '货款', direct: '直接费用', indirect: '间接费用' });
export const collectionLabels = Object.freeze({
  awaitingOrder: '待关联销售订单', awaitingPayment: '待付款', uncollected: '未关联结汇单', partial: '部分关联结汇单',
  collected: '已关联结汇单', notApplicable: '不适用', unassigned: '待分配', restricted: '仅老板可核对',
});

function exceptionalAllocationInput(input) {
  return {
    amountCents: decimalUnits(input.amount, 2, '分配金额'),
    reason: clean(input.reason),
    type: clean(input.type), saleId: clean(input.saleId), purchaseId: clean(input.purchaseId),
    applicationId: clean(input.applicationId), lineId: clean(input.lineId), payeeId: clean(input.payeeId),
  };
}

function validateApprovalTargets(application, requested) {
  if (requested == null) return;
  if (!Array.isArray(requested)) throw new Error('请填写有效的实付分配明细。');
  for (const row of requested) {
    const line = application.lines.find((item) => item.id === row?.lineId);
    if (!line || ['type', 'purchaseId', 'saleId'].some((key) => row[key] != null && row[key] !== line[key]) ||
        (row.applicationId != null && row.applicationId !== application.id)) {
      throw new Error('付款申请明细与订单、采购合同或付款类型不符。');
    }
  }
}

function sameApprovalAllocations(record, requested) {
  if (requested == null) return true;
  // A later split never rewrites the original allocation rows.
  const original = record.allocations.filter((share) => !share.splitFromId);
  const remaining = new Map(original.map((share) => [share.lineId, share.amountCents]));
  return requested.every((row) =>
    remaining.get(row.lineId) === decimalUnits(row.amount, 2, '分配金额') && remaining.delete(row.lineId)
  ) && remaining.size === 0;
}

function approvedPayments(record, application, lines, requested) {
  const available = lines.filter((line) => line.remaining > 0n);
  const remaining = sumCents(available, (line) => line.remaining);
  if (record.amountCents > remaining) throw new Error('付款金额不能超过已批准的剩余金额。');

  const byId = new Map();
  if (requested == null) {
    if (available.length > 1 && record.amountCents !== remaining) throw new Error('请确认每条付款明细的本次分配金额。');
    for (const line of available) byId.set(line.id, available.length === 1 ? record.amountCents : line.remaining);
  } else {
    for (const item of requested) {
      const line = available.find(({ id }) => id === item.lineId);
      const amount = decimalUnits(item.amount, 2, '分配金额');
      if (!line || byId.has(item.lineId) || amount > line.remaining) {
        throw new Error('分配明细重复、无效或超过该明细的批准余额。');
      }
      byId.set(item.lineId, amount);
    }
    if (sumCents([...byId.values()], (amount) => amount) !== record.amountCents) {
      throw new Error('分配金额合计必须等于本次付款金额。');
    }
  }

  const shares = [];
  for (const { id, type, saleId, purchaseId } of available) {
    if (!byId.has(id)) continue;
    shares.push({
      ...cashSlice(record, shares, byId.get(id)), type, saleId, purchaseId,
      applicationId: application.id, lineId: id,
    });
  }
  return shares;
}

export function createActualPayments({
  tables, getRole, requireOwner, nextId, readSale, getCustomer, readPurchase, paymentLine, touchOrder,
}) {
  const { payments, collections } = tables;
  const records = () => [...payments.values()].filter((row) => !row.voided);
  const allAllocations = () => records().flatMap((record) => record.allocations);
  const allocations = () => allAllocations().filter(active);

  // Collection follows the active order portions, independently of the
  // remaining authorization. Company expenses never enter this denominator.
  function collectionStatus(shares) {
    const current = shares.filter(active);
    if (!current.length) return 'unassigned';
    const orders = current.filter((share) => share.saleId);
    if (current.some((share) => share.type === 'goods' && !share.saleId)) return 'awaitingOrder';
    if (!orders.length) return 'notApplicable';
    if (getRole() !== 'owner') return 'restricted';
    const ids = new Set(orders.map(({ id }) => id));
    const collected = sumCents([...collections.values()].filter((item) => active(item) && ids.has(item.fundAllocationId)),
      (item) => item.amountCents);
    if (!collected) return 'uncollected';
    return collected === sumCents(orders, (item) => item.amountCents) ? 'collected' : 'partial';
  }

  function read(id, history = false) {
    const payment = payments.get(id);
    if (!payment || (!history && payment.voided)) throw new Error('找不到实际付款。');
    return payment;
  }

  function checkCompanyRange(fields) {
    const existing = sumCents(records(), (record) => record.cnyCents + record.feeCnyCents);
    withinRange(existing + fields.cnyCents + fields.feeCnyCents, '公司实付合计超出可统计范围。');
  }

  function checkPurchaseRange(purchaseId, portion, previous) {
    if (!purchaseId) return;
    const existing = sumCents(allocations().filter((item) => item.purchaseId === purchaseId), (item) => item.amountCents);
    const released = previous?.purchaseId === purchaseId ? previous.amountCents : 0n;
    withinRange(existing - released + portion, '采购已付原币合计超出可统计范围。');
  }

  function newShare(record, fields, edit) {
    return { ...fields, id: nextId('fund'), sourceId: record.id, kind: 'payment', status: 'active', history: edit ? [edit] : [] };
  }

  function paymentFacts(input, currency, origin, application) {
    const fields = cashFields(input, '付款金额', '付款日期', currency);
    const bankReference = bankText(input.bankReference ?? input.reference);
    const submissionId = clean(input.submissionId);
    const previous = submissionId && records().find((row) => row.submissionId === submissionId);
    const recipient = payeeSnapshot(input, getCustomer, application, previous);
    return {
      ...fields, ...feeFields(input.fee, fields.rateUnits), ...recipient, origin, bankReference,
      account: bankText(input.account), identityVersion: 1, ...(submissionId ? { submissionId } : {}),
    };
  }

  function savePayment(record, shares) {
    requiredText(record.paymentMethod, '请选择或填写付款方式。');
    checkCompanyRange(record);
    const id = nextId('actual');
    let number = record.number || 'PAY-' + id;
    if (!record.number) {
      const used = new Set([...payments.values()].map((previous) => normalizeBankText(previous.number)));
      while (used.has(normalizeBankText(number))) number = 'PAY-' + number;
    }
    const saved = { ...record, id, number, createdBy: getRole(), createdAt: new Date().toISOString() };
    saved.allocations = shares.map(({ edit, ...share }) => newShare(saved, share, edit));
    payments.set(id, saved);
    for (const saleId of new Set(shares.map((share) => share.saleId).filter(Boolean))) touchOrder(saleId);
    return id;
  }

  function addApprovedPayment(application, lines, input) {
    const record = {
      ...paymentFacts(input, application.currency, 'approved', application),
      applicationId: application.id, notes: clean(input.notes),
    };
    if (record.currency !== application.currency) throw new Error('实付币种须与申请币种一致。');
    validateApprovalTargets(application, input.allocations);
    if (record.submissionId && [...payments.values()].some((p) => p.voided && p.submissionId === record.submissionId)) {
      throw new Error('该次付款登记已作废，请查看原流水。');
    }
    const { existingId, distinctTransaction } = checkPaymentIdentity(records(), record, input, getRole);
    if (existingId) {
      if (sameApprovalAllocations(read(existingId), input.allocations)) return existingId;
      throw Object.assign(new Error('同一提交身份的实付分配已变更，请查看原登记。'), { existingPaymentId: existingId });
    }
    if (input.number !== undefined) record.number = cashNumber(input.number, payments.values(), '内部登记编号', normalizeBankText);
    const shares = approvedPayments(record, application, lines, input.allocations);
    for (const share of shares) {
      if (share.purchaseId) checkPaymentLink(record, share, 0);
    }
    const byPurchase = Map.groupBy(shares.filter((item) => item.purchaseId), (item) => item.purchaseId);
    for (const [id, portions] of byPurchase) checkPurchaseRange(id, sumCents(portions, (item) => item.amountCents));
    return savePayment({ ...record, reference: record.bankReference, ...(distinctTransaction ? { distinctTransaction } : {}) }, shares);
  }

  function recordExceptionalPayment(input) {
    requireOwner();
    const reason = clean(input.reason);
    const number = bankNumber(input.number, '付款单号');
    const record = { ...paymentFacts(input, 'CNY', 'exceptional'), number, reason };
    const requested = fundingRows(input.allocations ?? [], ['allocations'], '实付分配', exceptionalAllocationInput);
    const signature = record.submissionId ? fundingSubmission(requested) : '';
    if (record.submissionId && [...payments.values()].some((p) => p.voided && p.submissionId === record.submissionId)) {
      throw new Error('该次付款登记已作废，请查看原流水。');
    }
    const { existingId, distinctTransaction } = checkPaymentIdentity(records(), record, input, getRole);
    if (existingId) {
      if ((read(existingId).submissionAllocations ?? '') === signature) return existingId;
      throw Object.assign(new Error('同一提交身份的实付分配已变更，请查看原登记。'), { existingPaymentId: existingId });
    }
    cashNumber(number, payments.values(), '内部登记编号', normalizeBankText);
    const shares = [];
    for (const [index, item] of requested.entries()) {
      fundingRow(['allocations', index], '实付分配第 ' + (index + 1) + ' 项', () => {
        const share = proposeExceptionalAllocation(record, item, shares, shares);
        confirmPayee(record, share.payeeId, share.edit);
        shares.push(share);
      });
    }
    return savePayment({
      ...record, reference: number, ...(signature ? { submissionAllocations: signature } : {}),
      ...(distinctTransaction ? { distinctTransaction } : {}),
    }, shares);
  }

  function effectivePayee(record, requestedId) {
    const known = record.payeeId || record.confirmedPayeeId;
    if (requestedId && (!getCustomer(requestedId) || (known && known !== requestedId))) {
      throw new Error('收款方与实际付款记录的往来对象不一致。');
    }
    return known || requestedId || '';
  }

  function confirmPayee(record, payeeId, edit, explicitParty = false) {
    if (payeeId && !record.payeeId && !record.confirmedPayeeId) {
      const name = getCustomer(payeeId).name;
      if (record.id && explicitParty && name !== record.payeeName) {
        // Keep the bank name that was recorded before the party was identified.
        // The live allocations still own their IDs, including any prior links.
        const id = nextId('change');
        tables.changes.set(id, {
          id, kind: 'payments', action: 'correct', ...edit,
          before: copyBusinessData({ ...record, allocations: [] }), collections: [], linksRetained: true,
        });
        record.payeeName = name;
      }
      record.confirmedPayeeId = payeeId;
      record.payeeConfirmation = edit;
    }
  }

  function checkPaymentLink(row, item, index, app, line) {
    const purchase = !app && item.purchaseId ? readPurchase(item.purchaseId) : null;
    if (!app && !purchase) return;
    const target = app ? '付款申请明细' : '采购合同';
    if (app && (!line || app.status !== 'approved')) {
      throw Object.assign(new Error('请选择已批准的付款申请明细。'), {
        paymentMismatch: { index, field: 'applicationId' },
      });
    }
    const problems = [];
    function compare(field, label, entered, expected, format = String) {
      if (entered === expected) return;
      problems.push({ field, label, actual: format(entered), required: format(expected) });
    }
    const party = row.payeeId || row.confirmedPayeeId;
    const targetParty = app ? app.payeeId : purchase.supplierId;
    if (party && targetParty) compare('payeeId', '收款方', party, targetParty,
      id => tables.customers.get(id)?.name || '待核对（' + row.payeeName + '）');
    compare('currency', '币种', row.currency, (app || purchase).currency);
    compare('saleId', '归属订单', item.saleId || '', (line || purchase).saleId,
      id => tables.sales.get(id)?.number || '无订单');
    compare('type', '付款类型', item.type, line ? line.type : 'goods', type => paymentTypes[type] || '未选择');
    if (line) compare('purchaseId', '采购合同', item.purchaseId || '', line.purchaseId,
      id => tables.purchases.get(id)?.number || '无合同');
    if (problems.length) {
      const { field, label, actual, required } = problems[0];
      const message = problems.length === 1
        ? `付款单的${label}为${actual}，所选${target}的${label}为${required}，请核对。`
        : `请核对付款单与${target} ${(app || purchase).number} 的差异。\n` +
          problems.map(p => `${p.label}为${p.actual}，${target}为${p.required}`).join('\n');
      throw Object.assign(new Error(message), { paymentMismatch: { index, field } });
    }
  }

  function resolveLinks(record, input, amountCents, previous, planned = []) {
    const { type, applicationId, lineId } = input;
    if (!Object.hasOwn(paymentTypes, type)) throw new Error('请选择付款类型。');
    if (Boolean(applicationId) !== Boolean(lineId)) throw new Error('请同时选择付款申请和申请明细。');
    const payeeId = effectivePayee(record, input.payeeId);
    const match = applicationId ? paymentLine(applicationId, lineId) : null;
    const purchaseId = input.purchaseId || match?.line.purchaseId || '';
    const purchase = purchaseId ? readPurchase(purchaseId) : null;
    const saleId = input.saleId || purchase?.saleId || match?.line.saleId || '';
    const unbound = type === 'goods' && purchase && !purchase.saleId;
    if (type === 'indirect' ? saleId || purchaseId : !saleId && !unbound) {
      throw new Error('请核对付款类型及销售订单，未关联销售的货款须选择采购合同。');
    }
    if (saleId) readSale(saleId);
    // The owner chose the document explicitly. Never infer an identity from
    // similar names, or replace the originally entered payment snapshot.
    const confirmed = payeeId || match?.application.payeeId || purchase?.supplierId || '';
    const facts = { ...record, payeeId: confirmed };
    const links = { type, saleId, purchaseId };
    if (match) checkPaymentLink(facts, links, planned.length, match.application, match.line);
    if (purchase) checkPaymentLink(facts, links, planned.length);
    if (match) {
      const { application, line } = match;
      const matchesLine = (share) => share.applicationId === application.id && share.lineId === line.id;
      const released = previous && matchesLine(previous) ? previous.amountCents : 0n;
      const reserved = sumCents(planned.filter(matchesLine), (share) => share.amountCents);
      if (amountCents > line.remaining + released - reserved) {
        throw Object.assign(new Error('关联金额超过付款申请明细的剩余可付额度。'), {
          paymentMismatch: { index: planned.length, field: 'amount' },
        });
      }
    }
    return { type, saleId, purchaseId, applicationId: applicationId || '', lineId: lineId || '', payeeId: confirmed };
  }

  function proposeExceptionalAllocation(record, item, current, planned = []) {
    const { amountCents, reason } = item;
    if (amountCents > cashBalance(record, current).amountCents) throw new Error('分配金额超过实付待分配余额。');
    const links = resolveLinks(record, item, amountCents, undefined, planned);
    const reserved = sumCents(planned.filter((share) => share.purchaseId === links.purchaseId), (share) => share.amountCents);
    checkPurchaseRange(links.purchaseId, amountCents + reserved);
    return { ...cashSlice(record, current, amountCents), ...links, edit: activity(getRole, reason) };
  }

  function allocateExceptionalPayment(id, input) {
    requireOwner();
    const record = read(id);
    if (record.origin !== 'exceptional') throw new Error('已按申请登记的实付无需再次分配。');
    const { edit, ...fields } = proposeExceptionalAllocation(record, exceptionalAllocationInput(input), record.allocations.filter(active));
    const share = newShare(record, fields, edit);
    record.allocations.push(share);
    confirmPayee(record, share.payeeId, edit, Boolean(input.payeeId));
    if (share.saleId) touchOrder(share.saleId);
    return share.id;
  }

  function linkPaymentAllocation(id, input) {
    requireOwner();
    const allocation = allocations().find((item) => item.id === id);
    if (!allocation) throw new Error('找不到实际付款分配。');
    const record = read(allocation.sourceId);
    if (record.origin !== 'exceptional' && !allocation.splitFromId) throw new Error('该实际付款已经按申请登记。');
    if (!input.purchaseId && !input.applicationId) throw new Error('请选择要补充的采购合同或付款申请明细。');
    if (input.applicationId && allocation.applicationId) throw new Error('该分配已关联付款申请，无法重复关联。');
    if (input.purchaseId && allocation.purchaseId && input.purchaseId !== allocation.purchaseId) {
      throw new Error('该分配已经关联采购合同，无法改为其他合同。');
    }
    if (!input.applicationId && input.purchaseId === allocation.purchaseId) throw new Error('该分配已关联此采购合同。');
    const edit = activity(getRole, clean(input.reason));
    const links = resolveLinks(record, {
      type: allocation.type, saleId: allocation.saleId, purchaseId: input.purchaseId || allocation.purchaseId,
      applicationId: input.applicationId || allocation.applicationId, lineId: input.lineId || allocation.lineId,
      payeeId: input.payeeId,
    }, allocation.amountCents);
    if (!allocation.purchaseId) checkPurchaseRange(links.purchaseId, allocation.amountCents);
    Object.assign(allocation, links);
    allocation.history.push(edit);
    confirmPayee(record, links.payeeId, edit, Boolean(input.payeeId));
    if (links.saleId) touchOrder(links.saleId);
  }

  function splitPaymentAllocation(id, input) {
    requireOwner();
    const previous = allocations().find((share) => share.id === id);
    if (!previous) throw new Error('找不到可拆分的有效付款明细。');
    if ([...collections.values()].some((item) => item.fundAllocationId === id && active(item))) {
      throw new Error('这笔付款已关联结汇单，请先在结汇单详情撤销关联，再拆分。');
    }
    const record = read(previous.sourceId);
    const edit = activity(getRole, clean(input.reason));
    if (!Array.isArray(input.portions) || !input.portions.length) throw new Error('请添加至少一条分配明细。');
    const planned = [];
    let payeeId = record.payeeId || record.confirmedPayeeId || '';
    let remaining = previous.amountCents;
    for (const portion of input.portions) {
      if ((portion.type && portion.type !== previous.type) || (portion.saleId && portion.saleId !== previous.saleId)) {
        throw new Error('拆分时请保留原付款类型和销售订单。');
      }
      const amount = decimalUnits(portion.amount, 2, '分配金额');
      if (amount > remaining) {
        throw Object.assign(new Error('这一行最多可分配 ' + record.currency + ' ' + toAmount(remaining) + '。'), {
          paymentMismatch: { index: planned.length, field: 'amount' },
        });
      }
      remaining -= amount;
      const links = resolveLinks({ ...record, confirmedPayeeId: payeeId }, {
        ...portion, type: previous.type, saleId: previous.saleId,
        purchaseId: portion.purchaseId ?? (portion.applicationId ? '' : previous.purchaseId),
      }, amount, previous, planned);
      if (links.saleId !== previous.saleId || (!previous.saleId && links.purchaseId !== previous.purchaseId)) {
        throw new Error('拆分时请保留原订单归属，未关联销售的货款须保留原采购合同。');
      }
      payeeId = links.payeeId;
      planned.push({ ...cashSlice(previous, planned, amount), ...links, splitFromId: previous.id });
    }
    if (remaining) {
      throw Object.assign(new Error('拆分后的金额合计须等于原分配金额，还差 ' + record.currency + ' ' + toAmount(remaining) + '。'), {
        paymentMismatch: { index: planned.length - 1, field: 'amount' },
      });
    }
    const unchanged = planned.length === 1 && ['purchaseId', 'applicationId', 'lineId'].every((key) =>
      (planned[0][key] || '') === (previous[key] || ''));
    if (unchanged) throw new Error('请调整分配金额或关联单据后再保存。');
    const byPurchase = Map.groupBy(planned.filter((item) => item.purchaseId), (item) => item.purchaseId);
    for (const [purchaseId, portions] of byPurchase) checkPurchaseRange(purchaseId, sumCents(portions, (item) => item.amountCents), previous);

    const children = planned.map((portion) => newShare(record, portion, edit));
    previous.status = 'reversed';
    previous.reversal = edit;
    record.allocations.push(...children);
    confirmPayee(record, payeeId, edit, input.portions.some((item) => item.payeeId));
    if (previous.saleId) touchOrder(previous.saleId);
    return children.map(({ id: childId }) => childId);
  }

  function applicationRecords(applicationId) {
    return records().flatMap((record) => {
      const current = record.allocations.filter(active);
      const applied = current.filter((item) => item.applicationId === applicationId);
      if (!applied.length) return [];
      const feeNotAllocated = record.origin === 'exceptional' || record.applicationId !== applicationId || applied.length !== current.length;
      const originalAccessible = getRole() === 'owner' || !feeNotAllocated;
      return [{
        ...moneyFields({
          ...record, amountCents: sumCents(applied, (item) => item.amountCents),
          cnyCents: sumCents(applied, (item) => item.cnyCents),
        }),
        id: record.id, date: record.date, originalAccessible, feeNotAllocated,
        attachments: originalAccessible ? copyAttachments(record) : [],
        ...(originalAccessible ? {
          paymentMethod: record.paymentMethod, payeeName: record.payeeName,
          payeeAccountName: record.payeeAccountName, payeeAccount: record.payeeAccount, payeeBank: record.payeeBank,
          number: record.number, reference: record.bankReference ?? record.reference, createdBy: record.createdBy,
          fee: toAmount(record.feeCents), feeCnyAmount: toAmount(record.feeCnyCents), account: record.account, notes: record.notes ?? '',
        } : {}),
        allocations: applied.map((item) => ({ lineId: item.lineId, amount: toAmount(item.amountCents), cnyAmount: toAmount(item.cnyCents) })),
      }];
    });
  }

  return {
    read, records, allocations, allAllocations, checkPaymentLink, addApprovedPayment, applicationRecords, collectionStatus,
    usesParty: (id) => records().some((record) => record.payeeId === id || record.confirmedPayeeId === id),
    mutations: { recordExceptionalPayment, allocateExceptionalPayment, linkPaymentAllocation, splitPaymentAllocation },
  };
}
