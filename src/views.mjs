import { tabs, pane } from './sections.mjs';
import { settlementsTable } from './cash-views.mjs';
import { currencies, customerTypes, roles, saleStatuses, today } from './demo-session.mjs';
import {
  action, approvalForm, badge, contractAttachments, dataList, e, filterActions, filterResults, heading,
  history, matches, metric, money, options, orderLink, panel, rejectionNotice, requiredLabel, table, text,
} from './view-components.mjs';
import { linkedPurchasing, workbenchPurchasing } from './purchasing-views.mjs';
import { linkedShipping, shipmentSummary, workbenchShipping } from './shipping-views.mjs';
import { cashMovements, cashSection, orderCashDetails, settlementDisclosure, settlementLink, settlementStatus } from './cash-views.mjs';
import { demoControls } from './demo-ui.mjs';
import { financeTasks, orderReceivables } from './finance-views.mjs';

export { escapeHtml, money } from './view-components.mjs';

const modules = [
  ['常用', [
    ['workbench', '工作台'], ['sales', '销售管理'], ['receipts', '收款管理'], ['payments', '付款管理'],
    ['settlement', '出口结算'], ['dashboard', '财务看板'],
  ]],
  ['业务单据', [
    ['customers', '客户管理'], ['purchasing', '采购管理'], ['shipping', '出运管理'], ['receivables', '结汇管理'],
  ]],
];

const iconPaths = {
  workbench: 'M3 3h18v18H3zM3 9h18M9 9v12',
  dashboard: 'M3 4v16h18M7 16v-5m5 5V7m5 9v-7',
  customers: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8v-1a7 7 0 0 1 14 0v1',
  sales: 'M6 3h12v18H6zM9 8h6m-6 4h6m-6 4h4',
  purchasing: 'm3 7 9-4 9 4v10l-9 4-9-4zm0 0 9 4 9-4m-9 4v10M7 5l9 4',
  shipping: 'M3 5h11v12H3zm11 4h4l3 4v4h-7M7 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm11 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  receivables: 'M4 7h15m-5-4 5 4-5 4m6 6H5m5-4-5 4 5 4',
  receipts: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  payments: 'M12 15V3m-4 4 4-4 4 4M4 16v4h16v-4',
  settlement: 'M5 3h14v18H5zM8 8h8m-8 4h3m3 0h2m-8 4h3m3 0h2',
  customs: 'M5 3h10l4 4v14H5zM15 3v5h4m-10 5h6m-6 4h6',
  permissions: 'M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6zm-3 9 2 2 4-4',
};
const icon = (id) => `<svg viewBox="0 0 24 24" aria-hidden="true" class="nav-icon"><path d="${iconPaths[id]}"/></svg>`;

export const moduleInfo = Object.fromEntries(modules.flatMap(([, links]) =>
  links.map(([id, title]) => [id, { title }])));

export function shell(session, route, html) {
  const isOwner = session.role === 'owner';
  const pageName = route.title;
  return `
    <aside class="sidebar">
      <a class="brand" href="#/workbench">
        <span class="brand-mark">${icon('dashboard')}</span>
        <span><strong>外贸财务</strong><small>财务工作台</small></span>
      </a>
      <nav aria-label="模块导航">
        ${modules.map(([group, links]) => `
          <section class="nav-group">
            <p class="nav-caption">${group}</p>
            ${links.filter(([id]) => isOwner || !['dashboard', 'receipts', 'settlement'].includes(id)).map(([id, title]) => `
              <a class="nav-link" href="#/${id}"${id === route.page ? ' aria-current="page"' : ''}>
                ${icon(id)}<span>${title}</span>

              </a>`).join('')}
          </section>`).join('')}
      </nav>
      <div class="sidebar-footer"><span class="session-dot" aria-hidden="true"></span>本地演示</div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="header-context">
          <div class="breadcrumb"><span>外贸财务</span><span aria-hidden="true">/</span><strong>${pageName}</strong></div>
          <div class="notice" role="status" data-notice></div>
        </div>
        <div class="session-controls">
          <label for="role">当前身份</label>
          <select id="role" data-role>${options(Object.entries(roles), session.role)}</select>
          ${isOwner ? action('演示数据', 'manage-demo', null, 'quiet') : ''}
          <details class="toolbox"><summary>工具</summary><div>
          ${action('教学任务卡', 'view-teaching-card', null, 'quiet')}
          ${action('重置演示', 'reset', null, 'tool-reset')}
          </div></details>
          ${demoControls(session.demoSaveStatus, isOwner)}
        </div>
      </header>
      <main id="main-content" tabindex="-1">
        ${html}
      </main>
    </div>`;
}

