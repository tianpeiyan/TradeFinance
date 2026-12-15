import { confirmedTargets } from './receivable-targets.mjs';
import { recipientFacts } from './payee-ui.mjs';
import { bankReferenceOf, fundIdentity } from './cash-values.mjs';
import { decimalUnits, sumCents, toAmount } from './money.mjs';
import { roles } from './demo-session.mjs';
import { paymentTypes, collectionLabels } from './actual-payments.mjs';
import {
  action, badge, contractAttachments, dataList, dateTime, e, filterActions, filterResults, heading, matches,
  metric, money, options, orderLink, panel, table, text,
} from './view-components.mjs';

export const cashSection = (body) => `<div class="cash-section">${body}</div>`;
export const cashBody = (body) => `<div class="panel-body">${body}</div>`;
export const native = (record, amount = record.amount) => money(amount, record.currency);
export const recordLink = (page, id, number) =>
  `<a class="record-link" href="#/${page}/${e(id)}">${e(number || id)}</a>`;

const moneyRoutes = { receipt: 'receipts', payment: 'payments', tax: 'settlement', receivable: 'receivables',
  goods: 'purchasing', authorization: 'payments', direct: 'payments', sale: 'sales' };
export function fundLink(kind, doc, reopen = false, query = '') {
  const { id, number, bankReference } = fundIdentity(doc);
  const link = (value) => `<a class="record-link" href="#/${moneyRoutes[kind]}/${e(id)}"${reopen ? ' data-reopen-editor' : ''}>${e(value)}</a>`;
  const bank = bankReference === number ? e(bankReference) : link(bankReference);
  const reveal = query?.trim() && matches(query, bankReference);
  return `<span class="fund-identity">${link(number)}</span>${
    bankReference ? '<details class="cash-cell-note"' + (reveal ? ' open' : '') + '><summary>银行流水号</summary>' + bank + '</details>' : ''}`;
}
export function sourceLink(session, { kind, sourceId, number, bankReference }, reopen = false) {
  if (!sourceId) return '—';
  if (!['receipt', 'payment', 'tax'].includes(kind)) return recordLink(moneyRoutes[kind], sourceId, number);
  const current = session.getFundIdentity(kind, sourceId);
  const renamed = number && number !== current.number && (bankReference !== undefined || number !== current.bankReference);
  const changedBank = bankReference !== undefined && bankReference !== current.bankReference;
  const saved = [
    renamed ? '保存时编号 ' + e(number) : '',
    changedBank ? '保存时银行流水号 ' + e(bankReference || '未填') : '',
  ].filter(Boolean).join(' · ');
  return (saved ? '<small>' + saved + '</small><br>当前 ' : '') + fundLink(kind, current, reopen);
}
export const settlementLink = (version) => recordLink('settlement', version.id, version.number);
export const settlementStatus = (version) => version.status === 'stale'
  ? '<span class="badge pending">待更新</span>' : '<span class="badge approved">已保存</span>';

export function settlementDisclosure(doc) {
  const { provisional, excludedPayments, excludedReceipts, firstDate, lastDate } = doc.scope;
  const range = !firstDate ? '' : firstDate === lastDate ? firstDate : firstDate + ' 至 ' + lastDate;
  const partial = excludedPayments > 0 || excludedReceipts > 0;
  return `<div class="settlement-scope" data-settlement-scope>
    <span class="badge draft">${partial ? '部分结算' : doc.options.scopeMode ? '全单结算' : '历史范围'}</span>
    ${provisional ? '<span class="badge pending">阶段结算</span>' : ''}
    ${provisional || doc.status === 'stale' ? '<a href="#/workbench">查看当前待办</a>' : ''}
    ${partial ? `<span>未结算支出 <strong>${money(excludedPayments)}</strong></span>
      <span>未结算收入 <strong>${money(excludedReceipts)}</strong></span>
      <span>全单收支差额 <strong>${money(doc.scope.cashDifference)}</strong></span>` : ''}
    ${range ? `<span class="muted">收付日期 ${e(range)}</span>` : ''}
  </div>`;
}

