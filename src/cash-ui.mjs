import { readTarget } from './receivable-targets.mjs';
import { changePayee, methodField, payeeFields, recipientFields } from './payee-ui.mjs';
import { incomeIdentityFields, showIncomeConflicts } from './income-identity-ui.mjs';
import { singleReceipt, simpleAllocation, initSimple, refreshSimple, setSplit } from './simple-receipt.mjs';
import { currencies, today } from './demo-session.mjs';
import { setFieldRequired } from './form-validation.mjs';
import { cashForm, cashFormError, centsInput, fileField, inputField, reasonField, selectField, syncCashParty, thirdPartyField } from './cash-fields.mjs';
import { fundingBasis, fundLink, native, sourceLink } from './cash-views.mjs';
import { fundLabel } from './cash-values.mjs';
import {
  captureFunding, fundingActions, fundingErrorField, fundingInput, fundingSection, initializeFunding, refreshFunding, restoreFunding,
} from './combined-funding-ui.mjs';
import { readDraftFields } from './ui-drafts.mjs';
import { paymentIdentityFields, paymentReviewInput, showPaymentConflicts } from './payment-identity-ui.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { paymentLineOptions, paymentPreview, previewPaymentLines, setPaymentLines } from './payment-line-ui.mjs';
import { e, options, table } from './view-components.mjs';

const grid = (html) => `<div class="form-grid">${html}</div>`;
const choose = (prompt, list) => [['', prompt], ...list];
const salesOptions = (sales) => choose('请选择销售订单', sales.map((sale) => [sale.id, sale.number]));
const partyOptions = (parties, label) => choose(label, parties.map((party) => [party.id, party.name]));
const formatInput = (data) => ({ ...Object.fromEntries(data), attachments: data.getAll('attachments').filter((file) => file.name) });

function currencyFields(currency = 'CNY', rate = 1) {
  return selectField('币种', 'currency', currencies.map((code) => [code, code]), currency, true, 'data-currency') +
    inputField('人民币汇率', 'rate', rate, 'type="number" inputmode="decimal" min="0.000001" step="0.000001"' + (currency === 'CNY' ? ' readonly' : ''), true);
}

const sourceId = ({ sale, receivable, purchase }) => receivable?.id ?? purchase?.id ?? sale?.id ?? '';
const sourceReturn = ({ sale, receivable, purchase }) => receivable ? ['receivables/' + receivable.id, 'receivable-collections']
  : purchase ? ['purchasing/' + purchase.id, 'purchase-payment-progress'] : sale ? ['sales/' + sale.id, 'cash-order-funds'] : [];
const sourceFields = (source) => {
  const [page, focusId] = sourceReturn(source);
  return page ? `<input type="hidden" name="returnPage" value="${e(page)}"><input type="hidden" name="returnFocus" value="${e(focusId)}">` : '';
};
const originalLink = (page, id, label) => `<a class="record-link" href="#/${page}/${e(id)}" data-reopen-editor>${e(label)}</a>`;

const bankFields = (body) =>
  `<details class="d2-extra"><summary>银行信息与凭证</summary>${grid(body)}</details>`;

function receiptForm(session, parties, source) {
  const { receivable, sale } = source;
  const doc = receivable ?? sale;
  return cashForm('cash-receipt', sourceId(source), '保存收款', sourceFields(source) + grid(
    inputField('收款金额', 'amount', '', centsInput + ' autofocus', true) +
    inputField('收款日期', 'date', today(), 'type="date"', true) +
    currencyFields(doc?.currency, doc?.currency && doc.currency !== 'CNY' ? '' : 1) +
    '<div class="field-with-action">' + selectField('客户', 'customerId', partyOptions(parties, '待认领'), sale?.customerId) +
    '<button type="button" class="button quiet" data-action="new-receipt-customer">新建客户</button></div>' +
    inputField('收款单号', 'number', '', 'maxlength="80"', true) +
    inputField('付款人名称', 'payerName', '', 'maxlength="120"', true, 'data-unknown-party') +
    reasonField('未确认原因', '', true, 'data-unknown-party'),
  ) + singleReceipt(session, source) + fundingSection('receipt', source) +
    bankFields(incomeIdentityFields() + thirdPartyField() + fileField('银行回单')));
}

