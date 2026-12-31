import { depositAmount, itemSummary } from './sale-editor.js';
import { button, escape, required } from './ui.js';

export const states = { draft: '草稿', pending: '待审批', approved: '已批准', rejected: '已驳回', void: '已作废' };
export const titles = { edit: '编辑', transfer: '更改负责人', delete: '删除草稿', submit: '提交审批',
  withdraw: '撤回申请', approve: '审批', correct: '更正金额与定金', renumber: '更正订单号',
  void: '错客作废', estimate: '新增试算', detail: '订单详情' };
const labels = { submit: '申请', approve: '批准', reject: '驳回', withdraw: '撤回' };
const when = time => new Date(time).toLocaleString('zh-CN', { hour12: false });
export const pair = (name, value) => `<div><dt>${name}</dt><dd>${escape(value || '—')}</dd></div>`;
function deposit(amount, basis, value) {
  if (!basis) return '未约定';
  return basis === 'percent' ? depositAmount(amount, basis, value) + '（' + value + '%）' : value;
}

export function operation(row, action, style = 'secondary') {
  return row.operations[action] === '' ? button(titles[action], action + '-sale', style, row.id) : '';
}

export function originals(files, event, action = 'original') {
  if (!files) return '';
  return `<div class="sale-files"><strong>${event ? '本轮原件' : '合同附件'}</strong>
    ${files.map(file => `<button type="button" class="button quiet" data-action="${action}" data-id="${file.id}"
      data-event="${event || ''}">下载 · ${escape(file.name)}</button>`).join('') || ' 无'}</div>`;
}

function contract(row) {
  const money = row.amount ? `${pair('合同金额', row.currency + ' ' + row.amount)}
    ${pair('折合人民币', row.contract_cny + ' 元（汇率 ' + row.rate + '）')}
    ${pair('约定定金', row.deposit_basis ? row.currency + ' ' + row.deposit_amount +
      (row.deposit_basis === 'percent' ? '（' + row.deposit_value + '%）' : '') : '未约定')}
    ${pair('付款约定', row.payment_terms)}` : '';
  return `<dl class="details">${pair('订单号', row.number)}${pair('签约日', row.date)}
    ${row.customer_name ? pair('客户', row.customer_name) + pair('客户合同号', row.customer_contract_number) : ''}
    ${money}${pair('负责人', row.owner)}${pair('货物概述', row.description)}</dl>
    ${row.current_customer_name && row.current_customer_name !== row.customer_name ?
      `<p>当前档案名称 · ${escape(row.current_customer_name)}${['draft', 'rejected'].includes(row.status) ? '（新申请采用此名称）' : ''}</p>` : ''}
    ${row.items.length ? `<h3>商品明细</h3>${row.items.map(item => `<p>${escape(item.name)} × ${escape(item.quantity)}
      ${item.amount == null ? '' : escape(row.currency + ' ' + item.amount)}</p>`).join('')}` : ''}
    ${row.items.length && row.amount ? `<p class="rule-preview">${escape(itemSummary(row))}</p>` : ''}
    ${row.item_total_reason ? `<p>差异说明 · ${escape(row.item_total_reason)}</p>` : ''}`;
}

export function approvals(row, snapshot = contract, download = 'original') {
  if (!row.events?.length) return '';
  return `<section class="sale-history full-width"><h3>审批记录</h3>${row.events.map(e =>
    `<article><strong>第 ${e.round_no} 轮 · ${labels[e.action]} · ${escape(e.actor)}</strong>
    <p class="muted">${when(e.occurred_at)} · 单据版本 ${e.revision}</p>
    ${e.opinion ? `<p>${escape(e.opinion)}</p>` : ''}
    ${e.exception_reason ? `<p class="impact"><strong>提前采购</strong>
      ${e.sale_status ? ' · ' + escape(e.sale_number) + ' · 确认时销售状态 ' + states[e.sale_status] : ''} · ${escape(e.exception_reason)}</p>` : ''}
    ${e.action === 'submit' ? `<p>申请金额 ${escape(e.contract.currency)} ${escape(e.contract.amount)}</p>
      ${originals(e.files, e.id, download)}<details><summary>当时的合同</summary>${snapshot(e.contract, e)}</details>` : ''}</article>`
  ).join('')}</section>`;
}

