import { sumCents, toAmount, today } from './money.mjs';
import { active, cashBalance } from './cash-values.mjs';

// All reads are live. A water slip that still needs a customer is only a clue,
// even if somebody has provisionally selected an order for it.
export function createFinanceTasks({ tables, requireOwner, readSale, shipping, receivableBalance,
  fundAllocations, sourceLine, activeCollectionsFor, getCollectionCandidates }) {
  function pendingShares(saleId) {
    return fundAllocations().filter((share) => active(share) && share.saleId && (!saleId || share.saleId === saleId))
      .flatMap((share) => {
        const balance = cashBalance(share, activeCollectionsFor(share.id));
        if (!balance.amountCents) return [];
        const unclaimed = share.kind === 'receipt' && !tables.receipts.get(share.sourceId).customerId;
        return [{ share, balance, unclaimed }];
      });
  }

  function getOrderReceivableBalances(saleId) {
    requireOwner();
    readSale(saleId);
    const groups = new Map();
    function group(currency) {
      if (!groups.has(currency)) groups.set(currency, { currency, docs: [], shares: [] });
      return groups.get(currency);
    }
    for (const doc of shipping.confirmedReceivables(saleId)) {
      group(doc.currency).docs.push({ doc, ...receivableBalance(doc) });
    }
    for (const item of pendingShares(saleId)) {
      if (item.share.kind === 'receipt') group(item.share.currency).shares.push(item);
    }
    return [...groups.values()].map(({ currency, docs, shares }) => ({
      currency,
      receivableAmount: toAmount(sumCents(docs, (row) => row.amountCents)),
      receivedAmount: toAmount(sumCents(docs, (row) => row.received)),
      outstandingAmount: toAmount(sumCents(docs, (row) => row.outstanding)),
      uncollectedAmount: toAmount(sumCents(shares, (row) => row.unclaimed ? 0n : row.balance.amountCents)),
      receivables: docs.map(({ doc }) => ({ id: doc.id, number: doc.number })),
      receipts: shares.map(({ share, balance, unclaimed }) => ({ ...sourceLine(share, balance), unclaimed })),
    }));
  }

  function listFinanceTasks() {
    requireOwner();
    const businessDate = today();
    const unassigned = [];
    for (const record of [...tables.receipts.values(), ...tables.payments.values()]) {
      if (record.voided) continue;
      const receipt = tables.receipts.has(record.id);
      const claim = receipt && !record.customerId;
      const remaining = cashBalance(record, record.allocations.filter(active)).amountCents;
      if (!claim && !remaining) continue;
      unassigned.push({
        kind: receipt ? 'receipt' : 'payment', sourceId: record.id, status: claim ? 'claim' : 'allocate',
        number: record.number || record.id, currency: record.currency,
        party: receipt ? record.payerName : record.payeeName, customerId: record.customerId,
        amount: toAmount(record.amountCents), unallocatedAmount: toAmount(remaining),
      });
    }

    // Index by portion, not by target. The same money can be offered to
    // several confirmed documents but belongs in the queue only once.
    // Payment-to-settlement links are optional. The workbench only needs
    // receipts with a confirmed target or an actual discrepancy to resolve.
    const pending = pendingShares().filter(({ share, unclaimed }) => share.kind === 'receipt' && !unclaimed);
    const byShare = new Map(pending.map(({ share, balance }) => [share.id, {
      ...sourceLine(share, balance), saleId: share.saleId, targets: [], status: 'waiting',
      guidance: '', partial: balance.amountCents < share.amountCents,
    }]));
    const affected = new Set(pending.map(({ share }) => share.saleId));
    const receivables = [];
    for (const doc of shipping.confirmedReceivables()) {
      const { id, number, saleId, customerId, currency, expectedReceiptDate } = doc;
      const outstandingAmount = toAmount(receivableBalance(doc).outstanding);
      const candidates = affected.has(saleId) ? getCollectionCandidates(id, doc.receivableLineId) : [];
      let hasReceipt = false;
      for (const candidate of candidates) {
        const task = byShare.get(candidate.fundAllocationId);
        if (!task) continue;
        if (candidate.eligible) {
          hasReceipt = true;
          task.targets.push({ id, receivableLineId: doc.receivableLineId, number, currency, outstandingAmount });
          task.status = 'eligible';
          task.guidance = '';
        } else if (!task.targets.length && (task.status === 'waiting' || currency === task.currency)) {
          task.status = currency === task.currency ? 'surplus' : 'currency';
          task.guidance = candidate.guidance;
        }
      }
      if (outstandingAmount > 0) receivables.push({
        id, receivableLineId: doc.receivableLineId, number, saleId, customerId, currency, outstandingAmount, hasReceipt, expectedReceiptDate,
        dueStatus: !expectedReceiptDate ? 'unset' : expectedReceiptDate < businessDate ? 'overdue'
          : expectedReceiptDate === businessDate ? 'today' : 'upcoming',
      });
    }
    receivables.sort((a, b) => (a.expectedReceiptDate || '9999').localeCompare(b.expectedReceiptDate || '9999'));
    return { businessDate, receivables, unassigned, collections: [...byShare.values()].filter(task => task.status !== 'waiting') };
  }

  return { listFinanceTasks, getOrderReceivableBalances };
}
