import { checkedDate, currencies, decimalUnits, safeLimit } from './money.mjs';
import { decodeAttachment } from './copy-business-data.mjs';

export function invalid(path, message) {
  throw Object.assign(new Error('备份中的 ' + path + ' ' + message + '。'), {
    userMessage: '备份未通过检查。' + message + '。',
  });
}

export function plainObject(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid(path, '应为对象');
  return value;
}

export function record(fields) {
  return (value, path) => {
    plainObject(value, path);
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) invalid(path + '.' + key, '是未知字段');
    }
    const entries = Object.entries(fields).flatMap(([key, read]) => {
      if (!Object.hasOwn(value, key) && read.optional) return [];
      return [[key, read(Object.hasOwn(value, key) ? value[key] : undefined, path + '.' + key)]];
    });
    return Object.fromEntries(entries);
  };
}

export function array(read) {
  return (value, path) => {
    if (!Array.isArray(value)) invalid(path, '应为列表');
    return Array.from(value, (item, i) => read(item, path + '[' + i + ']'));
  };
}

export function integer(min = 0) {
  return (value, path) => {
    if (!Number.isSafeInteger(value) || value < min) invalid(path, '应为有效整数');
    return value;
  };
}

export function oneOf(...choices) {
  return (value, path) => {
    if (!choices.includes(value)) invalid(path, '值无效');
    return value;
  };
}

function text(value, path) {
  if (typeof value !== 'string') invalid(path, '应为文本');
  return value;
}

function nonempty(value, path) {
  if (!text(value, path).trim()) invalid(path, '不能为空');
  return value;
}

const texts = (...keys) => Object.fromEntries(keys.map((key) => [key, text]));
const optional = (read) => Object.assign((value, path) => read(value, path), { optional: true });
const nullable = (read) => (value, path) => value === null ? null : read(value, path);
const bool = oneOf(false, true);
const count = integer(1);

function units(min = 0n) {
  return (value, path) => {
    if (typeof value !== 'string' || !/^(0|-?[1-9]\d{0,15})$/.test(value)) invalid(path, '金额或分币数据无效');
    const parsed = BigInt(value);
    if (parsed < min || parsed > safeLimit) invalid(path, '金额、分币或汇率超出范围');
    return parsed;
  };
}

function decimal({ places = 2, signed = false, positive = false } = {}) {
  return (value, path) => {
    if (!Number.isFinite(value) || (!signed && value < 0)) invalid(path, '金额、数量或汇率无效');
    try {
      decimalUnits(Math.abs(value), places, path, { allowZero: !positive });
    } catch {
      invalid(path, '金额、数量或汇率超出范围');
    }
    return value;
  };
}

function date(value, path) {
  try {
    if (typeof value === 'string' && checkedDate(value, path) === value) return value;
  } catch {
    // Report the exact path in the supplied archive.
  }
  invalid(path, '日期无效');
}

export function timestamp(value, path) {
  if (typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))) invalid(path, '时间无效');
  date(value.slice(0, 10), path);
  return value;
}

const fileFields = record({
  encoding: oneOf('base64'), name: nullable(text), type: text,
  lastModified: nullable(integer(Number.MIN_SAFE_INTEGER)), bytes: text,
});
const placeholder = record({ name: text, size: integer(), type: optional(text), lastModified: optional(integer()) });

function attachment(value, path) {
  plainObject(value, path);
  if (!Object.hasOwn(value, 'encoding')) return placeholder(value, path);
  const fields = fileFields(value, path);
  if ((fields.name === null) !== (fields.lastModified === null)) invalid(path, '附件名称或时间无效');
  let file;
  try {
    file = decodeAttachment(fields);
  } catch {
    invalid(path, '附件内容无法解码');
  }
  if (file.type !== fields.type) invalid(path, '附件 MIME 类型无效');
  return file;
}

