import { checkSaleCapacity } from './shipment-lines.mjs';
import { checkedDate, clean, decimalUnits, exchangeRate, rateScale, requiredText, roundRatio, safeLimit, sumCents, toAmount, toCnyCents, today } from './money.mjs';
import { createCorrections } from './corrections.mjs';
import { checkDemoLinks } from './demo-state-links.mjs';
import { createPurchasing } from './purchase-payment.mjs';
import { createShipping } from './shipment-receivables.mjs';
import { createCashLedger } from './cash-ledger.mjs';
import { createSettlements } from './cash-settlement.mjs';
import { dateRange } from './cash-values.mjs';
import { copyBusinessData } from './copy-business-data.mjs';
import { createDemoStorage } from './demo-storage.mjs';
import { prepareDemoState, encodeDemoState, tableNames } from './demo-state.mjs';
import { buildTeachingScenario, listTeachingScenarios, teachingSelection } from './teaching-scenarios.mjs';

export { currencies, today } from './money.mjs';

export const roles = Object.freeze({ owner: '老板', employeeA: '员工A', employeeB: '员工B' });
export const customerTypes = Object.freeze({ customer: '客户', supplier: '供应商', forwarder: '货代', other: '其他' });
export const saleStatuses = Object.freeze({ draft: '草稿', pending: '待审批', approved: '通过', rejected: '已驳回' });

export function advanceAgreement(contractAmount, { advanceBasis = 'percent', advanceRate, advanceAmount }) {
  if (!['percent', 'amount'].includes(advanceBasis)) throw new Error('请选择定金约定方式。');
  const byAmount = advanceBasis === 'amount';
  const value = clean(byAmount ? advanceAmount : advanceRate);
  if (!value) return { advanceBasis, advanceRate: null, advanceAmount: null };

  const contract = decimalUnits(contractAmount, 2, '合同金额');
  const units = decimalUnits(value, 2, byAmount ? '定金金额' : '定金比例', { allowZero: true });
  const hundredPercent = 10_000n;
  if (byAmount && units > contract) throw new Error('定金金额不能超过合同金额。');
  if (!byAmount && units > hundredPercent) throw new Error('定金比例不能超过 100%。');

  return {
    advanceBasis,
    advanceRate: toAmount(byAmount ? roundRatio(units * hundredPercent, contract) : units),
    advanceAmount: toAmount(byAmount ? units : roundRatio(contract * units, hundredPercent)),
  };
}

export function saleItemSummary(contractAmount, inputs) {
  let total = 0n;
  const items = [];
  for (const [index, input] of inputs.entries()) {
    const name = clean(input.name);
    const quantity = clean(input.quantity);
    const amount = clean(input.amount);
    if (!name && !quantity && !amount) continue;

    const row = '第 ' + (index + 1) + ' 行';
    requiredText(name, '请填写' + row + '商品名称。');
    const quantityUnits = decimalUnits(quantity, 6, row + '商品数量');
    const cents = decimalUnits(amount, 2, row + '商品金额', { allowZero: true });
    total += cents;
    items.push({ ...(input.id && { id: input.id }), name, quantity: Number(quantityUnits) / 1_000_000, amount: toAmount(cents) });
  }

  if (!items.length) return { items, itemTotal: null, itemTotalMismatch: false };
  if (total > safeLimit) throw new Error('商品明细合计超出可录入范围。');

  const contract = clean(contractAmount) ? decimalUnits(contractAmount, 2, '合同金额') : null;
  return { items, itemTotal: toAmount(total), itemTotalMismatch: contract !== null && total !== contract };
}

function saleSnapshot({ cnyCents, ...sale }) {
  return {
    ...sale,
    cnyAmount: toAmount(cnyCents),
    attachments: [...sale.attachments],
    items: sale.items.map((item) => ({ ...item })),
    history: sale.history.map((entry) => ({ ...entry })),
  };
}

export function createSession({ storage, onSaveStatus } = {}) {
  return createBusinessSession({ storage, onSaveStatus }).session;
}

