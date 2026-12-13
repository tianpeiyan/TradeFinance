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
    shipments: session.listShipments(),
  };
}

function relatedOrder(context, id) {
  return context.sales.has(id) ? orderLink(context.sales.get(id)) : '—';
}

function referencesList(doc) {
  const links = (doc.references ?? []).map((reference) => `<li>${receivableLink(reference)} ${statusBadge(reference.status)} <span>${nativeAmount(reference)}</span></li>`);
  return (doc.confirmedOverlap ? '<p class="risk">已有确认的结汇单覆盖此来源，请核对来源范围。</p>' : '') +
    (links.length ? `<ul class="reference-links">${links.join('')}</ul>` : '');
}

function customer(context, id) {
  return context.customers.get(id) ?? '—';
}

function compactReferences(doc) {
  if (!doc.references?.length) return '—';
  const label = doc.confirmedOverlap ? '已有确认覆盖' : doc.references.some((item) => item.status === 'confirmed') ? '已确认' : '草稿引用';
  return `<details class="shipment-reference"><summary>${label} · ${doc.references.length} 项</summary>${referencesList(doc)}</details>`;
}

function shipmentTable(rows, context) {
  return table(['出运编号', '销售订单', '客户', '制单日期', '出运金额', '折合人民币', '状态', '结汇引用'], rows.map((doc) => `
    <tr data-testid="shipment-row-${e(doc.number)}">
      <th scope="row" class="document-code">${shipmentLink(doc)}</th><td class="document-code">${relatedOrder(context, doc.saleId)}</td>
      <td>${e(customer(context, doc.customerId))}</td><td class="document-date">${e(doc.date)}</td>
      <td class="number">${nativeAmount(doc)}</td><td class="number">${money(doc.cnyAmount)}</td><td>${shipmentBadge(doc.status)}</td>
      <td>${compactReferences(doc)}</td></tr>`),
  '暂无出运单', '可从销售订单登记出运，或调整查询条件。');
}

