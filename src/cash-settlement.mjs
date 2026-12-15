import { payeeBankDetails } from './payee.mjs';
import { checkedDate, clean, decimalUnits, requiredText, roundRatio, sumCents, toAmount, withinRange } from './money.mjs';
import { bankReferenceOf, cashBalance, cashNumber, cashSlice, copyAttachments, moneyFields, rateNumber } from './cash-values.mjs';
import { copyBusinessData } from './copy-business-data.mjs';

function signedAmount(input, label) {
  const amount = clean(input);
  const units = decimalUnits(amount.replace(/^[+-]/, ''), 2, label);
  return amount.startsWith('-') ? -units : units;
}

const cnyTotal = (items) => sumCents(items, (item) => item.cnyCents);
const cnyFor = (items, key, value) => cnyTotal(items.filter((item) => item[key] === value));

function totalAmount(cents) {
  withinRange(cents < 0n ? -cents : cents, '结算金额超出可统计范围。');
  return toAmount(cents);
}

// This is a comparison of two rounded figures in the same extraction. It
// creates no ledger entry and needs no additional stored monetary field.
function disclosure(doc) {
  const cents = (value) => decimalUnits(value, 2, '退税金额', { allowZero: true });
  return { scope: scopeOf(doc), refundDifference: toAmount(cents(doc.theoreticalRefund) - cents(doc.actualRefund)) };
}

// Formal collections and explicitly included portions are separate slices.
// Always use the saved CNY cents of those slices (including any rounding).
function scopeOf(doc) {
  const cents = (amount) => decimalUnits(amount, 2, '来源金额', { allowZero: true });
  const remaining = (kind, total) => cents(total) - sumCents(
    doc.includedSources.filter((item) => item.kind === kind), (item) => cents(item.cnyAmount));
  const excludedPayments = remaining('payment', doc.uncollectedPayments);
  const excludedReceipts = remaining('receipt', doc.uncollectedReceipts);
  const dates = [...doc.formalSources, ...doc.includedSources, ...doc.taxSources].map((item) => item.date).sort();
  return {
    excludedPayments: toAmount(excludedPayments), excludedReceipts: toAmount(excludedReceipts),
    cashDifference: toAmount(cents(doc.receipts) + excludedReceipts + cents(doc.actualRefund)
      - cents(doc.goodsPayments) - cents(doc.directExpenses) - excludedPayments),
    firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null,
    provisional: doc.unresolved.length > 0,
  };
}

function balanceSource(item) {
  const { kind, sourceId, number, currency, amountCents, cnyCents, lineId, purpose } = item;
  return {
    kind, sourceId, number, currency, amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents), lineId, purpose,
    rate: rateNumber(item.rateUnits),
    ...(item.receivableLineId && { receivableLineId: item.receivableLineId }),
    ...(kind === 'goods' ? { overpaidAmount: toAmount(item.excess) } : {}),
    ...(item.purchaseId ? { purchaseId: item.purchaseId, purchaseNumber: item.purchaseNumber } : {}),
  };
}

