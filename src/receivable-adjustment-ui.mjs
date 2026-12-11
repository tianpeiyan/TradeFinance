import { cashForm, cashFormError, fileField, inputField, reasonField } from './cash-fields.mjs';
import { clean } from './money.mjs';
import { roles } from './demo-session.mjs';
import { dataList, dateTime, e, money, table } from './view-components.mjs';

const formName = 'append-receivable-adjustment';
const newOperationId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
  byte.toString(16).padStart(2, '0')).join('');

export function confirmedAdjustmentHistory(doc, owner) {
  const history = doc.postConfirmationAdjustments;
  const reversed = new Set(history.map((entry) => entry.reversesAdjustmentId));
  const rows = history.map((entry) => {
    const attachments = entry.attachments.map((file, index) =>
      `<li><button class="file-link" type="button" data-action="download-receivable-adjustment" data-id="${e(doc.id)}"
        data-adjustment="${e(entry.id)}" data-index="${index}">${e(file.name || '附件')}</button></li>`);
    const correction = owner && !reversed.has(entry.id)
      ? `<button class="button quiet" type="button" data-action="open-receivable-adjustment" data-id="${e(doc.id)}"
        data-adjustment="${e(entry.id)}">反向更正</button>`
      : '—';
    return `<tr><th scope="row">${e(entry.id)}</th><td class="number">${entry.amount > 0 ? '+' : ''}${money(entry.amount, doc.currency)}</td>
      <td>${e(entry.reason)}</td><td>${roles[entry.role]} · ${dateTime(entry.date)}</td>
      <td>${entry.reversesAdjustmentId ? e(entry.reversesAdjustmentId) : '—'}</td>
      <td>${attachments.length ? '<ul class="attachments">' + attachments.join('') + '</ul>' : '—'}</td><td>${correction}</td></tr>`;
  });
  return table(['调整记录', '调整金额', '依据', '经办人与时间', '反向更正对象', '凭证', '操作'], rows,
    '暂无确认后应收调整', '已确认金额为当前有效应收。');
}

function adjustmentForm(doc, previous, draft) {
  const subtitle = previous
    ? `<p class="d2-reference full-width">反向更正 ${e(previous.id)} · 原调整 ${money(previous.amount, doc.currency)}</p>`
    : `<p class="d2-reference full-width">调整币种 ${e(doc.currency)} · 确认汇率 ${e(doc.rate)}</p>`;
  const hidden = `<input type="hidden" name="expectedVersion" value="${doc.version}">
    <input type="hidden" name="operationId" value="${e(draft.operationId)}">
    <input type="hidden" name="reversesAdjustmentId" value="${e(previous?.id)}">`;
  return cashForm(formName, doc.id, '确认调整', `<div class="form-grid">${subtitle}${hidden}
    ${inputField('调整金额', 'amount', draft.amount, 'type="number" step="0.01" inputmode="decimal"' + (previous ? ' readonly' : ' autofocus'), true)}
    ${reasonField('调整原因', draft.reason)}
    ${fileField('调整凭证')}
    <div class="d2-reference full-width" data-adjustment-preview aria-live="polite"></div>
  </div>`);
}

function inputFor(form) {
  const { amount, reason, operationId, expectedVersion, reversesAdjustmentId, attachments } = form.elements;
  return {
    amount: amount.value, reason: reason.value, operationId: operationId.value, expectedVersion: Number(expectedVersion.value),
    reversesAdjustmentId: reversesAdjustmentId.value, attachments: [...attachments.files],
  };
}

export function createReceivableAdjustmentUi(session, { dialog, openDialog, finish, downloadFile }) {
  const drafts = new Map();

  function renderPreview(form) {
    const preview = form.querySelector('[data-adjustment-preview]');
    const input = inputFor(form);
    if (drafts.has(form.dataset.id)) drafts.set(form.dataset.id, input);
    if (!clean(input.amount)) {
      preview.textContent = '输入调整金额可预览有效应收及未收余额。';
      return;
    }
    try {
      const view = session.previewReceivableAdjustment(form.dataset.id, input);
      const display = (amount) => money(amount, view.currency);
      const blocked = view.outstandingAmount < 0;
      preview.innerHTML = dataList([
        ['原确认应收', display(view.originalAmount)], ['当前有效应收', display(view.currentAmount)],
        ['调整后应收', display(view.effectiveAmount)], ['已核销', display(view.receivedAmount)],
        ['调整后未收', blocked ? '—' : display(view.outstandingAmount)],
      ]);
      if (blocked) {
        drafts.set(form.dataset.id, input);
        preview.insertAdjacentHTML('beforeend', `<p class="risk" role="alert" tabindex="-1" data-adjustment-blocked>调整后应收
          ${display(view.effectiveAmount)} 低于已核销 ${display(view.receivedAmount)}，须先处理超出的 ${display(-view.outstandingAmount)}。</p>
          <p>请先撤销相关归集，完成应收调整后重新核销。
            <a class="record-link" href="#/receivables/${e(form.dataset.id)}" data-focus-id="receivable-collections">查看相关核销</a></p>`);
      }
    } catch (error) {
      preview.textContent = error.message;
    }
  }

  function openAdjustment({ id, adjustment: target }) {
    const doc = session.getReceivable(id);
    if (session.role !== 'owner' || doc.status !== 'confirmed') return;
    const previous = doc.postConfirmationAdjustments.find(({ id }) => id === target);
    if (target && (!previous || doc.postConfirmationAdjustments.some((entry) => entry.reversesAdjustmentId === target))) return;
    const pending = drafts.get(id);
    const draft = pending?.reversesAdjustmentId === (target ?? '') ? pending : {
      operationId: newOperationId(), amount: previous ? -previous.amount : '', reason: '', attachments: [],
    };
    openDialog(previous ? '反向更正应收' : '调整应收', adjustmentForm(doc, previous, draft));
    const form = dialog.querySelector(`[data-form="${formName}"]`);
    if (draft.attachments.length) {
      const files = new DataTransfer();
      for (const file of draft.attachments) files.items.add(file);
      form.elements.attachments.files = files.files;
    }
    renderPreview(form);
  }

  function input(target) {
    const form = target.form;
    if (form?.dataset.form !== formName) return;
    if (target.name === 'amount') renderPreview(form);
    else if (drafts.has(form.dataset.id)) drafts.set(form.dataset.id, inputFor(form));
  }

  return {
    reset() { drafts.clear(); },
    input,
    change: input,
    actions: {
      'open-receivable-adjustment': (button) => openAdjustment(button.dataset),
      'download-receivable-adjustment'(button) {
        const { id, adjustment, index } = button.dataset;
        const doc = session.getReceivable(id);
        const entry = doc.postConfirmationAdjustments.find((record) => record.id === adjustment);
        downloadFile(entry?.attachments[Number(index)]);
      },
    },
    forms: {
      [formName](form) {
        const id = form.dataset.id;
        const input = inputFor(form);
        try {
          session.appendReceivableAdjustment(id, input);
        } catch (error) {
          drafts.set(id, input);
          renderPreview(form);
          const blocked = form.querySelector('[data-adjustment-blocked]');
          if (blocked) blocked.focus();
          else cashFormError(form, error.message);
          return;
        }
        drafts.delete(id);
        finish('应收调整已登记。', 'receivables/' + id);
      },
    },
  };
}