const reversalText = ({ reason, role, date }) => `${reason ? '<span class="reason">' + e(reason) + '</span>' : ''}
  <small class="muted">${roles[role]} · ${dateTime(date)}</small>`;

export function incomeDetails(session, doc) {
  const review = doc.distinctTransaction;
  return [
    ['收款账户', text(doc.account || '未填写')], ['银行流水号', text(doc.bankReference || '未填写')],
    ...(review ? [['不同交易依据', reversalText(review)], ['已比对到账', review.relatedIncomeIds.map((id) => {
      const tax = id.startsWith('tax-');
      const row = tax ? session.getTaxReceipt(id) : session.getReceipt(id);
      return fundLink(tax ? 'tax' : 'receipt', row);
    }).join('、')]] : []),
  ];
}

export function fundingBasis(session, share) {
  if (share?.kind !== 'payment') return '';
  const purchase = share.purchaseId ? session.getPurchase(share.purchaseId) : null;
  const application = share.applicationId ? session.getPaymentApplication(share.applicationId) : null;
  const purchaseLink = purchase && recordLink('purchasing', purchase.id, purchase.number);
  const applicationLink = application && recordLink('payments', application.id, application.number) + (application.purpose ? ' · ' + e(application.purpose) : '');
  return [purchaseLink, applicationLink].filter(Boolean).join('<br>') ||
    (share.type === 'goods' ? '待补充采购合同' : e(share.history?.[0]?.reason || paymentTypes[share.type]));
}

function allocationStatus(amount, balance) {
  if (!balance) return ['assigned', '已分配'];
  return balance === amount ? ['unassigned', '未分配'] : ['partial', '部分分配'];
}

const currentShare = (share) => share.status === 'active';
const total = (shares, key) => toAmount(sumCents(shares,
  (share) => decimalUnits(share[key], 2, '分配金额', { allowZero: true })));
const amountFields = (doc) => doc.currency === 'CNY' ? [] : [
  ['人民币汇率', e(doc.rate)], ['折合人民币', money(doc.cnyAmount)],
];
const bankDetails = (doc, fields) =>
  `<details class="d2-extra"><summary>银行信息与凭证</summary>${dataList(fields)}${contractAttachments(doc)}</details>`;

function receiptTargets(session) {
  const key = (row) => row.saleId + ':' + row.currency;
  const confirmed = Map.groupBy(confirmedTargets(session), key);
  const cache = new Map();
  return (share) => {
    const id = key(share);
    if (!cache.has(id)) {
      const docs = confirmed.get(id) ?? [];
      const eligible = docs.filter(d => d.outstandingAmount > 0);
      cache.set(id, { eligible, label: !docs.length ? '预收' : eligible.length ? '待核销收款' : '多收待处理' });
    }
    return cache.get(id);
  };
}

export function receiptsPage(session, filters) {
  const records = session.listReceipts();
  const orders = new Map(session.listSales().map(d => [d.id, d]));
  const customers = new Map(session.listCustomers().map(d => [d.id, d.name]));
  const targets = receiptTargets(session);
  const rows = [...records].reverse().flatMap((doc) => {
    const shares = doc.allocations.filter(currentShare);
    const assigned = [...new Set(shares.map(a => orders.get(a.saleId)))];
    const party = customers.get(doc.customerId);
    const [status, label] = allocationStatus(doc.amount, doc.unallocatedAmount);
    if (!matches(filters.query, doc.number, doc.bankReference, doc.payerName, party, ...assigned.map(d => d.number)) ||
        (filters.date && filters.date !== doc.date) || (filters.status && status !== filters.status)) return [];
    const pending = shares.filter(a => a.uncollectedAmount > 0);
    const state = !doc.customerId ? '待认领' : doc.unallocatedAmount ? label : !pending.length ? '已核销'
      : [...new Set(pending.map(a => targets(a).label))].join('、');
    const remaining = status === 'partial' ? '未分配 ' + native(doc, doc.unallocatedAmount) : '';
    return [`<tr><td>${e(doc.date)}</td><th scope="row">${fundLink('receipt', doc, false, filters.query)}</th>
      <td>${party ? e(party) : '待认领 · ' + e(doc.payerName)}
        ${assigned.length ? '<details><summary>订单分配</summary>' + assigned.map(orderLink).join('、') + '</details>' : ''}</td>
      <td class="number">${native(doc)}</td><td>${e(doc.currency)}</td>
      <td>${state}${remaining && doc.customerId ? '<small class="cash-cell-note">' + remaining + '</small>' : ''}</td></tr>`];
  });
  const search = `<form class="filters" data-form="filter-receipts">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="收款单号 / 银行流水号 / 客户 / 订单号"></label>
    <div class="field"><label for="receipt-filter-status">分配状态</label><select id="receipt-filter-status" name="status">${options([
      ['', '全部状态'], ['unassigned', '未分配'], ['partial', '部分分配'], ['assigned', '已分配'],
    ], filters.status)}</select></div>
    <label>收款日期<input name="date" type="date" value="${e(filters.date)}"></label>
    ${filterActions()}</form>`;
  return heading('收款管理', '', action('登记收款', 'new-cash-receipt', null, 'primary')) +
    panel('收款单', '', search + filterResults(table(
      ['收款日期', '收款单号', '客户', '收款金额', '币种', '状态'],
      rows, records.length ? '暂无符合条件的收款单' : '暂无收款单', records.length ? '请调整筛选条件。' : '',
    )));
}

