import { tabs, pane } from './sections.mjs';
import { roles } from './demo-session.mjs';
import { centsInput, inputField, reasonField } from './cash-fields.mjs';
import { cashBody, cashSection, incomeDetails, native, recordLink, settlementDisclosure, settlementStatus, settlementsTable, sourceLink } from './cash-views.mjs';
import { cashLink, changedNumbers, detailTable, partialTables, settlementLines } from './settlement-lines.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { action, contractAttachments, dataList, dateTime, e, heading, metric, money, orderLink, panel, table } from './view-components.mjs';

const back = '<a class="back-link" href="#/settlement">← 返回出口结算</a>';
const labels = {
  receipt: '客户收款', tax: '实际退税', receivable: '未核销金额',
  goods: '合同未付', authorization: '申请待付 · 货款', direct: '申请待付 · 直接费用',
};
const kindLabel = (item) => item.kind === 'payment' ? paymentTypes[item.type] : labels[item.kind];
const settlementTabs = () => tabs(['收支明细', '待处理事项', '调整与退税', '历史版本']);

export function settlementPage(session) {
  const versions = session.listSales().flatMap((item) => session.listSettlements(item.id));
  return heading('出口结算', '', action('发起结算', 'start-settlement', null, 'primary')) +
    panel('已保存结算', '', settlementsTable(versions, true, true));
}

// Map messages from previous versions at display time. The saved entries remain intact.
const previousMessages = new Map([
  ['水单待认领，暂定订单份额未计入本单。', '收款待认领，未计入本单'],
  ['实付份额待补充已批准的付款申请。', '已付待补手续'],
  ['已付待关联付款申请', '已付待补手续'],
  ['本次自定义范围未纳入的成本。', '未结算支出'],
  ['订单尚无已确认结汇。', '待确认应收'],
  ['预收，最终应收尚未确认。', '预收'],
  ['已到账待核对，请先关联已有收款。', '待核销收款'],
]);
const issueName = (row) => previousMessages.get(row.message) || row.message || kindLabel(row);

export function settlementSummary(doc, { saved = false, stale = false, finance } = {}) {
  const resultLabel = saved ? '已保存结算结果' : stale ? '上次提取结果' : '结算结果';
  const extracted = doc.extractedAt ? '提取于 ' + dateTime(doc.extractedAt) : '旧版未记录提取时间';
  const issues = doc.unresolved;
  const historical = saved && doc.theoreticalRefund !== undefined;
  const comparison = historical ? [
    ['退税货款基数', money(doc.taxBaseGoodsPayments)], ['退税除数', e(doc.options.taxDivisor)], ['退税乘数', e(doc.options.taxMultiplier)],
    ['理论退税 − 实际退税', `<strong data-refund-difference>${money(doc.refundDifference)}</strong>${doc.refundDifference === 0 ? ' · 无差异' : ''}`],
    ...(doc.options.refundReview ? [['退税核对说明', e(doc.options.refundReview)]] : []),
  ] : [];
  const formula = [
    ['本单已收', doc.receipts], ['− 货款', doc.goodsPayments], ['− 直接费用', doc.directExpenses], ['+ 实际退税', doc.actualRefund],
    ...(doc.adjustmentTotal ? [[doc.adjustmentTotal < 0 ? '− 调整' : '+ 调整', Math.abs(doc.adjustmentTotal)]] : []),
  ];
  if (doc.scope.excludedReceipts > 0) formula[0][0] = '结算收入';
  return `<section class="result-line settlement-result">
    <div><strong>${resultLabel}</strong>
      <div class="result-number" data-testid="${saved ? 'settlement-saved-result' : 'settlement-preview-result'}">${money(doc.result)}</div></div>
    ${settlementDisclosure(doc)}
    <div class="settlement-formula">${formula.map(([name, amount]) => `<span>${name} ${money(amount)}</span>`).join(' ')}</div>
    ${issues.length ? '<div class="issue-summary">' + (saved ? '保存时 · ' : '') + issues.slice(0, 3).map((r) => e(issueName(r)) +
      (r.amount === undefined ? '' : ' <b class="number">' + native(r) + '</b>')).join(' · ') +
      ' <button type="button" class="button quiet" data-view="1">查看待处理事项</button></div>' : ''}
  </section>
  <details class="change-log"><summary>查看结算明细${historical ?
    ` · 历史理论退税 <span data-testid="settlement-theoretical-refund">${money(doc.theoreticalRefund)}</span>` : ''}</summary>
  <div class="metrics cash-metrics">
    ${metric(saved ? '保存时收支差额' : '提取时收支差额', money(doc.scope.cashDifference), '')}
    ${metric('实际退税', money(doc.actualRefund), '')}
    ${historical ? metric('理论退税', money(doc.theoreticalRefund), '') : ''}
  </div>` + panel('结算金额', extracted, cashBody(dataList([
    ['结算收入', money(doc.receipts)], ['结算货款', money(doc.goodsPayments)],
    ['结算直接费用', money(doc.directExpenses)], ['独立核算调整', money(doc.adjustmentTotal)],
    ...comparison,
    ...(doc.uncollectedReceipts ? [['未核销收款', money(doc.uncollectedReceipts)]] : []),
    ...(stale && finance ? [['当前实际退税', money(finance.actualTaxReceipts)],
      ['当前收支差额', money(finance.currentCashDifference)]] : []),
  ]))) + '</details>';
}

