import { tabs,pane } from './sections.mjs';
import { roles } from './demo-session.mjs';
import { centsInput, inputField, reasonField } from './cash-fields.mjs';
import { bankStatus, cashBody, cashSection, fundLink, incomeDetails, native, recordLink, settlementDisclosure, settlementStatus, settlementsTable, sourceLink } from './cash-views.mjs';
import { fundLabel } from './cash-values.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { action, contractAttachments, dataList, dateTime, e, heading, metric, money, orderLink, panel, table } from './view-components.mjs';

const back = '<a class="back-link" href="#/settlement">← 返回出口结算</a>';
const labels = {
  receipt: '客户实收', tax: '实际退税', receivable: '未核销应收 · 判断客户未收金额前请先核对到账',
  goods: '合同未付', authorization: '货款批准未执行', direct: '直接费用批准未执行',
  ...Object.fromEntries(Object.entries(paymentTypes).map(([type, label]) => ['paid-' + type, label])),
};
const kindLabel = (item) => labels[item.kind === 'payment' ? 'paid-' + item.type : item.kind] ?? '业务资料';

export function settlementPage(session) {
  const versions = session.listSales().flatMap((item) => session.listSettlements(item.id));
  return heading('出口结算', '按销售订单主动提取来源，核对后保存核算结果和依据。',
    action('发起结算', 'start-settlement', null, 'primary')) +
    panel('已保存结算', '选择编号查看已保存的来源、参数和结果。', settlementsTable(versions, true));
}

export function settlementSummary(doc, { saved = false, stale = false, finance } = {}) {
  const resultLabel = saved ? '已保存核算结果' : stale ? '上次提取结果' : '本次纳入结果';
  const extracted = doc.extractedAt ? '提取于 ' + dateTime(doc.extractedAt) : '旧版未记录提取时间及货款授权快照';
  const scope=doc.options.scopeMode==='order'?'全订单有效收支':doc.options.scopeMode==='custom'?'自定义范围':'历史范围 · 重新提取将改用全订单';
  const issues=doc.unresolved;
  return `<section class="result-line">
    <div><strong>${resultLabel} · ${scope} · ${doc.scope.provisional?'阶段结算':'已登记收支'}</strong>
    <div class="result-number" data-testid="${saved?'settlement-saved-result':'settlement-preview-result'}">${money(doc.result)}</div>
    <p>实收 ${money(doc.receipts)} − 货款 ${money(doc.goodsPayments)} − 直接费用 ${money(doc.directExpenses)} + 实际退税 ${money(doc.actualRefund)}
      ${doc.adjustmentTotal?' + 调整 '+money(doc.adjustmentTotal):''}</p>
    <p class="muted">理论退税估算 <span data-testid="settlement-theoretical-refund">${money(doc.theoreticalRefund)}</span> · 记录日期不截断资金</p></div>
    <div>${settlementDisclosure(doc)}</div>
    ${issues.length?'<div class="issue-summary">'+issues.slice(0,3).map(r=>e(r.message||kindLabel(r))+' '+(r.amount===undefined?'':native(r))).join(' · ')+
      ' <button type="button" class="button quiet" data-view="1">查看待处理事项</button></div>':''}
    </section><details class="change-log"><summary>查看核算依据与退税差异</summary><div class="metrics cash-metrics">

    ${metric(saved ? '保存时订单现金差额' : '提取时订单现金差额', money(doc.scope.cashDifference), '本单全部实际收支，包含实际退税 · CNY')}
    ${metric(stale || saved ? '提取时纳入的实际退税' : '纳入的实际退税', money(doc.actualRefund), '实际到账记录 · CNY')}
    ${metric('理论退税', money(doc.theoreticalRefund), '估算，不计入已到账 · CNY')}
  </div>` + panel('本次核算', extracted + '。结算日期仅为记录日期，不截断资金范围。金额均为人民币。',
  cashBody(dataList([
    ['本次纳入客户实收', money(doc.receipts)], ['本次纳入货款', money(doc.goodsPayments)],
    ['本次纳入直接费用（含售后）', money(doc.directExpenses)], ['独立核算调整', money(doc.adjustmentTotal)],
    ['理论退税货款基数', money(doc.taxBaseGoodsPayments)], ['退税参数（除数 / 乘数）', e(doc.options.taxDivisor) + ' / ' + e(doc.options.taxMultiplier)],
    ['估算差异', `<strong data-refund-difference>${money(doc.refundDifference)}</strong>${doc.refundDifference === 0 ? ' · 无差异' : ''}
      <small class="cash-cell-note">理论退税 − 实际退税，仅供核对，不计入现金、应收或核算结果。</small>`],
    ['退税核对说明', e(doc.options.refundReview || '未记录')],
    ['客户收款待正式归集', money(doc.uncollectedReceipts)], ['订单实付待正式归集', money(doc.uncollectedPayments)],
    ...(stale && finance ? [['当前实际退税到账', money(finance.actualTaxReceipts)],
      ['当前订单现金差额', money(finance.currentCashDifference)]] : []),
  ])))+'</details>';
}

