import { approvals, corrections, originals, pair, states } from './sale-details.js';
import { button, escape, newPurchase, required, table } from './ui.js';

export const titles = { detail: '采购详情', edit: '编辑采购', delete: '删除草稿', submit: '提交审批',
  withdraw: '撤回申请', approve: '审批', correct: '更正金额与定金', renumber: '更正采购号',
  void: '误录作废', bind: '补关联销售订单' };

const supplier = row => [row.supplier_name, row.supplier_code].filter(Boolean).join(' · ') || '—';
const related = row => row.sale_number ? row.sale_number + ' · ' + states[row.sale_status] :
  row.linked ? '已关联' : '暂未关联';
const money = (row, value) => value == null ? '—' : row.currency + ' ' + value;
const badge = row => `<span class="badge ${row.status === 'approved' ? 'active' : row.status === 'pending' ? 'pending' : 'off'}">${states[row.status]}</span>`;
const operation = (row, op, style) => row.operations[op] === '' ? button(titles[op], op + '-purchase', style, row.id) : '';

export const fileContext = row => encodeURIComponent(row.supplier_id + ':' + row.number);
export const subject = row => `<p class="full-width sale-subject"><strong>${escape(row.number)}</strong> · ${escape(supplier(row))}</p>`;

function actions(row, inbox) {
  const controls = [button('详情', 'detail-purchase', 'secondary', row.id)];
  if (inbox) controls.push(button('审批', 'approve-purchase', 'primary', row.id));
  else {
    if (row.contract_files) controls.push(button('合同附件', 'contract-purchase', 'secondary', row.id));
    if ('submit' in row.operations) controls.push(button('提交审批', 'submit-purchase', 'primary', row.id));
    controls.push(operation(row, 'withdraw'), operation(row, 'edit'), operation(row, 'delete', 'danger'));
    if (row.status === 'draft' && row.operations.delete) controls.push(`<small>${escape(row.operations.delete)}</small>`);
  }
  return `<div class="row-actions sale-actions" data-revision="${row.revision}" data-contract="${fileContext(row)}">${controls.join('')}</div>`;
}

function totals(data) {
  if (data.effective_cny == null) return '';
  const original = Object.entries(data.effective_by_currency).map(([key, value]) => escape(key + ' ' + value));
  return `<span>可见合同应付<b>${original.join('、') || '0.00'}</b></span>
    <span>折合人民币<b>${escape(data.effective_cny)} 元</b></span>
    <span>已付货款<b>人民币 ${escape(data.paid_cny)} 元</b></span>`;
}

export function purchaseList(data, inbox) {
  const summary = inbox ? `<h3 class="inbox-title">采购合同 · ${data.count} 笔</h3>` :
    `<div class="facts purchase-totals"><span>共 ${data.count} 笔</span>${totals(data)}</div>`;
  return summary + table(inbox ? '采购审批' : '采购合同', ['采购合同号', '供应商', '销售订单', '合同金额', '审批状态', '操作'],
    data.rows.map(row => `<tr><th scope="row">${escape(row.number)}<small>${escape(row.date)}</small></th>
      <td>${escape(supplier(row))}<small>${escape(row.description || '')}</small>
        ${row.delivery_date ? `<small>交期 ${escape(row.delivery_date)}</small>` : ''}</td>
      <td>${escape(related(row))}</td>
      <td>${escape(money(row, row.amount))}${row.unpaid_amount != null ?
        `<small>未付 ${escape(money(row, row.unpaid_amount))}</small>` : ''}</td>
      <td>${badge(row)}</td><td>${actions(row, inbox)}</td></tr>`));
}

export function linkedPurchases(sale, data, access) {
  const add = sale.status !== 'void' && newPurchase(access) ? button('新增采购', 'add-purchase', 'primary', sale.id) : '';
  if (!data && !add) return '';
  const list = !data ? '' : data.rows.length ? `<div class="facts purchase-totals">${totals(data)}</div>` +
    data.rows.map(row => `<article><strong>${escape(row.number)}</strong> ${badge(row)}
      <p>${escape(supplier(row))} · ${escape(money(row, row.amount))} · 交期 ${escape(row.delivery_date || '未填')}</p>
      ${actions(row, false)}</article>`).join('') : '<p class="muted">暂无可见的采购合同</p>';
  return `<section class="sale-history full-width"><div class="sale-section"><h3>关联采购合同</h3>${add}</div>${list}</section>`;
}