const coverageRoutes = { shipment: 'shipping', 'receivable-draft': 'receivables' };

function unresolvedTable(session, items, emptyTitle) {
  return table(['关联单据', '待处理事项', '原币金额', '折合人民币'], items.map((item) => {
    const link = coverageRoutes[item.kind] ? recordLink(coverageRoutes[item.kind], item.sourceId, item.number)
      : ['payment', 'receipt', 'tax'].includes(item.kind) ? cashLink(item) : sourceLink(session, item);
    return `<tr><th scope="row">${link}</th><td>${e(issueName(item))}
      ${item.purchaseNumber ? '<small class="cash-cell-note">采购合同 ' + e(item.purchaseNumber) + '</small>' : ''}</td>
      <td class="number">${item.amount == null ? '—' : native(item)}</td>
      <td class="number">${item.cnyAmount == null ? '—' : money(item.cnyAmount)}</td></tr>`;
  }), emptyTitle);
}

export function settlementBreakdown(session, doc, historical = false) {
  const lines = settlementLines(doc);
  const balances = doc.obligations.filter((row) => row.kind === 'goods' ||
    (['authorization', 'direct'].includes(row.kind) && row.amount > 0));
  const approvals = balances.length ? cashSection(panel(historical ? '保存时的合同与申请余额' : '合同与申请余额', '合同未付与申请待付可能指向同一笔货款，请勿相加。', table(
    ['单据号', '余额类型', '原币余额', '折合人民币'], balances.map((row) => `<tr>
      <th scope="row">${sourceLink(session, row)}</th>
      <td>${kindLabel(row)}${row.purchaseNumber ? ' · ' + e(row.purchaseNumber) : ''}
        ${row.purpose ? '<small class="cash-cell-note">' + e(row.purpose) + '</small>' : ''}</td>
      <td class="number">${native(row)}${row.overpaidAmount ? '<small class="cash-cell-note">超付 ' + native(row, row.overpaidAmount) + '</small>' : ''}</td>
      <td class="number">${money(row.cnyAmount)}${row.rate && row.currency !== 'CNY' ? '<small class="cash-cell-note">汇率 ' + e(row.rate) + '</small>' : ''}</td>
    </tr>`)))) : '';
  return pane(0, cashSection(detailTable(session, lines)) +
      (historical ? changedNumbers(session, doc, session.getSale(doc.saleId), lines) : '')) +
    pane(1, cashSection(panel(historical ? '保存时的未结事项' : '未结事项', '',
      unresolvedTable(session, doc.unresolved, historical ? '本版未记录待办' : '暂无未结事项'))) +
      partialTables(lines) + approvals);
}