function collectionLinks(session, share) {
  const applied = share.collections.filter(currentShare);
  if (!applied.length) return '—';
  return `<ul class="reference-links">${applied.map((item) => {
    const doc = session.getReceivable(item.receivableId);
    return `<li>${recordLink('receivables', doc.id, doc.number)} · ${native(item)}</li>`;
  }).join('')}</ul>`;
}

function allocationButton(doc, share) {
  if (share.status === 'reversed') return '已撤销' + reversalText(share.reversal);
  const blocked = share.collectedAmount > 0;
  return `<button type="button" class="button danger" data-action="reverse-receipt-share" data-id="${e(share.id)}"
      data-source="${e(doc.id)}"${blocked ? ' disabled' : ''}>撤销订单分配</button>
    ${blocked ? '<small class="cash-cell-note">请先撤销核销</small>' : ''}`;
}

export function receiptDetails(session, doc) {
  const customers = new Map(session.listCustomers().map((item) => [item.id, item]));
  const targets = receiptTargets(session);
  const rows = doc.allocations.map((share) => {
    const sale = session.getSale(share.saleId);
    const pending = currentShare(share) && doc.customerId && share.uncollectedAmount ? targets(share) : null;
    const note = !currentShare(share) ? '' : !doc.customerId ? '暂定分配 · 待认领' :
      pending ? pending.label + ' ' + native(share, share.uncollectedAmount) : '已核销';
    const oldParty = !currentShare(share) && share.customerId ? customers.get(share.customerId) : null;
    const eligible = pending?.eligible ?? [];
    const onward = eligible.map((item) => `<button type="button" class="button secondary" data-action="review-cash-collections"
      data-id="${e(item.id)}" data-line="${e(item.receivableLineId)}" data-share="${e(share.id)}" data-kind="receipt">核销收款 · ${e(item.number)}</button>`).join('');
    return `<tr><th scope="row">${orderLink(sale)}${note ? `<small class="cash-cell-note">${note}</small>` : ''}
      ${oldParty ? `<small class="cash-cell-note">原分配客户 ${e(oldParty.name)}</small>` : ''}</th>
      <td class="number">${native(share)}</td><td class="number">${money(share.cnyAmount)}</td>
      <td class="number">${currentShare(share) && doc.customerId ? native(share, share.collectedAmount) : '—'}</td>
      <td>${collectionLinks(session, share)}</td>
      <td>${onward} ${allocationButton(doc, share)}</td></tr>`;
  });
  const controls = doc.voided ? '' : (doc.customerId ? '' : action('认领客户', 'claim-cash-receipt', doc.id, 'primary')) +
    (doc.unallocatedAmount > 0 ? action('关联订单', 'allocate-cash-receipt', doc.id, doc.customerId ? 'primary' : 'secondary') : '');
  const customer = customers.get(doc.customerId);
  return '<a class="back-link" href="#/receipts">← 返回收款管理</a>' +
    heading('收款单详情', doc.number, controls ? `<div class="heading-actions">${controls}</div>` : '') +
    `<div class="metrics">
      ${metric('收款金额', native(doc), e(doc.currency), null, 'featured-metric')}
      ${metric(doc.customerId ? '已分配金额' : '暂定分配金额', native(doc, doc.allocatedAmount), '')}
      ${metric('未分配金额', native(doc, doc.unallocatedAmount), '', 'receipt-unallocated-amount')}
    </div>` +
    panel('收款单', '', cashBody(dataList([
      ['收款日期', e(doc.date)], ['客户', customer ? e(customer.name) : '待认领'],
      ...(customer?.name !== doc.payerName ? [['付款人名称', e(doc.payerName)]] : []),
      ...amountFields(doc), ...(doc.reason ? [['说明', text(doc.reason)]] : []),
      ...(doc.claim?.reason ? [['认领依据', e(doc.claim.reason)]] : []),
      ...(doc.claim ? [['认领人及时间', roles[doc.claim.role] + ' · ' + dateTime(doc.claim.date)]] : []),
    ]) + bankDetails(doc, incomeDetails(session, doc)))) +
    cashSection(panel('订单分配', '', table(
      ['订单号', '分配金额', '折合人民币', '已核销金额', '结汇单', '操作'], rows,
      '尚无订单分配',
    )));
}

