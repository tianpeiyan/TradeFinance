import { sourceRows } from './shipment-editor.mjs';
import { shipmentSales, saleLines } from './shipment-lines.mjs';
import { decimalUnits, sumCents, toAmount } from './money.mjs';
import { currencies, roles, today } from './demo-session.mjs';
import { receivableStatuses, shipmentStatuses, sourceTypes } from './shipment-receivables.mjs';
import { receivableCash } from './cash-views.mjs';
import { confirmedAdjustmentHistory } from './receivable-adjustment-ui.mjs';
import {
  action, contractAttachments, dataList, dateTime, e, filterActions, filterResults, heading, matches, money, options,
  orderLink, panel, requiredLabel, table, text,
} from './view-components.mjs';

const section = (content) => `<div class="document-section">${content}</div>`;
const filed = (content) => `<div class="panel-body">${content}</div>`;
const shipmentLink = (doc) => `<a class="record-link" href="#/shipping/${e(doc.id)}">${e(doc.number)}</a>`;
const receivableLink = (doc) => `<a class="record-link" href="#/receivables/${e(doc.id)}">${e(doc.number)}</a>`;
const statusBadge = (status) => `<span class="badge ${status === 'confirmed' ? 'approved' : 'draft'}">${receivableStatuses[status]}</span>`;
const shipmentBadge = (status) => `<span class="badge ${status === 'voided' ? 'rejected' : 'approved'}">${shipmentStatuses[status]}</span>`;
const nativeAmount = (doc, amount = doc.amount) => money(amount, doc.currency);

export function shippingContext(session) {
  return {
    sales: new Map(session.listSales().map((sale) => [sale.id, sale])),
    customers: new Map(session.listCustomers().map((customer) => [customer.id, customer.name])),
    shipments: session.listShipments(), progress: session.getShipmentProgress,
    financials: session.role === 'owner' ? session.getReceivableFinancials : null,
  };
}

function relatedOrder(context, id) {
  return context.sales.has(id) ? orderLink(context.sales.get(id)) : '—';
}

function referencesList(doc) {
  const links = (doc.references ?? []).map((reference) => `<li>${receivableLink(reference)} ${statusBadge(reference.status)} <span>${nativeAmount(reference)}</span></li>`);
  return (doc.confirmedOverlap && doc.sources ? '<p class="risk">已确认的结汇单包含这笔业务，请调整当前结汇来源。</p>' : '') +
    (links.length ? `<ul class="reference-links">${links.join('')}</ul>` : '');
}

function customer(context, id) {
  return context.customers.get(id) ?? '—';
}

function compactReferences(doc) {
  if (!doc.references?.length) return '—';
  const label = doc.references.some(item => item.status === 'confirmed')
    ? (doc.availableLineIds.length ? '部分确认' : '已确认') : '草稿';
  return `<details class="shipment-reference"><summary>${label} · ${doc.references.length} 项</summary>${referencesList(doc)}</details>`;
}

function shipmentOrders(context, doc) {
  return shipmentSales(doc).map(id => relatedOrder(context, id)).join(' · ');
}

function shipmentTable(rows, context) {
  return table(['出运单号', '订单号', '客户', '制单日期', '出运金额', '币种', '状态', '结汇单'], rows.map((doc) => `
    <tr data-testid="shipment-row-${e(doc.number)}">
      <th scope="row" class="document-code">${shipmentLink(doc)}</th><td class="document-code">${shipmentOrders(context, doc)}</td>
      <td>${e(customer(context, doc.customerId))}</td><td class="document-date">${e(doc.date)}</td>
      <td class="number">${nativeAmount(doc)}</td><td>${e(doc.currency)}</td><td>${shipmentBadge(doc.status)}</td>
      <td>${compactReferences(doc)}</td></tr>`),
  '暂无出运单', '可从销售订单登记出运，或调整查询条件。');
}

function receivableTable(rows, context, orderKnown = false) {
  const headers = ['结汇单号', ...(orderKnown ? [] : ['客户', '订单号']), '应收金额', '币种',
    ...(context.financials ? ['已核销金额', '未核销金额'] : []), '状态'];
  return table(headers, rows.map((doc) => {
    const balance = doc.status === 'confirmed' && context.financials?.(doc.id, doc.receivableLineId);
    return `<tr data-testid="receivable-row-${e(doc.number)}">
      <th scope="row">${receivableLink(doc)}</th>
      ${orderKnown ? '' : `<td>${e(customer(context, doc.customerId))}</td><td>${shipmentOrders(context, doc)}</td>`}
      <td class="number">${nativeAmount(doc)}</td><td>${e(doc.currency)}</td>
      ${context.financials ? `<td class="number">${balance ? nativeAmount(doc, balance.receivedAmount) : '—'}</td>
        <td class="number">${balance ? nativeAmount(doc, balance.outstandingAmount) : '—'}</td>` : ''}
      <td>${balance && !balance.outstandingAmount ? '<span class="badge approved">已结清</span>' : statusBadge(doc.status)}
        ${doc.sourceReviewNeeded ? '<span class="reason">来源待重新核对</span>' : ''}
        ${doc.confirmedOverlap ? '<span class="reason">来源重叠</span>' : ''}</td></tr>`;
  }), '暂无结汇单', '可从销售订单或出运单生成结汇单。');
}