// Compare original currencies. An order allocation and its write-off describe
// the same receipt. Only the unused part adds to the amount already matched.
function collectionProgress(sale, balances) {
  const native = balances.find(r => r.currency === sale.currency);
  const received = (Math.round((native?.receivedAmount ?? 0) * 100) +
    Math.round((native?.uncollectedAmount ?? 0) * 100)) / 100;
  const gap = Math.max(0, Math.round(((sale.advanceAmount ?? 0) - received) * 100)) / 100;
  const confirmed = balances.some(r => r.receivables.length);
  const outstanding = balances.filter(r => r.outstandingAmount > 0);
  const pending = outstanding.find(r => r.uncollectedAmount > 0);
  const unmatched = balances.some(r => r.uncollectedAmount > r.outstandingAmount);
  let status;
  if (!confirmed) status = gap ? '定金尚差 ' + money(gap, sale.currency) : '待确认应收';
  else if (pending) status = '待核销';
  else if (unmatched) status = '余款待处理';
  else if (outstanding.length) status = received || balances.some(r => r.receivedAmount) ? '部分收款' : '未核销';
  else status = '已收齐';
  return { received, gap, confirmed, outstanding, pending, status };
}

function salesTable(sales, customerName, emptyTitle, emptyDescription, owner) {
  if (owner) {
    const latest = new Map(owner.listLatestSettlements().map(d => [d.saleId,d]));
    return table(['订单号', '客户', '合同日期', '合同金额', '币种', '收款状态', '审批状态', '结算状态'], sales.map(d => {
      const progress = collectionProgress(d, owner.getOrderReceivableBalances(d.id));
      return `<tr data-testid="sales-row-${e(d.number)}"><th scope="row">${orderLink(d)}</th>
        <td>${e(customerName(d.customerId))}</td><td class="document-date">${e(d.date)}</td>
        <td class="number">${money(d.amount,d.currency)}</td><td>${d.currency}</td>
        <td>${progress.status}</td>
        <td>${badge(d.status)}${d.rejectionReason ? '<span class="reason">'+e(d.rejectionReason)+'</span>':''}</td>
        <td>${latest.has(d.id) ? settlementStatus(latest.get(d.id)) : '—'}</td></tr>`;
    }), emptyTitle, emptyDescription);
  }
  return table(['订单号', '客户', '合同日期', '提交人', '合同金额', '审批状态'], sales.map((sale) => `
    <tr data-testid="sales-row-${e(sale.number)}">
      <th scope="row">${orderLink(sale)}</th><td>${e(customerName(sale.customerId))}</td>
      <td>${e(sale.date)}</td><td>${roles[sale.createdBy]}</td>
      <td class="number">${money(sale.amount, sale.currency)}</td>
      <td>${badge(sale.status)}${sale.rejectionReason ? `<span class="reason">${e(sale.rejectionReason)}</span>` : ''}</td>
    </tr>`), emptyTitle, emptyDescription);
}

export function workbench(session, customerName) {
  const sales = session.listSales();
  if (session.role !== 'owner') {
    return heading('工作台', '', action('新建销售订单', 'new-sale', null, 'primary')) +
      panel('我的申请', '', salesTable(
        sales, customerName, '暂无销售申请', '可新建销售订单并提交审批。',
      )) + workbenchShipping(session) + workbenchPurchasing(session, customerName);
  }

  const tasks = financeTasks(session,sales,customerName);
  const waiting = session.getFinancials().unboundGoodsPayments;
  const recent = sales.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  return heading('工作台', '', action('新建销售订单', 'new-sale', null, 'primary')) +
    `<div class="workbench-tasks">${tasks || '<div class="task-clear"><strong>暂无待办</strong><p>可查阅近期订单或建立新订单。</p></div>'}</div>` +
    (waiting ? '<p class="cash-record-context">待确定订单归属货款 ' + money(waiting) +
      ' · 已计入公司实付 <a href="#/purchasing">查看采购合同</a></p>' : '') +
    panel('近期订单', '', salesTable(recent, customerName, '暂无销售订单', '创建订单后，这里将显示合同、客户和审批状态。', session),
      '<a class="button secondary" href="#/sales">查看全部订单</a>');
}