function createBusinessSession({ storage, onSaveStatus, firstId = 1 }) {
  let currentRole = 'owner';
  let nextId = firstId;
  let scenario = null;
  const tables = Object.fromEntries(tableNames.map((name) => [name, new Map()]));
  const { customers, sales, orderRevisions } = tables;
  function touchOrder(id) {
    if (id) orderRevisions.set(id, (orderRevisions.get(id) ?? 0) + 1);
  }

  const isOwner = () => currentRole === 'owner';
  const canReadSale = (sale) => isOwner() || sale.createdBy === currentRole;
  const canEditSale = (sale) => sale.createdBy === currentRole && ['draft', 'rejected'].includes(sale.status);
  const canEditCustomer = (customer) => isOwner() || customer.createdBy === currentRole;
  const approvedTotal = () => [...sales.values()].reduce((total, sale) =>
    sale.status === 'approved' ? total + sale.cnyCents : total, 0n);

  function requireOwner() {
    if (!isOwner()) throw new Error('此操作仅对老板开放。');
  }

  function readSale(id) {
    const sale = sales.get(id);
    if (!sale || !canReadSale(sale)) throw new Error('找不到有权查看的销售订单。');
    return sale;
  }

  function customerSnapshot(customer) {
    return {
      ...customer,
      ...(!canEditCustomer(customer) && { bank: '', accountName: '', accountNumber: '', bankName: '' }),
      editable: canEditCustomer(customer),
    };
  }

  function saveCustomer(input, id) {
    const previous = id ? customers.get(id) : undefined;
    if (id && (!previous || !canEditCustomer(previous))) throw new Error('无权编辑该往来单位资料。');

    const name = requiredText(input.name, '请填写单位名称。');
    const type = input.type ?? 'customer';
    if (!Object.hasOwn(customerTypes, type)) throw new Error('请选择往来类型。');
    if (previous?.type === 'customer' && type !== 'customer' &&
      [...sales.values()].some((sale) => sale.customerId === id)) {
      throw new Error('已有销售订单引用该客户，无法更改类型。');
    }

    if (previous && type !== previous.type && (purchasing.usesParty(id) || cash.usesReceiptParty(id))) {
      throw new Error('已有采购、付款或收款记录引用该往来单位，无法更改类型。');
    }

    const code = clean(input.code);
    if (code && [...customers.values()].some((customer) =>
      customer.id !== id && customer.code.toUpperCase() === code.toUpperCase())) {
      throw new Error(type === 'supplier' ? '供应商代码已存在，请核对往来资料。' : '单位代码已存在。');
    }

    const customerId = id ?? 'customer-' + nextId++;
    if (isOwner()) corrections.trackParty(previous);
    customers.set(customerId, {
      id: customerId, name, code, type, shortName: clean(input.shortName),
      contact: clean(input.contact), bank: clean(input.bank ?? previous?.bank),
      accountName: clean(input.accountName ?? previous?.accountName),
      accountNumber: clean(input.accountNumber ?? previous?.accountNumber),
      bankName: clean(input.bankName ?? previous?.bankName),
      createdBy: previous?.createdBy ?? currentRole,
    });
    return customerId;
  }

  function saleFields(input, id) {
    if (customers.get(input.customerId)?.type !== 'customer') throw new Error('请选择可引用的客户。');
    if (id && sales.get(id).customerId !== input.customerId) {
      cash.checkSaleCustomerChange(id);
      shipping.checkSaleCustomerChange(id);
    }
    const number = requiredText(input.number, '请填写订单号。');
    if ([...sales.values()].some((sale) => sale.id !== id && sale.number.toUpperCase() === number.toUpperCase())) {
      throw new Error('订单号已存在。');
    }

    const currency = input.currency ?? 'CNY';
    const cents = decimalUnits(input.amount, 2, '合同金额');
    const rateUnits = exchangeRate(currency, input.rate);
    const cnyCents = toCnyCents(cents, rateUnits);
    if (cnyCents > safeLimit) throw new Error('折算金额超出可录入范围。');
    const date = checkedDate(input.date || today(), '合同日期');

    const agreement = advanceAgreement(input.amount, input);
    const summary = saleItemSummary(input.amount, input.items ?? []);
    const previous = sales.get(id);
    const available = new Set(previous?.items.map(item => item.id));
    for (const [index, item] of summary.items.entries()) {
      if (item.id && !available.delete(item.id)) throw new Error('商品明细不属于本订单或已重复。');
      item.id ??= (id ?? 'sale-' + nextId) + ':item:' + ((orderRevisions.get(id) ?? 0) + 1) + ':' + (index + 1);
    }
    if (previous) checkSaleCapacity(previous, { currency, amount: toAmount(cents), ...summary }, tables.shipments);
    return {
      customerId: input.customerId, number, currency, date,
      customerContractNumber: clean(input.customerContractNumber),
      amount: toAmount(cents), rate: Number(rateUnits) / Number(rateScale), cnyCents,
      paymentTerms: clean(input.paymentTerms), description: clean(input.description),
      attachments: Array.from(input.attachments ?? []),
      ...agreement,
      ...summary,
      itemTotalReason: summary.itemTotalMismatch ? clean(input.itemTotalReason) : '',
    };
  }

  function transition(sale, status, reason = '') {
    const entry = { status, role: currentRole, date: new Date().toISOString(), reason };
    sale.status = status;
    sale.rejectionReason = reason;
    sale.history.push(entry);
    return entry;
  }

  function saveSale(input, id, submit) {
    const previous = id ? readSale(id) : undefined;
    if (previous && !canEditSale(previous)) throw new Error('仅申请人可以编辑草稿或已驳回订单。');

    const fields = saleFields(input, id);
    const saleId = id ?? 'sale-' + nextId++;
    const sale = {
      ...fields, id: saleId,
      createdBy: previous?.createdBy ?? currentRole,
      status: previous?.status ?? 'draft',
      rejectionReason: previous?.rejectionReason ?? '',
      history: previous?.history ?? [],
    };
    if (submit) transition(sale, 'pending');
    sales.set(saleId, sale);
    touchOrder(saleId);
    return saleId;
  }

  function reviewSale(id, status, reason) {
    requireOwner();
    const sale = readSale(id);
    if (sale.status !== 'pending') throw new Error('只有待审批订单可以处理。');
    if (status === 'approved' && approvedTotal() + sale.cnyCents > safeLimit) {
      throw new Error('有效合同总额超出可统计范围。');
    }
    transition(sale, status, reason);
    touchOrder(id);
  }

  const documentContext = {
    tables, getRole: () => currentRole, getCustomer: (id) => customers.get(id), requireOwner, readSale, touchOrder,
    nextId: (prefix) => prefix + '-' + nextId++,
  };
  const purchasing = createPurchasing({ ...documentContext, transition,
    payeeDetails: (id) => customers.has(id) && customerSnapshot(customers.get(id)),
  });
  const shipping = createShipping({ ...documentContext, nextShipmentId: () => 'shipment-' + nextId });
  const cash = createCashLedger(documentContext, purchasing.actualPayments, shipping);
  const sourceRevision = (saleId) => saleId + ':' + (orderRevisions.get(saleId) ?? 0);
  const settlements = createSettlements({ ...documentContext, sourceRevision }, cash, purchasing, shipping);

  function obligations(saleId) {
    const documents = purchasing.orderObligations(saleId);
    return {
      payableGoods: toAmount(purchasing.approvedPurchases(saleId)),
      unpaidGoods: toAmount(sumCents(documents.filter((item) => item.kind === 'goods'), (item) => item.cnyCents)),
      overpaidGoods: toAmount(sumCents(documents.filter((item) => item.kind === 'goods'), (item) => item.excessCny)),
      pendingGoodsPayments: toAmount(sumCents(documents.filter((item) => item.kind === 'authorization'), (item) => item.cnyCents)),
      pendingDirectPayments: toAmount(sumCents(documents.filter((item) => item.kind === 'direct'), (item) => item.cnyCents)),
      outstandingReceivablesCny: toAmount(sumCents(cash.outstandingReceivables(saleId), (item) => item.cnyCents)),
    };
  }

  function capture() {
    return copyBusinessData({ nextId, scenario, tables });
  }

  function replace(candidate) {
    // Keep the Maps held by the business modules and the session used by the UI.
    for (const name of tableNames) {
      tables[name].clear();
      for (const [id, row] of candidate.tables[name]) tables[name].set(id, row);
    }
    nextId = Math.max(nextId, candidate.nextId);
    scenario = candidate.scenario;
  }

  const exportArchive = () => encodeDemoState(capture());
  const persistence = storage && createDemoStorage({
    storage, onStatus: onSaveStatus, exportArchive,
    prepare: prepareDemoState, replace,
  });

  function simulate(change) {
    requireOwner();
    const original = capture();
    try { return change(); }
    finally { replace(original); nextId = original.nextId; }
  }

  function transact(change, dependencyMessage) {
    const original = capture();
    try {
      const result = change();
      checkDemoLinks({ ...tables, orderRevisions: new Map([...orderRevisions].map(([id, revision]) => [id, { id, revision }])) }, nextId);
      return result;
    } catch (cause) {
      replace(original);
      nextId = original.nextId;
      if (dependencyMessage) throw new Error(dependencyMessage, { cause });
      throw cause;
    }
  }
  function bindPurchaseToSale(id, saleId) {
    const bind = () => transact(() => purchasing.bindPurchaseToSale(id, saleId));
    if (!persistence) return bind();
    if (persistence.status.phase === 'recovery-failed') throw new Error('请先恢复本地备份，再关联销售订单。');
    const revision = persistence.revision;
    const candidate = simulate(() => bind() && capture());
    if (!candidate) return false;
    return encodeDemoState(candidate).then((archive) => {
      requireOwner();
      if (revision !== persistence.revision) {
        if (tables.purchases.get(id)?.saleId === saleId) return false;
        throw new Error('业务资料已变化，请重新核对采购和销售订单。');
      }
      persistence.install(prepareDemoState(archive));
      return true;
    });
  }

  const corrections = createCorrections(documentContext, { cash, purchasing, saleFields, transact, simulate, current: () => session });
  const mutations = {
    ...corrections.mutations,
    ...purchasing.mutations,
    ...shipping.mutations,
    ...purchasing.actualPayments.mutations,
    ...cash.mutations,
    ...settlements.mutations,
    allocatePaymentToReceivable(id, input, target) {
      return transact(() => {
        const fundAllocationId = purchasing.actualPayments.mutations.allocateExceptionalPayment(id, input);
        return cash.mutations.confirmCollections([{ ...target, fundAllocationId, amount: input.amount }])[0];
      });
    },
    createCustomer: (input) => saveCustomer(input),
    updateCustomer: (id, input) => saveCustomer(input, id),
    createSale: (input, { submit = false } = {}) => saveSale(input, undefined, submit),
    updateSale: (id, input, { submit = false } = {}) => saveSale(input, id, submit),
    submitSale(id) {
      const sale = readSale(id);
      if (!canEditSale(sale)) throw new Error('仅申请人可以提交草稿或已驳回订单。');
      transition(sale, 'pending');
      touchOrder(id);
    },
    approveSale: (id) => reviewSale(id, 'approved'),
    rejectSale(id, reason) {
      requireOwner();
      reviewSale(id, 'rejected', requiredText(reason, '请填写驳回原因。'));
    },
  };

  const session = {
    bindPurchaseToSale,
    ...corrections.operations,
    ...purchasing.operations,
    ...shipping.operations,
    ...cash.operations,
    ...settlements.operations,
    ...Object.fromEntries(Object.entries(mutations).map(([name, mutate]) => [name, (...args) => {
      const result = mutate(...args);
      persistence?.schedule();
      return result;
    }])),
    get role() { return currentRole; },
    setRole(role) {
      if (!Object.hasOwn(roles, role)) throw new Error('未知身份。');
      currentRole = role;
    },
    getSettlementSourceRevision(id) {
      requireOwner();
      readSale(id);
      return sourceRevision(id);
    },
    listCustomers: () => [...customers.values()].map(customerSnapshot),
    getSale(id) {
      const sale = readSale(id);
      return { ...saleSnapshot(sale), editable: canEditSale(sale), reviewable: isOwner() && sale.status === 'pending' };
    },
    listSales: () => [...sales.values()].filter(canReadSale).map(saleSnapshot),
    pendingApprovals() {
      requireOwner();
      return [...sales.values()].filter((sale) => sale.status === 'pending').map(saleSnapshot);
    },
    getFinancials(filters) {
      requireOwner();
      return {
        effectiveContractAmount: toAmount(approvedTotal()), ...shipping.financials(),
        ...cash.companyFinancials(dateRange(filters)), ...obligations(),
      };
    },
    listOrderCashSummaries() {
      requireOwner();
      const amounts = cash.orderCashSummaries();
      return new Map([...sales.values()].map((sale) => {
        const { receipts = 0n, goods = 0n, direct = 0n, refunds = 0n } = amounts.get(sale.id) ?? {};
        return [sale.id, {
          effectiveContractAmount: sale.status === 'approved' ? toAmount(sale.cnyCents) : 0,
          actualReceipts: toAmount(receipts),
          actualPayments: toAmount(goods + direct),
          currentCashDifference: toAmount(receipts + refunds - goods - direct),
        }];
      }));
    },
    getOrderFinancials(id) {
      requireOwner();
      const sale = readSale(id);
      const order = cash.orderSources(id);
      return {
        effectiveContractAmount: sale.status === 'approved' ? toAmount(sale.cnyCents) : 0,
        ...shipping.financials(id), ...obligations(id),
        actualReceipts: toAmount(order.receipts), actualTaxReceipts: toAmount(order.refunds),
        actualGoodsPayments: toAmount(order.goods), actualDirectExpenses: toAmount(order.direct),
        actualPayments: toAmount(order.goods + order.direct),
        formalReceipts: toAmount(order.formalReceipts), formalPayments: toAmount(order.formalPayments),
        uncollectedReceipts: toAmount(order.uncollectedReceipts), uncollectedPayments: toAmount(order.uncollectedPayments),
        currentCashDifference: toAmount(order.receipts + order.refunds - order.goods - order.direct),
      };
    },
    reset() {
      for (const table of Object.values(tables)) table.clear();
      scenario = null;
      currentRole = 'owner';
      // Keep IDs unique within the page so a bookmarked order cannot open a replacement after reset.
      persistence?.schedule({ recovery: true });
    },
    get demoSaveStatus() { return persistence?.status; },
    getOriginalDemoBackup() {
      requireOwner();
      return persistence?.originalBackup ?? null;
    },
    getRejectedDemoBackup() {
      requireOwner();
      return persistence?.rejectedBackup ?? null;
    },
    retryDemoSave() { persistence?.schedule(); },
    getTeachingStage() { return scenario && { ...scenario }; },
    listTeachingScenarios,
    async exportDemoState() {
      requireOwner();
      return exportArchive();
    },
    async importDemoState(archive, raw) {
      requireOwner();
      const prepared = prepareDemoState(archive);
      if (persistence) {
        const state = { ...prepared.archive.state, nextId: Math.max(nextId, prepared.candidate.nextId) };
        prepared.archive = { ...prepared.archive, state };
        persistence.install(prepared, raw ?? JSON.stringify(archive));
      } else replace(prepared.candidate);
      return { restored: true, scenario: session.getTeachingStage() };
    },
    async loadTeachingScenario(selection) {
      requireOwner();
      if (persistence?.status.phase === 'recovery-failed') {
        throw new Error('请先导入有效备份或重置演示，再载入样例。');
      }
      const selected = teachingSelection(selection);
      const fresh = createBusinessSession({ firstId: nextId });
      const manifest = buildTeachingScenario(fresh.session, selected);
      replace({ ...fresh.capture(), scenario: selected });
      persistence?.schedule();
      return { ...selected, ...manifest };
    },
  };
  return { session, capture };
}