function select(label, name, entries, value, attributes = '', id = name) {
  return `<div class="field"><label for="shipping-${id}">${label}</label>
    <select name="${name}" id="shipping-${id}" ${attributes}>${options(entries, value)}</select></div>`;
}

function input(label, name, value, attributes = '') {
  return `<label>${label}<input name="${name}" value="${e(value)}" ${attributes}></label>`;
}

function textarea(label, name, value, attributes = '') {
  return `<div class="field full-width"><label for="d3-${name}">${label}</label>
    <textarea name="${name}" id="d3-${name}" ${attributes} rows="2" maxlength="500">${e(value)}</textarea></div>`;
}

function documentFilters(page, filters, extra = '') {
  return `<form class="filters" data-form="filter-${page}">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="${page === 'shipping' ? '出运单号 / 船名 / 航次' : '结汇单号'} / 订单号 / 客户 / 发票号码"></label>
    ${input(page === 'shipping' ? '制单日期' : '结汇日期', 'date', filters.date, 'type="date"')}
    ${extra}${filterActions()}
  </form>`;
}

function filterDocuments(rows, context, filters) {
  return rows.filter((doc) =>
    matches(filters.query, doc.number, context.sales.get(doc.saleId)?.number ?? '', customer(context, doc.customerId), doc.invoiceNumber,
      doc.vessel, doc.voyage, ...(doc.lines ?? []).map(line => context.sales.get(line.saleId)?.number)) &&
    (!filters.date || filters.date === doc.date) && (!filters.status || filters.status === doc.status));
}

export function shipmentsPage(session, filters) {
  const context = shippingContext(session);
  const rows = filterDocuments(context.shipments, context, filters);
  return heading('出运管理', '', action('新增出运', 'new-shipment', null, 'primary')) +
    panel('出运单', '', documentFilters('shipping', filters) + filterResults(shipmentTable(rows, context)));
}

export function receivablesPage(session, filters) {
  const context = shippingContext(session);
  const rows = filterDocuments(session.listReceivables(), context, filters)
    .filter((doc) => !filters.sourceType || doc.sourceType === filters.sourceType);
  const extra = select('确认状态', 'status', [['', '全部状态'], ...Object.entries(receivableStatuses)], filters.status) +
    select('来源方式', 'sourceType', [['', '全部来源'], ...Object.entries(sourceTypes)], filters.sourceType, '', 'filter-source-type');
  return heading('结汇管理', '', action('新建结汇单', 'new-receivable', null, 'primary')) +
    panel('结汇单', '',
      documentFilters('receivables', filters, extra) + filterResults(receivableTable(rows, context)));
}

function documentFacts(doc, context) {
  return [
    ['订单号', doc.lines ? shipmentOrders(context, doc) : relatedOrder(context, doc.saleId)], ['客户', e(customer(context, doc.customerId))],
    ...(context.sales.get(doc.saleId)?.customerContractNumber
      ? [['客户合同号', e(context.sales.get(doc.saleId).customerContractNumber)]] : []),
    ['业务员', roles[doc.createdBy]], ['币种', e(doc.currency)],
    ...(doc.currency === 'CNY' ? [] : [['人民币汇率', e(doc.rate)]]),
  ];
}

const shipmentHistoryFields = {
  lines: '出运来源', status: '状态', saleId: '销售订单', customerId: '客户', number: '出运单号', date: '制单日期', amount: '出运金额',
  currency: '币种', rate: '人民币汇率', cnyAmount: '折合人民币', description: '交付概述', vessel: '船名', voyage: '航次',
  invoiceNumber: '发票号码', origin: '起运地', destination: '目的地', country: '运抵国或地区', transport: '运输方式',
  tradeTerm: '价格术语', paymentTerms: '付款方式', packaging: '包装及件数', notes: '备注', attachments: '附件',
};