export function actualPaymentsTable(records, session, query) {
  const rows = [...records].reverse().map((doc) => {
    const shares = doc.allocations.filter(currentShare);
    const types = [...new Set(shares.map(a => paymentTypes[a.type]))];
    const incomplete = shares.some(a => a.saleId && (!a.applicationId || (a.type === 'goods' && !a.purchaseId)));
    const state = doc.unallocatedAmount ? '未分配 ' + native(doc, doc.unallocatedAmount)
      : shares.some((item) => item.type === 'goods' && !item.saleId) ? '待关联销售订单' : incomplete ? '已付待补手续' : '已付款';
    const expand = session && shares.length ? '<details><summary>查看关联</summary>' + shares.map(a =>
      (a.saleId ? orderLink(session.getSale(a.saleId)) : a.type === 'goods' ? '未关联销售订单' : '公司') + ' · ' + native(a) + ' ' + fundingBasis(session, a) +
      (a.saleId ? ' · ' + collectionLabels[a.collectionStatus] : '') +
      (a.collectedAmount ? collectionLinks(session, a) : '')).join('<br>') + '</details>' : '';
    return `<tr><td>${e(doc.date)}</td><th scope="row">${fundLink('payment', doc, false, query)}</th>
      <td>${e(doc.payeeName)}<small class="cash-cell-note">${e(doc.paymentMethod || '未记录')}</small>${expand}</td><td>${types.join('、') || '—'}</td>
      <td class="number">${native(doc)}</td><td>${e(doc.currency)}</td><td>${state}</td></tr>`;
  });
  return table(['付款日期', '付款单号', '收款方', '付款类型', '付款金额', '币种', '状态'], rows, '暂无符合条件的实际付款');
}