function receivableTable(rows, context) {
  return table(['结汇编号', '销售订单', '客户', '结汇日期', '来源', '应收金额', '确认状态', '下一步'], rows.map((doc) => `
    <tr data-testid="receivable-row-${e(doc.number)}">
      <th scope="row">${receivableLink(doc)}</th><td>${relatedOrder(context, doc.saleId)}</td>
      <td>${e(customer(context, doc.customerId))}</td><td>${e(doc.date)}</td>
      <td>${sourceTypes[doc.sourceType]}${doc.sourceType === 'shipment' ? ' · ' + doc.shipmentIds.length + ' 批' : ''}</td>
      <td class="number">${nativeAmount(doc)}</td><td>${statusBadge(doc.status)}
        ${doc.sourceReviewNeeded ? '<span class="reason">来源待重新核对</span>' : ''}
        ${doc.confirmedOverlap ? '<span class="reason">来源重叠</span>' : ''}</td>
      <td>${doc.status === 'confirmed' ? '核对收付款归集' : doc.sourceReviewNeeded ? '重新核对来源' : '待确认应收'}</td></tr>`),
  '暂无结汇单', '可从销售合同或出运单生成结汇草稿。');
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
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="单据编号 / 销售订单 / 客户"></label>
    ${input(page === 'shipping' ? '制单日期' : '结汇日期', 'date', filters.date, 'type="date"')}
    ${extra}${filterActions()}
  </form>`;
}

function filterDocuments(rows, context, filters) {
  return rows.filter((doc) =>
    matches(filters.query, doc.number, context.sales.get(doc.saleId)?.number ?? '', customer(context, doc.customerId), doc.invoiceNumber) &&
    (!filters.date || filters.date === doc.date) && (!filters.status || filters.status === doc.status));
}

export function shipmentsPage(session, filters) {
  const context = shippingContext(session);
  const rows = filterDocuments(context.shipments, context, filters);
  return heading('出运管理', '记录实际交付，可为同一销售订单登记多批出运。', action('新增出运', 'new-shipment', null, 'primary')) +
    panel('出运单', '从出运详情引用已登记的交付记录。', documentFilters('shipping', filters) + filterResults(shipmentTable(rows, context)));
}

export function receivablesPage(session, filters) {
  const context = shippingContext(session);
  const rows = filterDocuments(session.listReceivables(), context, filters)
    .filter((doc) => !filters.sourceType || doc.sourceType === filters.sourceType);
  const extra = select('确认状态', 'status', [['', '全部状态'], ...Object.entries(receivableStatuses)], filters.status) +
    select('来源方式', 'sourceType', [['', '全部来源'], ...Object.entries(sourceTypes)], filters.sourceType, '', 'filter-source-type');
  return heading('结汇管理', '核对销售或出运来源，确认应收金额。', action('新建结汇', 'new-receivable', null, 'primary')) +
    panel('结汇单', '确认应收后，可登记客户到账、核销同币种应收并核对订单成本。',
      documentFilters('receivables', filters, extra) + filterResults(receivableTable(rows, context)));
}

function documentFacts(doc, context) {
  return [
    ['销售订单', relatedOrder(context, doc.saleId)], ['客户', e(customer(context, doc.customerId))],
    ['客户合同号', text(context.sales.get(doc.saleId)?.customerContractNumber)], ['业务员', roles[doc.createdBy]],
    ['原币', e(doc.currency)], ['人民币汇率', e(doc.rate)],
  ];
}

const shipmentHistoryFields = {
  status: '状态', saleId: '销售订单', customerId: '客户', number: '出运编号', date: '制单日期', amount: '出运金额',
  currency: '原币', rate: '人民币汇率', cnyAmount: '折合人民币', description: '交付概述', vessel: '船名', voyage: '航次',
  invoiceNumber: '发票号码', origin: '起运地', destination: '目的地', country: '运抵国或地区', transport: '运输方式',
  tradeTerm: '价格术语', paymentTerms: '付款方式', packaging: '包装及件数', notes: '备注', attachments: '附件',
};

function shipmentHistory(doc, context) {
  function value(record, key) {
    switch (key) {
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
  return (doc.sourceLocked ? `<p class="risk">已有确认结汇直接引用本出运，关键字段及作废已锁定。可补充船务信息。</p>${links(doc.confirmedReferences)}` : '') +
    (drafts.length ? `<p class="risk">受影响的结汇草稿需要重新核对来源。</p>${links(drafts)}` : '');
}

export function shipmentDetails(session, doc) {
  const context = shippingContext(session);
  const confirmed = (doc.references ?? []).filter((reference) => reference.status === 'confirmed');
  const actions = (doc.editable ? action(doc.sourceLocked ? '补充船务信息' : '更正出运', 'edit-shipment', doc.id, confirmed.length ? 'primary' : 'secondary') : '') +
    (doc.voidable ? action('作废出运', 'void-shipment', doc.id, 'danger') : '') +
    (doc.status === 'active' && !doc.confirmedOverlap ? action('生成结汇', 'receivable-from-shipment', doc.id, confirmed.length ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/shipping">← 返回出运管理</a>' +
    heading('出运详情', `${doc.number} · ${customer(context, doc.customerId)} · ${shipmentStatuses[doc.status]}`, `<div class="heading-actions">${actions}</div>`) +
    (confirmed.length ? `<p class="approval-note">已有确认应收：${confirmed.map(receivableLink).join('、')}。如需处理其他交付，生成结汇前请核对来源范围。</p>` : '') +
    (doc.status === 'voided' ? '<p class="risk">出运已作废。原单和历史可查，有效累计及新结汇来源仅计入有效出运。</p>' : '') +
    panel('交付信息', '金额按出运单保存的汇率折算。', filed(dataList([
      ['出运编号', e(doc.number)], ['状态', shipmentBadge(doc.status)], ['制单日期', e(doc.date)], ...documentFacts(doc, context),
      ['出运金额', nativeAmount(doc)], ['折合人民币', money(doc.cnyAmount)], ['交付概述', e(doc.description)],
    ]) + `<details class="d2-extra"><summary>运输及补充信息</summary>${dataList([
      ['发票号码', text(doc.invoiceNumber)], ['起运地', text(doc.origin)], ['目的地', text(doc.destination)],
      ['运抵国或地区', text(doc.country)], ['运输方式', text(doc.transport)], ['船名', text(doc.vessel)], ['航次', text(doc.voyage)],
      ['价格术语', text(doc.tradeTerm)],
      ['付款方式', text(doc.paymentTerms)], ['包装及件数', text(doc.packaging)], ['备注', text(doc.notes)],
    ])}</details>`)) +
    `<div class="detail-panels">
      ${panel('结汇引用', '显示本批出运或覆盖该批次的销售合同引用。', filed(shipmentDependencyMessages(doc) +
        (referencesList(doc) || '<p class="muted">暂无结汇引用。</p>')))}
      ${panel('出运附件', '随当前演示保存在此浏览器，可导出备份。', filed(contractAttachments(doc)))}
    </div>` + (doc.history.length ? section(panel('出运更正历史', '核对更正原因、经办人及前后值。', filed(shipmentHistory(doc, context)))) : '');
}

function amountsFacts(doc) {
  return dataList([
    ['来源金额', nativeAmount(doc, doc.sourceAmount)],
    ...(doc.status === 'confirmed' ? [
      ['确认前调整合计', nativeAmount(doc, doc.adjustedAmount)], ['原确认应收', nativeAmount(doc, doc.originalAmount)],
      ['确认后调整合计', nativeAmount(doc, doc.postConfirmationAdjustmentTotal)], ['当前有效应收', nativeAmount(doc)],
    ] : [
      ['调整合计', nativeAmount(doc, doc.adjustedAmount)], ['最终应收', nativeAmount(doc)],
    ]),
    ['应收折合人民币', money(doc.cnyAmount)],
  ]);
}

function sourcesTable(doc) {
  return table(['来源单据', '日期', '原币金额', '来源汇率'], doc.sources.map((source) => `
    <tr><th scope="row">${source.type === 'sale' ? orderLink(source) : shipmentLink(source)}</th>
      <td>${e(source.date)}</td><td class="number">${nativeAmount(source)}</td><td>${e(source.rate)}</td></tr>`));
}

function sourceDescription(source) {
  return `${e(source.number)} · ${nativeAmount(source)} · ${e(source.date)} · 汇率 ${e(source.rate)}${source.version ? ' · 来源版本 ' + e(source.version) : ''}`;
}

export function sourceReviewNotice(doc) {
  if (!doc.sourceReviewNeeded) return '';
  return '<p class="risk">结汇来源已变化。请重新核对来源并保存原草稿，再确认应收。</p>' +
    table(['原来源快照', '当前来源'], doc.sourceChanges.map(({ before, after, status }) =>
      `<tr><th scope="row">${sourceDescription(before)}</th>
        <td>${after ? sourceDescription(after) : status === 'voided' ? '出运已作废，请另选有效来源。' : '来源当前不可用。'}</td></tr>`));
}

function reviewedSourceHistory(doc) {
  function review(record) {
    const rows = record.adjustments.map(({ amount, reason }) => `${nativeAmount(record, amount)}（${e(reason)}）`);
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

export function receivableDetails(session, doc) {
  const context = shippingContext(session);
  const canCollect = session.role === 'owner' && doc.status === 'confirmed';
  const reviewFirst = canCollect && session.getCollectionCandidates(doc.id).some(x=>x.kind==='receipt' && x.eligible);
  const pendingReceipt = canCollect && session.getReceivableFinancials(doc.id).outstandingAmount > 0;
  const actions = (doc.editable ? action(doc.sourceReviewNeeded ? '重新核对来源' : '编辑草稿', 'edit-receivable', doc.id) : '') +
    (doc.confirmable ? action('确认应收', 'open-confirm-receivable', doc.id, 'primary') : '') +
    (canCollect ? action('调整应收', 'open-receivable-adjustment', doc.id) : '') +
    (canCollect ? action('核对归集', 'review-cash-collections', doc.id, pendingReceipt && !reviewFirst ? 'secondary' : 'primary') : '') +
    (pendingReceipt ? action('登记收款', 'receipt-from-receivable', doc.id, reviewFirst?'secondary':'primary') : '');
  return '<a class="back-link" href="#/receivables">← 返回结汇管理</a>' +
    heading('结汇详情', `${doc.number} · ${customer(context, doc.customerId)} · ${receivableStatuses[doc.status]}`, `<div class="heading-actions">${actions}</div>`) +
    (doc.sourceReviewNeeded ? section(panel('来源待重新核对', '对比保存时与当前的来源。', sourceReviewNotice(doc))) : '') +
    (canCollect ? receivableCash(session, doc) : '') +
    section(panel('结汇信息', '应收按结汇单独立保存的汇率折算。', filed(dataList([
      ['结汇编号', e(doc.number)], ['确认状态', statusBadge(doc.status)], ...documentFacts(doc, context),
      ['结汇日期', e(doc.date)], ['发票号码', text(doc.invoiceNumber)], ['预计收款日期', text(doc.expectedReceiptDate)],
      ['结汇方式', text(doc.settlementMethod)], ['备注', text(doc.notes)],
      ...(doc.status === 'confirmed' ? [['确认人', roles[doc.confirmedBy]], ['确认时间', e(new Date(doc.confirmedAt).toLocaleString('zh-CN'))]] : []),
    ]) + referencesList(doc)))) +
    section(panel('应收金额', '查看原币及人民币金额。', filed(amountsFacts(doc)))) +
    section(panel('引用来源', sourceTypes[doc.sourceType], sourcesTable(doc))) +
    (doc.sourceHistory.length ? section(panel('来源核对历史', '查看原草稿引用和重新核对后的版本。', filed(reviewedSourceHistory(doc)))) : '') +
    section(panel(doc.status === 'confirmed' ? '确认前金额调整' : '金额调整', '每项调整保留原因和带符号的金额。', adjustmentsTable(doc))) +
    (doc.status === 'confirmed' ? section(panel('确认后应收调整', '按原确认汇率调整当前应收。', confirmedAdjustmentHistory(doc, canCollect))) : '') +
    section(panel('结汇附件', '点击文件名下载附件。', filed(contractAttachments(doc))));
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
    <label class="check-label"><input type="checkbox" name="currencyReviewed" disabled required> ${label}</label>
  </div>`;
}

