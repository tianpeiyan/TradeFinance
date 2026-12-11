import { currencies, today } from './demo-session.mjs';
import { setFieldRequired } from './form-validation.mjs';
import { cashForm, cashFormError, centsInput, fileField, inputField, reasonField, selectField } from './cash-fields.mjs';
import { native } from './cash-views.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { e, options, table } from './view-components.mjs';

const grid = (html) => `<div class="form-grid">${html}</div>`;
const choose = (prompt, list) => [['', prompt], ...list];
const salesOptions = (sales) => choose('请选择销售订单', sales.map((sale) => [sale.id, sale.number]));
const partyOptions = (parties, label) => choose(label, parties.map((party) => [party.id, party.name]));
const formatInput = (data) => ({ ...Object.fromEntries(data), attachments: data.getAll('attachments').filter((file) => file.name) });

function currencyFields() {
  return selectField('币种', 'currency', currencies.map((code) => [code, code]), 'CNY', true, 'data-currency') +
    inputField('人民币汇率', 'rate', 1, 'type="number" inputmode="decimal" min="0.000001" step="0.000001" readonly', true);
}

function receiptForm(parties) {
  return cashForm('cash-receipt', '', '保存收款', grid(
    inputField('水单编号', 'number', '', 'maxlength="80" autofocus', true) +
    selectField('客户', 'customerId', partyOptions(parties, '尚未确认客户'), '') +
    inputField('付款人名称', 'payerName', '', 'maxlength="120"', true, 'data-unknown-party') +
    reasonField('未确认原因', '', true, 'class="full-width" data-unknown-party') +
    inputField('到账金额', 'amount', '', centsInput, true) +
    inputField('实际到账日期', 'date', today(), 'type="date"', true) +
    currencyFields() + inputField('到账账户', 'account', '', 'maxlength="150"') + fileField('水单附件'),
  ));
}

function receiptAllocationForm(session, record) {
  const sales = session.listSales().filter((sale) => !record.customerId || sale.customerId === record.customerId);
  if (!sales.length) return '<p class="muted">暂无可分配的销售订单。建立订单后可回到本水单继续分配。</p>';
  return cashForm('cash-receipt-allocation', record.id, '确认分配',
    `<p class="d2-reference">${e(record.number)} · 原币未分配 ${native(record, record.unallocatedAmount)}</p>` + grid(
      selectField('销售订单', 'saleId', salesOptions(sales), '', true, 'autofocus') +
      inputField('分配金额', 'amount', '', centsInput + ` max="${record.unallocatedAmount}"`, true),
    ));
}

function exceptionalPaymentForm(parties) {
  return cashForm('exceptional-payment', '', '保存实付', grid(
    inputField('付款流水号', 'number', '', 'maxlength="80" autofocus', true) +
    selectField('收款方', 'payeeId', partyOptions(parties, '尚未确认往来对象'), '') +
    inputField('收款方名称', 'payeeName', '', 'maxlength="120"', true, 'class="full-width" data-unknown-party') +
    inputField('实付金额', 'amount', '', centsInput, true) +
    inputField('实际付款日期', 'date', today(), 'type="date"', true) +
    currencyFields() + inputField('手续费', 'fee', '', 'type="number" inputmode="decimal" min="0" step="0.01"') +
    inputField('付款账户', 'account', '', 'maxlength="150"') + reasonField('补录说明') + fileField(),
  ));
}

function associationForm(session, record, share) {
  const choices = Object.entries(paymentTypes);
  const knownPayee = record.payeeId || record.confirmedPayeeId;
  return cashForm('actual-payment-association', record.id, '保存关联',
    `<p class="d2-reference">${e(record.number || record.id)} · ${share ? '已分配 ' + native(share) : '原币待分配 ' + native(record, record.unallocatedAmount)}</p>
    <input type="hidden" name="shareId" value="${e(share?.id)}">` + grid(
      selectField('付款性质', 'type', choose('请选择付款性质', choices), share?.type, true, share ? 'disabled' : 'autofocus') +
      selectField('销售订单', 'saleId', salesOptions(session.listSales()), share?.saleId, true, share ? 'disabled' : '', 'data-association-sale') +
      (knownPayee ? '' : selectField('核实往来对象', 'payeeId',
        partyOptions(session.listCustomers(), '暂不补充往来对象'), '')) +
      selectField('采购合同', 'purchaseId', [], share?.purchaseId, false, '', 'data-association-purchase') +
      selectField('付款申请明细', 'applicationLine', [], '', false, '', 'data-association-application') +
      (share ? '' : inputField('分配金额', 'amount', '', centsInput + ` max="${record.unallocatedAmount}"`, true)) +
      reasonField('关联说明'),
    ));
}