function uncollectedChoices(doc, draft) {
  const choices = draft?.choices ?? doc.options.includedUncollected.map((item) => ({ ...item, selected: true }));
  const chosen = new Map(choices.map((item) => [item.fundAllocationId, item]));
  return table(['单据号', '收支项目', '可选金额', '选择', '结算金额', '调整说明'], doc.uncollectedSources.map((source) => {
    const selected = chosen.get(source.fundAllocationId);
    const needed = selected?.selected ?? false;
    return `<tr data-settlement-fund="${e(source.fundAllocationId)}"><th scope="row">${cashLink(source)}
      ${source.purchaseNumber ? '<div>' + e(source.purchaseNumber) + '</div>' : ''}
      ${source.applicationNumber ? '<div>' + e(source.applicationNumber) + '</div>' : ''}</th>
      <td>${kindLabel(source)}</td><td class="number">${native(source)}</td>
      <td><label class="check-label"><input type="checkbox" name="include" value="${e(source.fundAllocationId)}"${needed ? ' checked' : ''}>本次结算</label></td>
      <td>${inputField('结算金额', 'includedAmount', selected?.amount, centsInput + ` max="${source.amount}"` + (needed ? '' : ' readonly'), needed)}</td>
      <td>${inputField('调整说明', 'includedReason', selected?.reason, 'maxlength="500"' + (needed ? '' : ' readonly'), needed)}</td></tr>`;
  }), '暂无可调整收支');
}

export function settlementAdjustmentRow(item = {}, index = '') {
  const files = item.attachments?.map((file) => e(file.name || '附件')).join('、');
  return `<div class="settlement-adjustment" data-settlement-adjustment="${index}">
    ${inputField('调整金额', 'adjustmentAmount', item.amount, 'type="number" step="0.01" inputmode="decimal" placeholder="如 -500"', true)}
    ${reasonField('调整原因', item.reason, true, '')}
    <label>调整依据附件<input type="file" name="adjustmentFiles" multiple>${files ? `<small>已附 ${files}</small>` : ''}</label>
    ${action('移除调整', 'remove-settlement-adjustment', null, 'quiet')}</div>`;
}

function refundHistory(doc) {
  const title = '实际退税到账';
  const caption = doc.taxSources.length ? doc.taxSources.length + ' 笔，合计 ' + money(doc.actualRefund) : '尚未登记到账';
  const rows = doc.taxSources.map(item => `<tr><td>${e(item.date)}</td>
    <th scope="row">${cashLink(item)}</th><td>${e(item.taxNotes || '—')}</td>
    <td class="number">${money(item.cnyAmount)}</td></tr>`);
  return cashSection(panel(title, caption, rows.length ? table(['收款日期', '退税单号', '备注', '到账金额'], rows)
    : cashBody('<p class="muted">本次结算未包含退税到账。</p>')));
}

function optionsForm(doc, draft, stale) {
  const options = draft ?? doc.options;
  return `<form data-form="settlement-options" data-id="${e(doc.saleId)}" novalidate>
    ${refundHistory(doc)}
    ${doc.uncollectedSources.length ? `<details class="change-log"><summary>选择结算范围</summary>
      ${cashSection(panel('可调整收支', '已核销收款、已关联结汇单的付款和实际退税均保留。下方可选择其余收支。', uncollectedChoices(doc, draft)))}</details>` : ''}
    ${cashSection(panel('独立核算调整', '增加填正数，减少填负数。', cashBody(`
      <div data-settlement-adjustments>${options.adjustments.map(settlementAdjustmentRow).join('')}</div>
      ${action('添加核算调整', 'add-settlement-adjustment')}`)))}
    <p class="form-error" role="alert" tabindex="-1" hidden></p>
    <div class="settlement-apply"><span data-settlement-feedback role="status"></span>
      <button class="button secondary" type="submit"${stale ? ' disabled' : ''}>更新预览</button></div>
  </form>`;
}