function cashDrill(value, label, kind = '') {
  return `<button type="button" class="cash-drill" data-action="cash-movements" data-kind="${kind}" aria-label="查看${label}明细 ${money(value)}">${money(value)}</button>`;
}

function contractMetric(financials) {
  return metric('有效合同金额', money(financials.effectiveContractAmount), '通过审批的销售合同 · CNY', 'effective-contract-amount', 'featured-metric');
}

function cashPrincipalMetrics(financials, company = false) {
  const receipts = company ? cashDrill(financials.actualReceipts, '客户实收', 'receipt') : money(financials.actualReceipts);
  const payments = company ? cashDrill(financials.actualPayments, '付款本金', 'payment') : money(financials.actualPayments);
  return metric('客户实收', receipts, company ? '' : '本订单实际到账分配 · CNY', 'cash-receipts', '', 'actual-receipts') +
    metric('实际付款', payments, company ? '' : '本订单货款及直接费用本金 · CNY', 'cash-payments', '', 'actual-payments');
}

function shippingMetricCards(financials) {
  return metric('累计出运', money(financials.shippedAmount), '按出运单汇率折算 · CNY', 'shipped-amount') +
    metric('确认应收', money(financials.receivableAmount), '按已确认结汇单汇率折算 · CNY', 'receivable-amount', 'featured-metric');
}

export function dashboard(session, customerName, filters, cashKind = '') {
  const totals = session.getFinancials(filters);
  const sales = session.listSales();
  const latestVersions = new Map(session.listLatestSettlements().map((version) => [version.saleId, version]));
  const financeBySale = session.listOrderCashSummaries();
  const rows = sales.filter((sale) => !filters.saleId || filters.saleId === sale.id).map((sale) => {
    const finance = financeBySale.get(sale.id);
    const latest = latestVersions.get(sale.id);
    return `
    <tr><th scope="row">${orderLink(sale)}</th><td>${e(customerName(sale.customerId))}<small class="cash-cell-note">${badge(sale.status)}</small></td>
      <td class="number">${money(finance.effectiveContractAmount)}</td>
      <td class="number">${money(finance.actualReceipts)}</td><td class="number">${money(finance.actualPayments)}</td>
      <td class="number">${money(finance.currentCashDifference)}</td>
      <td>${latest ? '<strong class="number">' + money(latest.result) + '</strong> ' + settlementStatus(latest) +
        '<small class="cash-cell-note">' + settlementLink(latest) + ' · 第 ' + latest.version + ' 版</small>' +
        '<small class="cash-cell-note">结算日期 ' + e(latest.date) + '</small>' + settlementDisclosure(latest) : '—'}</td></tr>`;
  });
  const dateFilters = `<form class="filters dashboard-filters" data-form="filter-dashboard">
    <div class="application-filters" data-pane="0"><label>资金起始日期<input name="from" type="date" value="${e(filters.from)}"></label>
    <label>资金截止日期<input name="to" type="date" value="${e(filters.to)}"></label></div>
    <div class="field" data-pane="2"><label for="dashboard-order-filter">订单视图</label><select id="dashboard-order-filter" name="saleId">${options([
      ['', '全部订单'], ...sales.map((sale) => [sale.id, sale.number])], filters.saleId)}</select></div>
    <label data-pane="0">搜索收支明细<input name="query" type="search" value="${e(filters.query)}" placeholder="单据号 / 银行流水号"></label>
    <p class="form-error" role="alert" tabindex="-1" hidden></p>
    ${filterActions()}</form>`;
  const period = filters.from || filters.to ? (filters.from || '不限起始日') + ' 至 ' + (filters.to || '不限截止日') : '全部资金日期';
  return heading('财务看板', '') +
    tabs(['期间收支','当前往来','订单结算']) + dateFilters + filterResults(
    pane(0,`<p class="cash-record-context"><strong>公司资金</strong><span class="muted">${e(period)}</span></p>
    <div class="metrics cash-metrics period-strip">
      ${metric('实际收入',cashDrill(totals.cashReceipts,'收入'),'客户收款及实际退税')}
      ${metric('含手续费支出',cashDrill(totals.cashPayments,'支出','payment'),'付款手续费 '+money(totals.paymentFees)+' · 间接费用 '+money(totals.indirectExpenses))}
      ${metric('公司净收支',cashDrill(totals.netCash,'公司净收支'),'','cash-balance','featured-metric')}
    </div>
    <div class="period-facts">${cashPrincipalMetrics(totals,true)}
      ${metric('实际退税',cashDrill(totals.actualTaxReceipts,'实际退税','tax'),'','cash-tax-refunds')}</div>` +
      cashMovements(session,filters,cashKind))+
    pane(1,`<section aria-labelledby="dashboard-business-scope">
      <p class="cash-record-context" id="dashboard-business-scope"><strong>当前往来</strong>人民币</p>
      <div class="metrics dashboard-business-metrics">${contractMetric(totals)}${shippingMetricCards(totals)}</div>
    </section>`+
    cashSection(panel('当前待处理余额', '', `<div class="panel-body">${dataList([
      ['未分配收款', money(totals.unallocatedReceipts)], ['未分配付款', money(totals.unallocatedPayments)],
      ['待确定订单归属货款', money(totals.unboundGoodsPayments)],
      ['未核销金额', money(totals.outstandingReceivablesCny)], ['采购合同未付', money(totals.unpaidGoods)],
      ['申请待付 · 货款', money(totals.pendingGoodsPayments)], ['超付金额', money(totals.overpaidGoods)],
      ['申请待付 · 直接费用', money(totals.pendingDirectPayments)], ['采购合同金额', money(totals.payableGoods)],
    ])}</div>`))) + pane(2,
    panel('订单收支与结算', '人民币', table(
      ['订单号', '客户 / 审批', '合同金额', '本单已收', '已付款', '收支差额', '最新结算结果'],
      rows, '暂无销售订单', '可在销售管理建立订单。',
    ))));
}

