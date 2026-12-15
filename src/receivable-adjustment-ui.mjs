import { cashForm, cashFormError, fileField, inputField, reasonField, selectField } from './cash-fields.mjs';
import { clean } from './money.mjs';
import { roles } from './demo-session.mjs';
import { dataList, dateTime, e, money, table } from './view-components.mjs';

const formName = 'append-receivable-adjustment';
const newOperationId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
  byte.toString(16).padStart(2, '0')).join('');

function adjustmentNumber(doc, id) {
  const index = doc.postConfirmationAdjustments.findIndex((row) => row.id === id);
  return index < 0 ? '—' : '第 ' + (index + 1) + ' 笔';
}

export function confirmedAdjustmentHistory(doc, owner, context) {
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
    return `<tr><th scope="row">${adjustmentNumber(doc, entry.id)}</th><td class="number">${entry.amount > 0 ? '+' : ''}${money(entry.amount, doc.currency)}</td>
      <td>${doc.saleId ? '' : e(context.sales.get(doc.lines.find(line => line.id === entry.receivableLineId).saleId)?.number) + ' · '}${e(entry.reason)}</td><td>${roles[entry.role]} · ${dateTime(entry.date)}</td>
      <td>${adjustmentNumber(doc, entry.reversesAdjustmentId)}</td>
      <td>${attachments.length ? '<ul class="attachments">' + attachments.join('') + '</ul>' : '—'}</td><td>${correction}</td></tr>`;
  });
  return table(['调整记录', '调整金额', '依据', '经办人与时间', '反向更正对象', '凭证', '操作'], rows,
    '暂无确认后应收调整', '');
}

function adjustmentForm(doc, previous, session) {
  const target = doc.saleId ? '' : previous ?
    `<input type="hidden" name="receivableLineId" value="${e(previous.receivableLineId)}">
      <b>${e(session.getSale(doc.lines.find(line => line.id === previous.receivableLineId).saleId).number)}</b>` :
    selectField('销售订单', 'receivableLineId', [['', '请选择调整订单'], ...doc.lines.map(line =>
      [line.id, session.getSale(line.saleId).number + ' · ' + money(line.amount, doc.currency)])], '', true);
  const subtitle = previous
    ? `<p class="d2-reference full-width">反向更正 ${adjustmentNumber(doc, previous.id)} · 原调整 ${money(previous.amount, doc.currency)}</p>`
    : `<p class="d2-reference full-width">币种 ${e(doc.currency)} · 确认汇率 ${e(doc.rate)}</p>`;
  const hidden = `<input type="hidden" name="expectedVersion" value="${doc.version}">
    <input type="hidden" name="operationId" value="${newOperationId()}">
    <input type="hidden" name="reversesAdjustmentId" value="${e(previous?.id)}">`;
  return cashForm(formName, doc.id, '确认调整', `<div class="form-grid">${subtitle}${hidden}${target}
    ${inputField('调整金额', 'amount', previous ? -previous.amount : '', 'type="number" step="0.01" inputmode="decimal"' + (previous ? ' readonly' : ' autofocus'), true)}
    ${reasonField('调整原因')}
    ${fileField('调整凭证')}
    <div class="d2-reference full-width" data-adjustment-preview aria-live="polite"></div>
  </div>`);
}

function inputFor(form) {
  const { amount, reason, operationId, expectedVersion, reversesAdjustmentId, attachments } = form.elements;
  return {
    receivableLineId: form.elements.receivableLineId?.value, amount: amount.value, reason: reason.value, operationId: operationId.value, expectedVersion: Number(expectedVersion.value),
    reversesAdjustmentId: reversesAdjustmentId.value, attachments: [...attachments.files],
  };
}

export function createReceivableAdjustmentUi(session, { openDialog, finish, downloadFile }) {
  function renderPreview(form) {
    const preview = form.querySelector('[data-adjustment-preview]');
    const input = inputFor(form);
    if (!clean(input.amount)) {
      preview.textContent = '';
      preview.hidden = true;
      return;
    }
    preview.hidden = false;
    try {
      const view = session.previewReceivableAdjustment(form.dataset.id, input);
      const display = (amount) => money(amount, view.currency);
      const blocked = view.outstandingAmount < 0;
      preview.innerHTML = dataList([
        ['原确认应收', display(view.originalAmount)], ['应收金额', display(view.currentAmount)],
        ['调整后应收', display(view.effectiveAmount)], ['已核销金额', display(view.receivedAmount)],
        ['调整后未核销金额', blocked ? '—' : display(view.outstandingAmount)],
      ]);
      if (blocked) {
        preview.insertAdjacentHTML('beforeend', `<p class="risk" role="alert" tabindex="-1" data-adjustment-blocked>调整后应收
          ${display(view.effectiveAmount)} 低于已核销 ${display(view.receivedAmount)}，须先处理超出的 ${display(-view.outstandingAmount)}。</p>
          <p>请先撤销相关核销，完成应收调整后重新核销。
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
    openDialog(previous ? '反向更正应收' : '调整应收', adjustmentForm(doc, previous, session), {
      initialize: renderPreview, restoreDraft: renderPreview,
    });
  }

  function input(target) {
    const form = target.form;
    if (form?.dataset.form !== formName) return;
    if (['amount', 'receivableLineId'].includes(target.name)) renderPreview(form);
  }

  return {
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
          renderPreview(form);
          const blocked = form.querySelector('[data-adjustment-blocked]');
          if (blocked) blocked.focus();
          else cashFormError(form, error.message);
          return;
        }
        finish('应收调整已登记。', 'receivables/' + id);
      },
    },
  };
}