function shipmentHistory(doc, context) {
  function value(record, key) {
    switch (key) {
      case 'lines': return record.lines.map(line => relatedOrder(context, line.saleId) + ' · ' +
        sourceDescriptionText(line) + ' · ' + nativeAmount(record, line.amount)).join('<br>');
      case 'status': return shipmentStatuses[record.status];
      case 'saleId': return relatedOrder(context, record.saleId);
      case 'customerId': return e(customer(context, record.customerId));
      case 'amount': return nativeAmount(record);
      case 'cnyAmount': return money(record.cnyAmount);
      case 'attachments': return text(record.attachments.map((file) => file.name).join('、'));
      default: return e(record[key] ?? '—');
    }
  }
  return `<ol class="history">${doc.history.map(({ before, after, reason, role, date }) => {
    const changes = Object.entries(shipmentHistoryFields).flatMap(([key, label]) => {
      const oldValue = value(before, key);
      const newValue = value(after, key);
      return oldValue === newValue ? [] : [`<tr><th scope="row">${label}</th><td>${oldValue}</td><td>${newValue}</td></tr>`];
    });
    return `<li><strong>${e(reason)}</strong> <span>版本 ${e(before.version)} → ${e(after.version)}</span>
      <span>${e(roles[role])} · ${dateTime(date)}</span>
      ${table(['字段', '变更前', '变更后'], changes)}</li>`;
  }).join('')}</ol>`;
}

function shipmentDependencyMessages(doc, includeLinks = false) {
  const links = (entries) => includeLinks && entries.length
    ? `<ul class="reference-links">${entries.map((entry) => `<li>${receivableLink(entry)}</li>`).join('')}</ul>` : '';
  const drafts = doc.draftReferences.filter((entry) => entry.needsReview);
  return (doc.commonLocked && !doc.sourceLocked ? '<p class="risk">部分来源已确认应收。仅可更正未确认行及补充船务信息。</p>' + links(doc.confirmedReferences) : '') +
    (doc.sourceLocked ? `<p class="risk">已确认的结汇单使用了这笔出运。只能补充船务信息，不能作废。</p>${links(doc.confirmedReferences)}` : '') +
    (drafts.length ? `<p class="risk">请重新核对相关结汇单草稿的出运信息。</p>${links(drafts)}` : '');
}

function sourceDescriptionText(line) {
  if (line.mode === 'amount') return '按合同金额';
  return e(line.itemName) + ' × ' + e(line.quantity);
}

function shipmentSourceDetail(context, doc) {
  return table(['销售订单', '商品及数量', '本次货值', '折合人民币', '结汇状态'], doc.lines.map(line =>
    `<tr data-testid="shipment-source-detail-row"><th scope="row">${relatedOrder(context, line.saleId)}</th>
      <td>${sourceDescriptionText(line)}</td><td class="number">${nativeAmount(doc, line.amount)}</td>
      <td class="number">${money(line.cnyAmount)}</td>
      <td>${doc.status === 'voided' ? '已作废' : !line.amount ? '仅履约' : doc.availableLineIds.includes(line.id) ? '待确认' :
        doc.lockedLineIds.includes(line.id) ? '已确认' : '整合同已确认'}</td></tr>`));
}