export function customersPage(customers, filters) {
  const rows = customers.filter((customer) =>
    matches(filters.query, customer.name, customer.shortName, customer.code) &&
    (!filters.type || customer.type === filters.type) &&
    (!filters.createdBy || customer.createdBy === filters.createdBy)).map((customer) => `
    <tr><th scope="row">${e(customer.name)}</th><td>${text(customer.code)}</td>
      <td>${customerTypes[customer.type]}</td><td>${roles[customer.createdBy]}</td>
      <td>${action('查看', 'view-customer', customer.id)}</td></tr>`);
  const search = `<form class="filters" data-form="filter-customers">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="名称 / 简称 / 单位代码"></label>
    <div class="field"><label for="filter-customer-type">往来类型</label>
      <select id="filter-customer-type" name="type">${options([['', '全部类型'], ...Object.entries(customerTypes)], filters.type)}</select></div>
    <div class="field"><label for="filter-customer-role">业务员</label>
      <select id="filter-customer-role" name="createdBy">${options([['', '全部人员'], ...Object.entries(roles)], filters.createdBy)}</select></div>
    ${filterActions()}
  </form>`;
  return heading('客户管理', '', action('新建往来单位', 'new-customer', null, 'primary')) +
    panel('往来单位', '', search +
      filterResults(table(['单位名称', '单位代码', '往来类型', '业务员', '操作'], rows,
        customers.length ? '暂无匹配的往来单位' : '暂无往来单位', customers.length ? '可清除或调整筛选条件。' : '点击「新建往来单位」建立往来资料。')));
}

export function salesPage(session, customerName, filters) {
  const sales = session.listSales();
  const rows = sales.filter((sale) => matches(filters.query, sale.number, sale.customerContractNumber, customerName(sale.customerId)) &&
    (!filters.status || sale.status === filters.status) && (!filters.date || sale.date === filters.date));
  const search = `<form class="filters" data-form="filter-sales">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="订单号 / 客户合同号 / 客户名称"></label>
    <div class="field"><label for="filter-sale-status">审批状态</label>
      <select id="filter-sale-status" name="status">${options([['', '全部状态'], ...Object.entries(saleStatuses)], filters.status)}</select></div>
    <label>合同日期<input name="date" type="date" value="${e(filters.date)}"></label>
    ${filterActions()}
  </form>`;
  return heading('销售管理', '', action('新建销售订单', 'new-sale', null, 'primary')) +
    panel('销售订单', '', search +
      filterResults(salesTable(rows, customerName, sales.length ? '暂无匹配的销售订单' : '暂无销售订单',
        sales.length ? '可清除或调整筛选条件。' : '点击「新建销售订单」开始录入合同。', session.role==='owner'?session:null)));
}

