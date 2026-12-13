import { incomeIdentityFields, incomeReviewInput, showIncomeConflicts } from './income-identity-ui.mjs';
import { singleReceipt, simpleAllocation, initSimple, refreshSimple, setSplit } from './simple-receipt.mjs';
import { currencies, today } from './demo-session.mjs';
import { setFieldRequired } from './form-validation.mjs';
import { cashForm, cashFormError, centsInput, fileField, inputField, reasonField, selectField } from './cash-fields.mjs';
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

function receiptForm(session, parties, source) {
  const { receivable, sale } = source;
  const doc = receivable ?? sale;
  return cashForm('cash-receipt', sourceId(source), '保存收款', sourceFields(source) + grid(
    inputField('到账金额', 'amount', '', centsInput + ' autofocus', true) +
    selectField('客户', 'customerId', partyOptions(parties, '尚未确认客户'), sale?.customerId) +
    inputField('付款人名称', 'payerName', '', 'maxlength="120" placeholder="可填写银行回单上的付款人"', !sale) +
    reasonField('未确认原因', '', true, 'class="full-width" data-unknown-party') +
    '<button type="button" class="button quiet" data-action="new-receipt-customer">新建客户</button>' +
    inputField('水单编号', 'number', '', 'maxlength="80"', true) +
    inputField('实际到账日期', 'date', today(), 'type="date"', true) +
    currencyFields(doc?.currency, doc?.currency && doc.currency !== 'CNY' ? '' : 1),
  ) + singleReceipt(session, source) + fundingSection('receipt', source) +
    grid(incomeIdentityFields() + fileField('水单附件')));
}

function receiptAllocationForm(session, record) {
  const sales = session.listSales().filter((sale) => !record.customerId || sale.customerId === record.customerId);
  if (!sales.length) return '<p class="muted">暂无可分配的销售订单。建立订单后可回到本水单继续分配。</p><a href="#/sales">前往销售管理</a>';
  return cashForm('cash-receipt-allocation', record.id, '确认分配',
    `<p class="d2-reference">${e(fundLabel(record))} · 原币未分配 ${native(record, record.unallocatedAmount)}</p>` +
    (record.customerId ? '' : '<p class="muted">本次分配暂存为订单线索。请先认领水单客户，再正式核销。</p>') + grid(
      selectField('销售订单', 'saleId', salesOptions(sales), '', true, 'autofocus') +
      inputField('分配金额', 'amount', '', centsInput + ` max="${record.unallocatedAmount}"`, true),
    ));
}

function receiptClaimForm(record, parties) {
  return cashForm('cash-receipt-claim', record.id, '确认认领',
    `<p class="d2-reference">${e(fundLabel(record))} · 原汇款人 ${e(record.payerName)} · 到账 ${native(record)}</p>` + grid(
      selectField('归属客户', 'customerId', partyOptions(parties, '请选择客户'), '', true, 'autofocus') +
      reasonField('认领依据'),
    ));
}

function exceptionalPaymentForm(parties, source) {
  const doc = source.purchase ?? source.sale;
  return cashForm('exceptional-payment', sourceId(source), '保存实付', sourceFields(source) + grid(
    inputField('付款流水号', 'number', '', 'maxlength="80" autofocus', true) +
    inputField('银行外部参考号', 'bankReference', '', 'maxlength="150"') +
    '<p class="muted full-width">付款流水号是内部登记编号。请按银行记录另填外部参考号，未知时可留空。</p>' +
    selectField('收款方', 'payeeId', partyOptions(parties, '尚未确认往来对象'), source.purchase?.supplierId) +
    (source.purchase ? '' : '<button type="button" class="button quiet" data-action="new-payee">新建收款方</button>') +
    inputField('收款方名称', 'payeeName', '', 'maxlength="120"', true, 'class="full-width" data-unknown-party') +
    inputField('实付金额', 'amount', '', centsInput, true) +
    inputField('实际付款日期', 'date', today(), 'type="date"', true) +
    currencyFields(doc?.currency, doc?.currency && doc.currency!=='CNY'?'':1) + inputField('手续费', 'fee', '', 'type="number" inputmode="decimal" min="0" step="0.01" placeholder="与付款同币种，公司单列"') +
    inputField('付款账户', 'account', '', 'maxlength="150"') + reasonField('补录说明') + fileField() + paymentIdentityFields(),
  ) + fundingSection('payment', source));
}

