import {
  buildShipmentLines, publicLines, saleLines, sameLines, shipmentProgress, shipmentSales, shipmentShare,
} from './shipment-lines.mjs';
import {
  checkedDate, clean, decimalUnits, exchangeRate, rateScale, requiredText,
  sumCents, toAmount, toCnyCents, today, withinRange,
} from './money.mjs';
import { copyBusinessData, isBusinessAttachment } from './copy-business-data.mjs';
import {
  createReceivableAdjustments, effectiveReceivableAmounts, receivableAdjustmentSnapshot,
} from './receivable-adjustments.mjs';

export const receivableStatuses = Object.freeze({ draft: '草稿', confirmed: '已确认' });
export const shipmentStatuses = Object.freeze({ active: '有效', voided: '已作废' });
export const sourceTypes = Object.freeze({ sale: '销售订单', shipment: '出运单' });
const rateNumber = (units) => Number(units) / Number(rateScale);
const shipmentKeys = ['saleId', 'customerId', 'number', 'currency', 'rateUnits', 'amountCents', 'date'];
const shipmentTextFields = ['invoiceNumber', 'origin', 'destination', 'country', 'transport', 'tradeTerm',
  'paymentTerms', 'packaging', 'notes', 'vessel', 'voyage'];
const shipmentDefaults = { vessel: '', voyage: '', status: 'active', version: 1, sourceVersion: 1 };
const shipmentValueFields = ['lines', ...shipmentKeys, ...shipmentTextFields, 'description', 'attachments', 'cnyCents',
  'status', 'version', 'sourceVersion'];
const sourceKeys = ['id', 'type', 'number', 'currency', 'date', 'rate', 'amountCents'];
const shipmentActive = (doc) => doc.status !== 'voided';

function uniqueNumber(input, documents, id, label) {
  const number = requiredText(input, '请填写' + label + '。');
  if ([...documents.values()].some((doc) => doc.id !== id && doc.number.toUpperCase() === number.toUpperCase())) {
    throw new Error(label + '已存在。');
  }
  return number;
}

function adjustmentAmounts(adjustments) {
  return adjustments.map((item, index) => {
    const label = '第 ' + (index + 1) + ' 条调整';
    const amount = clean(item.amount);
    const amountCents = decimalUnits(amount.replace(/^[+-]/, ''), 2, label + '金额');
    return {
      reason: requiredText(item.reason, '请填写' + label + '原因。'),
      amountCents: amount.startsWith('-') ? -amountCents : amountCents,
    };
  });
}

function overlaps(left, right) {
  return left.saleId === right.saleId && (left.sourceType === 'sale' || right.sourceType === 'sale' ||
    left.shipmentIds.some((id) => right.shipmentIds.includes(id)));
}

const adjustmentSnapshot = ({ reason, amountCents }) => ({ reason, amount: toAmount(amountCents) });
const reviewAmounts = ({ currency, rateUnits, adjustments, amountCents, cnyCents }) =>
  ({ currency, rateUnits, adjustments, amountCents, cnyCents });
const reviewSnapshot = ({ currency, rateUnits, adjustments, amountCents, cnyCents }) => ({
  currency, rate: rateNumber(rateUnits), adjustments: adjustments.map(adjustmentSnapshot),
  amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
});
const copyAttachments = (input) => Array.from(input.attachments ?? []);
const sourceSnapshot = ({ amountCents, ...source }) => ({ ...source, amount: toAmount(amountCents) });
const sameSource = (before, after) => Boolean(before && after) && sourceKeys.every((key) => before[key] === after[key]) &&
  (before.version ?? 1) === (after.version ?? 1);
const sourceToken = (sale, sources) => JSON.stringify([sale.id, sale.customerId, sources.map(({ amountCents, ...source }) =>
  ({ ...source, amountCents: amountCents.toString() }))]);

function bumpVersion(version) {
  const next = (version ?? 1) + 1;
  if (!Number.isSafeInteger(next)) throw new Error('单据版本已达上限。');
  return next;
}

