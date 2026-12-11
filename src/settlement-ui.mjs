import { today } from './demo-session.mjs';
import { cashForm, cashFormError, centsInput, fileField, inputField, selectField } from './cash-fields.mjs';
import { setFieldRequired, validateForm } from './form-validation.mjs';
import { settlementAdjustmentRow, settlementBreakdown, settlementSummary } from './settlement-views.mjs';
import { e, money } from './view-components.mjs';

const grid = (html) => `<div class="form-grid">${html}</div>`;

export function createSettlementUi(session, { openDialog, finish, downloadFile }) {
  let working;

  function extract(saleId, notify) {
    working = { preview: session.previewSettlement(saleId) };
    finish(notify, 'settlement/' + saleId);
  }

  function updatePreview(form) {
    form.querySelector('.form-error').hidden = true;
    if (!validateForm(form)) return;
    const { saleId, sourceRevision, options } = working.preview;
    if (sourceRevision !== session.getSettlementSourceRevision(saleId)) {
      cashFormError(form, '相关来源已有变化，请重新提取后再更新。');
      return;
    }
    const { taxDivisor, taxMultiplier } = form.elements;
    const includedUncollected = [...form.querySelectorAll('[data-settlement-fund]')].flatMap((row) =>
      row.querySelector('[name="include"]').checked ? [{
        fundAllocationId: row.dataset.settlementFund, amount: row.querySelector('[name="includedAmount"]').value,
        reason: row.querySelector('[name="includedReason"]').value,
      }] : []);
    const adjustmentRows = [...form.querySelectorAll('[data-settlement-adjustment]')];
    const adjustments = adjustmentRows.map((row) => {
      const position = row.dataset.settlementAdjustment;
      const files = [...row.querySelector('[type="file"]').files];
      return {
        amount: row.querySelector('[name="adjustmentAmount"]').value, reason: row.querySelector('[name="reason"]').value,
        attachments: files.length || position === '' ? files : options.adjustments[Number(position)].attachments,
      };
    });
    try {
      const preview = session.previewSettlement(saleId, {
        taxDivisor: taxDivisor.value, taxMultiplier: taxMultiplier.value, includedUncollected, adjustments,
      });
      working.preview = preview;
      adjustmentRows.forEach((row, index) => { row.dataset.settlementAdjustment = String(index); });
      document.querySelector('[data-settlement-summary]').innerHTML = settlementSummary(preview);
      document.querySelector('[data-settlement-breakdown]').innerHTML = settlementBreakdown(preview);
      return preview;
    } catch (error) {
      cashFormError(form, error.message);
    }
  }

  return {
    review(saleId) { return working?.preview.saleId === saleId ? working : {}; },
    reset() { working = undefined; },
    change(control) {
      if (control.form?.dataset.form !== 'settlement-options' || control.name !== 'include') return;
      const row = control.closest('tr');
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
        )) : '<p class="muted">请先在销售管理建立销售订单。</p>');
      },
      'refresh-settlement': ({ dataset }) => extract(dataset.id, '已重新提取当前订单来源。'),
      'new-tax-receipt'({ dataset }) {
        openDialog('登记实际退税', cashForm('new-tax-receipt', dataset.id, '保存退税',
          `<p class="d2-reference">${e(session.getSale(dataset.id).number)} · 退税按人民币实际到账登记。</p>` + grid(
            inputField('退税流水号', 'number', '', 'maxlength="80" autofocus', true) +
            inputField('到账金额', 'amount', '', centsInput, true) +
            inputField('实际到账日期', 'date', today(), 'type="date"', true) +
            inputField('备注', 'notes', '', 'maxlength="500"') + fileField('退税到账凭证'),
          )));
      },
      'review-save-settlement'(button) {
        const form = document.querySelector('[data-form="settlement-options"]');
        const preview = updatePreview(form);
        if (!preview) return;
        openDialog('保存结算', cashForm('save-settlement', button.dataset.id, '保存结算',
          `<p class="d2-reference">本次核算 ${money(preview.result)}${preview.unresolved.length ? ' · 有未结事项，保存阶段性结果' : ''}</p>` +
          grid(inputField('结算编号', 'number', '', 'maxlength="80" autofocus', true) +
            inputField('结算日期', 'date', today(), 'type="date"', true))));
      },
      'add-settlement-adjustment'(button) {
        const items = button.form.querySelector('[data-settlement-adjustments]');
        items.insertAdjacentHTML('beforeend', settlementAdjustmentRow());
        items.lastElementChild.querySelector('input').focus();
      },
      'remove-settlement-adjustment'(button) {
        const row = button.closest('[data-settlement-adjustment]');
        const focus = row.nextElementSibling?.querySelector('input') ?? button.form.querySelector('[data-action="add-settlement-adjustment"]');
        row.remove();
        focus.focus();
      },
      'download-settlement-adjustment'({ dataset }) {
        downloadFile(session.getSettlement(dataset.id).options.adjustments[Number(dataset.adjustment)]?.attachments[Number(dataset.index)]);
      },
    },
    forms: {
      'extract-settlement'(_form, data) { extract(data.get('saleId'), '已提取当前订单来源。'); },
      'settlement-options'(form) { updatePreview(form); },
      'new-tax-receipt'({ dataset }, data) {
        const id = session.recordTaxReceipt({
          ...Object.fromEntries(data), saleId: dataset.id, currency: 'CNY', rate: 1,
          attachments: data.getAll('attachments').filter((file) => file.name),
        });
        working.lastTaxId = id;
        finish('实际退税已登记。', 'settlement/' + dataset.id);
      },
      'save-settlement'({ dataset }, data) {
        const { sourceRevision, options } = working.preview;
        const id = session.saveSettlement(dataset.id, { ...options, ...Object.fromEntries(data), expectedSourceRevision: sourceRevision });
        working = undefined;
        finish('结算版本已保存。', 'settlement/' + id);
      },
    },
  };
}
