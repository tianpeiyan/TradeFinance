import { completeBankId, bankReferenceOf, fundIdentity, fundLabel } from './cash-values.mjs';
import { roles } from './demo-session.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { collectionLabels } from './actual-payments.mjs';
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
export function fundLink(kind, doc, reopen = false) {
  const { id, number, bankReference } = fundIdentity(doc);
  const link = (value) => `<a class="record-link" href="#/${moneyRoutes[kind]}/${e(id)}"${reopen ? ' data-reopen-editor' : ''}>${e(value)}</a>`;
  const bank = bankReference === number ? e(bankReference) : link(bankReference);
  return `<span class="fund-identity">登记号 ${link(number)}${
    bankReference ? '<small class="cash-cell-note">银行参考号 ' + bank + '</small>' : ''}</span>`;
}
export function sourceLink(session, { kind, sourceId, number, bankReference }, reopen = false) {
  if (!sourceId) return '—';
  if (!['receipt', 'payment', 'tax'].includes(kind)) return recordLink(moneyRoutes[kind], sourceId, number);
  const current = session.getFundIdentity(kind, sourceId);
  const renamed = number && number !== current.number && (bankReference !== undefined || number !== current.bankReference);
  const changedBank = bankReference !== undefined && bankReference !== current.bankReference;
  const saved = [
    renamed ? '保存时编号 ' + e(number) : '',
    changedBank ? '保存时银行参考号 ' + e(bankReference || '未填') : '',
  ].filter(Boolean).join(' · ');
  return (saved ? '<small>' + saved + '</small><br>当前 ' : '') + fundLink(kind, current, reopen);
}
export const settlementLink = (version) => recordLink('settlement', version.id, version.number);
export const settlementStatus = (version) => version.status === 'stale'
  ? '<span class="badge pending">待更新</span>' : '<span class="badge approved">已保存</span>';

export function settlementDisclosure(doc) {
  const { provisional, excludedPayments, excludedReceipts, firstDate, lastDate } = doc.scope;
  const range = !firstDate ? '无纳入资金' : firstDate === lastDate ? firstDate : firstDate + ' 至 ' + lastDate;
  const state = provisional ? '阶段性核算' : doc.extractedAt ? '本版无未结事项' : '旧版未记录完整提示';
  return `<div class="settlement-scope" data-settlement-scope>
    <span class="badge ${provisional ? 'pending' : 'draft'}">${state}</span>
    ${provisional || doc.status === 'stale' ? '<a href="#/workbench">查看当前待办</a>' : ''}
    <span>已付未纳入 <strong>${money(excludedPayments)}</strong></span>
    <span>实收未纳入 <strong>${money(excludedReceipts)}</strong></span>
    <small>纳入资金日期 · ${e(range)}</small>
  </div>`;
}
const reversalText = ({ reason, role, date }) => `<span class="reason">${e(reason)}</span>
  <small class="muted">${roles[role]} · ${dateTime(date)}</small>`;

export const bankStatus = (doc) => completeBankId(doc) ? '' : '<small class="cash-cell-note">银行标识不完整，待核对</small>';

