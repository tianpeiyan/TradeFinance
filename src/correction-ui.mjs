import { confirmedTargets, readTarget, targetValue } from './receivable-targets.mjs';
import { changePayee, methodField, recipientFields } from './payee-ui.mjs';
import { action, e, money, dateTime, options, requiredLabel, contractAttachments } from './view-components.mjs';
import { cashForm, inputField, fileField, centsInput, reasonField, syncCashParty, thirdPartyField } from './cash-fields.mjs';
import { refreshFieldError, showFieldError } from './form-validation.mjs';
import { currencies } from './money.mjs';
import { paymentTypes } from './actual-payments.mjs';

const pages = {
  sales: 'sales',
  purchases: 'purchasing',
  applications: 'payments',
  receivables: 'receivables',
  receipts: 'receipts',
  payments: 'payments',
  taxReceipts: 'settlement',
};
const numbers = {
  receipts: '收款单号', payments: '付款单号', taxReceipts: '退税单号',
  sales: '订单号', purchases: '采购合同号', applications: '申请单号', receivables: '结汇单号',
};
const cashKinds = ['receipts', 'payments', 'taxReceipts'];
const kinds = {
  sale: 'sales',
  purchase: 'purchases',
  payment: 'applications',
  actual: 'payments',
  receipt: 'receipts',
  tax: 'taxReceipts',
  receivable: 'receivables',
};
const kindOf = (id) => kinds[id.split('-')[0]];
const select = (label, name, choices, value, required = false) =>
  `<label>${requiredLabel(label, required)}<select name="${name}" aria-label="${label}"${required ? ' required' : ''}>${options(choices, value)}</select></label>`;
const grid = (body) => `<div class="form-grid">${body}</div>`;
const files = (data) => data.getAll('attachments').filter((f) => f.name);
const key = (a) => (a.applicationId ? a.applicationId + '/' + a.lineId : '');
const read = (node, name) => node.querySelector('[name="' + name + '"]').value;
const active = (a) => a.status === 'active';

export function historyDetails(session, id) {
  if (session.role !== 'owner') return '';
  const entries = session.correctionHistory(id);
  if (!entries.length) return '';
  return `<details class="change-log"><summary>变更记录 · ${entries.length}</summary>${entries
    .reverse()
    .map(
      ({ before: r, reason, date, action, collections, linksRetained }) =>
        `<p>${dateTime(date)} · 老板${action === 'void' ? '作废误录' : '更正'}${reason ? ' · ' + e(reason) : ''}</p>
    <p>原记录 ${e(r.name || r.number)} ${e(r.code || r.payeeName || r.payerName)} ${linksRetained ? '· 当次保留原分配与核销' : ''} ${e(r.date)} ${r.payeeName ? e([r.paymentMethod || '付款方式未记录', r.payeeAccountName, r.payeeAccount, r.payeeBank].filter(Boolean).join(' · ')) : ''} ${r.account ? ' · 账户 ' + e(r.account) : ''} ${r.bankReference ? ' · 银行流水号 ' + e(r.bankReference) : ''}
    ${r.currency ? money(r.amount ?? Number(r.amountCents) / 100, r.currency) : ''} ${e(r.description || r.notes)}
    ${r.advanceAmount || r.depositAmount ? '定金 ' + money(r.advanceAmount ?? r.depositAmount, r.currency) : ''}
    ${(r.allocations ?? [])
      .filter(active)
      .map(
        (
          a,
        ) => ` · ${a.saleId ? e(session.getSale(a.saleId).number) : a.type === 'goods' ? '未关联销售订单' : '公司'} ${money(Number(a.amountCents) / 100, a.currency)}
    ${a.type ? paymentTypes[a.type] : ''} ${a.purchaseId ? e(session.getPurchase(a.purchaseId).number) : ''}
    ${a.applicationId ? e(session.getPaymentApplication(a.applicationId).number) : ''}`,
      )
      .join('')}
    ${collections
      .filter(active)
      .map(
        (c) =>
          ' · ' +
          e(session.getReceivable(c.receivableId).number) +
          ' ' +
          money(Number(c.amountCents) / 100, c.currency),
      )
      .join('')}</p>`,
    )
    .join('')}</details>`;
}