function receiptAllocationForm(session, record) {
  const sales = session.listSales().filter((sale) => !record.customerId || sale.customerId === record.customerId);
  if (!sales.length) return '<p class="muted">暂无可分配的销售订单。建立订单后可回到本收款单继续分配。</p><a href="#/sales">前往销售管理</a>';
  return cashForm('cash-receipt-allocation', record.id, '确认分配',
    `<p class="d2-reference">${e(fundLabel(record))} · 未分配金额 ${native(record, record.unallocatedAmount)}</p>` +
    (record.customerId ? '' : '<p class="muted">本次分配暂存为订单线索。请先认领客户，再核销收款。</p>') + grid(
      selectField('销售订单', 'saleId', salesOptions(sales), '', true, 'autofocus') +
      inputField('分配金额', 'amount', '', centsInput + ` max="${record.unallocatedAmount}"`, true),
    ));
}

function receiptClaimForm(record, parties) {
  return cashForm('cash-receipt-claim', record.id, '确认认领',
    `<p class="d2-reference">${e(fundLabel(record))} · 原汇款人 ${e(record.payerName)} · 到账 ${native(record)}</p>` + grid(
      selectField('归属客户', 'customerId', partyOptions(parties, '请选择客户'), '', true, 'autofocus') +
      reasonField('认领依据', '', false),
    ));
}

function exceptionalPaymentForm(parties, source) {
  const doc = source.purchase ?? source.sale;
  return cashForm('exceptional-payment', sourceId(source), '保存付款', sourceFields(source) + grid(
    inputField('付款金额', 'amount', '', centsInput + ' autofocus', true) +
    inputField('付款日期', 'date', today(), 'type="date"', true) +
    currencyFields(doc?.currency, doc?.currency && doc.currency !== 'CNY' ? '' : 1) +
    payeeFields(parties, {}, { purchase: source.purchase }) + methodField() +
    inputField('付款单号', 'number', '', 'maxlength="80"', true) +
    reasonField('补录说明', '', false),
  ) + fundingSection('payment', source) + bankFields(
    recipientFields() +
    inputField('付款账户', 'account', '', 'maxlength="150"') +
    inputField('银行流水号', 'bankReference', '', 'maxlength="150"') +
    inputField('手续费', 'fee', '', 'type="number" inputmode="decimal" min="0" step="0.01"') +
    fileField('付款凭证'),
  ) + paymentIdentityFields());
}

function existingFundForm(session, kind, source) {
  const { sale, purchase, receivable } = source;
  const isReceipt = kind === 'receipt';
  const page = isReceipt ? 'receipts' : 'payments';
  const records = (isReceipt ? session.listReceipts() : session.listActualPayments()).filter((doc) =>
    doc.unallocatedAmount > 0 && (isReceipt ? doc.customerId === sale.customerId && (!receivable || doc.currency === receivable.currency)
      : doc.origin === 'exceptional' && (!purchase || (!(doc.confirmedPayeeId || doc.payeeId) ||
          (doc.confirmedPayeeId || doc.payeeId) === purchase.supplierId) && doc.currency === purchase.currency)));
  const links = records.map((doc) => `<li>${fundLink(kind, doc, true)} · 未分配 ${native(doc, doc.unallocatedAmount)}</li>`).join('');
  if (!records.length) return `<p class="muted">${isReceipt ? '该客户暂无可分配收款。' : '暂无可分配付款。'}</p>
    <p><a href="#/${page}">${isReceipt ? '前往收款管理' : '前往付款管理'}</a></p>`;
  return cashForm('existing-' + kind, sourceId(source), '确认所选关联', sourceFields(source) +
    selectField(isReceipt ? '收款单' : '付款单', 'fundRecord', choiceOptions(records), '', true, 'autofocus') +
    `<details class="d2-extra"><summary>查看单据</summary><ul class="reference-links">${links}</ul></details>` +
    fundingSection(kind, source, { existing: true }));
}

