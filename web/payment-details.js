import { pair, states } from './sale-details.js';
import { fixed } from './sale-editor.js';
import { button, escape, required, table } from './ui.js';

export const paymentStates = { ...states, due: '已批待付', closed: '余款已关闭' };
export const methods = { bank: '银行转账', cash: '现金', other: '其他' };
export const natures = { goods: '货款', direct: '直接费用', indirect: '间接费用' };
export const titles = {
  detail: '付款申请详情', add: '新建付款申请', edit: '编辑申请', delete: '删除草稿',
  submit: '提交审批', withdraw: '撤回申请', approve: '审批', close: '换户重审', void: '误录作废',
};
const actions = { submit: '申请', withdraw: '撤回', reject: '驳回', approve: '批准' };
const when = date => new Date(date).toLocaleString('zh-CN', { hour12: false });
const money = (row, value) => value == null ? '—' : row.currency + ' ' + value;
const payee = row => [row.payee_name, row.payee_code].filter(Boolean).join(' · ') || '—';
const destination = line => [line.purchase_number, line.sale_number].filter(Boolean).join(' / ') ||
  (line.nature === 'indirect' ? '公司' : '暂未关联销售');
const available = (row, op) => row.operations[op] === '';
const canReview = row => available(row, 'approve') || available(row, 'reject');
const operate = (row, op, style) => (op === 'approve' ? canReview(row) : available(row, op)) ?
  button(titles[op], op + '-payment', style, row.id) : '';
const subject = row => `<strong>${escape(row.number)}</strong> · ${escape(payee(row))}`;

export function accountLabel(account) {
  if (!account) return '未指定账户';
  return [account.account_type === 'personal' ? '个人' : '对公', account.holder, account.bank_name,
    '尾号 ' + account.last_four, account.temporary ? '手填' : '', account.disabled ? '已停用' : ''].filter(Boolean).join(' · ');
}

function badge(row) {
  let state = states[row.status];
  if (row.closed_at) state = paymentStates.closed;
  else if (row.status === 'approved' && row.due != null) state += fixed(row.due) > 0n ? '，待付款' : '，已付清';
  const style = row.status === 'pending' ? 'pending' : row.status === 'approved' && !row.closed_at ? 'active' : 'off';
  return `<span class="badge ${style}">${state}</span>`;
}

function controls(row, view) {
  const list = [];
  if (view !== 'detail') list.push(operateDetail(row));
  if (view === 'pending') list.push(operate(row, 'approve', 'primary'));
  if (view === 'detail' || !view) {
    if (row.application_files) list.push(button('申请附件', 'files-payment', 'secondary', row.id));
    list.push(operate(row, 'submit', 'primary'), operate(row, 'withdraw'), operate(row, 'edit'), operate(row, 'delete', 'danger'));
    if (view === 'detail') list.push(operate(row, 'close'), operate(row, 'void', 'danger'));
    for (const op of ['submit', 'delete', 'close', 'void']) {
      if (row.operations[op]) list.push(`<small class="muted">${escape(row.operations[op])}</small>`);
    }
  }
  return `<div class="row-actions sale-actions" data-payment-revision="${row.revision}"
    data-files="${encodeURIComponent(row.file_context || '')}">${list.join('')}</div>`;
}

function operateDetail(row) {
  return button('查看申请', 'detail-payment', 'secondary', row.id);
}

function balances(row, line = row) {
  if (row.status !== 'approved' || line.due == null) return '';
  return `<span>已付 ${escape(money(row, line.paid))}</span> · <span>待付 ${escape(money(row, line.due))}</span>` +
    (row.closed_at ? ` · <span>已关闭 ${escape(money(row, line.closed))}</span>` : '');
}

function summary(data) {
  if (data.due_cny == null) return '';
  return `<span>已批待付<b>人民币 ${escape(data.due_cny)} 元</b></span>
    <span>申请已付<b>人民币 ${escape(data.paid_cny)} 元</b></span>`;
}

