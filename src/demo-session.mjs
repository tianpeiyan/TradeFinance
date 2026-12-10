export const roles = Object.freeze({ owner: '老板', employeeA: '员工A', employeeB: '员工B' });
export const customerTypes = Object.freeze({ customer: '客户', supplier: '供应商', forwarder: '货代', other: '其他' });
export const currencies = Object.freeze(['CNY', 'USD', 'EUR', 'HKD', 'GBP']);
export const saleStatuses = Object.freeze({ draft: '草稿', pending: '待审批', approved: '通过', rejected: '已驳回' });

const rateScale = 1_000_000n;
// Preserve the smallest accepted decimal unit when converting the stored amount for display.
const safeLimit = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 2));
const todayFormat = new Intl.DateTimeFormat('sv-SE');

export const today = () => todayFormat.format(new Date());
const clean = (value) => String(value ?? '').trim();

function requiredText(value, message) {
  const result = clean(value);
  if (!result) throw new Error(message);
  return result;
}

function decimalUnits(value, decimals, label, { allowZero = false } = {}) {
  const input = clean(value);
  if (!input) throw new Error('请填写' + label + '。');
  const parts = /^(\d*)(?:\.(\d+))?$/.exec(input);
  if (!parts || (parts[2]?.length ?? 0) > decimals) {
    throw new Error(label + (allowZero ? '必须为非负数' : '必须大于 0') + '，最多 ' + decimals + ' 位小数。');
  }
  const units = BigInt(parts[1] + (parts[2] ?? '').padEnd(decimals, '0'));
  if ((!allowZero && units === 0n) || units > safeLimit) throw new Error(label + '超出可录入范围。');
  return units;
}

const toAmount = (cents) => Number(cents) / 100;
const roundRatio = (numerator, denominator) => (numerator + denominator / 2n) / denominator;
const financials = (cents) => ({
  effectiveContractAmount: toAmount(cents),
  actualReceipts: 0,
  actualPayments: 0,
});

export function advanceAgreement(contractAmount, { advanceBasis = 'percent', advanceRate, advanceAmount }) {
  if (!['percent', 'amount'].includes(advanceBasis)) throw new Error('请选择预收款约定方式。');
  const byAmount = advanceBasis === 'amount';
  const value = clean(byAmount ? advanceAmount : advanceRate);
  if (!value) return { advanceBasis, advanceRate: null, advanceAmount: null };

  const contract = decimalUnits(contractAmount, 2, '合同金额');
  const units = decimalUnits(value, 2, byAmount ? '预收款金额' : '预收款比例', { allowZero: true });
  const hundredPercent = 10_000n;
  if (byAmount && units > contract) throw new Error('预收款金额不能超过合同金额。');
  if (!byAmount && units > hundredPercent) throw new Error('预收款比例不能超过 100%。');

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
    items.push({ name, quantity: Number(quantityUnits) / 1_000_000, amount: toAmount(cents) });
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

export function createSession() {
  let currentRole = 'owner';
  let nextId = 1;
  const customers = new Map();
  const sales = new Map();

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
      bank: canEditCustomer(customer) ? customer.bank : '',
      editable: canEditCustomer(customer),
    };
  }

  function saveCustomer(input, id) {
    const previous = id ? customers.get(id) : undefined;
    if (id && (!previous || !canEditCustomer(previous))) throw new Error('无权编辑该客户资料。');

    const name = requiredText(input.name, '请填写客户名称。');
    const type = input.type ?? 'customer';
    if (!Object.hasOwn(customerTypes, type)) throw new Error('请选择客户类型。');
    if (previous?.type === 'customer' && type !== 'customer' &&
      [...sales.values()].some((sale) => sale.customerId === id)) {
      throw new Error('已有销售订单引用该客户，无法更改类型。');
    }

    const code = clean(input.code);
    if (code && [...customers.values()].some((customer) =>
      customer.id !== id && customer.code.toUpperCase() === code.toUpperCase())) {
      throw new Error('客户代码已存在。');
    }

    const customerId = id ?? 'customer-' + nextId++;
    customers.set(customerId, {
      id: customerId, name, code, type, shortName: clean(input.shortName),
      contact: clean(input.contact), bank: clean(input.bank),
      createdBy: previous?.createdBy ?? currentRole,
    });
    return customerId;
  }

  function saleFields(input, id) {
    if (customers.get(input.customerId)?.type !== 'customer') throw new Error('请选择可引用的客户。');
    const number = requiredText(input.number, '请填写合同编号。');
    if ([...sales.values()].some((sale) => sale.id !== id && sale.number.toUpperCase() === number.toUpperCase())) {
      throw new Error('合同编号已存在。');
    }

    const currency = input.currency ?? 'CNY';
    if (!currencies.includes(currency)) throw new Error('请选择支持的币种。');
    const cents = decimalUnits(input.amount, 2, '合同金额');
    const rateUnits = decimalUnits(input.rate ?? (currency === 'CNY' ? 1 : ''), 6, '人民币汇率');
    if (currency === 'CNY' && rateUnits !== rateScale) throw new Error('人民币合同的汇率应为 1。');

    // Round the converted amount to the nearest fen before totaling approved contracts.
    const cnyCents = roundRatio(cents * rateUnits, rateScale);
    if (cnyCents > safeLimit) throw new Error('折算金额超出可录入范围。');

    const date = input.date || today();
    const timestamp = Date.parse(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0, 10) !== date) {
      throw new Error('请填写有效的合同日期。');
    }

    const agreement = advanceAgreement(input.amount, input);
    const summary = saleItemSummary(input.amount, input.items ?? []);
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
    sale.status = status;
    sale.rejectionReason = reason;
    sale.history.push({ status, role: currentRole, date: new Date().toISOString(), reason });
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
  }

  return {
    get role() { return currentRole; },
    setRole(role) {
      if (!Object.hasOwn(roles, role)) throw new Error('未知身份。');
      currentRole = role;
    },
    createCustomer: (input) => saveCustomer(input),
    updateCustomer: (id, input) => saveCustomer(input, id),
    listCustomers: () => [...customers.values()].map(customerSnapshot),
    createSale: (input, { submit = false } = {}) => saveSale(input, undefined, submit),
    updateSale: (id, input, { submit = false } = {}) => saveSale(input, id, submit),
    submitSale(id) {
      const sale = readSale(id);
      if (!canEditSale(sale)) throw new Error('仅申请人可以提交草稿或已驳回订单。');
      transition(sale, 'pending');
    },
    approveSale: (id) => reviewSale(id, 'approved'),
    rejectSale(id, reason) {
      requireOwner();
      reviewSale(id, 'rejected', requiredText(reason, '请填写驳回原因。'));
    },
    getSale(id) {
      const sale = readSale(id);
      return { ...saleSnapshot(sale), editable: canEditSale(sale), reviewable: isOwner() && sale.status === 'pending' };
    },
    listSales: () => [...sales.values()].filter(canReadSale).map(saleSnapshot),
    pendingApprovals() {
      requireOwner();
      return [...sales.values()].filter((sale) => sale.status === 'pending').map(saleSnapshot);
    },
    getFinancials() {
      requireOwner();
      return financials(approvedTotal());
    },
    getOrderFinancials(id) {
      requireOwner();
      const sale = readSale(id);
      return financials(sale.status === 'approved' ? sale.cnyCents : 0n);
    },
    reset() {
      customers.clear();
      sales.clear();
      currentRole = 'owner';
      // Keep IDs unique within the page so a bookmarked order cannot open a replacement after reset.
    },
  };
}