function choiceOptions(records) {
  return choose('请选择一笔现有资金', records.map((doc) => [doc.id, fundLabel(doc) + ' · 未分配 ' + native(doc, doc.unallocatedAmount)]));
}

function associationForm(session, record, share) {
  const choices = Object.entries(paymentTypes);
  const knownPayee = record.payeeId || record.confirmedPayeeId;
  return cashForm('actual-payment-association', record.id, '保存关联',
    `<p class="d2-reference">${e(fundLabel(record))} · ${share ? '已分配 ' + native(share) : '未分配金额 ' + native(record, record.unallocatedAmount)}</p>
    <input type="hidden" name="shareId" value="${e(share?.id)}">
    <p data-association-scope class="muted" role="status"></p>` + grid(
      selectField('付款类型', 'type', choose('请选择付款类型', choices), share?.type, true, share ? 'disabled' : 'autofocus') +
      selectField('销售订单', 'saleId', salesOptions(session.listSales()), share?.saleId, true, share ? 'disabled' : '', 'data-association-sale') +
      (knownPayee ? '' : selectField('核实往来单位', 'payeeId',
        partyOptions(session.listCustomers(), '暂不补充往来单位'), '')) +
      selectField('采购合同', 'purchaseId', [], share?.purchaseId, false, '', 'data-association-purchase') +
      (share ? '' : inputField('分配金额', 'amount', '', centsInput + ` max="${record.unallocatedAmount}"`, true)) +
      selectField('付款申请明细', 'applicationLine', [], '', false, '', 'data-association-application') +
      paymentPreview(share?.amount) +
      reasonField('关联说明', '', false),
    ));
}

function setChoices(control, entries, value) {
  control.innerHTML = options(entries, value);
  if (control.hasAttribute('data-draft-reselect')) control.selectedIndex = -1;
}

function refreshAssociation(form, session) {
  const record = session.getActualPayment(form.dataset.id);
  const { type, saleId, purchaseId, applicationLine, payeeId, shareId } = form.elements;
  const share = record.allocations.find(({ id }) => id === shareId.value);
  const orderRelated = Boolean(type.value && type.value !== 'indirect');
  saleId.closest('[data-association-sale]').hidden = !orderRelated;
  saleId.disabled = Boolean(share) || !orderRelated;
  setFieldRequired(saleId, type.value === 'direct');

  const payee = record.payeeId || record.confirmedPayeeId || payeeId?.value;
  const sale = orderRelated ? saleId.value : '';
  const goods = type.value === 'goods';
  const contracts = goods ? session.listPurchases().filter((doc) =>
    doc.saleId === sale && (!payee || doc.supplierId === payee) && doc.currency === record.currency) : [];
  const previousPurchase = purchaseId.value;
  const previousLine = applicationLine.value;
  setChoices(purchaseId, choose('稍后补充采购合同', contracts.map((doc) => [doc.id, doc.number])),
    share?.purchaseId || purchaseId.value);
  purchaseId.closest('[data-association-purchase]').hidden = !goods;
  purchaseId.disabled = !goods || Boolean(share?.purchaseId);
  const lines = paymentLineOptions(session, {
    payee, currency: record.currency, type: type.value, saleId: sale, contracts, purchaseId: purchaseId.value, minimum: share?.amount,
  });
  setPaymentLines(applicationLine, '稍后补充付款申请', lines);
  applicationLine.closest('[data-association-application]').classList.add('full-width');
  const notice = form.querySelector('[data-association-scope]');
  notice.textContent = (previousPurchase && !purchaseId.value) || (previousLine && !applicationLine.value)
    ? '旧采购合同或付款申请已不符合当前往来单位、订单或付款类型，请重新核对关联。'
    : '';
}

function splitChoices(session, record, share, requestedPayee) {
  const payee = record.payeeId || record.confirmedPayeeId || requestedPayee;
  const purchases = share.type === 'goods' ? session.listPurchases().filter((doc) =>
    doc.saleId === share.saleId && (share.saleId || doc.id === share.purchaseId) && (!payee || doc.supplierId === payee) && doc.currency === record.currency) : [];
  return {
    lines: paymentLineOptions(session, {
      payee, currency: record.currency, type: share.type, saleId: share.saleId, contracts: purchases, release: share,
    }),
    purchases: choose('按申请明细或沿用原采购', purchases.map((doc) => [doc.id, doc.number])),
  };
}

