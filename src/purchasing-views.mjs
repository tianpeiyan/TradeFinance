import { collectionLabels } from './actual-payments.mjs';
import { currencies, roles, saleStatuses, today } from './demo-session.mjs';
import { paymentStatuses, paymentTypes, unapprovedSaleMessage } from './purchase-payment.mjs';
import { actualPaymentsTable, fundLink, recordLink } from './cash-views.mjs';
import { paymentIdentityFields } from './payment-identity-ui.mjs';
import { bankReferenceOf, fundLabel } from './cash-values.mjs';
import { paymentLineLabel } from './payment-line-ui.mjs';
import { decimalUnits } from './money.mjs';
import {
  action, approvalForm, badge, contractAttachments, dataList, dateTime, e, filterActions, filterResults,
  heading, history, matches, money, options, orderLink, panel, rejectionNotice, requiredLabel, table, text,
} from './view-components.mjs';

const purchaseLink = (purchase) => `<a class="record-link" href="#/purchasing/${e(purchase.id)}">${e(purchase.number)}</a>`;
const paymentLink = (payment) => `<a class="record-link" href="#/payments/${e(payment.id)}">${e(payment.number)}</a>`;
const documentMoney = (doc, amount = doc.amount) => money(amount, doc.currency);
const paymentProgress = (doc) => `<span class="badge ${doc.paymentStatus === 'paid' ? 'approved' : 'pending'}">${paymentStatuses[doc.paymentStatus]}</span>`;
const group = (html) => `<div class="d2-section">${html}</div>`;
const filed = (content) => `<div class="panel-body">${content}</div>`;

export function purchasingContext(session) {
  return {
    sales: new Map(session.listSales().map((sale) => [sale.id, sale])),
    purchases: new Map(session.listPurchases().map((purchase) => [purchase.id, purchase])),
    parties: new Map(session.listCustomers().map((party) => [party.id, party])),
  };
}

const partyName = (context, id) => context.parties.get(id)?.name ?? '—';
const saleName = (context, id) => context.sales.get(id)?.number ?? '';
const purchaseName = (context, id) => context.purchases.get(id)?.number ?? '';
const relatedSale = (context, id) => context.sales.has(id) ? orderLink(context.sales.get(id)) : '—';
const relatedPurchase = (context, id) => context.purchases.has(id) ? purchaseLink(context.purchases.get(id)) : '—';

function uniqueSales(context, doc, linked = true) {
  const ids = [...new Set(doc.lines.map((line) => line.saleId).filter(Boolean))];
  return ids.map((id) => linked ? relatedSale(context, id) : saleName(context, id)).filter(Boolean).join('、') || '—';
}

function purchaseStatus(doc) {
  return badge(doc.status) + (doc.rejectionReason ? `<span class="reason">${e(doc.rejectionReason)}</span>` : '');
}

function purchaseTable(rows, context) {
  return table(['采购合同编号', '销售订单', '供应商', '签约日期', '合同金额', '已付货款', '状态'], rows.map((doc) => `
    <tr data-testid="purchase-row-${e(doc.number)}">
      <th scope="row">${purchaseLink(doc)}</th><td>${relatedSale(context, doc.saleId)}</td>
      <td>${e(partyName(context, doc.supplierId))}</td><td>${e(doc.date)}</td>
      <td class="number">${documentMoney(doc)}</td><td class="number">${documentMoney(doc, doc.paidAmount)}</td>
      <td>${purchaseStatus(doc)}</td></tr>`), '暂无采购合同', '从销售订单新增采购，或调整筛选条件。');
}

function allocationStatus(doc) {
  const mixed = doc.lines.some((line) => line.type === 'indirect') && doc.collectionStatus !== 'notApplicable';
  return collectionLabels[doc.collectionStatus] + (mixed ? ' · 间接费用不适用' : '');
}

function paymentTable(rows, context) {
  return table(['付款申请编号', '收款方', '销售订单', '性质', '申请金额', '已付 / 待付', '审批 / 实付', '归集'], rows.map((doc) => `
    <tr data-testid="payment-row-${e(doc.number)}">
      <th scope="row">${paymentLink(doc)}</th><td>${e(partyName(context, doc.payeeId))}</td>
      <td>${uniqueSales(context, doc)}</td><td>${[...new Set(doc.lines.map((line) => paymentTypes[line.type]))].join('、')}</td>
      <td class="number">${documentMoney(doc)}</td>
      <td class="number">${documentMoney(doc, doc.paidAmount)}<br>${doc.status === 'approved' ? documentMoney(doc, doc.remainingAmount) : '—'}</td>
      <td>${purchaseStatus(doc)} ${paymentProgress(doc)}</td><td>${allocationStatus(doc)}</td></tr>`),
  '暂无付款申请', '可新建申请，或从采购合同发起货款申请。');
}

function choose(label, name, entries, value, attributes = '') {
  return `<div class="field"><label for="d2-${name}">${label}</label>
    <select id="d2-${name}" name="${name}" ${attributes}>${options(entries, value)}</select></div>`;
}