const attachments = array(attachment);
const currency = oneOf(...currencies);
const role = oneOf('owner', 'employeeA', 'employeeB');
const status = oneOf('draft', 'pending', 'approved', 'rejected');
const amount = decimal();
const positiveAmount = decimal({ positive: true });
const signedAmount = decimal({ signed: true });
const rate = decimal({ places: 6, positive: true });
const cents = units();
const signedCents = units(-safeLimit);
const activeStatus = oneOf('active', 'reversed');
const fundKind = oneOf('receipt', 'payment');
const origin = oneOf('approved', 'exceptional');
const paymentType = oneOf('goods', 'direct', 'indirect');
const doc = { id: nonempty, number: nonempty, date, attachments, createdBy: role };
const approval = {
  status, rejectionReason: text, history: array(record({ status, reason: text, role, date: timestamp })),
};
const cash = { amountCents: units(1n), cnyCents: cents, currency, rateUnits: units(1n) };
const cashDoc = { ...doc, ...cash, createdAt: timestamp };
const voided = optional(oneOf(true));
const activity = record({ reason: text, role, date: timestamp });
const shipmentStatus = oneOf('active', 'voided');
const shipmentFields = {
  ...cash, number: nonempty, date, attachments, saleId: nonempty, customerId: nonempty, description: text,
  ...texts('invoiceNumber', 'origin', 'destination', 'country', 'transport', 'tradeTerm', 'paymentTerms', 'packaging', 'notes'),
};
const shipmentLine = record({
  id: nonempty, saleId: nonempty, mode: oneOf('amount', 'quantity'), itemId: optional(nonempty),
  itemName: optional(nonempty), contractUnits: optional(units(1n)), contractCents: optional(cents),
  priorUnits: optional(cents), priorCents: optional(cents),
  quantityUnits: optional(units(1n)), amountCents: cents, cnyCents: cents, migratedFrom: optional(oneOf(1, 2)),
});
const range = record({ start: cents, end: cents });
const slice = { ...cash, ranges: array(range), sourceId: nonempty, status: activeStatus, reversal: optional(activity) };
const allocation = record({
  ...slice, id: nonempty, kind: fundKind, saleId: text,
  customerId: optional(nonempty), splitFromId: optional(nonempty),
  type: optional(paymentType), purchaseId: optional(text), applicationId: optional(text),
  lineId: optional(text), payeeId: optional(text), history: array(activity),
});
const sourceType = oneOf('sale', 'shipment');
const sourceFields = {
  id: nonempty, type: sourceType, number: nonempty, currency, date, rate, amountCents: units(1n), version: optional(count),
};
const receivableSources = array(record(sourceFields));
const orderBasis = {
  id: nonempty, saleId: nonempty, sourceType,
  sources: array(record({ ...sourceFields, shipmentId: optional(nonempty), shipmentLineId: optional(nonempty) })),
};
const orderBases = array(record(orderBasis));
const draftAdjustments = array(record({ reason: nonempty, amountCents: signedCents }));