function paymentBasis(session, item) {
  if (item.kind === 'tax') {
    if (item.taxNotes !== undefined) {
      return `<small class="cash-cell-note">${e(item.taxNotes)}${item.attachmentCount ? ' · 原始凭证 ' + item.attachmentCount + ' 份' : ''}</small>`;
    }
    const tax = session.getTaxReceipt(item.sourceId);
    return `<small class="cash-cell-note">旧版未存备注与凭证份数。当前流水 ${e(tax.notes || '')} · 凭证 ${tax.attachments.length} 份</small>`;
  }
  if (item.kind !== 'payment') return '';
  const purchase = item.purchaseId ? session.getPurchase(item.purchaseId) : null;
  const application = item.applicationId ? session.getPaymentApplication(item.applicationId) : null;
  return `<small class="cash-cell-note">${purchase ? recordLink('purchasing', purchase.id, item.purchaseNumber ?? purchase.number) :
    item.type === 'goods' ? '待关联采购合同' : '订单直接费用'}${application ? ' · ' +
    recordLink('payments', application.id, item.applicationNumber ?? application.number) + ' · ' + e(application.purpose) : ' · 待关联付款申请'}</small>`;
}

function sourceRows(session, doc) {
  return [...doc.formalSources, ...doc.includedSources, ...doc.taxSources].map((source) => `<tr>
    <th scope="row">${sourceLink(session, source)}</th><td>${kindLabel(source)}${paymentBasis(session, source)}</td><td>${e(source.date)}</td>
    <td class="number">${native(source)}<small class="cash-cell-note">汇率 ${e(source.rate)}</small></td>
    <td class="number">${money(source.cnyAmount)}</td>
    <td>${source.receivableId ? '正式归集 · ' + recordLink('receivables', source.receivableId, source.receivableNumber) :
      e(source.reason || '实际退税到账')}</td></tr>`);
}

const coverageRoutes = { shipment: 'shipping', 'receivable-draft': 'receivables' };

function unresolvedRows(session, items) {
  return items.map((item) => `<tr>
    <th scope="row">${coverageRoutes[item.kind]
      ? recordLink(coverageRoutes[item.kind], item.sourceId, item.number) : sourceLink(session, item)}</th>
    <td>${e(item.message || (kindLabel(item) + (item.purpose ? ' · ' + item.purpose : '')))}
      ${item.purchaseNumber ? '<small class="cash-cell-note">采购合同 ' + e(item.purchaseNumber) + '</small>' : ''}</td>
    <td class="number">${item.amount == null ? '—' : native(item)}</td>
    <td class="number">${item.cnyAmount == null ? '—' : money(item.cnyAmount)}</td></tr>`);
}

function unresolvedTable(session, items, emptyTitle, emptyHint) {
  return table(['关联单据', '待处理事项', '原币金额', '折合人民币'], unresolvedRows(session, items), emptyTitle, emptyHint);
}

