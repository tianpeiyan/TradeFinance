import { roles, saleStatuses } from './demo-session.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
export const e = escapeHtml;
export const text = (value) => e(value || '—');
const currencyFormats = new Map();
export function money(amount, currency = 'CNY') {
  if (!currencyFormats.has(currency)) currencyFormats.set(currency, new Intl.NumberFormat('zh-CN', { style: 'currency', currency }));
  return currencyFormats.get(currency).format(amount);
}
export const dateTime = (value) => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false })
  .format(new Date(value));
export const orderLink = (sale) => `<a class="record-link" href="#/sales/${sale.id}">${e(sale.number)}</a>`;
export const badge = (status) => `<span class="badge ${status}">${saleStatuses[status]}</span>`;
const selected = (value, current) => value === current ? ' selected' : '';
export const action = (title, name, id, style = 'secondary') =>
  `<button class="button ${style}" type="button" data-action="${name}"${id ? ` data-id="${id}"` : ''}>${title}</button>`;

export function requiredLabel(label, required = true) {
  return `<span><span class="field-name">${label}</span><span class="required-marker" aria-hidden="true"${required ? '' : ' hidden'}></span></span>`;
}

export function filterActions() {
  return `<button type="submit" class="button secondary">查询</button>${action('清除筛选', 'clear-filters', null, 'quiet')}`;
}

export const filterResults = (content) => `<div data-filter-results>${content}</div>`;

export function rejectionNotice(doc) {
  return doc.status === 'rejected' && doc.rejectionReason
    ? `<div class="rejection-note"><strong>上次驳回原因</strong><p>${e(doc.rejectionReason)}</p></div>` : '';
}

export function options(entries, current) {
  return entries.map(([value, title]) =>
    `<option value="${e(value)}"${selected(value, current)}>${e(title)}</option>`).join('');
}

export function heading(title, description, trailing = '') {
  return `<header class="page-heading">
    <div><h1>${e(title)}</h1>${description ? '<p>'+e(description)+'</p>' : ''}</div>${trailing}
  </header>`;
}

export function panel(title, subtitle, content, trailing = '') {
  return `<section class="panel">
    <header class="panel-heading"><div><h2>${title}</h2>${subtitle ? '<p>'+subtitle+'</p>' : ''}</div>${trailing}</header>
    ${content}
  </section>`;
}

export function table(headers, rows, emptyTitle, emptyDescription) {
  if (!rows.length) {
    return `<div class="empty" data-result-count="0"><strong>${emptyTitle ?? '暂无记录'}</strong>${emptyDescription ? `<p>${emptyDescription}</p>` : ''}</div>`;
  }

  const cells = rows[0].match(/<(?:td|th)\b[^>]*>/g) ?? [];
  return `<div class="table-wrap" data-result-count="${rows.length}"><table>
    <thead><tr>${headers.map((header, index) => `<th scope="col"${cells[index]?.includes('class="number"') ? ' class="number"' : ''}>${header}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody>
  </table></div>`;
}

export function metric(label, value, description, testId, style = '', legacyId) {
  return `<div class="metric ${style}"><span class="metric-label">${label}</span>
    <strong class="number"${testId ? ` data-testid="${testId}"` : ''}>${legacyId ? `<span data-testid="${legacyId}">${value}</span>` : value}</strong>${description ? '<small>'+description+'</small>' : ''}</div>`;
}

export function matches(query, ...fields) {
  if (!query) return true;
  const needle = query.toLocaleLowerCase();
  return fields.some((value) => String(value ?? '').toLocaleLowerCase().includes(needle));
}

export function dataList(items) {
  return `<dl class="details">${items.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

export function contractAttachments(doc, record) {
  const attachments = (record ?? doc).attachments;
  if (!attachments.length) return '<p class="muted">暂无附件。</p>';
  return `<ul class="attachments">${attachments.map((file, index) => `
    <li><button type="button" class="file-link" data-action="download" data-id="${e(doc.id)}" data-index="${index}"${record ? ` data-record="${e(record.id)}"` : ''}>${e(file.name || '附件')}</button>
    <small>${new Intl.NumberFormat('zh-CN').format(file.size)} 字节</small></li>`).join('')}</ul>`;
}

export function history(sale) {
  if (!sale.history.length) return '<p class="muted">尚未提交审批。</p>';
  return `<ol class="history">${sale.history.map((entry) => `
    <li>${badge(entry.status)} <strong>${roles[entry.role]}</strong> <time datetime="${e(entry.date)}">${dateTime(entry.date)}</time>
      ${entry.reason ? `<p>驳回原因：${e(entry.reason)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

export function approvalForm(doc, purchaseBlock = '') {
  return `<form data-form="review-document" data-id="${doc.id}">
    ${purchaseBlock ? `<p class="approval-note" id="purchase-approval-block">${e(purchaseBlock)}。可先处理销售审批，或说明理由后提前采购。</p>` : ''}
    <div data-rejection hidden>
      <div class="field"><label for="rejection-reason">${requiredLabel('驳回原因')}</label>
        <textarea id="rejection-reason" name="reason" rows="3" maxlength="500"></textarea></div>
    </div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">
      ${action('取消', 'close-dialog', null, 'quiet')}
      <span data-decision>${action('驳回', 'show-rejection', null, 'danger')}
        ${purchaseBlock ? action('提前采购', 'open-early-purchase', doc.id, 'secondary') : ''}
        <button class="button primary" type="submit" name="intent" value="approve"${purchaseBlock ? ' disabled aria-describedby="purchase-approval-block"' : ''}>通过</button></span>
      <button class="button danger solid" data-confirm-rejection hidden type="submit" name="intent" value="reject">确认驳回</button>
    </div>
  </form>`;
}