function existingFundForm(session, kind, source) {
  const { sale, purchase, receivable } = source;
  const isReceipt = kind === 'receipt';
  const page = isReceipt ? 'receipts' : 'payments';
  const records = (isReceipt ? session.listReceipts() : session.listActualPayments()).filter((doc) =>
    doc.unallocatedAmount > 0 && (isReceipt ? doc.customerId === sale.customerId && (!receivable || doc.currency === receivable.currency)
      : doc.origin === 'exceptional' && (!purchase || (doc.confirmedPayeeId || doc.payeeId) === purchase.supplierId && doc.currency === purchase.currency)));
  const links = records.map((doc) => `<li>${fundLink(kind, doc, true)} · 未分配 ${native(doc, doc.unallocatedAmount)}</li>`).join('');
  if (!records.length) return `<p class="muted">${isReceipt ? '暂无同客户可分配水单。未知客户水单可先在收款管理认领；已分配本订单的款项可从结汇详情核对归集。' : '暂无符合条件且有未分配余额的补录实付。已分配款项可在原始实付查看后补手续。'}</p>
    <p>若曾选过原始资金，该选择当前已失效。有可用余额后请重新选择。</p>
    <p><a href="#/${page}">${isReceipt ? '前往收款管理' : '前往付款管理'}</a></p>`;
  return cashForm('existing-' + kind, sourceId(source), '确认所选关联', sourceFields(source) +
    '<p class="d2-reference">使用现有原始资金，本次只新增选定的关联。选择记录后请核对分配金额并确认。</p>' +
    selectField(isReceipt ? '待处理水单' : '待处理实付', 'fundRecord', choiceOptions(records), '', true, 'autofocus') +
    `<details class="d2-extra"><summary>查看原始资金</summary><ul class="reference-links">${links}</ul></details>` +
    fundingSection(kind, source, { existing: true }));
}

function choiceOptions(records) {
  return choose('请选择一笔现有资金', records.map((doc) => [doc.id, fundLabel(doc) + ' · 未分配 ' + native(doc, doc.unallocatedAmount)]));
}