export function paymentList(data, view) {
  const caption = view === 'pending' ? '付款审批' : view === 'due' ? '已批待付' : '付款申请';
  const remaining = view === 'due' && data.due_cny != null ?
    `<span class="payment-totals">${summary(data)}</span>` : '';
  const heading = view ? `<h3 class="inbox-title sale-section">${caption} · ${data.count} 笔${remaining}</h3>` : '';
  const totals = view ? '' : `<div class="facts payment-totals">
    <span>共 ${data.count} 笔</span>${summary(data)}
    ${data.company_expense_cny == null ? '' : `<span>公司实付（全部流水，含手续费）<b>人民币 ${escape(data.company_expense_cny)} 元</b></span>`}</div>`;
  return heading + totals + table(caption, ['申请号', '收款方 / 用途', '来源单据', '申请金额', '状态', '操作'],
    data.rows.map(row => `<tr><th scope="row">${escape(row.number)}
      <small>${escape(row.applicant)} · ${escape(row.date)}</small></th>
      <td>${escape(payee(row))}<small>${escape(row.purpose)}</small></td>
      <td>${row.lines.map(line => `<div>${natures[line.nature]} · ${escape(destination(line))}</div>`).join('')}</td>
      <td>${escape(money(row, row.amount))}<small>${balances(row)}</small></td>
      <td>${badge(row)}${row.due_date ? `<small>应付日 ${escape(row.due_date)}</small>` : ''}</td>
      <td>${controls(row, view)}</td></tr>`));
}

// The server scopes both the lines and the amounts to this particular source.
export function linkedPayments(row, kind, data, access) {
  const purchase = kind === 'purchase';
  const eligible = purchase ? row.status === 'approved' && row.amount && row.supplier_id && (!row.linked || row.sale_id)
    : row.status === 'approved' || (row.status !== 'void' && access.includes('purchase.amount'));
  const add = eligible && access.includes('payment.create') ?
    button('申请付款', kind + '-payment', 'primary', row.id) : '';
  if (!data && !add) return '';
  const list = !data ? '' : data.rows.length ?
    `<div class="facts payment-totals">${summary(data)}</div>` +
    data.rows.map(item => `<article><div class="sale-section"><span>${subject(item)}</span>${badge(item)}</div>
      <p>本单申请 ${escape(money(item, item.amount))} ${balances(item)}</p>
      ${item.lines.map(line => `<p class="muted">${natures[line.nature]} · ${escape(destination(line))} ·
        ${escape(money(item, line.amount))}</p>`).join('')}${operateDetail(item)}</article>`).join('') :
    '<p class="muted">暂无可见的付款申请</p>';
  return `<section class="sale-history full-width" data-payment-revision="${row.revision}">
    <div class="sale-section"><h3>相关付款申请 · 本单份额</h3>${add}</div>${list}</section>`;
}

function info(row, reveal = false) {
  const bank = row.account ? accountLabel(row.account) : '未指定账户';
  return `<dl class="details">${pair('申请人', row.applicant)}${pair('申请日', row.date)}
    ${pair('收款方', payee(row) + (row.payee_id ? '' : '（手填）'))}${pair('计划付款方式', methods[row.method])}
    ${'account' in row ? `<div class="full-width"><dt>收款账户</dt><dd>${escape(bank)}
      ${reveal && row.can_reveal ? button('查看完整账号', 'reveal-payment', 'quiet', row.id) +
        '<span data-revealed></span>' : ''}</dd></div>` : ''}
    ${pair('用途', row.purpose)}${pair('应付日', row.due_date)}
    ${row.amount == null ? '' : pair('申请金额', money(row, row.amount)) + pair('对人民币汇率', row.rate)}
    ${row.notes ? pair('备注', row.notes) : ''}</dl>`;
}

function lines(row, links) {
  return row.lines.map(line => `<article><div class="sale-section">
      <strong>${natures[line.nature]} · ${escape(destination(line))}</strong>
      <b>${escape(money(row, line.amount))}</b></div>
    ${line.notes ? `<p>${escape(line.notes)}</p>` : ''}
    ${line.due == null || row.status !== 'approved' ? '' : `<p class="muted">${balances(row, line)}</p>`}
    ${links && line.purchase_id ? button('查看采购合同', 'related-purchase', 'secondary', line.purchase_id) : ''}
    ${links && line.sale_id ? button('查看销售订单', 'related-sale', 'secondary', line.sale_id) : ''}
  </article>`).join('');
}

function files(items, event = '') {
  if (!items?.length) return '';
  return `<div class="sale-files">${items.map(file =>
    `<button type="button" class="button quiet" data-action="original-payment"
      data-id="${file.id}" data-event="${event}">下载 · ${escape(file.name)}</button>`).join('')}</div>`;
}

