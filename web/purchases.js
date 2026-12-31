import { showFieldError } from '../src/form-validation.mjs';
import { attachments } from './attachments.js';
import { bindingImpact, fileContext, impact, purchaseDetail, subject, titles } from './purchase-details.js';
import { findSuppliers, purchaseEditor, purchasePayload, quickSupplier, saleOptions } from './purchase-editor.js';
import { bindDeposit, correction, reason } from './sale-editor.js';
import { escape, required } from './ui.js';

const confirm = { delete: '确认删除', approve: '确认审批', submit: '确认提交', withdraw: '确认撤回',
  void: '确认作废', correct: '确认更正', renumber: '确认更正', bind: '确认关联' };
const messages = { delete: '已删除草稿', approve: '已批准，采购合同生效', early: '已批准提前采购',
  reject: '已驳回', withdraw: '已撤回', submit: '已提交至工作台', correct: '采购合同已更正',
  renumber: '采购号已更正', void: '已作废，原合同和审批记录保留', bind: '已关联销售订单，公司支出不变' };

export function purchases({ api, me, modal, dialog, refresh, headers, context, download }) {
  let active;
  const watch = new AbortController();
  function invalidate() {
    if (!watch.signal.aborted) return refresh('登录状态或权限已变更');
  }

  // A list, a round's files or even a supplier search can arrive after revocation.
  // Check against a fresh session before putting the result in the current view.
  async function read(path, data) {
    const result = await api(path, data, { headers });
    const current = await api('me', null, { headers });
    if (result.accessVersion !== me.accessVersion || current.accessVersion !== me.accessVersion) {
      throw Object.assign(new Error('权限已变更'), { status: 403 });
    }
    return result;
  }

  async function recheck() {
    if (dialog.querySelector('[data-attachments]')) return;
    try {
      await api('me', null, { headers });
    } catch (error) {
      if ([401, 403].includes(error.status)) invalidate();
    }
  }
  if (me.role !== 'owner' &&
      ['purchase.read', 'purchase.create', 'payment.read', 'payment.create'].some(key => me.access.includes(key))) {
    window.addEventListener('focus', recheck, { signal: watch.signal });
    const timer = setInterval(() => { if (dialog.open) recheck(); }, 2000);
    watch.signal.onabort = () => clearInterval(timer);
  }

  function bindPreview(form, row) {
    const { sale } = form.elements;
    const output = form.querySelector('[data-impact]');
    let version = 0;
    sale.onchange = async () => {
      const sequence = ++version;
      const id = sale.value;
      delete form.dataset.preview;
      output.textContent = id ? '正在核对归属…' : '请选择已批准的销售订单。';
      if (!id) return;
      try {
        const preview = await read(`purchases/${row.id}/binding/${id}`);
        if (!form.isConnected || sequence !== version) return;
        if (preview.revision !== row.revision || preview.sale_id !== id ||
            String(preview.sale_revision) !== sale.selectedOptions[0].dataset.revision) {
          output.textContent = '采购或销售已变更，请重新打开核对。';
          return;
        }
        output.innerHTML = bindingImpact(preview);
        form.dataset.preview = preview.preview;
      } catch (error) {
        if ([401, 403].includes(error.status)) return invalidate();
        if (sequence === version) output.textContent = error.status ? error.message : '核对失败，请重新选择销售订单。';
      }
    };
  }

  async function act(control, source, related) {
    const { action, id } = control.dataset;
    const fromPayment = action === 'related-purchase';
    const key = fromPayment ? 'detail' : action.split('-')[0];
    if (key === 'find' || key === 'more') return findSuppliers(control, read);
    if (key === 'vendor') return quickSupplier(control, { me, api, headers, read });
    if (key === 'original') return download(control, active, 'purchase');
    const options = { me, dialog, modal, read };
    if (key === 'add') return purchaseEditor(options, control, undefined, id ? source : null);
    const nested = dialog.contains(control);
    const row = await read('purchases/' + id);
    if (!control.isConnected || nested !== dialog.open) return;
    const shown = control.closest('[data-revision]')?.dataset;
    const allowed = key === 'detail' || (key === 'contract' ? row.contract_files :
      key === 'approve' ? ['approve', 'reject', 'early'].some(op => row.operations[op] === '') : row.operations[key] === '');
    const changed = key === 'approve' && shown?.revision !== String(row.revision) ||
      key === 'contract' && shown?.contract !== fileContext(row) ||
      nested && !shown && !fromPayment && active?.revision !== row.revision;
    if (!allowed || changed) {
      const notice = row.operations[key] || '采购或权限已变更，请重新打开核对';
      if (key === 'submit' && row.operations.submit) throw Object.assign(new Error(notice), { status: 409 });
      return refresh(notice, context(control));
    }
    active = row;
    if (key === 'contract') {
      return attachments({ api, dialog, modal, me, subject: subject(row), title: '合同附件',
        path: `attachments/purchase/${id}/contract`, contextHeaders: { 'X-Purchase-Context': fileContext(row) },
        invalidate, onChange() {
          control.parentElement.querySelector('[data-action=delete-purchase]')?.replaceWith('已有引用，不能删除');
        } });
    }
    if (key === 'edit') return purchaseEditor(options, control, row);
    if (key === 'detail') {
      const requests = await related(row, 'purchase');
      if (control.isConnected && nested === dialog.open) modal(titles.detail, purchaseDetail(row, key, requests));
      return;
    }
    let content = subject(row);
    if (['approve', 'withdraw', 'submit'].includes(key)) content = purchaseDetail(row, key);
    if (key === 'delete') content += '<p class="full-width">删除后将从采购列表移除，保留原草稿和操作记录。</p>';
    if (key === 'bind') {
      const { rows } = await read('purchases/sales', { query: '', status: 'approved' });
      if (!control.isConnected) return;
      if (!rows.length) return modal(titles.bind, content + '<p class="full-width">暂无可关联的已批准销售订单。</p>');
      content += `<label class="full-width">${required('销售订单')}<select name="sale" required>
        <option value="">请选择已批准的销售订单</option>${saleOptions(rows)}</select></label>
        <div class="full-width rule-preview" data-impact aria-live="polite">请选择已批准的销售订单。</div>${reason}`;
    }
    if (key === 'renumber') content += impact(row) +
      `<label class="full-width">${required('新采购合同号')}<input name="number" required maxlength="160"></label>` + reason;
    if (key === 'correct') content += impact(row) +
      `<p class="full-width">原合同 ${escape(row.currency + ' ' + row.amount)} · 原定金 ${escape(row.deposit_amount ?? '未约定')}</p>` +
      correction + reason;
    if (key === 'void') content += impact(row) +
      `<p class="full-width">仅限误录。作废后该采购不再计入合同应付，原单、原件及审批记录保留。</p>
       <label class="full-width">${required('输入误录采购合同号确认')}<input name="confirm" required maxlength="160"></label>` + reason;
    modal(titles[key], content, action, null, confirm[key]);
    const form = dialog.querySelector('form');
    Object.assign(form.dataset, { id, revision: row.revision, key: crypto.randomUUID() });
    if (key === 'correct') bindDeposit(form, row);
    if (key === 'bind') bindPreview(form, row);
    if (key === 'approve') {
      const { decision, opinion, exception_reason: early } = form.elements;
      decision.onchange = () => {
        opinion.required = decision.value === 'reject';
        if (early) {
          early.required = decision.value === 'early';
          early.closest('label').hidden = early.disabled = !early.required;
        }
      };
    }
  }

  async function save(form, data, trigger) {
    const { form: action, id, revision, key, preview } = form.dataset;
    const op = data.decision || action.split('-')[0];
    delete data.decision;
    if (op === 'add' || op === 'edit') {
      if (!purchasePayload(form, data, op === 'edit')) return;
    }
    if (op === 'correct' && !data.deposit_value) data.deposit_basis = '';
    if (op === 'bind') {
      if (!preview) return showFieldError(form.elements.sale, '请先核对所选销售的归属影响。');
      data.preview = preview;
    }
    if (op === 'submit') data.supplier_revision = String(active.supplier_revision);
    if (op === 'early') data.sale_revision = String(active.sale_revision);
    if (op !== 'add') data.revision = Number(revision);
    const state = context(trigger);
    try {
      await api(op === 'add' ? 'purchases' : `purchases/${id}/${op}`, { ...data, key }, { headers });
    } catch (error) {
      if (error.status === 409 && form.elements.number && error.message.includes('已使用')) {
        return showFieldError(form.elements.number, error.message);
      }
      throw error;
    }
    state.resume = op === 'add' && trigger?.dataset.action === 'detail-sale';
    await refresh(messages[op] || '采购草稿已保存', state);
  }

  return { read, act, save, stop: () => watch.abort() };
}