export function incomeDetails(session, doc) {
  const review = doc.distinctTransaction;
  return [
    ['到账账户', text(doc.account)], ['银行外部参考号', text(doc.bankReference)],
    ...(!completeBankId(doc) ? [['到账核对', '银行标识不完整，待核对']] : []),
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
  const applicationLink = application && recordLink('payments', application.id, application.number) + ' · ' + e(application.purpose);
  return [purchaseLink, applicationLink].filter(Boolean).join('<br>') ||
    (share.type === 'goods' ? '待补充采购合同' : e(share.history?.[0]?.reason || paymentTypes[share.type]));
}

function allocationStatus(amount, balance) {
  if (!balance) return ['assigned', '已分配'];
  return balance === amount ? ['unassigned', '未分配'] : ['partial', '部分分配'];
}

export function receiptsPage(session, filters) {
  const records = session.listReceipts();
  const orders = new Map(session.listSales().map(d => [d.id,d]));
  const assigned = record => [...new Set(record.allocations.filter(a=>a.status==='active').map(a=>orders.get(a.saleId)))];
  const rows = records.filter((doc) => {
    const [status] = allocationStatus(doc.amount, doc.unallocatedAmount);
    return matches(filters.query, doc.number, doc.bankReference, doc.payerName, ...assigned(doc).map(d=>d.number)) && (!filters.date || filters.date === doc.date) &&
      (!filters.status || status === filters.status);
  }).reverse().map((doc) => `<tr><th scope="row">${fundLink('receipt', doc)}${bankStatus(doc)}</th>
    <td>${e(doc.payerName)}<small class="cash-cell-note">${assigned(doc).map(orderLink).join('、')}</small></td><td>${e(doc.date)}</td><td class="number">${native(doc)}</td>
    <td class="number">${money(doc.cnyAmount)}</td><td class="number">${native(doc, doc.unallocatedAmount)}</td>
    <td>${allocationStatus(doc.amount, doc.unallocatedAmount)[1]}${!doc.customerId ? '<small class="cash-cell-note">待认领</small>' :
      doc.allocations.some((share) => share.status === 'active' && share.uncollectedAmount > 0) ? '<small class="cash-cell-note">含待核销余额</small>' : ''}</td></tr>`);
  const search = `<form class="filters" data-form="filter-receipts">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="登记号 / 参考号 / 付款人 / 订单"></label>
    <div class="field"><label for="receipt-filter-status">分配状态</label><select id="receipt-filter-status" name="status">${options([
      ['', '全部状态'], ['unassigned', '未分配'], ['partial', '部分分配'], ['assigned', '已分配'],
    ], filters.status)}</select></div>
    <label>实际到账日期<input name="date" type="date" value="${e(filters.date)}"></label>
    ${filterActions()}</form>`;
  return heading('收款管理', '登记实际到账，核对客户水单和订单分配。', action('登记收款', 'new-cash-receipt', null, 'primary')) +
    panel('客户水单', '点击水单编号查看原始记录、分配及撤销历史。', search + filterResults(table(
      ['水单编号', '付款人 / 订单', '实际到账日期', '原始到账', '折合人民币', '原币未分配', '分配状态'],
      rows, '暂无符合条件的水单', records.length ? '可调整或清除筛选条件。' : '尚未登记客户水单，可从「登记收款」录入实际到账。',
    )));
}

function collectionLinks(session, share) {
  const applied = share.collections.filter((item) => item.status === 'active');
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
    ${blocked ? '<small class="cash-cell-note">请先撤销正式归集</small>' : ''}`;
}

export function receiptDetails(session, doc) {
  const customers = new Map(session.listCustomers().map((item) => [item.id, item]));
  const confirmedSales = Map.groupBy(session.listReceivables().filter((item) => item.status === 'confirmed'), (item) => item.saleId);
  const rows = doc.allocations.map((share) => {
    const sale = session.getSale(share.saleId);
    const hasTarget = confirmedSales.has(sale.id);
    const note = share.status !== 'active' ? '' : !doc.customerId ? '暂定分配 · 待认领' : sale.status !== 'approved' ? '订单待通过审批'
      : !hasTarget ? '预收 · 待确认结汇' : share.uncollectedAmount ? '含待归集余额' : '已正式归集';
    const oldParty = share.status === 'reversed' && share.customerId ? customers.get(share.customerId) : null;
    const pendingBalance = doc.customerId && share.status === 'active' && share.collections.length && share.uncollectedAmount > 0;
    const uncollected = native(share, share.uncollectedAmount);
    const linked = new Set(share.collections.filter((item) => item.status === 'active').map((item) => item.receivableId));
    const eligible = doc.customerId && share.status === 'active' && share.uncollectedAmount > 0 && sale.status === 'approved'
      ? (confirmedSales.get(sale.id) ?? []).filter((item) => item.currency === doc.currency && !linked.has(item.id) &&
        session.getReceivableFinancials(item.id).outstandingAmount > 0) : [];
    const onward = eligible.length ? `<small class="cash-cell-note">可前往核销：${eligible.map((item) => recordLink('receivables', item.id, item.number)).join('、')}</small>` : '';
    return `<tr><th scope="row">${orderLink(sale)}${note ? `<small class="cash-cell-note">${note}</small>` : ''}
      ${oldParty ? `<small class="cash-cell-note">原分配客户 ${e(oldParty.name)}</small>` : ''}</th>
      <td class="number">${native(share)}</td><td class="number">${money(share.cnyAmount)}</td>
      <td class="number">${pendingBalance
        ? `待处理客户余额 ${uncollected}<small class="cash-cell-note">款项仍在原水单，未发生退款。</small>` : uncollected}${onward}</td>
      <td>${collectionLinks(session, share)}</td>
      <td>${allocationButton(doc, share)}</td></tr>`;
  });
  const controls = (doc.customerId ? '' : action('认领客户', 'claim-cash-receipt', doc.id, 'primary')) +
    (doc.unallocatedAmount > 0 ? action('分配订单', 'allocate-cash-receipt', doc.id, doc.customerId ? 'primary' : 'secondary') : '');
  const customer = customers.get(doc.customerId);
  const ownership = customer ? dataList([
    ['归属客户', e(customer.name)],
    ...(doc.claim ? [['认领依据', e(doc.claim.reason)], ['认领人及时间', roles[doc.claim.role] + ' · ' + dateTime(doc.claim.date)]] : []),
  ]) : '<p class="approval-note">待认领。请核对实际汇款用途并确认归属客户，再办理核销。</p>';
  return '<a class="back-link" href="#/receipts">← 返回收款管理</a>' +
    heading('收款详情', fundLabel(doc), controls ? `<div class="heading-actions">${controls}</div>` : '') +
    `<div class="metrics">
      ${metric('原始到账', native(doc), '原币 · ' + e(doc.currency), null, 'featured-metric')}
      ${metric('已分配', native(doc, doc.allocatedAmount), '有效订单分配 · 原币')}
      ${metric('未分配', native(doc, doc.unallocatedAmount), '仍可分配 · 原币', 'receipt-unallocated-amount')}
    </div>` +
    panel('原始水单', '按实际到账日期计入公司实收。原始水单更正及实际退款目前不支持。', cashBody(dataList([
      ['水单编号', e(doc.number)], ['付款人', e(doc.payerName)], ['实际到账日期', e(doc.date)],
      ['人民币汇率', e(doc.rate)], ['历史折合人民币', money(doc.cnyAmount)], ...incomeDetails(session, doc), ['说明', text(doc.reason)],
    ]) + contractAttachments(doc))) +
    cashSection(panel('客户归属', '', cashBody(ownership))) +
    cashSection(panel('订单分配', '正式归集前保留预收及待归集余额。撤销关系后，原始到账继续保留。', table(
      ['销售订单', '分配原币', '折合人民币', '原币待归集', '正式归集至', '操作'], rows,
      '尚无订单分配', '核对到账用途后，可将款项分给一个或多个订单。',
    )));
}

function paymentNeedsLinks(doc) {
  return doc.unallocatedAmount > 0 || doc.allocations.some((share) => share.status === 'active' &&
    (!share.applicationId || (share.type === 'goods' && !share.purchaseId)));
}

export function actualPaymentsTable(records, session) {
  const rows = [...records].reverse().map((doc) => `<tr>
    <th scope="row">${fundLink('payment', doc)}</th>
    <td>${e(doc.payeeName)}${session && doc.allocations.some(active=>active.status==='active') ?
      '<details><summary>查看关联</summary>'+doc.allocations.filter(a=>a.status==='active').map(a=>
        (a.saleId?orderLink(session.getSale(a.saleId)):'公司')+' · '+native(a)+' '+fundingBasis(session,a)).join('<br>')+'</details>':''}</td><td>${e(doc.date)}</td>
    <td class="number">${native(doc)}</td><td class="number">${money(doc.cnyAmount)}</td>
    <td class="number">${money(doc.feeCnyAmount)}</td><td class="number">${money(doc.unallocatedCnyAmount)}</td>
    <td>${paymentNeedsLinks(doc) ? '<span class="badge pending">待补充关联</span>' : doc.origin === 'exceptional' ? '补录实付' : '按申请实付'}
      <small class="cash-cell-note">${collectionLabels[doc.collectionStatus]}</small></td></tr>`);
  return table(['付款流水号', '收款方', '实际付款日期', '实付原币', '人民币本金', '手续费 CNY', '待分配 CNY', '登记状态'],
    rows, '暂无符合条件的实际付款', '已批准申请的实付与手续不足的补录实付均在此查询。');
}

export function actualPaymentDetails(session, doc) {
  const canAllocate = doc.origin === 'exceptional' && doc.unallocatedAmount > 0;
  const rows = doc.allocations.map((share) => {
    const sale = share.saleId ? session.getSale(share.saleId) : null;
    const purchase = share.purchaseId ? session.getPurchase(share.purchaseId) : null;
    const application = share.applicationId ? session.getPaymentApplication(share.applicationId) : null;
    const current = share.status === 'active';
    const canSupplement = current && (doc.origin === 'exceptional' || share.splitFromId);
    const missing = canSupplement && !application;
    const hasPurchase = share.type !== 'goods' || purchase;
    const supplement = canSupplement && (!hasPurchase || missing) ?
      `<button type="button" class="button secondary" data-action="link-actual-payment" data-id="${e(share.id)}" data-source="${e(doc.id)}">补充手续</button>` : '';
    const split = current ? `<button type="button" class="button secondary" data-action="split-actual-payment"
      data-id="${e(share.id)}" data-source="${e(doc.id)}">拆分或重分配</button>` : '';
    return `<tr><th scope="row">${paymentTypes[share.type]}${current ? '' : '<small class="cash-cell-note">已拆分 · 历史份额</small>'}</th>
      <td>${sale ? orderLink(sale) : '公司间接费用'}</td>
      <td>${purchase ? recordLink('purchasing', purchase.id, purchase.number) + ' ' + badge(purchase.status) : hasPurchase || !current ? '—' : '待补充合同'}</td>
      <td>${application ? recordLink('payments', application.id, application.number) : missing ? '待补充申请' : '—'}</td>
      <td class="number">${native(share)}<small class="cash-cell-note">${money(share.cnyAmount)}</small></td>
      <td>${share.type === 'indirect' ? '不适用' : (current ? native(share, share.uncollectedAmount) : '') + collectionLinks(session, share)}</td>
      <td>${(share.history ?? []).map(({ reason, role, date }) => `<div class="cash-cell-note">${e(reason)}<br>${roles[role]} · ${dateTime(date)}</div>`).join('')}
      ${share.reversal ? reversalText(share.reversal) : ''}${supplement} ${split}</td></tr>`;
  });
  const comparison = doc.distinctTransaction;
  return '<a class="back-link" href="#/payments">← 返回付款管理</a>' +
    heading('实际付款详情', fundLabel(doc), canAllocate ? action('补充关联', 'allocate-actual-payment', doc.id, 'primary') : '') +
    `<div class="metrics">
      ${metric('实付本金', money(doc.cnyAmount), '原币 ' + native(doc), null, 'featured-metric')}
      ${metric('含手续费支出', money(doc.cashPayment), '手续费 ' + money(doc.feeCnyAmount))}
      ${metric('尚未分配', money(doc.unallocatedCnyAmount), '原币余额 ' + native(doc, doc.unallocatedAmount), 'cash-unassigned-payments')}
    </div>` +
    panel('原始实付', (paymentNeedsLinks(doc) ? '待补充关联' : '已登记实际资金') + '。拆分和补充关系不会更改原始流水。', cashBody(dataList([
      ['内部登记编号', e(doc.number || doc.id)], ['银行外部参考号', text(bankReferenceOf(doc)) + bankStatus(doc)],
      ['收款方', e(doc.payeeName)], ['实际付款日期', e(doc.date)],
      ['人民币汇率', e(doc.rate)], ['本金原币', native(doc)], ['手续费原币', native(doc, doc.fee)],
      ['付款账户', text(doc.account)], ['登记方式', doc.origin === 'exceptional' ? '补录实付' : '按批准申请实付'],
      ...(doc.reason ? [['补录说明', e(doc.reason)]] : []), ...(doc.notes ? [['备注', e(doc.notes)]] : []),
      ...(doc.confirmedPayeeId ? [['已核实往来对象', e(session.listCustomers().find((party) => party.id === doc.confirmedPayeeId)?.name)],
        ['往来对象确认依据', e(doc.payeeConfirmation.reason) + ' · ' + roles[doc.payeeConfirmation.role] + ' · ' + dateTime(doc.payeeConfirmation.date)]] : []),
      ...(comparison ? [['不同真实交易核实依据', reversalText(comparison)], ['已比对付款', comparison.relatedPaymentIds.map((id) => {
        const previous = session.getActualPayment(id);
        return fundLink('payment', previous);
      }).join('、')]] : []),
    ]) + contractAttachments(doc))) +
    cashSection(panel('实付归属', '每个分配沿用原始付款日期与金额，补充手续后可追溯至关联单据。', table(
      ['付款性质', '销售订单', '采购合同', '付款申请', '分配金额', '原币待归集 / 结汇', '操作依据'], rows,
      '尚无实付归属', '核对资金用途后补充关联。',
    )));
}

export function receivableCash(session, doc) {
  const balance = session.getReceivableFinancials(doc.id);
  const sources = new Map();
  const rows = session.listCollections(doc.id).map((item) => {
    if (!sources.has(item.sourceId)) sources.set(item.sourceId, item.kind === 'receipt' ? session.getReceipt(item.sourceId) : session.getActualPayment(item.sourceId));
    const source = sources.get(item.sourceId);
    const share = source.allocations.find(({ id }) => id === item.fundAllocationId);
    const basis = fundingBasis(session, share);
    return `<tr><th scope="row">${fundLink(item.kind, source)}</th>
      <td>${item.kind === 'receipt' ? '收款' : paymentTypes[share?.type] ?? '付款'}${basis ? `<small class="cash-cell-note">${basis}</small>` : ''}</td><td>${e(source.date)}</td>
      <td class="number">${native(item)}</td><td>${e(item.rate)}</td><td class="number">${money(item.cnyAmount)}</td>
      <td>${item.status === 'active'
        ? `<span class="badge approved">已归集</span><small class="cash-cell-note">${roles[item.collectedBy]} · ${dateTime(item.collectedAt)}</small>`
        : `<span class="badge draft">已撤销</span>${reversalText(item.reversal)}`}</td>
      <td>${item.status === 'active' ? action('撤销归集', 'reverse-cash-collection', item.id, 'danger') : '—'}</td></tr>`;
  });
  return `<div class="metrics cash-metrics">
    ${metric('原币未核销应收', native(balance, balance.outstandingAmount), '已核销 ' + native(balance, balance.receivedAmount) + ' · 请先核对已有到账', 'receivable-outstanding-amount', 'featured-metric')}
    ${metric('正式收款', money(balance.receivedCnyAmount), '历史到账折算 · CNY', 'cash-formal-receipts')}
    ${metric('人民币折算差异', money(balance.exchangeDifferenceCny), '仅比较已核销部分的历史折算，不另计收益或欠款')}
    ${metric('正式付款', money(balance.paymentCnyAmount), '订单成本归属 · CNY', 'cash-formal-payments')}
  </div>` +
    '<div id="receivable-collections" tabindex="-1">' +
    cashSection(panel('正式归集记录', '仅同币种客户收款可核销应收。付款单列为订单成本。', table(
      ['原始水单 / 实付', '类型', '实际资金日期', '归集原币', '历史汇率', '折合人民币', '状态与依据', '操作'],
      rows, '暂无正式归集', '通过「核对归集」逐笔确认同订单资金。',
    ), `<div class="heading-actions">
      ${balance.outstandingAmount > 0 ? action('关联已有收款', 'existing-receipt-from-receivable', doc.id) : ''}
      ${action('关联已有付款', 'existing-payment-from-receivable', doc.id)}</div>`)) + '</div>';
}

export function settlementsTable(versions, latestByOrder = false) {
  const latest = new Map();
  for (const version of versions) latest.set(version.saleId, Math.max(version.version, latest.get(version.saleId) ?? 0));
  return table(['结算编号', '版本', '结算日期（记录日期）', '核算结果 CNY', '保存时的纳入范围'], [...versions].reverse().map((version) => `
    <tr><th scope="row">${settlementLink(version)}</th><td>第 ${version.version} 版
      ${latestByOrder && latest.get(version.saleId) === version.version ? ' · 最新' : ''}<br>${settlementStatus(version)}</td>
      <td>${e(version.date)}<small class="cash-cell-note">保存于 ${dateTime(version.savedAt)}</small></td>
      <td class="number">${money(version.result)}</td><td>${settlementDisclosure(version)}</td></tr>`),
  '暂无已保存结算', '提取订单数据后，可保存阶段性核算结果。');
}

export function orderCashDetails(session, saleId) {
  const receipts = session.listReceipts();
  const payments = session.listActualPayments();
  const sources = [
    ...receipts.map((doc) => ({ doc, kind: 'receipt' })), ...payments.map((doc) => ({ doc, kind: 'payment' })),
  ].flatMap(({ doc, kind }) => doc.allocations.filter((share) => share.saleId === saleId && share.status === 'active')
    .map((share) => kind === 'receipt' && !doc.customerId ? `<tr>
      <th scope="row">${fundLink(kind, doc)}</th>
      <td>水单待认领</td><td>${e(doc.date)}</td>
      <td colspan="4">暂定份额 ${native(share)}，未计入本单。请打开水单确认客户。</td></tr>` :
      `<tr><th scope="row">${fundLink(kind, doc)}</th>
      <td>${kind === 'receipt' ? '客户到账' : paymentTypes[share.type] + `<small class="cash-cell-note">${fundingBasis(session, share)}</small>`}</td><td>${e(doc.date)}</td>
      <td class="number">${money(share.cnyAmount)}</td><td class="number">${money(share.collectedCnyAmount)}</td>
      <td class="number">${money(share.uncollectedCnyAmount)}</td><td>${collectionLinks(session, share)}</td></tr>`));
  const taxes = session.listTaxReceipts(saleId).map((doc) => `<tr><th scope="row">${fundLink('tax', doc)}${bankStatus(doc)}</th>
    <td>实际退税</td><td>${e(doc.date)}</td><td class="number">${money(doc.cnyAmount)}</td><td>—</td><td>—</td><td>—</td></tr>`);
  return '<div id="cash-order-funds" tabindex="-1">' + cashSection(panel('订单资金明细', '订单归属金额包含已正式归集及待归集的部分。', table(
    ['原始记录', '类型', '实际日期', '订单归属 CNY', '正式归集 CNY', '待归集 CNY', '关联结汇'],
    [...sources, ...taxes], '本订单暂无实际收支', '到账或实付分配到本订单后，即可在此追溯。',
  ))) + '</div>';
}

export function cashMovements(session, filters, kind = '') {
  const labels = { receipt: '客户实收', payment: '付款本金', tax: '实际退税' };
  const rows = session.listCashMovements(filters).filter((record) => (!labels[kind] || record.kind === kind) &&
    matches(filters.query, record.number, record.bankReference)).map((record) => `<tr>
    <th scope="row">${fundLink(record.kind, record)}</th><td>${labels[record.kind]}</td>
    <td>${e(record.date)}</td><td>${e(record.party)}</td><td class="number">${native(record)}</td>
    <td>${e(record.rate)}</td><td class="number">${money(record.cnyAmount)}</td>
    <td class="number">${record.kind === 'payment' ? money(record.feeCnyAmount) : '—'}</td></tr>`);
  const label = labels[kind];
  return `<section id="cash-movements" tabindex="-1" aria-label="期间资金明细">${panel(label ? label + '明细' : '资金明细',
    (label ? '当前只显示' + label + '，沿用看板的实际资金日期。' : '按实际资金日期列出，点击登记号可追溯原始资金。') +
      (filters.query ? '仅显示匹配“' + e(filters.query) + '”的流水，汇总金额不受搜索影响。' : ''),
    table(['原始记录', '类型', '实际资金日期', '往来对象 / 订单', '资金原币', '历史汇率', '折合人民币', '手续费 CNY'],
      rows, filters.query ? '暂无匹配的流水' : label ? '该期间暂无' + label : '该期间暂无实际资金', '可调整搜索条件或资金日期。'),
    label ? '<a class="button secondary" href="#/dashboard" data-focus-id="cash-movements">查看全部资金</a>' : '')}</section>`;
}
