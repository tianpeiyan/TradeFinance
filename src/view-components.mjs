import { roles, saleStatuses } from './demo-session.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
export const e = escapeHtml;
export const text = (value) => e(value || '—');
export const money = (amount, currency = 'CNY') => new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(amount);
const time = (value) => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false })
  .format(new Date(value));
export const orderLink = (sale) => `<a class="record-link" href="#/sales/${sale.id}">${e(sale.number)}</a>`;
export const badge = (status) => `<span class="badge ${status}">${saleStatuses[status]}</span>`;
const selected = (value, current) => value === current ? ' selected' : '';
export const action = (title, name, id, style = 'secondary') =>
  `<button class="button ${style}" type="button" data-action="${name}"${id ? ` data-id="${id}"` : ''}>${title}</button>`;

export function options(entries, current) {
  return entries.map(([value, title]) =>
    `<option value="${e(value)}"${selected(value, current)}>${e(title)}</option>`).join('');
}

export function heading(title, description, trailing = '') {
  return `<header class="page-heading">
    <div><h1>${e(title)}</h1><p>${e(description)}</p></div>${trailing}
  </header>`;
}

export function panel(title, subtitle, content, trailing = '') {
  return `<section class="panel">
    <header class="panel-heading"><div><h2>${title}</h2><p>${subtitle}</p></div>${trailing}</header>
    ${content}
  </section>`;
}

export function table(headers, rows, emptyTitle, emptyDescription) {
  if (!rows.length) {
    return `<div class="empty"><span class="empty-icon" aria-hidden="true">▤</span>
      <p><strong>${emptyTitle}</strong></p><p>${emptyDescription}</p></div>`;
  }

  return `<div class="table-wrap"><table>
    <thead><tr>${headers.map((header) => `<th scope="col">${header}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody>
  </table></div>`;
}

export function metric(label, value, description, testId, style = '') {
  return `<div class="metric ${style}"><span class="metric-label">${label}</span>
    <strong class="number"${testId ? ` data-testid="${testId}"` : ''}>${value}</strong><small>${description}</small></div>`;
}

export function matches(query, ...fields) {
  return fields.some((value) => value.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
}

export function dataList(items) {
  return `<dl class="details">${items.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

export function contractAttachments(doc, record) {
  const attachments = (record ?? doc).attachments;
  if (!attachments.length) return '<p class="muted">暂无附件。</p>';
  return `<ul class="attachments">${attachments.map((file, index) => `
    <li><button type="button" class="file-link" data-action="download" data-id="${e(doc.id)}" data-index="${index}"${record ? ` data-record="${e(record.id)}"` : ''}>${e(file.name)}</button>
    <small>${new Intl.NumberFormat('zh-CN').format(file.size)} 字节</small></li>`).join('')}</ul>`;
}

export function history(sale) {
  if (!sale.history.length) return '<p class="muted">尚未提交审批。</p>';
  return `<ol class="history">${sale.history.map((entry) => `
    <li>${badge(entry.status)} <strong>${roles[entry.role]}</strong> <time datetime="${e(entry.date)}">${time(entry.date)}</time>
      ${entry.reason ? `<p>驳回原因：${e(entry.reason)}</p>` : ''}
    </li>`).join('')}</ol>`;
}

export function approvalForm(doc) {
  return `<form data-form="review-document" data-id="${doc.id}">
    <div data-rejection hidden>
      <label>驳回原因<textarea name="reason" rows="3" maxlength="500"></textarea></label>
    </div>
    <p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions">
      ${action('取消', 'close-dialog', null, 'quiet')}
      <span data-decision>${action('驳回', 'show-rejection', null, 'danger')}
        <button class="button primary" type="submit" name="intent" value="approve">通过</button></span>
      <button class="button danger solid" data-confirm-rejection hidden type="submit" name="intent" value="reject">确认驳回</button>
    </div>
  </form>`;
}