export function correctionTools(session, route) {
  const { id, document: doc } = route;
  if (!id || session.role !== 'owner') return '';
  const kind = kindOf(id);
  if (!kind || pages[kind] !== route.page) return '';
  const fund = cashKinds.includes(kind);
  const buttons = doc.voided
    ? '<b>误录已作废 · 不计收支</b>'
    : fund
      ? action('更正记录', 'correct-fund', id) + action('作废误录', 'void-fund', id, 'danger')
      : doc.status === 'draft'
        ? action('删除草稿', 'delete-draft', id, 'danger')
        : action('更正单据', 'correct-document', id, 'quiet');
  return `<div class="correction-tools">${buttons}${historyDetails(session, id)}</div>`;
}

export function voidedList(session, kinds) {
  if (session.role !== 'owner') return '';
  const rows = session.listVoidedFunds().filter((x) => kinds.includes(x.kind));
  return rows.length
    ? `<details class="change-log"><summary>已作废误录 · ${rows.length}</summary>${rows
        .map(
          (x) =>
            `<p><a href="#/${pages[x.kind]}/${x.id}">${e(x.number)}</a> · ${e(x.date)} · ${money(x.amount, x.currency)}</p>`,
        )
        .join('')}</details>`
    : '';
}

export function correctionUi(s, { openDialog, finish, routeFromHash }) {
  const dialog = (title, form, initialize) => openDialog(title, form, { transient: true, initialize });
  const sales = () => s.listSales().map((d) => [d.id, d.number]);
  const parties = (customer) =>
    s
      .listCustomers()
      .filter((d) => !customer || d.type === 'customer')
      .map((d) => [d.id, d.name]);
  function collectionRow(c = {}, payment) {
    return `<div class="edit-target">${select(
      '结汇单',
      'target',
      [
        ['', '选择结汇单'],
        ...confirmedTargets(s).map(x => [x.value, x.number + ' · ' + s.getSale(x.saleId).number + ' · ' + x.currency]),
      ],
      c.receivableId && targetValue(s.getReceivable(c.receivableId), c.receivableLineId),
      true,
    )}
      ${inputField(payment ? '关联金额' : '核销金额', 'applied', c.amount, centsInput, true)}
      ${action('解除', 'drop-target', null, 'quiet')}</div>`;
  }
  function portion(kind, a = {}) {
    const payment = kind === 'payments';
    const lines = payment
      ? s
          .listPaymentApplications()
          .filter((app) => app.status === 'approved')
          .flatMap((app) =>
            app.lines.map((l) => [
              app.id + '/' + l.id,
              app.number + ' · ' + (app.payeeName || '未记录') +
                ' · ' + paymentTypes[l.type] + ' ' + money(l.amount, app.currency),
            ]),
          )
      : [];
    return `<fieldset class="edit-portion"><legend>${payment ? '付款归属' : '到账分配'}</legend>${grid(
      select('归属订单', 'order', [['', '无订单'], ...sales()], a.saleId, !payment) +
        inputField('分配金额', 'portion', a.amount, centsInput, true) +
        (payment
          ? select('付款类型', 'nature', [['', '请选择'], ...Object.entries(paymentTypes)], a.type, true) +
            select(
              '采购合同',
              'purchase',
              [['', '无合同'], ...s.listPurchases().map((p) => [p.id, p.number])],
              a.purchaseId,
            ) +
            '<div class="full-width">' + select('关联申请', 'application', [['', '未关联'], ...lines], key(a)) + '</div>'
          : ''),
    )}
      <div class="targets">${(a.collections ?? [])
        .filter(active)
        .map((c) => collectionRow(c, payment))
        .join('')}</div>
      ${action(payment ? '关联结汇单' : '核销收款', 'add-target', null, 'quiet')}${action('解除此项归属', 'drop-portion', null, 'quiet')}</fieldset>`;
  }
  function dataOf(form) {
    const data = new FormData(form);
    return {
      ...Object.fromEntries(data),
      attachments: files(data),
      allocations: [...form.querySelectorAll('.edit-portion')].map((node) => {
        const [applicationId, lineId] = node.querySelector('[name=application]')?.value.split('/') ?? [];
        return {
          saleId: read(node, 'order'),
          amount: read(node, 'portion'),
          type: node.querySelector('[name=nature]')?.value,
          purchaseId: node.querySelector('[name=purchase]')?.value,
          applicationId,
          lineId,
          collections: [...node.querySelectorAll('.edit-target')].map((t) => ({
            ...readTarget(read(t, 'target')),
            amount: read(t, 'applied'),
          })),
        };
      }),
    };
  }
  function impact(form) {
    const id = form.dataset.id;
    const data = dataOf(form);
    if (form.dataset.form === 'void-fund') data.reason ||= '预览';
    const output = form.querySelector('[data-impact]');
    if (output.hidden) {
      const prior = form.querySelector('[aria-invalid="true"]');
      if (prior) refreshFieldError(prior);
      output.hidden = false;
    }
    try {
      const rows = s.previewCorrection(kindOf(id), id, data, form.dataset.form === 'void-fund');
      output.textContent =
        rows
          .map((x) => x.label + ' ' + money(x.before, x.currency) + ' → ' + money(x.after, x.currency))
          .join(' ｜ ') || '收支及余额不变。';
    } catch (error) {
      output.textContent = error.userMessage ? '请核对更正后的金额、币种和关联单据。' : error.message;
    }
  }
  function openCorrection(doc, voiding) {
    const kind = kindOf(doc.id),
      payment = kind === 'payments',
      tax = kind === 'taxReceipts';
    const shares = (doc.allocations ?? []).filter(active);
    const payeeId = doc.payeeId || doc.confirmedPayeeId;
    const customer = doc.customerId && s.listCustomers().find(p => p.id === doc.customerId);
    const fields =
      grid(
        inputField(numbers[kind], 'number', doc.number, '', true) +
          inputField(payment ? '付款金额' : '收款金额', 'amount', doc.amount, centsInput, true) +
          inputField(payment ? '付款日期' : '收款日期', 'date', doc.date, 'type="date"', true) +
          (tax
            ? select('退税订单', 'saleId', sales(), doc.saleId, true) + inputField('备注', 'notes', doc.notes)
            : select(
                '币种',
                'currency',
                currencies.map((c) => [c, c]),
                doc.currency,
                true,
              ) +
              inputField(
                '人民币汇率',
                'rate',
                doc.rate,
                'type="number" step="0.000001" min="0.000001" ' + (doc.currency === 'CNY' ? 'readonly' : ''),
                true,
              ) +
              (payment
                ? select(
                    '收款方',
                    'payeeId',
                    [['', '待核对'], ...parties(false)],
                    payeeId,
                  ) +
                  inputField('收款方名称', 'payeeName', payeeId ? '' : doc.payeeName, 'maxlength="120"', true, 'data-unknown-party') +
                  methodField(doc.paymentMethod, { historical: doc.methodMissingInV1 })
                : select('客户', 'customerId', [['', '待认领'], ...parties(true)], doc.customerId) +
                  inputField('付款人名称', 'payerName', customer ? '' : doc.payerName, 'maxlength="120"', true, 'data-unknown-party'))) +
          '<details class="d2-extra full-width"><summary>银行信息与凭证</summary>' + grid(
            (payment ? recipientFields(doc) : '') +
            inputField(payment ? '付款账户' : '收款账户', 'account', doc.account) +
            inputField('银行流水号', 'bankReference', doc.bankReference) +
            (payment ? inputField('手续费', 'fee', doc.fee, 'type="number" min="0" step="0.01"') : '') +
            (kind === 'receipts' ? thirdPartyField(customer && customer.name !== doc.payerName ? doc.payerName : '') : '') +
            fileField('补充凭证'),
          ) + '</details>',
      ) +
      (tax
        ? ''
        : `<div data-portions>${shares.map((a) => portion(kind, a)).join('')}</div>${action('增加归属', 'add-portion', null, 'quiet')}`);
    const title = voiding ? '作废误录' : '更正记录';
    dialog(
      title,
      cashForm(
        voiding ? 'void-fund' : 'correct-fund',
        doc.id,
        voiding ? '确认作废' : '确认更正',
        `<p>原记录 ${e(doc.number)} · ${e(doc.date)} · ${money(doc.amount, doc.currency)} · ${e(doc.account)} ${e(doc.payeeName || doc.payerName)}</p>` +
          (voiding ? '<p>请确认这笔收付未实际发生。作废后将解除分配、核销和申请关联。</p>' : fields) +
          '<p data-impact class="approval-note" role="status"></p>' +
          reasonField(voiding ? '作废原因' : '更正原因', '', voiding),
      ),
      (form) => {
        let last = String(doc.amount);
        const party = form.elements.payeeId ?? form.elements.customerId;
        if (party) syncCashParty(party);
        function refresh({ target }) {
          if (target === party) {
            if (payment) changePayee(party, s, party.value === payeeId ? doc : undefined);
            else syncCashParty(party);
          }
          if (target.name === 'currency') {
            form.elements.rate.readOnly = target.value === 'CNY';
            form.elements.rate.value = form.elements.rate.readOnly ? '1' : '';
          }
          if (target.name === 'amount' && form.querySelectorAll('.edit-portion').length === 1) {
            const amount = form.querySelector('[name=portion]');
            if (amount.value === last) {
              const links = form.querySelectorAll('[name=applied]');
              if (links.length === 1 && links[0].value === last) links[0].value = target.value;
              amount.value = target.value;
            }
            last = target.value;
          }
          if (target.name === 'application' && target.value) {
            const [appId, lineId] = target.value.split('/');
            const line = s.getPaymentApplication(appId).lines.find((l) => l.id === lineId);
            const parent = target.closest('fieldset');
            for (const [name, value] of [
              ['nature', line.type],
              ['order', line.saleId],
              ['purchase', line.purchaseId],
            ])
              parent.querySelector('[name=' + name + ']').value = value;
          }
          impact(form);
        }
        form.addEventListener('input', refresh);
        impact(form);
      },
    );
  }
  const changeRows = (button, fn) => {
    const form = button.form;
    fn(form, kindOf(form.dataset.id));
    impact(form);
  };
  return {
    actions: {
      'correct-fund': () => openCorrection(routeFromHash().document, false),
      'void-fund': () => openCorrection(routeFromHash().document, true),
      'drop-target': (b) => changeRows(b, () => b.closest('.edit-target').remove()),
      'drop-portion': (b) => changeRows(b, () => b.closest('fieldset').remove()),
      'add-target': (b) =>
        changeRows(b, (_, kind) =>
          b
            .closest('fieldset')
            .querySelector('.targets')
            .insertAdjacentHTML('beforeend', collectionRow({}, kind === 'payments')),
        ),
      'add-portion': (b) =>
        changeRows(b, (form, kind) =>
          form.querySelector('[data-portions]').insertAdjacentHTML('beforeend', portion(kind)),
        ),
      'delete-draft'() {
        const doc = routeFromHash().document;
        dialog(
          '删除草稿',
          cashForm(
            'delete-draft',
            doc.id,
            '确认删除',
            '<p>确定删除草稿 ' + e(doc.number) + '？仅能删除无引用草稿。</p>',
          ),
        );
      },
      'correct-document'() {
        const d = routeFromHash().document,
          kind = kindOf(d.id),
          sale = kind === 'sales';
        const prefix = sale ? 'advance' : 'deposit';
        const contract = sale || kind === 'purchases';
        dialog(
          '更正单据',
          cashForm(
            'correct-document',
            d.id,
            '确认更正',
            `<p>原编号 ${e(d.number)} · ${money(d.amount, d.currency)}${contract ? ' · 定金 ' + money(d[prefix + 'Amount'] || 0, d.currency) : ''}。保留审批记录、真实资金与已确认应收。</p>` +
              grid(
                inputField(numbers[kind], 'number', d.number, '', true) +
                  (contract
                    ? inputField('合同金额', 'amount', d.amount, centsInput, true) +
                      select(
                        '定金方式',
                        'basis',
                        [
                          ['percent', '按比例 %'],
                          ['amount', '按金额'],
                        ],
                        d[prefix + 'Basis'],
                      ) +
                      inputField(
                        '约定定金',
                        'agreement',
                        d[prefix + (d[prefix + 'Basis'] === 'amount' ? 'Amount' : 'Rate')],
                        'type="number" min="0" step="0.01"',
                      )
                    : '') +
                  inputField('备注', 'notes', sale ? d.description : d.notes) +
                  '<details class="d2-extra full-width"><summary>补充附件</summary>' + fileField('选择文件') + '</details>',
              ) +
              reasonField('更正原因', '', false),
          ),
          (form) =>
            form.elements.basis?.addEventListener('change', () => {
              form.elements.agreement.value = '';
            }),
        );
      },
      'associate-payment'(b) {
        const app = s.getPaymentApplication(b.dataset.id);
        const rows = s.paymentCandidates(app.id);
        const list = rows.map((r, i) => {
          const payment = s.getActualPayment(r.id);
          const line = app.lines.find(item => item.id === r.lineId);
          const target = line.purchaseId ? s.getPurchase(line.purchaseId).number :
            line.saleId ? s.getSale(line.saleId).number : '公司';
          return `<div><label class="match-option"><input type="radio" name="candidate" value="${i}" required>
            <span>付款单号 ${e(r.number)} · ${e(r.payee)} · ${e(r.date)}<br>
            付款金额 ${money(r.principal, r.currency)} · ${e(target)} · ${paymentTypes[line.type]}
            · 可关联 ${money(r.amount, r.currency)}</span></label>
            <details class="d2-extra"><summary>银行信息与凭证</summary>
              付款账户 ${e(r.account || '未填写')} · 银行流水号 ${e(payment.bankReference || '未填写')}
              ${contractAttachments(payment)}
            </details></div>`;
        }).join('');
        dialog(
          '关联已有付款',
          rows.length
            ? cashForm(
                'associate-payment',
                app.id,
                '确认关联',
                list +
                  inputField('关联金额', 'amount', '', centsInput, true) +
                  '<p class="approval-note" data-match></p>',
              )
            : '<p>暂无可关联付款。请核对付款单的收款方、订单、币种和付款类型。</p><a href="#/payments">查看实际付款</a>',
          (form) => {
            if (!form) return;
            form.addEventListener('input', ({ target }) => {
              if (target.name === 'candidate') {
                const r = rows[target.value];
                form.dataset.share = r.shareId;
                form.dataset.line = r.lineId;
                form.elements.amount.max = form.elements.amount.value = r.amount;
              }
              form.querySelector('[data-match]').textContent =
                '关联后申请待付 ' +
                money(app.remainingAmount - Number(form.elements.amount.value), app.currency) +
                '。';
            });
          },
        );
      },
    },
    forms: {
      'correct-fund'(form) {
        try {
          s.correctFund(kindOf(form.dataset.id), form.dataset.id, dataOf(form));
        } catch (error) {
          if (!error.paymentMismatch) throw error;
          const { field, index } = error.paymentMismatch;
          const name = { saleId: 'order', type: 'nature', purchaseId: 'purchase', applicationId: 'application', amount: 'portion' }[field] ?? field;
          const scope = ['payeeId', 'currency'].includes(field) ? form : form.querySelectorAll('.edit-portion')[index];
          form.querySelector('[data-impact]').hidden = true;
          showFieldError(scope.querySelector('[name="' + name + '"]'), error.message, { inlineOnly: true });
          return;
        }
        finish('已更正，关联和余额已更新。');
      },
      'void-fund'(form, data) {
        s.voidFund(kindOf(form.dataset.id), form.dataset.id, { reason: data.get('reason') });
        finish('误录已作废，关联已释放。');
      },
      'delete-draft'({ dataset: { id } }) {
        s.deleteDraft(kindOf(id), id);
        finish('草稿已删除。', pages[kindOf(id)]);
      },
      'correct-document'({ dataset: { id } }, data) {
        const kind = kindOf(id),
          prefix = kind === 'sales' ? 'advance' : 'deposit';
        s.correctDocument(kind, id, {
          ...Object.fromEntries(data),
          attachments: files(data),
          [prefix + 'Basis']: data.get('basis'),
          [prefix + (data.get('basis') === 'amount' ? 'Amount' : 'Rate')]: data.get('agreement'),
        });
        finish('已更正，原值已留存。');
      },
      'associate-payment'({ dataset: d }, data) {
        s.associatePayment(d.id, { shareId: d.share, lineId: d.line, amount: data.get('amount') });
        finish('已关联原付款，申请余额已更新，未新增支出。');
      },
    },
  };
}
