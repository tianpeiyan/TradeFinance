import { methodField, payeeFields, recipientFacts, recipientFields } from './payee-ui.mjs';
import { cashForm } from './cash-fields.mjs';
import { collectionLabels } from './actual-payments.mjs';
import { currencies, roles, saleStatuses, today } from './demo-session.mjs';
import { paymentStatuses, paymentTypes, unapprovedSaleMessage } from './purchase-payment.mjs';
import { actualPaymentsTable, fundLink } from './cash-views.mjs';
import { paymentIdentityFields } from './payment-identity-ui.mjs';
import { bankReferenceOf } from './cash-values.mjs';
import { paymentLineLabel } from './payment-line-ui.mjs';
import { tabs, pane } from './sections.mjs';
import { decimalUnits, sumCents, toAmount } from './money.mjs';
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
const relatedSale = (context, id) => context.sales.has(id) ? orderLink(context.sales.get(id)) : id ? '—' : '未关联销售订单';
const recipient = (doc) => doc.payeeName || '未记录';
const relatedPurchase = (context, id) => context.purchases.has(id) ? purchaseLink(context.purchases.get(id)) : '—';

function purchaseStatus(doc) {
  return badge(doc.status) + (doc.rejectionReason ? `<span class="reason">${e(doc.rejectionReason)}</span>` : '');
}

function purchaseTable(rows, context, orderKnown = false) {
  const headers = ['采购合同号', '供应商', ...(orderKnown ? [] : ['订单号']), '合同金额', '已付货款', '合同未付', '状态'];
  return table(headers, rows.map((doc) => `
    <tr data-testid="purchase-row-${e(doc.number)}">
      <th scope="row">${purchaseLink(doc)}</th><td>${e(partyName(context, doc.supplierId))}</td>
      ${orderKnown ? '' : `<td>${relatedSale(context, doc.saleId)}</td>`}
      <td class="number">${documentMoney(doc)}</td><td class="number">${documentMoney(doc, doc.paidAmount)}</td>
      <td class="number">${doc.status === 'approved' ? documentMoney(doc, doc.unpaidAmount) : '—'}</td>
      <td>${purchaseStatus(doc)}${doc.overpaidAmount ? `<span class="reason">超付 ${documentMoney(doc, doc.overpaidAmount)}</span>` : ''}</td></tr>`),
  '暂无采购合同', '可直接新增采购，稍后关联销售订单。');
}