function setChoices(control, entries, value) {
  control.innerHTML = options(entries, value);
}

function refreshAssociation(form, session) {
  const record = session.getActualPayment(form.dataset.id);
  const { type, saleId, purchaseId, applicationLine, payeeId, shareId } = form.elements;
  const share = record.allocations.find(({ id }) => id === shareId.value);
  const orderRelated = Boolean(type.value && type.value !== 'indirect');
  saleId.closest('[data-association-sale]').hidden = !orderRelated;
  saleId.disabled = Boolean(share) || !orderRelated;
  setFieldRequired(saleId, orderRelated);

  const payee = record.payeeId || record.confirmedPayeeId || payeeId?.value;
  const sale = orderRelated ? saleId.value : '';
  const goods = type.value === 'goods';
  const contracts = goods && sale && payee ? session.listPurchases().filter((doc) =>
    doc.saleId === sale && doc.supplierId === payee && doc.currency === record.currency) : [];
  setChoices(purchaseId, choose('稍后补充采购合同', contracts.map((doc) => [doc.id, doc.number])),
    share?.purchaseId || purchaseId.value);
  purchaseId.closest('[data-association-purchase]').hidden = !goods;
  purchaseId.disabled = !goods || Boolean(share?.purchaseId);
  const lines = payee && type.value ? session.listPaymentApplications().filter((doc) =>
    doc.status === 'approved' && doc.payeeId === payee && doc.currency === record.currency).flatMap((doc) => doc.lines
    .filter((line) => line.type === type.value && line.saleId === sale && line.remainingAmount > 0 &&
      (!purchaseId.value || line.purchaseId === purchaseId.value) && (!share || line.remainingAmount >= share.amount))
    .map((line) => [doc.id + '/' + line.id, doc.number + ' · ' + doc.purpose + ' · 可付 ' + native(doc, line.remainingAmount)])) : [];
  setChoices(applicationLine, choose('稍后补充付款申请', lines), applicationLine.value);
}

function collectionForm(receivable, candidates, balance) {
  const rows = candidates.map((item) => `<tr data-fund="${e(item.fundAllocationId)}">
    <th scope="row">${e(item.number)}<small class="cash-cell-note">${item.kind === 'receipt' ? '客户收款' : paymentTypes[item.type]}</small></th>
    <td>${native(item, item.availableAmount)}${item.guidance ? `<small class="cash-cell-note">${e(item.guidance)}</small>` : ''}</td>
    <td><label class="check-label"><input type="checkbox" name="selection" value="${e(item.fundAllocationId)}"${item.eligible ? '' : ' disabled'}>选择该款项</label></td>
    <td>${inputField('归集金额', 'amount', item.recommendedAmount || '', centsInput + ` max="${item.availableAmount}" readonly`)}</td></tr>`);
  if (!rows.length) return '<p class="muted">没有同订单待归集资金。可先分配客户水单或登记实际付款。</p>';
  const grid = table(['原始流水', '原币待归集', '纳入', '本次归集金额'], rows);
  return cashForm('cash-collections', receivable.id, '确认归集',
    `<p class="d2-reference">${e(receivable.number)} · 客户原币未收 ${native(balance, balance.outstandingAmount)}<br>
    请逐项勾选并核对金额。付款成本不冲减客户未收。</p>${grid}`);
}

function reversalForm(id, label, sourceId, description) {
  return cashForm(label, id, '确认撤销', `<p class="d2-reference">${description}。原始资金仍按实际日期保留。</p>
    <input type="hidden" name="sourceId" value="${e(sourceId)}">${reasonField('撤销原因')}`);
}

