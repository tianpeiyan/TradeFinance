import {
  checkedDate, clean, decimalUnits, exchangeRate, rateScale, requiredText, roundRatio,
  sumCents, toAmount, toCnyCents, today, withinRange,
} from './money.mjs';

export const paymentTypes = Object.freeze({ goods: '货款', direct: '直接费用', indirect: '间接费用' });
export const paymentStatuses = Object.freeze({ unpaid: '未付', partial: '部分已付', paid: '已付' });
export const unapprovedSaleMessage = '关联销售订单尚未通过审批';
const unpaidBalance = (amount, paid) => amount > paid ? amount - paid : 0n;
const copyHistory = (doc) => doc.history.map((entry) => ({ ...entry }));
const rateNumber = (units) => Number(units) / Number(rateScale);

function numberFor(input, documents, id, label) {
  const number = requiredText(input, '请填写' + label + '。');
  if ([...documents.values()].some((doc) => doc.id !== id && doc.number.toUpperCase() === number.toUpperCase())) {
    throw new Error(label + '已存在。');
  }
  return number;
}

export function purchaseDeposit(contractAmount, input) {
  const basis = input.depositBasis ?? 'percent';
  if (!['percent', 'amount'].includes(basis)) throw new Error('请选择定金约定方式。');
  const byAmount = basis === 'amount';
  const value = clean(byAmount ? input.depositAmount : input.depositRate);
  if (!value) return { depositBasis: basis, depositRate: null, depositAmount: null };
  const amountCents = decimalUnits(contractAmount, 2, '采购合同金额');
  const units = decimalUnits(value, 2, byAmount ? '定金金额' : '定金比例', { allowZero: true });
  if (units > (byAmount ? amountCents : 10_000n)) {
    throw new Error(byAmount ? '定金金额不能超过采购合同金额。' : '定金比例不能超过 100%。');
  }
  return {
    depositBasis: basis,
    depositRate: toAmount(byAmount ? roundRatio(units * 10_000n, amountCents) : units),
    depositAmount: toAmount(byAmount ? units : roundRatio(amountCents * units, 10_000n)),
  };
}

function balances(application) {
  const paidByLine = new Map(application.lines.map((line) => [line.id, 0n]));
  for (const record of application.records) {
    for (const allocation of record.allocations) {
      paidByLine.set(allocation.lineId, paidByLine.get(allocation.lineId) + allocation.amountCents);
    }
  }
  return application.lines.map((line) => ({
    ...line, paid: paidByLine.get(line.id), remaining: line.amountCents - paidByLine.get(line.id),
  }));
}

function actualSnapshot({ amountCents, feeCents, cnyCents, feeCnyCents, allocations, ...record }) {
  return {
    ...record, amount: toAmount(amountCents), fee: toAmount(feeCents),
    cnyAmount: toAmount(cnyCents), feeCnyAmount: toAmount(feeCnyCents), attachments: [...record.attachments],
    allocations: allocations.map(({ lineId, amountCents, cnyCents }) => ({
      lineId, amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
    })),
  };
}

function allocatePayment(amountCents, lines, requested, rateUnits) {
  const available = lines.filter((line) => line.remaining > 0n);
  const remaining = sumCents(available, (line) => line.remaining);
  if (amountCents > remaining) throw new Error('实付金额不能超过已批准的剩余金额。');

  const byId = new Map();
  if (requested == null) {
    if (available.length > 1 && amountCents !== remaining) throw new Error('请确认每条付款明细的本次分配金额。');
    for (const line of available) byId.set(line.id, available.length === 1 ? amountCents : line.remaining);
  } else {
    if (!Array.isArray(requested)) throw new Error('请填写有效的实付分配明细。');
    for (const item of requested) {
      const line = available.find(({ id }) => id === item.lineId);
      const cents = decimalUnits(item.amount, 2, '分配金额');
      if (!line || byId.has(item.lineId) || cents > line.remaining) {
        throw new Error('分配明细重复、无效或超过该明细的批准余额。');
      }
      byId.set(item.lineId, cents);
    }
    if (sumCents([...byId.values()], (amount) => amount) !== amountCents) {
      throw new Error('分配金额合计必须等于本次实付金额。');
    }
  }

  // Round cumulative amounts so the allocation totals reconcile to the cash record.
  let prefix = 0n;
  return available.filter((line) => byId.has(line.id)).map((line) => {
    const cents = byId.get(line.id);
    const next = prefix + cents;
    const cnyCents = toCnyCents(next, rateUnits) - toCnyCents(prefix, rateUnits);
    prefix = next;
    return { lineId: line.id, amountCents: cents, cnyCents };
  });
}