export function purchasingPage(session, filters) {
  const context = purchasingContext(session);
  const rows = [...context.purchases.values()].filter((doc) =>
    matches(filters.query, doc.number, partyName(context, doc.supplierId), saleName(context, doc.saleId)) &&
    (!filters.status || doc.status === filters.status));
  const search = `<form class="filters" data-form="filter-purchasing">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="采购编号 / 销售订单 / 供应商"></label>
    ${choose('审批状态', 'status', [['', '全部状态'], ...Object.entries(saleStatuses)], filters.status)}
    ${filterActions()}
  </form>`;
  return heading('采购管理', '按销售订单管理采购合同、审批与货款。', action('新增采购', 'new-purchase', null, 'primary')) +
    panel('采购合同', '点击采购合同进入付款申请及实付记录。', search + filterResults(purchaseTable(rows, context)));
}

export function paymentsPage(session, filters) {
  const context = purchasingContext(session);
  const owner = session.role === 'owner';
  const actual = owner ? session.listActualPayments() : [];
  const rows = session.listPaymentApplications().filter((doc) =>
    matches(filters.query, doc.number, partyName(context, doc.payeeId), uniqueSales(context, doc, false),
      ...doc.lines.map(({ purchaseId }) => purchaseName(context, purchaseId))) &&
    (!filters.status || doc.status === filters.status) &&
    (!filters.type || doc.lines.some(({ type }) => type === filters.type)) &&
    (!filters.paymentStatus || doc.paymentStatus === filters.paymentStatus) &&
    (!filters.allocation || collectionLabels[doc.collectionStatus] === filters.allocation) &&
    (!filters.date || doc.date === filters.date));
  const search = `<form class="filters" data-form="filter-payments">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="${owner ? '申请号 / 登记号 / 银行参考号' : '申请编号 / 收款方 / 订单'}"></label>
    ${choose('付款性质', 'type', [['', '全部性质'], ...Object.entries(paymentTypes)], filters.type)}
    ${choose('审批状态', 'status', [['', '全部状态'], ...Object.entries(saleStatuses)], filters.status)}
    ${choose('实付状态', 'paymentStatus', [['', '全部状态'], ...Object.entries(paymentStatuses)], filters.paymentStatus)}
    ${choose('归集状态', 'allocation', [['', '全部状态'], ...['待实付',
      ...(owner ? ['待正式归集', '部分归集', '已归集'] : []), '不适用'].map((status) => [status, status])], filters.allocation)}
    <label>申请日期<input name="date" type="date" value="${e(filters.date)}"></label>
    ${filterActions()}
  </form>`;
  const visibleActual = actual.filter((doc) => matches(filters.query, doc.number || doc.id, bankReferenceOf(doc), doc.payeeName,
    ...doc.allocations.map((share) => saleName(context, share.saleId))));
  return heading('付款管理', '跟踪申请、审批、实际付款及归属。', `<div class="heading-actions">
    ${owner ? action('补录实际付款', 'new-exceptional-payment') : ''}
    ${action('新建付款申请', 'new-payment', null, 'primary')}</div>`) +
    panel('付款申请', owner ? '搜索同时作用于两张表。性质、审批、实付、归集状态和申请日期仅筛选付款申请。' : '筛选自己有权查看的付款申请。', search) +
    filterResults(panel('申请明细', `付款申请 ${rows.length} 条 · 点击编号查看审批和付款进度。`, paymentTable(rows, context)) +
      (owner ? group(panel('实际付款', `实际付款 ${visibleActual.length} 条 · 可搜索登记号、银行参考号、收款方或订单，包含普通实付及补录。`,
        actualPaymentsTable(visibleActual))) : ''));
}

function purchaseStats(doc) {
  return dataList([
    ['累计申请', documentMoney(doc, doc.requestedAmount)], ['申请占用', documentMoney(doc, doc.occupiedAmount)],
    ['已付货款', documentMoney(doc, doc.paidAmount)], ['合同未付', doc.status === 'approved' ? documentMoney(doc, doc.unpaidAmount) : '—'],
    ...(doc.status === 'approved' ? [
      ['批准未执行', documentMoney(doc, doc.approvedRemainingAmount)], ['超合同已付', documentMoney(doc, doc.overpaidAmount)],
    ] : []),
  ]) + (doc.overpayRisk ? '<p class="risk">累计付款和申请占用超过采购合同金额，请核对超付风险。</p>' : '');
}

export function purchaseSaleStatus(status) {
  return `<strong>关联销售当前状态</strong> ${status ? badge(status) : '<span class="muted">请选择销售订单</span>'}`;
}

function purchaseUpstream(status) {
  return `<div class="purchase-upstream full-width" data-testid="purchase-upstream-status">${purchaseSaleStatus(status)}</div>
    <p class="muted full-width" data-purchase-upstream-notice role="status"></p>`;
}

function purchaseException(record) {
  if (!record) return '';
  return `<section class="purchase-exception" data-testid="purchase-approval-exception">
    <h3>提前采购记录</h3>
    ${dataList([
      ['确认人', roles[record.approvedBy]],
      ['确认时间', `<time datetime="${e(record.approvedAt)}">${dateTime(record.approvedAt)}</time>`],
      ['确认时销售状态', badge(record.saleStatusAtApproval)],
      ['提前采购原因', e(record.reason)],
    ])}
  </section>`;
}

