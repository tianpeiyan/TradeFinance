import { confirmedTargets, readTarget, targetValue } from './receivable-targets.mjs';
import { inputField, selectField } from './cash-fields.mjs';
import { action, money } from './view-components.mjs';
import { optionalCents } from './receipt-suggestions.mjs';
import { toAmount } from './money.mjs';

export function singleReceipt(s, { sale, receivable }) {
  const orders = s.listSales().filter((x) => x.status === 'approved');
  const docs = confirmedTargets(s).filter((d) => d.outstandingAmount > 0 && orders.some((order) => order.id === d.saleId));
  return `<fieldset class="single-receipt" data-simple>
    <div class="form-grid">
      ${selectField('销售订单', 'order', [['', '不指定订单'], ...orders.map((d) => [d.id, d.number])], sale?.id)}
      ${inputField('搜索结汇单', 'searchDoc', '', 'type="search" placeholder="结汇单号或订单号"')}
      <div class="full-width">${selectField(
        '结汇单',
        'due',
        [
          ['', '暂不核销'],
          ...docs.map((d) => [
            d.value,
            d.number +
              ' · ' +
              s.getSale(d.saleId).number +
              ' · 未核销 ' +
              money(d.outstandingAmount, d.currency),
          ]),
        ],
        receivable && targetValue(receivable, receivable.lines.find(row => row.saleId === sale?.id)?.id),
      )}</div>
    </div>
    <p class="d2-reference" role="status" data-simple-summary></p>
    <div data-simple-adjust hidden>
      <details><summary>调整核销金额或指定预收</summary>
        ${inputField('本次核销金额', 'writeOff', '', 'type="number" min="0" step="0.01"')}
        <label class="check-label"><input type="checkbox" name="advance">余额明确归本订单预收</label>
      </details>
    </div>
    ${action('关联更多订单或结汇单', 'split-receipt', null, 'quiet')}
  </fieldset>
  <p class="approval-note" data-reselect-notice hidden>原关联已失效或与当前客户、币种不符。请重新选择，或确认仅登记到账。
    ${action('确认仅登记到账', 'confirm-no-target', null, 'quiet')}</p>`;
}
export function simpleAllocation(form) {
  const { order, due, amount, writeOff, advance } = form.elements;
  if (!order.value) return [];
  const assigned = due.value && !advance.checked ? writeOff.value : amount.value;
  if (!Number(assigned)) return [];
  return [
    {
      saleId: order.value,
      amount: assigned,
      collections: due.value && Number(writeOff.value) ? [{ ...readTarget(due.value), amount: writeOff.value }] : [],
    },
  ];
}
export function refreshSimple(form, s, target) {
  const box = form.querySelector('[data-simple]');
  if (!box || box.disabled) return;
  const { order, due, amount, writeOff, advance, currency, customerId, rate, searchDoc } = form.elements;
  const notice = form.querySelector('[data-reselect-notice]');
  const reset = () => {
    writeOff.value = '';
    delete writeOff.dataset.manual;
    advance.checked = false;
  };
  const clearTarget = () => {
    for (const field of [order, due]) {
      field.value = '';
      delete field.dataset.draftReselect;
    }
    reset();
    notice.hidden = false;
  };
  // A draft's due can close while another receipt is being entered. A stale
  // selection must not turn into a full order advance on switching to split.
  if (!target && (order.hasAttribute('data-draft-reselect') || due.hasAttribute('data-draft-reselect'))) {
    clearTarget();
  }
  if (target === searchDoc) {
    for (const option of order.options)
      option.hidden = Boolean(
        option.value &&
          !option.selected &&
          !option.textContent.toLowerCase().includes(searchDoc.value.trim().toLowerCase()),
      );
    for (const option of due.options)
      option.hidden = Boolean(
        option.value &&
          !option.selected &&
          !option.textContent.toLowerCase().includes(searchDoc.value.trim().toLowerCase()),
      );
  }
  if (target === order || target === due) {
    for (const option of [...order.options, ...due.options]) option.hidden = false;
    searchDoc.value = '';
    reset();
    if (target === order) due.value = '';
    const doc = due.value ? s.getReceivable(readTarget(due.value).receivableId) : null;
    if (doc) order.value = doc.saleId || doc.lines.find(row => row.id === readTarget(due.value).receivableLineId).saleId;
    if (order.value) {
      const sale = s.getSale(order.value);
      customerId.value = sale.customerId;
      const chosen = doc ?? sale;
      if (currency.value !== chosen.currency) {
        currency.value = chosen.currency;
        rate.readOnly = currency.value === 'CNY';
        rate.value = rate.readOnly ? '1' : '';
      }
      notice.hidden = true;
    }
  }
  if ((target === customerId || target === currency) && order.value) {
    const sale = s.getSale(order.value);
    if (
      sale.customerId !== customerId.value ||
      (due.value ? s.getReceivable(readTarget(due.value).receivableId) : sale).currency !== currency.value
    ) {
      clearTarget();
    }
  }
  if (target === writeOff) writeOff.dataset.manual = 'true';
  const ar = due.value && s.getReceivableFinancials(...due.value.split('/'));
  form.querySelector('[data-simple-adjust]').hidden = !ar;
  writeOff.required = false;
  writeOff.disabled = false;
  if (!ar) writeOff.removeAttribute('max');
  const display = (c) => money(toAmount(c), currency.value);
  const summary = form.querySelector('[data-simple-summary]');
  try {
    const total = optionalCents(amount.value);
    summary.hidden = !total && !ar;
    if (!total) {
      summary.textContent = ar ? '未核销金额 ' + display(optionalCents(ar.outstandingAmount)) : '';
      if (!writeOff.dataset.manual) writeOff.value = '';
      return;
    }
    if (ar) {
      const limit = optionalCents(ar.outstandingAmount);
      const max = limit < total ? limit : total;
      if (!writeOff.dataset.manual) writeOff.value = toAmount(max);
      writeOff.max = toAmount(max);
      const value = optionalCents(writeOff.value);
      const rest = total - value;
      summary.textContent =
        value > max
          ? '核销金额超限，请调整。'
          : '保存时核销 ' +
            display(value) +
            ' · 未核销金额 ' +
            display(limit - value) +
            (rest > 0n ? (advance.checked ? ' · 订单预收 ' : ' · 客户待分配 ') + display(rest) : '');
    } else
      summary.textContent = order.value
        ? '本次 ' + display(total) + ' 归本订单，暂不核销。'
        : '本次仅登记到账，保留为待分配余额。';
  } catch {
    summary.hidden = false;
    summary.textContent = '请核对金额。';
  }
}
export function setSplit(form, split) {
  const single = form.querySelector('[data-simple]');
  if (!single) return;
  const editor = form.querySelector('[data-funding-editor]');
  single.hidden = single.disabled = split;
  editor.hidden = !split;
  editor.querySelector('[data-funding-fields]').disabled = !split;
}

export function initSimple(form, session, change) {
  if (!form.querySelector('[data-simple]')) return;
  setSplit(form, false);
  refreshSimple(form, session);
  form.addEventListener('input', ({ target }) => {
    refreshSimple(form, session, target);
    if (['due', 'order'].includes(target.name)) change(form.elements.customerId);
  });
}
