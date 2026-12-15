import { orderRows, orderRow } from './receivable-lines.mjs';
import { checkIncomeIdentity, incomeBankFacts } from './income-identity.mjs';
import { clean, decimalUnits, requiredText, sumCents, toAmount, toCnyCents, withinRange } from './money.mjs';
import {
  active, activity, bankNumber, cashBalance, cashFields, cashSlice, dateRange, fundingRow, fundingRows,
  fundingSubmission, fundIdentity, moneyFields,
} from './cash-values.mjs';
import { attachmentBytes, copyBusinessData } from './copy-business-data.mjs';
import { effectiveReceivableAmounts } from './receivable-adjustments.mjs';
import { createFinanceTasks } from './finance-tasks.mjs';

const cnyTotal = (items) => sumCents(items, (item) => item.cnyCents);
const cnyForType = (items, type) => cnyTotal(items.filter((item) => item.type === type));

export function createCashLedger({ tables, getRole, requireOwner, getCustomer, readSale, nextId, touchOrder }, actualPayments, shipping) {
  const { receipts, taxReceipts, collections } = tables;

  const effective = (table) => [...table.values()].filter((row) => !row.voided);
  const receiptAllocations = () => effective(receipts).flatMap((record) => record.allocations);
  const fundAllocations = () => [...receiptAllocations(), ...actualPayments.allAllocations()];
  const collectionsFor = (predicate) => [...collections.values()].filter(predicate);
  const activeCollectionsFor = (id) => collectionsFor((item) => active(item) && item.fundAllocationId === id);
  const collectedAt = (id) => collectionsFor((item) => active(item) && item.receivableId === id);

  function read(records, id, label, history = false) {
    const record = records.get(id);
    if (!record || (!history && record.voided)) throw new Error('找不到' + label + '。');
    return record;
  }

  function allocationSnapshot(share) {
    const { id, kind, sourceId, saleId, type, purchaseId, applicationId, lineId, payeeId, status, reversal, history } = share;
    const current = activeCollectionsFor(id);
    const available = active(share) ? cashBalance(share, current) : { amountCents: 0n, cnyCents: 0n };
    return {
      ...moneyFields(share), id, kind, sourceId, saleId, type, purchaseId, applicationId, lineId, payeeId, status,
      ...(kind === 'payment' && active(share) ? { collectionStatus: actualPayments.collectionStatus([share]) } : {}),
      ...(share.customerId ? { customerId: share.customerId } : {}),
      ...(share.splitFromId ? { splitFromId: share.splitFromId } : {}),
      collectedAmount: toAmount(sumCents(current, (item) => item.amountCents)),
      collectedCnyAmount: toAmount(cnyTotal(current)),
      uncollectedAmount: toAmount(available.amountCents), uncollectedCnyAmount: toAmount(available.cnyCents),
      collections: collectionsFor((item) => item.fundAllocationId === id).map(collectionSnapshot),
      reversal: reversal ? { ...reversal } : undefined, history: structuredClone(history),
    };
  }

  function fundSnapshot(record) {
    const { amountCents, cnyCents, rateUnits, allocations, ...other } = record;
    const balance = cashBalance(record, allocations.filter(active));
    return {
      ...copyBusinessData(other), ...moneyFields({ ...record, amountCents, cnyCents, rateUnits }),
      allocatedAmount: toAmount(amountCents - balance.amountCents),
      unallocatedAmount: toAmount(balance.amountCents), unallocatedCnyAmount: toAmount(balance.cnyCents),
      allocations: allocations.map(allocationSnapshot),
    };
  }

  function paymentSnapshot(record) {
    const { feeCents, feeCnyCents, ...fields } = record;
    return {
      ...fundSnapshot(fields), fee: toAmount(feeCents), feeCnyAmount: toAmount(feeCnyCents),
      cashPayment: toAmount(record.cnyCents + feeCnyCents), collectionStatus: actualPayments.collectionStatus(record.allocations),
    };
  }

  function collectionSnapshot(item) {
    const { id, kind, sourceId, fundAllocationId, receivableId, saleId, status, reversal, collectedAt, collectedBy } = item;
    return {
      ...moneyFields(item), id, kind, sourceId, fundAllocationId, receivableId, receivableLineId: item.receivableLineId, saleId, status, collectedAt, collectedBy,
      reversal: reversal ? { ...reversal } : undefined,
    };
  }

  function taxSnapshot(item) {
    const { amountCents, cnyCents, rateUnits, ...fields } = item;
    return { ...copyBusinessData(fields), ...moneyFields({ ...item, amountCents, cnyCents, rateUnits }) };
  }

  function checkIncomeRange(cnyCents) {
    withinRange(cnyTotal(effective(receipts)) + cnyTotal(effective(taxReceipts)) + cnyCents, '公司到账合计超出可统计范围。');
  }

  const receiptAllocationInput = (item, path) => ({
    saleId: clean(item.saleId), amountCents: decimalUnits(item.amount, 2, '分配金额'), reason: clean(item.reason),
    collections: fundingRows(item.collections ?? [], [...path, 'collections'], '核销', (entry) => ({
      receivableId: clean(entry.receivableId), receivableLineId: entry.receivableLineId, amountCents: decimalUnits(entry.amount, 2, '核销金额'),
    })),
  });

  function createReceipt(input) {
    requireOwner();
    const number = bankNumber(input.number, '收款单号');
    const customerId = clean(input.customerId);
    const customer = customerId ? getCustomer(customerId) : null;
    if (customerId && customer?.type !== 'customer') throw new Error('请选择有效的客户。');
    const payerName = customer ? clean(input.thirdPartyPayer) || customer.name : requiredText(input.payerName, '请填写付款人名称。');
    const reason = customer ? clean(input.reason) : requiredText(input.reason, '请填写尚未确认客户的原因。');
    const fields = cashFields(input, '收款金额', '收款日期');
    const record = {
      ...fields, ...incomeBankFacts(input), number, customerId, payerName, reason, allocations: [],
      createdBy: getRole(), createdAt: new Date().toISOString(),
    };
    const requested = fundingRows(input.allocations ?? [], ['allocations'], '订单分配', receiptAllocationInput);
    if (record.submissionId && requested.length) record.submissionAllocations = fundingSubmission(requested);
    const { existingId } = checkIncomeIdentity(tables, record, input, requested);
    if (existingId) return existingId;
    checkIncomeRange(fields.cnyCents);
    if (requested.length && !customerId) throw Object.assign(new Error('请先选择客户，再分配订单。'), { fieldPath: ['customerId'] });
    const shares = [];
    const pendingCollections = [];
    for (const [index, item] of requested.entries()) {
      const path = ['allocations', index];
      fundingRow(path, '订单分配第 ' + (index + 1) + ' 项', () => {
        const share = proposeReceiptShare(record, item, shares);
        shares.push(share);
        planReceiptCollections(record, share, item.collections, pendingCollections, [...path, 'collections']);
      });
    }
    // All range and relationship checks finished before assigning IDs or writing anything.
    record.id = nextId('receipt');
    receipts.set(record.id, record);
    storeReceiptShares(record, shares, pendingCollections);
    return record.id;
  }

  function confirmed(id, lineId) {
    const doc = orderRow(shipping.readReceivable(id), lineId);
    if (doc.status !== 'confirmed') throw new Error('请先在结汇单确认应收。');
    if (doc.customerId !== readSale(doc.saleId).customerId) throw new Error('结汇客户与销售客户不一致，请核对单据主体。');
    return doc;
  }

  function claimReceipt(id, input) {
    requireOwner();
    const record = read(receipts, id, '收款单');
    if (record.customerId) throw new Error('此收款单已有确认客户。');
    const customerId = clean(input.customerId);
    if (getCustomer(customerId)?.type !== 'customer') throw new Error('请选择有效的客户。');
    const reason = clean(input.reason);
    const related = [...new Set(record.allocations.filter(active).map((share) => share.saleId))].map(readSale);
    const conflicts = related.filter((sale) => sale.customerId !== customerId);
    if (conflicts.length) {
      throw new Error('请先撤销其他客户的暂定订单分配：' + conflicts.map((sale) => sale.number).join('、') + '。');
    }
    record.claim = { ...activity(getRole, reason), customerId };
    record.customerId = customerId;
    for (const sale of related) touchOrder(sale.id);
  }

  function receiptCollectionIssue(share, doc, record = read(receipts, share.sourceId, '收款单')) {
    if (!record.customerId) return '请先认领收款单客户，再核销收款。';
    if (record.customerId !== doc.customerId || (share.customerId && share.customerId !== doc.customerId)) {
      return '收款单客户与结汇客户不一致，无法核销。';
    }
    if (share.currency !== doc.currency) return '收款币种与结汇单不一致。请选择同币种收款。';
    return '';
  }

  function receivableBalance(doc, applied = collectedAt(doc.id)) {
    const { amountCents, cnyCents } = effectiveReceivableAmounts(doc);
    applied = applied.filter(item => item.receivableLineId === doc.receivableLineId);
    const income = applied.filter((item) => item.kind === 'receipt');
    const received = sumCents(income, (item) => item.amountCents);
    const receivedCny = cnyTotal(income);
    const expectedCny = toCnyCents(received, doc.rateUnits);
    return {
      amountCents, cnyCents, received, receivedCny, outstanding: amountCents - received,
      outstandingCny: cnyCents - expectedCny, exchangeDifference: receivedCny - expectedCny,
      paymentCny: cnyTotal(applied.filter((item) => item.kind === 'payment')),
    };
  }

  function proposedCollection(share, doc, amountCents, prior, receipt) {
    if (!share || !active(share) || !share.saleId || share.saleId !== doc.saleId) {
      throw new Error('请选择同一销售订单的有效资金分配。');
    }
    const alreadyCollected = [...activeCollectionsFor(share.id), ...prior.filter((item) => item.fundAllocationId === share.id)];
    if (amountCents > cashBalance(share, alreadyCollected).amountCents) throw new Error(share.kind === 'receipt' ? '核销金额超过可用收款余额。' : '关联金额超过可用付款余额。');
    if (share.kind === 'receipt') {
      const issue = receiptCollectionIssue(share, doc, receipt);
      if (issue) throw new Error(issue);
      const applied = [...collectedAt(doc.id), ...prior.filter((item) => item.receivableId === doc.id)];
      if (amountCents > receivableBalance(doc, applied).outstanding) throw new Error('核销金额超过结汇单的剩余应收。');
    }
    return {
      ...cashSlice(share, alreadyCollected, amountCents), fundAllocationId: share.id,
      kind: share.kind, sourceId: share.sourceId, receivableId: doc.id, receivableLineId: doc.receivableLineId, saleId: share.saleId, status: 'active',
    };
  }

  function storeCollection(fields) {
    const id = nextId('collection');
    collections.set(id, { ...fields, id, collectedBy: getRole(), collectedAt: new Date().toISOString() });
    return id;
  }

  function proposeReceiptShare(record, { saleId, amountCents, reason }, current) {
    const sale = readSale(saleId);
    if (record.customerId && record.customerId !== sale.customerId) throw new Error('此收款单只能分配给该客户的销售订单。');
    if (amountCents > cashBalance(record, current).amountCents) throw new Error('分配金额超过收款单未分配余额。');
    return {
      ...cashSlice(record, current, amountCents), id: Symbol(), saleId: sale.id, customerId: sale.customerId,
      kind: 'receipt', status: 'active', history: [activity(getRole, reason)],
    };
  }

  function planReceiptCollections(record, share, requested, planned, path) {
    for (const [index, { receivableId, receivableLineId, amountCents }] of requested.entries()) {
      fundingRow([...path, index], '核销第 ' + (index + 1) + ' 项', () => {
        planned.push(proposedCollection(share, confirmed(receivableId, receivableLineId), amountCents, planned, record));
      });
    }
  }

  function storeReceiptShares(record, shares, planned) {
    const byShare = Map.groupBy(planned, (item) => item.fundAllocationId);
    for (const share of shares) {
      const collectionPlans = byShare.get(share.id) ?? [];
      share.id = nextId('fund');
      share.sourceId = record.id;
      record.allocations.push(share);
      for (const item of collectionPlans) storeCollection({ ...item, fundAllocationId: share.id, sourceId: record.id });
    }
    for (const saleId of new Set(shares.map((share) => share.saleId))) touchOrder(saleId);
  }

  function allocateReceipt(id, input) {
    requireOwner();
    const record = read(receipts, id, '收款单');
    const item = receiptAllocationInput(input, []);
    if (input.receivableId) {
      if (item.collections.length) throw new Error('请选择一种核销明细输入方式。');
      item.collections.push({ receivableId: input.receivableId, receivableLineId: input.receivableLineId, amountCents: item.amountCents });
    }
    const share = proposeReceiptShare(record, item, record.allocations.filter(active));
    const planned = [];
    planReceiptCollections(record, share, item.collections, planned, ['collections']);
    storeReceiptShares(record, [share], planned);
    return share.id;
  }

  function reverseReceiptAllocation(id, input) {
    requireOwner();
    const share = receiptAllocations().find((item) => item.id === id);
    if (!share || !active(share)) throw new Error('该订单分配不存在或已撤销。');
    if (activeCollectionsFor(id).length) throw new Error('请先撤销核销，再撤销订单分配。');
    share.reversal = activity(getRole, requiredText(input.reason, '请填写撤销原因。'));
    share.status = 'reversed';
    touchOrder(share.saleId);
  }

  function sourceRecord(share) {
    return share.kind === 'receipt' ? receipts.get(share.sourceId) : actualPayments.read(share.sourceId);
  }

  function sourceLine(share, amounts = share) {
    const record = sourceRecord(share);
    return {
      ...moneyFields({ ...share, ...amounts }), fundAllocationId: share.id, sourceId: share.sourceId, kind: share.kind,
      number: record.number || record.id, date: record.date, type: share.type, origin: record.origin,
      purchaseId: share.purchaseId, applicationId: share.applicationId, lineId: share.lineId,
    };
  }

  function getCollectionCandidates(id, lineId) {
    requireOwner();
    const header = shipping.readReceivable(id);
    if (lineId === undefined && header.lines.length > 1) {
      return header.lines.flatMap(row => getCollectionCandidates(id, row.id));
    }
    const doc = confirmed(id, lineId);
    const shares = orderAllocations(doc.saleId);
    const uniqueTarget = shipping.confirmedReceivables(doc.saleId).length === 1;
    const { outstanding } = receivableBalance(doc);
    const uncollected = shares.map((share) => ({
      share, balance: cashBalance(share, activeCollectionsFor(share.id)),
      issue: share.kind === 'receipt' ? receiptCollectionIssue(share, doc) : '',
    })).filter(({ balance }) => balance.amountCents > 0n);
    const eligibleReceipts = uncollected.filter(({ share, issue }) => share.kind === 'receipt' && !issue);
    const receiptTotal = sumCents(eligibleReceipts, ({ balance }) => balance.amountCents);
    return uncollected.map(({ share, balance, issue }) => {
      const receipt = share.kind === 'receipt';
      const eligible = !receipt || (!issue && outstanding > 0n);
      const recommended = eligible && uniqueTarget && (!receipt || receiptTotal <= outstanding);
      let guidance = '';
      if (issue) guidance = issue;
      else if (receipt && !outstanding) guidance = '本结汇单已核销完毕，请核对余款归属。';
      else if (!uniqueTarget) guidance = '本订单有多张结汇单，请填写本次金额。';
      else if (receipt && !recommended) guidance = '收款余额超过未核销金额，请填写本次核销金额。';
      return {
        ...sourceLine(share, balance), saleId: doc.saleId, receivableLineId: doc.receivableLineId, availableAmount: toAmount(balance.amountCents),
        recommendedAmount: recommended ? toAmount(balance.amountCents) : 0,
        eligible, guidance,
      };
    });
  }

  function confirmCollections(input) {
    requireOwner();
    if (!Array.isArray(input) || !input.length) throw new Error('请先选择款项。');
    const shares = new Map(fundAllocations().map((share) => [share.id, share]));
    const planned = [];
    for (const [index, item] of input.entries()) {
      try {
        const amountCents = decimalUnits(item.amount, 2, shares.get(item.fundAllocationId)?.kind === 'receipt' ? '核销金额' : '关联金额');
        planned.push(proposedCollection(shares.get(item.fundAllocationId), confirmed(item.receivableId, item.receivableLineId), amountCents, planned));
      } catch (error) {
        throw new Error('第 ' + (index + 1) + ' 项：' + error.message, { cause: error });
      }
    }
    const ids = planned.map(storeCollection);
    for (const saleId of new Set(planned.map((item) => item.saleId))) touchOrder(saleId);
    return ids;
  }

  function reverseCollection(id, input) {
    requireOwner();
    const item = read(collections, id, '核销或付款关联记录');
    if (!active(item)) throw new Error('该记录已撤销。');
    item.reversal = activity(getRole, requiredText(input.reason, '请填写撤销原因。'));
    item.status = 'reversed';
    touchOrder(item.saleId);
  }

  function getReceivableFinancials(id, lineId) {
    requireOwner();
    const doc = shipping.readReceivable(id);
    const rows = lineId === undefined ? orderRows(doc) : [orderRow(doc, lineId)];
    const balances = rows.map(row => receivableBalance(row));
    const balance = Object.fromEntries(Object.keys(balances[0]).map(key => [key, sumCents(balances, row => row[key])]));
    return {
      currency: doc.currency, receivableAmount: toAmount(balance.amountCents), receivedAmount: toAmount(balance.received),
      outstandingAmount: toAmount(balance.outstanding), receivedCnyAmount: toAmount(balance.receivedCny),
      receivableCnyAmount: toAmount(balance.cnyCents), exchangeDifferenceCny: toAmount(balance.exchangeDifference),
      paymentCnyAmount: toAmount(balance.paymentCny),
    };
  }

  function recordTaxReceipt(input) {
    requireOwner();
    const sale = readSale(input.saleId);
    const number = bankNumber(input.number, '退税单号');
    const fields = cashFields(input, '收款金额', '收款日期');
    if (fields.currency !== 'CNY') throw new Error('实际退税暂按人民币登记。');
    const record = { ...fields, ...incomeBankFacts(input), saleId: sale.id, number, notes: clean(input.notes) };
    const { existingId } = checkIncomeIdentity(tables, record, input);
    if (existingId) return existingId;
    checkIncomeRange(fields.cnyCents);
    const id = nextId('tax');
    taxReceipts.set(id, { ...record, id, createdBy: getRole(), createdAt: new Date().toISOString() });
    touchOrder(sale.id);
    return id;
  }

  function orderAllocations(saleId) {
    return fundAllocations().filter((share) => active(share) && share.saleId === saleId);
  }

  // A tentative allocation reserves slip balance and protects the order from
  // incompatible edits. It becomes order income only after customer claim.
  const pendingClaim = (share) => share.kind === 'receipt' && !sourceRecord(share).customerId;

  function outstandingReceivables(saleId) {
    return shipping.confirmedReceivables(saleId).map((doc) => {
      const { outstanding, outstandingCny } = receivableBalance(doc);
      return {
        kind: 'receivable', sourceId: doc.id, receivableLineId: doc.receivableLineId, number: doc.number, saleId: doc.saleId,
        currency: doc.currency, rateUnits: doc.rateUnits, amountCents: outstanding, cnyCents: outstandingCny,
      };
    });
  }

  function orderCashAmounts(allocations, taxes) {
    const receipts = cnyTotal(allocations.filter(({ kind }) => kind === 'receipt'));
    const payment = allocations.filter(({ kind }) => kind === 'payment');
    return {
      receipts, goods: cnyForType(payment, 'goods'), direct: cnyForType(payment, 'direct'), refunds: cnyTotal(taxes),
    };
  }

  function orderCashSummaries() {
    const sources = new Map();
    function byOrder(saleId) {
      if (!sources.has(saleId)) sources.set(saleId, { allocations: [], taxes: [] });
      return sources.get(saleId);
    }
    for (const share of fundAllocations()) {
      if (share.saleId && active(share) && !pendingClaim(share)) byOrder(share.saleId).allocations.push(share);
    }
    for (const tax of effective(taxReceipts)) byOrder(tax.saleId).taxes.push(tax);
    return new Map([...sources].map(([saleId, { allocations, taxes }]) => [saleId, orderCashAmounts(allocations, taxes)]));
  }

  function orderSources(saleId) {
    const shares = orderAllocations(saleId);
    const allocations = shares.filter((share) => !pendingClaim(share));
    const unclaimed = shares.filter(pendingClaim);
    const byId = new Map(allocations.map((share) => [share.id, share]));
    const formal = collectionsFor((item) => item.saleId === saleId && active(item));
    const taxes = effective(taxReceipts).filter((item) => item.saleId === saleId);
    const { receipts, goods, direct, refunds } = orderCashAmounts(allocations, taxes);
    const formalReceipts = cnyTotal(formal.filter((item) => item.kind === 'receipt'));
    const formalPayments = cnyTotal(formal.filter((item) => item.kind === 'payment'));
    return {
      allocations, unclaimed, byId, formal, taxes, receipts, goods, direct, refunds, formalReceipts, formalPayments,
      uncollectedReceipts: receipts - formalReceipts, uncollectedPayments: goods + direct - formalPayments,
    };
  }

  function companyFinancials(inPeriod) {
    const waters = effective(receipts);
    const payments = actualPayments.records();
    const paid = payments.filter(inPeriod);
    const receiptsCny = cnyTotal(waters.filter(inPeriod));
    const taxCny = cnyTotal(effective(taxReceipts).filter(inPeriod));
    const principal = cnyTotal(paid);
    const fees = sumCents(paid, (item) => item.feeCnyCents);
    return {
      actualReceipts: toAmount(receiptsCny), actualTaxReceipts: toAmount(taxCny), cashReceipts: toAmount(receiptsCny + taxCny),
      actualPayments: toAmount(principal), paymentFees: toAmount(fees), cashPayments: toAmount(principal + fees),
      indirectExpenses: toAmount(cnyForType(paid.flatMap((item) => item.allocations.filter(active)), 'indirect')),
      netCash: toAmount(receiptsCny + taxCny - principal - fees),
      unallocatedReceipts: toAmount(sumCents(waters, (item) => cashBalance(item, item.allocations.filter(active)).cnyCents)),
      unboundGoodsPayments: toAmount(cnyForType(actualPayments.allocations().filter((item) => !item.saleId), 'goods')),
      unallocatedPayments: toAmount(sumCents(payments, (item) => cashBalance(item, item.allocations.filter(active)).cnyCents)),
    };
  }

  function listCashMovements(filters) {
    requireOwner();
    const inPeriod = dateRange(filters);
    const rows = [
      ...effective(receipts).map((record) => ({ record, kind: 'receipt', party: record.payerName })),
      ...actualPayments.records().map((record) => ({ record, kind: 'payment', party: record.payeeName })),
      ...effective(taxReceipts).map((record) => ({ record, kind: 'tax', party: readSale(record.saleId).number })),
    ];
    return rows.filter(({ record }) => inPeriod(record)).map(({ record, kind, party }) => ({
      ...moneyFields(record), ...fundIdentity(record), kind, party, date: record.date,
      feeCnyAmount: toAmount(record.feeCnyCents ?? 0n),
    })).sort((a, b) => b.date.localeCompare(a.date));
  }

  return {
    activeCollectionsFor, sourceLine, orderSources, orderCashSummaries, outstandingReceivables, companyFinancials,
    usesReceiptParty: (id) => [...receipts.values()].some((record) => record.customerId === id),
    checkSaleCustomerChange(id) {
      const allocated = orderAllocations(id);
      if (allocated.some((item) => item.kind === 'payment') || [...taxReceipts.values()].some((item) => item.saleId === id)) {
        throw new Error('订单已有实付归属或实际退税，请保留原客户，或为新客户另建销售订单。');
      }
      if (allocated.length) {
        throw new Error('订单已有有效收款分配。请先由老板在收款详情撤销相关核销及订单分配，或为新客户另建销售订单。');
      }
    },
    mutations: {
      createReceipt, claimReceipt, allocateReceipt, reverseReceiptAllocation, confirmCollections, reverseCollection, recordTaxReceipt,
    },
    operations: {
      ...createFinanceTasks({ tables, requireOwner, readSale, shipping, receivableBalance,
        fundAllocations, sourceLine, activeCollectionsFor, getCollectionCandidates }),
      // A caller retrying with freshly selected files can read them before
      // the synchronous command. A retry with the original File needs no I/O.
      async prepareSubmissionAttachments({ submissionId, attachments = [] }) {
        requireOwner();
        const id = requiredText(submissionId, '请提供提交身份。');
        const saved = [...receipts.values(), ...taxReceipts.values(), ...actualPayments.records()]
          .filter((row) => row.submissionId === id).flatMap((row) => row.attachments);
        await Promise.all([...saved, ...attachments].filter((file) => file instanceof Blob).map(attachmentBytes));
      },
      // Older settlements sometimes stored a bank reference in "number".
      // Read only immutable identifiers by ID, never re-extract historical amounts.
      getFundIdentity(kind, id) {
        requireOwner();
        if (kind === 'receipt') return fundIdentity(read(receipts, id, '收款单', true));
        if (kind === 'payment') return fundIdentity(actualPayments.read(id, true));
        if (kind === 'tax') return fundIdentity(read(taxReceipts, id, '退税', true));
        throw new Error('请选择有效的资金类型。');
      },
      getReceipt(id) { requireOwner(); return fundSnapshot(read(receipts, id, '收款单', true)); },
      listReceipts() { requireOwner(); return effective(receipts).map(fundSnapshot); },
      getActualPayment(id) { requireOwner(); return paymentSnapshot(actualPayments.read(id, true)); },
      listActualPayments() { requireOwner(); return actualPayments.records().map(paymentSnapshot); },
      getCollectionCandidates, getReceivableFinancials,
      getCollection(id) { requireOwner(); return collectionSnapshot(read(collections, id, '核销或付款关联记录')); },
      listCollections(id) {
        requireOwner();
        shipping.readReceivable(id);
        return collectionsFor((item) => item.receivableId === id).map(collectionSnapshot);
      },
      getTaxReceipt(id) { requireOwner(); return taxSnapshot(read(taxReceipts, id, '退税收款单', true)); },
      listTaxReceipts(saleId) {
        requireOwner();
        if (saleId) readSale(saleId);
        return effective(taxReceipts).filter((item) => !saleId || item.saleId === saleId).map(taxSnapshot);
      },
      listCashMovements,
    },
  };
}