export function shipmentDetails(session, doc) {
  const context = shippingContext(session);
  const confirmed = (doc.references ?? []).filter((reference) => reference.status === 'confirmed');
  const actions = (doc.editable ? action(doc.sourceLocked ? '补充船务信息' : '更正出运', 'edit-shipment', doc.id, confirmed.length ? 'primary' : 'secondary') : '') +
    (doc.voidable ? action('作废出运', 'void-shipment', doc.id, 'danger') : '') +
    (doc.status === 'active' && doc.availableLineIds.length ? action('生成结汇单', 'receivable-from-shipment', doc.id, confirmed.length ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/shipping">← 返回出运管理</a>' +
    heading('出运单详情', `${doc.number} · ${customer(context, doc.customerId)} · ${shipmentStatuses[doc.status]}`, `<div class="heading-actions">${actions}</div>`) +
    (doc.status === 'voided' ? '<p class="risk">出运已作废，原金额已从出运合计中扣除。</p>' : '') +
    panel('出运来源', doc.saleId ? '' : '生成结汇单时可逐行选择尚未确认应收的货值。', shipmentSourceDetail(context, doc)) +
    panel('交付信息', '', filed(dataList([
      ['出运单号', e(doc.number)], ['状态', shipmentBadge(doc.status)], ['制单日期', e(doc.date)], ...documentFacts(doc, context),
      ['出运金额', nativeAmount(doc)],
      ...(doc.currency === 'CNY' ? [] : [['折合人民币', money(doc.cnyAmount)]]),
      ...(doc.description ? [['交付概述', e(doc.description)]] : []),
    ]) + `<details class="d2-extra"><summary>运输及补充信息</summary>${dataList([
      ['发票号码', text(doc.invoiceNumber)], ['起运地', text(doc.origin)], ['目的地', text(doc.destination)],
      ['运抵国或地区', text(doc.country)], ['运输方式', text(doc.transport)], ['船名', text(doc.vessel)], ['航次', text(doc.voyage)],
      ['价格术语', text(doc.tradeTerm)],
      ['付款方式', text(doc.paymentTerms)], ['包装及件数', text(doc.packaging)], ['备注', text(doc.notes)],
    ])}</details>`)) +
    `<div class="detail-panels">
      ${panel('结汇引用', '', filed(shipmentDependencyMessages(doc) +
        (referencesList(doc) || '<p class="muted">暂无结汇引用。</p>')))}
      ${panel('出运附件', '', filed(contractAttachments(doc)))}
    </div>` + (doc.history.length ? section(`<details class="change-log"><summary>出运变更记录</summary>
      ${panel('出运更正历史', '', filed(shipmentHistory(doc, context)))}</details>`) : '');
}

function amountsFacts(doc) {
  const confirmed = doc.status === 'confirmed';
  return dataList([
    ['来源金额', nativeAmount(doc, doc.sourceAmount)],
    ...(doc.adjustments?.length ? [[confirmed ? '确认前调整合计' : '调整合计', nativeAmount(doc, doc.adjustedAmount)]] : []),
    ...(doc.postConfirmationAdjustments?.length ? [
      ['原确认应收', nativeAmount(doc, doc.originalAmount)], ['确认后调整合计', nativeAmount(doc, doc.postConfirmationAdjustmentTotal)],
    ] : []),
    [confirmed ? '应收金额' : '预计应收', nativeAmount(doc)],
    ...(doc.currency === 'CNY' ? [] : [['应收折合人民币', money(doc.cnyAmount)]]),
  ]);
}

function sourcesTable(doc) {
  return table(['来源单据', '日期', '金额', '来源汇率'], doc.sources.map((source) => `
    <tr><th scope="row">${source.type === 'sale' ? orderLink(source) : shipmentLink(source)}</th>
      <td>${e(source.date)}</td><td class="number">${nativeAmount(source)}</td><td>${e(source.rate)}</td></tr>`));
}

function sourceDescription(source) {
  return `${e(source.number)} · ${nativeAmount(source)} · ${e(source.date)} · 汇率 ${e(source.rate)}${source.version ? ' · 来源版本 ' + e(source.version) : ''}`;
}

export function sourceReviewNotice(doc) {
  if (!doc.sourceReviewNeeded) return '';
  return '<p class="risk">结汇来源已变化。请重新核对来源并保存原草稿，再确认应收。</p>' +
    table(['原来源', '当前来源'], doc.sourceChanges.map(({ before, after, status }) =>
      `<tr><th scope="row">${sourceDescription(before)}</th>
        <td>${after ? sourceDescription(after) : status === 'voided' ? '出运已作废，请另选有效来源。' : '来源当前不可用。'}</td></tr>`));
}

function reviewedSourceHistory(doc) {
  function review(record) {
    const rows = record.adjustments.map(({ amount, reason }) => `${nativeAmount(record, amount)} · ${e(reason)}`);
    return `${e(record.currency)} · 汇率 ${e(record.rate)} · 应收 ${nativeAmount(record)} · 调整 ${rows.join('、') || '无'}`;
  }
  return `<ol class="history">${doc.sourceHistory.map(({ role, date, before, after, currencyReview }) => `<li>
      <strong>${e(roles[role])}</strong> <time datetime="${e(date)}">${dateTime(date)}</time>
      ${dataList([['重新核对前', before.map(sourceDescription).join('<br>')],
    ['重新核对后', after.map(sourceDescription).join('<br>')],
    ...(currencyReview ? [['原币种核对', review(currencyReview.before)], ['新币种核对', review(currencyReview.after)]] : [])])}
    </li>`).join('')}</ol>`;
}

function adjustmentsTable(doc) {
  return table(['调整原因', '调整金额'], doc.adjustments.map((adjustment) => `
    <tr><th scope="row">${e(adjustment.reason)}</th><td class="number">${nativeAmount(doc, adjustment.amount)}</td></tr>`),
  '暂无金额调整', doc.status === 'confirmed' ? '原确认应收等于来源金额。' : '最终应收金额等于来源金额。');
}

function orderBreakdown(context, doc, financials) {
  return table(['销售订单', '来源及货值', '调整', '应收', '折人民币', ...(financials ? ['已核销', '未核销', '操作'] : [])],
    doc.lines.map(row => {
      const balance = financials?.(doc.id, row.id);
      const display = amount => nativeAmount(doc, amount);
      const adjustments = [...row.adjustments, ...row.postConfirmationAdjustments];
      return `<tr data-testid="receivable-order-detail-row"><th scope="row">${relatedOrder(context, row.saleId)}</th>
        <td>${row.sources.map(source => (source.type === 'sale' ? orderLink(source) : shipmentLink(source)) +
          ' · ' + display(source.amount)).join('<br>')}</td>
        <td>${adjustments.map(entry => e(entry.reason) + ' · ' + display(entry.amount)).join('<br>') || '—'}</td>
        <td class="number">${display(row.amount)}</td><td class="number">${money(row.cnyAmount)}</td>
        ${balance ? `<td class="number">${display(balance.receivedAmount)}</td>
          <td class="number" data-testid="receivable-line-outstanding">${display(balance.outstandingAmount)}</td>
          <td>${balance.outstandingAmount ? `<button type="button" class="button quiet" data-action="receipt-from-receivable"
            data-id="${e(doc.id)}" data-line="${e(row.id)}">登记收款</button>` : '已结清'}</td>` : ''}</tr>`;
    }));
}

export function receivableDetails(session, doc) {
  const context = shippingContext(session);
  const canCollect = session.role === 'owner' && doc.status === 'confirmed';
  const candidates = canCollect ? session.getCollectionCandidates(doc.id) : [];
  const pendingReceipt = canCollect && session.getReceivableFinancials(doc.id).outstandingAmount > 0;
  const status = canCollect && !pendingReceipt ? '已结清' : receivableStatuses[doc.status];
  const receipts = candidates.filter((item) => item.kind === 'receipt');
  const reviewFirst = receipts.some((item) => item.eligible);
  const review = (kind, label, primary) => `<button class="button ${primary ? 'primary' : 'secondary'}"
    type="button" data-action="review-cash-collections" data-id="${e(doc.id)}" data-kind="${kind}">${label}</button>`;
  const actions = (doc.editable ? action(doc.sourceReviewNeeded ? '重新核对来源' : '编辑草稿', 'edit-receivable', doc.id) : '') +
    (doc.confirmable ? action('确认应收', 'open-confirm-receivable', doc.id, 'primary') : '') +
    (canCollect ? action('调整应收', 'open-receivable-adjustment', doc.id) : '') +
    (candidates.some((item) => item.kind === 'payment' && item.eligible) ? review('payment', '关联结汇单', false) : '') +
    (pendingReceipt && receipts.length ? review('receipt', '核销收款', reviewFirst) : '') +
    (pendingReceipt && doc.saleId ? action('登记收款', 'receipt-from-receivable', doc.id, reviewFirst ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/receivables">← 返回结汇管理</a>' +
    heading('结汇单详情', `${doc.number} · ${customer(context, doc.customerId)} · ${status}`, `<div class="heading-actions">${actions}</div>`) +
    (doc.sourceReviewNeeded ? section(panel('来源待重新核对', '', sourceReviewNotice(doc))) : '') +
    (doc.lines.length > 1 ? section(panel('订单应收', '', orderBreakdown(context, doc, canCollect && context.financials || null))) : '') +
    (canCollect ? receivableCash(session, doc) : '') +
    section(panel('结汇信息', '', filed(dataList([
      ['结汇单号', e(doc.number)], ['确认状态', statusBadge(doc.status)], ...documentFacts(doc, context),
      ['结汇日期', e(doc.date)],
      ...(doc.expectedReceiptDate ? [['预计收款日期', e(doc.expectedReceiptDate)]] : []),
    ]) + (doc.status === 'confirmed' || doc.invoiceNumber || doc.settlementMethod || doc.notes
      ? `<details class="d2-extra"><summary>补充资料</summary>${dataList([
        ...(doc.invoiceNumber ? [['发票号码', e(doc.invoiceNumber)]] : []),
        ...(doc.settlementMethod ? [['结汇方式', e(doc.settlementMethod)]] : []),
        ...(doc.notes ? [['备注', e(doc.notes)]] : []),
        ...(doc.status === 'confirmed' ? [['确认人', roles[doc.confirmedBy]], ['确认时间', dateTime(doc.confirmedAt)]] : []),
      ])}</details>` : '') + referencesList(doc)))) +
    section(panel('应收金额', '', filed(amountsFacts(doc)))) +
    section(panel('引用来源', sourceTypes[doc.sourceType], sourcesTable(doc))) +
    (doc.sourceHistory.length ? section(`<details class="change-log"><summary>来源变更记录</summary>
      ${panel('来源核对历史', '', filed(reviewedSourceHistory(doc)))}</details>`) : '') +
    (doc.saleId && doc.adjustments.length ? section(panel(doc.status === 'confirmed' ? '确认前金额调整' : '金额调整', '', adjustmentsTable(doc))) : '') +
    (doc.postConfirmationAdjustments?.length ? section(panel('确认后应收调整', '', confirmedAdjustmentHistory(doc, canCollect, context))) : '') +
    (doc.attachments.length ? section(panel('结汇附件', '', filed(contractAttachments(doc)))) : '');
}

function orderField(context, sale, locked) {
  if (locked) {
    return `<div class="read-field"><span>销售订单</span><strong>${e(sale.number)}</strong></div>
      <input type="hidden" name="saleId" value="${e(sale.id)}">`;
  }
  return select(requiredLabel('销售订单'), 'saleId', [['', '请选择销售订单'], ...[...context.sales.values()].map((doc) => [doc.id, doc.number])], sale?.id, 'required');
}

function attachmentsField(files = [], label = '附件') {
  return `<div class="file-field full-width"><label for="d3-files">${label}</label><input type="file" name="attachments" id="d3-files" multiple>
    ${files.length ? `<div class="existing-files">${files.map((file, index) => `
      <label><input type="checkbox" name="removeAttachment" value="${index}"> 移除 ${e(file.name)}</label>`).join('')}</div>` : ''}
  </div>`;
}

function formActions(label) {
  return `<p class="form-error" role="alert" hidden></p><div class="dialog-actions">
    ${action('取消', 'close-dialog', null, 'quiet')}<button type="submit" class="button primary">${label}</button>
  </div>`;
}

function currencyReview(label) {
  return `<div class="approval-note full-width" data-currency-review data-draft-row hidden>
    <strong>币种已变更，请重新核对</strong>
    <p data-currency-comparison></p>
    <label class="check-label"><input type="checkbox" name="currencyReviewed" disabled required> ${requiredLabel(label)}</label>
  </div>`;
}

export function shipmentForm(context, sale, doc) {
  if (!doc && !context.sales.size) return '<p class="muted">请先在销售管理建立销售订单。</p>';
  const currency = doc?.currency ?? sale?.currency ?? 'CNY';
  const locked = doc?.commonLocked ? ' disabled' : '';
  const initial = doc?.lines ?? [{ saleId: sale?.id, mode: sale && context.progress(sale.id).mode || 'amount' }];
  return `<form data-form="save-shipment" data-source-sale="${e(doc ? null : sale?.id)}" data-id="${e(doc?.id)}" data-version="${e(doc?.version)}">
  ${doc ? shipmentDependencyMessages(doc, true) : ''}<div class="form-grid">
    <div class="read-field"><span>客户</span><strong data-shipping-customer>${e(customer(context, doc?.customerId ?? sale?.customerId))}</strong></div>
    <p class="muted full-width" data-shipping-context role="status" hidden></p>
    ${input(requiredLabel('出运单号'), 'number', doc?.number, 'required maxlength="80"' + locked)}
    ${input(requiredLabel('制单日期'), 'date', doc?.date ?? today(), 'type="date" required' + locked)}
    ${select(requiredLabel('币种'), 'currency', currencies.map((code) => [code, code]), currency, 'data-currency required' + locked)}
    ${input(requiredLabel('人民币汇率'), 'rate', doc?.rate ?? sale?.rate ?? 1, 'type="number" min="0.000001" step="0.000001" required' + (currency === 'CNY' ? ' readonly' : '') + locked)}
    ${currencyReview('已核对新币种的出运金额及汇率')}
    <div class="full-width">
      <div data-source-rows>${sourceRows(context, initial, doc, !doc && sale)}</div>
      <div class="shipment-total">${locked ? '' : action('添加销售订单', 'add-shipment-source', null, 'quiet')}
        <strong data-batch-total role="status"></strong></div>
      ${doc ? '<small class="muted">可用余额已扣除其他有效出运，不含本单。</small>' : ''}
    </div>
    ${textarea('交付概述', 'description', doc?.description, '')}
    ${doc ? '' : attachmentsField([], '出运附件')}
    <details class="d2-extra full-width"${doc?.sourceLocked ? ' open' : ''}><summary>运输及补充信息</summary><div class="form-grid">
      ${input('发票号码', 'invoiceNumber', doc?.invoiceNumber, 'maxlength="80"')}
      ${input('价格术语', 'tradeTerm', doc?.tradeTerm, 'maxlength="80"')}
      ${input('起运地', 'origin', doc?.origin, 'maxlength="120"')}
      ${input('目的地', 'destination', doc?.destination, 'maxlength="120"')}
      ${input('运抵国或地区', 'country', doc?.country, 'maxlength="120"')}
      ${input('运输方式', 'transport', doc?.transport, 'maxlength="80"')}
      ${input('船名', 'vessel', doc?.vessel, 'maxlength="120"')}
      ${input('航次', 'voyage', doc?.voyage, 'maxlength="80"')}
      ${input('付款方式', 'paymentTerms', doc?.paymentTerms ?? sale?.paymentTerms, 'maxlength="200"')}
      ${input('包装及件数', 'packaging', doc?.packaging, 'maxlength="160"')}
      ${textarea('备注', 'notes', doc?.notes)}
      ${doc ? attachmentsField([], '补充出运附件') : ''}
    </div></details>
    ${doc ? textarea('更正原因', 'reason') : ''}
  </div>${formActions(doc ? '保存更正' : '保存')}</form>`;
}

export function voidShipmentForm(doc) {
  const warning = doc.draftReferences.length ? '<p class="risk">引用此出运的草稿须选择有效来源后重新核对。</p>' : '';
  return `<form data-form="void-shipment" data-id="${e(doc.id)}" data-version="${e(doc.version)}">
    ${dataList([['出运单号', e(doc.number)], ['出运金额', nativeAmount(doc)]])}
    <p class="muted">作废后保留原单、金额及附件，原金额从有效出运累计移除。</p>${warning}
    ${textarea(requiredLabel('作废原因'), 'reason', '', 'required')}
    ${formActions('确认作废')}</form>`;
}

export function shipmentChoices(context, saleId, selected = []) {
  const sale = context.sales.get(saleId);
  const rows = context.shipments.filter(doc => doc.status === 'active' && doc.customerId === sale?.customerId)
    .flatMap(doc => doc.lines.filter(line => line.amount > 0 && (line.saleId === saleId ||
      (doc.currency === sale.currency && context.sales.get(line.saleId)?.currency === sale.currency))).map(line => ({ doc, line })));
  const group = (items, primary) => `<ul class="source-choices" data-draft-row>${items.map(({ doc, line }) => {
    const used = !doc.availableLineIds.includes(line.id);
    return `<li><label class="check-label"><input type="checkbox" name="${primary ? 'shipmentIds' : 'otherShipmentIds'}"
      data-shipment="${e(doc.id)}" data-sale="${e(line.saleId)}" value="${e(line.id)}"${used ? ' disabled' : selected.includes(line.id) ? ' checked' : ''}>
      <span><strong>${e(doc.number)}</strong> · ${e(context.sales.get(line.saleId)?.number)}${line.itemName ? ' · ' + e(line.itemName) + ' × ' + e(line.quantity) : ''}
      · ${nativeAmount(doc, line.amount)} · ${e(doc.date)}${used ? '<span class="reason">已确认应收</span>' : ''}</span>
      </label></li>`;
  }).join('')}</ul>`;
  const own = rows.filter(({ line }) => line.saleId === saleId);
  const others = rows.filter(({ line }) => line.saleId !== saleId);
  return (own.length ? group(own, true) : '<p class="muted">此订单暂无可引用的有效出运单。可改用销售订单，或先登记出运。</p>') +
    (others.length ? `<details${others.some(({ line }) => selected.includes(line.id)) ? ' open' : ''}>
      <summary>合并同客户、同币种的其他订单</summary>${group(others, false)}</details>` : '');
}

export function adjustmentRow(item = {}) {
  return `<div class="receivable-adjustment" data-draft-row data-testid="receivable-adjustment-row">
    ${input(requiredLabel('调整金额'), 'adjustmentAmount', item.amount, 'type="number" inputmode="decimal" step="0.01" required')}
    ${input(requiredLabel('调整原因'), 'adjustmentReason', item.reason, 'required maxlength="300"')}
    ${action('移除调整', 'remove-receivable-adjustment', null, 'quiet')}
  </div>`;
}

export function orderEditor(context, saleId, adjustments) {
  return `<fieldset class="sale-form-group full-width" data-order-editor="${e(saleId)}" data-testid="receivable-order-row">
    <legend>${e(context.sales.get(saleId)?.number)} <span data-order-value></span></legend>
    <div class="receivable-adjustments" data-adjustments>${adjustments.map(adjustmentRow).join('')}</div>
    ${action('添加调整', 'add-receivable-adjustment', null, 'quiet')}
  </fieldset>`;
}

export function receivableForm(context, doc = {}, locked = false) {
  if (!context.sales.size) return '<p class="muted">请先在销售管理建立销售订单。</p>';
  const sale = context.sales.get(doc.saleId || doc.lines?.[0]?.saleId);
  const sourceType = doc.sourceType ?? 'sale';
  return `<form data-form="save-receivable" data-id="${e(doc.id)}" data-version="${e(doc.version)}"
    data-source-sale="${e(!doc.id && locked ? doc.shipmentIds?.[0] ?? doc.saleId : '')}">
    <div data-source-review>${sourceReviewNotice(doc)}</div>
    <div class="form-grid">
      ${orderField(context, sale, locked)}
      <div class="read-field"><span>客户</span><strong data-shipping-customer>${e(customer(context, sale?.customerId))}</strong></div>
      <p class="muted full-width" data-shipping-context role="status" hidden></p>
      ${input(requiredLabel('结汇单号'), 'number', doc.number, 'required maxlength="80"')}
      ${input(requiredLabel('结汇日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${select(requiredLabel('来源方式'), 'sourceType', Object.entries(sourceTypes), sourceType, 'required')}
      <fieldset class="sale-form-group full-width" data-shipment-picker${sourceType === 'shipment' ? '' : ' hidden'}>
        <legend>${requiredLabel('出运来源')}</legend><div data-shipment-choices>${shipmentChoices(context, sale?.id, doc.lines?.flatMap(row => row.sources.map(source => source.shipmentLineId)))}</div>
        <p class="field-error" data-shipment-error role="alert" tabindex="-1" hidden>请选择至少一份出运单。</p>
      </fieldset>
      ${input('币种', 'currency', doc.currency, 'readonly')}
      ${input(requiredLabel('人民币汇率'), 'rate', doc.rate, 'type="number" inputmode="decimal" min="0.000001" step="0.000001" required')}
      ${input('预计收款日期', 'expectedReceiptDate', doc.expectedReceiptDate, 'type="date"')}
      <div class="full-width" data-order-editors></div>
      <small class="full-width muted">按订单填写原币调整。加收用正数，折扣或减免用负数。</small>
      <div class="d2-reference full-width"><div data-receivable-preview role="status"></div>
        ${action('刷新来源预览', 'refresh-receivable-preview')}</div>
      ${currencyReview('已核对新币种的来源金额、汇率和全部调整')}
      ${attachmentsField(doc.attachments, '结汇附件')}
      ${textarea('备注', 'notes', doc.notes)}
    </div>${formActions(doc.sourceReviewNeeded ? '保存核对结果' : '保存草稿')}
  </form>`;
}

export function receivablePreview(doc) {
  return amountsFacts(doc) + referencesList(doc);
}

export function confirmReceivableForm(doc, context) {
  return `<form data-form="confirm-receivable" data-id="${e(doc.id)}" data-version="${e(doc.version)}">
    ${sourceReviewNotice(doc)}
    ${doc.sourceReviewNeeded && doc.editable ? action('重新核对来源', 'edit-receivable', doc.id) : ''}
    ${dataList([['结汇单号', e(doc.number)], ['币种', e(doc.currency)], ['人民币汇率', e(doc.rate)]])}
    <div class="d2-reference document-section">${amountsFacts(doc)}</div>
    <h3>引用来源</h3>${doc.lines.length > 1 ? orderBreakdown(context, doc) : sourcesTable(doc)}
    ${doc.saleId && doc.adjustments.length ? '<h3 class="document-section">金额调整</h3>' + adjustmentsTable(doc) : ''}
    ${referencesList(doc)}
    ${formActions('确认应收')}
  </form>`;
}

export function shipmentSummary(session, sale) {
  const p = session.getShipmentProgress(sale.id);
  const shipped = p.totals.map(row => money(row.amount, row.currency)).join(' · ') || money(0, p.currency);
  return `<div class="facts shipment-summary"><span>合同 ${e(p.currency)} <b>${money(sale.amount, p.currency)}</b></span>
    <span>已出运 <b data-testid="shipment-progress-shipped">${shipped}</b></span>
    <span>剩余可出 <b data-testid="shipment-progress-remaining">${p.remainingAmount === null ? '币种不同' : money(p.remainingAmount, p.currency)}</b></span>
    ${p.requiresReview ? '<span class="risk">历史出运待核对，暂不能新增出运。</span>' : ''}</div>`;
}

export function linkedShipping(session, saleId) {
  const context = shippingContext(session);
  const shipments = context.shipments.flatMap(doc => {
    const lines = saleLines(doc, saleId);
    const amount = toAmount(sumCents(lines, line => decimalUnits(line.amount, 2, '货值', { allowZero: true })));
    return lines.length ? [{ ...doc, lines, amount }] : [];
  });
  const receivables = session.listReceivables().flatMap(doc => doc.lines.filter(row => row.saleId === saleId)
    .map(row => ({ ...doc, amount: row.amount, receivableLineId: row.id })));
  const progress = context.progress(saleId);
  const sale = context.sales.get(saleId);
  const quantities = progress.mode === 'quantity' ? table(['商品', '约定数量', '已出数量', '剩余数量'],
    progress.items.map(item => `<tr><th scope="row">${e(sale.items.find(it => it.id === item.id).name)}</th>
      <td>${sale.items.find(it => it.id === item.id).quantity}</td><td>${item.shippedQuantity}</td><td>${item.remainingQuantity}</td></tr>`)) : '';
  return (quantities ? section(panel('商品出运进度', '', quantities)) : '') +
    section(panel('关联出运单', '金额仅列本订单份额。', shipmentTable(shipments, context))) +
    section(panel('关联结汇单', '', receivableTable(receivables, context, true)));
}

export function workbenchShipping(session) {
  const context = shippingContext(session);
  const receivables = session.listReceivables();
  if (session.role !== 'owner') {
    return section(panel('我的出运', '', shipmentTable(context.shipments, context))) +
      section(panel('我的结汇', '', receivableTable(receivables, context)));
  }
  const pending = receivables.filter((doc) => doc.status === 'draft');
  return pending.length ? section(panel('待确认结汇', '', receivableTable(pending, context))) : '';
}
