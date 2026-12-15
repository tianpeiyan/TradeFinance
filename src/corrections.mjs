import { clean, decimalUnits, requiredText, sumCents, toAmount, toCnyCents, withinRange } from './money.mjs';
import {
  active,
  activity,
  bankText,
  bankMatch,
  cashFields,
  cashNumber,
  feeFields,
  moneyFields,
  normalizeBankText,
} from './cash-values.mjs';
import { copyBusinessData, isBusinessAttachment } from './copy-business-data.mjs';
import { payeeBankDetails } from './payee.mjs';
import { purchaseDeposit } from './purchase-payment.mjs';

const funds = ['receipts', 'payments', 'taxReceipts'];
const documents = ['sales', 'purchases', 'applications', 'receivables'];
const values = (map) => [...map.values()];
const party = (record) => record.payeeId || record.confirmedPayeeId;

export function createCorrections(context, { cash, purchasing, saleFields, transact, simulate, current }) {
  const { tables, requireOwner, getRole, nextId, touchOrder, readSale } = context;
  const { changes, collections } = tables;
  const actual = purchasing.actualPayments;
  function remember(kind, row, reason, action = 'correct') {
    const id = nextId('change');
    const event = {
      id,
      kind,
      before: copyBusinessData(row),
      collections: [],
      action,
      ...activity(getRole, action === 'void' ? requiredText(reason, '请填写作废原因。') : clean(reason)),
    };
    changes.set(id, event);
    return event;
  }

  function history(id) {
    requireOwner();
    return copyBusinessData(values(changes).filter(({ before }) => before.id === id));
  }

  function trackParty(previous) {
    if (previous) remember('customers', previous, '编辑往来资料');
  }

  function deleteDraft(kind, id) {
    requireOwner();
    if (!documents.includes(kind) || tables[kind].get(id)?.status !== 'draft') {
      throw new Error('仅可删除无引用的草稿。已办理的单据请在详情更正，资金请从原流水处理。');
    }
    transact(() => {
      const row = tables[kind].get(id);
      tables[kind].delete(id);
      if (kind === 'sales') tables.orderRevisions.delete(id);
      else if (row.saleId) touchOrder(row.saleId);
      else for (const line of row.lines ?? []) if (line.saleId) touchOrder(line.saleId);
    }, '此草稿已有引用，请从订单的采购、出运与结汇或结算记录查看来源并更正。');
  }

  function correctDocument(kind, id, input) {
    requireOwner();
    if (!documents.includes(kind)) throw new Error('请选择可更正的单据。');
    transact(() => {
      const row = tables[kind].get(id);
      if (!row || row.status === 'draft') throw new Error('请从草稿编辑入口修改。');
      remember(kind, row, input.reason);
      row.number = cashNumber(
        input.number ?? row.number,
        values(tables[kind]).filter((d) => d.id !== id),
        '单据编号',
      );
      const files = [...row.attachments, ...(input.attachments ?? [])];
      if (!files.every(isBusinessAttachment)) throw new Error('请核对附件。');
      row.attachments = files;
      if (kind === 'sales') {
        Object.assign(
          row,
          saleFields(
            {
              ...row,
              amount: input.amount ?? row.amount,
              description: clean(input.notes ?? row.description),
              advanceBasis: input.advanceBasis ?? row.advanceBasis,
              advanceRate: input.advanceRate ?? row.advanceRate,
              advanceAmount: input.advanceAmount ?? row.advanceAmount,
            },
            id,
          ),
        );
      } else {
        row.notes = clean(input.notes ?? row.notes);
        if (kind === 'purchases') {
          const amount = input.amount ?? toAmount(row.amountCents);
          row.amountCents = decimalUnits(amount, 2, '采购合同金额');
          row.cnyCents = withinRange(toCnyCents(row.amountCents, row.rateUnits), '采购折算金额过大。');
          Object.assign(
            row,
            purchaseDeposit(amount, {
              depositBasis: input.depositBasis ?? row.depositBasis,
              depositRate: input.depositRate ?? row.depositRate,
              depositAmount: input.depositAmount ?? row.depositAmount,
            }),
          );
        }
        if (kind === 'receivables') row.version = (row.version ?? 1) + 1;
      }
      if (kind === 'sales' || kind === 'purchases') {
        withinRange(
          sumCents(
            values(tables[kind]).filter((d) => d.status === 'approved'),
            (d) => d.cnyCents,
          ),
          '合同合计超出范围。',
        );
      }
      for (const saleId of new Set(row.lines?.map((line) => line.saleId) ?? [row.saleId ?? id]))
        if (saleId) touchOrder(saleId);
    });
  }

  function paymentCandidates(id) {
    requireOwner();
    const app = purchasing.operations.getPaymentApplication(id);
    if (app.status !== 'approved') return [];
    const result = [];
    for (const record of actual.records()) {
      if ((party(record) && app.payeeId && party(record) !== app.payeeId) || record.currency !== app.currency) continue;
      for (const share of record.allocations.filter(active)) {
        if (share.applicationId) continue;
        for (const line of app.lines) {
          if (
            !line.remainingAmount ||
            (line.purchaseId && party(record) && tables.purchases.get(line.purchaseId).supplierId !== party(record)) ||
            share.type !== line.type ||
            share.saleId !== line.saleId ||
            (share.purchaseId && share.purchaseId !== line.purchaseId)
          )
            continue;
          if (toAmount(share.amountCents) > line.remainingAmount && cash.activeCollectionsFor(share.id).length)
            continue;
          result.push({
            id: record.id,
            shareId: share.id,
            lineId: line.id,
            date: record.date,
            account: record.account,
            number: record.number,
            payee: record.payeeName,
            currency: record.currency,
            principal: toAmount(record.amountCents),
            available: toAmount(share.amountCents),
            amount: Math.min(toAmount(share.amountCents), line.remainingAmount),
          });
        }
      }
    }
    return result;
  }

  function associatePayment(id, { shareId, lineId, amount }) {
    requireOwner();
    const match = paymentCandidates(id).find((row) => row.shareId === shareId && row.lineId === lineId);
    if (!match || decimalUnits(amount, 2, '关联金额') > decimalUnits(match.amount, 2, '可关联金额')) {
      throw new Error('请重新核对原付款及申请的可关联余额。');
    }
    const link = { applicationId: id, lineId, amount };
    const rest = decimalUnits(match.available, 2) - decimalUnits(amount, 2);
    if (!rest) return actual.mutations.linkPaymentAllocation(shareId, link);
    return actual.mutations.splitPaymentAllocation(shareId, {
      portions: [link, { amount: toAmount(rest) }],
    });
  }

  // Reuse the ordinary allocation and collection commands while the original
  // occupancy is released. No storage notification is made inside transact.
  function reassignPayment(row, items, reason) {
    const previous = row.applicationId;
    row.origin = 'exceptional';
    delete row.applicationId;
    for (const [index, item] of items.entries()) {
      const amount = decimalUnits(item.amount, 2, '分配金额');
      const app = item.applicationId ? purchasing.operations.getPaymentApplication(item.applicationId) : null;
      const line = app?.lines.find(l => l.id === item.lineId);
      actual.checkPaymentLink(row, item, index, app, line);
      let authorized = amount;
      if (app) {
        const capacity = decimalUnits(line.remainingAmount, 2, '批准余额', { allowZero: true });
        if (amount > capacity) authorized = capacity;
      }
      const parts = [];
      for (const [portion, approved] of [
        [authorized, true],
        [amount - authorized, false],
      ]) {
        if (!portion) continue;
        const shareId = actual.mutations.allocateExceptionalPayment(row.id, {
          ...item,
          payeeId: party(row),
          amount: toAmount(portion),
          reason,
          ...(!approved && { applicationId: '', lineId: '' }),
        });
        parts.push({ shareId, remaining: portion });
      }
      for (const target of item.collections ?? []) {
        let remaining = decimalUnits(target.amount, 2, '关联金额');
        for (const part of parts) {
          const used = remaining < part.remaining ? remaining : part.remaining;
          if (used)
            cash.mutations.confirmCollections([
              { fundAllocationId: part.shareId, receivableId: target.receivableId, receivableLineId: target.receivableLineId, amount: toAmount(used) },
            ]);
          remaining -= used;
          part.remaining -= used;
        }
        if (remaining) throw new Error('关联金额超过分配金额。');
      }
    }
    if (previous && sumCents(row.allocations, (a) => a.amountCents) !== row.amountCents) {
      throw new Error('请明确全部实付的归属，超出批准部分将单列待补手续。');
    }
    if (previous && row.allocations.every((a) => a.applicationId === previous)) {
      row.origin = 'approved';
      row.applicationId = previous;
      delete row.reason;
    }
  }

  // Corrections to dates, numbers, fees and bank details must not re-slice
  // allocations. This preserves original IDs, reversal history and FX cents.
  function sameLinks(kind, record, input) {
    if (!record.allocations) return false;
    if (kind === 'receipts' && input.customerId !== undefined && input.customerId !== record.customerId) return false;
    if (kind === 'payments' && input.payeeId !== undefined && input.payeeId !== (party(record) || '')) return false;
    if (input.allocations === undefined) return true;
    const live = record.allocations.filter(active);
    if (!Array.isArray(input.allocations) || live.length !== input.allocations.length) return false;
    const fields = ['saleId', 'type', 'purchaseId', 'applicationId', 'lineId'];
    return live.every((share, i) => {
      const edited = input.allocations[i];
      if (
        fields.some((key) => (share[key] || '') !== (edited[key] || '')) ||
        decimalUnits(edited.amount, 2, '分配金额') !== share.amountCents
      )
        return false;
      const applied = cash.activeCollectionsFor(share.id);
      const proposed = edited.collections ?? [];
      return (
        Array.isArray(proposed) &&
        applied.length === proposed.length &&
        applied.every(
          (link, j) =>
            link.receivableId === proposed[j].receivableId &&
            (link.receivableLineId === proposed[j].receivableLineId ||
              (proposed[j].receivableLineId === undefined && tables.receivables.get(link.receivableId).lines.length === 1)) &&
            link.amountCents === decimalUnits(proposed[j].amount, 2, kind === 'receipts' ? '核销金额' : '关联金额'),
        )
      );
    });
  }

  function revise(kind, id, input, voiding) {
    requireOwner();
    if (!funds.includes(kind)) throw new Error('请选择原资金流水。');
    return transact(() => {
      const row = tables[kind].get(id);
      if (!row || row.voided) throw new Error('流水不存在或已作废。');
      const reason = clean(input.reason);
      const event = remember(kind, row, reason, voiding ? 'void' : 'correct');
      const prior = event.before;
      const orders = (r) =>
        r.saleId
          ? [r.saleId]
          : r.allocations
              .filter(active)
              .map((a) => a.saleId)
              .filter(Boolean);
      const affected = new Set(orders(prior));
      function release() {
        event.collections = values(collections).filter((entry) => entry.sourceId === id);
        for (const c of event.collections) collections.delete(c.id);
        if (row.allocations) row.allocations = [];
      }
      if (voiding) {
        release();
        row.voided = true;
      } else {
        row.number = cashNumber(
          input.number ?? row.number,
          values(tables[kind]).filter((d) => d.id !== id),
          { receipts: '收款单号', taxReceipts: '退税单号', payments: '付款单号' }[kind],
          normalizeBankText,
        );
        const files = [...row.attachments, ...(input.attachments ?? [])];
        if (!files.every(isBusinessAttachment)) throw new Error('请核对附件。');
        Object.assign(
          row,
          cashFields({ ...moneyFields(row), date: row.date, ...input, attachments: files }, '金额', '资金日期'),
        );
        if (input.account !== undefined) row.account = bankText(input.account);
        if (input.bankReference !== undefined) {
          const ref = bankText(input.bankReference);
          if (ref || kind === 'payments') row.bankReference = ref;
          else delete row.bankReference;
        }
        if (kind === 'payments') {
          Object.assign(row, feeFields(input.fee ?? toAmount(row.feeCents), row.rateUnits));
          const id = clean(input.payeeId ?? party(row));
          const payee = tables.customers.get(id);
          if (id && !payee) throw new Error('请选择有效的收款方。');
          if (id !== (party(row) || '')) {
            row.payeeId = id;
            delete row.confirmedPayeeId;
            delete row.payeeConfirmation;
          }
          const changed = id !== (party(prior) || '');
          Object.assign(row, payeeBankDetails(input, changed ? payee || {} : prior));
          if (input.paymentMethod !== undefined && (row.paymentMethod || clean(input.paymentMethod))) {
            row.paymentMethod = requiredText(input.paymentMethod, '请填写付款方式。');
            delete row.methodMissingInV1;
          }
          if (changed || (input.payeeName !== undefined && (!id || input.payeeName))) {
            row.payeeName = payee?.name ?? requiredText(input.payeeName, '请填写收款方名称。');
          }
        } else if (kind === 'receipts') {
          const id = clean(input.customerId ?? row.customerId);
          const customer = tables.customers.get(id);
          if (id && customer?.type !== 'customer') throw new Error('请选择有效的客户。');
          if (id !== row.customerId) {
            row.customerId = id;
            delete row.claim;
          }
          if (!id && (prior.customerId || input.payerName !== undefined)) {
            row.payerName = requiredText(input.payerName, '请填写付款人名称。');
          } else if (id && (id !== prior.customerId || input.thirdPartyPayer !== undefined)) {
            row.payerName = clean(input.thirdPartyPayer) || customer.name;
          }
        }
        if (kind === 'taxReceipts') {
          if (row.currency !== 'CNY') throw new Error('请用人民币登记退税。');
          row.saleId = readSale(input.saleId ?? row.saleId).id;
          row.notes = clean(input.notes ?? row.notes);
        } else if (
          row.amountCents === prior.amountCents &&
          row.currency === prior.currency &&
          row.rateUnits === prior.rateUnits &&
          sameLinks(kind, prior, input)
        ) {
          // No retired share IDs. The prior facts refer to the same live links.
          prior.allocations = [];
          event.linksRetained = true;
        } else {
          release();
          const rows =
            input.allocations ??
            prior.allocations.filter(active).map((a) => ({
              ...a,
              amount: toAmount(a.amountCents),
              collections: event.collections
                .filter((c) => active(c) && c.fundAllocationId === a.id)
                .map((c) => ({ receivableId: c.receivableId, receivableLineId: c.receivableLineId, amount: toAmount(c.amountCents) })),
            }));
          if (!Array.isArray(rows)) throw new Error('请核对分配。');
          if (kind === 'receipts') {
            if (!row.customerId && rows.length) throw new Error('请先认领客户或解除原分配。');
            for (const item of rows) cash.mutations.allocateReceipt(id, { ...item, reason });
          } else {
            reassignPayment(row, rows, reason);
          }
        }
        for (const saleId of orders(row)) affected.add(saleId);
        const payment = kind === 'payments';
        const list = payment
          ? actual.records()
          : [...tables.receipts.values(), ...tables.taxReceipts.values()].filter((r) => !r.voided);
        if (bankMatch(prior, row) !== 'same') {
          const duplicate = list.find((other) => other.id !== row.id && bankMatch(row, other) === 'same');
          if (duplicate) throw new Error('该账户和银行流水号已登记在 ' + duplicate.number + '。请核对银行回单。');
        }
        withinRange(
          sumCents(list, (r) => r.cnyCents + (r.feeCnyCents ?? 0n)),
          '资金合计超出范围。',
        );
      }
      for (const saleId of affected) touchOrder(saleId);
      return id;
    });
  }
  function previewCorrection(kind, id, input, voiding) {
    const s = current();
    const snapshot = () => [
      ['公司净收支', 'CNY', s.getFinancials().netCash],
      ...s.listSales().map((x) => [x.number + ' 收支差额', 'CNY', s.getOrderFinancials(x.id).currentCashDifference]),
      ...s.listPaymentApplications().filter((x) => x.status === 'approved').map((x) => [x.number + ' 申请待付', x.currency, x.remainingAmount]),
      ...s.listPurchases().map((x) => [x.number + ' 已付货款', x.currency, x.paidAmount]),
      ...s
        .listReceivables()
        .filter((x) => x.status === 'confirmed')
        .map((x) => [x.number + ' 未核销', x.currency, s.getReceivableFinancials(x.id).outstandingAmount]),
    ];
    return simulate(() => {
      const prior = snapshot();
      revise(kind, id, input, voiding);
      const next = snapshot();
      return prior.flatMap(([label, currency, before], i) =>
        before === next[i][2] ? [] : [{ label, currency, before, after: next[i][2] }],
      );
    });
  }

  return {
    trackParty,
    operations: {
      paymentCandidates,
      previewCorrection,
      correctionHistory: history,
      listVoidedFunds() {
        requireOwner();
        return funds.flatMap((kind) =>
          values(tables[kind])
            .filter((row) => row.voided)
            .map((row) => ({ kind, id: row.id, number: row.number, date: row.date, ...moneyFields(row) })),
        );
      },
    },
    mutations: {
      correctDocument,
      deleteDraft,
      associatePayment,
      correctFund: (kind, id, input) => revise(kind, id, input, false),
      voidFund: (kind, id, input) => revise(kind, id, input, true),
    },
  };
}
