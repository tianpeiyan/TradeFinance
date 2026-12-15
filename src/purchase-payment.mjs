import {
  checkedDate, clean, decimalUnits, exchangeRate, requiredText, roundRatio,
  sumCents, toAmount, toCnyCents, today, withinRange,
} from './money.mjs';
import { payeeSnapshot } from './payee.mjs';
import { createActualPayments } from './actual-payments.mjs';
import { rateNumber } from './cash-values.mjs';

export { paymentTypes } from './actual-payments.mjs';
export const paymentStatuses = Object.freeze({ unpaid: '未付', partial: '部分已付', paid: '已付' });
export const unapprovedSaleMessage = '关联销售订单尚未通过审批';
const unpaidBalance = (amount, paid) => amount > paid ? amount - paid : 0n;
const copyHistory = (doc) => doc.history.map((entry) => ({ ...entry }));
const purchaseCurrencyToken = (doc) => JSON.stringify([doc.id, doc.saleId, doc.supplierId, doc.currency,
  String(doc.rateUnits), String(doc.amountCents), doc.depositBasis, doc.depositRate, doc.depositAmount]);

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
  const amountCents = decimalUnits(contractAmount, 2, '合同金额');
  const units = decimalUnits(value, 2, byAmount ? '约定定金' : '定金比例', { allowZero: true });
  if (units > (byAmount ? amountCents : 10_000n)) {
    throw new Error(byAmount ? '约定定金不能超过合同金额。' : '定金比例不能超过 100%。');
  }
  return {
    depositBasis: basis,
    depositRate: toAmount(byAmount ? roundRatio(units * 10_000n, amountCents) : units),
    depositAmount: toAmount(byAmount ? units : roundRatio(amountCents * units, 10_000n)),
  };
}