export function shipmentForm(context, sale, doc) {
  if (!doc && !context.sales.size) return '<p class="muted">请先在销售管理建立销售订单。</p>';
  const currency = doc?.currency ?? sale?.currency ?? 'CNY';
  const locked = doc?.sourceLocked ? ' disabled' : '';
  const fixedOrder = doc ? doc.orderLocked || !context.sales.has(doc.saleId) : Boolean(sale);
  return `<form data-form="save-shipment" data-source-sale="${e(sale?.id)}" data-id="${e(doc?.id)}" data-version="${e(doc?.version)}">
  ${doc ? shipmentDependencyMessages(doc, true) : ''}<div class="form-grid">
    ${orderField(context, sale, fixedOrder)}
    <div class="read-field"><span>客户</span><strong data-shipping-customer>${e(customer(context, doc?.customerId ?? sale?.customerId))}</strong></div>
    <p class="muted full-width" data-shipping-context role="status" hidden></p>
    ${input(requiredLabel('出运编号'), 'number', doc?.number, 'required maxlength="80"' + locked)}
    ${input(requiredLabel('制单日期'), 'date', doc?.date ?? today(), 'type="date" required' + locked)}
    ${input(requiredLabel('出运金额'), 'amount', doc?.amount, 'type="number" inputmode="decimal" min="0.01" step="0.01" required' + locked)}
    ${select(requiredLabel('币种'), 'currency', currencies.map((code) => [code, code]), currency, 'data-currency required' + locked)}
    ${input(requiredLabel('人民币汇率'), 'rate', doc?.rate ?? sale?.rate ?? 1, 'type="number" min="0.000001" step="0.000001" required' + (currency === 'CNY' ? ' readonly' : '') + locked)}
    ${currencyReview('已核对新币种的出运金额及汇率')}
    ${textarea('交付概述', 'description', doc?.description, '')}
    ${attachmentsField([], doc ? '补充出运附件' : '出运附件')}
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
    </div></details>
    ${doc ? textarea(requiredLabel('更正原因'), 'reason', '', 'required') : ''}
  </div>${formActions(doc ? '保存更正' : '保存')}</form>`;
}

