import { action, e, money, orderLink, panel, table } from './view-components.mjs';
import { recordLink, sourceLink, settlementLink } from './cash-views.mjs';
import { paymentTypes } from './purchase-payment.mjs';

const amount = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function followUp(row) {
  const label = { overdue: '已逾期', today: '今日到期', upcoming: '未到期', unset: '未约定收款日' }[row.dueStatus];
  return `<small class="cash-cell-note">${e(row.expectedReceiptDate)} ${label}</small>`;
}

export function financeTasks(session, sales, customerName) {
  const { receivables, collections, unassigned } = session.listFinanceTasks();
  const orders = new Map(sales.map((sale) => [sale.id, sale]));
  const order = (id) => (orders.has(id) ? orderLink(orders.get(id)) : '—');
  const applicationOrders = (app) => [...new Set(app.lines.map((line) => line.saleId ? order(line.saleId)
    : line.type === 'goods' ? '未关联销售订单' : '公司间接费用'))].join('、');
  const rows = [];
  const number = (x, n = x.amount) => e(x.currency) + ' ' + amount.format(n);
  function add(group, title, party, orderText, value, source, button, attrs = '') {
    rows.push(`<tr data-task="${group}" ${attrs}><td>${title}</td><td>${party}</td><td>${orderText}</td>
      <td class="number">${value}</td><th scope="row">${source}</th><td>${button}</td></tr>`);
  }
  const apps = session.listPaymentApplications();
  for (const doc of [...session.pendingApprovals(), ...session.listPurchases(), ...apps].filter(
    (d) => d.status === 'pending',
  )) {
    const sale = !!doc.customerId;
    const page = sale ? 'sales' : doc.supplierId ? 'purchasing' : 'payments';
    add(
      '审批',
      (sale ? '销售' : doc.supplierId ? '采购' : '付款') + '审批',
      (sale ? '收 · ' : '付 · ') + e(doc.lines ? doc.payeeName || '未记录' : customerName(doc.customerId || doc.supplierId)),
      sale ? '—' : doc.lines ? applicationOrders(doc) : doc.saleId ? order(doc.saleId) : '未关联销售订单',
      number(doc),
      recordLink(page, doc.id, doc.number),
      action('查看', 'review', doc.id),
      `data-testid="approval-row-${e(doc.number)}"`,
    );
  }
  for (const app of apps.filter((a) => a.status === 'approved' && a.remainingAmount)) {
    const candidates = session.paymentCandidates(app.id);
    add(
      '付款',
      candidates.length ? '已有付款，请核对' : '申请待付',
      '付 · ' + e(app.payeeName || '未记录'),
      applicationOrders(app),
      number(app, app.remainingAmount),
      recordLink('payments', app.id, app.number) +
        '<small class="cash-cell-note">' +
        e(app.dueDate) +
        ' 已付 ' +
        money(app.paidAmount, app.currency) +
        '</small>',
      candidates.length
        ? action('关联已有付款', 'associate-payment', app.id)
        : action('登记付款', 'record-payment', app.id),
      `data-testid="pending-payment-${e(app.number)}"`,
    );
  }
  for (const doc of session.listReceivables().filter((d) => d.status === 'draft')) {
    add(
      '核对',
      '确认应收',
      '收 · ' + e(customerName(doc.customerId)),
      applicationOrders(doc),
      number(doc),
      recordLink('receivables', doc.id, doc.number),
      `<a href="#/receivables/${doc.id}">查看结汇单</a>`,
    );
  }
  for (const r of receivables) {
    const available = collections.filter(task => task.targets.some(target => target.receivableLineId === r.receivableLineId));
    const pendingAmount = available.reduce((total, task) => total + Math.round(task.amount * 100), 0) / 100;
    const shared = available.some(task => task.targets.length > 1);
    add(
      '核对',
      r.hasReceipt ? (shared ? '本单待核销收款 ' : '待核销收款 ') + money(pendingAmount, r.currency) : '应收未核销',
      '收 · ' + e(customerName(r.customerId)),
      order(r.saleId),
      '未核销 ' + number(r, r.outstandingAmount),
      recordLink('receivables', r.id, r.number) + followUp(r) +
        available.map(task => sourceLink(session, task)).join('、'),
      r.hasReceipt
        ? `<button class="button secondary" data-action="review-cash-collections" data-kind="receipt" data-id="${e(r.id)}" data-line="${e(r.receivableLineId)}">核销收款</button>`
        : `<button class="button secondary" data-action="receipt-from-receivable" data-id="${e(r.id)}" data-line="${e(r.receivableLineId)}">登记收款</button>`,
      `data-receivable-task="${r.id}"`,
    );
  }
  for (const r of unassigned) {
    const claim = r.status === 'claim',
      receipt = r.kind === 'receipt';
    const next = claim
      ? session.listCustomers().some((p) => p.type === 'customer')
        ? action('认领客户', 'claim-cash-receipt', r.sourceId)
        : '<a href="#/customers">先建立客户</a>'
      : receipt
        ? action('关联订单', 'allocate-cash-receipt', r.sourceId)
        : action('补充关联', 'allocate-actual-payment', r.sourceId);
    add(
      '核对',
      claim ? '待认领' : '待分配',
      (receipt ? '收 · ' : '付 · ') + e(r.party),
      '—',
      number(r, claim ? r.amount : r.unallocatedAmount),
      sourceLink(session, r),
      next,
    );
  }
  // Eligible receipts are already offered once on the corresponding receivable.
  for (const task of collections) {
    if (task.targets.length) continue;
    const doc = session.getReceipt(task.sourceId);
    add(
      '核对',
      task.status === 'currency' ? '收款币种待核对' : '余款待处理',
      '收 · ' + e(doc.payerName),
      order(task.saleId),
      number(task),
      sourceLink(session, task),
      recordLink('receipts', task.sourceId, task.status === 'currency' ? '查看收款' : '查看余款'),
      `data-collection-task="${task.fundAllocationId}"`,
    );
  }
  for (const doc of session.listActualPayments()) {
    for (const share of doc.allocations) {
      if (share.status !== 'active' || !share.saleId || share.applicationId) continue;
      add(
        '核对',
        '已付待补手续',
        '付 · ' + e(doc.payeeName),
        order(share.saleId),
        number(share),
        recordLink('payments', doc.id, doc.number) +
          '<small class="cash-cell-note">' + paymentTypes[share.type] +
          (share.type === 'goods' && !share.purchaseId ? ' · 待补合同和申请' : ' · 待补申请') + '</small>',
        `<a href="#/payments/${doc.id}">补充手续</a>`,
      );
    }
  }
  for (const v of session.listLatestSettlements().filter((v) => v.status === 'stale')) {
    add(
      '结算',
      '待更新结算',
      e(customerName(orders.get(v.saleId).customerId)),
      order(v.saleId),
      money(session.getOrderFinancials(v.saleId).currentCashDifference),
      settlementLink(v),
      action('更新结算', 'refresh-settlement', v.saleId),
    );
  }
  const headers = ['需要处理', '收付 / 对方', '订单', '金额', '来源', '办理'];
  const filter = `<label>筛选待办 <select data-task-filter>${['全部', '审批', '付款', '核对', '结算'].map((x) => `<option>${x}</option>`).join('')}</select></label>`;
  return panel('待办事项', rows.length + ' 项',
    table(headers, rows, '暂无待办', '可查看近期订单或登记业务。'), filter);
}

export function orderReceivables(session, saleId) {
  const balances = session.getOrderReceivableBalances(saleId);
  if (!balances.length) return '';
  const rows = balances.filter(row => row.receivables.length).map(
    (row) => `<tr><th scope="row">${e(row.currency)}</th>
    ${['receivableAmount', 'receivedAmount', 'outstandingAmount', 'uncollectedAmount']
      .map((key) => `<td class="number">${money(row[key], row.currency)}</td>`)
      .join('')}</tr>`,
  );
  const details = balances
    .map((row) => {
      const sources = [
        ...row.receivables.map((item) => recordLink('receivables', item.id, item.number)),
        ...row.receipts.map((item) => sourceLink(session, item) + (item.unclaimed ? ' · 待认领' : '')),
      ].join('、');
      return `<details class="task-targets"><summary>${e(row.currency)} 结汇单与收款单</summary>${sources}</details>`;
    })
    .join('');
  return panel(
    '原币应收与到账',
    '',
    table(['币种', '应收金额', '已核销金额', '未核销金额', '未核销收款'], rows, '最终应收尚未确认') +
      `<div class="panel-body">${details}</div>`,
  );
}