export function createCashUi(session, { dialog, openDialog, finish }) {
  function associate(id, shareId) {
    const record = session.getActualPayment(id);
    openDialog(shareId ? '补充付款手续' : '补充关联', associationForm(session, record,
      record.allocations.find((item) => item.id === shareId)));
    refreshAssociation(dialog.querySelector('form'), session);
  }

  function change(control) {
    const form = control.form;
    if (['customerId', 'payeeId'].includes(control.name) &&
      ['cash-receipt', 'exceptional-payment'].includes(form?.dataset.form)) {
      for (const wrapper of form.querySelectorAll('[data-unknown-party]')) {
        const hidden = Boolean(control.value);
        const field = wrapper.querySelector('input, textarea');
        wrapper.hidden = hidden;
        field.disabled = hidden;
        setFieldRequired(field, !hidden);
      }
    }
    if (form?.dataset.form === 'actual-payment-association' && ['type', 'saleId', 'payeeId', 'purchaseId'].includes(control.name)) {
      refreshAssociation(form, session);
    }
    if (form?.dataset.form === 'cash-collections' && control.name === 'selection') {
      const amount = control.closest('tr').querySelector('[name="amount"]');
      amount.readOnly = !control.checked;
      setFieldRequired(amount, control.checked);
    }
  }

  return {
    change,
    actions: {
      'new-cash-receipt'() {
        openDialog('登记收款', receiptForm(session.listCustomers().filter((party) => party.type === 'customer')));
      },
      'allocate-cash-receipt': ({ dataset }) => openDialog('分配订单', receiptAllocationForm(session, session.getReceipt(dataset.id))),
      'new-exceptional-payment': () => openDialog('补录实际付款', exceptionalPaymentForm(session.listCustomers())),
      'allocate-actual-payment': ({ dataset }) => associate(dataset.id),
      'link-actual-payment': ({ dataset }) => associate(dataset.source, dataset.id),
      'review-cash-collections'({ dataset }) {
        openDialog('核对归集', collectionForm(session.getReceivable(dataset.id),
          session.getCollectionCandidates(dataset.id), session.getReceivableFinancials(dataset.id)));
      },
      'reverse-receipt-share'({ dataset }) {
        openDialog('撤销订单分配', reversalForm(dataset.id, 'cash-undo-allocation', dataset.source, '撤销后恢复水单未分配余额'));
      },
      'reverse-cash-collection'({ dataset }) {
        const link = session.getCollection(dataset.id);
        openDialog('撤销归集', reversalForm(link.id, 'cash-undo-collection', link.receivableId, '撤销后恢复订单待归集余额'));
      },
      'cash-movements'() {
        const movements = document.getElementById('cash-movements');
        movements.focus();
        movements.scrollIntoView({ block: 'start' });
      },
    },
    forms: {
      'cash-receipt'(_form, data) {
        const id = session.createReceipt(formatInput(data));
        finish('客户到账已登记。', 'receipts/' + id, 'receipts');
      },
      'cash-receipt-allocation'({ dataset }, data) {
        session.allocateReceipt(dataset.id, Object.fromEntries(data));
        finish('水单已分配至销售订单。', 'receipts/' + dataset.id);
      },
      'exceptional-payment'(_form, data) {
        const id = session.recordExceptionalPayment(formatInput(data));
        finish('实际付款已补录，可继续核实归属。', 'payments/' + id, 'payments');
      },
      'actual-payment-association'({ dataset }, data) {
        const input = Object.fromEntries(data);
        const [applicationId, lineId] = input.applicationLine?.split('/') ?? [];
        const links = { ...input, applicationId, lineId };
        if (input.shareId) session.linkPaymentAllocation(input.shareId, links);
        else session.allocateExceptionalPayment(dataset.id, links);
        finish('实付关联已更新。', 'payments/' + dataset.id);
      },
      'cash-collections'(form, data) {
        const selected = [...form.querySelectorAll('[name="selection"]:checked')].map((control) => ({
          fundAllocationId: control.value, receivableId: form.dataset.id,
          amount: control.closest('tr').querySelector('[name="amount"]').value,
        }));
        if (!selected.length) {
          cashFormError(form, '请勾选至少一条要归集的款项。', form.querySelector('[name="selection"]:enabled'));
          return;
        }
        try {
          session.confirmCollections(selected);
        } catch (error) {
          const match = /^第 (\d+) 项：/.exec(error.message);
          const amount = match && form.querySelectorAll('[name="selection"]:checked')[Number(match[1]) - 1]
            ?.closest('tr').querySelector('[name="amount"]');
          cashFormError(form, error.message, amount);
          return;
        }
        finish('已确认 ' + data.getAll('selection').length + ' 条正式归集。', 'receivables/' + form.dataset.id);
      },
      'cash-undo-allocation'({ dataset }, data) {
        session.reverseReceiptAllocation(dataset.id, { reason: data.get('reason') });
        finish('已撤销订单分配，原始到账已保留。', 'receipts/' + data.get('sourceId'));
      },
      'cash-undo-collection'({ dataset }, data) {
        session.reverseCollection(dataset.id, { reason: data.get('reason') });
        finish('已撤销正式归集。', 'receivables/' + data.get('sourceId'));
      },
    },
  };
}
