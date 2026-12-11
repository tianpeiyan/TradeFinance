import { currencies, roles, today } from './demo-session.mjs';
import { receivableStatuses, sourceTypes } from './shipment-receivables.mjs';
import { receivableCash } from './cash-views.mjs';
import {
  action, contractAttachments, dataList, e, filterActions, filterResults, heading, matches, money, options,
  orderLink, panel, requiredLabel, table, text,
} from './view-components.mjs';

const section = (content) => `<div class="document-section">${content}</div>`;
const filed = (content) => `<div class="panel-body">${content}</div>`;
const shipmentLink = (doc) => `<a class="record-link" href="#/shipping/${e(doc.id)}">${e(doc.number)}</a>`;
const receivableLink = (doc) => `<a class="record-link" href="#/receivables/${e(doc.id)}">${e(doc.number)}</a>`;
const statusBadge = (status) => `<span class="badge ${status === 'confirmed' ? 'approved' : 'draft'}">${receivableStatuses[status]}</span>`;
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
  return (doc.confirmedOverlap ? '<p class="risk">已有已确认结汇覆盖此来源，请核对来源范围。</p>' : '') +
    (links.length ? `<ul class="reference-links">${links.join('')}</ul>` : '');
}

function customer(context, id) {
  return context.customers.get(id) ?? '—';
}

function shipmentTable(rows, context) {
  return table(['出运编号', '销售订单', '客户', '制单日期', '出运金额', '折合人民币', '结汇引用'], rows.map((doc) => `
    <tr data-testid="shipment-row-${e(doc.number)}">
      <th scope="row">${shipmentLink(doc)}</th><td>${relatedOrder(context, doc.saleId)}</td>
      <td>${e(customer(context, doc.customerId))}</td><td>${e(doc.date)}</td>
      <td class="number">${nativeAmount(doc)}</td><td class="number">${money(doc.cnyAmount)}</td>
      <td>${referencesList(doc) || '—'}</td></tr>`),
  '暂无出运单', '可从销售订单登记出运，或调整查询条件。');
}