export function voidShipmentForm(doc) {
  const warning = doc.draftReferences.length ? '<p class="risk">引用此出运的草稿须选择有效来源后重新核对。</p>' : '';
  return `<form data-form="void-shipment" data-id="${e(doc.id)}" data-version="${e(doc.version)}">
    ${dataList([['出运编号', e(doc.number)], ['出运金额', nativeAmount(doc)]])}
    <p class="muted">作废后保留原单、金额及附件，原金额从有效出运累计移除。</p>${warning}
    ${textarea(requiredLabel('作废原因'), 'reason', '', 'required')}
    ${formActions('确认作废')}</form>`;
}

export function shipmentChoices(context, saleId, selected = []) {
  const rows = context.shipments.filter((doc) => doc.saleId === saleId && doc.status === 'active');
  if (!rows.length) return '<p class="muted">此订单暂无可引用的有效出运单。可改用销售合同，或先登记出运。</p>';
  return `<ul class="source-choices" data-draft-row>${rows.map((doc) => `<li>
    <label class="check-label"><input type="checkbox" name="shipmentIds" value="${e(doc.id)}"${doc.confirmedOverlap ? ' disabled' : selected.includes(doc.id) ? ' checked' : ''}>
      <span><strong>${e(doc.number)}</strong> · ${nativeAmount(doc)} · ${e(doc.date)}
        ${doc.confirmedOverlap ? '<span class="reason">已有结汇覆盖</span>' : ''}</span>
    </label>
  </li>`).join('')}</ul>`;
}

