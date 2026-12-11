import {
  checkedDate, clean, decimalUnits, exchangeRate, rateScale, requiredText,
  sumCents, toAmount, toCnyCents, today, withinRange,
} from './money.mjs';

export const receivableStatuses = Object.freeze({ draft: '草稿', confirmed: '已确认' });
export const sourceTypes = Object.freeze({ sale: '销售合同', shipment: '出运单' });
const rateNumber = (units) => Number(units) / Number(rateScale);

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
const copyAttachments = (input) => Array.from(input.attachments ?? []);

export function createShipping({ tables, getRole, requireOwner, readSale, nextId, touchOrder }) {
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
      references: related.filter(canRead).map(({ id, number, status, currency, amountCents }) => ({
        id, number, status, currency, amount: toAmount(amountCents),
      })),
    };
  }

  function shippedCents(saleId) {
    return sumCents([...shipments.values()], (doc) => !saleId || doc.saleId === saleId ? doc.cnyCents : 0n);
  }

  function receivableCents(saleId) {
    return sumCents([...receivables.values()], (doc) =>
      doc.status === 'confirmed' && (!saleId || doc.saleId === saleId) ? doc.cnyCents : 0n);
  }

  function createShipment(input) {
    const sale = readSale(input.saleId);
    const number = uniqueNumber(input.number, shipments, undefined, '出运编号');
    const currency = input.currency ?? sale.currency;
    const rateUnits = exchangeRate(currency, input.rate ?? (currency === sale.currency ? sale.rate : undefined));
    const amountCents = decimalUnits(input.amount, 2, '出运金额');
    const cnyCents = toCnyCents(amountCents, rateUnits);
    withinRange(shippedCents() + cnyCents, '累计出运折算金额超出可统计范围。');
    const doc = {
      saleId: sale.id, customerId: sale.customerId, number, currency, rateUnits, amountCents, cnyCents,
      date: checkedDate(input.date || today(), '制单日期'),
      description: requiredText(input.description, '请填写交付概述。'), attachments: copyAttachments(input),
      invoiceNumber: clean(input.invoiceNumber), origin: clean(input.origin), destination: clean(input.destination),
      country: clean(input.country), transport: clean(input.transport), tradeTerm: clean(input.tradeTerm),
      paymentTerms: clean(input.paymentTerms), packaging: clean(input.packaging), notes: clean(input.notes),
      createdBy: getRole(), createdAt: new Date().toISOString(), id: nextId('shipment'),
    };
    shipments.set(doc.id, doc);
    touchOrder(doc.saleId);
    return doc.id;
  }

  function shipmentSnapshot(doc) {
    const { amountCents, cnyCents, rateUnits, ...fields } = doc;
    return {
      ...fields, amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents), rate: rateNumber(rateUnits),
      attachments: copyAttachments(doc),
      ...references({ saleId: doc.saleId, sourceType: 'shipment', shipmentIds: [doc.id] }),
    };
  }

  function sourceAmounts(input) {
    const sale = readSale(input.saleId);
    const shipmentIds = input.shipmentIds ?? [];
    if (!Array.isArray(shipmentIds)) throw new Error('请选择有效的出运单。');

    if (input.sourceType === 'sale') {
      if (shipmentIds.length) throw new Error('销售合同直引和出运引用须分开选择。');
      return [{
        id: sale.id, type: 'sale', number: sale.number, currency: sale.currency, date: sale.date, rate: sale.rate,
        amountCents: decimalUnits(sale.amount, 2, '销售合同金额'),
      }];
    }
    if (input.sourceType !== 'shipment' || !shipmentIds.length) throw new Error('请选择至少一份出运单。');
    if (new Set(shipmentIds).size !== shipmentIds.length) throw new Error('同一出运单只能选择一次。');
    return shipmentIds.map((id) => {
      const doc = read(shipments, id, '出运单');
      if (doc.saleId !== sale.id) throw new Error('结汇来源必须关联同一销售订单。');
      if (doc.customerId !== sale.customerId) throw new Error('出运客户与销售客户不一致，请核对单据主体。');
      return {
        id: doc.id, type: 'shipment', number: doc.number, currency: doc.currency, date: doc.date,
        rate: rateNumber(doc.rateUnits), amountCents: doc.amountCents,
      };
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
      sources: sources.map(({ amountCents, ...source }) => ({ ...source, amount: toAmount(amountCents) })),
      sourceAmount: toAmount(sourceCents), adjustments: adjustments.map(adjustmentSnapshot),
      adjustedAmount: toAmount(adjustedCents), amount: toAmount(amountCents), cnyAmount: toAmount(cnyCents),
      rate: rateNumber(rateUnits),
    };
  }

  function saveReceivable(input, id) {
    const previous = id ? read(receivables, id, '结汇单') : null;
    if (previous && !canEdit(previous)) throw new Error('只有有权处理的结汇草稿可以编辑。');
    if (previous && previous.saleId !== input.saleId) throw new Error('编辑时请保留原销售订单关联。');

    const sale = readSale(input.saleId);
    const number = uniqueNumber(input.number, receivables, id, '结汇编号');
    const hasExpectedDate = clean(input.expectedReceiptDate);
    const date = checkedDate(input.date || today(), '结汇日期');
    const expectedReceiptDate = hasExpectedDate ? checkedDate(hasExpectedDate, '预计收款日期') : '';
    const amounts = calculateReceivable(input);

    const doc = {
      ...amounts, id: id ?? nextId('receivable'), saleId: sale.id, customerId: sale.customerId, number, date,
      shipmentIds: [...(input.shipmentIds ?? [])], sourceType: input.sourceType, attachments: copyAttachments(input),
      invoiceNumber: clean(input.invoiceNumber), expectedReceiptDate, settlementMethod: clean(input.settlementMethod),
      notes: clean(input.notes), status: 'draft', createdBy: previous?.createdBy ?? getRole(),
      createdAt: previous?.createdAt ?? new Date().toISOString(),
    };
    receivables.set(doc.id, doc);
    touchOrder(doc.saleId);
    return doc.id;
  }

  function receivableSnapshot(doc) {
    const {
      sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits, ...fields
    } = doc;
    return {
      ...fields, ...amountsSnapshot({ sources, sourceCents, adjustments, adjustedCents, amountCents, cnyCents, rateUnits }),
      attachments: copyAttachments(doc), shipmentIds: [...doc.shipmentIds],
      ...references(doc, doc.id), editable: canEdit(doc),
      confirmable: isOwner() && doc.status === 'draft',
    };
  }

  function confirmReceivable(id) {
    requireOwner();
    const doc = read(receivables, id, '结汇单');
    if (doc.status !== 'draft') throw new Error('只有结汇草稿可以确认。');
    if (doc.customerId !== readSale(doc.saleId).customerId) throw new Error('结汇客户已变更，请重新核对并保存结汇草稿。');

    // Recheck current confirmed coverage, including direct use of the whole sale.
    if (references(doc, id).confirmedOverlap) throw new Error('已有已确认结汇覆盖本单来源，请核对后调整草稿。');
    const [source] = sourceAmounts(doc);
    if (doc.sourceType === 'sale') {
      const previous = doc.sources[0];
      if (source.amountCents !== previous.amountCents || source.currency !== previous.currency || source.rate !== previous.rate) {
        throw new Error('销售合同金额或汇率已变更，请重新核对并保存结汇草稿。');
      }
    }
    withinRange(receivableCents() + doc.cnyCents, '累计确认应收超出可统计范围。');
    doc.status = 'confirmed';
    doc.confirmedBy = getRole();
    doc.confirmedAt = new Date().toISOString();
    touchOrder(doc.saleId);
  }

  function coverageIssues(saleId) {
    const related = [...receivables.values()].filter((doc) => doc.saleId === saleId);
    const confirmed = related.filter((doc) => doc.status === 'confirmed');
    const coversSale = confirmed.some((doc) => doc.sourceType === 'sale');
    const coveredShipments = new Set(confirmed.flatMap((doc) => doc.shipmentIds));
    const uncovered = coversSale ? [] : [...shipments.values()].filter((doc) =>
      doc.saleId === saleId && !coveredShipments.has(doc.id));
    const issue = (doc, kind, message) => ({
      kind, sourceId: doc.id, number: doc.number, currency: doc.currency,
      amount: toAmount(doc.amountCents), cnyAmount: toAmount(doc.cnyCents), message,
    });
    return [
      ...uncovered.map((doc) => issue(doc, 'shipment', '出运尚无已确认结汇覆盖。')),
      ...related.filter((doc) => doc.status === 'draft').map((doc) =>
        issue(doc, 'receivable-draft', '结汇草稿待确认。')),
    ];
  }

  return {
    readReceivable: (id) => read(receivables, id, '结汇单'),
    checkSaleCustomerChange(id) {
      if ([...shipments.values()].some((doc) => doc.saleId === id) || [...receivables.values()].some((doc) => doc.saleId === id)) {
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
      createShipment,
      createReceivable: (input) => saveReceivable(input),
      updateReceivable: (id, input) => saveReceivable(input, id),
      confirmReceivable,
    },
    operations: {
      getShipment: (id) => shipmentSnapshot(read(shipments, id, '出运单')),
      listShipments: () => [...shipments.values()].filter(canRead).map(shipmentSnapshot),
      getReceivable: (id) => receivableSnapshot(read(receivables, id, '结汇单')),
      listReceivables: () => [...receivables.values()].filter(canRead).map(receivableSnapshot),
      previewReceivable(input, id) {
        if (id) read(receivables, id, '结汇单');
        const amounts = calculateReceivable(input);
        return {
          ...amountsSnapshot(amounts), currency: amounts.currency,
          ...references({ ...input, shipmentIds: input.shipmentIds ?? [] }, id),
        };
      },
    },
  };
}
