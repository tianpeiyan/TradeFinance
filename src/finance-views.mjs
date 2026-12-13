import { action, e, money, orderLink, panel, table } from './view-components.mjs';
import { recordLink, sourceLink, settlementLink } from './cash-views.mjs';
import { collectionLabels } from './actual-payments.mjs';
import { paymentTypes } from './purchase-payment.mjs';

const amount = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function followUp(row) {
  const label = { overdue: '已逾期', today: '今日到期', upcoming: '未到期', unset: '未设置' }[row.dueStatus];
  return `<small class="cash-cell-note">${e(row.expectedReceiptDate)} ${label}</small>`;
}

function targetsFor(task) {
  if (!task.targets.length) return `<span class="muted">${e(task.guidance)}</span>`;
  const buttons = task.targets
    .map(
      (doc) => `<button type="button" class="button secondary"
    data-action="review-cash-collections" data-id="${e(doc.id)}" data-share="${e(task.fundAllocationId)}">
    核对归集 · ${e(doc.number)}</button>${
      task.targets.length > 1
        ? '<small class="cash-cell-note">未核销应收 ' + money(doc.outstandingAmount, doc.currency) + '</small>'
        : ''
    }`,
    )
    .join('');
  return task.targets.length === 1
    ? buttons
    : `<details class="task-targets"><summary>选择结汇单（${task.targets.length}）</summary>${buttons}</details>`;
}