function associationForm(session, record, share) {
  const choices = Object.entries(paymentTypes);
  const knownPayee = record.payeeId || record.confirmedPayeeId;
  return cashForm('actual-payment-association', record.id, '保存关联',
    `<p class="d2-reference">${e(fundLabel(record))} · ${share ? '已分配 ' + native(share) : '原币待分配 ' + native(record, record.unallocatedAmount)}</p>
    <input type="hidden" name="shareId" value="${e(share?.id)}">
    <p data-association-scope class="muted" role="status"></p>` + grid(
      selectField('付款性质', 'type', choose('请选择付款性质', choices), share?.type, true, share ? 'disabled' : 'autofocus') +
      selectField('销售订单', 'saleId', salesOptions(session.listSales()), share?.saleId, true, share ? 'disabled' : '', 'data-association-sale') +
      (knownPayee ? '' : selectField('核实往来对象', 'payeeId',
        partyOptions(session.listCustomers(), '暂不补充往来对象'), '')) +
      selectField('采购合同', 'purchaseId', [], share?.purchaseId, false, '', 'data-association-purchase') +
      (share ? '' : inputField('分配金额', 'amount', '', centsInput + ` max="${record.unallocatedAmount}"`, true)) +
      selectField('付款申请明细', 'applicationLine', [], '', false, '', 'data-association-application') +
      paymentPreview(share?.amount) +
      reasonField('关联说明'),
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
  setFieldRequired(saleId, orderRelated);

  const payee = record.payeeId || record.confirmedPayeeId || payeeId?.value;
  const sale = orderRelated ? saleId.value : '';
  const goods = type.value === 'goods';
  const contracts = goods && sale && payee ? session.listPurchases().filter((doc) =>
    doc.saleId === sale && doc.supplierId === payee && doc.currency === record.currency) : [];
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
    ? '旧采购合同或付款申请已不符合当前往来对象、订单或付款性质，请重新核对关联。'
    : type.value === 'indirect' ? '间接费用计入公司支出，不归属销售订单。'
      : type.value === 'goods' ? '货款计入所选订单，明确采购合同后可更新对应货款进度。' :
        type.value === 'direct' ? '直接费用计入所选订单。' : '选择付款性质后核对订单归属。';
}

function splitChoices(session, record, share, requestedPayee) {
  const payee = record.payeeId || record.confirmedPayeeId || requestedPayee;
  const purchases = share.type === 'goods' ? session.listPurchases().filter((doc) =>
    doc.saleId === share.saleId && doc.supplierId === payee && doc.currency === record.currency) : [];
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
    <div><button type="button" class="button quiet" data-action="remove-payment-split-row">移除份额</button></div>
    ${paymentPreview()}
  </div>`;
}

function splitPaymentForm(session, record, share) {
  const collected = share.collections.filter((entry) => entry.status === 'active');
  if (collected.length) {
    return `<p class="d2-reference">该份额有有效结汇归集。请先在结汇详情撤销归集，再返回拆分。</p><ul>${collected.map((entry) => {
      const receivable = session.getReceivable(entry.receivableId);
      return `<li><a href="#/receivables/${e(receivable.id)}">${e(receivable.number)}</a></li>`;
    }).join('')}</ul>`;
  }
  const choices = splitChoices(session, record, share);
  const knownPayee = record.payeeId || record.confirmedPayeeId;
  return cashForm('split-payment-allocation', record.id, '确认拆分', `
    <p class="d2-reference">${e(fundLabel(record))} · 现有份额 ${native(share)}。新份额合计须与现有份额一致，保留原付款及修改依据。可付额包含本次释放的原份额，同明细合并预览余额。</p>
    <input type="hidden" name="shareId" value="${e(share.id)}">
    ${knownPayee ? '' : selectField('核实往来对象', 'payeeId', partyOptions(session.listCustomers(), '暂不补充往来对象'), '')}
    <div data-split-rows>${splitRow(share, choices)}${splitRow(share, choices)}</div>
    <button type="button" class="button secondary" data-action="add-payment-split-row">增加分配份额</button>
    ${reasonField('拆分依据')}`);
}

function collectionForm(session, receivable, candidates, balance) {
  const rows = candidates.map((item) => `<tr data-fund="${e(item.fundAllocationId)}" data-draft-row>
    <th scope="row">${sourceLink(session, item, true)}
      <small class="cash-cell-note">${item.kind === 'receipt' ? '客户收款' : paymentTypes[item.type] + ' · ' + fundingBasis(session, item)}</small></th>
    <td>${native(item, item.availableAmount)}${item.guidance ? `<small class="cash-cell-note">${e(item.guidance)}</small>` : ''}</td>
    <td><label class="check-label"><input type="checkbox" name="selection" value="${e(item.fundAllocationId)}"${item.eligible ? '' : ' disabled'}>选择该款项</label></td>
    <td>${inputField('归集金额', 'amount', item.recommendedAmount || '', centsInput + ` max="${item.availableAmount}" readonly`)}</td></tr>`);
  if (!rows.length) return '<p class="muted">没有同订单待归集资金。可先分配客户水单或登记实际付款。</p>';
  const grid = table(['原始流水', '原币待归集', '纳入', '本次归集金额'], rows);
  return cashForm('cash-collections', receivable.id, '确认归集',
    `<p class="d2-reference">${e(receivable.number)} · 原币未核销 ${e(balance.currency)} ${native(balance, balance.outstandingAmount)}<br>
    请逐项勾选并核对金额。付款成本不冲减客户应收。</p>${grid}`);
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
    const saleId = receivable?.saleId ?? purchase?.saleId ?? dataset?.id;
    return { sale: saleId ? session.getSale(saleId) : null, receivable, purchase,
      outstanding: receivable ? session.getReceivableFinancials(receivable.id).outstandingAmount : null };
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
    editFunding('补录实际付款', exceptionalPaymentForm(session.listCustomers(), source));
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
    review.innerHTML = originalLink(page, existingId, '查看已登记的原始资金');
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
    if (form?.dataset.form === 'cash-receipt' && control.name === 'customerId') {
      setFieldRequired(form.elements.payerName, !control.value);
    }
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
      'allocate-cash-receipt': ({ dataset }) => openDialog('分配订单', receiptAllocationForm(session, session.getReceipt(dataset.id))),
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
        if (share) openDialog('拆分或重分配实付份额', splitPaymentForm(session, record, share), {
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
        const candidates = session.getCollectionCandidates(dataset.id);
        const offered = dataset.share ? candidates.filter((item) => item.fundAllocationId === dataset.share && item.eligible) : candidates;
        openDialog('核对归集', collectionForm(session, session.getReceivable(dataset.id),
          offered, session.getReceivableFinancials(dataset.id)), {
          captureDraft: (form) => new Map([...form.querySelectorAll('[name="selection"]:checked')]
            .map((control) => [control.value, readDraftFields(control.closest('tr'))])),
          restoreDraft(form, selected, fill, warn) {
            for (const row of form.querySelectorAll('[data-fund]')) {
              const draft = selected.get(row.dataset.fund);
              if (!draft || row.querySelector('[name="selection"]').disabled) continue;
              fill(row, draft, change);
              selected.delete(row.dataset.fund);
            }
            if (selected.size) warn('部分款项已不可归集，请重新核对所选款项。');
          },
        });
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
      'cash-receipt'(form, data) {
        if (!form.querySelector('[data-reselect-notice]').hidden) {
          cashFormError(form,'请重新核对原关联，或确认仅登记到账。');
          return;
        }
        const simple = !form.querySelector('[data-simple]').disabled;
        const allocations = simple ? simpleAllocation(form) : fundingInput(form);
        let id;
        try {
          id = session.createReceipt({ ...formatInput(data), ...incomeReviewInput(form, data), allocations });
        } catch (error) {
          if (showIncomeConflicts(form, error)) return;
          showFundingError(form, error);
          return;
        }
        const collected = allocations.some((row) => row.collections.length);
        completeFund(form, collected ? '到账、订单分配与应收核销已保存。' : allocations.length ? '到账与订单分配已保存。'
          : '到账已登记，可继续认领或分配。', 'receipts/' + id, 'receipts');
      },
      'cash-receipt-allocation'({ dataset }, data) {
        session.allocateReceipt(dataset.id, Object.fromEntries(data));
        finish('水单已分配至销售订单。', 'receipts/' + dataset.id);
      },
      'cash-receipt-claim'({ dataset }, data) {
        session.claimReceipt(dataset.id, Object.fromEntries(data));
        finish('已确认水单归属客户。', 'receipts/' + dataset.id);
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
        completeFund(form, allocations.length ? '实付与所选归属已保存。' : '实付已登记，可继续核实归属。', 'payments/' + id, 'payments');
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
        completeFund(form, '已关联原水单，到账金额不变。', 'receipts/' + receiptId, 'receipts');
      },
      'existing-payment'(form, data) {
        const paymentId = data.get('fundRecord');
        const [allocation] = fundingInput(form);
        if (!allocation) return;
        try {
          session.allocateExceptionalPayment(paymentId, allocation);
        } catch (error) {
          showFundingError(form, error);
          return;
        }
        completeFund(form, '已关联原实付，实际付款金额不变。', 'payments/' + paymentId, 'payments');
      },
      'actual-payment-association'({ dataset }, data) {
        const input = Object.fromEntries(data);
        const [applicationId, lineId] = input.applicationLine?.split('/') ?? [];
        const links = { ...input, applicationId, lineId };
        if (input.shareId) session.linkPaymentAllocation(input.shareId, links);
        else session.allocateExceptionalPayment(dataset.id, links);
        finish('实付关联已更新。', 'payments/' + dataset.id);
      },
      'split-payment-allocation'(form, data) {
        const portions = [...form.querySelectorAll('[data-split-row]')].map((row) => {
          const [applicationId, lineId] = row.querySelector('[name="applicationLine"]').value.split('/');
          const purchaseId = row.querySelector('[name="purchaseId"]')?.value || undefined;
          return { amount: row.querySelector('[name="amount"]').value, applicationId, lineId, purchaseId, payeeId: data.get('payeeId') };
        });
        session.splitPaymentAllocation(data.get('shareId'), { portions, reason: data.get('reason') });
        finish('实付份额已拆分，原始资金及旧份额历史已保留。', 'payments/' + form.dataset.id);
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
