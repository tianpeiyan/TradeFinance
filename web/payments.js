import { attachments, stageApprovalFiles } from './attachments.js';
import { linkedPayments, paymentDetail, titles } from './payment-details.js';
import { paymentEditor, paymentPayload } from './payment-editor.js';
import { accountFields, accountPayload, bindAccount } from './payment-payee.js';
import { reason } from './sale-editor.js';
import { button, escape, required } from './ui.js';

const confirm = { delete: '确认删除', submit: '确认提交', withdraw: '确认撤回', approve: '确认审批',
  close: '关闭余款并新建草稿', void: '确认作废' };
const messages = { add: '付款申请草稿已保存', edit: '付款申请已修改', delete: '已删除草稿', submit: '已提交至工作台',
  withdraw: '已撤回', approve: '已批准，待付款', reject: '已驳回', close: '原单余款已关闭，请核对新草稿并重新提交',
  void: '已作废，原件和审批记录保留' };
const filePath = row => `attachments/payment/${row.id}/application`;
const fileHeaders = row => ({ 'X-Payment-Context': encodeURIComponent(row.file_context) });

export function payments(options) {
  const { me, api, read, headers, refresh, context, dialog, modal, requestLeave } = options;
  const invalidate = () => refresh('登录状态或权限已变更');
  const editor = { ...options, invalidate };
  let active, revealed;
  const staged = new WeakMap();
  const canRead = me.access.includes('payment.read');

  async function related(row, kind) {
    const result = canRead ? await read(`${kind}s/${row.id}/payment-requests`) : null;
    return linkedPayments(row, kind, result, me.access);
  }

  async function download(control) {
    const { id, event } = control.dataset;
    const row = active;
    const find = data => (event ? data.events?.find(e => e.id === event)?.files : data.files)?.find(f => f.id === id);
    const path = filePath(row) + '/' + (event ? 'round/' + event : 'current') + '/' + id;
    const result = await api(path, null, { headers, download: true });
    const current = await read('payment-requests/' + row.id);
    if (!control.isConnected) return;
    const file = find(current);
    if (!file || current.revision !== row.revision || result.accessVersion !== me.accessVersion) return invalidate();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(result.blob);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function conceal() {
    revealed?.abort();
    const text = dialog.querySelector('[data-revealed]');
    if (text) {
      text.textContent = '';
      text.previousElementSibling.textContent = '查看完整账号';
    }
  }

  async function reveal(control) {
    const text = control.nextElementSibling;
    if (text.textContent) return conceal();
    const row = active;
    const controller = revealed = new AbortController();
    window.addEventListener('blur', conceal, { once: true, signal: controller.signal });
    const result = await api('payment-requests/' + row.id + '/reveal', {}, { headers });
    const current = await read('payment-requests/' + row.id);
    if (!text.isConnected || controller.signal.aborted) return;
    if (!current.can_reveal || current.revision !== row.revision || current.account?.id !== row.account.id) return invalidate();
    text.textContent = result.number;
    control.textContent = '隐藏账号';
    setTimeout(() => {
      if (revealed === controller && text.isConnected) conceal();
    }, 30000);
  }

  function evidence(control, row) {
    return attachments({ api, dialog, me, modal, invalidate, path: filePath(row), title: '申请附件',
      subject: `<p class="full-width sale-subject"><strong>${escape(row.number)}</strong> · ${escape(row.payee_name)}</p>`,
      back: button('返回申请', 'back-payment', 'secondary', row.id), contextHeaders: fileHeaders(row),
      onChange() {
        control.closest('tr')?.querySelector('[data-action=delete-payment]')?.replaceWith('已有引用，不能删除');
      },
    });
  }

  function bindDecision(form, limit) {
    const { decision, opinion, confirmed, supplement } = form.elements;
    const row = active;
    if (decision) {
      decision.onchange = () => {
        opinion.required = decision.value === 'reject';
        for (const input of [supplement, confirmed]) {
          if (!input) continue;
          input.disabled = input.closest('label').hidden = opinion.required;
        }
        if (confirmed) confirmed.checked = false;
      };
      if (row.review_files && limit) {
        staged.set(form, stageApprovalFiles(dialog, limit, async (file, upload) => {
          const result = await api('attachments/payment/' + row.id + '/review/upload', file,
            { headers: { ...headers, ...fileHeaders(active), ...upload } });
          await api('me', null, { headers });
          return result;
        }, invalidate));
      }
    }
    if (confirmed && supplement) supplement.oninput = () => { confirmed.checked = false; };
  }

  function showDetail(row) {
    active = row;
    modal(titles.detail, paymentDetail(row, 'detail'));
  }

  async function openCreated(id) {
    if (!id || !canRead || dialog.open) return;
    const row = await read('payment-requests/' + id);
    if (!dialog.open) showDetail(row);
  }

  async function act(control) {
    const { action, id } = control.dataset;
    const key = action.split('-')[0];
    if (key === 'reveal') return reveal(control);
    conceal();
    if (key === 'original') return download(control);
    const nested = dialog.contains(control);
    if (['sale', 'purchase', 'add'].includes(key)) {
      return paymentEditor(editor, control, null, key === 'add' ? null : key);
    }
    const row = await read('payment-requests/' + id);
    if (!control.isConnected || dialog.open !== nested) return;
    if (key === 'detail') return showDetail(row);
    if (key === 'back') return requestLeave(() => showDetail(row));
    const shown = control.closest('[data-payment-revision]')?.dataset;
    const allowed = key === 'files' ? row.application_files : row.operations[key] === '' ||
      key === 'approve' && row.operations.reject === '';
    if (!allowed || key === 'approve' && shown?.paymentRevision !== String(row.revision) ||
        key === 'files' && shown?.files !== encodeURIComponent(row.file_context)) {
      return refresh(row.operations[key] || '申请或权限已变更，请重新打开核对。', context(control));
    }
    active = row;
    if (key === 'files') return evidence(control, row);
    if (key === 'edit') return paymentEditor(editor, control, row);
    const limit = key === 'approve' && row.review_files ? (await read(filePath(row))).limit : null;
    if (!control.isConnected || dialog.open !== nested) return;
    let content = `<p class="sale-subject full-width"><strong>${escape(row.number)}</strong> · ${escape(row.payee_name)}</p>`;
    if (key === 'delete') content += '<p class="full-width">删除后不再列出该申请，系统保留草稿及操作记录。</p>';
    else if (key === 'void') content += `<p class="full-width">仅限误录，作废后保留历史。请先核对是否已有实付。</p>
      <label class="full-width">${required('输入申请号确认')}<input name="confirm" required maxlength="160"></label>${reason}`;
    else content = paymentDetail(row, key);
    if (limit) content += '<section class="full-width files" data-review-files></section>';
    if (key === 'close') content += `<section class="sale-history full-width"><h3>新收款账户</h3>
      <p>将按各行待付额另建申请，合计 ${escape(row.currency + ' ' + row.due)}。原单余款全部关闭并保留已付，不能重开。新单须重新提交审批。</p>
      ${accountFields()}</section>${reason}
      <label class="bank-default full-width"><input type="checkbox" name="verified" required>
        ${required('已核对新账户和各行待付金额')}</label>`;
    modal(titles[key], content, action, null, confirm[key]);
    const form = dialog.querySelector('form');
    Object.assign(form.dataset, { id, revision: row.revision, key: crypto.randomUUID() });
    if (key === 'close') {
      form.autocomplete = 'off';
      bindAccount(form, editor, row, true)(row.payee_id || '', true);
      form.oninput = event => { if (event.target.name !== 'verified') form.elements.verified.checked = false; };
    } else bindDecision(form, limit);
  }

  // A concurrent request can change the purchase exposure without changing
  // this application. Keep the operator's text and staged evidence only on
  // that same revision, and require a fresh decision on the new figures.
  async function refreshRisk(form, op, error) {
    if (form.elements.confirmed) form.elements.confirmed.checked = false;
    if (form.elements.verified) form.elements.verified.checked = false;
    if (!['submit', 'approve'].includes(op) || !form.isConnected) return;
    const row = await read('payment-requests/' + active.id);
    if (!form.isConnected || row.revision !== active.revision || row.review_files !== active.review_files ||
        row.preview === active.preview || row.operations[op] !== '') return;
    const { opinion, supplement } = form.elements;
    form.querySelector('[data-payment-check]').outerHTML = paymentDetail(row, op);
    form.elements.opinion.value = opinion.value;
    if (form.elements.supplement) form.elements.supplement.value = supplement?.value || '';
    active = row;
    bindDecision(form);
    error.message = '付款依据或风险已变更，已更新本页，请重新核对。';
    const section = form.querySelector('[data-payment-check] > section > .payment-risk') || form.querySelector('[data-payment-check]');
    const notice = document.createElement('p');
    notice.className = 'file-notice full-width';
    notice.textContent = error.message;
    section.before(notice);
    notice.scrollIntoView({ block: 'center' });
  }

  async function save(form, data, trigger) {
    conceal();
    const { id, key, revision } = form.dataset;
    const op = data.decision || form.dataset.form.split('-')[0];
    const body = { key };
    if (op !== 'add') body.revision = Number(revision);
    if (op === 'add' || op === 'edit') {
      const values = paymentPayload(form);
      if (!values) return;
      Object.assign(body, values);
    } else if (op === 'close') {
      Object.assign(body, accountPayload(form), { reason: data.reason, preview: active.close_preview });
    } else if (op === 'void') Object.assign(body, { confirm: data.confirm, reason: data.reason });
    else if (op !== 'delete') {
      body.opinion = data.opinion;
      if (op === 'submit' || op === 'approve') {
        Object.assign(body, { preview: active.preview, confirmed: !!data.confirmed, supplement: data.supplement || '' });
      }
      if (op === 'approve' || op === 'reject') body.files = staged.get(form)?.() || [];
    }
    const state = context(trigger);
    try {
      const result = await api(op === 'add' ? 'payment-requests' : `payment-requests/${id}/${op}`, body, { headers });
      if (['add', 'close'].includes(op) && me.role === 'owner') state.openPayment = result.id;
    } catch (error) {
      if (error.status === 413) error.message = '申请内容过长，请精简文字或拆分申请。';
      if (error.status === 409) await refreshRisk(form, op, error);
      throw error;
    }
    await refresh(messages[op], state);
  }
  return { act, save, related, openCreated };
}