export function actualPaymentDetails(session, doc) {
  const canAllocate = doc.origin === 'exceptional' && doc.unallocatedAmount > 0;
  const rows = doc.allocations.map((share) => {
    const sale = share.saleId ? session.getSale(share.saleId) : null;
    const purchase = share.purchaseId ? session.getPurchase(share.purchaseId) : null;
    const application = share.applicationId ? session.getPaymentApplication(share.applicationId) : null;
    const current = share.status === 'active';
    const canSupplement = current && (doc.origin === 'exceptional' || share.splitFromId);
    const missing = canSupplement && !application && share.type !== 'indirect';
    const hasPurchase = share.type !== 'goods' || purchase;
    const supplement = canSupplement && (!hasPurchase || !application) ?
      `<button type="button" class="button secondary" data-action="link-actual-payment" data-id="${e(share.id)}" data-source="${e(doc.id)}">补充手续</button>` : '';
    const split = current ? `<button type="button" class="button secondary" data-action="split-actual-payment"
      data-id="${e(share.id)}" data-source="${e(doc.id)}">拆分或重分配</button>` : '';
    return `<tr><th scope="row">${paymentTypes[share.type]}${current ? '' : '<small class="cash-cell-note">已拆分</small>'}</th>
      <td>${sale ? orderLink(sale) : share.type === 'goods' ? '未关联销售订单' : '公司间接费用'}</td>
      <td>${purchase ? recordLink('purchasing', purchase.id, purchase.number) + ' ' + badge(purchase.status) : hasPurchase || !current ? '—' : '待补充合同'}</td>
      <td>${application ? recordLink('payments', application.id, application.number) : missing ? '待补充申请' : '—'}</td>
      <td class="number">${native(share)}${share.currency === 'CNY' ? '' : '<small class="cash-cell-note">' + money(share.cnyAmount) + '</small>'}</td>
      <td>${!share.saleId ? '不适用' : collectionLinks(session, share)}</td>
      <td>${supplement} ${split}
      ${(share.history?.length || share.reversal) ? '<details><summary>变更记录</summary>' +
        (share.history ?? []).map(reversalText).join('<br>') + (share.reversal ? reversalText(share.reversal) : '') + '</details>' : ''}</td></tr>`;
  });
  const comparison = doc.distinctTransaction;
  return '<a class="back-link" href="#/payments">← 返回付款管理</a>' +
    heading('付款单详情', doc.number || doc.id, canAllocate && !doc.voided ? action('补充关联', 'allocate-actual-payment', doc.id, 'primary') : '') +
    `<div class="metrics">
      ${metric('付款金额', native(doc), e(doc.currency), null, 'featured-metric')}
      ${metric('公司支出', money(doc.cashPayment), doc.fee ? '含手续费 ' + money(doc.feeCnyAmount) : '')}
      ${metric('未分配金额', money(doc.unallocatedCnyAmount), doc.currency === 'CNY' ? '' : native(doc, doc.unallocatedAmount), 'cash-unassigned-payments')}
    </div>` +
    panel('付款单', '', cashBody(dataList([
      ['付款日期', e(doc.date)], ['收款方', e(doc.payeeName)], ['付款方式', e(doc.paymentMethod || '未记录')], ...amountFields(doc),
      ...(doc.reason ? [['补录说明', e(doc.reason)]] : []), ...(doc.notes ? [['备注', e(doc.notes)]] : []),
      ...(doc.confirmedPayeeId ? [['已核实往来单位', e(session.listCustomers().find((party) => party.id === doc.confirmedPayeeId)?.name)],
        ['核实记录', reversalText(doc.payeeConfirmation)]] : []),
    ]) + bankDetails(doc, [
      ...recipientFacts(doc),
      ['付款账户', text(doc.account || '未填写')], ['银行流水号', text(bankReferenceOf(doc) || '未填写')], ['手续费', native(doc, doc.fee)],
      ...(comparison ? [['不同真实交易核实依据', reversalText(comparison)], ['已比对付款', comparison.relatedPaymentIds.map((id) => {
        const previous = session.getActualPayment(id);
        return fundLink('payment', previous);
      }).join('、')]] : []),
    ]))) +
    cashSection(panel('付款分配', '', table(
      ['付款类型', '销售订单', '采购合同', '付款申请', '分配金额', '关联结汇单', '操作'], rows, '尚无付款分配',
    )));
}