const adjustmentFields = {
  id: nonempty, operationId: nonempty, amountCents: signedCents, reason: nonempty, attachments,
  role: oneOf('owner'), date: timestamp, reversesAdjustmentId: optional(nonempty),
};
function createSchemas(version) {
  const v2 = version >= 2;
  const v3 = version >= 3;
  const v4 = version >= 4;
  const reviewedAmounts = record({ ...cash, amountCents: cents, adjustments: draftAdjustments,
    ...(v4 && { orders: optional(array(record({ id: nonempty, adjustments: draftAdjustments }))) }) });
  const target = v4 ? { receivableLineId: nonempty } : {};
  const receivableAdjustment = record({ ...adjustmentFields, ...target });
  const shipment = { ...shipmentFields, ...(v3 && { saleId: text, lines: array(shipmentLine) }) };
  const shipmentRevision = record({
    ...shipment, ...texts('vessel', 'voyage'), status: shipmentStatus, version: count, sourceVersion: count,
  });
  const shipmentEvent = record({ role, date: timestamp, reason: text, before: shipmentRevision, after: shipmentRevision });
  const snapshotFields = ['payeeAccountName', 'payeeAccount', 'payeeBank', 'paymentMethod'];
  const readSettlementSource = record({
    ...(v4 && { receivableLineId: optional(nonempty), shipmentLineIds: optional(array(nonempty)) }),
    ...(v2 && Object.fromEntries(snapshotFields.map((field) => [field, optional(text)]))),
    kind: oneOf('receipt', 'payment', 'tax', 'receivable', 'goods', 'authorization', 'direct', 'sale', 'notice', 'shipment', 'receivable-draft'),
    purchaseNumber: optional(nonempty), applicationNumber: optional(nonempty), overpaidAmount: optional(amount),
    bankReference: optional(text), taxNotes: optional(text), attachmentCount: optional(integer()),
    transactionAmount: optional(positiveAmount), partyName: optional(nonempty),
    ...Object.fromEntries([
      'sourceId', 'fundAllocationId', 'purchaseId', 'applicationId', 'lineId', 'collectionId', 'receivableId',
      'receivableNumber', 'number', 'purpose', 'reason', 'message',
    ].map((field) => [field, optional(text)])),
    date: optional(date), amount: optional(amount), cnyAmount: optional(amount),
    currency: optional(currency), rate: optional(rate), type: optional(paymentType), origin: optional(origin),
  });

  function settlementSource(value, path) {
    const row = readSettlementSource(value, path);
    if (v2 && snapshotFields.some((field) => Object.hasOwn(row, field)) &&
      (row.kind !== 'payment' || !row.partyName || !snapshotFields.every((field) => Object.hasOwn(row, field)))) {
      invalid(path, '结算中的付款快照不完整');
    }
    if (row.kind === 'notice') {
      nonempty(row.message, path + '.message');
      return row;
    }
    if (row.kind === 'shipment' || row.kind === 'receivable-draft') nonempty(row.message, path + '.message');
    nonempty(row.sourceId, path + '.sourceId');
    nonempty(row.number, path + '.number');
    if (row.kind !== 'sale' && (row.amount === undefined || row.cnyAmount === undefined || !row.currency)) {
      invalid(path, '缺少结算来源金额或币种');
    }
    if (['receipt', 'payment', 'tax'].includes(row.kind) && (!row.date || !row.rate)) {
      invalid(path, '缺少结算来源日期或历史汇率');
    }
    if (['receipt', 'payment'].includes(row.kind)) nonempty(row.fundAllocationId, path + '.fundAllocationId');
    // Keep the same optional properties as the live settlement API after JSON.
    if (row.kind === 'receipt') return { type: undefined, origin: undefined, purchaseId: undefined,
      applicationId: undefined, lineId: undefined, ...row };
    if (row.kind === 'goods' || row.kind === 'receivable') return { lineId: undefined, purpose: undefined, ...row };
    return row;
  }

  function settlementSchema(actual) {
    return record({
      ...(actual && { refundBasis: oneOf('actual') }),
      customerName: actual ? nonempty : optional(nonempty),
      id: nonempty, number: nonempty, date, saleId: nonempty, saleNumber: nonempty, sourceRevision: nonempty, version: count,
      savedBy: actual ? oneOf('owner') : role, savedAt: timestamp, extractedAt: optional(timestamp),
      sourceIds: array(nonempty), unresolved: array(settlementSource),
      options: record({
        scopeMode: actual ? oneOf('order', 'custom') : optional(oneOf('order', 'custom')),
        ...(!actual && { taxDivisor: rate, taxMultiplier: decimal({ places: 6 }), refundReview: optional(nonempty) }),
        includedUncollected: array(record({ fundAllocationId: nonempty, amount: positiveAmount, reason: nonempty })),
        adjustments: array(record({ amount: signedAmount, reason: nonempty, attachments })),
      }),
      receipts: amount, goodsPayments: amount, directExpenses: amount,
      ...(!actual && { taxBaseGoodsPayments: amount, theoreticalRefund: amount }),
      actualRefund: amount, adjustmentTotal: signedAmount, result: signedAmount,
      uncollectedReceipts: amount, uncollectedPayments: amount,
      formalSources: array(settlementSource), includedSources: array(settlementSource),
      uncollectedSources: array(settlementSource), taxSources: array(settlementSource), obligations: array(settlementSource),
    });
  }
  const historicalSettlement = settlementSchema(false);
  const actualSettlement = settlementSchema(true);

  const incomeIdentity = {
    identityVersion: optional(oneOf(1)), bankReference: optional(nonempty), submissionId: optional(nonempty),
    distinctTransaction: optional(record({ reason: nonempty, role, date: timestamp, relatedIncomeIds: array(nonempty) })),
  };

  const tableSchemas = {
    customers: record({
      id: nonempty, name: nonempty, type: oneOf('customer', 'supplier', 'forwarder', 'other'), createdBy: role,
      ...texts('code', 'shortName', 'contact', 'bank'),
      ...(v2 && texts('accountName', 'accountNumber', 'bankName')),
    }),
    sales: record({
      ...doc, ...approval, customerId: nonempty, currency, amount: positiveAmount, cnyCents: cents, rate,
      ...texts('customerContractNumber', 'paymentTerms', 'description', 'itemTotalReason'),
      advanceBasis: oneOf('percent', 'amount'), advanceRate: nullable(amount), advanceAmount: nullable(amount),
      items: array(record({ ...(v3 && { id: nonempty }), name: nonempty, quantity: rate, amount })), itemTotal: nullable(amount), itemTotalMismatch: bool,
    }),
    purchases: record({
      ...(v2 && { binding: optional(record({
        id: nonempty, role: oneOf('owner'), date: timestamp, saleId: nonempty,
        purchaseStatus: status, allocationIds: array(nonempty),
      })) }),
      ...doc, ...approval, ...cash, saleId: v2 ? text : nonempty, supplierId: nonempty, description: text,
      ...texts('contact', 'email', 'deliveryPlace', 'coordinator', 'notes'),
      deliveryDate: (value, path) => value === '' ? value : date(value, path), invoiceRequired: bool,
      depositBasis: oneOf('percent', 'amount'), depositRate: nullable(amount), depositAmount: nullable(amount),
      approvalException: optional(record({ reason: nonempty, approvedBy: role, approvedAt: timestamp, saleStatusAtApproval: status })),
    }),
    applications: record({
      ...(v2 && { ...texts('payeeName', 'payeeAccountName', 'paymentMethod'), nameMissingInV1: optional(oneOf(true)) }),
      ...doc, ...approval, payeeId: v2 ? text : nonempty, currency, rateUnits: units(1n), amountCents: units(1n),
      ...texts('purpose', 'payeeBank', 'payeeAccount', 'notes'),
      dueDate: (value, path) => value === '' ? value : date(value, path),
      lines: array(record({ id: nonempty, type: paymentType, saleId: text, purchaseId: text, amountCents: units(1n) })),
    }),
    payments: record({
      ...(v2 && { ...texts(...snapshotFields), methodMissingInV1: optional(oneOf(true)) }),
      ...cashDoc, voided, identityVersion: optional(oneOf(1)), number: text, reference: text, feeCents: cents, feeCnyCents: cents,
      ...texts('payeeId', 'account'), payeeName: nonempty, origin, allocations: array(allocation),
      reason: optional(text), notes: optional(text), applicationId: optional(nonempty),
      confirmedPayeeId: optional(nonempty), payeeConfirmation: optional(activity),
      bankReference: optional(text), submissionId: optional(nonempty), submissionAllocations: optional(nonempty),
      distinctTransaction: optional(record({ reason: nonempty, role, date: timestamp, relatedPaymentIds: array(nonempty) })),
    }),
    shipments: record({
      ...shipment, id: nonempty, createdBy: role, createdAt: timestamp,
      vessel: optional(text), voyage: optional(text), status: optional(shipmentStatus),
      version: optional(count), sourceVersion: optional(count), history: optional(array(shipmentEvent)),
    }),
    receivables: record({
      ...cashDoc, amountCents: cents, saleId: v4 ? text : nonempty,
      ...(v4 && { lines: array(record({
        ...orderBasis, sourceCents: units(1n), adjustments: draftAdjustments, adjustedCents: signedCents, amountCents: cents, cnyCents: cents,
      })) }), customerId: nonempty, sourceType, shipmentIds: array(nonempty),
      sources: receivableSources,
      sourceHistory: optional(array(record({
        role, date: timestamp, before: receivableSources, after: receivableSources,
        ...(v4 && { beforeLines: orderBases, afterLines: orderBases }),
        currencyReview: optional(record({ before: reviewedAmounts, after: reviewedAmounts })),
      }))),
      version: optional(count), postConfirmationAdjustments: optional(array(receivableAdjustment)),
      sourceCents: units(1n), adjustedCents: signedCents,
      adjustments: draftAdjustments,
      ...texts('invoiceNumber', 'settlementMethod', 'notes'),
      expectedReceiptDate: (value, path) => value === '' ? value : date(value, path),
      status: oneOf('draft', 'confirmed'), confirmedBy: optional(role), confirmedAt: optional(timestamp),
    }),
    receipts: record({
      ...cashDoc, voided, ...texts('customerId', 'reason', 'account'), payerName: nonempty, allocations: array(allocation),
      ...incomeIdentity, submissionAllocations: optional(nonempty),
      claim: optional(record({ customerId: nonempty, reason: text, role, date: timestamp })),
    }),
    collections: record({
      ...slice, ...target, id: nonempty, kind: fundKind, fundAllocationId: nonempty, receivableId: nonempty, saleId: nonempty,
      collectedBy: role, collectedAt: timestamp,
    }),
    taxReceipts: record({ ...cashDoc, voided, ...incomeIdentity, account: optional(text), currency: oneOf('CNY'), saleId: nonempty, notes: text }),
    settlements(value, path) {
      // Require an explicit discriminator. Losing legacy fields cannot
      // silently turn a damaged old settlement into an actual-only one.
      const actual = version >= 5 && Object.hasOwn(plainObject(value, path), 'refundBasis');
      return (actual ? actualSettlement : historicalSettlement)(value, path);
    },
    changes(value, path) {
      const { kind } = plainObject(value, path);
      oneOf('sales', 'purchases', 'applications', 'receivables', 'customers', 'receipts', 'payments', 'taxReceipts')(kind, path);
      return record({ id: nonempty, kind: oneOf(kind), role: oneOf('owner'), date: timestamp, reason: value.action === 'void' ? nonempty : text,
        action: oneOf('correct', 'void'), linksRetained: optional(oneOf(true)), before: tableSchemas[kind], collections: array(tableSchemas.collections),
      })(value, path);
    },
    orderRevisions: record({ id: nonempty, revision: count }),
  };
  return tableSchemas;
}

export const legacyTableSchemas = createSchemas(1);
export const v2TableSchemas = createSchemas(2);
export const v3TableSchemas = createSchemas(3);
export const v4TableSchemas = createSchemas(4);
export const tableSchemas = createSchemas(5);