export function adjustmentRow(item = {}) {
  return `<div class="receivable-adjustment" data-draft-row data-testid="receivable-adjustment-row">
    ${input(requiredLabel('调整金额'), 'adjustmentAmount', item.amount, 'type="number" inputmode="decimal" step="0.01" required')}
    ${input(requiredLabel('调整原因'), 'adjustmentReason', item.reason, 'required maxlength="300"')}
    ${action('移除调整', 'remove-receivable-adjustment', null, 'quiet')}
  </div>`;
}

export function invoiceReference(shipments) {
  const numbers = [...new Set(shipments.map((item) => item.invoiceNumber || ''))];
  const suggested = numbers.length === 1 ? numbers[0] : '';
  const choices = numbers.filter(Boolean);
  const sources = shipments.map((item) => e(item.number) + ' · ' + e(item.invoiceNumber || '未填发票号'));
  const note = suggested ? '可引用出运发票号，保存前请核对。'
    : !choices.length ? '出运未填写发票号，可手动填写。'
      : '出运发票号不一致或不完整，请选择适用号码或手动填写。';
  const buttons = choices.map((number) =>
    `<button type="button" class="button secondary" data-action="use-invoice" value="${e(number)}">使用 ${e(number)}</button>`);
  return { suggested, html: shipments.length
    ? `<p>发票来源 · ${sources.join('、')}</p><p>${note}</p>${buttons.join(' ')}` : '' };
}