export function receivableCash(session, doc) {
  const balance = session.getReceivableFinancials(doc.id);
  const sources = new Map();
  const rows = session.listCollections(doc.id).map((item) => {
    const receipt = item.kind === 'receipt';
    if (!sources.has(item.sourceId)) sources.set(item.sourceId, receipt ? session.getReceipt(item.sourceId) : session.getActualPayment(item.sourceId));
    const source = sources.get(item.sourceId);
    const share = source.allocations.find(({ id }) => id === item.fundAllocationId);
    const basis = fundingBasis(session, share);
    return `<tr><th scope="row">${fundLink(item.kind, source)}
      ${doc.lines.length > 1 ? '<small class="cash-cell-note">' + orderLink(session.getSale(item.saleId)) + '</small>' : ''}</th>
      <td>${receipt ? '收款' : paymentTypes[share?.type] ?? '付款'}${basis ? `<small class="cash-cell-note">${basis}</small>` : ''}</td><td>${e(source.date)}</td>
      <td class="number">${native(item)}</td><td>${e(item.rate)}</td><td class="number">${money(item.cnyAmount)}</td>
      <td>${currentShare(item)
        ? `<span class="badge approved">${receipt ? '已核销' : '已关联'}</span><small class="cash-cell-note">${roles[item.collectedBy]} · ${dateTime(item.collectedAt)}</small>`
        : `<span class="badge draft">已撤销</span>${reversalText(item.reversal)}`}</td>
      <td>${currentShare(item) ? action(receipt ? '撤销核销' : '撤销关联', 'reverse-cash-collection', item.id, 'danger') : '—'}</td></tr>`;
  });
  const unassigned = session.listReceipts().some(d => d.unallocatedAmount && d.customerId === doc.customerId && d.currency === doc.currency);
  const unassignedPayment = session.listActualPayments().some(d => d.origin === 'exceptional' && d.unallocatedAmount);
  const hasPending = balance.outstandingAmount > 0;
  const existing = (kind, label) => doc.lines.map(row => {
    if (kind === 'receipt' && !session.getReceivableFinancials(doc.id, row.id).outstandingAmount) return '';
    return `<button class="button secondary" type="button" data-action="existing-${kind}-from-receivable" data-id="${e(doc.id)}"
      data-line="${e(row.id)}">${label}${doc.saleId ? '' : ' · ' + e(session.getSale(row.saleId).number)}</button>`;
  }).join('');
  const controls = (hasPending && unassigned ? existing('receipt', '关联已有收款') : '') +
    (unassignedPayment ? existing('payment', '关联已有付款') : '');
  return `<div class="metrics cash-metrics">
    ${metric('未核销金额', native(balance, balance.outstandingAmount), '已核销金额 ' + native(balance, balance.receivedAmount), 'receivable-outstanding-amount', 'featured-metric')}
    ${metric('已核销收款', money(balance.receivedCnyAmount), '折合人民币', 'cash-formal-receipts')}
    ${doc.currency !== 'CNY' ? metric('人民币折算差额', money(balance.exchangeDifferenceCny), '') : ''}
    ${metric('已关联付款', money(balance.paymentCnyAmount), '折合人民币', 'cash-formal-payments')}
  </div>` +
    '<div id="receivable-collections" tabindex="-1">' +
    cashSection(panel('核销与付款关联', '', table(
      ['单据号', '类型', '收付日期', '金额', '汇率', '折合人民币', '状态', '操作'],
      rows, '暂无核销或付款关联',
    ), controls ? `<div class="heading-actions">${controls}</div>` : '')) + '</div>';
}

export function settlementsTable(versions, latestByOrder = false, showOrder = false) {
  const latest = new Map();
  for (const version of versions) latest.set(version.saleId, Math.max(version.version, latest.get(version.saleId) ?? 0));
  return table(['结算单号', ...(showOrder ? ['订单号', '客户'] : []), '结算日期', '版本', '结算结果', '结算范围'], [...versions].reverse().map((version) => `
    <tr><th scope="row">${settlementLink(version)}</th>
      ${showOrder ? `<td>${recordLink('sales', version.saleId, version.saleNumber)}</td>
        <td>${e(version.customerName || '旧版未记录')}</td>` : ''}
      <td class="document-date">${e(version.date)}</td>
      <td><span class="document-date">第 ${version.version} 版${latestByOrder && latest.get(version.saleId) === version.version ? ' · 最新' : ''}</span><br>${settlementStatus(version)}</td>
      <td class="number">${money(version.result)}</td><td>${settlementDisclosure(version)}</td></tr>`),
  '暂无已保存结算', '选择销售订单，发起结算。');
}