function purchaseFactSheet(doc, context) {
  return purchaseUpstream(doc.saleStatus) + purchaseException(doc.approvalException) + dataList([
    ['采购合同编号', e(doc.number)], ['关联销售订单', relatedSale(context, doc.saleId)],
    ['供应商', e(partyName(context, doc.supplierId))], ['签约日期', e(doc.date)],
    ['业务员', roles[doc.createdBy]], ['采购合同金额', documentMoney(doc)], ['人民币汇率', e(doc.rate)],
    ['合同折合人民币', money(doc.cnyAmount)], ['定金比例', doc.depositRate == null ? '—' : e(doc.depositRate) + '%'],
    ['约定定金金额', doc.depositAmount == null ? '—' : documentMoney(doc, doc.depositAmount)],
    ['采购内容', text(doc.description)], ['审批状态', purchaseStatus(doc)],
  ]) + `<details class="d2-extra"><summary>交付及联系信息</summary>${dataList([
    ['联系人', text(doc.contact)], ['邮箱', text(doc.email)], ['交货日', text(doc.deliveryDate)], ['交货地点', text(doc.deliveryPlace)],
    ['跟单员', text(doc.coordinator)], ['需要开票', doc.invoiceRequired ? '是' : '否'], ['备注', text(doc.notes)],
  ])}</details>`;
}