export function customerDetails(customer) {
  const details = [
    ['单位名称', e(customer.name)], ['单位简称', text(customer.shortName)], ['单位代码', text(customer.code)], ['往来类型', customerTypes[customer.type]],
    ['业务员', roles[customer.createdBy]], ['联系人', text(customer.contact)],
  ];
  if (customer.editable) {
    details.push(['账户名', text(customer.accountName)], ['账号', text(customer.accountNumber)], ['开户行', text(customer.bankName)]);
    if (customer.bank) details.push(['原开户行及账户', text(customer.bank)]);
  }
  return dataList(details) +
    (customer.editable ? `<div class="dialog-actions">${action('编辑资料', 'edit-customer', customer.id, 'primary')}</div>` : '');
}

export function customerForm(customer = {}, { fixedType = false } = {}) {
  const types = Object.entries(customerTypes).filter(([key]) => !fixedType || key === customer.type);
  const party = fixedType ? customerTypes[customer.type] : '单位';
  return `<form data-form="save-customer" data-id="${e(customer.id)}">
    <div class="form-grid">
      <label>${requiredLabel(party + '名称')}<input name="name" required maxlength="120" value="${e(customer.name)}" autofocus></label>
      <label>${party}简称<input name="shortName" maxlength="60" value="${e(customer.shortName)}"></label>
      <label>${party}代码<input name="code" maxlength="40" value="${e(customer.code)}"></label>
      <div class="field"><label for="customer-type">${requiredLabel('往来类型')}</label>
        <select id="customer-type" name="type" required>${options(types, customer.type ?? 'customer')}</select></div>
      <label>联系人<input name="contact" maxlength="80" value="${e(customer.contact)}"></label>
      <label>账户名<input name="accountName" maxlength="120" value="${e(customer.accountName)}"></label>
      <label>账号<input name="accountNumber" maxlength="150" value="${e(customer.accountNumber)}"></label>
      <label>开户行<input name="bankName" maxlength="120" value="${e(customer.bankName)}"></label>
      ${customer.bank ? '<p class="muted full-width">原开户行及账户 · ' + e(customer.bank) + '</p>' : ''}
    </div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">${action('取消', 'close-dialog', null, 'quiet')}
      <button class="button primary" type="submit">保存</button></div>
  </form>`;
}

export function saleItemRow(item = {}) {
  const populated = [item.name, item.quantity, item.amount].some((value) => String(value ?? '').trim());
  const required = populated ? ' required' : '';
  return `<div class="sale-item-row" data-testid="sale-item-row" data-sale-item data-id="${e(item.id)}" data-draft-row>
    <label>${requiredLabel('商品名称', populated)}<input name="itemName" maxlength="120" value="${e(item.name)}"${required}></label>
    <label>${requiredLabel('数量', populated)}<input name="itemQuantity" type="number" inputmode="decimal" step="0.000001" min="0.000001" value="${e(item.quantity)}"${required}></label>
    <label>${requiredLabel('金额', populated)}<input name="itemAmount" type="number" inputmode="decimal" step="0.01" min="0" value="${e(item.amount)}"${required}></label>
    ${action('移除', 'remove-sale-item', null, 'quiet')}
  </div>`;
}