export function orderCashDetails(session, saleId) {
  const targets = receiptTargets(session);
  const sale = session.getSale(saleId);
  const customer = session.listCustomers().find(d => d.id === sale.customerId)?.name;
  const rows = [];
  for (const [kind, records] of [['receipt', session.listReceipts()], ['payment', session.listActualPayments()]]) {
    const receipt = kind === 'receipt';
    for (const doc of records) {
      const shares = doc.allocations.filter(a => a.saleId === saleId && currentShare(a));
      if (!shares.length) continue;
      const party = receipt ? customer : doc.payeeName;
      const allocated = total(shares, 'amount');
      const value = money(total(shares, 'cnyAmount'));
      const pending = receipt && !doc.customerId;
      const types = [...new Set(shares.map(a => paymentTypes[a.type]))];
      const project = pending ? '待认领' : receipt ? '收款' : types.join('、');
      const link = fundLink(kind, doc);
      const detail = `<details><summary>查看分配</summary>
        ${receipt ? '收款金额' : '付款金额'} ${native(doc)} · 分配金额 ${native(doc, allocated)}
        ${doc.currency === 'CNY' ? '' : ' · 汇率 ' + e(doc.rate)}
        ${shares.map(share =>
          `<div>${receipt ? '已核销金额' : paymentTypes[share.type] + ' · 已关联金额'} ${native(share, share.collectedAmount)}
          ${share.uncollectedAmount ? ' · ' + (receipt ? targets(share).label + ' ' : '未关联结汇单 ') + native(share, share.uncollectedAmount) : ''}
          ${fundingBasis(session, share)}${share.collectedAmount ? collectionLinks(session, share) : ''}</div>`).join('')}</details>`;
      rows.push(`<tr><td>${e(doc.date)}</td><th scope="row">${link}</th>
        <td>${e(pending ? doc.payerName : party)}</td><td>${project}${pending ?
          `<small class="cash-cell-note">暂定分配 ${native(doc, allocated)}，请先认领客户。</small>` : detail}</td>
        <td class="number">${receipt && !pending ? value : '—'}</td><td class="number">${receipt ? '—' : value}</td></tr>`);
    }
  }
  for (const doc of session.listTaxReceipts(saleId)) {
    rows.push(`<tr><td>${e(doc.date)}</td><th scope="row">${fundLink('tax', doc)}</th>
      <td>—</td><td>实际退税</td><td class="number">${money(doc.cnyAmount)}</td><td class="number">—</td></tr>`);
  }
  return '<div id="cash-order-funds" tabindex="-1">' + cashSection(panel('订单资金明细', '人民币', table(
    ['收付日期', '单据号', '往来单位', '收支项目', '收入', '支出'], rows, '本订单暂无实际收支',
  ))) + '</div>';
}

export function cashMovements(session, filters, kind = '') {
  const labels = { receipt: '客户实收', payment: '付款本金', tax: '实际退税' };
  const rows = session.listCashMovements(filters).filter((record) => (!labels[kind] || record.kind === kind) &&
    matches(filters.query, record.number, record.bankReference)).map((record) => `<tr>
    <th scope="row">${fundLink(record.kind, record, false, filters.query)}</th><td>${labels[record.kind]}</td>
    <td>${e(record.date)}</td><td>${e(record.party)}</td><td class="number">${native(record)}</td>
    <td>${e(record.rate)}</td><td class="number">${money(record.cnyAmount)}</td>
    <td class="number">${record.kind === 'payment' ? money(record.feeCnyAmount) : '—'}</td></tr>`);
  const label = labels[kind];
  return `<section id="cash-movements" tabindex="-1" aria-label="期间资金明细">${panel(label ? label + '明细' : '资金明细',
    filters.query ? '仅筛选明细，汇总金额不变。' : '',
    table(['单据号', '类型', '收付日期', '往来单位', '金额', '汇率', '折合人民币', '手续费 CNY'],
      rows, filters.query ? '暂无匹配的流水' : label ? '该期间暂无' + label : '该期间暂无实际资金', '可调整搜索条件或资金日期。'),
    label ? '<a class="button secondary" href="#/dashboard" data-focus-id="cash-movements">查看全部资金</a>' : '')}</section>`;
}