export function purchaseDetails(session, doc) {
  const context = purchasingContext(session);
  const approved = doc.status === 'approved';
  const paid = approved && doc.unpaidAmount <= 0;
  const owner = session.role === 'owner';
  const actualRows = owner ? session.listActualPayments().flatMap((record) => record.allocations.filter((share) =>
    share.status === 'active' && share.purchaseId === doc.id).map((share) => `<tr>
      <th scope="row">${fundLink('payment', record)}</th>
      <td class="document-date">${e(record.date)}</td><td class="number">${documentMoney(share)}</td>
      <td>${share.applicationId ? recordLink('payments', share.applicationId, session.getPaymentApplication(share.applicationId).number) : '待补充申请'}</td><td>${collectionLabels[share.collectionStatus]}</td></tr>`)) : [];
  const actions = (doc.editable ? action(doc.status === 'rejected' ? '修改并重提' : '编辑采购', 'edit-purchase', doc.id, 'primary') : '') +
    (doc.reviewable ? action('处理审批', 'review', doc.id, 'primary') : '') +
    (approved ? action('申请付款', 'new-payment-for-purchase', doc.id, paid ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/purchasing">← 返回采购管理</a>' +
    heading('采购详情', `${doc.number} · ${partyName(context, doc.supplierId)} · ${paid ? '已付清' : saleStatuses[doc.status]}`, `<div class="heading-actions">${actions}</div>`) +
    (paid ? '<p class="approval-note">合同货款已付清。如仍需另办款项，请先核对用途和超付风险。</p>' : '') +
    panel('采购合同', '查看采购依据及定金约定。', filed(purchaseFactSheet(doc, context))) +
    `<div id="purchase-payment-progress" tabindex="-1">${group(panel('货款进度', '按合同原币统计。申请占用含待审批及已批准余额，批准未执行的额度不与合同未付相加。', filed(purchaseStats(doc))))}
    ${owner && approved ? group(panel('本合同实际付款', '每行仅列本采购合同的实付份额。', table(
      ['原始实付', '实际付款日期', '计入本采购', '付款申请', '归集状态'], actualRows, '本合同暂无实付份额', '已有银行实付可在此补录或关联。'),
      `<div class="heading-actions">${action('补录实际付款', 'exceptional-payment-from-purchase', doc.id)}
        ${action('关联已有实付', 'existing-payment-from-purchase', doc.id)}</div>`)) : ''}</div>` +
    `<div class="detail-panels">
      ${panel('采购合同附件', '随当前演示保存在此浏览器，可导出备份。', filed(contractAttachments(doc)))}
      ${panel('审批记录', '查看提交与处理记录。', filed(history(doc)))}
    </div>` +
    group(panel('相关付款申请', '点击编号追溯分次实付。', paymentTable(
      session.listPaymentApplications().filter((payment) => payment.lines.some((line) => line.purchaseId === doc.id)), context,
    )));
}

function attachmentField(doc = {}, label = '附件', requiredOnSubmit = false) {
  const files = doc.attachments ?? [];
  return `<div class="file-field full-width"><label for="d2-files">${requiredOnSubmit ? requiredLabel(label) : label}</label>
    <input id="d2-files" type="file" name="attachments" multiple${requiredOnSubmit ? ' aria-describedby="purchase-file-note"' : ''}>
    ${requiredOnSubmit ? '<small id="purchase-file-note">提交审批时至少保留一份合同附件。</small>' : ''}
    ${files.length ? `<div class="existing-files">${files.map((file, index) => `
      <label><input type="checkbox" name="removeAttachment" value="${index}"> 移除 ${e(file.name)}</label>`).join('')}</div>` : ''}
  </div>`;
}

function formActions(doc) {
  return `<p class="form-error" role="alert" hidden></p><div class="dialog-actions">
    ${action('取消', 'close-dialog', null, 'quiet')}
    <button type="submit" class="button secondary" name="intent" value="draft">${doc.id ? '保存修改' : '保存草稿'}</button>
    <button type="submit" class="button primary" name="intent" value="submit">提交审批</button>
  </div>`;
}

function textInput(label, name, value, extra = '') {
  return `<label>${label}<input name="${name}" value="${e(value)}" ${extra}></label>`;
}

function numberInput(label, name, value, extra = '') {
  return textInput(label, name, value, 'type="number" inputmode="decimal" ' + extra);
}

function currencyField(currency) {
  return choose(requiredLabel('币种'), 'currency', currencies.map((value) => [value, value]), currency, 'data-currency required');
}

function exchangeField(rate, currency) {
  return numberInput(requiredLabel('人民币汇率'), 'rate', rate, 'min="0.000001" step="0.000001" required' + (currency === 'CNY' ? ' readonly' : ''));
}

export function purchaseForm(context, doc, sourceSale) {
  const currency = doc.currency ?? 'CNY';
  const suppliers = [...context.parties.values()].filter((party) => party.type === 'supplier');
  if (!context.sales.size) return '<p class="muted">录入采购前，请先在销售管理建立订单。</p>';
  return `<form data-form="save-purchase" data-id="${e(doc.id)}" data-source-sale="${e(sourceSale?.id)}">
    ${rejectionNotice(doc)}
    <div class="form-grid">
      ${sourceSale ? `<div class="read-field"><span>销售订单</span><strong>${e(sourceSale.number)}</strong></div>
        <input type="hidden" name="saleId" value="${e(sourceSale.id)}">` :
        choose(requiredLabel('销售订单'), 'saleId', [['', '请选择销售订单'], ...[...context.sales.values()].map((sale) => [sale.id, sale.number])], doc.saleId, 'required')}
      <div class="field-with-action">
        ${choose(requiredLabel('供应商'), 'supplierId', [['', suppliers.length ? '请选择供应商' : '暂无供应商，请新建'], ...suppliers.map((party) => [party.id, party.name])], doc.supplierId, 'required')}
        ${action('新建供应商', 'new-supplier')}
      </div>
      ${purchaseUpstream(sourceSale?.status ?? doc.saleStatus)}
      ${textInput(requiredLabel('采购合同编号'), 'number', doc.number, 'required maxlength="80"')}
      ${textInput(requiredLabel('签约日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${numberInput(requiredLabel('采购合同金额'), 'amount', doc.amount, 'min="0.01" step="0.01" required')}
      ${currencyField(currency)}
      ${exchangeField(doc.rate ?? 1, currency)}
      ${doc.id ? '' : '<p class="d2-reference full-width">新采购暂建议 CNY。按供应商采购合同核对，可选择其他币种。外币请填写适用的采购汇率。</p>'}
      ${choose('定金约定方式', 'depositBasis', [['percent', '按比例'], ['amount', '按金额']], doc.depositBasis ?? 'percent')}
      ${numberInput('定金比例（%）', 'depositRate', doc.depositRate, 'min="0" max="100" step="0.01"' + (doc.depositBasis === 'amount' ? ' readonly' : ''))}
      ${numberInput('定金金额', 'depositAmount', doc.depositAmount, 'min="0" step="0.01"' + (doc.depositBasis === 'amount' ? '' : ' readonly'))}
      <div class="approval-note full-width" data-currency-review hidden>
        <p data-previous-amounts></p>
        <p>金额未自动换算。请按新币种修改或确认沿用当前数字。</p>
        <label class="check-label"><input type="checkbox" name="currencyReviewed" disabled>${requiredLabel('已核对采购币种、汇率、合同金额和定金')}</label>
      </div>
      <div class="field full-width"><label for="purchase-description">${requiredLabel('采购内容')}</label>
        <textarea id="purchase-description" name="description" rows="2" required maxlength="500">${e(doc.description)}</textarea></div>
      ${attachmentField(doc, '合同附件', true)}
      <details class="d2-extra full-width"><summary>交付及联系信息</summary>
        <div class="form-grid">
          ${textInput('联系人', 'contact', doc.contact, 'maxlength="80"')}
          ${textInput('邮箱', 'email', doc.email, 'type="email" maxlength="120"')}
          ${textInput('交货日期', 'deliveryDate', doc.deliveryDate, 'type="date"')}
          ${textInput('交货地点', 'deliveryPlace', doc.deliveryPlace, 'maxlength="160"')}
          ${textInput('跟单员', 'coordinator', doc.coordinator, 'maxlength="80"')}
          <label class="check-label"><input type="checkbox" name="invoiceRequired"${doc.invoiceRequired ? ' checked' : ''}> 需要开票</label>
          <div class="field full-width"><label for="purchase-notes">备注</label>
            <textarea name="notes" id="purchase-notes" rows="2" maxlength="500">${e(doc.notes)}</textarea></div>
        </div>
      </details>
    </div>${formActions(doc)}
  </form>`;
}

export function eligiblePurchases(context, payeeId, currency, saleId) {
  return [...context.purchases.values()].filter((purchase) => purchase.status === 'approved' &&
    (!payeeId || (purchase.supplierId === payeeId && purchase.currency === currency)) &&
    (!saleId || purchase.saleId === saleId));
}

export function purchaseOptions(available, selected) {
  const group = (label, rows) => rows.length ? '<optgroup label="' + label + '">' +
    options(rows.map((doc) => [doc.id, doc.number]), selected) + '</optgroup>' : '';
  return '<option value="">请选择采购合同</option>' +
    group('合同仍有未付金额', available.filter((doc) => doc.unpaidAmount > 0)) +
    group('已付清 · 仅供补差或追加', available.filter((doc) => !doc.unpaidAmount));
}

export function paymentLineForm(context, payment, index, line = {}, lockedPurchase, sourceSaleId) {
  const type = line.type ?? (sourceSaleId ? '' : 'indirect');
  const available = eligiblePurchases(context, payment.payeeId, payment.currency, sourceSaleId);
  const sales = [...context.sales.values()].filter((sale) => !sourceSaleId || sale.id === sourceSaleId);
  const typeOptions = Object.entries(paymentTypes).filter(([key]) => !sourceSaleId || key !== 'indirect');
  if (sourceSaleId) typeOptions.unshift(['', '请选择货款或直接费用']);
  const label = index === 0 ? '申请金额' : '申请金额 ' + (index + 1);
  return `<fieldset class="sale-form-group payment-line" data-payment-line data-draft-row data-sale-scope="${e(sourceSaleId)}">
    <legend>付款明细</legend>
    ${lockedPurchase ? `<input type="hidden" data-line-type value="goods">
      <input type="hidden" data-line-purchase value="${e(lockedPurchase.id)}">
      <div class="read-field"><span>付款性质</span><strong>货款</strong></div>` : `
      <div class="field"><label for="ptype-${index}">${requiredLabel('付款性质')}</label>
        <select id="ptype-${index}" data-line-type data-draft-field="type" required>${options(typeOptions, type)}</select></div>
      <div class="field" data-goods-field${type === 'goods' ? '' : ' hidden'}>
        <label for="pcontract-${index}">${requiredLabel('采购合同', type === 'goods')}</label>
        <select id="pcontract-${index}" data-line-purchase data-draft-field="purchase" ${type === 'goods' ? 'required' : 'disabled'}>
          ${purchaseOptions(available, line.purchaseId)}</select></div>
      <div class="field" data-direct-field${type === 'direct' ? '' : ' hidden'}>
        <label for="porder-${index}">${requiredLabel('关联销售订单', type === 'direct')}</label>
        <select id="porder-${index}" data-line-sale data-draft-field="sale" ${type === 'direct' ? 'required' : 'disabled'}>
          ${options([['', '请选择销售订单'], ...sales.map((sale) => [sale.id, sale.number])], line.saleId ?? sourceSaleId)}</select></div>`}
    ${lockedPurchase ? '' : '<p data-payment-line-scope class="muted full-width" role="status">' + paymentScopeText(type) + '</p>'}
    <label>${requiredLabel(label)}<input type="number" inputmode="decimal" data-line-amount data-draft-field="amount" min="0.01" step="0.01" required value="${e(line.amount)}"></label>
    ${index > 0 ? action('移除明细', 'remove-payment-line', null, 'quiet') : ''}
  </fieldset>`;
}

export function paymentScopeText(type) {
  if (!type) return '请先选择付款性质。运费等订单费用可独立选择收款方。';
  if (type === 'goods') return '货款随采购合同计入对应销售订单。';
  if (type === 'direct') return '直接费用计入所选销售订单。';
  return '间接费用计入公司支出，不归属销售订单。';
}

export function paymentForm(context, doc, sourcePurchase, sourceSale) {
  const rate = doc.rate ?? sourcePurchase?.rate ?? 1;
  const currency = doc.currency ?? sourcePurchase?.currency ?? 'CNY';
  const payeeId = doc.payeeId ?? sourcePurchase?.supplierId;
  const lines = doc.lines ?? [{}];
  const lineFields = `<div class="full-width">
    <div class="payment-lines" data-payment-lines>${lines.map((line, index) => paymentLineForm(
      context, { payeeId, currency }, index, line, index === 0 ? sourcePurchase : null, index === 0 ? sourceSale?.id : '',
    )).join('')}</div>
    <div class="line-tools">${action('添加付款明细', 'add-payment-line')}<strong data-payment-total>申请合计 ${documentMoney({ currency, amount: doc.amount ?? 0 })}</strong></div>
  </div>`;
  return `<form data-form="save-payment" data-id="${e(doc.id)}" data-source-purchase="${e(sourcePurchase?.id)}" data-source-sale="${e(sourceSale?.id)}" data-line-sequence="${lines.length}">
    ${rejectionNotice(doc)}
    ${sourceSale ? `<p class="d2-reference">销售订单 ${e(sourceSale.number)} · 请先在付款明细中选择货款或直接费用。</p>` : ''}
    ${sourcePurchase ? `<aside class="d2-reference">${dataList([
      ['采购合同', purchaseLink(sourcePurchase)], ['销售订单', relatedSale(context, sourcePurchase.saleId)],
      ['采购合同金额', documentMoney(sourcePurchase)], ['合同已付', documentMoney(sourcePurchase, sourcePurchase.paidAmount)],
      ['申请占用', documentMoney(sourcePurchase, sourcePurchase.occupiedAmount)], ['合同未付', documentMoney(sourcePurchase, sourcePurchase.unpaidAmount)],
    ])}</aside>` : ''}
    <div class="form-grid">
      ${sourceSale ? lineFields : ''}
      ${sourcePurchase ? `<div class="read-field"><span>收款方</span><strong>${e(partyName(context, payeeId))}</strong></div>
        <input name="payeeId" type="hidden" value="${e(payeeId)}">` :
        choose(requiredLabel('收款方'), 'payeeId', [['', '请选择收款方'], ...[...context.parties.values()].map((party) => [party.id, party.name])], payeeId, 'required')}
      ${textInput(requiredLabel('付款申请编号'), 'number', doc.number, 'required maxlength="80"')}
      ${textInput(requiredLabel('申请日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${textInput('应付日期', 'dueDate', doc.dueDate, 'type="date"')}
      ${sourcePurchase ? `<div class="read-field"><span>申请币种</span><strong>${currency}</strong></div>
        <input name="currency" type="hidden" value="${currency}">` : currencyField(currency)}
      ${exchangeField(rate, currency)}
      <div class="field full-width"><label for="payment-purpose">${requiredLabel('付款用途')}</label>
        <input name="purpose" id="payment-purpose" value="${e(doc.purpose)}" required maxlength="200"></div>
      ${sourceSale ? '' : lineFields}
      <div class="approval-note full-width" data-extra-payment hidden>
        <p data-paid-contracts></p>
        <label class="check-label"><input type="checkbox" name="supplementReviewed" disabled>
          已核对补差或追加付款的依据，并在付款用途中说明原因</label>
      </div>
      ${attachmentField(doc, '申请附件')}
      <details class="d2-extra full-width"><summary>收款账户及备注</summary>
        <div class="form-grid">
          ${textInput('收款银行', 'payeeBank', doc.payeeBank, 'maxlength="120"')}
          ${textInput('收款账户', 'payeeAccount', doc.payeeAccount ?? context.parties.get(payeeId)?.bank, 'maxlength="150"')}
          <div class="field full-width"><label for="payment-notes">备注</label>
            <textarea id="payment-notes" name="notes" rows="2" maxlength="500">${e(doc.notes)}</textarea></div>
        </div>
      </details>
    </div>${formActions(doc)}
  </form>`;
}

function paymentFacts(doc, context) {
  return dataList([
    ['付款申请编号', e(doc.number)], ['收款方', e(partyName(context, doc.payeeId))], ['申请人', roles[doc.createdBy]],
    ['申请日期', e(doc.date)], ['应付日期', text(doc.dueDate)], ['付款用途', e(doc.purpose)], ['审批状态', purchaseStatus(doc)],
    ['人民币汇率', e(doc.rate)], ['申请合计', documentMoney(doc)], ['折合人民币', money(doc.cnyAmount)],
    ['实际已付', documentMoney(doc, doc.paidAmount)], ['批准待付', doc.status === 'approved' ? documentMoney(doc, doc.remainingAmount) : '—'],
    ['收款银行', text(doc.payeeBank)], ['收款账户', text(doc.payeeAccount)], ['备注', text(doc.notes)],
  ]);
}

function paymentLineTable(doc, context) {
  return table(['付款性质', '销售订单', '采购合同', '申请金额', '已付', '批准待付', '归集状态'], doc.lines.map((line) => `
    <tr><th scope="row">${paymentTypes[line.type]}</th><td>${relatedSale(context, line.saleId)}</td>
      <td>${relatedPurchase(context, line.purchaseId)}</td><td class="number">${documentMoney(doc, line.amount)}</td>
      <td class="number">${documentMoney(doc, line.paidAmount)}</td><td class="number">${doc.status === 'approved' ? documentMoney(doc, line.remainingAmount) : '—'}</td><td>${collectionLabels[line.collectionStatus]}</td></tr>`));
}

function lineTarget(line, context) {
  return [saleName(context, line.saleId), purchaseName(context, line.purchaseId)].filter(Boolean).join(' / ') || paymentTypes[line.type];
}

function actuals(doc, context, owner) {
  if (!doc.records.length) return '<p class="muted">暂无实付记录。</p>';
  return `<div class="actual-records">${doc.records.map((record) => `
    <section><h3>${e(record.date)} · 本申请实付本金 ${documentMoney(record)}</h3>
    ${dataList([
      ['人民币汇率', e(record.rate)], ['本申请本金折合人民币', money(record.cnyAmount)],
      ...(record.originalAccessible ? [
        ['原流水付款账户', text(record.account)], ['原流水手续费', documentMoney(record, record.fee)],
        ['原流水手续费折合人民币', money(record.feeCnyAmount)],
        ['原始付款', owner ? fundLink('payment', { ...record, bankReference: record.reference }) :
          e(fundLabel({ ...record, bankReference: record.reference }))],
        ['经办人', roles[record.createdBy]], ['备注', text(record.notes)],
      ] : []),
    ])}
    ${record.feeNotAllocated && record.originalAccessible ? '<p class="muted">原流水手续费由公司计入一次，未分摊至本申请。</p>' : ''}
    <ul class="plain-list">${record.allocations.map((allocation) => `<li>${e(lineTarget(doc.lines.find((line) => line.id === allocation.lineId), context))}
      <strong>${documentMoney(record, allocation.amount)}</strong></li>`).join('')}</ul>
    ${record.originalAccessible ? contractAttachments(doc, record) : '<p class="muted">此处仅展示本申请的分配。查看原付款账户、手续费和凭证须由老板操作。</p>'}
    </section>`).join('')}</div>`;
}

function paymentProjection(session, doc) {
  const entries = session.getPurchaseProjection(doc.id);
  if (!entries.length) return '';
  return table(['采购合同', '合同额', '历史实付', '其他申请占用', '本次申请', '预计累计'], entries.map((entry) => `
    <tr><th scope="row">${purchaseLink({ id: entry.purchaseId, number: entry.number })}</th>
      <td class="number">${documentMoney(entry)}</td><td class="number">${documentMoney(entry, entry.paid)}</td>
      <td class="number">${documentMoney(entry, entry.occupied)}</td><td class="number">${documentMoney(entry, entry.requested)}</td>
      <td class="number">${documentMoney(entry, entry.projected)}${entry.overpayRisk ? '<span class="reason">超付风险</span>' : ''}</td></tr>`));
}

export function paymentDetails(session, doc) {
  const context = purchasingContext(session);
  const owner = session.role === 'owner';
  const projection = paymentProjection(session, doc);
  const payable = owner && doc.status === 'approved' && doc.remainingAmount > 0;
  const matches = payable ? session.paymentCandidates(doc.id) : [];
  const actions = (doc.editable ? action(doc.status === 'rejected' ? '修改并重提' : '编辑申请', 'edit-payment', doc.id, 'primary') : '') +
    (doc.reviewable ? action('处理审批', 'review', doc.id, 'primary') : '') +
    (payable ? action('关联已有付款', 'associate-payment', doc.id, matches.length ? 'primary' : 'secondary') +
      action('登记实付', 'record-payment', doc.id, matches.length ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/payments">← 返回付款管理</a>' +
    heading('付款申请详情', `${doc.number} · ${partyName(context, doc.payeeId)} · ${paymentStatuses[doc.paymentStatus]}`, `<div class="heading-actions">${actions}</div>`) +
    (matches.length ? '<p class="approval-note">已有可能匹配的付款，请核对后关联。只有另一笔实际支出才登记实付。</p>' : '') +
    panel('申请信息', paymentStatuses[doc.paymentStatus] + ' · ' + allocationStatus(doc), filed(paymentFacts(doc, context))) +
    group(panel('申请明细', '货款和直接费用计入所关联订单。', paymentLineTable(doc, context))) +
    (projection ? group(panel('采购货款及占用', '金额按采购合同币种统计。', projection)) : '') +
    group(panel('实际付款记录', '本金和手续费单独记录。', filed(actuals(doc, context, owner)))) +
    `<div class="detail-panels">
      ${panel('申请附件', '点击文件名下载。', filed(contractAttachments(doc)))}
      ${panel('审批记录', '查看提交与处理记录。', filed(history(doc)))}
    </div>`;
}

export function procurementReview(session, doc) {
  const context = purchasingContext(session);
  const purchase = Boolean(doc.supplierId);
  const projection = purchase ? '' : paymentProjection(session, doc);
  return `<div class="review-details">
    ${purchase ? purchaseFactSheet(doc, context) + '<h3>货款进度</h3>' + purchaseStats(doc) :
      paymentFacts(doc, context) + '<h3>付款明细</h3>' + paymentLineTable(doc, context)}
    ${projection ? '<h3>采购货款及占用</h3>' + projection : ''}
    <h3>附件</h3>${contractAttachments(doc)}${doc.history.length > 1 ? '<h3>审批记录</h3>' + history(doc) : ''}
  </div>${approvalForm(doc, purchase && doc.saleStatus !== 'approved' ? unapprovedSaleMessage : '')}`;
}

export function earlyPurchaseForm(doc, context) {
  return `<form data-form="approve-early-purchase" data-id="${e(doc.id)}">
    ${purchaseUpstream(doc.saleStatus)}
    <div class="d2-reference">${dataList([
      ['采购合同编号', e(doc.number)], ['关联销售订单', relatedSale(context, doc.saleId)],
      ['供应商', e(partyName(context, doc.supplierId))], ['采购合同金额', documentMoney(doc)],
    ])}</div>
    <p class="approval-note">确认后计入采购应付。实际付款由实付登记记录。</p>
    <div class="field"><label for="early-purchase-reason">${requiredLabel('提前采购原因')}</label>
      <textarea id="early-purchase-reason" name="reason" rows="3" maxlength="500" required autofocus></textarea></div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">${action('返回采购审批', 'review', doc.id, 'quiet')}
      <button class="button primary" type="submit">确认提前采购</button></div>
  </form>`;
}

export function actualPaymentForm(session, doc) {
  const context = purchasingContext(session);
  const risks = session.getPurchaseProjection(doc.id).filter((purchase) => purchase.overpayRisk);
  const lines = doc.lines.flatMap((line, index) => {
    if (!line.remainingAmount) return [];
    const label = paymentLineLabel(doc, index, purchaseName(context, line.purchaseId), decimalUnits(line.remainingAmount, 2, '明细剩余'));
    const order = line.saleId ? '销售订单 ' + saleName(context, line.saleId) : '无销售订单';
    return [{ line, label: e(order + ' · ' + label) }];
  });
  return `<form data-form="record-payment" data-id="${e(doc.id)}">
    <aside class="d2-reference">${dataList([
      ['付款申请编号', e(doc.number)], ['收款方', e(partyName(context, doc.payeeId))],
      ['批准待付', documentMoney(doc, doc.remainingAmount)], ['实付币种', e(doc.currency)],
    ])}${risks.length ? `<p class="risk">请核对采购超付风险：${risks.map(({ number }) => e(number)).join('、')}</p>` : ''}</aside>
    <div class="form-grid">
      ${numberInput(requiredLabel('实付金额'), 'amount', '', 'min="0.01" step="0.01" max="' + doc.remainingAmount + '" required autofocus')}
      ${textInput(requiredLabel('实际付款日期'), 'date', today(), 'type="date" required')}
      ${exchangeField(doc.rate, doc.currency)}
      ${numberInput('手续费', 'fee', '', 'min="0" step="0.01"')}
      ${textInput('付款账户', 'account', '', 'maxlength="150"')}
      ${textInput('付款流水号', 'reference', '', 'maxlength="80"')}
      <p class="muted full-width">请填写银行外部参考号和付款账户，方便跨申请核对。内部登记编号由系统生成。</p>
      <div class="d2-reference full-width" data-approved-preview role="status">
        ${lines.map(({ label }) => `<p>${label} <strong></strong></p>`).join('')}
      </div>
      <fieldset class="sale-form-group full-width" data-manual-allocation data-currency-code="${e(doc.currency)}" data-draft-row hidden>
        <legend>本次分配</legend>
        <p class="muted">金额按剩余明细顺序建议，可按实际归属调整。</p>
        <div class="form-grid">${lines.map(({ line, label }) => `
          <div><label>${label}
            <input data-allocation="${e(line.id)}" type="number" inputmode="decimal" min="0" step="0.01" max="${line.remainingAmount}" disabled></label>
            <strong role="status"></strong></div>`).join('')}</div>
        <label class="check-label"><input type="checkbox" name="allocationConfirmed" disabled>${requiredLabel('确认本次分配')}</label>
      </fieldset>
      ${attachmentField({}, '付款凭证')}
      <div class="field full-width"><label for="actual-notes">备注</label>
        <textarea id="actual-notes" name="notes" rows="2" maxlength="500"></textarea></div>
      ${paymentIdentityFields()}
    </div>
    <p class="form-error" role="alert" hidden></p><div class="dialog-actions">
      ${action('取消', 'close-dialog', null, 'quiet')}
      <button class="button primary" type="submit">确认实付</button>
    </div>
  </form>`;
}

export function linkedPurchasing(session, saleId) {
  const context = purchasingContext(session);
  const purchases = [...context.purchases.values()].filter((doc) => doc.saleId === saleId);
  const applications = session.listPaymentApplications().filter((doc) => doc.lines.some((line) => line.saleId === saleId));
  const rows = applications.flatMap((doc) => doc.lines.filter((line) => line.saleId === saleId).map((line) => `
    <tr><th scope="row">${paymentLink(doc)} · ${e(line.id.replace('line-', '明细 '))}
      <small class="cash-cell-note">${e(doc.purpose)}</small></th><td>${paymentTypes[line.type]}</td><td>${relatedPurchase(context, line.purchaseId)}</td>
      <td class="number">${documentMoney(doc, line.amount)}</td><td class="number">${documentMoney(doc, line.paidAmount)}</td>
      <td class="number">${doc.status === 'approved' ? e(doc.currency) + ' ' + documentMoney(doc, line.remainingAmount) : '—'}</td>
      <td>${purchaseStatus(doc)}</td></tr>`));
  return group(panel('关联采购合同', '采购合同与货款进度。', purchaseTable(purchases, context))) +
    group(panel('订单付款明细', '展示本订单的申请及实付分配。', table(
      ['付款申请编号', '付款性质', '采购合同', '申请金额', '已付金额', '批准未执行', '审批状态'], rows, '暂无订单付款', '可按订单用途发起付款申请。',
    )));
}

export function workbenchPurchasing(session) {
  const context = purchasingContext(session);
  const purchases = [...context.purchases.values()];
  const applications = session.listPaymentApplications();
  if (session.role !== 'owner') {
    return group(panel('我的采购', '采购审批与处理结果。', purchaseTable(purchases, context))) +
      group(panel('我的付款申请', '付款审批与实付进度。', paymentTable(applications, context)));
  }

  const pending = [...purchases, ...applications].filter((doc) => doc.status === 'pending');
  const waiting = applications.filter((doc) => doc.status === 'approved' && doc.remainingAmount > 0);
  return (pending.length ? group(panel('采购与付款审批', '核对合同依据、付款申请与占用金额。', table(
    ['单据编号', '单据类别', '往来对象', '申请人', '金额', '操作'], pending.map((doc) => `
      <tr data-testid="approval-row-${e(doc.number)}">
        <th scope="row">${doc.supplierId ? purchaseLink(doc) : paymentLink(doc)}</th><td>${doc.supplierId ? '采购合同' : '付款申请'}</td>
        <td>${e(partyName(context, doc.supplierId ?? doc.payeeId))}</td><td>${roles[doc.createdBy]}</td>
        <td class="number">${documentMoney(doc)}</td><td>${action('查看', 'review', doc.id)}</td></tr>`),
    '暂无采购或付款审批', '提交后可在此集中处理。',
  ))) : '') + (waiting.length ? group(panel('待付款', '按批准未执行额度办理实付。请先核对已发生但尚未关联的付款。', table(
    ['付款申请编号', '收款方', '应付日期', '销售订单', '已付金额', '剩余待付', '操作'], waiting.map((doc) => `
      <tr data-testid="pending-payment-${e(doc.number)}"><th scope="row">${paymentLink(doc)}</th>
        <td>${e(partyName(context, doc.payeeId))}</td><td>${text(doc.dueDate)}</td><td>${uniqueSales(context, doc)}</td>
        <td class="number">${documentMoney(doc, doc.paidAmount)}</td><td class="number">${documentMoney(doc, doc.remainingAmount)}</td>
        <td>${action('登记实付', 'record-payment', doc.id)}<small class="cash-cell-note">${allocationStatus(doc)}</small></td></tr>`),
    '暂无待付款', '已通过审批且有余额的付款申请将显示在此处。',
  ))) : '');
}