export function saleForm(customers, role, sale = {}) {
  const clients = customers.filter((customer) => customer.type === 'customer');
  if (!clients.length) {
    return `<p class="dialog-intro">请先建立至少一条类型为“客户”的往来资料。</p>
      <div class="dialog-actions">${action('新建客户', 'new-sale-customer', null, 'primary')}</div>`;
  }

  const attachments = sale.attachments ?? [];
  const advanceByAmount = sale.advanceBasis === 'amount';
  return `<form data-form="save-sale" data-id="${e(sale.id)}">
    ${rejectionNotice(sale)}
    <div class="form-grid">
      <div class="field"><label for="sale-customer">${requiredLabel('客户')}</label>
        <select id="sale-customer" name="customerId" required autofocus>${options(
        [['', '请选择客户'], ...clients.map((customer) => [customer.id, customer.name])], sale.customerId,
      )}</select>${action('新建客户','new-sale-customer',null,'quiet')}</div>
      <label>${requiredLabel('订单号')}<input name="number" required maxlength="80" value="${e(sale.number)}"></label>
      <label>客户合同号<input name="customerContractNumber" maxlength="80" value="${e(sale.customerContractNumber)}"></label>
      <label>${requiredLabel('合同日期')}<input name="date" type="date" required value="${e(sale.date ?? today())}"></label>
      <div class="read-field"><span>业务员</span><strong>${roles[sale.createdBy ?? role]}</strong></div>
      <label>${requiredLabel('合同金额')}<input name="amount" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${e(sale.amount)}"></label>
      <div class="field"><label for="sale-currency">${requiredLabel('币种')}</label>
        <select id="sale-currency" name="currency" data-currency required>${options(currencies.map((currency) => [currency, currency]), sale.currency ?? 'CNY')}</select></div>
      <label>${requiredLabel('人民币汇率')}<input name="rate" type="number" inputmode="decimal" step="0.000001" min="0.000001" required
        value="${e(sale.rate ?? 1)}"${!sale.currency || sale.currency === 'CNY' ? ' readonly' : ''}></label>
      <label>付款约定<input name="paymentTerms" maxlength="200" value="${e(sale.paymentTerms)}"></label>
      <fieldset class="sale-form-group full-width">
        <legend>定金约定</legend>
        <div class="advance-fields">
          <div class="field"><label for="advance-basis">约定方式</label>
            <select id="advance-basis" name="advanceBasis">
              ${options([['percent', '按比例'], ['amount', '按金额']], sale.advanceBasis ?? 'percent')}
            </select></div>
          <label>定金比例<input name="advanceRate" type="number" inputmode="decimal" step="0.01" min="0" max="100"
            aria-describedby="advance-note" value="${e(sale.advanceRate)}"${advanceByAmount ? ' readonly' : ''}></label>
          <label>约定定金<input name="advanceAmount" type="number" inputmode="decimal" step="0.01" min="0"
            aria-describedby="advance-note" value="${e(sale.advanceAmount)}"${advanceByAmount ? '' : ' readonly'}></label>
        </div>
        <small id="advance-note">比例单位为 %</small>
      </fieldset>
      <div class="field full-width"><label for="sale-description">货物概述</label>
        <textarea id="sale-description" name="description" rows="2" maxlength="500">${e(sale.description)}</textarea></div>
      <fieldset class="sale-form-group full-width">
        <legend>商品明细</legend>

        <div class="sale-item-rows" data-sale-items>${(sale.items ?? []).map(saleItemRow).join('')}</div>
        ${action('添加商品明细', 'add-sale-item')}
        <p class="sale-item-total" role="status" data-item-total${sale.itemTotal == null ? ' hidden' : ''}>
          ${sale.itemTotal == null ? '' : '明细合计 ' + money(sale.itemTotal, sale.currency)}
        </p>
        <div class="item-mismatch" data-item-mismatch${sale.itemTotalMismatch ? '' : ' hidden'}>
          <p>明细合计与合同金额不一致。请核对，或记录差异说明。</p>
          <div class="field"><label for="sale-item-total-reason">明细差异说明</label>
            <textarea id="sale-item-total-reason" name="itemTotalReason" maxlength="500" rows="2">${e(sale.itemTotalReason)}</textarea></div>
        </div>
      </fieldset>
      <div class="file-field full-width">
        <label for="contract-files">合同附件</label>
        <input id="contract-files" type="file" name="attachments" multiple>

        ${attachments.length ? `<div class="existing-files">${attachments.map((file, index) => `
          <label><input type="checkbox" name="removeAttachment" value="${index}"> 移除 ${e(file.name)}</label>`).join('')}</div>` : ''}
      </div>
    </div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">${action('取消', 'close-dialog', null, 'quiet')}
      <button class="button secondary" type="submit" name="intent" value="draft">${sale.id ? '保存修改' : '保存草稿'}</button>
      <button class="button primary" type="submit" name="intent" value="submit">提交审批</button></div>
  </form>`;
}

function contractDetails(sale, customerName, includeIdentity = true) {
  return dataList([
    ...(includeIdentity ? [['订单号', e(sale.number)], ['客户', e(customerName)], ['审批状态', badge(sale.status)]] : []),
    ['客户合同号', text(sale.customerContractNumber)], ['业务员', roles[sale.createdBy]],
    ['合同日期', e(sale.date)], ['合同金额', money(sale.amount, sale.currency)],
    ['人民币汇率', e(sale.rate)], ['合同折合人民币', money(sale.cnyAmount)],
    ['付款约定', text(sale.paymentTerms)], ['货物概述', text(sale.description)],
    ['定金比例', sale.advanceRate == null ? '—' : e(sale.advanceRate) + '%'],
    ['约定定金', sale.advanceAmount == null ? '—' : money(sale.advanceAmount, sale.currency)],
  ]);
}