function splitRow(share, choices) {
  return `<div data-split-row data-draft-row class="form-grid">
    <label class="full-width">付款申请明细<select name="applicationLine"><option value="">暂不关联申请</option>${choices.lines}</select></label>
    ${share.type === 'goods' ? `<label>采购合同<select name="purchaseId">${options(choices.purchases, '')}</select></label>` : ''}
    ${inputField('分配金额', 'amount', '', centsInput + ` max="${share.amount}"`, true)}
    <div><button type="button" class="button quiet" data-action="remove-payment-split-row">移除分配</button></div>
    ${paymentPreview()}
  </div>`;
}

function splitPaymentForm(session, record, share) {
  const collected = share.collections.filter((entry) => entry.status === 'active');
  if (collected.length) {
    return `<p class="d2-reference">请先在结汇单撤销付款关联，再拆分。</p><ul>${collected.map((entry) => {
      const receivable = session.getReceivable(entry.receivableId);
      return `<li><a href="#/receivables/${e(receivable.id)}">${e(receivable.number)}</a></li>`;
    }).join('')}</ul>`;
  }
  const choices = splitChoices(session, record, share);
  const knownPayee = record.payeeId || record.confirmedPayeeId;
  return cashForm('split-payment-allocation', record.id, '确认拆分', `
    <p class="d2-reference">${e(fundLabel(record))} · 分配金额 ${native(share)}。拆分后合计须与原金额一致。</p>
    <input type="hidden" name="shareId" value="${e(share.id)}">
    ${knownPayee ? '' : selectField('核实往来单位', 'payeeId', partyOptions(session.listCustomers(), '暂不补充往来单位'), '')}
    <div data-split-rows>${splitRow(share, choices)}${splitRow(share, choices)}</div>
    <button type="button" class="button secondary" data-action="add-payment-split-row">添加分配</button>
    ${reasonField('拆分依据', '', false)}`);
}

function collectionForm(session, receivable, candidates, balance, kind) {
  const receipt = kind === 'receipt';
  const label = receipt ? '核销金额' : '关联金额';
  const rows = candidates.map((item) => `<tr data-fund="${e(item.fundAllocationId)}" data-line="${e(item.receivableLineId)}" data-draft-row>
    <th scope="row">${sourceLink(session, item, true)}
      ${receivable.saleId ? '' : '<small class="cash-cell-note">' + e(session.getSale(item.saleId).number) +
        ' · 未核销 ' + native(receivable, session.getReceivableFinancials(receivable.id, item.receivableLineId).outstandingAmount) + '</small>'}
      <small class="cash-cell-note">${item.kind === 'receipt' ? '客户收款' : paymentTypes[item.type] + ' · ' + fundingBasis(session, item)}</small></th>
    <td>${native(item, item.availableAmount)}${item.guidance ? `<small class="cash-cell-note">${e(item.guidance)}</small>` : ''}</td>
    <td><label class="check-label"><input type="checkbox" name="selection" value="${e(item.fundAllocationId)}"${item.eligible ? '' : ' disabled'}>选择该款项</label></td>
    <td>${inputField(label, 'amount', item.recommendedAmount || '', centsInput + ` max="${item.availableAmount}" readonly`)}</td></tr>`);
  if (!rows.length) return `<p class="muted">${receipt ? '暂无待核销收款。' : '暂无可关联付款。'}</p>`;
  const remaining = receipt ? ' · 未核销金额 ' + native(balance, balance.outstandingAmount) : '';
  const grid = table(['单据号', receipt ? '可核销金额' : '可关联金额', '选择', label], rows);
  return cashForm('cash-collections', receivable.id, receipt ? '确认核销' : '确认关联',
    `<p class="d2-reference">结汇单号 ${e(receivable.number)}${remaining}</p>
    <input type="hidden" name="kind" value="${kind}">${grid}`);
}