export function settlementReview(session, sale, { preview, lastTaxId, draft }) {
  if (!preview) return back + heading('出口结算', sale.number, action('提取数据', 'refresh-settlement', sale.id, 'primary'));
  const stale = preview.sourceRevision !== session.getSettlementSourceRevision(sale.id);
  const lastTax = lastTaxId && session.getTaxReceipt(lastTaxId);
  const finance = session.getOrderFinancials(sale.id);
  const status = lastTax ? '已登记实际退税 ' + recordLink('settlement', lastTax.id, lastTax.number) + '。' : '订单收支已变化。';
  return back + heading('结算预览', '', `<div class="heading-actions">
    ${action('重新提取', 'refresh-settlement', sale.id)}
    ${action('登记实际退税', 'new-tax-receipt', sale.id)}
    <button type="button" class="button primary" data-action="review-save-settlement" data-id="${e(sale.id)}"${stale ? ' disabled' : ''}>保存结算</button>
  </div>`) + `<p class="cash-record-context">订单号 ${orderLink(sale)} · ${e(preview.customerName)}</p>` +
    (stale ? `<p class="approval-note" role="status">${status}请重新提取后保存。</p>` : '') +
    `<div id="settlement-current-sources" tabindex="-1" data-settlement-summary>${settlementSummary(preview, { finance, stale })}</div>
    ${settlementTabs()}
    ${pane(2, optionsForm(preview, draft, stale))}
    ${pane(3, panel('版本记录', '', settlementsTable(session.listSettlements(sale.id), true)))}
    <div data-settlement-breakdown>${settlementBreakdown(session, preview)}</div>`;
}

function savedAdjustments(doc) {
  return table(['调整金额', '调整原因', '依据附件'], doc.options.adjustments.map((item, index) =>
    `<tr><th scope="row">${money(item.amount)}</th><td>${e(item.reason)}</td><td>${item.attachments.length ?
      `<ul class="attachments">${item.attachments.map((file, fileIndex) => `<li><button class="file-link" type="button"
        data-action="download-settlement-adjustment" data-id="${e(doc.id)}" data-adjustment="${index}" data-index="${fileIndex}">${e(file.name || '附件')}</button></li>`).join('')}</ul>` : '—'}</td></tr>`),
  '无独立核算调整');
}

export function settlementDetails(session, doc) {
  const sale = session.getSale(doc.saleId);
  const versions = session.listSettlements(sale.id);
  const latest = versions.at(-1);
  const coverage = doc.status === 'stale' ? session.getSettlementCoverage(doc.saleId) : [];
  const review = coverage.length ? cashSection(panel('当前交付待核对', '', unresolvedTable(session, coverage))) : '';
  const current = doc.status === 'stale' ?
    `<p class="approval-note">来源已变化，当前收支差额 ${money(session.getOrderFinancials(sale.id).currentCashDifference)}。可重新提取并保存新版本。</p>` : '';
  const originalScope = !doc.options.scopeMode ? '历史范围 · 重新提取时使用全单收支' :
    (doc.scope.excludedPayments || doc.scope.excludedReceipts ? '重新提取时使用全单收支' : '');
  return back + heading('结算详情', doc.number, action('重新提取', 'refresh-settlement', doc.saleId, 'primary')) +
    `<div class="cash-record-context">订单号 ${recordLink('sales', sale.id, doc.saleNumber)} · ${e(doc.customerName || '旧版未记录客户名称')}
      <span class="badge draft">第 ${doc.version} 版 · ${doc.id === latest.id ? '最新' : '历史'}</span>
      ${settlementStatus(doc)} <span>结算日期 ${e(doc.date)}</span> ${originalScope}</div>` +
    current + settlementSummary(doc, { saved: true }) + review + settlementTabs() + settlementBreakdown(session, doc, true) +
    pane(2, refundHistory(doc) + cashSection(panel('独立核算调整', '', savedAdjustments(doc)))) +
    pane(3, cashSection(panel('版本记录', roles[doc.savedBy] + '于 ' + dateTime(doc.savedAt) + ' 保存本版', settlementsTable(versions, true))));
}

export function taxReceiptDetails(session, doc) {
  const sale = session.getSale(doc.saleId);
  return back + heading('实际退税详情', doc.number, action('提取订单结算', 'refresh-settlement', sale.id, 'primary')) +
    panel('退税收款单', '', cashBody(dataList([
      ['订单号', orderLink(sale)], ['收款日期', e(doc.date)], ['收款金额', native(doc)],
      ...(doc.notes ? [['备注', e(doc.notes)]] : []),
    ]) + `<details class="change-log"><summary>银行信息与凭证</summary>
      ${dataList([...incomeDetails(session, doc), ['登记人', roles[doc.createdBy]], ['登记时间', dateTime(doc.createdAt)]])}
      ${contractAttachments(doc)}</details>`));
}