function risks(items) {
  if (!items?.length) return '';
  return `<section class="sale-history full-width"><h3>重复申请核对 · 按采购原币</h3>
    ${items.map(risk => `<article class="payment-risk${risk.warning ? ' warning' : ''}">
      <div class="sale-section"><strong>${escape(risk.number)} · ${escape(risk.currency)}</strong>
        ${risk.warning ? '<b>可能重复，请核对</b>' : ''}</div>
      <dl class="details">${pair('合同额', risk.contract)}${pair('已付本金', risk.paid)}
        ${pair('其他待审', risk.pending)}${pair('其他已批待付', risk.due)}
        ${pair('本次申请', risk.current)}${pair('预计合计', risk.projected)}</dl>
      ${fixed(risk.excess) > 0n ? `<p><b>超额 ${escape(money(risk, risk.excess))}</b></p>` : ''}
      ${risk.full ? '<p>合同实付已足额，请说明补差原因。</p>' : ''}
      ${risk.others.map(other => `<p>${escape(other.number)} · ${states[other.status]} ·
        ${escape(money(risk, other.amount))}</p>`).join('')}
    </article>`).join('')}</section>`;
}

function history(row) {
  if (!row.events?.length) return '';
  return `<section class="sale-history full-width"><h3>审批记录</h3>
    ${row.events.map(event => {
    const { request, risks: items, supplement } = event.basis || {};
    return `<article><strong>第 ${event.round_no} 轮 · ${actions[event.action]} · ${escape(event.actor)}</strong>
      <p class="muted">${when(event.occurred_at)} · 单据版本 ${event.revision}</p>
      ${event.opinion ? `<p>${escape(event.opinion)}</p>` : ''}
      ${supplement ? `<p>补差原因 · ${escape(supplement)}</p>` : ''}
      ${event.files?.length ? `<p>${event.action === 'submit' ? '申请原件' : '审批附件'}</p>${files(event.files, event.id)}` : ''}
      ${request ? `<details><summary>当时的申请和核对依据</summary>${info(request)}${lines(request, false)}${risks(items)}</details>` : ''}
    </article>`;
  }).join('')}</section>`;
}

function review(row, op) {
  const approval = op === 'approve';
  const withdraw = op === 'withdraw';
  const label = withdraw ? required('撤回原因') : approval ? '审批意见（驳回必填）' : '申请说明';
  const warning = row.risks?.some(r => r.warning);
  const full = row.risks?.some(r => r.full);
  return `${withdraw ? '' : risks(row.risks)}
    <p class="rule-preview full-width">批准后待付款，审批不产生支出。合同未付与申请待付不能相加。</p>
    ${approval ? `${row.operations.approve ? `<p class="full-width impact">${escape(row.operations.approve)}</p>` : ''}
      <label class="full-width">${required('审批决定')}<select name="decision" required>
        <option value="">请选择处理结果</option>
        <option value="approve" ${available(row, 'approve') ? '' : 'disabled'}>批准</option>
        ${available(row, 'reject') ? '<option value="reject">驳回</option>' : ''}</select></label>` : ''}
    ${!withdraw && full ? `<label class="full-width">${required('补差原因')}
      <input name="supplement" required maxlength="128"></label>` : ''}
    ${!withdraw && (warning || full) ? `<label class="full-width bank-default">
      <input type="checkbox" name="confirmed" required>${required('已核对重复申请、超额及补差依据')}</label>` : ''}
    <label class="full-width">${label}<input name="opinion" maxlength="128" ${withdraw ? 'required' : ''}></label>`;
}

export function paymentDetail(row, op) {
  const viewing = op === 'detail';
  const related = (label, link) => link ? `<p>${label} · ${escape(link.number)} ${operateDetail(link)}</p>` : '';
  const decision = row.closed_at ? `<p>关闭余款 · ${escape(row.closed_by)} · ${when(row.closed_at)}
    · ${escape(row.close_reason)}</p>` : row.void_reason ? `<p>作废原因 · ${escape(row.void_reason)}</p>` : '';
  const current = `<section class="sale-history full-width">
    <div class="sale-section"><h3>${escape(row.number)}</h3>${badge(row)}</div>
    ${info(row, viewing || op === 'approve')}
    ${row.status === 'approved' && row.due != null ? `<p class="rule-preview">${balances(row)}</p>` : ''}
    <h3>付款明细</h3>${lines(row, viewing)}
    ${row.files?.length ? '<h3>申请附件</h3>' + files(row.files) : ''}
    ${decision}${viewing ? related('原申请', row.previous) + related('换户后新申请', row.next) + controls(row, 'detail') : ''}
  </section>`;
  if (viewing) return current + history(row);
  if (op === 'close') return current;
  const previous = history(row);
  return `<div class="full-width form-grid" data-payment-check>${current}
    ${previous ? `<details class="sale-history full-width">
      <summary>查看历次审批和原件</summary>${previous}</details>` : ''}
    ${review(row, op)}</div>`;
}