export function settlementBreakdown(session, doc, historical = false) {
  const balances = doc.obligations.filter((row) => row.kind === 'goods' ||
    (['authorization', 'direct'].includes(row.kind) && row.amount > 0));
  const approvals = balances.length ? cashSection(panel(historical ? '保存时的合同与付款授权' : '合同与付款授权',
    '批准未执行是付款额度，不与合同未付相加，不计入本次实付。折算沿用各自单据汇率。', table(
      ['来源单据', '内容', '原币余额', '折合人民币'], balances.map((row) => `<tr>
        <th scope="row">${sourceLink(session, row)}${row.lineId ? ' · ' + e(row.lineId.replace('line-', '明细 ')) : ''}</th>
        <td>${kindLabel(row)}${row.purchaseNumber ? ' · ' + e(row.purchaseNumber) : ''}
          ${row.purpose ? '<small class="cash-cell-note">' + e(row.purpose) + '</small>' : ''}</td>
        <td class="number">${e(row.currency)} ${native(row)}
          ${row.overpaidAmount != null ? '<small class="cash-cell-note">超合同已付 ' + native(row, row.overpaidAmount) + '</small>' : ''}</td>
        <td class="number">${money(row.cnyAmount)}${row.rate ? '<small class="cash-cell-note">汇率 ' + e(row.rate) + '</small>' : ''}</td>
      </tr>`)))) : '';
  return pane(0,cashSection(panel('本次资金来源', '从流水号打开水单、实付或退税；正式归集另链接到对应结汇单。', table(
    ['原始记录', '分类与份额依据', '实际资金日期', '本次纳入原币', '折合人民币', '纳入依据'], sourceRows(session, doc),
    '本次暂无纳入资金', '可先核对结汇归集，或选择有依据的未归集款项。',
  )))) + pane(1,approvals + cashSection(panel(historical ? '保存时的未结事项' : '未结事项',
    historical ? '保留本版保存时的待办及依据。' : '可保存阶段性结果，继续处理待核对的来源。',
    unresolvedTable(session, doc.unresolved, historical ? '本版未记录待办' : '暂无未结事项',
      historical ? '' : '已核对本订单的交付覆盖、已确认应收、采购和已批准费用待付。'))));
}

function uncollectedChoices(session, doc, draft) {
  const choices = draft?.choices ?? doc.options.includedUncollected.map((item) => ({ ...item, selected: true }));
  const chosen = new Map(choices.map((item) => [item.fundAllocationId, item]));
  return table(['原始记录', '类型', '待归集余额', '纳入', '纳入金额（原币）', '纳入依据'], doc.uncollectedSources.map((source) => {
    const selected = chosen.get(source.fundAllocationId);
    const needed = selected?.selected ?? false;
    return `<tr data-settlement-fund="${e(source.fundAllocationId)}"><th scope="row">${sourceLink(session, source)}</th>
      <td>${kindLabel(source)}${paymentBasis(session, source)}</td><td class="number">${native(source)}<small class="cash-cell-note">${money(source.cnyAmount)}</small></td>
      <td><label class="check-label"><input type="checkbox" name="include" value="${e(source.fundAllocationId)}"${needed ? ' checked' : ''}>纳入本次结算</label></td>
      <td>${inputField('纳入金额', 'includedAmount', selected?.amount, centsInput + ` max="${source.amount}"` + (needed ? '' : ' readonly'), needed)}</td>
      <td>${inputField('纳入依据', 'includedReason', selected?.reason, 'maxlength="500"' + (needed ? '' : ' readonly'), needed)}</td></tr>`;
  }), '暂无待归集资金', '本次默认纳入全部有效订单收支。');
}

export function settlementAdjustmentRow(item = {}, index = '') {
  const files = item.attachments?.map((file) => e(file.name || '附件')).join('、');
  return `<div class="settlement-adjustment" data-settlement-adjustment="${index}">
    ${inputField('调整金额', 'adjustmentAmount', item.amount, 'type="number" step="0.01" inputmode="decimal" placeholder="如 -500"', true)}
    ${reasonField('调整原因', item.reason, true, '')}
    <label>调整依据附件<input type="file" name="adjustmentFiles" multiple>${files ? `<small>已附 ${files}</small>` : ''}</label>
    ${action('移除调整', 'remove-settlement-adjustment', null, 'quiet')}</div>`;
}

