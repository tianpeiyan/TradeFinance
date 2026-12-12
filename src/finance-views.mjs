import { action, e, money, orderLink, panel, table } from './view-components.mjs';
import { recordLink, sourceLink } from './cash-views.mjs';
import { paymentTypes } from './purchase-payment.mjs';

const amount = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function followUp(row) {
  if (row.dueStatus === 'unset') return '未设置';
  const label = { overdue: '已逾期', today: '今日到期', upcoming: '未到期' }[row.dueStatus];
  return `${e(row.expectedReceiptDate)}<small class="cash-cell-note">${label}</small>`;
}

function targetsFor(task) {
  if (!task.targets.length) return `<span class="muted">${e(task.guidance)}</span>`;
  const buttons = task.targets.map((doc) => `<button type="button" class="button secondary"
    data-action="review-cash-collections" data-id="${e(doc.id)}" data-share="${e(task.fundAllocationId)}">
    核对归集 · ${e(doc.number)}</button>${task.targets.length > 1 ?
      '<small class="cash-cell-note">未核销应收 ' + money(doc.outstandingAmount, doc.currency) + '</small>' : ''}`).join('');
  return task.targets.length === 1 ? buttons :
    `<details class="task-targets"><summary>选择结汇单（${task.targets.length}）</summary>${buttons}</details>`;
}

export function financeTasks(session, sales, customerName) {
  const { businessDate, receivables, collections, unassigned } = session.listFinanceTasks();
  const orders = new Map(sales.map((sale) => [sale.id, sale]));
  const order = (id) => `${orderLink(orders.get(id))}
    <small class="cash-cell-note">${e(customerName(orders.get(id).customerId))}</small>`;
  const pending = receivables.map((row) => `<tr data-receivable-task="${e(row.id)}">
    <th scope="row">${recordLink('receivables', row.id, row.number)}</th>
    <td>${order(row.saleId)}</td><td>${followUp(row)}</td>
    <td class="number">${e(row.currency)} ${amount.format(row.outstandingAmount)}</td>
    <td>${row.hasReceipt ? '<strong>已有到账待核销，请先核对</strong>' : '核对收款进度'}</td></tr>`);

  const openFunds = unassigned.map((doc) => {
    const claim = doc.status === 'claim';
    const receipt = doc.kind === 'receipt';
    let next;
    if (claim) next = session.listCustomers().some((item) => item.type === 'customer')
      ? action('认领客户', 'claim-cash-receipt', doc.sourceId) : '<a href="#/customers">先建立客户</a>';
    else if (receipt) next = sales.some((sale) => sale.customerId === doc.customerId)
      ? action('分配订单', 'allocate-cash-receipt', doc.sourceId) : '<a href="#/sales">尚无该客户的订单</a>';
    else next = action('补充关联', 'allocate-actual-payment', doc.sourceId);
    return `<tr><th scope="row">${sourceLink(session, doc)}</th><td>${e(doc.party)}</td>
      <td>${claim ? '待认领' : '待分配'} · ${receipt ? '客户收款' : '实际付款'}</td>
      <td class="number">${e(doc.currency)} ${amount.format(doc.amount)}</td>
      <td class="number">${e(doc.currency)} ${amount.format(doc.unallocatedAmount)}</td><td>${next}</td></tr>`;
  });
  const portions = collections.map((task) => `<tr data-collection-task="${e(task.fundAllocationId)}">
    <th scope="row">${sourceLink(session, task)}<small class="cash-cell-note">${task.kind === 'receipt' ? '客户收款' : paymentTypes[task.type]}${task.partial ? ' · 部分归集' : ''}</small></th>
    <td>${order(task.saleId)}</td><td class="number">${e(task.currency)} ${amount.format(task.amount)}</td>
    <td>${task.targets.length ? '可正式归集' : '待核对'}</td><td>${targetsFor(task)}</td></tr>`);
  return (pending.length ? panel('应收核对', `按预计收款日排序 · ${businessDate}。未核销不等于客户未付款。`,
    table(['结汇单', '销售订单 / 客户', '预计收款日', '未核销应收', '下一步'], pending)) : '') +
    (openFunds.length ? panel('资金待认领与分配', '先核对资金归属，未分配余额不抵减应收。',
      table(['原始记录', '往来对象', '状态', '原始金额', '未分配', '办理'], openFunds)) : '') +
    (portions.length ? panel('订单资金待归集', '每个有效份额只列一次。选择结汇单后核对金额，付款仅归集成本。',
      table(['资金来源', '销售订单 / 客户', '待归集原币', '状态', '办理或原因'], portions),
      `<span class="count">${portions.length} 笔份额</span>`) : '');
}

export function orderReceivables(session, saleId) {
  const balances = session.getOrderReceivableBalances(saleId);
  if (!balances.length) return '';
  const rows = balances.map((row) => `<tr><th scope="row">${e(row.currency)}</th>
    ${['receivableAmount', 'receivedAmount', 'outstandingAmount', 'uncollectedAmount'].map((key) =>
      `<td class="number">${money(row[key], row.currency)}</td>`).join('')}</tr>`);
  const details = balances.map((row) => {
    const sources = [
      ...row.receivables.map((item) => recordLink('receivables', item.id, item.number)),
      ...row.receipts.map((item) => sourceLink(session, item) + (item.unclaimed ? '（待认领，未计入）' : '')),
    ].join('、');
    return `<details class="task-targets"><summary>${e(row.currency)} 结汇单与待核销水单</summary>${sources}</details>`;
  }).join('');
  return panel('原币应收与到账', '只列本单。未核销不等于客户未付款，有到账待核销时请先核对水单。',
    table(['币种', '确认应收', '已核销', '未核销应收', '已到账待核销'], rows) +
    `<div class="panel-body">${details}</div>`);
}