export function receivableForm(context, doc = {}, locked = false) {
  if (!context.sales.size) return '<p class="muted">请先在销售管理建立销售订单。</p>';
  const sale = context.sales.get(doc.saleId);
  const sourceType = doc.sourceType ?? 'sale';
  return `<form data-form="save-receivable" data-id="${e(doc.id)}" data-version="${e(doc.version)}"
    data-source-sale="${e(!doc.id && locked ? doc.shipmentIds?.[0] ?? doc.saleId : '')}">
    <div data-source-review>${sourceReviewNotice(doc)}</div>
    <div class="form-grid">
      ${orderField(context, sale, locked)}
      <div class="read-field"><span>客户</span><strong data-shipping-customer>${e(customer(context, sale?.customerId))}</strong></div>
      <p class="muted full-width" data-shipping-context role="status" hidden></p>
      ${input(requiredLabel('结汇编号'), 'number', doc.number, 'required maxlength="80"')}
      ${input(requiredLabel('结汇日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${select(requiredLabel('来源方式'), 'sourceType', Object.entries(sourceTypes), sourceType, 'required')}
      ${input('发票号码', 'invoiceNumber', doc.invoiceNumber, 'maxlength="80" aria-describedby="invoice-source"')}
      <div class="d2-reference full-width" id="invoice-source" data-invoice-source aria-live="polite" hidden></div>
      <fieldset class="sale-form-group full-width" data-shipment-picker${sourceType === 'shipment' ? '' : ' hidden'}>
        <legend>${requiredLabel('出运来源')}</legend><div data-shipment-choices>${shipmentChoices(context, doc.saleId, doc.shipmentIds)}</div>
        <p class="field-error" data-shipment-error role="alert" tabindex="-1" hidden>请选择至少一份出运单。</p>
      </fieldset>
      ${input('币种', 'currency', doc.currency, 'readonly')}
      ${input(requiredLabel('人民币汇率'), 'rate', doc.rate, 'type="number" inputmode="decimal" min="0.000001" step="0.000001" required')}
      ${input('预计收款日期', 'expectedReceiptDate', doc.expectedReceiptDate, 'type="date"')}
      ${input('结汇方式', 'settlementMethod', doc.settlementMethod, 'maxlength="150"')}
      <fieldset class="sale-form-group full-width">
        <legend>金额调整</legend>
        <small>加收用正数，折扣或减免用负数，按结汇原币填写。</small>
        <div class="receivable-adjustments" data-adjustments>${(doc.adjustments ?? []).map(adjustmentRow).join('')}</div>
        ${action('添加调整', 'add-receivable-adjustment')}
      </fieldset>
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

export function confirmReceivableForm(doc) {
  return `<form data-form="confirm-receivable" data-id="${e(doc.id)}" data-version="${e(doc.version)}">
    ${sourceReviewNotice(doc)}
    ${doc.sourceReviewNeeded && doc.editable ? action('重新核对来源', 'edit-receivable', doc.id) : ''}
    ${dataList([['结汇编号', e(doc.number)], ['结汇币种', e(doc.currency)], ['人民币汇率', e(doc.rate)]])}
    <div class="d2-reference document-section">${amountsFacts(doc)}</div>
    <h3>引用来源</h3>${sourcesTable(doc)}
    ${doc.adjustments.length ? '<h3 class="document-section">金额调整</h3>' + adjustmentsTable(doc) : ''}
    ${referencesList(doc)}
    <p class="muted document-section">确认后计入应收汇总。实际收款由收款业务登记。</p>
    ${formActions('确认应收')}
  </form>`;
}

export function linkedShipping(session, saleId) {
  const context = shippingContext(session);
  const shipments = context.shipments.filter((doc) => doc.saleId === saleId);
  const receivables = session.listReceivables().filter((doc) => doc.saleId === saleId);
  return section(panel('关联出运单', '查看分批交付与来源引用。', shipmentTable(shipments, context))) +
    section(panel('关联结汇单', '按确认状态查看订单应收。', receivableTable(receivables, context)));
}

export function workbenchShipping(session) {
  const context = shippingContext(session);
  const receivables = session.listReceivables();
  if (session.role !== 'owner') {
    return section(panel('我的出运', '查看本人登记的交付资料。', shipmentTable(context.shipments, context))) +
      section(panel('我的结汇', '查看草稿、来源与确认结果。', receivableTable(receivables, context)));
  }
  const pending = receivables.filter((doc) => doc.status === 'draft');
  return pending.length ? section(panel('待确认结汇', '进入详情核对来源、调整与最终应收。', receivableTable(pending, context))) : '';
}