function optionsForm(session, doc, draft, stale) {
  const options = draft ?? doc.options;
  return `<form data-form="settlement-options" data-id="${e(doc.saleId)}" novalidate>
    <p class="cash-record-context" data-settlement-feedback role="status">输入可在本次会话内保留，保存后才生成结算版本。</p>
    ${cashSection(panel('退税参数', '实付货款基数 ÷ 除数 × 乘数 = 理论退税。实际退税按到账记录核对。', cashBody(`<div class="form-grid">
      ${inputField('退税除数', 'taxDivisor', options.taxDivisor, 'type="number" min="0.000001" step="0.000001"', true)}
      ${inputField('退税乘数', 'taxMultiplier', options.taxMultiplier, 'type="number" min="0" step="0.000001"', true)}
      <div class="field full-width"><label for="refund-review">退税核对说明</label>
        <textarea id="refund-review" name="refundReview" rows="2" maxlength="500"
          placeholder="可记录核对情况及依据，如部分到账、估算口径不同或待核对">${e(options.refundReview)}</textarea></div>
      <small class="muted full-width">说明随本版结算保存。可从下方退税登记号查看原始备注和凭证。</small>
    </div>`)))}
    <details class="change-log"><summary>自定义范围 · 调整未归集份额</summary>${cashSection(panel('未正式归集的实际资金', '可按本次核算需要显式选择来源，填写原币金额及依据。', uncollectedChoices(session, doc, draft)))}</details>
    ${cashSection(panel('独立核算调整', '增加填正数，减少填负数，只计入本次结果。', cashBody(`
      <div data-settlement-adjustments>${options.adjustments.map(settlementAdjustmentRow).join('')}</div>
      ${action('添加核算调整', 'add-settlement-adjustment')}`)))}
    <p class="form-error" role="alert" tabindex="-1" hidden></p>
    <div class="settlement-apply"><p class="muted">填写后可更新预览，保存前也会重新核算。</p>
      <button class="button secondary" type="submit"${stale ? ' disabled' : ''}>更新预览</button></div>
  </form>`;
}

export function settlementReview(session, sale, { preview, lastTaxId, draft }) {
  if (!preview) return back + heading('出口结算', '选择当前订单并提取资金来源。',
    action('提取数据', 'refresh-settlement', sale.id, 'primary'));
  const stale = preview.sourceRevision !== session.getSettlementSourceRevision(sale.id);
  const lastTax = lastTaxId && session.getTaxReceipt(lastTaxId);
  const finance = session.getOrderFinancials(sale.id);
  const lostChoice = draft?.choices.some(({ selected, fundAllocationId }) => selected &&
    !preview.uncollectedSources.some((source) => source.fundAllocationId === fundAllocationId));
  return back + heading('结算提取', '核对实际收支及本次纳入范围。', `<div class="heading-actions">
    ${action('重新提取', 'refresh-settlement', sale.id)}
    ${action('登记实际退税', 'new-tax-receipt', sale.id)}
    <button type="button" class="button primary" data-action="review-save-settlement" data-id="${e(sale.id)}"${stale ? ' disabled' : ''}>保存结算</button>
  </div>`) + `<p class="cash-record-context">销售订单 ${orderLink(sale)}</p>` +
    (stale ? `<p class="approval-note" role="status">${lastTax ? '已登记实际退税 ' + fundLink('tax', lastTax) + '。' + bankStatus(lastTax) : '相关来源已有变化。'}尚未保存的输入仍保留，请重新提取后核对并保存。</p>` : '') +
    (lostChoice ? '<p class="approval-note" role="status">部分原选份额已不再待归集。请核对新提取的纳入范围。</p>' : '') +
    `<div id="settlement-current-sources" tabindex="-1" data-settlement-summary>${settlementSummary(preview, { finance, stale })}</div>
    ${tabs(['收支明细','待处理事项','调整与退税','历史版本'])}
    ${pane(2,optionsForm(session, preview, draft, stale))}
    ${pane(3,panel('版本记录','历史版本按原范围保留。',settlementsTable(session.listSettlements(sale.id),true)))}
    <div data-settlement-breakdown>${settlementBreakdown(session, preview, stale)}</div>`;
}