function reversalForm(id, label, sourceId, description) {
  return cashForm(label, id, '确认撤销', `<p class="d2-reference">${description}。原始资金仍按实际日期保留。</p>
    <input type="hidden" name="sourceId" value="${e(sourceId)}">${reasonField('撤销原因')}`);
}

export function createCashUi(session, { openDialog, finish }) {
  const customers = () => session.listCustomers().filter((party) => party.type === 'customer');

  function context(dataset, type) {
    const receivable = type === 'receivable' ? session.getReceivable(dataset.id) : null;
    const purchase = type === 'purchase' ? session.getPurchase(dataset.id) : null;
    const line = receivable?.lines.find(row => row.id === dataset.line);
    const saleId = line?.saleId ?? receivable?.saleId ?? purchase?.saleId ?? dataset?.id;
    return { sale: saleId ? session.getSale(saleId) : null, receivable, purchase,
      outstanding: receivable ? session.getReceivableFinancials(receivable.id, line?.id).outstandingAmount : null };
  }

  function editFunding(title, html) {
    openDialog(title, html, {
      initialize(form) {
        if (!form) return;
        const party = form.elements.customerId ?? form.elements.payeeId;
        if (party) change(party);
        if (form.querySelector('[data-simple]')) initSimple(form,session,change);
        else initializeFunding(form, session);
      },
      captureDraft(form) {
        return { ...captureFunding(form), split:form.querySelector('[data-simple]')?.disabled,
          manual:form.elements.writeOff?.dataset.manual, reselect:form.querySelector('[data-reselect-notice]')?.hidden===false };
      },
      onDraftField(field) {
        if (['customerId', 'payeeId'].includes(field.name)) change(field);
      },
      restoreDraft(form, draft, fill) {
        const notice = form.querySelector('[data-reselect-notice]');
        if (notice) notice.hidden = !draft.reselect;
        if (draft.split === false) {
          if (draft.manual) form.elements.writeOff.dataset.manual='true';
          refreshSimple(form,session);
        } else {
          setSplit(form,true);
          restoreFunding(form, draft, fill, session);
        }
      },
    });
  }

  function openReceipt(dataset = {}, type) {
    if (session.role !== 'owner') return;
    const source = context(dataset, type);
    if (source.receivable && source.receivable.status !== 'confirmed') return;
    editFunding('登记收款', receiptForm(session, customers(), source));
  }

  function openPayment(dataset = {}, type) {
    if (session.role !== 'owner') return;
    const source = context(dataset, type);
    editFunding('登记付款', exceptionalPaymentForm(session.listCustomers(), source));
  }

  function openExisting(dataset, type, kind) {
    if (session.role !== 'owner') return;
    const source = context(dataset, type);
    if (source.receivable && source.receivable.status !== 'confirmed') return;
    editFunding(kind === 'receipt' ? '关联已有收款' : '关联已有付款', existingFundForm(session, kind, source));
  }

  function completeFund(form, message, route, section) {
    const page = form.elements.returnPage?.value;
    finish(message, page || route, page ? undefined : section, page ? { focusId: form.elements.returnFocus.value } : {});
  }

  function showFundingError(form, error) {
    cashFormError(form, error.message, fundingErrorField(form, error));
    const existingId = error.existingReceiptId || error.existingPaymentId;
    if (!existingId) return;
    const page = error.existingReceiptId ? 'receipts' : 'payments';
    const review = form.querySelector('[data-existing-fund-link]') ?? document.createElement('p');
    review.dataset.existingFundLink = '';
    review.innerHTML = originalLink(page, existingId, '查看原单据');
    form.querySelector('.dialog-actions').before(review);
  }

  function associate(id, shareId) {
    const record = session.getActualPayment(id);
    openDialog(shareId ? '补充付款手续' : '补充关联', associationForm(session, record,
      record.allocations.find((item) => item.id === shareId)), {
      initialize: (form) => refreshAssociation(form, session),
      onDraftField: change,
    });
  }

  function change(control) {
    const form = control.form;
    if (['customerId', 'payeeId'].includes(control.name) &&
      ['cash-receipt', 'exceptional-payment'].includes(form?.dataset.form)) {
      if (control.name === 'payeeId') changePayee(control, session);
      else syncCashParty(control);
    }
    if (form?.dataset.form === 'actual-payment-association' && ['type', 'saleId', 'payeeId', 'purchaseId'].includes(control.name)) {
      refreshAssociation(form, session);
    }
    if (form?.dataset.form === 'split-payment-allocation' && control.name === 'payeeId') {
      const record = session.getActualPayment(form.dataset.id);
      const share = record.allocations.find((item) => item.id === form.elements.shareId.value);
      const choices = splitChoices(session, record, share, control.value);
      for (const row of form.querySelectorAll('[data-split-row]')) {
        const application = row.querySelector('[name="applicationLine"]');
        const purchase = row.querySelector('[name="purchaseId"]');
        setPaymentLines(application, '暂不关联申请', choices.lines);
        if (purchase) setChoices(purchase, choices.purchases, purchase.value);
      }
    }
    if (form?.dataset.form === 'cash-collections' && control.name === 'selection') {
      const amount = control.closest('tr').querySelector('[name="amount"]');
      amount.readOnly = !control.checked;
      setFieldRequired(amount, control.checked);
    }
    if (['actual-payment-association', 'split-payment-allocation'].includes(form?.dataset.form)) previewPaymentLines(form, control);
    if (form) refreshFunding(form, control, session);
  }

  return {
    change,
    input(control) {
      if (control.form && (control.name === 'amount' || control.hasAttribute('data-funding-field'))) {
        refreshFunding(control.form, control, session);
        if (control.name === 'amount') previewPaymentLines(control.form);
      }
    },
    actions: {
      ...fundingActions(session),
      'confirm-no-target'(button) { button.closest('[data-reselect-notice]').hidden=true; },
      'new-cash-receipt': () => openReceipt(),
      'receipt-from-sale': ({ dataset }) => openReceipt(dataset, 'sale'),
      'receipt-from-receivable': ({ dataset }) => openReceipt(dataset, 'receivable'),
      'existing-receipt-from-sale': ({ dataset }) => openExisting(dataset, 'sale', 'receipt'),
      'existing-receipt-from-receivable': ({ dataset }) => openExisting(dataset, 'receivable', 'receipt'),
      'claim-cash-receipt'({ dataset }) {
        openDialog('认领客户', receiptClaimForm(session.getReceipt(dataset.id),
          session.listCustomers().filter((party) => party.type === 'customer')));
      },
      'allocate-cash-receipt': ({ dataset }) => openDialog('关联订单', receiptAllocationForm(session, session.getReceipt(dataset.id))),
      'new-exceptional-payment': () => openPayment(),
      'exceptional-payment-from-sale': ({ dataset }) => openPayment(dataset, 'sale'),
      'exceptional-payment-from-purchase': ({ dataset }) => openPayment(dataset, 'purchase'),
      'existing-payment-from-sale': ({ dataset }) => openExisting(dataset, 'sale', 'payment'),
      'existing-payment-from-purchase': ({ dataset }) => openExisting(dataset, 'purchase', 'payment'),
      'existing-payment-from-receivable': ({ dataset }) => openExisting(dataset, 'receivable', 'payment'),
      'allocate-actual-payment': ({ dataset }) => associate(dataset.id),
      'link-actual-payment': ({ dataset }) => associate(dataset.source, dataset.id),
      'split-actual-payment'({ dataset }) {
        const record = session.getActualPayment(dataset.source);
        const share = record.allocations.find((item) => item.id === dataset.id && item.status === 'active');
        if (share) openDialog('拆分付款', splitPaymentForm(session, record, share), {
          captureDraft: (form) => [...form.querySelectorAll('[data-split-row]')].map(readDraftFields),
          restoreDraft(form, rows, fill) {
            const choices = splitChoices(session, record, share, form.elements.payeeId?.value);
            const list = form.querySelector('[data-split-rows]');
            list.innerHTML = rows.map(() => splitRow(share, choices)).join('');
            [...list.children].forEach((row, i) => fill(row, rows[i]));
            previewPaymentLines(form);
          },
        });
      },
      'add-payment-split-row'(button) {
        const form = button.form;
        const record = session.getActualPayment(form.dataset.id);
        const share = record.allocations.find((item) => item.id === form.elements.shareId.value);
        const list = form.querySelector('[data-split-rows]');
        list.insertAdjacentHTML('beforeend', splitRow(share, splitChoices(session, record, share, form.elements.payeeId?.value)));
        list.lastElementChild.querySelector('select').focus();
      },
      'remove-payment-split-row'(button) {
        const form = button.form;
        if (form.querySelectorAll('[data-split-row]').length <= 1) return;
        button.closest('[data-split-row]').remove();
        previewPaymentLines(form);
        form.querySelector('[data-action="add-payment-split-row"]').focus();
      },
      'review-cash-collections'({ dataset }) {
        const candidates = session.getCollectionCandidates(dataset.id, dataset.line);
        const kind = dataset.kind ?? candidates.find((item) => item.fundAllocationId === dataset.share)?.kind;
        if (!['receipt', 'payment'].includes(kind)) return;
        const offered = candidates.filter((item) => item.kind === kind && (!dataset.share || item.fundAllocationId === dataset.share));
        openDialog(kind === 'receipt' ? '核销收款' : '关联结汇单', collectionForm(session, session.getReceivable(dataset.id),
          offered, session.getReceivableFinancials(dataset.id, dataset.line), kind), {
          draftScope: () => kind,
          captureDraft: (form) => new Map([...form.querySelectorAll('[name="selection"]:checked')]
            .map((control) => [control.value, readDraftFields(control.closest('tr'))])),
          restoreDraft(form, selected, fill, warn) {
            for (const row of form.querySelectorAll('[data-fund]')) {
              const draft = selected.get(row.dataset.fund);
              if (!draft || row.querySelector('[name="selection"]').disabled) continue;
              fill(row, draft, change);
              selected.delete(row.dataset.fund);
            }
            if (selected.size) warn('部分款项已不可用，请重新选择。');
          },
        });
      },
      'reverse-receipt-share'({ dataset }) {
        openDialog('撤销订单分配', reversalForm(dataset.id, 'cash-undo-allocation', dataset.source, '撤销后恢复收款单未分配余额'));
      },
      'reverse-cash-collection'({ dataset }) {
        const link = session.getCollection(dataset.id);
        const receipt = link.kind === 'receipt';
        openDialog(receipt ? '撤销核销' : '撤销关联', reversalForm(link.id, 'cash-undo-collection', link.receivableId,
          receipt ? '撤销后恢复结汇单未核销金额' : '撤销后解除付款与结汇单的关联'));
      },
      'cash-movements'() {
        const movements = document.getElementById('cash-movements');
        movements.focus();
        movements.scrollIntoView({ block: 'start' });
      },
    },
    forms: {
      'cash-receipt'(form, data) {
        if (!form.querySelector('[data-reselect-notice]').hidden) {
          cashFormError(form,'请重新核对原关联，或确认仅登记到账。');
          return;
        }
        const simple = !form.querySelector('[data-simple]').disabled;
        const allocations = simple ? simpleAllocation(form) : fundingInput(form);
        let id;
        try {
          id = session.createReceipt({ ...formatInput(data), allocations });
        } catch (error) {
          if (showIncomeConflicts(form, error)) return;
          showFundingError(form, error);
          return;
        }
        const collected = allocations.some((row) => row.collections.length);
        completeFund(form, collected ? '收款已保存并核销。' : allocations.length ? '收款已保存并关联订单。'
          : '收款已保存。', 'receipts/' + id, 'receipts');
      },
      'cash-receipt-allocation'({ dataset }, data) {
        session.allocateReceipt(dataset.id, Object.fromEntries(data));
        finish('收款单已分配至销售订单。', 'receipts/' + dataset.id);
      },
      'cash-receipt-claim'({ dataset }, data) {
        session.claimReceipt(dataset.id, Object.fromEntries(data));
        finish('已确认收款单归属客户。', 'receipts/' + dataset.id);
      },
      'exceptional-payment'(form, data) {
        const allocations = fundingInput(form);
        let id;
        try {
          id = session.recordExceptionalPayment({ ...formatInput(data), ...paymentReviewInput(form, data), allocations });
        } catch (error) {
          if (showPaymentConflicts(form, error)) return;
          showFundingError(form, error);
          return;
        }
        completeFund(form, allocations.length ? '付款及分配已保存。' : '付款已保存。', 'payments/' + id, 'payments');
      },
      'existing-receipt'(form, data) {
        const receiptId = data.get('fundRecord');
        const [allocation] = fundingInput(form);
        if (!allocation) return;
        try {
          session.allocateReceipt(receiptId, allocation);
        } catch (error) {
          showFundingError(form, error);
          return;
        }
        completeFund(form, '已关联收款单。', 'receipts/' + receiptId, 'receipts');
      },
      'existing-payment'(form, data) {
        const paymentId = data.get('fundRecord');
        const [allocation] = fundingInput(form);
        if (!allocation) return;
        try {
          const trace = form.querySelector('[data-funding-editor]').dataset.receivableId;
          if (trace) session.allocatePaymentToReceivable(paymentId, allocation, readTarget(trace));
          else session.allocateExceptionalPayment(paymentId, allocation);
        } catch (error) {
          showFundingError(form, error);
          return;
        }
        completeFund(form, '已关联付款单。', 'payments/' + paymentId, 'payments');
      },
      'actual-payment-association'({ dataset }, data) {
        const input = Object.fromEntries(data);
        const [applicationId, lineId] = input.applicationLine?.split('/') ?? [];
        const links = { ...input, applicationId, lineId };
        if (input.shareId) session.linkPaymentAllocation(input.shareId, links);
        else session.allocateExceptionalPayment(dataset.id, links);
        finish('付款关联已更新。', 'payments/' + dataset.id);
      },
      'split-payment-allocation'(form, data) {
        const portions = [...form.querySelectorAll('[data-split-row]')].map((row) => {
          const [applicationId, lineId] = row.querySelector('[name="applicationLine"]').value.split('/');
          const purchaseId = row.querySelector('[name="purchaseId"]')?.value || undefined;
          return { amount: row.querySelector('[name="amount"]').value, applicationId, lineId, purchaseId, payeeId: data.get('payeeId') };
        });
        try {
          session.splitPaymentAllocation(data.get('shareId'), { portions, reason: data.get('reason') });
        } catch (error) {
          if (!error.paymentMismatch) throw error;
          const { index, field } = error.paymentMismatch;
          const row = form.querySelectorAll('[data-split-row]')[index];
          const target = row.querySelector('[name="' + field + '"]') ?? row.querySelector('[name="applicationLine"]');
          cashFormError(form, error.message, target);
          return;
        }
        finish('付款已拆分。', 'payments/' + form.dataset.id);
      },
      'cash-collections'(form, data) {
        const selected = [...form.querySelectorAll('[name="selection"]:checked')].map((control) => ({
          fundAllocationId: control.value, receivableId: form.dataset.id, receivableLineId: control.closest('tr').dataset.line,
          amount: control.closest('tr').querySelector('[name="amount"]').value,
        }));
        if (!selected.length) {
          cashFormError(form, '请勾选至少一笔款项。', form.querySelector('[name="selection"]:enabled'));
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
        finish(data.get('kind') === 'receipt' ? '收款已核销。' : '付款已关联结汇单。', 'receivables/' + form.dataset.id);
      },
      'cash-undo-allocation'({ dataset }, data) {
        session.reverseReceiptAllocation(dataset.id, { reason: data.get('reason') });
        finish('已撤销订单分配，原始到账已保留。', 'receipts/' + data.get('sourceId'));
      },
      'cash-undo-collection'({ dataset }, data) {
        session.reverseCollection(dataset.id, { reason: data.get('reason') });
        finish('已撤销。', 'receivables/' + data.get('sourceId'));
      },
    },
  };
}