export function createPurchasing({ tables, getRole, requireOwner, readSale, getCustomer, payeeDetails, transition, nextId, touchOrder }) {
  const { purchases, applications } = tables;
  const isOwner = () => getRole() === 'owner';
  const canRead = (doc) => isOwner() || doc.createdBy === getRole();
  const canEdit = (doc) => doc.createdBy === getRole() && ['draft', 'rejected'].includes(doc.status);
  const reviewable = (doc) => isOwner() && doc.status === 'pending';

  function read(documents, id, label) {
    const doc = documents.get(id);
    if (!doc || !canRead(doc)) throw new Error('找不到有权查看的' + label + '。');
    return doc;
  }

  const actualPayments = createActualPayments({
    tables, getRole, requireOwner, readSale, getCustomer, nextId, touchOrder,
    readPurchase: (id) => read(purchases, id, '采购合同'),
    paymentLine(id, lineId) {
      const application = read(applications, id, '付款申请');
      if (application.status !== 'approved') throw new Error('请关联已通过审批的付款申请。');
      const line = balances(application).find((item) => item.id === lineId);
      if (!line) throw new Error('请选择该申请的有效明细。');
      return { application, line };
    },
  });

  function balances(application) {
    const applied = actualPayments.allocations().filter((item) => item.applicationId === application.id);
    return application.lines.map((line) => {
      const paid = sumCents(applied.filter((item) => item.lineId === line.id), (item) => item.amountCents);
      return { ...line, paid, remaining: unpaidBalance(line.amountCents, paid) };
    });
  }

  function linkedPurchase(id) {
    return actualPayments.allocations().some((item) => item.purchaseId === id);
  }

  function touchApplication(...documents) {
    const orderIds = documents.flatMap((doc) => doc?.lines.map((line) => line.saleId) ?? []);
    for (const saleId of new Set(orderIds.filter(Boolean))) touchOrder(saleId);
  }

  function save(documents, input, id, ready, fields) {
    const previous = id ? read(documents, id, '单据') : undefined;
    if (previous && !canEdit(previous)) throw new Error('仅申请人可以编辑草稿或已驳回单据。');
    const doc = {
      ...(previous?.binding && { binding: previous.binding }),
      ...fields(input, id),
      createdBy: previous?.createdBy ?? getRole(), status: previous?.status ?? 'draft',
      rejectionReason: previous?.rejectionReason ?? '', history: [...(previous?.history ?? [])],
    };
    if (ready) submit(doc);
    doc.id = id ?? nextId(documents === purchases ? 'purchase' : 'payment');
    documents.set(doc.id, doc);
    if (documents === applications) touchApplication(previous, doc);
    if (documents === purchases && linkedPurchase(doc.id)) touchOrder(doc.saleId);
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
    const saleStatus = purchase.saleId ? readSale(purchase.saleId).status : null;
    const early = options?.allowUnapprovedSale === true;
    if (early && !saleStatus) throw new Error('未关联销售订单的采购可直接审批。');
    if (saleStatus && !early && saleStatus !== 'approved') throw new Error(unapprovedSaleMessage + '。');
    if (early && saleStatus === 'approved') throw new Error('关联销售订单已通过审批，请使用普通通过。');
    const reason = early ? requiredText(options.reason, '请填写提前采购原因。') : '';
    withinRange(approvedPurchases() + purchase.cnyCents, '有效采购合同总额超出可统计范围。');

    const approval = transition(purchase, 'approved');
    if (early) {
      purchase.approvalException = {
        reason, approvedBy: approval.role, approvedAt: approval.date, saleStatusAtApproval: saleStatus,
      };
    }
    touchOrder(purchase.saleId);
  }

  function reject(documents, id, reason) {
    const doc = pendingDocument(documents, id);
    transition(doc, 'rejected', requiredText(reason, '请填写驳回原因。'));
    if (documents === applications) touchApplication(doc);
    if (documents === purchases && linkedPurchase(id)) touchOrder(doc.saleId);
  }

  function purchaseFields(input, id) {
    const number = numberFor(input.number, purchases, id, '采购合同号');
    const previous = purchases.get(id);
    const saleId = previous?.binding && previous.saleId === input.saleId ? previous.saleId :
      input.saleId ? readSale(input.saleId).id : '';
    if (getCustomer(input.supplierId)?.type !== 'supplier') throw new Error('请选择供应商。');
    if (previous?.binding && saleId !== previous.saleId) throw new Error('请保留已关联的销售订单。');
    const currency = input.currency ?? previous?.currency ?? 'CNY';
    if (previous && actualPayments.allAllocations().some((item) => item.purchaseId === id) &&
      (previous.saleId !== saleId || previous.supplierId !== input.supplierId || previous.currency !== currency)) {
      throw new Error('采购合同已有实际付款关联，请保留原销售订单、供应商及币种。');
    }
    const changedCurrency = previous && previous.currency !== currency;
    if (previous && (changedCurrency || input.expectedCurrencyToken != null) &&
        input.expectedCurrencyToken !== purchaseCurrencyToken(previous)) {
      throw new Error('请先读取最新采购合同并核对币种、汇率、合同金额和定金。');
    }
    if (changedCurrency && (input.currencyReviewed !== true || !clean(input.rate) || !clean(input.amount))) {
      throw new Error('采购币种已变化，请明确填写新币种金额、汇率并确认已核对定金。');
    }
    const rateUnits = exchangeRate(currency, input.rate ?? (previous && rateNumber(previous.rateUnits)));
    const amountCents = decimalUnits(input.amount, 2, '合同金额');
    const cnyCents = withinRange(toCnyCents(amountCents, rateUnits), '采购合同折算金额超出可录入范围。');
    return {
      number, saleId, supplierId: input.supplierId, currency, rateUnits, amountCents, cnyCents,
      date: checkedDate(input.date || today(), '签约日期'),
      description: clean(input.description),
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
      if (payeeId && purchase.supplierId !== payeeId) throw new Error('货款收款方必须与采购合同供应商一致。');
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
    throw new Error('请核对付款类型及订单归属。');
  }

  function paymentFields(input, id) {
    const number = numberFor(input.number, applications, id, '申请单号');
    const recipient = payeeSnapshot(input, payeeDetails);
    const currency = input.currency ?? 'CNY';
    const rateUnits = exchangeRate(currency, input.rate);
    const purpose = clean(input.purpose);
    if (!Array.isArray(input.lines) || !input.lines.length) throw new Error('请填写至少一条付款明细。');
    const lines = input.lines.map((line, index) => ({
      ...paymentLine(line, recipient.payeeId, currency, index), id: 'line-' + (index + 1),
    }));
    const suppliers = new Set(lines.filter((line) => line.purchaseId).map((line) => purchases.get(line.purchaseId).supplierId));
    if (suppliers.size > 1) throw new Error('请将不同供应商的货款分开申请。');
    const amountCents = withinRange(sumCents(lines, (line) => line.amountCents), '付款申请合计超出可录入范围。');
    withinRange(toCnyCents(amountCents, rateUnits), '付款申请折算金额超出可录入范围。');
    return {
      number, ...recipient, currency, rateUnits, purpose, lines, amountCents,
      date: checkedDate(input.date || today(), '申请日期'),
      dueDate: clean(input.dueDate) ? checkedDate(input.dueDate, '应付日期') : '',
      notes: clean(input.notes),
      attachments: Array.from(input.attachments ?? []),
    };
  }

  function purchaseAmounts(purchase, exceptId) {
    let requested = 0n;
    let occupied = 0n;
    let authorized = 0n;
    for (const application of applications.values()) {
      if (application.id === exceptId || !['pending', 'approved'].includes(application.status)) continue;
      for (const line of balances(application)) {
        if (line.purchaseId !== purchase.id) continue;
        requested += line.amountCents;
        occupied += line.remaining;
        if (application.status === 'approved') authorized += line.remaining;
      }
    }
    const paid = sumCents(actualPayments.allocations().filter((item) => item.purchaseId === purchase.id), (item) => item.amountCents);
    return { requested, occupied, paid, authorized };
  }

  function purchaseSnapshot(purchase) {
    const { amountCents, cnyCents, rateUnits, approvalException, ...fields } = purchase;
    const { requested, occupied, paid, authorized } = purchaseAmounts(purchase);
    return {
      ...fields, amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents), rate: rateNumber(rateUnits),
      ...(purchase.binding && { binding: structuredClone(purchase.binding) }),
      saleStatus: tables.sales.get(purchase.saleId)?.status ?? null, currencyToken: purchaseCurrencyToken(purchase),
      approvalException: approvalException ? { ...approvalException } : null,
      attachments: [...purchase.attachments], history: copyHistory(purchase),
      editable: canEdit(purchase), reviewable: reviewable(purchase),
      payableAmount: purchase.status === 'approved' ? toAmount(amountCents) : 0,
      requestedAmount: toAmount(requested), occupiedAmount: toAmount(occupied), paidAmount: toAmount(paid),
      approvedRemainingAmount: toAmount(authorized),
      unpaidAmount: purchase.status === 'approved' ? toAmount(unpaidBalance(amountCents, paid)) : 0,
      overpaidAmount: toAmount(unpaidBalance(paid, amountCents)), overpayRisk: paid + occupied > amountCents,
    };
  }

  function applicationSnapshot(application) {
    const { amountCents, rateUnits, ...fields } = application;
    const lineBalances = balances(application);
    const paid = sumCents(lineBalances, (line) => line.paid);
    const shares = actualPayments.allocations().filter((item) => item.applicationId === application.id && item.type !== 'indirect');
    const collectionStatus = (lines, portions) => lines.every((line) => line.type === 'indirect')
      ? 'notApplicable' : portions.length ? actualPayments.collectionStatus(portions) : 'awaitingPayment';
    return {
      ...fields, amount: toAmount(amountCents), rate: rateNumber(rateUnits),
      paidAmount: toAmount(paid), remainingAmount: toAmount(unpaidBalance(amountCents, paid)),
      collectionStatus: collectionStatus(lineBalances, shares),
      paymentStatus: paid === 0n ? 'unpaid' : paid >= amountCents ? 'paid' : 'partial',
      editable: canEdit(application), reviewable: reviewable(application),
      history: copyHistory(application), attachments: [...application.attachments],
      cnyAmount: toAmount(toCnyCents(amountCents, rateUnits)),
      lines: lineBalances.map(({ amountCents, paid, remaining, ...line }) => ({
        ...line, amount: toAmount(amountCents), paidAmount: toAmount(paid), remainingAmount: toAmount(remaining),
        collectionStatus: collectionStatus([line], shares.filter((item) => item.lineId === line.id)),
      })),
      records: actualPayments.applicationRecords(application.id),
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
      const projected = paid + occupied + requested - paidHere;
      return {
        purchaseId, number: purchase.number, amount: toAmount(purchase.amountCents), currency: purchase.currency,
        paid: toAmount(paid), occupied: toAmount(occupied), requested: toAmount(requested),
        projected: toAmount(projected), overpayRisk: projected > purchase.amountCents,
      };
    });
  }

  function recordPayment(id, input) {
    requireOwner();
    const application = read(applications, id, '付款申请');
    if (application.status !== 'approved') throw new Error('仅已通过审批的付款申请可登记付款。');
    return actualPayments.addApprovedPayment(application, balances(application), input);
  }

  // Only active shares change. A binding event identifies the shares that
  // crossed the boundary, including children of a previously split payment.
  function bindPurchaseToSale(id, saleId) {
    requireOwner();
    const purchase = read(purchases, id, '采购合同');
    const sale = readSale(saleId);
    if (purchase.saleId === saleId) return false;
    if (purchase.saleId) throw new Error('采购合同 ' + purchase.number + ' 已关联其他销售订单，不能直接改移归属。');
    const lines = [];
    const targets = new Set();
    for (const app of applications.values()) {
      for (const line of app.lines.filter((item) => item.purchaseId === id)) {
        if (line.saleId && line.saleId !== saleId) throw new Error('付款申请 ' + app.number + ' 已归属其他销售订单。');
        lines.push(line);
        targets.add(app.id + '/' + line.id);
      }
    }
    const shares = actualPayments.allocations().filter((item) =>
      item.purchaseId === id || targets.has(item.applicationId + '/' + item.lineId));
    for (const share of shares) {
      if (share.purchaseId !== id || (share.saleId && share.saleId !== saleId)) {
        throw new Error('实际付款 ' + actualPayments.read(share.sourceId).number + ' 的采购或销售归属有冲突。');
      }
    }
    const pastPayment = [...tables.changes.values()].some((event) => event.kind === 'payments' &&
      event.before.allocations.some((share) => share.purchaseId === id));
    if ((purchase.status !== 'draft' || shares.length || lines.length || pastPayment) && sale.status !== 'approved') {
      throw new Error('采购已提交审批或发生付款，请选择已通过审批的销售订单。');
    }
    purchase.binding = {
      id: nextId('binding'), saleId, role: getRole(), date: new Date().toISOString(),
      purchaseStatus: purchase.status, allocationIds: shares.map((share) => share.id),
    };
    purchase.saleId = saleId;
    for (const line of lines) line.saleId = saleId;
    for (const share of shares) share.saleId = saleId;
    touchOrder(saleId);
    return true;
  }

  function orderObligations(saleId) {
    const goods = [...purchases.values()].filter((purchase) =>
      purchase.status === 'approved' && (!saleId || purchase.saleId === saleId)).map((purchase) => {
      const paid = purchaseAmounts(purchase).paid;
      const amountCents = unpaidBalance(purchase.amountCents, paid);
      const excess = unpaidBalance(paid, purchase.amountCents);
      return {
        kind: 'goods', sourceId: purchase.id, number: purchase.number, saleId: purchase.saleId,
        excess, excessCny: toCnyCents(excess, purchase.rateUnits),
        currency: purchase.currency, rateUnits: purchase.rateUnits,
        amountCents, cnyCents: toCnyCents(amountCents, purchase.rateUnits),
      };
    });
    const approvals = [...applications.values()].filter((application) => application.status === 'approved').flatMap((application) =>
      balances(application).filter((line) => line.type !== 'indirect' && (!saleId || line.saleId === saleId)).map((line) => ({
        kind: line.type === 'goods' ? 'authorization' : 'direct',
        sourceId: application.id, number: application.number, lineId: line.id, saleId: line.saleId,
        ...(line.purchaseId ? { purchaseId: line.purchaseId, purchaseNumber: purchases.get(line.purchaseId).number } : {}),
        purpose: application.purpose, currency: application.currency, rateUnits: application.rateUnits,
        amountCents: line.remaining, cnyCents: toCnyCents(line.remaining, application.rateUnits),
      })));
    return [...goods, ...approvals];
  }

  return {
    usesParty: (id) => [...purchases.values()].some((p) => p.supplierId === id) ||
      [...applications.values()].some((a) => a.payeeId === id) || actualPayments.usesParty(id),
    actualPayments, approvedPurchases, orderObligations, bindPurchaseToSale,
    operations: {
      getPurchase: (id) => purchaseSnapshot(read(purchases, id, '采购合同')),
      listPurchases: () => [...purchases.values()].filter(canRead).map(purchaseSnapshot),
      getPaymentApplication: (id) => applicationSnapshot(read(applications, id, '付款申请')),
      listPaymentApplications: () => [...applications.values()].filter(canRead).map(applicationSnapshot),
      getPurchaseProjection: purchaseProjection,
    },
    mutations: {
      createPurchase: (input, { submit = false } = {}) => save(purchases, input, undefined, submit, purchaseFields),
      updatePurchase: (id, input, { submit = false } = {}) => save(purchases, input, id, submit, purchaseFields),
      submitPurchase(id) {
        const purchase = read(purchases, id, '采购合同');
        submit(purchase);
        if (linkedPurchase(id)) touchOrder(purchase.saleId);
      },
      approvePurchase,
      rejectPurchase: (id, reason) => reject(purchases, id, reason),
      createPaymentApplication: (input, { submit = false } = {}) => save(applications, input, undefined, submit, paymentFields),
      updatePaymentApplication: (id, input, { submit = false } = {}) => save(applications, input, id, submit, paymentFields),
      submitPaymentApplication(id) {
        const application = read(applications, id, '付款申请');
        submit(application);
        touchApplication(application);
      },
      approvePaymentApplication(id) {
        const application = pendingDocument(applications, id);
        const pending = orderObligations();
        for (const [type, kind, label] of [['direct', 'direct', '直接费用待付'], ['goods', 'authorization', '货款申请待付']]) {
          const added = sumCents(application.lines.filter((line) => line.type === type),
            (line) => toCnyCents(line.amountCents, application.rateUnits));
          const current = sumCents(pending.filter((item) => item.kind === kind), (item) => item.cnyCents);
          withinRange(current + added, label + '合计超出可统计范围。');
        }
        transition(application, 'approved');
        touchApplication(application);
      },
      rejectPaymentApplication: (id, reason) => reject(applications, id, reason),
      recordPayment,
    },
  };
}