function paymentTable(rows) {
  return table(['申请单号', '收款方', '申请日期', '申请金额', '申请待付', '状态'], rows.map((doc) => `
    <tr data-testid="payment-row-${e(doc.number)}">
      <th scope="row">${paymentLink(doc)}</th><td>${e(recipient(doc))}</td>
      <td class="document-date">${e(doc.date)}</td>
      <td class="number">${documentMoney(doc)}</td>
      <td class="number">${doc.status === 'approved' ? documentMoney(doc, doc.remainingAmount) : '—'}</td>
      <td>${purchaseStatus(doc)} ${doc.status === 'approved' ? paymentProgress(doc) : ''}
        ${doc.paidAmount && doc.collectionStatus !== 'notApplicable'
          ? `<small class="cash-cell-note">${collectionLabels[doc.collectionStatus]}</small>` : ''}</td></tr>`),
  '暂无付款申请', '可新建申请，或从采购合同申请付款。');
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
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="采购合同号 / 订单号 / 供应商"></label>
    ${choose('审批状态', 'status', [['', '全部状态'], ...Object.entries(saleStatuses)], filters.status)}
    ${filterActions()}
  </form>`;
  return heading('采购管理', '', action('新增采购', 'new-purchase', null, 'primary')) +
    panel('采购合同', '', search + filterResults(purchaseTable(rows, context)));
}

export function paymentsPage(session, filters) {
  const context = purchasingContext(session);
  const owner = session.role === 'owner';
  const actual = owner ? session.listActualPayments() : [];
  const applications = session.listPaymentApplications();
  const applicationNumbers = new Map(applications.map((doc) => [doc.id, doc.number]));
  const rows = applications.filter((doc) =>
    matches(filters.query, doc.number, recipient(doc), doc.purpose,
      ...doc.records.flatMap((record) => [record.number, record.reference]),
      ...doc.lines.map(({ saleId }) => saleName(context, saleId)),
      ...doc.lines.map(({ purchaseId }) => purchaseName(context, purchaseId))) &&
    (!filters.status || doc.status === filters.status) &&
    (!filters.type || doc.lines.some(({ type }) => type === filters.type)) &&
    (!filters.paymentStatus || doc.paymentStatus === filters.paymentStatus) &&
    (!filters.allocation || collectionLabels[doc.collectionStatus] === filters.allocation) &&
    (!filters.date || doc.date === filters.date));
  const search = `<form class="filters" data-form="filter-payments">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="${owner ? '付款单号 / 申请单号 / 银行流水号 / 收款方' : '申请单号 / 收款方 / 订单号'}"></label>
    <div class="application-filters" data-pane="${owner?1:0}">${choose('付款类型', 'type', [['', '全部类型'], ...Object.entries(paymentTypes)], filters.type)}
    ${choose('审批状态', 'status', [['', '全部状态'], ...Object.entries(saleStatuses)], filters.status)}
    ${choose('付款状态', 'paymentStatus', [['', '全部状态'], ...Object.entries(paymentStatuses)], filters.paymentStatus)}
    ${choose('结汇单关联', 'allocation', [['', '全部状态'], ...['awaitingPayment', 'awaitingOrder',
      ...(owner ? ['uncollected', 'partial', 'collected'] : []), 'notApplicable']
      .map((key) => [collectionLabels[key], collectionLabels[key]])], filters.allocation)}
    <label>申请日期<input name="date" type="date" value="${e(filters.date)}"></label></div>
    ${filterActions()}
  </form>`;
  const visibleActual = actual.filter((doc) => matches(filters.query, doc.number || doc.id, bankReferenceOf(doc), doc.payeeName,
    ...doc.allocations.filter((share) => share.status === 'active').flatMap((share) => [
      saleName(context, share.saleId), purchaseName(context, share.purchaseId), applicationNumbers.get(share.applicationId),
    ])));
  return heading('付款管理', '', `<div class="heading-actions">
    ${owner ? action('登记付款', 'new-exceptional-payment') : ''}
    ${action('新建付款申请', 'new-payment', null, 'primary')}</div>`) +
    (owner ? tabs(['实际付款','付款申请']) : '') + search +
    filterResults(pane(owner?1:0,panel('申请明细', `${rows.length} 条`, paymentTable(rows))) +
      (owner ? pane(0,panel('实际付款', `${visibleActual.length} 条`,
        actualPaymentsTable(visibleActual, session, filters.query))) : ''));
}

function purchaseStats(doc) {
  const approved = doc.status === 'approved';
  return dataList([
    ['已付货款', documentMoney(doc, doc.paidAmount)],
    ['合同未付', approved ? documentMoney(doc, doc.unpaidAmount) : '—'],
    ...(doc.overpaidAmount ? [['超付金额', documentMoney(doc, doc.overpaidAmount)]] : []),
    ...(approved ? [['申请待付', documentMoney(doc, doc.approvedRemainingAmount)]] : []),
  ]) + (doc.overpayRisk && doc.occupiedAmount
    ? '<p class="risk">付款及申请合计超过合同金额，请在付款前核对。</p>' : '');
}

export function purchaseSaleStatus(status) {
  return `<strong>关联销售当前状态</strong> ${status ? badge(status) : '<span class="muted">未关联销售订单</span>'}`;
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
    ['采购合同号', e(doc.number)], ['订单号', relatedSale(context, doc.saleId)],
    ['供应商', e(partyName(context, doc.supplierId))], ['签约日期', e(doc.date)],
    ['合同金额', documentMoney(doc)], ['审批状态', purchaseStatus(doc)],
    ...(doc.currency === 'CNY' ? [] : [['人民币汇率', e(doc.rate)], ['合同折合人民币', money(doc.cnyAmount)]]),
    ...(doc.depositAmount == null ? [] : [['定金比例', e(doc.depositRate) + '%'], ['约定定金', documentMoney(doc, doc.depositAmount)]]),
    ...(doc.description ? [['采购内容', text(doc.description)]] : []), ['业务员', roles[doc.createdBy]],
  ]) + `<details class="d2-extra"><summary>交付及联系信息</summary>${dataList([
    ['联系人', text(doc.contact)], ['邮箱', text(doc.email)], ['交货日期', text(doc.deliveryDate)], ['交货地点', text(doc.deliveryPlace)],
    ['跟单员', text(doc.coordinator)], ['需要开票', doc.invoiceRequired ? '是' : '否'], ['备注', text(doc.notes)],
  ])}</details>`;
}

export function bindingForm(session, doc) {
  const eligible = session.listSales().filter((sale) =>
    (doc.status === 'draft' && !doc.paidAmount) || sale.status === 'approved');
  if (!eligible.length) return '<p>暂无可关联的销售订单。请先建立销售订单，已提交审批或付款的采购需选择已批准订单。</p>' +
    '<a href="#/sales">前往销售管理</a>';
  return cashForm('bind-purchase', doc.id, '确认关联',
    '<p>' + e(doc.number) + ' · 已付货款 ' + documentMoney(doc, doc.paidAmount) + '</p>' +
    '<p>相关申请及已付货款将一并归入所选销售订单。公司实付不变，关联后不能直接改选其他订单。</p>' +
    choose(requiredLabel('销售订单'), 'saleId', [['', '请选择销售订单'],
      ...eligible.map((sale) => [sale.id, sale.number + ' · ' + documentMoney(sale)])], '', 'required'));
}

export function purchaseDetails(session, doc) {
  const context = purchasingContext(session);
  const approved = doc.status === 'approved';
  const paid = approved && doc.unpaidAmount <= 0;
  const owner = session.role === 'owner';
  const actualRows = owner ? session.listActualPayments().flatMap((record) => {
    const shares = record.allocations.filter((share) => share.status === 'active' && share.purchaseId === doc.id);
    if (!shares.length) return [];
    const amount = toAmount(sumCents(shares, (share) => decimalUnits(share.amount, 2, '分配金额')));
    const status = !doc.saleId ? 'awaitingOrder' : shares.every((share) => share.collectionStatus === 'collected') ? 'collected'
      : shares.every((share) => share.collectionStatus === 'uncollected') ? 'uncollected' : 'partial';
    const links = shares.map((share) => {
      const application = share.applicationId ? session.getPaymentApplication(share.applicationId) : null;
      const link = application ? paymentLink(application) : '待补充申请';
      const line = application?.lines.length > 1 ? ' · ' + e(share.lineId.replace('line-', '明细 ')) : '';
      return link + line + (shares.length > 1 ? ' · ' + documentMoney(share) : '');
    });
    return [`<tr><th scope="row">${fundLink('payment', record)}</th>
      <td class="document-date">${e(record.date)}</td><td class="number">${documentMoney(doc, amount)}</td>
      <td>${links.join('<br>')}</td><td>${collectionLabels[status]}</td></tr>`];
  }) : [];
  const actions = (doc.editable ? action(doc.status === 'rejected' ? '修改并重提' : '编辑采购', 'edit-purchase', doc.id, 'primary') : '') +
    (doc.reviewable ? action('处理审批', 'review', doc.id, 'primary') : '') +
    (owner && !doc.saleId ? action('关联销售订单', 'bind-purchase', doc.id) : '') +
    (approved ? action('申请付款', 'new-payment-for-purchase', doc.id, paid ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/purchasing">← 返回采购管理</a>' +
    heading('采购合同详情', `${doc.number} · ${partyName(context, doc.supplierId)} · ${doc.overpaidAmount ? '已超付' : paid ? '已付清' : saleStatuses[doc.status]}`, `<div class="heading-actions">${actions}</div>`) +
    panel('采购合同', '', filed(purchaseFactSheet(doc, context) +
      (doc.binding ? '<p class="d2-reference">老板于 ' + dateTime(doc.binding.date) + ' 关联销售订单 ' +
        relatedSale(context, doc.saleId) + '，同步 ' + doc.binding.allocationIds.length + ' 笔付款份额。</p>' : ''))) +
    `<div id="purchase-payment-progress" tabindex="-1">${group(panel('货款进度', '', filed(purchaseStats(doc))))}
    ${owner && approved ? group(panel('本合同实际付款', '', table(
      ['付款单号', '付款日期', '分配金额', '申请单号', '结汇单关联'], actualRows, '暂无付款记录'),
      `<div class="heading-actions">${action('登记付款', 'exceptional-payment-from-purchase', doc.id)}
        ${action('关联已有付款', 'existing-payment-from-purchase', doc.id)}</div>`)) : ''}</div>` +
    `<div class="detail-panels">
      ${panel('采购合同附件', '', filed(contractAttachments(doc)))}
      ${panel('审批记录', '', filed(history(doc)))}
    </div>` +
    group(panel('相关付款申请', '', paymentTable(
      session.listPaymentApplications().filter((payment) => payment.lines.some((line) => line.purchaseId === doc.id)),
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
  if (doc.binding) sourceSale = context.sales.get(doc.saleId) ?? { id: doc.saleId, number: '已关联销售订单' };
  const suppliers = [...context.parties.values()].filter((party) => party.type === 'supplier');
  return `<form data-form="save-purchase" data-id="${e(doc.id)}" data-source-sale="${e(sourceSale?.id)}">
    ${rejectionNotice(doc)}
    <div class="form-grid">
      ${sourceSale ? `<div class="read-field"><span>销售订单</span><strong>${e(sourceSale.number)}</strong></div>
        <input type="hidden" name="saleId" value="${e(sourceSale.id)}">` :
        choose('销售订单', 'saleId', [['', '暂不关联销售订单'], ...[...context.sales.values()].map((sale) => [sale.id, sale.number])], doc.saleId)}
      <div class="field-with-action">
        ${choose(requiredLabel('供应商'), 'supplierId', [['', suppliers.length ? '请选择供应商' : '暂无供应商，请新建'], ...suppliers.map((party) => [party.id, party.name])], doc.supplierId, 'required')}
        ${action('新建供应商', 'new-supplier')}
      </div>
      ${purchaseUpstream(sourceSale?.status ?? doc.saleStatus)}
      ${textInput(requiredLabel('采购合同号'), 'number', doc.number, 'required maxlength="80"')}
      ${textInput(requiredLabel('签约日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${numberInput(requiredLabel('合同金额'), 'amount', doc.amount, 'min="0.01" step="0.01" required')}
      ${currencyField(currency)}
      ${exchangeField(doc.rate ?? 1, currency)}
      ${choose('定金约定方式', 'depositBasis', [['percent', '按比例'], ['amount', '按金额']], doc.depositBasis ?? 'percent')}
      ${numberInput('定金比例 %', 'depositRate', doc.depositRate, 'min="0" max="100" step="0.01"' + (doc.depositBasis === 'amount' ? ' readonly' : ''))}
      ${numberInput('约定定金', 'depositAmount', doc.depositAmount, 'min="0" step="0.01"' + (doc.depositBasis === 'amount' ? '' : ' readonly'))}
      <div class="approval-note full-width" data-currency-review hidden>
        <p data-previous-amounts></p>
        <p>金额未自动换算。请按新币种修改或确认沿用当前数字。</p>
        <label class="check-label"><input type="checkbox" name="currencyReviewed" disabled>${requiredLabel('已核对采购币种、汇率、合同金额和定金')}</label>
      </div>
      <div class="field full-width"><label for="purchase-description">${requiredLabel('采购内容', false)}</label>
        <textarea id="purchase-description" name="description" rows="2" maxlength="500">${e(doc.description)}</textarea></div>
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
  const type = line.type ?? '';
  const available = eligiblePurchases(context, payment.payeeId, payment.currency, sourceSaleId);
  const sales = [...context.sales.values()].filter((sale) => !sourceSaleId || sale.id === sourceSaleId);
  const typeOptions = Object.entries(paymentTypes).filter(([key]) => !sourceSaleId || key !== 'indirect');
  typeOptions.unshift(['', sourceSaleId ? '请选择货款或直接费用' : '请选择付款类型']);
  const label = index === 0 ? '申请金额' : '申请金额 ' + (index + 1);
  return `<fieldset class="sale-form-group payment-line" data-payment-line data-draft-row data-sale-scope="${e(sourceSaleId)}">
    <legend>付款明细</legend>
    ${lockedPurchase ? `<input type="hidden" data-line-type value="goods">
      <input type="hidden" data-line-purchase value="${e(lockedPurchase.id)}">
      <div class="read-field"><span>付款类型</span><strong>货款</strong></div>` : `
      <div class="field"><label for="ptype-${index}">${requiredLabel('付款类型')}</label>
        <select id="ptype-${index}" data-line-type data-draft-field="type" required>${options(typeOptions, type)}</select></div>
      <div class="field" data-goods-field${type === 'goods' ? '' : ' hidden'}>
        <label for="pcontract-${index}">${requiredLabel('采购合同', type === 'goods')}</label>
        <select id="pcontract-${index}" data-line-purchase data-draft-field="purchase" ${type === 'goods' ? 'required' : 'disabled'}>
          ${purchaseOptions(available, line.purchaseId)}</select></div>
      <div class="field" data-direct-field${type === 'direct' ? '' : ' hidden'}>
        <label for="porder-${index}">${requiredLabel('关联销售订单', type === 'direct')}</label>
        <select id="porder-${index}" data-line-sale data-draft-field="sale" ${type === 'direct' ? 'required' : 'disabled'}>
          ${options([['', '请选择销售订单'], ...sales.map((sale) => [sale.id, sale.number])], line.saleId ?? sourceSaleId)}</select></div>`}
    ${lockedPurchase ? '' : '<p data-payment-line-scope class="risk full-width" role="status" hidden></p>'}
    <label>${requiredLabel(label)}<input type="number" inputmode="decimal" data-line-amount data-draft-field="amount" min="0.01" step="0.01" required value="${e(line.amount)}"></label>
    ${index > 0 ? action('移除明细', 'remove-payment-line', null, 'quiet') : ''}
  </fieldset>`;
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
    ${sourceSale ? `<p class="d2-reference">销售订单 ${e(sourceSale.number)}</p>` : ''}
    ${sourcePurchase ? `<aside class="d2-reference">${dataList([
      ['采购合同号', purchaseLink(sourcePurchase)], ['订单号', relatedSale(context, sourcePurchase.saleId)],
      ['合同金额', documentMoney(sourcePurchase)], ['已付货款', documentMoney(sourcePurchase, sourcePurchase.paidAmount)],
      ['合同未付', documentMoney(sourcePurchase, sourcePurchase.unpaidAmount)],
      ['申请待付', documentMoney(sourcePurchase, sourcePurchase.approvedRemainingAmount)],
      ...(sourcePurchase.overpaidAmount ? [['超付金额', documentMoney(sourcePurchase, sourcePurchase.overpaidAmount)]] : []),
    ])}</aside>` : ''}
    <div class="form-grid">
      ${sourceSale ? lineFields : ''}
      ${payeeFields([...context.parties.values()], doc, { purchase: sourcePurchase })}
      ${methodField(doc.paymentMethod, { planned: true })}
      ${textInput(requiredLabel('申请单号'), 'number', doc.number, 'required maxlength="80"')}
      ${textInput(requiredLabel('申请日期'), 'date', doc.date ?? today(), 'type="date" required')}
      ${textInput('应付日期', 'dueDate', doc.dueDate, 'type="date"')}
      ${sourcePurchase ? `<div class="read-field"><span>申请币种</span><strong>${currency}</strong></div>
        <input name="currency" type="hidden" value="${currency}">` : currencyField(currency)}
      ${exchangeField(rate, currency)}
      <div class="field full-width"><label for="payment-purpose">${requiredLabel('用途', false)}</label>
        <input name="purpose" id="payment-purpose" value="${e(doc.purpose)}" maxlength="200"></div>
      ${sourceSale ? '' : lineFields}
      <div class="approval-note full-width" data-extra-payment hidden>
        <p data-paid-contracts></p>
        <label class="check-label"><input type="checkbox" name="supplementReviewed" disabled>
          ${requiredLabel('已核对补差或追加付款的依据，并在用途中说明原因')}</label>
      </div>
      ${attachmentField(doc, '申请附件')}
      <details class="d2-extra full-width"><summary>收款账户及备注</summary>
        <div class="form-grid">
          ${recipientFields(doc.id ? doc : context.parties.get(payeeId))}
          <div class="field full-width"><label for="payment-notes">备注</label>
            <textarea id="payment-notes" name="notes" rows="2" maxlength="500">${e(doc.notes)}</textarea></div>
        </div>
      </details>
    </div>${formActions(doc)}
  </form>`;
}

function paymentFacts(doc) {
  return dataList([
    ['申请单号', e(doc.number)], ['收款方', e(recipient(doc))], ['申请日期', e(doc.date)],
    ['申请金额', documentMoney(doc)], ...(doc.paymentMethod ? [['计划付款方式', e(doc.paymentMethod)]] : []),
    ...(doc.status === 'approved' ? [['已付金额', documentMoney(doc, doc.paidAmount)], ['申请待付', documentMoney(doc, doc.remainingAmount)]] : []),
    ...(doc.currency === 'CNY' ? [] : [['人民币汇率', e(doc.rate)], ['折合人民币', money(doc.cnyAmount)]]),
    ...(doc.dueDate ? [['应付日期', e(doc.dueDate)]] : []),
    ...(doc.purpose ? [['用途', e(doc.purpose)]] : []),
    ['申请人', roles[doc.createdBy]], ['审批状态', purchaseStatus(doc)],
  ]) + (doc.payeeBank || doc.payeeAccount || doc.payeeAccountName || doc.notes ? `<details class="d2-extra"><summary>收款账户及备注</summary>${dataList([
    ...recipientFacts(doc), ['备注', text(doc.notes)],
  ])}</details>` : '');
}

function paymentLineTable(doc, context) {
  return table(['付款类型', '订单号', '采购合同号', '申请金额', '已付金额', '申请待付', '结汇单关联'], doc.lines.map((line) => `
    <tr><th scope="row">${paymentTypes[line.type]}</th><td>${line.type === 'indirect' ? '公司间接费用' : relatedSale(context, line.saleId)}</td>
      <td>${relatedPurchase(context, line.purchaseId)}</td><td class="number">${documentMoney(doc, line.amount)}</td>
      <td class="number">${documentMoney(doc, line.paidAmount)}</td><td class="number">${doc.status === 'approved' ? documentMoney(doc, line.remainingAmount) : '—'}</td><td>${line.paidAmount ? collectionLabels[line.collectionStatus] : '—'}</td></tr>`));
}

function lineTarget(line, context) {
  return [saleName(context, line.saleId), purchaseName(context, line.purchaseId)].filter(Boolean).join(' / ') || paymentTypes[line.type];
}

function actuals(doc, context, owner) {
  if (!doc.records.length) return '<p class="muted">暂无付款记录。</p>';
  return `<div class="actual-records">${doc.records.map((record) => {
    const link = owner ? fundLink('payment', { id: record.id, number: record.number }) : e(record.number);
    const details = record.originalAccessible ? `<details class="d2-extra"><summary>银行信息与凭证</summary>
      ${dataList([
        ...recipientFacts(record), ['付款账户', text(record.account)], ['银行流水号', text(record.reference)],
        [record.feeNotAllocated ? '付款单手续费' : '手续费', documentMoney(record, record.fee)],
        ...(record.currency === 'CNY' ? [] : [['手续费折合人民币', money(record.feeCnyAmount)]]),
        ['经办人', roles[record.createdBy]], ['备注', text(record.notes)],
      ])}
      ${contractAttachments(doc, record)}</details>` : '';
    return `<section><h3>${e(record.date)} · 分配金额 ${documentMoney(record)}</h3>
      ${dataList([
        ...(record.originalAccessible ? [['付款单号', link], ['收款方', e(record.payeeName)], ['付款方式', e(record.paymentMethod || '未记录')]] : []),
        ...(record.currency === 'CNY' ? [] : [['人民币汇率', e(record.rate)], ['折合人民币', money(record.cnyAmount)]]),
      ])}
      <ul class="plain-list">${record.allocations.map((allocation) => `<li>${e(lineTarget(doc.lines.find((line) => line.id === allocation.lineId), context))}
        <strong>${documentMoney(record, allocation.amount)}</strong></li>`).join('')}</ul>
      ${details}
    </section>`;
  }).join('')}</div>`;
}

function paymentProjection(session, doc) {
  const entries = session.getPurchaseProjection(doc.id);
  if (!entries.length) return '';
  return table(['采购合同号', '合同金额', '已付货款', '其他申请占用', '本次申请', '预计累计'], entries.map((entry) => `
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
      action('登记付款', 'record-payment', doc.id, matches.length ? 'secondary' : 'primary') : '');
  return '<a class="back-link" href="#/payments">← 返回付款管理</a>' +
    heading('付款申请详情', `${doc.number} · ${recipient(doc)} · ${doc.status === 'approved' ? paymentStatuses[doc.paymentStatus] : saleStatuses[doc.status]}`, `<div class="heading-actions">${actions}</div>`) +
    (matches.length ? '<p class="approval-note">已有付款可关联，请核对后选择。</p>' : '') +
    panel('申请信息', '', filed(paymentFacts(doc))) +
    group(panel('申请明细', '', paymentLineTable(doc, context))) +
    (projection ? group(`<details class="change-log"><summary>采购合同付款进度</summary>${projection}</details>`) : '') +
    group(panel('实际付款记录', '', filed(actuals(doc, context, owner)))) +
    `<div class="detail-panels">
      ${doc.attachments.length ? panel('申请附件', '', filed(contractAttachments(doc))) : ''}
      ${panel('审批记录', '', filed(history(doc)))}
    </div>`;
}

export function procurementReview(session, doc) {
  const context = purchasingContext(session);
  const purchase = Boolean(doc.supplierId);
  const projection = purchase ? '' : paymentProjection(session, doc);
  return `<div class="review-details">
    ${purchase ? purchaseFactSheet(doc, context) + '<h3>货款进度</h3>' + purchaseStats(doc) :
      paymentFacts(doc) + '<h3>付款明细</h3>' + paymentLineTable(doc, context)}
    ${projection ? '<h3>采购货款及占用</h3>' + projection : ''}
    <h3>附件</h3>${contractAttachments(doc)}${doc.history.length > 1 ? '<h3>审批记录</h3>' + history(doc) : ''}
  </div>${approvalForm(doc, purchase && doc.saleId && doc.saleStatus !== 'approved' ? unapprovedSaleMessage : '')}`;
}

export function earlyPurchaseForm(doc, context) {
  return `<form data-form="approve-early-purchase" data-id="${e(doc.id)}">
    ${purchaseUpstream(doc.saleStatus)}
    <div class="d2-reference">${dataList([
      ['采购合同号', e(doc.number)], ['订单号', relatedSale(context, doc.saleId)],
      ['供应商', e(partyName(context, doc.supplierId))], ['合同金额', documentMoney(doc)],
    ])}</div>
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
    const order = line.saleId ? saleName(context, line.saleId) + ' · ' : '';
    return [{ line, label: e(order + label) }];
  });
  return `<form data-form="record-payment" data-id="${e(doc.id)}">
    <aside class="d2-reference">${dataList([
      ['申请单号', e(doc.number)], ['收款方', e(recipient(doc))],
      ['申请待付', documentMoney(doc, doc.remainingAmount)], ['币种', e(doc.currency)],
    ])}${risks.length ? `<p class="risk">请核对采购超付风险：${risks.map(({ number }) => e(number)).join('、')}</p>` : ''}</aside>
    <div class="form-grid">
      ${numberInput(requiredLabel('付款金额'), 'amount', '', 'min="0.01" step="0.01" max="' + doc.remainingAmount + '" required autofocus')}
      ${textInput(requiredLabel('付款日期'), 'date', today(), 'type="date" required')}
      ${exchangeField(doc.currency==='CNY'?1:'', doc.currency)}
      ${payeeFields([...context.parties.values()], doc, { approved: true })}
      ${methodField(doc.paymentMethod)}
      ${textInput(requiredLabel('付款单号'), 'number', '', 'required maxlength="80"')}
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
      <details class="d2-extra full-width"><summary>银行信息与凭证</summary><div class="form-grid">
        ${recipientFields(doc)}
        ${textInput('付款账户', 'account', '', 'maxlength="150"')}
        ${textInput('银行流水号', 'reference', '', 'maxlength="150"')}
        ${numberInput('手续费', 'fee', '', 'min="0" step="0.01"')}
        ${attachmentField({}, '付款凭证')}
        <div class="field full-width"><label for="actual-notes">备注</label>
          <textarea id="actual-notes" name="notes" rows="2" maxlength="500"></textarea></div>
      </div></details>
      ${paymentIdentityFields()}
    </div>
    <p class="form-error" role="alert" hidden></p><div class="dialog-actions">
      ${action('取消', 'close-dialog', null, 'quiet')}
      <button class="button primary" type="submit">保存付款</button>
    </div>
  </form>`;
}

export function linkedPurchasing(session, saleId) {
  const context = purchasingContext(session);
  const purchases = [...context.purchases.values()].filter((doc) => doc.saleId === saleId);
  const applications = session.listPaymentApplications().filter((doc) => doc.lines.some((line) => line.saleId === saleId));
  const rows = applications.flatMap((doc) => doc.lines.filter((line) => line.saleId === saleId).map((line) => `
    <tr><th scope="row">${paymentLink(doc)} · ${e(line.id.replace('line-', '明细 '))}
      ${doc.purpose ? `<small class="cash-cell-note">${e(doc.purpose)}</small>` : ''}</th><td>${paymentTypes[line.type]}</td><td>${relatedPurchase(context, line.purchaseId)}</td>
      <td class="number">${documentMoney(doc, line.amount)}</td><td class="number">${documentMoney(doc, line.paidAmount)}</td>
      <td class="number">${doc.status === 'approved' ? documentMoney(doc, line.remainingAmount) : '—'}</td>
      <td>${purchaseStatus(doc)}</td></tr>`));
  return group(panel('关联采购合同', '', purchaseTable(purchases, context, true))) +
    group(panel('订单付款明细', '', table(
      ['申请单号', '付款类型', '采购合同号', '申请金额', '已付金额', '申请待付', '审批状态'], rows, '暂无订单付款', '可按订单用途发起付款申请。',
    )));
}

export function workbenchPurchasing(session) {
  const context = purchasingContext(session);
  const purchases = [...context.purchases.values()];
  const applications = session.listPaymentApplications();
  return group(panel('我的采购', '', purchaseTable(purchases, context))) +
    group(panel('我的付款申请', '', paymentTable(applications)));
}
