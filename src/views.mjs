import { currencies, customerTypes, roles, saleStatuses, today } from './demo-session.mjs';
import {
  action, approvalForm, badge, contractAttachments, dataList, e, filterActions, filterResults, heading,
  history, matches, metric, money, options, orderLink, panel, rejectionNotice, requiredLabel, table, text,
} from './view-components.mjs';
import { linkedPurchasing, workbenchPurchasing } from './purchasing-views.mjs';
import { linkedShipping, workbenchShipping } from './shipping-views.mjs';
import { cashMovements, cashSection, orderCashDetails, settlementLink, settlementStatus } from './cash-views.mjs';
import { demoControls } from './demo-ui.mjs';

export { escapeHtml, money } from './view-components.mjs';

const modules = [
  ['总览', [
    ['workbench', '工作台', '▦'],
    ['dashboard', '财务看板', '◫'],
  ]],
  ['业务管理', [
    ['customers', '客户管理', '◎'],
    ['sales', '销售管理', '▤'],
    ['purchasing', '采购管理', '◇'],
    ['shipping', '出运管理', '↗'],
    ['customs', '报关管理', '▱', '后置'],
  ]],
  ['财务管理', [
    ['receivables', '结汇管理', '⇆'],
    ['receipts', '收款管理', '↓'],
    ['payments', '付款管理', '↑'],
    ['settlement', '出口结算', '◈'],
  ]],
  ['系统管理', [['permissions', '权限管理', '◉', '后续']]],
];

export const moduleInfo = Object.fromEntries(modules.flatMap(([, links]) =>
  links.map(([id, title, , availability]) => [id, { title, availability }])));

