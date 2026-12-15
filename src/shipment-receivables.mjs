import { currentSource, lineVersion, orderRow, orderRows, overlaps, sameBasis, sourceProjection } from './receivable-lines.mjs';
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
  if (!Array.isArray(adjustments)) throw new Error('请逐条填写调整金额和原因。');
  return Array.from(adjustments, (item, index) => {
    const label = '第 ' + (index + 1) + ' 条调整';
    const amount = clean(item?.amount);
    const amountCents = decimalUnits(amount.replace(/^[+-]/, ''), 2, label + '金额');
    return {
      reason: requiredText(item.reason, '请填写' + label + '原因。'),
      amountCents: amount.startsWith('-') ? -amountCents : amountCents,
    };
  });
}

const adjustmentSnapshot = ({ reason, amountCents }) => ({ reason, amount: toAmount(amountCents) });
const reviewAmounts = ({ currency, rateUnits, adjustments, amountCents, cnyCents, lines }) =>
  ({ currency, rateUnits, adjustments, amountCents, cnyCents,
    orders: lines.map(({ id, adjustments }) => ({ id, adjustments })) });
const reviewSnapshot = ({ currency, rateUnits, adjustments, amountCents, cnyCents }) => ({
  currency, rate: rateNumber(rateUnits), adjustments: adjustments.map(adjustmentSnapshot),
  amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
});
const copyAttachments = (input) => Array.from(input.attachments ?? []);
const sourceSnapshot = ({ amountCents, ...source }) => ({ ...source, amount: toAmount(amountCents) });
const sameSource = (before, after) => Boolean(before && after) && sourceKeys.every((key) => before[key] === after[key]) &&
  (before.version ?? 1) === (after.version ?? 1);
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
        amount: toAmount(sumCents(doc.lines.filter(line => overlaps(source, { lines: [line] })), line =>
          effectiveReceivableAmounts(orderRow(doc, line.id)).amountCents)),
      })),
    };
  }

  function shippedCents(saleId) {
    return sumCents([...shipments.values()], (doc) =>
      shipmentActive(doc) ? (saleId ? shipmentShare(doc, saleId)?.cnyCents ?? 0n : doc.cnyCents) : 0n);
  }

  function receivableCents(saleId) {
    return sumCents([...receivables.values()], (doc) =>
      doc.status === 'confirmed' ? sumCents(orderRows(doc, saleId), row => effectiveReceivableAmounts(row).cnyCents) : 0n);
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
      const shared = ['number', 'customerId', 'currency', 'date', 'rateUnits', 'status'].some(key => before[key] !== after[key]);
      for (const saleId of new Set([...shipmentSales(before), ...shipmentSales(after)])) {
        if (shared || !sameLines(saleLines(before, saleId), saleLines(after, saleId), true)) touchOrder(saleId);
      }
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
    if (doc.createdBy !== 'owner' && Array.isArray(lines) && lines.some(line => tables.sales.get(line?.saleId)?.createdBy !== doc.createdBy)) {
      throw new Error('请选择出运经办人有权查看的销售订单。');
    }
    if (dependencies.length && (!Array.isArray(lines) || !lines.length || dependencies.some(dep =>
      dep.lines.some(row => row.sources.some(source => source.shipmentId === id &&
        !lines.some(line => line?.saleId === row.saleId && line.id === source.shipmentLineId)))))) {
      throw dependencyError('出运已有结汇引用，须保留原销售订单。', dependencies);
    }
    const { attachments } = changes;
    const fields = shipmentFields({
      ...before, customerId: undefined, rate: rateNumber(before.rateUnits),
      ...changes, lines, attachments: [...before.attachments, ...(attachments ?? [])],
    }, doc);
    const changedSource = shipmentKeys.some((key) => before[key] !== fields[key]) || !sameLines(before.lines, fields.lines, true);
    if (confirmed.some(dep => dep.lines.some(row => row.sources.some(source =>
      source.shipmentId === id && !sameBasis(before, fields, source.shipmentLineId))))) {
      throw dependencyError('已有确认结汇直接引用本出运，请保留已确认行和共用财务字段。', confirmed);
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
    const lockedLineIds = confirmed.flatMap(dep => dep.lines.flatMap(row =>
      row.sources.filter(source => source.shipmentId === doc.id).map(source => source.shipmentLineId)));
    const lines = doc.lines.filter(line => line.amountCents > 0n).map(line => ({
      saleId: line.saleId, sourceType: 'shipment', sources: [{ shipmentLineId: line.id }],
    }));
    const active = [...receivables.values()].filter(entry => entry.status === 'confirmed');
    const availableLineIds = lines.filter(line => !active.some(entry => overlaps({ lines: [line] }, entry)))
      .map(line => line.sources[0].shipmentLineId);
    const links = (entries) => entries.filter(canRead).map((entry) =>
      ({ id: entry.id, number: entry.number, needsReview: draftSourceChanges(entry).length > 0 }));
    return {
      id: doc.id, createdBy: doc.createdBy, createdAt: doc.createdAt,
      ...shipmentValuesSnapshot(shipmentValues(doc)),
      history: (doc.history ?? []).map(({ before, after, ...event }) =>
        ({ ...event, before: shipmentValuesSnapshot(before), after: shipmentValuesSnapshot(after) })),
      editable: shipmentActive(doc), voidable: shipmentActive(doc) && !confirmed.length,
      lockedLineIds, availableLineIds, commonLocked: Boolean(confirmed.length),
      sourceLocked: lockedLineIds.length === doc.lines.length, orderLocked: Boolean(dependencies.length && doc.saleId),
      confirmedReferences: links(confirmed), draftReferences: links(dependencies.filter((entry) => entry.status === 'draft')),
      ...references({ lines }),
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

  function sourceAmounts(input, sale) {
    const shipmentIds = input.shipmentIds ?? [];
    if (!Array.isArray(shipmentIds)) throw new Error('请选择有效的出运单。');
    if (input.sourceType === 'sale') {
      if (shipmentIds.length || input.shipmentLineIds?.length) throw new Error('请选择销售订单或出运单作为来源。');
      return [saleSource(sale)];
    }
    if (input.sourceType !== 'shipment') throw new Error('请选择至少一份出运单。');
    let ids = input.shipmentLineIds;
    if (ids === undefined) {
      if (new Set(shipmentIds).size !== shipmentIds.length) throw new Error('同一出运单只能选择一次。');
      ids = shipmentIds.flatMap(id => {
        const doc = read(shipments, id, '出运单');
        if (!doc.saleId) throw new Error('合并出运请逐行选择结汇来源。');
        return doc.lines.filter(line => line.amountCents > 0n).map(line => line.id);
      });
    } else if (shipmentIds.length) throw new Error('请只选择一种出运来源。');
    if (!Array.isArray(ids) || !ids.length) throw new Error('请选择至少一份出运单。');
    if (new Set(ids).size !== ids.length) throw new Error('同一出运来源不能重复选择。');
    return ids.map(shipmentLineId => {
      const doc = read(shipments, clean(shipmentLineId).split(':')[0], '出运单');
      const line = doc.lines.find(row => row.id === shipmentLineId);
      if (!shipmentActive(doc)) throw new Error('出运“' + doc.number + '”已作废，请在原草稿选择有效来源。');
      if (!line || line.saleId !== sale.id) throw new Error('结汇来源必须关联同一销售订单。');
      if (doc.customerId !== sale.customerId) throw new Error('出运客户与销售客户不一致，请核对单据主体。');
      if (!line.amountCents) throw new Error('零货值出运行只记录履约，请选择正金额的出运来源。');
      return { ...shipmentSource(doc), shipmentId: doc.id, shipmentLineId, amountCents: line.amountCents };
    });
  }

  function calculateReceivable(input, previous) {
    const rows = input.lines === undefined ? [input] : input.lines;
    if (!Array.isArray(rows) || !rows.length) throw new Error('请至少选择一个订单来源。');
    if (input.lines && (input.adjustments?.length || input.shipmentIds?.length)) throw new Error('来源和调整须归属具体订单行。');
    const seen = new Set();
    let customerId, rateUnits;
    let currency = input.currency;
    const lines = Array.from(rows, row => {
      const sale = readSale(row?.saleId);
      const old = previous?.lines.find(line => line.saleId === sale.id);
      if (input.lines && row.id != null && old?.id !== row.id) throw new Error('请保留原销售订单行的身份。');
      if (seen.has(sale.id)) throw new Error('同一销售订单的出运来源请合并到一行。');
      seen.add(sale.id);
      customerId ??= sale.customerId;
      if (sale.customerId !== customerId || (previous && previous.customerId !== sale.customerId)) throw new Error('结汇来源必须属于同一客户。');
      if (previous && previous.createdBy !== 'owner' && sale.createdBy !== previous.createdBy) {
        throw new Error('请选择草稿经办人有权查看的销售订单。');
      }
      if (rows.length > 1 && row.sourceType !== 'shipment') throw new Error('整合同应收须单独确认。');
      const sources = sourceAmounts(row, sale);
      if (previous && previous.createdBy !== 'owner' && sources.some(source =>
        source.shipmentId && shipments.get(source.shipmentId).createdBy !== previous.createdBy)) {
        throw new Error('请选择草稿经办人有权查看的出运来源。');
      }
      currency ??= sources[0].currency;
      if (sources.some(source => source.currency !== currency) || (rows.length > 1 && sale.currency !== currency)) {
        throw new Error('来源与结汇须使用同一原币，请按币种分别生成。');
      }
      rateUnits ??= exchangeRate(currency, clean(input.rate) ? input.rate : sources[0].rate);
      const sourceCents = sumCents(sources, source => source.amountCents);
      const adjustments = adjustmentAmounts(row.adjustments ?? []);
      const adjustedCents = sumCents(adjustments, item => item.amountCents);
      const amountCents = sourceCents + adjustedCents;
      if (amountCents < 0n) throw new Error(sale.number + ' 调整后的应收金额须大于或等于零。');
      return { id: old?.id ?? 'preview:' + sale.id, saleId: sale.id, sourceType: row.sourceType, sources, sourceCents, adjustments,
        adjustedCents, amountCents, cnyCents: toCnyCents(amountCents, rateUnits) };
    });
    if (previous && !previous.lines.some(row => seen.has(row.saleId))) {
      throw new Error('编辑时请保留原销售订单关联。');
    }
    const sources = sourceProjection(lines);
    const total = key => withinRange(sumCents(lines, row => row[key]), '结汇来源或应收金额超出可录入范围。');
    return { lines, customerId, saleId: lines.length === 1 ? lines[0].saleId : '', sourceType: lines[0].sourceType,
      shipmentIds: sources.filter(source => source.type === 'shipment').map(source => source.id),
      currency, rateUnits, sources, adjustments: lines.flatMap(row => row.adjustments),
      sourceCents: total('sourceCents'), adjustedCents: total('adjustedCents'),
      amountCents: total('amountCents'), cnyCents: total('cnyCents') };
  }

  function sourceToken({ customerId, lines }) {
    return JSON.stringify([customerId, lines.map(row => [row.saleId, row.sources.map(source => [
      source.id, source.shipmentLineId, source.number, source.currency, source.date, source.rate, String(source.amountCents),
      source.shipmentId ? lineVersion(shipments.get(source.shipmentId), source.shipmentLineId) : null,
    ])])]);
  }

  function lineSnapshots(doc) {
    return orderRows(doc).map(row => ({
      id: row.receivableLineId, saleId: row.saleId, sourceType: row.sourceType,
      ...amountsSnapshot(row), ...receivableAdjustmentSnapshot(row),
    }));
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

  const bases = doc => doc.lines.map(({ id, saleId, sourceType, sources }) => ({ id, saleId, sourceType, sources }));

  function saveReceivable(input, id) {
    const previous = id ? read(receivables, id, '结汇单') : null;
    if (previous && !canEdit(previous)) throw new Error('只有有权处理的结汇草稿可以编辑。');
    if (previous && !input.lines && !previous.lines.some(line => line.saleId === input.saleId)) throw new Error('编辑时请保留原销售订单关联。');
    if (previous && input.expectedVersion !== undefined && input.expectedVersion !== (previous.version ?? 1)) {
      throw new Error('结汇草稿版本已变化，请重新打开单据核对来源。');
    }

    const number = uniqueNumber(input.number, receivables, id, '结汇单号');
    const hasExpectedDate = clean(input.expectedReceiptDate);
    const date = checkedDate(input.date || today(), '结汇日期');
    const expectedReceiptDate = hasExpectedDate ? checkedDate(hasExpectedDate, '预计收款日期') : '';
    const amounts = calculateReceivable(input, previous);
    if (input.expectedSourceToken !== undefined && input.expectedSourceToken !== sourceToken(amounts)) {
      throw new Error('预览后来源已变化，请刷新来源预览并核对后保存。');
    }
    const reviewRequired = needsCurrencyReview(previous, amounts);
    if (reviewRequired &&
        (input.currencyReviewed !== true || !input.expectedSourceToken || (previous && input.expectedVersion === undefined) ||
          !input.currency || !clean(input.rate) || !(input.lines ?? [input]).every(row => Array.isArray(row.adjustments)))) {
      throw new Error('来源币种已变更，请按最新预览重新核对结汇币种、汇率和全部调整。');
    }
    const attachments = copyAttachments(input);
    if (!attachments.every(isBusinessAttachment)) throw new Error('请提供有效的结汇附件。');
    const version = previous ? bumpVersion(previous.version) : 1;
    const files = copyBusinessData(attachments);
    const docId = id ?? nextId('receivable');
    amounts.lines.forEach((line, i) => { if (line.id.startsWith('preview:')) line.id = docId + ':order:' + version + ':' + (i + 1); });
    const sourceHistory = [...(previous?.sourceHistory ?? [])];
    if (previous && (sourceToken(previous) !== sourceToken(amounts) || previous.sources.length !== amounts.sources.length ||
      previous.sources.some((source, index) => !sameSource(source, amounts.sources[index])))) {
      sourceHistory.push({
        role: getRole(), date: new Date().toISOString(), before: previous.sources, after: amounts.sources,
        beforeLines: bases(previous), afterLines: bases(amounts),
        ...(reviewRequired ? { currencyReview: { before: reviewAmounts(previous), after: reviewAmounts(amounts) } } : {}),
      });
    }

    const doc = {
      ...amounts, id: docId, number, date, attachments: files,
      invoiceNumber: previous?.invoiceNumber ?? '', expectedReceiptDate, settlementMethod: previous?.settlementMethod ?? '',
      notes: clean(input.notes), status: 'draft', createdBy: previous?.createdBy ?? getRole(),
      createdAt: previous?.createdAt ?? new Date().toISOString(), version,
      sourceHistory,
    };
    receivables.set(doc.id, doc);
    for (const saleId of new Set([...(previous?.lines ?? []), ...doc.lines].map(line => line.saleId))) touchOrder(saleId);
    return doc.id;
  }

  function draftSourceChanges(doc) {
    if (doc.status !== 'draft') return [];
    return doc.lines.flatMap(row => row.sources.flatMap(before => {
      const sale = tables.sales.get(row.saleId);
      const linked = before.type === 'shipment' ? shipments.get(before.id) : sale;
      const line = linked?.lines?.find(item => item.id === before.shipmentLineId);
      const usable = linked && canRead(linked) && linked.customerId === doc.customerId &&
        (before.type === 'sale' || (line?.saleId === row.saleId && sale?.customerId === doc.customerId));
      const status = !usable ? 'unavailable' : !shipmentActive(linked) ? 'voided' : 'changed';
      const after = status !== 'changed' ? null : before.type === 'sale' ? saleSource(linked) :
        { ...shipmentSource(linked), amountCents: line.amountCents };
      const unchanged = before.type === 'sale' ? sameSource(before, after) : after && currentSource(linked, before);
      return unchanged ? [] : [{ status, before: sourceSnapshot(before), after: after && sourceSnapshot(after) }];
    }));
  }

  function receivableSnapshot(doc) {
    const {
      sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits,
      sourceHistory, ...fields
    } = doc;
    const sourceChanges = draftSourceChanges(doc);
    return {
      ...fields, ...amountsSnapshot({ sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits }),
      ...receivableAdjustmentSnapshot(doc), lines: lineSnapshots(doc),
      version: doc.version ?? 1,
      sourceHistory: (sourceHistory ?? []).map(({ before, after, currencyReview, ...event }) => ({
        role: event.role, date: event.date, before: before.map(sourceSnapshot), after: after.map(sourceSnapshot),
        ...(currencyReview ? { currencyReview: {
          before: reviewSnapshot(currencyReview.before), after: reviewSnapshot(currencyReview.after),
        } } : {}),
      })),
      sourceReviewNeeded: Boolean(sourceChanges.length), sourceChanges,
      attachments: copyBusinessData(copyAttachments(doc)), shipmentIds: [...doc.shipmentIds],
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
    if (doc.lines.some(line => doc.customerId !== readSale(line.saleId).customerId)) throw new Error('结汇客户已变更，请重新核对并保存结汇草稿。');

    // Recheck current confirmed coverage, including direct use of the whole sale.
    if (references(doc, id).confirmedOverlap) throw new Error('已有已确认结汇覆盖本单来源，请核对后调整草稿。');
    if (draftSourceChanges(doc).length) {
      throw new Error('结汇来源已变化，请重新核对来源并保存原草稿。');
    }
    withinRange(receivableCents() + doc.cnyCents, '累计确认应收超出可统计范围。');
    const version = bumpVersion(doc.version);
    doc.status = 'confirmed';
    doc.confirmedBy = getRole();
    doc.confirmedAt = new Date().toISOString();
    doc.version = version;
    for (const row of doc.lines) touchOrder(row.saleId);
  }

  function coverageIssues(saleId) {
    const related = [...receivables.values()].filter(doc => doc.lines.some(row => row.saleId === saleId));
    const confirmed = related.filter(doc => doc.status === 'confirmed').flatMap(doc => orderRows(doc, saleId));
    const covered = new Set(confirmed.flatMap(row => row.sources.map(source => source.shipmentLineId)));
    const uncovered = confirmed.some(row => row.sourceType === 'sale') ? [] : [...shipments.values()].flatMap(doc => {
      const lines = saleLines(doc, saleId).filter(line => line.amountCents && !covered.has(line.id));
      return shipmentActive(doc) && lines.length ? [{ ...doc, lines }] : [];
    });
    const issue = (doc, kind, message) => ({
      kind, sourceId: doc.id, number: doc.number, currency: doc.currency,
      amount: toAmount(doc.amountCents), cnyAmount: toAmount(doc.cnyCents), message,
      ...(kind === 'shipment' && { shipmentLineIds: doc.lines.map(line => line.id) }),
      ...(kind === 'receivable-draft' && { receivableLineId: doc.receivableLineId }),
    });
    return [
      ...uncovered.map((doc) => issue({ ...doc, ...shipmentShare(doc, saleId) }, 'shipment', '出运尚无已确认结汇覆盖。')),
      ...related.filter((doc) => doc.status === 'draft').map((doc) =>
        issue(orderRows(doc, saleId)[0], 'receivable-draft', draftSourceChanges(doc).length ? '结汇草稿来源已变化，待重新核对。' : '结汇草稿待确认。')),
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
        [...receivables.values()].some(doc => doc.lines.some(line => line.saleId === id))) {
        throw new Error('订单已有出运或结汇单（含草稿），请保留原客户，或为新客户另建销售订单。');
      }
    },
    confirmedReceivables: (saleId) => [...receivables.values()].filter((doc) =>
      doc.status === 'confirmed').flatMap(doc => orderRows(doc, saleId)),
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
        const amounts = calculateReceivable(input, previous);
        return {
          ...amountsSnapshot(amounts), currency: amounts.currency,
          sourceToken: sourceToken(amounts), lines: lineSnapshots(amounts),
          currencyReviewRequired: needsCurrencyReview(previous, amounts),
          ...references(amounts, id),
        };
      },
    },
  };
}