export function createPurchasing({ getRole, requireOwner, readSale, getCustomer, transition, nextId }) {
  const purchases = new Map();
  const applications = new Map();
  const isOwner = () => getRole() === 'owner';
  const canRead = (doc) => isOwner() || doc.createdBy === getRole();
  const canEdit = (doc) => doc.createdBy === getRole() && ['draft', 'rejected'].includes(doc.status);
  const reviewable = (doc) => isOwner() && doc.status === 'pending';

  function read(documents, id, label) {
    const doc = documents.get(id);
    if (!doc || !canRead(doc)) throw new Error('找不到有权查看的' + label + '。');
    return doc;
  }

  function save(documents, input, id, ready, fields) {
    const previous = id ? read(documents, id, '单据') : undefined;
    if (previous && !canEdit(previous)) throw new Error('仅申请人可以编辑草稿或已驳回单据。');
    const doc = {
      ...fields(input, id), id: id ?? nextId(documents === purchases ? 'purchase' : 'payment'),
      createdBy: previous?.createdBy ?? getRole(), status: previous?.status ?? 'draft',
      rejectionReason: previous?.rejectionReason ?? '', history: [...(previous?.history ?? [])],
    };
    if (ready) submit(doc);
    documents.set(doc.id, doc);
    return doc.id;
  }

  function submit(doc) {
    if (!canEdit(doc)) throw new Error('仅申请人可以提交草稿或已驳回单据。');
    if (doc.supplierId && !doc.attachments.length) throw new Error('请添加采购合同附件。');
    transition(doc, 'pending');
  }

  function approvedPurchases(saleId) {
    return sumCents([...purchases.values()], (purchase) =>
      purchase.status === 'approved' && (!saleId || purchase.saleId === saleId) ? purchase.cnyCents : 0n);
  }

  function pendingDocument(documents, id) {
    requireOwner();
    const doc = read(documents, id, '申请单据');
    if (doc.status !== 'pending') throw new Error('只有待审批单据可以处理。');
    return doc;
  }

  function approvePurchase(id, options) {
    const purchase = pendingDocument(purchases, id);
    const saleStatus = readSale(purchase.saleId).status;
    const early = options?.allowUnapprovedSale === true;
    if (!early && saleStatus !== 'approved') throw new Error(unapprovedSaleMessage + '。');
    if (early && saleStatus === 'approved') throw new Error('关联销售订单已通过审批，请使用普通通过。');
    const reason = early ? requiredText(options.reason, '请填写提前采购原因。') : '';
    withinRange(approvedPurchases() + purchase.cnyCents, '有效采购合同总额超出可统计范围。');

    const approval = transition(purchase, 'approved');
    if (early) {
      purchase.approvalException = {
        reason, approvedBy: approval.role, approvedAt: approval.date, saleStatusAtApproval: saleStatus,
      };
    }
  }

  function reject(documents, id, reason) {
    const doc = pendingDocument(documents, id);
    transition(doc, 'rejected', requiredText(reason, '请填写驳回原因。'));
  }

  function purchaseFields(input, id) {
    const number = numberFor(input.number, purchases, id, '采购合同编号');
    const sale = readSale(input.saleId);
    if (getCustomer(input.supplierId)?.type !== 'supplier') throw new Error('请选择供应商。');
    const currency = input.currency ?? sale.currency;
    const rateUnits = exchangeRate(currency, input.rate);
    const amountCents = decimalUnits(input.amount, 2, '采购合同金额');
    const cnyCents = withinRange(toCnyCents(amountCents, rateUnits), '采购合同折算金额超出可录入范围。');
    return {
      number, saleId: sale.id, supplierId: input.supplierId, currency, rateUnits, amountCents, cnyCents,
      date: checkedDate(input.date || today(), '签约日期'),
      description: requiredText(input.description, '请填写采购内容。'),
      ...purchaseDeposit(input.amount, input), attachments: Array.from(input.attachments ?? []),
      contact: clean(input.contact), email: clean(input.email), deliveryPlace: clean(input.deliveryPlace),
      deliveryDate: clean(input.deliveryDate) ? checkedDate(input.deliveryDate, '交货日期') : '',
      coordinator: clean(input.coordinator), notes: clean(input.notes), invoiceRequired: input.invoiceRequired === true,
    };
  }

  function paymentLine(input, payeeId, currency, index) {
    const { type } = input;
    const amountCents = decimalUnits(input.amount, 2, '第 ' + (index + 1) + ' 条申请金额');
    if (type === 'goods') {
      const purchase = read(purchases, input.purchaseId, '采购合同');
      if (purchase.status !== 'approved') throw new Error('货款需引用已通过审批的采购合同。');
      if (purchase.supplierId !== payeeId) throw new Error('货款收款方必须与采购合同供应商一致。');
      if (purchase.currency !== currency) throw new Error('货款申请币种须与采购合同币种一致。');
      if (input.saleId && input.saleId !== purchase.saleId) throw new Error('销售订单与采购合同不匹配。');
      return { type, saleId: purchase.saleId, purchaseId: purchase.id, amountCents };
    }
    if (type === 'direct' && !input.purchaseId) {
      return { type, saleId: readSale(input.saleId).id, purchaseId: '', amountCents };
    }
    if (type === 'indirect' && !input.saleId && !input.purchaseId) {
      return { type, saleId: '', purchaseId: '', amountCents };
    }
    throw new Error('请核对付款性质及订单归属。');
  }

  function paymentFields(input, id) {
    const number = numberFor(input.number, applications, id, '付款申请编号');
    if (!getCustomer(input.payeeId)) throw new Error('请选择收款方。');
    const currency = input.currency ?? 'CNY';
    const rateUnits = exchangeRate(currency, input.rate);
    const purpose = requiredText(input.purpose, '请填写付款用途。');
    if (!Array.isArray(input.lines) || !input.lines.length) throw new Error('请填写至少一条付款明细。');
    const lines = input.lines.map((line, index) => ({
      ...paymentLine(line, input.payeeId, currency, index), id: 'line-' + (index + 1),
    }));
    const amountCents = withinRange(sumCents(lines, (line) => line.amountCents), '付款申请合计超出可录入范围。');
    withinRange(toCnyCents(amountCents, rateUnits), '付款申请折算金额超出可录入范围。');
    return {
      number, payeeId: input.payeeId, currency, rateUnits, purpose, lines, amountCents, records: [],
      date: checkedDate(input.date || today(), '申请日期'),
      dueDate: clean(input.dueDate) ? checkedDate(input.dueDate, '应付日期') : '',
      payeeBank: clean(input.payeeBank), payeeAccount: clean(input.payeeAccount), notes: clean(input.notes),
      attachments: Array.from(input.attachments ?? []),
    };
  }

  function purchaseAmounts(purchase, exceptId) {
    let requested = 0n;
    let occupied = 0n;
    let paid = 0n;
    for (const application of applications.values()) {
      if (application.id === exceptId || !['pending', 'approved'].includes(application.status)) continue;
      for (const line of balances(application)) {
        if (line.purchaseId !== purchase.id) continue;
        requested += line.amountCents;
        occupied += line.remaining;
        paid += line.paid;
      }
    }
    return { requested, occupied, paid };
  }

  function purchaseSnapshot(purchase) {
    const { amountCents, cnyCents, rateUnits, approvalException, ...fields } = purchase;
    const { requested, occupied, paid } = purchaseAmounts(purchase);
    return {
      ...fields, amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents), rate: rateNumber(rateUnits),
      saleStatus: readSale(purchase.saleId).status,
      approvalException: approvalException ? { ...approvalException } : null,
      attachments: [...purchase.attachments], history: copyHistory(purchase),
      editable: canEdit(purchase), reviewable: reviewable(purchase),
      payableAmount: purchase.status === 'approved' ? toAmount(amountCents) : 0,
      requestedAmount: toAmount(requested), occupiedAmount: toAmount(occupied), paidAmount: toAmount(paid),
      unpaidAmount: purchase.status === 'approved' ? toAmount(unpaidBalance(amountCents, paid)) : 0,
      overpaidAmount: toAmount(unpaidBalance(paid, amountCents)), overpayRisk: paid + occupied > amountCents,
    };
  }

  function applicationSnapshot(application) {
    const { amountCents, lines, records, rateUnits, ...fields } = application;
    const paid = sumCents(records, (record) => record.amountCents);
    return {
      ...fields, amount: toAmount(amountCents), rate: rateNumber(rateUnits),
      paidAmount: toAmount(paid), remainingAmount: toAmount(amountCents - paid),
      paymentStatus: paid === 0n ? 'unpaid' : paid === amountCents ? 'paid' : 'partial',
      editable: canEdit(application), reviewable: reviewable(application),
      history: copyHistory(application), attachments: [...application.attachments],
      cnyAmount: toAmount(toCnyCents(amountCents, rateUnits)),
      lines: balances({ lines, records }).map(({ amountCents, paid, remaining, ...line }) => ({
        ...line, amount: toAmount(amountCents), paidAmount: toAmount(paid), remainingAmount: toAmount(remaining),
      })),
      records: records.map(actualSnapshot),
    };
  }

  function purchaseProjection(id) {
    const application = read(applications, id, '付款申请');
    const byPurchase = Map.groupBy(balances(application).filter((line) => line.purchaseId), (line) => line.purchaseId);
    return [...byPurchase].map(([purchaseId, lines]) => {
      const purchase = purchases.get(purchaseId);
      const { paid, occupied } = purchaseAmounts(purchase, id);
      const requested = sumCents(lines, (line) => line.amountCents);
      const paidHere = sumCents(lines, (line) => line.paid);
      return {
        purchaseId, number: purchase.number, amount: toAmount(purchase.amountCents), currency: purchase.currency,
        paid: toAmount(paid + paidHere), occupied: toAmount(occupied), requested: toAmount(requested),
        projected: toAmount(paid + occupied + requested),
        overpayRisk: paid + occupied + requested > purchase.amountCents,
      };
    });
  }

  function totals(saleId, { from, to } = {}) {
    const result = { principal: 0n, goods: 0n, direct: 0n, indirect: 0n, fees: 0n };
    for (const application of applications.values()) {
      for (const record of application.records) {
        if ((from && record.date < from) || (to && record.date > to)) continue;
        if (!saleId) {
          result.principal += record.cnyCents;
          result.fees += record.feeCnyCents;
        }
        for (const allocation of record.allocations) {
          const line = application.lines.find(({ id }) => id === allocation.lineId);
          if (saleId && line.saleId !== saleId) continue;
          result[line.type] += allocation.cnyCents;
        }
      }
    }
    return result;
  }

  function recordPayment(id, input) {
    requireOwner();
    const application = read(applications, id, '付款申请');
    if (application.status !== 'approved') throw new Error('仅已通过审批的付款申请可登记实付。');
    const currency = input.currency ?? application.currency;
    if (currency !== application.currency) throw new Error('实付币种须与申请币种一致。');
    const rateUnits = exchangeRate(currency, input.rate);
    const amountCents = decimalUnits(input.amount, 2, '实付金额');
    const feeCents = clean(input.fee) ? decimalUnits(input.fee, 2, '手续费', { allowZero: true }) : 0n;
    const date = checkedDate(input.date, '实际付款日期');
    const reference = clean(input.reference);
    if (reference && application.records.some((item) => item.reference === reference)) {
      throw new Error('该付款流水号已在本申请登记。');
    }
    const allocations = allocatePayment(amountCents, balances(application), input.allocations, rateUnits);
    const cnyCents = toCnyCents(amountCents, rateUnits);
    const feeCnyCents = toCnyCents(feeCents, rateUnits);
    const current = totals();
    withinRange(current.principal + current.fees + cnyCents + feeCnyCents, '公司实付合计超出可统计范围。');
    const record = {
      id: nextId('actual'), date, currency, rate: rateNumber(rateUnits), reference,
      account: clean(input.account), notes: clean(input.notes), createdBy: getRole(),
      attachments: Array.from(input.attachments ?? []), amountCents, cnyCents, feeCents, feeCnyCents, allocations,
    };
    application.records.push(record);
    return record.id;
  }

  return {
    usesParty: (id) => [...purchases.values()].some((p) => p.supplierId === id) ||
      [...applications.values()].some((a) => a.payeeId === id),
    reset() {
      purchases.clear();
      applications.clear();
    },
    companyFinancials(filters) {
      const { principal, indirect, fees } = totals(undefined, filters);
      return {
        payableGoods: toAmount(approvedPurchases()), actualPayments: toAmount(principal),
        indirectExpenses: toAmount(indirect), paymentFees: toAmount(fees), cashPayments: toAmount(principal + fees),
      };
    },
    orderFinancials(saleId) {
      const { goods, direct } = totals(saleId);
      return {
        payableGoods: toAmount(approvedPurchases(saleId)), actualGoodsPayments: toAmount(goods),
        actualDirectExpenses: toAmount(direct), actualPayments: toAmount(goods + direct),
      };
    },
    operations: {
      createPurchase: (input, { submit = false } = {}) => save(purchases, input, undefined, submit, purchaseFields),
      updatePurchase: (id, input, { submit = false } = {}) => save(purchases, input, id, submit, purchaseFields),
      submitPurchase: (id) => submit(read(purchases, id, '采购合同')),
      approvePurchase,
      rejectPurchase: (id, reason) => reject(purchases, id, reason),
      getPurchase: (id) => purchaseSnapshot(read(purchases, id, '采购合同')),
      listPurchases: () => [...purchases.values()].filter(canRead).map(purchaseSnapshot),
      createPaymentApplication: (input, { submit = false } = {}) => save(applications, input, undefined, submit, paymentFields),
      updatePaymentApplication: (id, input, { submit = false } = {}) => save(applications, input, id, submit, paymentFields),
      submitPaymentApplication: (id) => submit(read(applications, id, '付款申请')),
      approvePaymentApplication(id) {
        transition(pendingDocument(applications, id), 'approved');
      },
      rejectPaymentApplication: (id, reason) => reject(applications, id, reason),
      getPaymentApplication: (id) => applicationSnapshot(read(applications, id, '付款申请')),
      listPaymentApplications: () => [...applications.values()].filter(canRead).map(applicationSnapshot),
      getPurchaseProjection: purchaseProjection,
      recordPayment,
    },
  };
}