function receivableTable(rows, context) {
  return table(['结汇编号', '销售订单', '客户', '结汇日期', '来源', '应收金额', '确认状态', '认领'], rows.map((doc) => `
    <tr data-testid="receivable-row-${e(doc.number)}">
      <th scope="row">${receivableLink(doc)}</th><td>${relatedOrder(context, doc.saleId)}</td>
      <td>${e(customer(context, doc.customerId))}</td><td>${e(doc.date)}</td>
      <td>${sourceTypes[doc.sourceType]}${doc.sourceType === 'shipment' ? ' · ' + doc.shipmentIds.length + ' 批' : ''}</td>
      <td class="number">${nativeAmount(doc)}</td><td>${statusBadge(doc.status)}
        ${doc.confirmedOverlap ? '<span class="reason">来源重叠</span>' : ''}</td>
      <td>${doc.status === 'confirmed' ? '后续阶段可认领' : '待确认'}</td></tr>`),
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
    panel('结汇单', '已确认金额进入财务看板，收款将在后续阶段登记。',
      documentFilters('receivables', filters, extra) + filterResults(receivableTable(rows, context)));
}

function documentFacts(doc, context) {
  return [
    ['销售订单', relatedOrder(context, doc.saleId)], ['客户', e(customer(context, doc.customerId))],
    ['客户合同号', text(context.sales.get(doc.saleId)?.customerContractNumber)], ['业务员', roles[doc.createdBy]],
    ['原币', e(doc.currency)], ['人民币汇率', e(doc.rate)],
  ];
}

export function shipmentDetails(session, doc) {
  const context = shippingContext(session);
  return '<a class="back-link" href="#/shipping">← 返回出运管理</a>' +
    heading('出运详情', '核对交付信息及结汇引用。', action('生成结汇', 'receivable-from-shipment', doc.id, 'primary')) +
    panel('交付信息', '金额按出运单保存的汇率折算。', filed(dataList([
      ['出运编号', e(doc.number)], ['制单日期', e(doc.date)], ...documentFacts(doc, context),
      ['出运金额', nativeAmount(doc)], ['折合人民币', money(doc.cnyAmount)], ['交付概述', e(doc.description)],
    ]) + `<details class="d2-extra"><summary>运输及补充信息</summary>${dataList([
      ['发票号码', text(doc.invoiceNumber)], ['起运地', text(doc.origin)], ['目的地', text(doc.destination)],
      ['运抵国或地区', text(doc.country)], ['运输方式', text(doc.transport)], ['价格术语', text(doc.tradeTerm)],
      ['付款方式', text(doc.paymentTerms)], ['包装及件数', text(doc.packaging)], ['备注', text(doc.notes)],
    ])}</details>`)) +
    `<div class="detail-panels">
      ${panel('结汇引用', '显示本批出运或覆盖该批次的销售合同引用。', filed(referencesList(doc) || '<p class="muted">暂无结汇引用。</p>'))}
      ${panel('出运附件', '可查看本会话上传的交付资料。', filed(contractAttachments(doc)))}
    </div>`;
}

function amountsFacts(doc) {
  return dataList([
    ['来源金额', nativeAmount(doc, doc.sourceAmount)], ['调整合计', nativeAmount(doc, doc.adjustedAmount)],
    ['最终应收', nativeAmount(doc)], ['应收折合人民币', money(doc.cnyAmount)],
  ]);
}

function sourcesTable(doc) {
  return table(['来源单据', '日期', '原币金额', '来源汇率'], doc.sources.map((source) => `
    <tr><th scope="row">${source.type === 'sale' ? orderLink(source) : shipmentLink(source)}</th>
      <td>${e(source.date)}</td><td class="number">${nativeAmount(source)}</td><td>${e(source.rate)}</td></tr>`));
}

function adjustmentsTable(doc) {
  return table(['调整原因', '调整金额'], doc.adjustments.map((adjustment) => `
    <tr><th scope="row">${e(adjustment.reason)}</th><td class="number">${nativeAmount(doc, adjustment.amount)}</td></tr>`),
  '暂无金额调整', '最终应收金额等于来源金额。');
}

export function receivableDetails(session, doc) {
  const context = shippingContext(session);
  const canCollect = session.role === 'owner' && doc.status === 'confirmed';
  const actions = (doc.editable ? action('编辑草稿', 'edit-receivable', doc.id) : '') +
    (doc.confirmable ? action('确认结汇', 'open-confirm-receivable', doc.id, 'primary') : '') +
    (canCollect ? action('核对归集', 'review-cash-collections', doc.id, 'primary') : '');
  return '<a class="back-link" href="#/receivables">← 返回结汇管理</a>' +
    heading('结汇详情', '核对出运或销售来源、调整依据及应收金额。', `<div class="heading-actions">${actions}</div>`) +
    (canCollect ? receivableCash(session, doc) : '') +
    section(panel('结汇信息', '应收按结汇单独立保存的汇率折算。', filed(dataList([
      ['结汇编号', e(doc.number)], ['确认状态', statusBadge(doc.status)], ...documentFacts(doc, context),
      ['结汇日期', e(doc.date)], ['发票号码', text(doc.invoiceNumber)], ['预计收款日期', text(doc.expectedReceiptDate)],
      ['结汇方式', text(doc.settlementMethod)], ['备注', text(doc.notes)],
      ...(doc.status === 'confirmed' ? [['确认人', roles[doc.confirmedBy]], ['确认时间', e(new Date(doc.confirmedAt).toLocaleString('zh-CN'))]] : []),
    ]) + referencesList(doc)))) +
    section(panel('应收金额', '查看原币及人民币金额。', filed(amountsFacts(doc)))) +
    section(panel('引用来源', sourceTypes[doc.sourceType], sourcesTable(doc))) +
    section(panel('金额调整', '每项调整保留原因和带符号的金额。', adjustmentsTable(doc))) +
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

export function shipmentForm(context, sale) {
  if (!context.sales.size) return '<p class="muted">请先在销售管理建立销售订单。</p>';
  const currency = sale?.currency ?? 'CNY';
  return `<form data-form="save-shipment" data-source-sale="${e(sale?.id)}"><div class="form-grid">
    ${orderField(context, sale, Boolean(sale))}
    <div class="read-field"><span>客户</span><strong data-shipping-customer>${e(customer(context, sale?.customerId))}</strong></div>
    ${input(requiredLabel('出运编号'), 'number', '', 'required maxlength="80"')}
    ${input(requiredLabel('制单日期'), 'date', today(), 'type="date" required')}
    ${input(requiredLabel('出运金额'), 'amount', '', 'type="number" inputmode="decimal" min="0.01" step="0.01" required')}
    ${select(requiredLabel('币种'), 'currency', currencies.map((code) => [code, code]), currency, 'data-currency required')}
    ${input(requiredLabel('人民币汇率'), 'rate', sale?.rate ?? 1, 'type="number" min="0.000001" step="0.000001" required' + (currency === 'CNY' ? ' readonly' : ''))}
    ${textarea(requiredLabel('交付概述'), 'description', '', 'required')}
    ${attachmentsField([], '出运附件')}
    <details class="d2-extra full-width"><summary>运输及补充信息</summary><div class="form-grid">
      ${input('发票号码', 'invoiceNumber', '', 'maxlength="80"')}
      ${input('价格术语', 'tradeTerm', '', 'maxlength="80"')}
      ${input('起运地', 'origin', '', 'maxlength="120"')}
      ${input('目的地', 'destination', '', 'maxlength="120"')}
      ${input('运抵国或地区', 'country', '', 'maxlength="120"')}
      ${input('运输方式', 'transport', '', 'maxlength="80"')}
      ${input('付款方式', 'paymentTerms', sale?.paymentTerms, 'maxlength="200"')}
      ${input('包装及件数', 'packaging', '', 'maxlength="160"')}
      ${textarea('备注', 'notes')}
    </div></details>
  </div>${formActions('保存')}</form>`;
}

export function shipmentChoices(context, saleId, selected = []) {
  const rows = context.shipments.filter((doc) => doc.saleId === saleId);
  if (!rows.length) return '<p class="muted">此订单暂无可查看的出运单。可改用销售合同，或先登记出运。</p>';
  return `<ul class="source-choices">${rows.map((doc) => `<li>
    <label class="check-label"><input type="checkbox" name="shipmentIds" value="${e(doc.id)}"${selected.includes(doc.id) ? ' checked' : ''}>
      <span><strong>${e(doc.number)}</strong> · ${nativeAmount(doc)} · ${e(doc.date)}
        ${doc.confirmedOverlap ? '<span class="reason">已有结汇覆盖</span>' : ''}</span>
    </label>
  </li>`).join('')}</ul>`;
}

export function adjustmentRow(item = {}) {
  return `<div class="receivable-adjustment" data-testid="receivable-adjustment-row">
    ${input(requiredLabel('调整金额'), 'adjustmentAmount', item.amount, 'type="number" inputmode="decimal" step="0.01" required')}
    ${input(requiredLabel('调整原因'), 'adjustmentReason', item.reason, 'required maxlength="300"')}
    ${action('移除调整', 'remove-receivable-adjustment', null, 'quiet')}
  </div>`;
}

export function receivableForm(context, doc = {}, locked = false) {
  if (!context.sales.size) return '<p class="muted">请先在销售管理建立销售订单。</p>';
  const sale = context.sales.get(doc.saleId);
  const sourceType = doc.sourceType ?? 'sale';
  return `<form data-form="save-receivable" data-id="${e(doc.id)}">
    <div class="form-grid">
      ${orderField(context, sale, locked)}
      <div class="read-field"><span>客户</span><strong data-shipping-customer>${e(customer(context, sale?.customerId))}</strong></div>
      ${input(requiredLabel('结汇编号'), 'number', doc.number, 'required maxlength="80"')}
      ${input(requiredLabel('结汇日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${select(requiredLabel('来源方式'), 'sourceType', Object.entries(sourceTypes), sourceType, 'required')}
      ${input('发票号码', 'invoiceNumber', doc.invoiceNumber, 'maxlength="80"')}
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
      <div class="d2-reference full-width" data-receivable-preview role="status"></div>
      ${attachmentsField(doc.attachments, '结汇附件')}
      ${textarea('备注', 'notes', doc.notes)}
    </div>${formActions('保存草稿')}
  </form>`;
}

export function receivablePreview(doc) {
  return amountsFacts(doc) + referencesList(doc);
}

export function confirmReceivableForm(doc) {
  return `<form data-form="confirm-receivable" data-id="${e(doc.id)}">
    ${dataList([['结汇编号', e(doc.number)], ['结汇币种', e(doc.currency)], ['人民币汇率', e(doc.rate)]])}
    <div class="d2-reference document-section">${amountsFacts(doc)}</div>
    <h3>引用来源</h3>${sourcesTable(doc)}
    ${doc.adjustments.length ? '<h3 class="document-section">金额调整</h3>' + adjustmentsTable(doc) : ''}
    ${referencesList(doc)}
    <p class="muted document-section">确认后计入应收汇总。实际收款由收款业务登记。</p>
    ${formActions('确认结汇')}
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
  return section(panel('待确认结汇', '进入详情核对来源、调整与最终应收。',
    receivableTable(receivables.filter((doc) => doc.status === 'draft'), context)));
}
