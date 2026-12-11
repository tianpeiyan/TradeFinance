import { clean, decimalUnits, requiredText, sumCents, toAmount, withinRange } from './money.mjs';
import { activity, cashBalance, cashFields, cashNumber, cashSlice, copyAttachments, feeFields, moneyFields } from './cash-values.mjs';

export const paymentTypes = Object.freeze({ goods: '货款', direct: '直接费用', indirect: '间接费用' });

function approvedPayments(record, application, lines, requested) {
  const available = lines.filter((line) => line.remaining > 0n);
  const remaining = sumCents(available, (line) => line.remaining);
  if (record.amountCents > remaining) throw new Error('实付金额不能超过已批准的剩余金额。');

  const byId = new Map();
  if (requested == null) {
    if (available.length > 1 && record.amountCents !== remaining) throw new Error('请确认每条付款明细的本次分配金额。');
    for (const line of available) byId.set(line.id, available.length === 1 ? record.amountCents : line.remaining);
  } else {
    if (!Array.isArray(requested)) throw new Error('请填写有效的实付分配明细。');
    for (const item of requested) {
      const line = available.find(({ id }) => id === item.lineId);
      const amount = decimalUnits(item.amount, 2, '分配金额');
      if (!line || byId.has(item.lineId) || amount > line.remaining) {
        throw new Error('分配明细重复、无效或超过该明细的批准余额。');
      }
      byId.set(item.lineId, amount);
    }
    if (sumCents([...byId.values()], (amount) => amount) !== record.amountCents) {
      throw new Error('分配金额合计必须等于本次实付金额。');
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
  getRole, requireOwner, nextId, readSale, getCustomer, readPurchase, paymentLine, touchOrder,
}) {
  const payments = new Map();
  const records = () => [...payments.values()];
  const allocations = () => records().flatMap((record) => record.allocations);

  function read(id) {
    const payment = payments.get(id);
    if (!payment) throw new Error('找不到实际付款。');
    return payment;
  }

  function checkCompanyRange(fields) {
    const existing = sumCents(records(), (record) => record.cnyCents + record.feeCnyCents);
    withinRange(existing + fields.cnyCents + fields.feeCnyCents, '公司实付合计超出可统计范围。');
  }

  function checkPurchaseRange(purchaseId, portion) {
    if (!purchaseId) return;
    const existing = sumCents(allocations().filter((item) => item.purchaseId === purchaseId), (item) => item.amountCents);
    withinRange(existing + portion, '采购已付原币合计超出可统计范围。');
  }

  function newShare(record, fields, edit) {
    return { ...fields, id: nextId('fund'), sourceId: record.id, kind: 'payment', status: 'active', history: edit ? [edit] : [] };
  }

  function addApprovedPayment(application, lines, input) {
    const fields = cashFields(input, '实付金额', '实际付款日期', application.currency);
    if (fields.currency !== application.currency) throw new Error('实付币种须与申请币种一致。');
    const reference = clean(input.reference);
    if (reference && records().some((item) =>
      item.origin === 'approved' && item.applicationId === application.id && item.reference === reference)) {
      throw new Error('该付款流水号已在本申请登记。');
    }
    const shares = approvedPayments(fields, application, lines, input.allocations);
    const byPurchase = Map.groupBy(shares.filter((item) => item.purchaseId), (item) => item.purchaseId);
    for (const [id, portions] of byPurchase) checkPurchaseRange(id, sumCents(portions, (item) => item.amountCents));

    const fees = feeFields(input.fee, fields.rateUnits);
    checkCompanyRange({ ...fields, ...fees });
    const record = {
      ...fields, ...fees, origin: 'approved', applicationId: application.id, payeeId: application.payeeId,
      payeeName: getCustomer(application.payeeId).name, number: reference, reference,
      account: clean(input.account), notes: clean(input.notes), createdBy: getRole(),
      createdAt: new Date().toISOString(), id: nextId('actual'),
    };
    record.allocations = shares.map((share) => newShare(record, share));
    payments.set(record.id, record);
    for (const saleId of new Set(shares.map((share) => share.saleId).filter(Boolean))) touchOrder(saleId);
    return record.id;
  }

  function recordExceptionalPayment(input) {
    requireOwner();
    const number = cashNumber(input.number, records().filter((item) => item.origin === 'exceptional'), '付款流水号');
    const payeeId = clean(input.payeeId);
    const payee = payeeId ? getCustomer(payeeId) : null;
    if (payeeId && !payee) throw new Error('请选择有效的收款方。');
    const payeeName = requiredText(clean(input.payeeName) || payee?.name, '请填写收款方名称。');
    const reason = requiredText(input.reason, '请填写补录说明。');
    const fields = cashFields(input, '实付金额', '实际付款日期');
    const fees = feeFields(input.fee, fields.rateUnits);
    checkCompanyRange({ ...fields, ...fees });
    const id = nextId('actual');
    payments.set(id, {
      ...fields, ...fees, id, number, reference: number, origin: 'exceptional', payeeId, payeeName,
      reason, account: clean(input.account), createdBy: getRole(), createdAt: new Date().toISOString(), allocations: [],
    });
    return id;
  }

  function effectivePayee(record, requestedId) {
    const known = record.payeeId || record.confirmedPayeeId;
    if (requestedId && (!getCustomer(requestedId) || (known && known !== requestedId))) {
      throw new Error('收款方与实际付款记录的往来对象不一致。');
    }
    return known || requestedId || '';
  }

  function confirmPayee(record, payeeId, edit) {
    if (payeeId && !record.payeeId && !record.confirmedPayeeId) {
      record.confirmedPayeeId = payeeId;
      record.payeeConfirmation = edit;
    }
  }

  function resolveLinks(record, input, amountCents) {
    const { type, applicationId, lineId } = input;
    if (!Object.hasOwn(paymentTypes, type)) throw new Error('请选择付款性质。');
    if (Boolean(applicationId) !== Boolean(lineId)) throw new Error('请同时选择付款申请和申请明细。');
    const payeeId = effectivePayee(record, input.payeeId);
    const match = applicationId ? paymentLine(applicationId, lineId) : null;
    const purchaseId = input.purchaseId || match?.line.purchaseId || '';
    const purchase = purchaseId ? readPurchase(purchaseId) : null;
    const saleId = input.saleId || purchase?.saleId || match?.line.saleId || '';
    if (type === 'indirect' ? saleId || purchaseId : !saleId) throw new Error('请核对付款性质及销售订单。');
    if (saleId) readSale(saleId);
    if (purchase && (type !== 'goods' || purchase.saleId !== saleId ||
      purchase.currency !== record.currency || purchase.supplierId !== payeeId)) {
      throw new Error('采购合同须与实际付款的性质、订单、币种及收款方一致。');
    }
    if (match) {
      const { application, line } = match;
      if (application.payeeId !== payeeId || application.currency !== record.currency ||
        line.type !== type || line.saleId !== saleId || line.purchaseId !== purchaseId) {
        throw new Error('付款申请明细须与实际付款的收款方、币种、性质、订单及采购合同一致。');
      }
      if (amountCents > line.remaining) throw new Error('关联金额超过付款申请明细的剩余可付额度。');
    }
    return { type, saleId, purchaseId, applicationId: applicationId || '', lineId: lineId || '', payeeId };
  }

  function allocateExceptionalPayment(id, input) {
    requireOwner();
    const record = read(id);
    if (record.origin !== 'exceptional') throw new Error('已按申请登记的实付无需再次分配。');
    const amountCents = decimalUnits(input.amount, 2, '分配金额');
    if (amountCents > cashBalance(record, record.allocations).amountCents) throw new Error('分配金额超过实付待分配余额。');
    const edit = activity(getRole, requiredText(input.reason, '请填写关联说明。'));
    const links = resolveLinks(record, input, amountCents);
    checkPurchaseRange(links.purchaseId, amountCents);
    const slice = cashSlice(record, record.allocations, amountCents);
    const share = newShare(record, { ...slice, ...links }, edit);
    record.allocations.push(share);
    confirmPayee(record, links.payeeId, edit);
    if (share.saleId) touchOrder(share.saleId);
    return share.id;
  }

  function linkPaymentAllocation(id, input) {
    requireOwner();
    const allocation = allocations().find((item) => item.id === id);
    if (!allocation) throw new Error('找不到实际付款分配。');
    const record = read(allocation.sourceId);
    if (record.origin !== 'exceptional') throw new Error('该实际付款已经按申请登记。');
    if (!input.purchaseId && !input.applicationId) throw new Error('请选择要补充的采购合同或付款申请明细。');
    if (input.applicationId && allocation.applicationId) throw new Error('该分配已关联付款申请，无法重复关联。');
    if (input.purchaseId && allocation.purchaseId && input.purchaseId !== allocation.purchaseId) {
      throw new Error('该分配已经关联采购合同，无法改为其他合同。');
    }
    if (!input.applicationId && input.purchaseId === allocation.purchaseId) throw new Error('该分配已关联此采购合同。');
    const edit = activity(getRole, requiredText(input.reason, '请填写关联说明。'));
    const links = resolveLinks(record, {
      type: allocation.type, saleId: allocation.saleId, purchaseId: input.purchaseId || allocation.purchaseId,
      applicationId: input.applicationId || allocation.applicationId, lineId: input.lineId || allocation.lineId,
      payeeId: input.payeeId,
    }, allocation.amountCents);
    if (!allocation.purchaseId) checkPurchaseRange(links.purchaseId, allocation.amountCents);
    Object.assign(allocation, links);
    allocation.history.push(edit);
    confirmPayee(record, links.payeeId, edit);
    if (links.saleId) touchOrder(links.saleId);
  }

  function applicationRecords(applicationId) {
    // Application detail keeps its existing per-line view of the cash applied
    // here. An exceptional bank payment can contribute to multiple applications.
    return records().filter((record) => record.origin === 'approved' || getRole() === 'owner').flatMap((record) => {
      const applied = record.allocations.filter((item) => item.applicationId === applicationId);
      if (!applied.length) return [];
      const normal = record.origin === 'approved';
      return [{
        ...moneyFields({
          ...record, amountCents: sumCents(applied, (item) => item.amountCents),
          cnyCents: sumCents(applied, (item) => item.cnyCents),
        }),
        id: record.id, date: record.date, reference: record.reference, createdBy: record.createdBy,
        fee: normal ? toAmount(record.feeCents) : 0,
        feeCnyAmount: normal ? toAmount(record.feeCnyCents) : 0,
        account: normal ? record.account : '', notes: normal ? record.notes : '',
        attachments: normal ? copyAttachments(record) : [],
        allocations: applied.map((item) => ({ lineId: item.lineId, amount: toAmount(item.amountCents), cnyAmount: toAmount(item.cnyCents) })),
      }];
    });
  }

  return {
    read, records, allocations, addApprovedPayment, applicationRecords,
    usesParty: (id) => records().some((record) => record.payeeId === id || record.confirmedPayeeId === id),
    reset: () => payments.clear(),
    operations: { recordExceptionalPayment, allocateExceptionalPayment, linkPaymentAllocation },
  };
}