export function shell(session, route, html) {
  const isOwner = session.role === 'owner';
  const pageName = route.title;
  return `
    <aside class="sidebar">
      <a class="brand" href="#/workbench">
        <span class="brand-mark" aria-hidden="true">↗</span>
        <span><strong>外贸财务</strong><small>TRADE FINANCE</small></span>
      </a>
      <nav aria-label="模块导航">
        ${modules.map(([group, links]) => `
          <section class="nav-group">
            <p class="nav-caption">${group}</p>
            ${links.filter(([id]) => isOwner || !['dashboard', 'receipts', 'settlement'].includes(id)).map(([id, title, glyph, availability]) => `
              <a class="nav-link" href="#/${id}"${id === route.page ? ' aria-current="page"' : ''}>
                <span class="nav-icon" aria-hidden="true">${glyph}</span><span>${title}</span>
                ${availability ? `<span class="nav-tag" aria-hidden="true">${availability}</span>` : ''}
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
          ${isOwner ? action('演示数据', 'manage-demo') : ''}
          ${action('教学任务卡', 'view-teaching-card', null, 'quiet')}
          ${action('重置演示', 'reset', null, 'quiet')}
          ${demoControls(session.demoSaveStatus, isOwner)}
        </div>
      </header>
      <main id="main-content" tabindex="-1">
        ${html}
      </main>
    </div>`;
}

function salesTable(sales, customerName, emptyTitle, emptyDescription) {
  return table(['合同编号', '客户', '合同日期', '提交人', '合同金额', '审批状态'], sales.map((sale) => `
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
    return heading('工作台', '查看本人提交的合同、交付记录及申请。', action('新建销售订单', 'new-sale', null, 'primary')) +
      panel('我的申请', '点击合同编号查看详情与处理记录。', salesTable(
        sales, customerName, '暂无销售申请', '可新建销售订单并提交审批。',
      )) + workbenchShipping(session) + workbenchPurchasing(session, customerName);
  }

  const pending = session.pendingApprovals();
  const otherDocuments = [...session.listPurchases(), ...session.listPaymentApplications()];
  const documents = [...sales, ...otherDocuments];
  const pendingCount = documents.filter((document) => document.status === 'pending').length;
  const pendingTable = table(['合同编号', '客户', '申请人', '合同金额', '状态', '操作'], pending.map((sale) => `
    <tr data-testid="approval-row-${e(sale.number)}">
      <th scope="row">${orderLink(sale)}</th><td>${e(customerName(sale.customerId))}</td>
      <td>${roles[sale.createdBy]}</td><td class="number">${money(sale.amount, sale.currency)}</td>
      <td>${badge(sale.status)}</td><td>${action('查看', 'review', sale.id)}</td>
    </tr>`), '暂无待审批订单', '提交销售合同后，待办将显示在这里。');

  return heading('工作台', '集中处理审批、待付款与结汇确认。', action('新建销售订单', 'new-sale', null, 'primary')) +
    `<div class="metrics workbench-metrics">
      ${metric('待审批单据', pendingCount, '等待老板处理', null, 'pending-metric')}
      ${metric('已通过单据', documents.filter((sale) => sale.status === 'approved').length, '已可用于后续业务')}
      ${metric('已驳回单据', documents.filter((sale) => sale.status === 'rejected').length, '申请人可查看原因并修改')}
    </div>` +
    panel('销售审批待办', '在工作台直接核对合同金额、附件及审批依据。', pendingTable,
      `<span class="count">${pending.length} 笔待处理</span>`) + workbenchShipping(session) + workbenchPurchasing(session, customerName);
}

function cashDrill(value, label) {
  return `<button type="button" class="cash-drill" data-action="cash-movements" aria-label="查看${label}明细 ${money(value)}">${money(value)}</button>`;
}

function contractMetric(financials) {
  return metric('有效合同金额', money(financials.effectiveContractAmount), '通过审批的销售合同 · CNY', 'effective-contract-amount', 'featured-metric');
}

function cashPrincipalMetrics(financials, company = false) {
  const receipts = company ? cashDrill(financials.actualReceipts, '客户实收') : money(financials.actualReceipts);
  const payments = company ? cashDrill(financials.actualPayments, '付款本金') : money(financials.actualPayments);
  return metric('客户实收', receipts, company ? '原始水单本金（含未分配） · CNY' : '本订单实际到账分配 · CNY', 'cash-receipts', '', 'actual-receipts') +
    metric('实际付款', payments, company ? '所有实付本金 · CNY' : '本订单货款及直接费用本金 · CNY', 'cash-payments', '', 'actual-payments');
}

function shippingMetricCards(financials) {
  return metric('累计出运', money(financials.shippedAmount), '按出运单汇率折算 · CNY', 'shipped-amount') +
    metric('确认应收', money(financials.receivableAmount), '按已确认结汇单汇率折算 · CNY', 'receivable-amount', 'featured-metric');
}

export function dashboard(session, customerName, filters) {
  const totals = session.getFinancials(filters);
  const sales = session.listSales();
  const rows = sales.filter((sale) => !filters.saleId || filters.saleId === sale.id).map((sale) => {
    const finance = session.getOrderFinancials(sale.id);
    const latest = session.listSettlements(sale.id).at(-1);
    return `
    <tr><th scope="row">${orderLink(sale)}</th><td>${e(customerName(sale.customerId))}<small class="cash-cell-note">${badge(sale.status)}</small></td>
      <td class="number">${money(finance.effectiveContractAmount)}</td>
      <td class="number">${money(finance.actualReceipts)}</td><td class="number">${money(finance.actualPayments)}</td>
      <td class="number">${money(finance.currentCashDifference)}</td>
      <td>${latest ? '<strong class="number">' + money(latest.result) + '</strong> ' + settlementStatus(latest) +
        '<small class="cash-cell-note">' + settlementLink(latest) + '</small>' : '—'}</td></tr>`;
  });
  const dateFilters = `<form class="filters dashboard-filters" data-form="filter-dashboard">
    <label>资金起始日期<input name="from" type="date" value="${e(filters.from)}"></label>
    <label>资金截止日期<input name="to" type="date" value="${e(filters.to)}"></label>
    <div class="field"><label for="dashboard-order-filter">订单视图</label><select id="dashboard-order-filter" name="saleId">${options([
      ['', '全部订单'], ...sales.map((sale) => [sale.id, sale.number])], filters.saleId)}</select></div>
    <p class="form-error" role="alert" tabindex="-1" hidden></p>
    ${filterActions()}</form>`;
  const period = filters.from || filters.to ? (filters.from || '不限起始日') + ' 至 ' + (filters.to || '不限截止日') : '全部资金日期';
  return heading('财务看板', '资金按实际发生日筛选。当前待处理余额及订单全生命周期数据另列。') +
    dateFilters + filterResults(`<section aria-labelledby="dashboard-business-scope">
      <p class="cash-record-context" id="dashboard-business-scope"><strong>全量业务</strong><span class="muted">有效合同、累计出运和确认应收均不受资金日期筛选影响。</span></p>
      <div class="metrics">${contractMetric(totals)}${shippingMetricCards(totals)}</div>
    </section><p class="cash-record-context"><strong>公司资金</strong><span class="muted">${e(period)}</span></p>` +
    `<div class="metrics cash-metrics dashboard-cash-metrics">
      ${cashPrincipalMetrics(totals, true)}
      ${metric('实际退税', cashDrill(totals.actualTaxReceipts, '实际退税'), '含退税总到账 ' + money(totals.cashReceipts), 'cash-tax-refunds')}
      ${metric('公司净收支', cashDrill(totals.netCash, '公司净收支'), '实收及退税减含手续费支出', 'cash-balance', 'featured-metric')}
      ${metric('含手续费支出', money(totals.cashPayments), '付款手续费 ' + money(totals.paymentFees))}
      ${metric('已付间接费用', money(totals.indirectExpenses), '公司支出本金的一部分')}
    </div>` + cashMovements(session, filters) +
    cashSection(panel('当前待处理余额', '全量当前余额，以现有资金及业务关系计算。', `<div class="panel-body">${dataList([
      ['水单尚未分配', money(totals.unallocatedReceipts)], ['实付尚未分配', money(totals.unallocatedPayments)],
      ['确认应收待核销（按结汇汇率折算）', money(totals.outstandingReceivablesCny)], ['已批准采购货款待付', money(totals.unpaidGoods)],
      ['已批准直接费用待付', money(totals.pendingDirectPayments)], ['有效采购合同', money(totals.payableGoods)],
    ])}</div>`)) +
    panel('订单全生命周期', '点击合同进入订单明细。当前收支差额、保存的结算版本各自列示。', table(
      ['合同编号', '客户 / 审批', '有效合同 CNY', '客户实收 CNY', '实付本金 CNY', '当前收支差额 CNY', '最新结算 CNY'],
      rows, '暂无销售订单', '可在销售管理建立订单。',
    )));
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
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="名称 / 简称 / 客户代码"></label>
    <div class="field"><label for="filter-customer-type">往来类型</label>
      <select id="filter-customer-type" name="type">${options([['', '全部类型'], ...Object.entries(customerTypes)], filters.type)}</select></div>
    <div class="field"><label for="filter-customer-role">业务员</label>
      <select id="filter-customer-role" name="createdBy">${options([['', '全部人员'], ...Object.entries(roles)], filters.createdBy)}</select></div>
    ${filterActions()}
  </form>`;
  return heading('客户管理', '维护往来对象，并在销售订单中直接引用客户。', action('新建客户', 'new-customer', null, 'primary')) +
    panel('往来对象', '客户、供应商、货代及其他往来单位。', search +
      filterResults(table(['名称', '客户代码', '类型', '业务员', '操作'], rows, '暂无匹配的往来对象', '可新建客户或调整筛选条件。')));
}

export function salesPage(session, customerName, filters) {
  const rows = session.listSales().filter((sale) => matches(filters.query, sale.number, sale.customerContractNumber, customerName(sale.customerId)) &&
    (!filters.status || sale.status === filters.status) && (!filters.date || sale.date === filters.date));
  const search = `<form class="filters" data-form="filter-sales">
    <label>搜索<input name="query" type="search" value="${e(filters.query)}" placeholder="合同编号 / 客户合同号 / 客户名称"></label>
    <div class="field"><label for="filter-sale-status">审批状态</label>
      <select id="filter-sale-status" name="status">${options([['', '全部状态'], ...Object.entries(saleStatuses)], filters.status)}</select></div>
    <label>合同日期<input name="date" type="date" value="${e(filters.date)}"></label>
    ${filterActions()}
  </form>`;
  return heading('销售管理', '创建销售合同、提交审批并追踪订单。', action('新建销售订单', 'new-sale', null, 'primary')) +
    panel('销售订单', '点击合同编号查看订单详情。', search +
      filterResults(salesTable(rows, customerName, '暂无匹配的销售订单', '可新建销售订单或调整筛选条件。')));
}

export function customerDetails(customer) {
  const details = [
    ['名称', e(customer.name)], ['客户简称', text(customer.shortName)], ['客户代码', text(customer.code)], ['类型', customerTypes[customer.type]],
    ['业务员', roles[customer.createdBy]], ['联系人', text(customer.contact)],
  ];
  if (customer.editable) details.push(['开户行及账户', text(customer.bank)]);
  return dataList(details) +
    (customer.editable ? `<div class="dialog-actions">${action('编辑资料', 'edit-customer', customer.id, 'primary')}</div>` : '');
}

export function customerForm(customer = {}) {
  return `<form data-form="save-customer" data-id="${e(customer.id)}">
    <div class="form-grid">
      <label>${requiredLabel('客户名称')}<input name="name" required maxlength="120" value="${e(customer.name)}" autofocus></label>
      <label>客户简称<input name="shortName" maxlength="60" value="${e(customer.shortName)}"></label>
      <label>客户代码<input name="code" maxlength="40" value="${e(customer.code)}"></label>
      <div class="field"><label for="customer-type">${requiredLabel('客户类型')}</label>
        <select id="customer-type" name="type" required>${options(Object.entries(customerTypes), customer.type ?? 'customer')}</select></div>
      <label>联系人<input name="contact" maxlength="80" value="${e(customer.contact)}"></label>
      <label class="full-width">开户行及账户<input name="bank" maxlength="150" value="${e(customer.bank)}"></label>
    </div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">${action('取消', 'close-dialog', null, 'quiet')}
      <button class="button primary" type="submit">保存</button></div>
  </form>`;
}

export function saleItemRow(item = {}) {
  const populated = Boolean(item.name);
  const required = populated ? ' required' : '';
  return `<div class="sale-item-row" data-testid="sale-item-row" data-sale-item>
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
      )}</select></div>
      <label>${requiredLabel('合同编号')}<input name="number" required maxlength="80" value="${e(sale.number)}"></label>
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
        <legend>预收约定</legend>
        <div class="advance-fields">
          <div class="field"><label for="advance-basis">约定方式</label>
            <select id="advance-basis" name="advanceBasis">
              ${options([['percent', '按比例'], ['amount', '按金额']], sale.advanceBasis ?? 'percent')}
            </select></div>
          <label>预收款比例<input name="advanceRate" type="number" inputmode="decimal" step="0.01" min="0" max="100"
            aria-describedby="advance-note" value="${e(sale.advanceRate)}"${advanceByAmount ? ' readonly' : ''}></label>
          <label>预收款金额<input name="advanceAmount" type="number" inputmode="decimal" step="0.01" min="0"
            aria-describedby="advance-note" value="${e(sale.advanceAmount)}"${advanceByAmount ? '' : ' readonly'}></label>
        </div>
        <small id="advance-note">比例按 % 录入，金额使用合同币种。另一项自动换算。</small>
      </fieldset>
      <div class="field full-width"><label for="sale-description">货物概述</label>
        <textarea id="sale-description" name="description" rows="2" maxlength="500">${e(sale.description)}</textarea></div>
      <fieldset class="sale-form-group full-width">
        <legend>商品明细</legend>
        <small>金额填写每行商品总额，使用合同币种。明细可留空。</small>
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
        <input id="contract-files" type="file" name="attachments" multiple aria-describedby="file-note">
        <small id="file-note">可选择多个文件。文件仅保存在当前演示会话。</small>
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

function contractDetails(sale, customerName) {
  return dataList([
    ['合同编号', e(sale.number)], ['客户合同号', text(sale.customerContractNumber)],
    ['客户', e(customerName)], ['业务员', roles[sale.createdBy]],
    ['合同日期', e(sale.date)], ['原币合同金额', money(sale.amount, sale.currency)],
    ['人民币汇率', e(sale.rate)], ['合同折合人民币', money(sale.cnyAmount)], ['审批状态', badge(sale.status)],
    ['付款约定', text(sale.paymentTerms)], ['货物概述', text(sale.description)],
    ['预收款比例', sale.advanceRate == null ? '—' : e(sale.advanceRate) + '%'],
    ['约定预收款金额', sale.advanceAmount == null ? '—' : money(sale.advanceAmount, sale.currency)],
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
  const edit = sale.editable ? action(sale.status === 'rejected' ? '修改并重提' : '编辑订单', 'edit-sale', sale.id, 'primary') : '';
  const review = sale.reviewable ? action('处理审批', 'review', sale.id, 'primary') : '';
  return '<a class="back-link" href="#/sales">← 返回销售管理</a>' +
    heading('订单详情', '查看合同、交付、应收及付款明细。', `<div class="heading-actions">
      ${edit}${review}${action('新增采购', 'new-purchase-for-sale', sale.id, 'primary')}${action('申请付款', 'new-payment-for-sale', sale.id)}
      ${action('新增出运', 'shipment-from-sale', sale.id, 'primary')}${action('生成结汇', 'receivable-from-sale', sale.id)}
      ${finance ? action('提取订单结算', 'refresh-settlement', sale.id) : ''}
    </div>`) +
    (finance ? `<div class="metrics">${contractMetric(finance)}${cashPrincipalMetrics(finance)}</div>
      <div class="metrics shipment-metrics">${shippingMetricCards(finance)}</div><div class="metrics">
      ${metric('采购应付', money(finance.payableGoods), '通过审批的采购合同 · CNY')}
      ${metric('已付货款', money(finance.actualGoodsPayments), '归属本订单的货款 · CNY')}
      ${metric('已付直接费用', money(finance.actualDirectExpenses), '归属本订单的费用 · CNY')}
    </div>` + `<div class="metrics cash-metrics">
      ${metric('当前收支差额', money(finance.currentCashDifference), '订单全生命周期 · CNY', null, 'featured-metric')}
      ${metric('实际退税', money(finance.actualTaxReceipts), '已到账 · CNY')}
      ${metric('客户收款待归集', money(finance.uncollectedReceipts), '正式归集 ' + money(finance.formalReceipts), 'receipt-uncollected-amount')}
      ${metric('实付待归集', money(finance.uncollectedPayments), '正式归集 ' + money(finance.formalPayments))}
    </div>` + panel('本订单当前余额', '按各应收、采购或申请的历史汇率折算。原币未收可在相应结汇单查看。',
      `<div class="panel-body">${dataList([
        ['待核销应收折合人民币', money(finance.outstandingReceivablesCny)],
        ['采购货款待付', money(finance.unpaidGoods)], ['直接费用待付（含售后）', money(finance.pendingDirectPayments)],
      ])}</div>`) + orderCashDetails(session, sale.id) : '') +
    panel('合同信息', '销售订单的业务依据。', `<div class="panel-body">${contractDetails(sale, customerName)}</div>`) +
    (sale.items.length ? `<div class="order-items">${panel('商品明细', '金额按合同币种列示。', saleItemDetails(sale))}</div>` : '') +
    `<div class="detail-panels">
      ${panel('合同附件', '点击文件名下载保存的附件。', `<div class="panel-body">${contractAttachments(sale)}</div>`)}
      ${panel('审批记录', '查看提交和处理的历史记录。', `<div class="panel-body">${history(sale)}</div>`)}
    </div>` + linkedShipping(session, sale.id) + linkedPurchasing(session, sale.id, customerName);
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

export function upcoming(info) {
  return heading(info.title, info.availability === '后置' ? '该模块将在后续阶段规划实现。' : '该模块将在后续阶段开放。') +
    `<div class="panel empty"><span class="empty-icon" aria-hidden="true">◇</span>
      <p><strong>${info.availability === '后置' ? '后置开发' : '尚未实现'}</strong></p>
      <p>可返回工作台继续体验客户、销售与审批流程。</p>
      <a class="button secondary" href="#/workbench">返回工作台</a></div>`;
}