export function corrections(row) {
  if (!row.corrections?.length) return '';
  return `<section class="sale-history full-width"><h3>更正与作废记录</h3>${row.corrections.map(c => {
    const change = c.action === 'purchase.void' ? '误录作废 · ' + c.old_number :
      c.action === 'sale.void' ? '错客作废 · ' + c.old_number : c.action === 'document.renumber' ?
      (row.supplier_id ? '采购合同号 ' : '订单号 ') + c.old_number + ' → ' + c.new_number :
      '合同金额 ' + row.currency + ' ' + c.old_amount + ' → ' + c.new_amount +
      '，定金 ' + deposit(c.old_amount, c.old_basis, c.old_value) + ' → ' + deposit(c.new_amount, c.new_basis, c.new_value);
    return `<article><strong>${escape(change)}</strong><p>${escape(c.reason)}</p>
      <p class="muted">${escape(c.actor)} · ${when(c.occurred_at)} · 原版本 ${escape(c.revision)}</p></article>`;
  }).join('')}</section>`;
}

function estimates(row) {
  if (!row.estimates) return '';
  const input = value => value == null ? '未填' : value;
  return `<section class="sale-history full-width"><div class="sale-section"><h3>预计毛利 · 人民币</h3>
    ${operation(row, 'estimate')}</div>
    ${row.estimates.map(e => `<article><strong>第 ${e.version_no} 版 ${e.estimate_cny == null ? '未估算' : escape(e.estimate_cny) + ' 元'}</strong>
      <p>收入 ${escape(e.revenue_cny)} − 采购 ${escape(input(e.purchase_cny))} − 直接费用 ${escape(input(e.direct_cost_cny))}</p>
      <p>${escape(e.assumption)}</p><p class="muted">${escape(e.actor)} · ${when(e.created_at)} · 单据版本 ${e.sale_revision}</p>
    </article>`).join('') || '<p class="muted">未估算</p>'}</section>`;
}

export function impact(row) {
  return `<p class="full-width impact">本单有效合同额为人民币 ${escape(row.contract_cny)} 元。
    ${row.dependencies.length ? '关联业务有' + row.dependencies.join('、') + '，不能作废。' : '未发现有效下游业务。'}
    更正保留原审批、原件及历史试算，不改变实际收付、应收和已有结算。</p>`;
}

export function detail(row, action, purchases = '') {
  const current = `<section class="full-width sale-history">
    <div class="sale-section"><h3>${states[row.status]} · 单据版本 ${row.revision}</h3></div>
    ${contract(row)}${originals(row.files)}</section>`;
  if (action === 'approve' || action === 'submit' || action === 'withdraw') {
    return current + approvals(row) + `<p class="full-width rule-preview">批准后合同生效，不自动登记收付款。</p>
      ${action === 'approve' ? `<label class="full-width">${required('审批决定')}<select name="decision" required>
        <option value="">请选择处理结果</option><option value="approve">批准</option><option value="reject">驳回</option></select></label>` : ''}
      <label class="full-width">${action === 'withdraw' ? required('撤回原因') : action === 'submit' ? '申请说明' : '审批意见（驳回必填）'}
      <input name="opinion" maxlength="128" ${action === 'withdraw' ? 'required' : ''}></label>`;
  }
  const changes = row.dependencies ? `<section class="full-width sale-history"><h3>错单处理</h3>
    ${impact(row)}<p>名称有误请到客户管理更正。选错客户不能直接改写，仅限误录且无有效下游时作废后重建。</p>
    <div class="row-actions">${operation(row, 'renumber')}${operation(row, 'correct')}
      ${row.dependencies.length ? '' : operation(row, 'void', 'danger')}</div></section>` : '';
  return current + purchases + estimates(row) + approvals(row) + changes + corrections(row);
}