function shipmentValues(doc) {
  // Legacy shipments first participate in the local version sequence when corrected.
  return Object.fromEntries(shipmentValueFields.map((key) => [key, doc[key] ?? shipmentDefaults[key]]));
}

function shipmentValuesSnapshot({ lines, amountCents, cnyCents, rateUnits, ...values }) {
  return { ...copyBusinessData(values), lines: publicLines(lines), amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents), rate: rateNumber(rateUnits) };
}

export function createShipping({ tables, getRole, requireOwner, readSale, nextId, nextShipmentId, touchOrder }) {
  const { shipments, receivables } = tables;
  const isOwner = () => getRole() === 'owner';
  const canRead = (doc) => isOwner() || doc.createdBy === getRole();
  const canEdit = (doc) => doc.status === 'draft' && canRead(doc);

  function read(documents, id, label) {
    const doc = documents.get(id);
    if (!doc || !canRead(doc)) throw new Error('找不到有权查看的' + label + '。');
    return doc;
  }

  function references(source, exceptId) {
    const related = [...receivables.values()].filter((doc) => doc.id !== exceptId && overlaps(source, doc));
    return {
      confirmedOverlap: related.some((doc) => doc.status === 'confirmed'),
      references: related.filter(canRead).map((doc) => ({
        id: doc.id, number: doc.number, status: doc.status, currency: doc.currency,
        amount: toAmount(effectiveReceivableAmounts(doc).amountCents),
      })),
    };
  }

  function shippedCents(saleId) {
    return sumCents([...shipments.values()], (doc) =>
      shipmentActive(doc) ? (saleId ? shipmentShare(doc, saleId)?.cnyCents ?? 0n : doc.cnyCents) : 0n);
  }

  function receivableCents(saleId) {
    return sumCents([...receivables.values()], (doc) =>
      doc.status === 'confirmed' && (!saleId || doc.saleId === saleId) ? effectiveReceivableAmounts(doc).cnyCents : 0n);
  }

  function shipmentFields(input, previous) {
    const id = previous?.id;
    const number = uniqueNumber(input.number, shipments, id, '出运单号');
    const lines = input.lines === undefined ? [{ mode: 'amount', saleId: input.saleId, amount: input.amount }] : input.lines;
    if (!Array.isArray(lines) || !lines.length) throw new Error('请至少添加一条出运来源。');
    const sale = readSale(lines[0]?.saleId);
    const currency = input.currency ?? sale.currency;
    const rateUnits = exchangeRate(currency, input.rate ?? (currency === sale.currency ? sale.rate : undefined));
    const source = buildShipmentLines(lines, {
      readSale, shipments, currency, rateUnits, previous, id: id ?? nextShipmentId(),
    });
    if (input.customerId !== undefined && input.customerId !== source.customerId) {
      throw new Error('出运客户须与关联销售订单的客户一致。');
    }
    const attachments = copyAttachments(input);
    if (!attachments.every(isBusinessAttachment)) throw new Error('请提供有效的出运附件。');
    return {
      ...source, number, currency, rateUnits,
      date: checkedDate(id ? input.date : input.date || today(), '制单日期'),
      description: clean(input.description),
      attachments: copyBusinessData(attachments),
      ...Object.fromEntries(shipmentTextFields.map((name) => [name, clean(input[name])])),
    };
  }

  function createShipment(input) {
    const fields = shipmentFields(input);
    withinRange(shippedCents() + fields.cnyCents, '累计出运折算金额超出可统计范围。');
    const doc = {
      ...fields, status: 'active', version: 1, sourceVersion: 1, history: [],
      createdBy: getRole(), createdAt: new Date().toISOString(), id: nextId('shipment'),
    };
    shipments.set(doc.id, doc);
    for (const saleId of shipmentSales(doc)) touchOrder(saleId);
    return doc.id;
  }

  function actualReferences(id) {
    return [...receivables.values()].filter((doc) => doc.sourceType === 'shipment' && doc.shipmentIds.includes(id));
  }

  function dependencyError(message, dependencies) {
    const numbers = dependencies.filter(canRead).map((doc) => doc.number);
    return new Error(message + (numbers.length ? ' 关联结汇：' + numbers.join('、') + '。' : ''));
  }

  function requireActiveShipment(id, expectedVersion) {
    const doc = shipments.get(id);
    if (!doc || !canRead(doc)) throw new Error('找不到有权更正的出运单。');
    if (!shipmentActive(doc)) throw new Error('出运单已作废，请查看原单历史。');
    if (expectedVersion !== (doc.version ?? 1)) throw new Error('出运版本已变化，请重新打开单据后操作。');
    return doc;
  }

  function recordShipmentChange(doc, before, after, reason, changedSource) {
    const event = { role: getRole(), date: new Date().toISOString(), reason, before, after };
    shipments.set(doc.id, { ...doc, ...after, history: [...(doc.history ?? []), event] });
    if (changedSource) {
      for (const saleId of new Set([...shipmentSales(before), ...shipmentSales(after)])) touchOrder(saleId);
    }
    return doc.id;
  }

  function updateShipment(id, { changes, reason, expectedVersion, currencyReviewed } = {}) {
    const doc = requireActiveShipment(id, expectedVersion);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('请提供有效的出运更正内容。');
    if (Object.hasOwn(changes, 'attachments') && !Array.isArray(changes.attachments)) throw new Error('请提供有效的补充附件。');
    const before = shipmentValues(doc);
    const dependencies = actualReferences(id);
    const confirmed = dependencies.filter((entry) => entry.status === 'confirmed');
    const currencyChanged = Object.hasOwn(changes, 'currency') && changes.currency !== before.currency;
    if (currencyChanged && confirmed.length) throw dependencyError('已有确认结汇直接引用本出运，只能补充船务信息。', confirmed);
    if (currencyChanged && (currencyReviewed !== true || !changes.currency || (!changes.lines && !clean(changes.amount)) || !clean(changes.rate))) {
      throw new Error('出运币种已变更，请明确填写新币种的金额和汇率并核对。');
    }
    let lines = changes.lines;
    if (lines === undefined) {
      lines = publicLines(before.lines);
      if (changes.amount !== undefined || changes.saleId !== undefined) {
        if (lines.length !== 1 || lines[0].mode !== 'amount') throw new Error('请逐行更正出运来源。');
        lines[0].saleId = changes.saleId ?? before.saleId;
        lines[0].amount = changes.amount ?? lines[0].amount;
      }
    }
    if (dependencies.length && (!Array.isArray(lines) || !lines.length || lines.some(line => line?.saleId !== before.saleId))) {
      throw dependencyError('出运已有结汇引用，须保留原销售订单。', dependencies);
    }
    const { attachments } = changes;
    const fields = shipmentFields({
      ...before, customerId: undefined, rate: rateNumber(before.rateUnits),
      ...changes, lines, attachments: [...before.attachments, ...(attachments ?? [])],
    }, doc);
    const changedSource = shipmentKeys.some((key) => before[key] !== fields[key]) || !sameLines(before.lines, fields.lines, true);
    if (changedSource && confirmed.length) {
      throw dependencyError('已有确认结汇直接引用本出运，只能补充船务信息。', confirmed);
    }
    if (!Object.keys(fields).some((key) => key === 'attachments' ? attachments?.length :
      key === 'lines' ? !sameLines(fields.lines, before.lines) : fields[key] !== before[key])) {
      throw new Error('请至少更正一个出运字段或补充附件。');
    }
    withinRange(shippedCents() - before.cnyCents + fields.cnyCents, '累计出运折算金额超出可统计范围。');
    const after = { ...fields, status: before.status, version: bumpVersion(before.version),
      sourceVersion: changedSource ? bumpVersion(before.sourceVersion) : before.sourceVersion };
    return recordShipmentChange(doc, before, after, clean(reason), changedSource);
  }

  function voidShipment(id, { reason, expectedVersion } = {}) {
    const doc = requireActiveShipment(id, expectedVersion);
    const why = requiredText(reason, '请填写出运作废原因。');
    const confirmed = actualReferences(id).filter((entry) => entry.status === 'confirmed');
    if (confirmed.length) throw dependencyError('已有确认结汇直接引用本出运，不能作废。', confirmed);
    const before = shipmentValues(doc);
    const after = { ...before, status: 'voided', version: bumpVersion(before.version), sourceVersion: bumpVersion(before.sourceVersion) };
    return recordShipmentChange(doc, before, after, why, true);
  }

  function shipmentSnapshot(doc) {
    const dependencies = actualReferences(doc.id);
    const confirmed = dependencies.filter((entry) => entry.status === 'confirmed');
    const links = (entries) => entries.filter(canRead).map((entry) =>
      ({ id: entry.id, number: entry.number, needsReview: draftSourceChanges(entry).length > 0 }));
    return {
      id: doc.id, createdBy: doc.createdBy, createdAt: doc.createdAt,
      ...shipmentValuesSnapshot(shipmentValues(doc)),
      history: (doc.history ?? []).map(({ before, after, ...event }) =>
        ({ ...event, before: shipmentValuesSnapshot(before), after: shipmentValuesSnapshot(after) })),
      editable: shipmentActive(doc), voidable: shipmentActive(doc) && !confirmed.length,
      sourceLocked: Boolean(confirmed.length), orderLocked: Boolean(dependencies.length),
      confirmedReferences: links(confirmed), draftReferences: links(dependencies.filter((entry) => entry.status === 'draft')),
      ...references({ saleId: doc.saleId, sourceType: 'shipment', shipmentIds: [doc.id] }),
    };
  }

  function saleSource(sale) {
    return { id: sale.id, type: 'sale', number: sale.number, currency: sale.currency, date: sale.date, rate: sale.rate,
      amountCents: decimalUnits(sale.amount, 2, '销售合同金额') };
  }

  function shipmentSource(doc) {
    return { id: doc.id, type: 'shipment', number: doc.number, currency: doc.currency, date: doc.date,
      rate: rateNumber(doc.rateUnits), amountCents: doc.amountCents, version: doc.sourceVersion ?? 1 };
  }

  function sourceAmounts(input) {
    const sale = readSale(input.saleId);
    const shipmentIds = input.shipmentIds ?? [];
    if (!Array.isArray(shipmentIds)) throw new Error('请选择有效的出运单。');

    if (input.sourceType === 'sale') {
      if (shipmentIds.length) throw new Error('请选择销售订单或出运单作为来源。');
      return [saleSource(sale)];
    }
    if (input.sourceType !== 'shipment' || !shipmentIds.length) throw new Error('请选择至少一份出运单。');
    if (new Set(shipmentIds).size !== shipmentIds.length) throw new Error('同一出运单只能选择一次。');
    return shipmentIds.map((id) => {
      const doc = read(shipments, id, '出运单');
      if (!shipmentActive(doc)) throw new Error('出运“' + doc.number + '”已作废，请在原草稿选择有效来源。');
      if (!doc.saleId) throw new Error('合并多份销售订单的出运暂不支持生成结汇单。');
      if (doc.saleId !== sale.id) throw new Error('结汇来源必须关联同一销售订单。');
      if (doc.customerId !== sale.customerId) throw new Error('出运客户与销售客户不一致，请核对单据主体。');
      return shipmentSource(doc);
    });
  }

  function calculateReceivable(input) {
    const sources = sourceAmounts(input);
    const currency = input.currency ?? sources[0].currency;
    if (sources.some((source) => source.currency !== currency)) throw new Error('来源与结汇须使用同一原币，请按币种分别生成。');
    const rateUnits = exchangeRate(currency, clean(input.rate) ? input.rate : sources[0].rate);
    const sourceCents = withinRange(sumCents(sources, (source) => source.amountCents), '来源金额超出可录入范围。');
    const adjustments = adjustmentAmounts(input.adjustments ?? []);
    const adjustedCents = sumCents(adjustments, (item) => item.amountCents);
    const amountCents = sourceCents + adjustedCents;
    if (amountCents < 0n) throw new Error('调整后的应收金额须大于或等于零。');
    withinRange(amountCents, '应收金额超出可录入范围。');
    const cnyCents = withinRange(toCnyCents(amountCents, rateUnits), '应收折算金额超出可录入范围。');
    return { sources, currency, rateUnits, sourceCents, adjustments, adjustedCents, amountCents, cnyCents };
  }

  function amountsSnapshot({ sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits }) {
    return {
      sources: sources.map(sourceSnapshot),
      sourceAmount: toAmount(sourceCents), adjustments: adjustments.map(adjustmentSnapshot),
      adjustedAmount: toAmount(adjustedCents), amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
      rate: rateNumber(rateUnits),
    };
  }

  // A corrected shipment can also have an unsaved editor. Require a fresh
  // review when referencing it for the first time or since the last snapshot.
  function needsCurrencyReview(previous, amounts) {
    if (previous && previous.currency !== amounts.currency) return true;
    return amounts.sources.some((source) => {
      if (source.type !== 'shipment') return false;
      const reviewed = previous?.sources.find((old) => old.id === source.id);
      return shipments.get(source.id).history?.some(({ before, after }) =>
        after.sourceVersion > (reviewed?.version ?? 1) && before.currency !== after.currency);
    });
  }

  function saveReceivable(input, id) {
    const previous = id ? read(receivables, id, '结汇单') : null;
    if (previous && !canEdit(previous)) throw new Error('只有有权处理的结汇草稿可以编辑。');
    if (previous && previous.saleId !== input.saleId) throw new Error('编辑时请保留原销售订单关联。');
    if (previous && input.expectedVersion !== undefined && input.expectedVersion !== (previous.version ?? 1)) {
      throw new Error('结汇草稿版本已变化，请重新打开单据核对来源。');
    }

    const sale = readSale(input.saleId);
    const number = uniqueNumber(input.number, receivables, id, '结汇单号');
    const hasExpectedDate = clean(input.expectedReceiptDate);
    const date = checkedDate(input.date || today(), '结汇日期');
    const expectedReceiptDate = hasExpectedDate ? checkedDate(hasExpectedDate, '预计收款日期') : '';
    const amounts = calculateReceivable(input);
    if (input.expectedSourceToken !== undefined && input.expectedSourceToken !== sourceToken(sale, amounts.sources)) {
      throw new Error('预览后来源已变化，请刷新来源预览并核对后保存。');
    }
    const reviewRequired = needsCurrencyReview(previous, amounts);
    if (reviewRequired &&
        (input.currencyReviewed !== true || !input.expectedSourceToken || (previous && input.expectedVersion === undefined) ||
          !input.currency || !clean(input.rate) || !Array.isArray(input.adjustments))) {
      throw new Error('来源币种已变更，请按最新预览重新核对结汇币种、汇率和全部调整。');
    }
    const sourceHistory = [...(previous?.sourceHistory ?? [])];
    if (previous && (previous.sources.length !== amounts.sources.length ||
      previous.sources.some((source, index) => !sameSource(source, amounts.sources[index])))) {
      sourceHistory.push({
        role: getRole(), date: new Date().toISOString(), before: previous.sources, after: amounts.sources,
        ...(reviewRequired ? { currencyReview: { before: reviewAmounts(previous), after: reviewAmounts(amounts) } } : {}),
      });
    }

    const doc = {
      ...amounts, id: id ?? nextId('receivable'), saleId: sale.id, customerId: sale.customerId, number, date,
      shipmentIds: [...(input.shipmentIds ?? [])], sourceType: input.sourceType, attachments: copyAttachments(input),
      invoiceNumber: clean(input.invoiceNumber), expectedReceiptDate, settlementMethod: clean(input.settlementMethod),
      notes: clean(input.notes), status: 'draft', createdBy: previous?.createdBy ?? getRole(),
      createdAt: previous?.createdAt ?? new Date().toISOString(), version: previous ? bumpVersion(previous.version) : 1,
      sourceHistory,
    };
    receivables.set(doc.id, doc);
    touchOrder(doc.saleId);
    return doc.id;
  }

  function draftSourceChanges(doc) {
    if (doc.status !== 'draft') return [];
    const sale = tables.sales.get(doc.saleId);
    return doc.sources.flatMap((before) => {
      const linked = before.type === 'shipment' ? shipments.get(before.id) : sale;
      const usable = linked && canRead(linked) && linked.customerId === doc.customerId &&
        (before.type === 'sale' || (linked.saleId === doc.saleId && sale?.customerId === doc.customerId));
      const status = !usable ? 'unavailable' : !shipmentActive(linked) ? 'voided' : 'changed';
      const after = status === 'changed' ? (before.type === 'sale' ? saleSource(linked) : shipmentSource(linked)) : null;
      return sameSource(before, after) ? [] : [
        { status, before: sourceSnapshot(before), after: after && sourceSnapshot(after) },
      ];
    });
  }

  function receivableSnapshot(doc) {
    const {
      sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits, postConfirmationAdjustments,
      sourceHistory, ...fields
    } = doc;
    const sourceChanges = draftSourceChanges(doc);
    return {
      ...fields, ...amountsSnapshot({ sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits }),
      ...receivableAdjustmentSnapshot({ amountCents, rateUnits, postConfirmationAdjustments }),
      version: doc.version ?? 1,
      sourceHistory: (sourceHistory ?? []).map(({ before, after, currencyReview, ...event }) => ({
        ...event, before: before.map(sourceSnapshot), after: after.map(sourceSnapshot),
        ...(currencyReview ? { currencyReview: {
          before: reviewSnapshot(currencyReview.before), after: reviewSnapshot(currencyReview.after),
        } } : {}),
      })),
      sourceReviewNeeded: Boolean(sourceChanges.length), sourceChanges,
      attachments: copyAttachments(doc), shipmentIds: [...doc.shipmentIds],
      ...references(doc, doc.id), editable: canEdit(doc),
      confirmable: isOwner() && doc.status === 'draft',
    };
  }

  function confirmReceivable(id, { expectedVersion } = {}) {
    requireOwner();
    const doc = read(receivables, id, '结汇单');
    if (doc.status !== 'draft') throw new Error('只有结汇草稿可以确认。');
    if (expectedVersion !== undefined && expectedVersion !== (doc.version ?? 1)) {
      throw new Error('结汇草稿版本已变化，请重新打开单据确认。');
    }
    if (doc.customerId !== readSale(doc.saleId).customerId) throw new Error('结汇客户已变更，请重新核对并保存结汇草稿。');

    // Recheck current confirmed coverage, including direct use of the whole sale.
    if (references(doc, id).confirmedOverlap) throw new Error('已有已确认结汇覆盖本单来源，请核对后调整草稿。');
    const sources = sourceAmounts(doc);
    if (sources.some((source, index) => !sameSource(doc.sources[index], source))) {
      throw new Error('结汇来源已变化，请重新核对来源并保存原草稿。');
    }
    withinRange(receivableCents() + doc.cnyCents, '累计确认应收超出可统计范围。');
    const version = bumpVersion(doc.version);
    doc.status = 'confirmed';
    doc.confirmedBy = getRole();
    doc.confirmedAt = new Date().toISOString();
    doc.version = version;
    touchOrder(doc.saleId);
  }

  function coverageIssues(saleId) {
    const related = [...receivables.values()].filter((doc) => doc.saleId === saleId);
    const confirmed = related.filter((doc) => doc.status === 'confirmed');
    const coversSale = confirmed.some((doc) => doc.sourceType === 'sale');
    const coveredShipments = new Set(confirmed.flatMap((doc) => doc.shipmentIds));
    const uncovered = coversSale ? [] : [...shipments.values()].filter((doc) =>
      shipmentActive(doc) && !coveredShipments.has(doc.id) && saleLines(doc, saleId).length);
    const issue = (doc, kind, message) => ({
      kind, sourceId: doc.id, number: doc.number, currency: doc.currency,
      amount: toAmount(doc.amountCents), cnyAmount: toAmount(doc.cnyCents), message,
    });
    return [
      ...uncovered.map((doc) => issue({ ...doc, ...shipmentShare(doc, saleId) }, 'shipment', '出运尚无已确认结汇覆盖。')),
      ...related.filter((doc) => doc.status === 'draft').map((doc) =>
        issue(doc, 'receivable-draft', draftSourceChanges(doc).length ? '结汇草稿来源已变化，待重新核对。' : '结汇草稿待确认。')),
    ];
  }

  const { appendReceivableAdjustment, previewReceivableAdjustment } = createReceivableAdjustments({
    tables, getRole, requireOwner, nextId, touchOrder, confirmedCny: receivableCents,
    readReceivable: (id) => read(receivables, id, '结汇单'),
  });

  return {
    readReceivable: (id) => read(receivables, id, '结汇单'),
    checkSaleCustomerChange(id) {
      if ([...shipments.values()].some((doc) => saleLines(doc, id).length && shipmentActive(doc)) ||
        [...receivables.values()].some((doc) => doc.saleId === id)) {
        throw new Error('订单已有出运或结汇单（含草稿），请保留原客户，或为新客户另建销售订单。');
      }
    },
    confirmedReceivables: (saleId) => [...receivables.values()].filter((doc) =>
      doc.status === 'confirmed' && (!saleId || doc.saleId === saleId)),
    coverageIssues,
    financials(saleId) {
      return { shippedAmount: toAmount(shippedCents(saleId)), receivableAmount: toAmount(receivableCents(saleId)) };
    },
    mutations: {
      appendReceivableAdjustment,
      createShipment,
      updateShipment,
      voidShipment,
      createReceivable: (input) => saveReceivable(input),
      updateReceivable: (id, input) => saveReceivable(input, id),
      confirmReceivable,
    },
    operations: {
      previewReceivableAdjustment,
      previewShipmentLines(lines, currency, id) {
        const source = buildShipmentLines(lines, { readSale, shipments, currency, rateUnits: rateScale,
          previous: id ? read(shipments, id, '出运单') : undefined, id: id || nextShipmentId() });
        return { amount: toAmount(source.amountCents), lines: publicLines(source.lines).map(({ amount, mode }) => ({ amount, mode })) };
      },
      getShipmentProgress: (saleId, exceptId) => shipmentProgress(readSale(saleId), shipments,
        exceptId ? read(shipments, exceptId, '出运单').id : undefined),
      getShipment: (id) => shipmentSnapshot(read(shipments, id, '出运单')),
      listShipments: () => [...shipments.values()].filter(canRead).map(shipmentSnapshot),
      getReceivable: (id) => receivableSnapshot(read(receivables, id, '结汇单')),
      listReceivables: () => [...receivables.values()].filter(canRead).map(receivableSnapshot),
      previewReceivable(input, id) {
        const previous = id ? read(receivables, id, '结汇单') : null;
        const amounts = calculateReceivable(input);
        return {
          ...amountsSnapshot(amounts), currency: amounts.currency,
          sourceToken: sourceToken(readSale(input.saleId), amounts.sources),
          currencyReviewRequired: needsCurrencyReview(previous, amounts),
          ...references({ ...input, shipmentIds: input.shipmentIds ?? [] }, id),
        };
      },
    },
  };
}