export function createSettlements({ tables, getRole, requireOwner, readSale, nextId, sourceRevision }, ledger, purchasing, shipping) {
  const { settlements: versions } = tables;
  const extractions = new WeakMap();

  function draft(saleId, input) {
    const sale = readSale(saleId);
    const taxDivisor = decimalUnits(input.taxDivisor ?? '1.13', 6, '退税除数');
    const taxMultiplier = decimalUnits(input.taxMultiplier ?? '0.13', 6, '退税乘数', { allowZero: true });
    const order = ledger.orderSources(saleId);
    const full = input.includedUncollected === undefined || input.scopeMode === 'order';
    const includedUncollected = full ? order.allocations.flatMap((share) => {
      const rest = cashBalance(share, ledger.activeCollectionsFor(share.id));
      return rest.amountCents ? [{ fundAllocationId: share.id, amount: toAmount(rest.amountCents), reason: '全单结算' }] : [];
    }) : input.includedUncollected;
    const { adjustments = [] } = input;
    if (!Array.isArray(includedUncollected) || !Array.isArray(adjustments)) throw new Error('请检查结算范围与调整金额。');
    const seen = new Set();
    const included = includedUncollected.map((item) => {
      const reason = requiredText(item.reason, '请填写调整说明。');
      const amount = decimalUnits(item.amount, 2, '结算金额');
      const share = order.byId.get(item.fundAllocationId);
      if (!share || seen.has(share.id)) throw new Error('请选择本订单收付款，每笔分配只能选择一次。');
      const applied = ledger.activeCollectionsFor(share.id);
      if (amount > cashBalance(share, applied).amountCents) throw new Error('结算金额不能超过可选金额。');
      const slice = cashSlice(share, applied, amount);
      seen.add(share.id);
      return { share, slice, reason };
    });
    const entries = adjustments.map((item) => ({
      amountCents: signedAmount(item.amount, '核算调整金额'),
      reason: requiredText(item.reason, '请填写独立核算调整的原因。'), attachments: copyAttachments(item),
    }));
    const adjustment = sumCents(entries, (item) => item.amountCents);
    const applied = [
      ...order.formal.map((item) => ({ share: order.byId.get(item.fundAllocationId), slice: item })),
      ...included,
    ];
    const gross = applied.map(({ share, slice }) => ({ kind: share.kind, type: share.type, cnyCents: slice.cnyCents }));
    const receipts = cnyFor(gross, 'kind', 'receipt');
    const goods = cnyFor(gross, 'type', 'goods');
    const direct = cnyFor(gross, 'type', 'direct');

    const formalSources = order.formal.map((item) => ({
      ...ledger.sourceLine(order.byId.get(item.fundAllocationId), item), collectionId: item.id, receivableId: item.receivableId,
      receivableLineId: item.receivableLineId, receivableNumber: shipping.readReceivable(item.receivableId).number,
    }));
    const uncollectedSources = order.allocations.flatMap((share) => {
      const balance = cashBalance(share, ledger.activeCollectionsFor(share.id));
      return balance.amountCents > 0n ? [ledger.sourceLine(share, balance)] : [];
    });
    const includedSources = included.map(({ share, slice, reason }) => ({ ...ledger.sourceLine(share, slice), reason }));
    const taxSources = order.taxes.map((item) => ({
      ...moneyFields(item), kind: 'tax', sourceId: item.id, date: item.date, number: item.number,
      taxNotes: item.notes ?? '', attachmentCount: item.attachments.length,
    }));
    const obligations = [...ledger.outstandingReceivables(saleId), ...purchasing.orderObligations(saleId)].map(balanceSource);

    const unresolved = [...obligations.filter((item) => item.amount > 0), ...shipping.coverageIssues(saleId)];
    for (const share of order.unclaimed) {
      unresolved.push({ ...ledger.sourceLine(share), message: '收款待认领，未计入本单' });
    }
    if (sale.status !== 'approved') unresolved.push({ kind: 'sale', sourceId: saleId, number: sale.number, message: '销售订单待通过审批。' });
    if (!shipping.confirmedReceivables(saleId).length) unresolved.push({ kind: 'notice', message: '待确认应收' });
    for (const share of order.allocations) {
      if (share.kind !== 'payment') continue;
      const source = ledger.sourceLine(share);
      if (share.type === 'goods' && !share.purchaseId) {
        unresolved.push({ ...source, kind: 'payment', message: '已付货款待补充采购合同。' });
      } else if (share.purchaseId && purchasing.operations.getPurchase(share.purchaseId).status !== 'approved') {
        unresolved.push({ ...source, kind: 'payment', message: '已付货款关联的采购合同待通过审批。' });
      }
      if (!share.applicationId) {
        unresolved.push({ ...source, kind: 'payment', message: '已付待补手续' });
      }
    }
    const balances = ledger.operations.getOrderReceivableBalances(saleId);
    for (const source of uncollectedSources) {
      if (source.kind === 'payment') {
        const share = order.byId.get(source.fundAllocationId);
        const selected = included.find((item) => item.share.id === share.id);
        // The uncollected snapshot stays intact. Only excluded cents are still pending here.
        const rest = cashBalance(share, [...ledger.activeCollectionsFor(share.id), ...(selected ? [selected.slice] : [])]);
        if (rest.amountCents) unresolved.push({ ...ledger.sourceLine(share, rest), message: '未结算支出' });
        continue;
      }
      const group = balances.find((row) => row.currency === source.currency);
      const message = !group?.receivables.length ? '预收'
        : group.outstandingAmount ? '待核销收款' : '多收待处理';
      unresolved.push({ ...source, message });
    }
    for (const row of obligations.filter((entry) => entry.overpaidAmount > 0 && !unresolved.some((r) => r.purchaseId === entry.sourceId))) {
      unresolved.push({ kind: 'notice', message: row.number + ' 超付 ' + row.currency + ' ' + row.overpaidAmount.toFixed(2) });
    }

    const fundTables = { receipt: tables.receipts, payment: tables.payments, tax: tables.taxReceipts };
    for (const item of [...formalSources, ...includedSources, ...uncollectedSources, ...taxSources, ...unresolved]) {
      const record = fundTables[item.kind]?.get(item.sourceId);
      if (record) {
        item.bankReference = bankReferenceOf(record) || '';
        if (item.kind !== 'tax') {
          if (item.kind === 'payment') Object.assign(item, payeeBankDetails(record), { paymentMethod: record.paymentMethod });
          item.transactionAmount = toAmount(record.amountCents);
          item.partyName = item.kind === 'receipt' ? record.payerName : record.payeeName;
        }
      }
      if (item.applicationId) {
        const application = tables.applications.get(item.applicationId);
        item.applicationNumber = application.number;
        item.purpose = application.purpose;
      }
      if (item.purchaseId) item.purchaseNumber = purchasing.operations.getPurchase(item.purchaseId).number;
    }
    const sources = [...formalSources, ...includedSources, ...uncollectedSources, ...taxSources, ...obligations, ...unresolved];
    const sourceIds = [...new Set([saleId, ...sources.flatMap((item) => [
      item.sourceId, item.fundAllocationId, item.collectionId, item.receivableId, item.purchaseId, item.applicationId,
    ]).filter(Boolean)])];
    const options = {
      scopeMode: full ? 'order' : 'custom',
      taxDivisor: rateNumber(taxDivisor), taxMultiplier: rateNumber(taxMultiplier),
      ...(clean(input.refundReview) ? { refundReview: clean(input.refundReview) } : {}),
      includedUncollected: included.map(({ share, slice, reason }) => ({ fundAllocationId: share.id, amount: toAmount(slice.amountCents), reason })),
      adjustments: entries.map(({ amountCents, reason, attachments }) => ({ amount: toAmount(amountCents), reason, attachments })),
    };
    return {
      saleId, saleNumber: sale.number, customerName: tables.customers.get(sale.customerId).name,
      sourceRevision: sourceRevision(saleId), options, sourceIds, unresolved,
      receipts: toAmount(receipts), goodsPayments: toAmount(goods), directExpenses: toAmount(direct),
      taxBaseGoodsPayments: toAmount(order.goods),
      theoreticalRefund: totalAmount(roundRatio(order.goods * taxMultiplier, taxDivisor)), actualRefund: toAmount(order.refunds),
      adjustmentTotal: totalAmount(adjustment), result: totalAmount(receipts + order.refunds - goods - direct + adjustment),
      uncollectedReceipts: toAmount(order.uncollectedReceipts), uncollectedPayments: toAmount(order.uncollectedPayments),
      formalSources, includedSources, uncollectedSources, taxSources, obligations,
    };
  }

  function previewSettlement(saleId, options = {}) {
    requireOwner();
    const preview = draft(saleId, options);
    // Editing inclusion choices only recalculates the same extraction.
    const order = readSale(saleId);
    const last = extractions.get(order);
    const extractedAt = !options.refreshSources && last?.revision === preview.sourceRevision
      ? last.extractedAt : new Date().toISOString();
    extractions.set(order, { revision: preview.sourceRevision, extractedAt });
    return { ...preview, extractedAt, ...disclosure(preview) };
  }

  function snapshot(saved) {
    // Older archives did not record outstanding delivery coverage or revise
    // the order when a shipment or receivable draft was added.
    const missingApproval = !saved.extractedAt && purchasing.orderObligations(saved.saleId)
      .some((item) => item.kind === 'authorization' && item.amountCents > 0n);
    const current = !missingApproval && saved.sourceRevision === sourceRevision(saved.saleId) &&
      !shipping.coverageIssues(saved.saleId).some(({ kind, sourceId }) =>
        !saved.unresolved.some((source) => source.kind === kind && source.sourceId === sourceId));
    return copyBusinessData({ ...saved, ...disclosure(saved), status: current ? 'saved' : 'stale' });
  }

  function saveSettlement(saleId, input) {
    requireOwner();
    if (input.expectedSourceRevision !== sourceRevision(saleId)) throw new Error('相关来源已有变化，请重新提取后保存。');
    const number = cashNumber(input.number, versions.values(), '结算单号');
    const date = checkedDate(input.date, '结算日期');
    const preview = draft(saleId, input);
    const id = nextId('settlement');
    const version = [...versions.values()].filter((item) => item.saleId === saleId).length + 1;
    const last = extractions.get(readSale(saleId));
    const savedAt = new Date().toISOString();
    const extractedAt = last?.revision === preview.sourceRevision ? last.extractedAt : savedAt;
    versions.set(id, { ...preview, id, number, date, version, savedBy: getRole(), extractedAt, savedAt });
    extractions.delete(readSale(saleId));
    return id;
  }

  return {
    mutations: { saveSettlement },
    operations: {
      previewSettlement,
      getSettlementCoverage(saleId) {
        requireOwner();
        readSale(saleId);
        return shipping.coverageIssues(saleId);
      },
      getSettlement(id) {
        requireOwner();
        const saved = versions.get(id);
        if (!saved) throw new Error('找不到已保存的出口结算。');
        return snapshot(saved);
      },
      listSettlements(saleId) {
        requireOwner();
        readSale(saleId);
        return [...versions.values()].filter((item) => item.saleId === saleId).map(snapshot);
      },
      listLatestSettlements() {
        requireOwner();
        const latest = new Map();
        for (const version of versions.values()) {
          if (version.version > (latest.get(version.saleId)?.version ?? 0)) latest.set(version.saleId, version);
        }
        return [...latest.values()].map(snapshot);
      },
    },
  };
}