function saleItemDetails(sale) {
  const quantities = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
  const rows = sale.items.map((item) => `
    <tr><th scope="row">${e(item.name)}</th><td class="number">${quantities.format(item.quantity)}</td>
      <td class="number">${money(item.amount, sale.currency)}</td></tr>`);
  return table(['商品名称', '数量', '金额'], rows) +
    `<div class="item-summary"><strong>明细合计 ${money(sale.itemTotal, sale.currency)}</strong>
      ${sale.itemTotalMismatch ? `<p>明细合计与合同金额不一致。</p>
        ${sale.itemTotalReason ? `<p>差异说明：${e(sale.itemTotalReason)}</p>` : ''}` : ''}
    </div>`;
}

export function orderDetails(session, sale, customerName) {
  const finance = session.role === 'owner' ? session.getOrderFinancials(sale.id) : null;
  const edit = sale.status === 'rejected' ? '修改并重提' : '编辑订单';
  const operations = [
    ...(sale.editable ? [[edit, 'edit-sale']] : []),
    ...(sale.reviewable ? [['处理审批', 'review']] : []),
    ['新增采购', 'new-purchase-for-sale'], ['申请付款', 'new-payment-for-sale'],
    ['新增出运', 'shipment-from-sale'], ['生成结汇单', 'receivable-from-sale'],
    ...(finance ? [['提取订单结算', 'refresh-settlement']] : []),
    ...(finance && sale.status === 'approved' ? [
      ['登记收款', 'receipt-from-sale'], ['关联已有收款', 'existing-receipt-from-sale'],
      ['登记付款', 'exceptional-payment-from-sale'], ['关联已有付款', 'existing-payment-from-sale'],
    ] : []),
  ];
  const balances=finance?session.getOrderReceivableBalances(sale.id):[];
  const { received, gap, confirmed, outstanding, pending, status } = collectionProgress(sale, balances);
  const next = sale.reviewable ? 'review' : sale.editable ? 'edit-sale' :
    finance && sale.status==='approved' && !confirmed && gap>0 ? 'receipt-from-sale' :
    pending ? 'review-order-receipts' : outstanding.length && sale.status === 'approved' ? 'receipt-from-sale' :
    confirmed ? 'refresh-settlement' : finance?.shippedAmount > 0 ? 'receivable-from-sale' : 'shipment-from-sale';
  if (pending) operations.push(['核销收款','review-order-receipts']);
  const [nextLabel] = operations.find(([, key]) => key === next);
  const remaining = operations.filter(([, key]) => key !== next);
  const summary = finance ? `<section class="ledger-head">
    <div class="facts"><span>合同金额 <b>${money(sale.amount,sale.currency)}</b></span>
      <span>约定定金 <b>${sale.advanceAmount===null?'未约定':money(sale.advanceAmount,sale.currency)}</b></span>
      ${sale.advanceAmount === null || confirmed ? '' : '<span>距约定定金尚差 <b>'+money(gap,sale.currency)+'</b></span>'}
      <strong>${confirmed ? status : '最终应收尚未确认'}</strong></div>
    ${balances.filter(r => r.receivables.length || (r.uncollectedAmount && r.currency !== sale.currency)).map(r => `<div class="facts">
      ${r.receivables.length ? `<span>${r.currency} 应收金额 <b>${money(r.receivableAmount,r.currency)}</b></span>
      <span>已核销金额 <b>${money(r.receivedAmount,r.currency)}</b></span>
      <span>未核销金额 <b>${money(r.outstandingAmount,r.currency)}</b></span>` : ''}
      ${r.uncollectedAmount ? `<span>${!r.receivables.length ? '预收款' : r.outstandingAmount ? '待核销收款' : '多收待处理'} <b>${money(r.uncollectedAmount,r.currency)}</b></span>` : ''}
      ${r.uncollectedAmount && !r.outstandingAmount && confirmed ? r.receipts.filter(item=>!item.unclaimed).map(item=>`<a href="#/receipts/${e(item.sourceId)}">查看 ${e(item.number)}</a>`).join(' ') : ''}
    </div>`).join('')}
    <div class="money-strip">
    ${metric('本单已收',money(finance.actualReceipts),sale.currency !== 'CNY' ? sale.currency + ' ' + money(received, sale.currency) : '','cash-receipts','','actual-receipts')}
    ${metric('已付货款',money(finance.actualGoodsPayments),'')}
    ${metric('已付直接费用',money(finance.actualDirectExpenses),'')}
    ${metric('实际退税',money(finance.actualTaxReceipts),'')}
    ${metric('当前收支差额',money(finance.currentCashDifference),'人民币',null,'featured-metric')}
    </div></section>` : '';
  return '<a class="back-link" href="#/sales">← 返回销售管理</a>' +
    `<header class="page-heading order-heading">
      <div><p class="object-label">订单详情</p><h1 aria-label="订单详情" aria-description="${e(sale.number)}">${e(sale.number)}</h1>
      <div class="order-identity"><strong>${e(customerName)}</strong><span>${e(sale.currency)} · ${e(sale.date)}</span>${badge(sale.status)}</div></div>
      ${action(nextLabel, next, sale.id, 'primary')}
    </header>` + summary + shipmentSummary(session, sale) +
    `<div class="order-actions" aria-label="订单办理">${remaining.map(([label, key]) => action(label, key, sale.id, 'quiet')).join('')}</div>` +
    tabs(['收付款','采购','出运与结汇',...(finance?['结算']:[]),'合同资料与记录'])+
    pane(0,finance?orderCashDetails(session,sale.id)+
      '<details class="change-log"><summary>收支与余额</summary>'+
      (finance ? panel('收支与归属', '人民币', `<div class="panel-body">${dataList([
        ['有效合同金额', `<span data-testid="effective-contract-amount" class="number">${money(finance.effectiveContractAmount)}</span>`],
        ['确认应收', confirmed ? `<span data-testid="receivable-amount">${money(finance.receivableAmount)}</span>` : '最终应收尚未确认'],
        ['累计出运', `<span data-testid="shipped-amount" class="number">${money(finance.shippedAmount)}</span>`],
        ['采购应付', money(finance.payableGoods)],
        ['实际付款', `<span class="number" data-testid="cash-payments"><span data-testid="actual-payments">${money(finance.actualPayments)}</span></span>`],
        ['已付货款', money(finance.actualGoodsPayments)], ['已付直接费用', money(finance.actualDirectExpenses)],
        ['实际退税', money(finance.actualTaxReceipts)],
        ['未核销收款', `<span data-testid="receipt-uncollected-amount" class="number">${money(finance.uncollectedReceipts)}</span>`],
        ['已核销金额', money(finance.formalReceipts)],
        ['未关联结汇单的付款', money(finance.uncollectedPayments)], ['已关联结汇单的付款', money(finance.formalPayments)],
      ])}</div>`) + panel('本订单当前余额', '人民币', `<div class="panel-body">${dataList([
        ['未核销金额', money(finance.outstandingReceivablesCny)],
        ['采购合同未付', money(finance.unpaidGoods)], ['超付金额', money(finance.overpaidGoods)],
        ['申请待付 · 货款', money(finance.pendingGoodsPayments)], ['申请待付 · 直接费用', money(finance.pendingDirectPayments)],
      ])}</div>`) : '')+'</details>':linkedPurchasing(session,sale.id))+
    pane(1,linkedPurchasing(session,sale.id))+
    pane(2,linkedShipping(session,sale.id)+(finance?orderReceivables(session,sale.id):''))+
    (finance?pane(3,panel('已保存结算','',settlementsTable(session.listSettlements(sale.id),true))):'')+
    pane(finance?4:3,
    panel('合同信息', '', `<div class="panel-body">${contractDetails(sale, customerName, false)}</div>`) +
    (sale.items.length ? panel('商品明细', '金额按合同币种列示。', saleItemDetails(sale)) : '') +
    panel('合同附件', '', `<div class="panel-body">${contractAttachments(sale)}</div>`) +
    panel('审批记录', '', `<div class="panel-body">${history(sale)}</div>`));
}

export function reviewDialog(session, sale, customerName) {
  const totals = session.getOrderFinancials(sale.id);
  return `<div class="review-details">${contractDetails(sale, customerName)}
    ${sale.items.length ? `<h3>商品明细</h3>${saleItemDetails(sale)}` : ''}
    <h3>合同附件</h3>${contractAttachments(sale)}
    <h3>历史收支</h3>
    ${dataList([['实际收款', money(totals.actualReceipts)], ['实际付款', money(totals.actualPayments)]])}
    ${sale.history.length > 1 ? `<h3>审批记录</h3>${history(sale)}` : ''}
  </div>
  ${approvalForm(sale)}`;
}
