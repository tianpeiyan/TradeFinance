import { action, e, money, options, requiredLabel } from './view-components.mjs';

export function readSources(form) {
  return [...form.querySelectorAll('[data-source-line]')].map(row => {
    const value = name => row.querySelector('[name="' + name + '"]')?.value;
    const mode = value('mode');
    return {
      ...(row.dataset.id && { id: row.dataset.id }), saleId: value('saleId'), mode,
      ...(mode === 'quantity' ? { itemId: value('itemId'), quantity: value('quantity') } : { amount: value('amount') }),
    };
  });
}

function choice(label, name, entries, value, disabled) {
  return `<label>${requiredLabel(label)}<select aria-label="${label}" name="${name}" required${disabled ? ' disabled' : ''}>
    ${options(entries, value)}</select></label>`;
}

export function sourceRows(context, lines, doc, fixedSale) {

  const sales = [...context.sales.values()];
  const anchor = context.sales.get(lines[0].saleId);
  return lines.map((line, index) => {
    const sale = context.sales.get(line.saleId);
    const allowed = sales.filter(item => !index || !anchor || (anchor.customerId === item.customerId && anchor.currency === item.currency));
    const progress = sale && context.progress(sale.id, doc?.id);
    const item = sale?.items.find(item => item.id === line.itemId);
    const itemProgress = progress?.items.find(row => row.id === line.itemId);
    const modes = [['amount', '按合同金额'], ...(sale?.items.length ? [['quantity', '按商品数量']] : [])]
      .filter(([mode]) => !progress?.mode || mode === progress.mode);
    const byItem = line.mode === 'quantity' && sale;
    const locked = doc?.lockedLineIds.includes(line.id);
    const fixed = locked || doc?.orderLocked || (!index && fixedSale);
    const remaining = progress?.remainingAmount;
    const hint = !sale ? '' : progress.requiresReview ? '历史出运待核对，请先检查原单。' :
      `合同 ${money(sale.amount, sale.currency)} · 已出 ${money(progress.shippedAmount, sale.currency)} · 可用 ${money(remaining, sale.currency)}`;
    return `<div class="shipment-source" data-source-line data-draft-row data-id="${e(line.id)}" data-testid="shipment-source-row">
      <div class="form-grid">
        ${choice('销售订单', 'saleId', [['', '请选择销售订单'], ...allowed.map(s => [s.id, s.number])], line.saleId, fixed)}
        ${choice('登记方式', 'mode', modes, line.mode, locked)}
        ${byItem ? choice('商品明细', 'itemId', [['', '请选择商品'], ...sale.items.map((it, i) =>
          [it.id, (i + 1) + '. ' + it.name + ' · ' + it.quantity + ' / ' + money(it.amount, sale.currency)])], line.itemId, locked) : ''}
        <label>${requiredLabel(byItem ? '本次出运数量' : '出运金额')}
          <input name="${byItem ? 'quantity' : 'amount'}" type="number" inputmode="decimal" required
            value="${e(byItem ? line.quantity : line.amount)}" min="${byItem ? '0.000001' : '0.01'}"
            step="${byItem ? '0.000001' : '0.01'}"${locked ? ' disabled' : ''}></label>
        <div class="shipment-allowance">${hint}
          ${item ? `<br>约定 ${item.quantity} · 已出 ${itemProgress.shippedQuantity} · 可用 ${itemProgress.remainingQuantity}` : ''}
          ${sale?.itemTotalMismatch ? '<br>明细合计与合同不同，请核对登记方式。' : ''}
          <strong data-line-value></strong>
        </div>
      </div>
      ${!locked && lines.length > 1 && !(fixedSale && !index) ? action('移除', 'remove-shipment-source', null, 'quiet') : ''}
    </div>`;
  }).join('');
}

export function previewSources(form, session) {
  const total = form.querySelector('[data-batch-total]');
  const amounts = form.querySelectorAll('[data-line-value]');
  amounts.forEach(el => { el.textContent = ''; });
  total.textContent = '';
  const lines = readSources(form);
  if (lines.some(line => !line.saleId || !(line.quantity || line.amount) || (line.mode === 'quantity' && !line.itemId))) return;
  const currency = form.elements.currency.value;
  try {
    const result = session.previewShipmentLines(lines, currency, form.dataset.id);
    result.lines.forEach((line, i) => {
      if (line.mode === 'quantity') amounts[i].textContent = '本行货值 ' + money(line.amount, currency);
    });
    total.textContent = '本次合计 ' + money(result.amount, currency);
  } catch (error) {
    total.textContent = error.message;
  }
}