function savedAdjustments(doc) {
  return table(['调整金额 CNY', '调整原因', '依据附件'], doc.options.adjustments.map((item, index) =>
    `<tr><th scope="row">${money(item.amount)}</th><td>${e(item.reason)}</td><td>${item.attachments.length ?
      `<ul class="attachments">${item.attachments.map((file, fileIndex) => `<li><button class="file-link" type="button"
        data-action="download-settlement-adjustment" data-id="${e(doc.id)}" data-adjustment="${index}" data-index="${fileIndex}">${e(file.name || '附件')}</button></li>`).join('')}</ul>` : '—'}</td></tr>`),
  '无独立核算调整', '本版按提取和纳入的资金来源核算。');
}

export function settlementDetails(session, doc) {
  const sale = session.getSale(doc.saleId);
  const versions = session.listSettlements(sale.id);
  const latest = versions.at(-1);
  const coverage = doc.status === 'stale' ? session.getSettlementCoverage(doc.saleId) : [];
  const review = coverage.length ? cashSection(panel('当前交付待核对',
    '核对单据后可重新提取结算。下列金额为关联单据金额。',
    unresolvedTable(session, coverage))) : '';
  return back + heading('结算详情', doc.number, action('重新提取', 'refresh-settlement', doc.saleId, 'primary')) +
    `<div class="cash-record-context">销售订单 ${recordLink('sales', sale.id, doc.saleNumber)} <span class="badge draft">第 ${doc.version} 版 · ${doc.id === latest.id ? '最新' : '历史'}</span>
      ${settlementStatus(doc)}<span class="muted">结算日期（记录日期）${e(doc.date)} · ${roles[doc.savedBy]}于 ${dateTime(doc.savedAt)} 保存</span></div>` +
    (doc.status === 'stale' ? `<p class="approval-note">来源已变化。本版保留原金额和依据。当前订单收支差额 ${money(session.getOrderFinancials(sale.id).currentCashDifference)}，可重新提取并保存新版本。</p>` : '') +
    settlementSummary(doc, { saved: true }) + review + tabs(['收支明细','待处理事项','调整与退税','历史版本']) + settlementBreakdown(session, doc, true) +
    pane(1,
    cashSection(panel('保存时的待归集资金', '包含本次显式选择和仍未纳入的资金，纳入依据见本次资金来源。', table(
      ['原始记录', '类型', '当时的原币待归集', '折合人民币'], doc.uncollectedSources.map((item) => `<tr>
        <th scope="row">${sourceLink(session, item)}</th><td>${kindLabel(item)}${paymentBasis(session, item)}</td><td class="number">${native(item)}</td>
        <td class="number">${money(item.cnyAmount)}</td></tr>`), '无待归集资金', '保存时各项实收和实付均已正式归集。',
    )))) + pane(2,cashSection(panel('独立核算调整', '查看本版保留的调整金额及依据。', savedAdjustments(doc)))) +
    pane(3,cashSection(panel('版本记录', '选择编号查看对应时点的核算结果。', settlementsTable(versions, true))));
}

export function taxReceiptDetails(session, doc) {
  const sale = session.getSale(doc.saleId);
  return back + heading('实际退税详情', fundLabel(doc), action('提取订单结算', 'refresh-settlement', sale.id, 'primary')) +
    panel('原始到账', '实际退税按到账日期计入公司资金。', cashBody(dataList([
      ['退税流水号', e(doc.number)], ...incomeDetails(session, doc), ['销售订单', orderLink(sale)], ['实际到账日期', e(doc.date)], ['到账金额', native(doc)],
      ['登记人', roles[doc.createdBy]], ['登记时间', dateTime(doc.createdAt)], ['备注', e(doc.notes || '—')],
    ]) + contractAttachments(doc)));
}