export function financeTasks(session, sales, customerName) {
  const { receivables, collections, unassigned } = session.listFinanceTasks();
  const orders = new Map(sales.map((sale) => [sale.id, sale]));
  const order = (id) => (orders.has(id) ? orderLink(orders.get(id)) : '—');
  const rows = [],
    optional = [];
  const number = (x, n = x.amount) => e(x.currency) + ' ' + amount.format(n);
  function add(group, title, party, orderText, value, source, button, attrs = '', waiting = false) {
    (waiting ? optional : rows)
      .push(`<tr data-task="${group}" ${attrs}><td>${title}</td><td>${party}</td><td>${orderText}</td>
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
      (sale ? '收 · ' : '付 · ') + e(customerName(doc.customerId || doc.supplierId || doc.payeeId)),
      sale ? '—' : doc.lines ? [...new Set(doc.lines.map((l) => l.saleId))].map(order).join('、') : order(doc.saleId),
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
      candidates.length ? '已有付款，请核对' : '待付款',
      '付 · ' + e(customerName(app.payeeId)),
      [...new Set(app.lines.map((l) => l.saleId))].map(order).join('、'),
      number(app, app.remainingAmount),
      recordLink('payments', app.id, app.number) +
        '<small class="cash-cell-note">' +
        e(app.dueDate) +
        ' 已付 ' +
        money(app.paidAmount, app.currency) +
        (app.paidAmount ? ' · ' + collectionLabels[app.collectionStatus] : '') +
        '</small>',
      candidates.length
        ? action('关联已有付款', 'associate-payment', app.id)
        : action('登记实付', 'record-payment', app.id),
      `data-testid="pending-payment-${e(app.number)}"`,
    );
  }
  for (const doc of session.listReceivables().filter((d) => d.status === 'draft')) {
    add(
      '核对',
      '确认应收',
      '收 · ' + e(customerName(doc.customerId)),
      order(doc.saleId),
      number(doc),
      recordLink('receivables', doc.id, doc.number),
      `<a href="#/receivables/${doc.id}">查看结汇单</a>`,
    );
  }
  for (const r of receivables) {
    add(
      '核对',
      r.hasReceipt ? '已有到账待核销，请先核对' : '核对收款进度',
      '收 · ' + e(customerName(r.customerId)),
      order(r.saleId),
      number(r, r.outstandingAmount),
      recordLink('receivables', r.id, r.number) + followUp(r),
      r.hasReceipt
        ? action('核对归集', 'review-cash-collections', r.id)
        : action('登记收款', 'receipt-from-receivable', r.id),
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
        ? action('分配订单', 'allocate-cash-receipt', r.sourceId)
        : action('补充关联', 'allocate-actual-payment', r.sourceId);
    add(
      '核对',
      claim ? '待认领' : '待分配',
      (receipt ? '收 · ' : '付 · ') + e(r.party),
      '—',
      number(r, r.unallocatedAmount),
      sourceLink(session, r) + '<small class="cash-cell-note">本金 ' + number(r) + '</small>',
      next,
    );
  }
  for (const task of collections) {
    const incoming = task.kind === 'receipt';
    const doc = incoming ? session.getReceipt(task.sourceId) : session.getActualPayment(task.sourceId);
    const missing = !incoming && !task.applicationId;
    const waiting = !missing && (!incoming || task.status === 'waiting' || task.targets.length);
    const title = missing
      ? '已付待补手续'
      : task.status === 'waiting'
        ? '等待应收确认'
        : task.targets.length
          ? '可正式归集'
          : '待核对';
    add(
      '核对',
      title,
      (incoming ? '收 · ' : '付 · ') + e(incoming ? doc.payerName : doc.payeeName),
      order(task.saleId),
      number(task),
      sourceLink(session, task) +
        '<small class="cash-cell-note">' +
        (incoming ? '客户收款' : paymentTypes[task.type]) +
        (task.partial ? ' · 部分归集' : '') +
        '</small>',
      (missing ? `<a href="#/payments/${task.sourceId}">补充手续</a> ` : '') + targetsFor(task),
      `data-collection-task="${task.fundAllocationId}"`,
      waiting,
    );
  }
  const reminders = new Set(collections.map((task) => task.fundAllocationId));
  for (const doc of session.listActualPayments()) {
    for (const share of doc.allocations) {
      if (share.status !== 'active' || share.applicationId || reminders.has(share.id) || !share.saleId) continue;
      add(
        '核对',
        '已付待补手续',
        '付 · ' + e(doc.payeeName),
        order(share.saleId),
        number(share),
        recordLink('payments', doc.id, doc.number),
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
      action('核对结算', 'refresh-settlement', v.saleId),
    );
  }
  const headers = ['需要处理', '收付 / 对方', '订单', '金额', '来源', '办理'];
  const filter = `<label>筛选待办 <select data-task-filter>${['全部', '审批', '付款', '核对', '结算'].map((x) => `<option>${x}</option>`).join('')}</select></label>`;
  return (
    panel(
      '待办事项',
      rows.length + ' 项 · 金额按原币列示，结算按人民币。',
      table(headers, rows, '暂无待办', '可查看近期订单或登记业务。'),
      filter,
    ) +
    (optional.length
      ? `<details class="change-log"><summary>预收预付及分批追溯（${optional.length}）</summary>${table(headers, optional)}</details>`
      : '')
  );
}

export function orderReceivables(session, saleId) {
  const balances = session.getOrderReceivableBalances(saleId);
  if (!balances.length) return '';
  const rows = balances.map(
    (row) => `<tr><th scope="row">${e(row.currency)}</th>
    ${['receivableAmount', 'receivedAmount', 'outstandingAmount', 'uncollectedAmount']
      .map((key) => `<td class="number">${money(row[key], row.currency)}</td>`)
      .join('')}</tr>`,
  );
  const details = balances
    .map((row) => {
      const sources = [
        ...row.receivables.map((item) => recordLink('receivables', item.id, item.number)),
        ...row.receipts.map((item) => sourceLink(session, item) + (item.unclaimed ? '（待认领，未计入）' : '')),
      ].join('、');
      return `<details class="task-targets"><summary>${e(row.currency)} 结汇单与待核销水单</summary>${sources}</details>`;
    })
    .join('');
  return panel(
    '原币应收与到账',
    '只列本单。未核销不等于客户未付款，有到账待核销时请先核对水单。',
    table(['币种', '确认应收', '已核销', '未核销应收', '已到账待核销'], rows) +
      `<div class="panel-body">${details}</div>`,
  );
}