function contract(row, event) {
  const deposit = row.deposit_basis ? money(row, row.deposit_amount) +
    (row.deposit_basis === 'percent' ? '（' + row.deposit_value + '%）' : '') : '未约定';
  return `<dl class="details">${pair('采购合同号', row.number)}${pair('签约日', row.date)}
    ${pair('供应商', supplier(row))}${pair('销售订单', related(event || row))}
    ${row.amount != null ? pair('合同金额', money(row, row.amount)) +
      pair('折合人民币', row.contract_cny + ' 元（汇率 ' + row.rate + '）') + pair('约定定金', deposit) : ''}
    ${pair('交货日期', row.delivery_date)}${pair('采购内容', row.description)}
    ${row.paid_amount != null ? pair('已付货款', money(row, row.paid_amount)) + pair('合同未付', money(row, row.unpaid_amount)) : ''}
    ${row.unpaid_cny != null ? pair('合同未付折合人民币', row.unpaid_cny + ' 元') : ''}
    </dl>
    ${row.current_supplier_name && row.current_supplier_name !== row.supplier_name ?
      `<p>当前档案名称 · ${escape(row.current_supplier_name)}${['draft', 'rejected'].includes(row.status) ? '（新申请采用此名称）' : ''}</p>` : ''}
    <details><summary>交付及联系信息</summary><dl class="details">
      ${pair('交货地点', row.delivery_place)}${pair('联系人', row.contact)}${pair('邮箱', row.email)}
      ${pair('跟单员', row.coordinator)}${row.invoice_required == null ? '' : pair('需要开票', row.invoice_required ? '是' : '否')}
      ${pair('备注', row.notes)}</dl></details>`;
}

export function impact(row) {
  return `<p class="full-width impact">当前合同应付 ${escape(money(row, row.amount))}，已付货款 ${escape(money(row, row.paid_amount))}。
    ${row.dependencies.length ? '仍有' + escape(row.dependencies.join('、')) + '，不能作废。' : '未发现有效下游业务。'}
    更正保留原审批、原件和销售试算，不改变已付货款。</p>`;
}

function decision(row) {
  const { approve, early, reject } = row.operations;
  return `${approve ? `<p class="full-width impact">${escape(approve)}</p>` : ''}
    <label class="full-width">${required('审批决定')}<select name="decision" required>
      <option value="">请选择处理结果</option>
      <option value="approve" ${approve === '' ? '' : 'disabled'}>批准</option>
      ${early === '' ? '<option value="early">提前采购</option>' : ''}
      ${reject === '' ? '<option value="reject">驳回</option>' : ''}</select></label>
    ${early === '' ? `<label class="full-width" hidden>${required('提前采购原因')}
      <input name="exception_reason" disabled maxlength="128"></label>` : ''}`;
}

export function purchaseDetail(row, action, payments = '') {
  const viewing = action === 'detail';
  const current = `<section class="full-width sale-history">
    <div class="sale-section"><h3>${states[row.status]} · 单据版本 ${row.revision}</h3>
      ${viewing && row.sale_id ? button('查看销售订单', 'related-sale', 'secondary', row.sale_id) : ''}
      ${viewing ? operation(row, 'bind', 'primary') : ''}</div>
    ${contract(row)}${originals(row.files, '', 'original-purchase')}
    ${row.bound_at ? `<p class="rule-preview">补关联销售订单 · ${escape(row.bound_by)} ·
      ${new Date(row.bound_at).toLocaleString('zh-CN')} · ${escape(row.binding_reason)}</p>` : ''}</section>`;
  const history = approvals(row, contract, 'original-purchase');
  if (!viewing) return current + history +
    `<p class="full-width rule-preview">批准后计入合同应付，不登记实际付款。</p>
    ${action === 'approve' ? decision(row) : ''}
    <label class="full-width">${action === 'withdraw' ? required('撤回原因') : action === 'submit' ? '申请说明' : '审批意见（驳回必填）'}
    <input name="opinion" maxlength="128" ${action === 'withdraw' ? 'required' : ''}></label>`;
  const fixes = row.dependencies ? `<section class="sale-history full-width"><h3>错单处理</h3>${impact(row)}
    <p>已批采购不能直接更换供应商、币种或改挂其他销售。确属误录且无有效下游时，作废后另建新单。</p>
    <div class="row-actions">${operation(row, 'renumber')}${operation(row, 'correct')}
      ${row.dependencies.length ? '' : operation(row, 'void', 'danger')}</div></section>` : '';
  return current + payments + history + fixes + corrections(row);
}

export function bindingImpact(preview) {
  const amount = value => escape(money(preview, value));
  return `<strong>目标销售 · ${escape(preview.sale_number)} · ${states[preview.sale_status]}</strong>
    <p>本次归入合同应付 ${amount(preview.amount)}，折合人民币 ${escape(preview.contract_cny)} 元。
    已付货款 ${amount(preview.paid_amount)}，合同未付 ${amount(preview.unpaid_amount)}。</p>
    <p>相关申请 ${preview.request_count} 笔，申请待付 ${amount(preview.request_due)}。
    已付货款 ${preview.payment_count} 笔随采购归入目标销售，增加订单已付人民币 ${escape(preview.paid_cny)} 元。</p>
    <p>目标订单已付货款（人民币）${escape(preview.goods_before_cny)} 元 → ${escape(preview.goods_after_cny)} 元。</p>
    <p>公司支出不变，手续费不计入订单。原号、审批、原件及销售试算保留，确认后不能改挂其他订单。</p>`;
}
