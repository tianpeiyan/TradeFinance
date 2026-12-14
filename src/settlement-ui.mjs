import { incomeIdentityFields, showIncomeConflicts } from './income-identity-ui.mjs';
import { showSection } from './sections.mjs';
import { today } from './demo-session.mjs';
import { cashForm, cashFormError, centsInput, fileField, inputField, selectField } from './cash-fields.mjs';
import { setFieldRequired, validateForm } from './form-validation.mjs';
import { settlementAdjustmentRow, settlementBreakdown, settlementSummary } from './settlement-views.mjs';
import { markScrollableTables } from './table-layout.mjs';
import { playMotion } from './ui-motion.mjs';
import { e, money } from './view-components.mjs';

const grid = (html) => `<div class="form-grid">${html}</div>`;

export function createSettlementUi(session, { openDialog, finish, downloadFile }) {
  const reviews = new Map();

  function readOptions(form) {
    const { taxDivisor, taxMultiplier, refundReview } = form.elements;
    const choices = [...form.querySelectorAll('[data-settlement-fund]')].map((row) => ({
      fundAllocationId: row.dataset.settlementFund, selected: row.querySelector('[name="include"]').checked,
      amount: row.querySelector('[name="includedAmount"]').value, reason: row.querySelector('[name="includedReason"]').value,
    }));
    const adjustments = [...form.querySelectorAll('[data-settlement-adjustment]')].map((row) => ({
      amount: row.querySelector('[name="adjustmentAmount"]').value, reason: row.querySelector('[name="reason"]').value,
      attachments: [...row.querySelector('[type="file"]').files],
    }));
    return { taxDivisor: taxDivisor.value, taxMultiplier: taxMultiplier.value, refundReview: refundReview.value, choices, adjustments };
  }

  function stash() {
    const form = document.querySelector('main [data-form="settlement-options"]');
    const working = form && reviews.get(form.dataset.id);
    if (working && !form.dataset.replaced) working.draft = readOptions(form);
  }

  function extract(saleId, notify) {
    stash();
    const previous = reviews.get(saleId);
    const preview = session.previewSettlement(saleId, { refreshSources: true });
    const draft = previous?.draft;
    if (draft) draft.choices = preview.options.includedUncollected.map((item) => ({ ...item, selected: true }));
    const oldForm = document.querySelector('main [data-form=settlement-options]');
    if(oldForm?.dataset.id===saleId)oldForm.dataset.replaced='true';
    reviews.set(saleId, { preview, draft });
    finish(notify, 'settlement/' + saleId, undefined, { focusId: 'settlement-current-sources' });
  }

  function updatePreview(form) {
    form.querySelector('.form-error').hidden = true;
    if (!validateForm(form)) return;
    const working = reviews.get(form.dataset.id);
    const { saleId, sourceRevision } = working.preview;
    if (sourceRevision !== session.getSettlementSourceRevision(saleId)) {
      cashFormError(form, '订单收支已变化，请重新提取。');
      return;
    }
    const { choices, ...options } = readOptions(form);
    const includedUncollected = choices.filter(({ selected }) => selected);
    try {
      const full = includedUncollected.length === working.preview.uncollectedSources.length &&
        includedUncollected.every((row) => row.reason === '全单结算' &&
          working.preview.uncollectedSources.some((item) => item.fundAllocationId === row.fundAllocationId && Number(row.amount) === item.amount));
      const preview = session.previewSettlement(saleId, { ...options, ...(full ? {} : { includedUncollected }) });
      working.preview = preview;
      const summary = document.querySelector('[data-settlement-summary]');
      const expanded = summary.querySelector('details')?.open;
      summary.innerHTML = settlementSummary(preview, { finance: session.getOrderFinancials(saleId) });
      if(expanded) summary.querySelector('details').open=true;
      const breakdown = document.querySelector('[data-settlement-breakdown]');
      breakdown.innerHTML = settlementBreakdown(session, preview);
      showSection();
      markScrollableTables(breakdown);
      document.querySelector('[data-settlement-feedback]').textContent = '预览已更新，尚未保存结算。';
      playMotion(summary.firstElementChild, 'content');
      return preview;
    } catch (error) {
      cashFormError(form, error.message);
    }
  }

  return {
    review(saleId) { return reviews.get(saleId) ?? {}; },
    stash,
    restoreAttachments() {
      const form = document.querySelector('main [data-form="settlement-options"]');
      const working = form && reviews.get(form.dataset.id);
      if (!working) return;
      const adjustments = (working.draft ?? working.preview.options).adjustments;
      form.querySelectorAll('[name="adjustmentFiles"]').forEach((input, index) => {
        const attachments = adjustments[index]?.attachments ?? [];
        if (!attachments.some((file) => file instanceof File)) return;
        const pending = new DataTransfer();
        for (const file of attachments) if (file instanceof File) pending.items.add(file);
        input.files = pending.files;
      });
    },
    reset() { reviews.clear(); },
    change(control) {
      if (control.form?.dataset.form !== 'settlement-options') return;
      const row = control.closest('tr');
      if (control.name === 'includedAmount') {
        const reason = row.querySelector('[name="includedReason"]');
        if (control.valueAsNumber === Number(control.max)) reason.value ||= '全单结算';
        else if (reason.value === '全单结算') reason.value = '';
        return;
      }
      if (control.name !== 'include') return;
      for (const field of row.querySelectorAll('[name="includedAmount"], [name="includedReason"]')) {
        field.readOnly = !control.checked;
        setFieldRequired(field, control.checked);
      }
    },
    actions: {
      'start-settlement'() {
        const sales = session.listSales();
        openDialog('发起结算', sales.length ? cashForm('extract-settlement', '', '提取数据', selectField(
          '销售订单', 'saleId', [['', '请选择销售订单'], ...sales.map((sale) => [sale.id, sale.number])], '', true, 'autofocus',
        )) : '<p class="muted">请先在<a href="#/sales">销售管理</a>建立销售订单。</p>');
      },
      'refresh-settlement': ({ dataset }) => extract(dataset.id, '订单收支已更新。'),
      'new-tax-receipt'({ dataset }) {
        openDialog('登记实际退税', cashForm('new-tax-receipt', dataset.id, '保存退税',
          `<p class="d2-reference">${e(session.getSale(dataset.id).number)} · 人民币</p>` + grid(
            inputField('退税单号', 'number', '', 'maxlength="80"', true) +
            inputField('收款金额', 'amount', '', centsInput + ' autofocus', true) +
            inputField('收款日期', 'date', today(), 'type="date"', true) +
            inputField('备注', 'notes', '', 'maxlength="500"') +
            '<details class="full-width"><summary>银行信息与凭证</summary>' +
              grid(incomeIdentityFields() + fileField('退税到账凭证')) + '</details>',
          )));
      },
      'review-save-settlement'(button) {
        const form = document.querySelector('[data-form="settlement-options"]');
        const preview = updatePreview(form);
        if (!preview) {
          // Saving is available on every tab. Reveal the validation message
          // before focusing it, including errors inside a closed disclosure.
          const pane = form.closest('[data-pane]');
          if (pane?.hidden) {
            document.querySelector('main [role="tab"][data-view="' + pane.dataset.pane + '"]').click();
          }
          const target = form.querySelector('[aria-invalid="true"]') ?? form.querySelector('.form-error');
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'center', behavior: 'instant' });
          return;
        }
        openDialog('保存结算', cashForm('save-settlement', button.dataset.id, '保存结算',
          `<p class="d2-reference">结算结果 ${money(preview.result)}${preview.unresolved.length ? ' · 阶段结算' : ''}</p>` +
          grid(inputField('结算单号', 'number', '', 'maxlength="80" autofocus', true) +
            inputField('结算日期', 'date', today(), 'type="date" aria-describedby="record-date-note"', true) +
            '<p class="approval-note full-width" id="record-date-note">结算日期不限制收付日期。</p>')));
      },
      'add-settlement-adjustment'(button) {
        const items = button.form.querySelector('[data-settlement-adjustments]');
        items.insertAdjacentHTML('beforeend', settlementAdjustmentRow());
        items.lastElementChild.querySelector('input').focus();
        playMotion(items.lastElementChild, 'insert');
      },
      'remove-settlement-adjustment'(button) {
        const row = button.closest('[data-settlement-adjustment]');
        const focus = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector('input') ??
          button.form.querySelector('[data-action="add-settlement-adjustment"]');
        row.remove();
        focus.focus();
      },
      'download-settlement-adjustment'({ dataset }) {
        downloadFile(session.getSettlement(dataset.id).options.adjustments[Number(dataset.adjustment)]?.attachments[Number(dataset.index)]);
      },
    },
    forms: {
      'extract-settlement'(_form, data) { extract(data.get('saleId'), '已提取订单收支。'); },
      'settlement-options'(form) { updatePreview(form); },
      'new-tax-receipt'(form, data) {
        const { dataset } = form;
        const working = reviews.get(dataset.id);
        let id;
        try {
          id = session.recordTaxReceipt({
            ...Object.fromEntries(data), saleId: dataset.id, currency: 'CNY', rate: 1,
            attachments: data.getAll('attachments').filter((file) => file.name),
          });
        } catch (error) {
          if (showIncomeConflicts(form, error)) return;
          throw error;
        }
        if (working) working.lastTaxId = id;
        finish('已登记退税，请重新提取订单收支。', 'settlement/' + dataset.id);
      },
      'save-settlement'({ dataset }, data) {
        const working = reviews.get(dataset.id);
        const { sourceRevision, options } = working.preview;
        const id = session.saveSettlement(dataset.id, { ...options, ...Object.fromEntries(data), expectedSourceRevision: sourceRevision });
        reviews.delete(dataset.id);
        finish('结算版本已保存。', 'settlement/' + id);
      },
    },
  };
}
