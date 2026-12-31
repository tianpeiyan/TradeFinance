import { showFieldError } from '../src/form-validation.mjs';
import { markScrollableTables } from '../src/table-layout.mjs';
import { captureContext, restoreContext } from '../src/ui-context.mjs';
import { button, escape, panel, required, table } from './ui.js';

const scopes = { deny: '禁止', own: '本人负责', granted: '仅明确授权', own_granted: '本人负责及明确授权', all: '全公司' };
const personName = p => escape(p.display_name) + ' · ' + escape(p.login);
const specific = value => ['granted', 'own_granted'].includes(value);
const options = entries => entries.map(([key, text]) => `<option value="${key}">${text}</option>`).join('');
const pending = `<div class="unavailable muted"><strong>未开放</strong>
  <span>导出、查看实际成本与利润、下载付款凭证</span></div>`;

export function permissions({ api, app, dialog, showPage, modal, refresh }) {
  let config, subjects, kind, target, current;
  const rule = (id, key) => config.rules.find(r => r.target === id && r.action_key === key);
  const roleOf = p => config.roles.find(r => r.code === p.role);
  const action = key => config.actions.find(a => a.action_key === key);

  function summary(item, details = false) {
    if (!item) return '禁止';
    if (details && item.labels.length) return scopes[item.scope] + '（' + escape(item.labels.join('、')) + '）';
    return scopes[item.scope] + (item.objects.length ? `（${item.objects.length} 笔）` : '');
  }

  function describe(key) {
    const direct = rule(target.id, key);
    const personal = kind === 'person';
    const role = personal ? roleOf(target) : target;
    const value = direct || rule(role.id, key);
    const source = personal && direct ? (direct.scope === 'deny' ? '单独禁止' : '单独允许') :
      personal ? '跟随岗位 · ' + role.name : direct ? '岗位设置' : '默认禁止';
    const who = personal ? [target] : config.people.filter(p =>
      !p.disabled_at && p.role === role.code && !rule(p.id, key));
    return { direct, value, source, who };
  }

  function draw() {
    const rows = config.actions.map(({ action_key: key, section, label }) => {
      const { value, source, who } = describe(key);
      const allowed = value && value.scope !== 'deny';
      return `<tr><th scope="row">${label}</th><td>${section}</td>
        <td><span class="badge ${allowed ? 'active' : 'off'}">${allowed ? '允许' : '禁止'}</span></td>
        <td>${allowed ? summary(value) : '—'}</td><td class="muted">${source}</td>
        <td>${kind === 'role' ? who.length + ' 人' : personName(target)}</td>
        <td>${button('设置', 'set-rule', 'secondary', key)}</td></tr>`;
    });
    const results = app.querySelector('[data-rules]');
    results.innerHTML = table('操作权限', ['操作', '业务模块', '最终权限', '数据范围', '来源', '影响人员', '调整'], rows);
    markScrollableTables(results);
  }

  function choose(id) {
    const selector = app.querySelector('[name="subject"]');
    subjects = kind === 'role' ? config.roles : config.people.filter(p => !p.disabled_at);
    selector.innerHTML = options(subjects.map(p =>
      [p.id, kind === 'role' ? p.name : personName(p) + '（' + roleOf(p).name + '）']));
    target = subjects.find(p => p.id === id) || subjects[0];
    selector.value = target.id;
    draw();
  }

  async function show(state) {
    config = await api('permissions');
    const hasPeople = config.people.some(p => !p.disabled_at);
    kind = hasPeople && state.kind === 'person' ? 'person' : 'role';
    const filters = `<div class="filters">
      <label>配置方式<select name="kind"><option value="role">按岗位</option>
        <option value="person" ${hasPeople ? '' : 'disabled'}>按员工</option></select></label>
      <label class="subject">授权对象<select name="subject"></select></label>
      <span class="muted">老板拥有全部业务权限。${hasPeople ? '个人设置优先于岗位。' : '暂无其他在用员工。'}</span>
    </div>`;
    showPage('权限管理', panel('岗位与个人权限', filters + '<div data-rules></div>' + pending),
      button('变更记录', 'permission-history'));
    const mode = app.querySelector('[name="kind"]');
    mode.value = kind;
    mode.onchange = () => { kind = mode.value; choose(); };
    app.querySelector('[name="subject"]').onchange = event => {
      target = subjects.find(p => p.id === event.target.value);
      draw();
    };
    choose(state.id);
    if (state.focus) restoreContext(state.focus);
  }

  async function edit(control) {
    const key = control.dataset.id;
    const { section, label, extent } = action(key);
    const personal = kind === 'person';
    const records = !['own', 'all'].includes(extent);
    const objects = personal && records ? await api('permissions/objects/' + extent) : [];
    if (!control.isConnected || dialog.open) return;
    const { direct, who, value, source } = describe(key);
    // Only active parties are candidates. Show retired grants solely on their existing rule.
    if (direct?.objects.length && ['customer', 'partner', 'party'].includes(extent)) {
      const active = new Set(objects.map(item => item.id));
      direct.objects.forEach((id, index) => {
        if (!active.has(id)) objects.push({ id, label: direct.labels[index], disabled: true });
      });
    }
    current = key;
    const selected = direct?.scope || (personal ? 'follow' : 'deny');
    const available = ['purchase', 'payment'].includes(extent) ? (personal ? ['granted', 'all'] : ['all']) :
      records ? personal ? ['own', 'granted', 'own_granted', 'all'] : ['own', 'all'] : [extent];
    const affected = who.length ? who.map(personName).join('、') : '当前没有跟随该设置的员工';
    const modeOptions = personal ? [['follow', '跟随岗位'], ['allow', '单独允许'], ['deny', '单独禁止']] :
      [['deny', '禁止'], ['allow', '允许']];
    const checks = objects.map(item => `<label><input type="checkbox" name="object" value="${item.id}"
      ${direct?.objects.includes(item.id) ? 'checked' : ''}>${escape(item.label)} ·
      ${item.disabled ? '已停用，取消后不可重新授权' : escape(item.owner)}</label>`).join('');
    const note = {
      'party.edit': '需能查看该单位。只有老板可更改负责人。',
      'party.disable': '需能查看该单位。停用后保留历史，退出新单候选。',
      'payee.select': '仅对可查看的单位生效。可核对户名、开户行和尾号。',
      'bank.manage': '需能查看该单位。可新增、更换、停用账户或设为默认。查看完整账号需另行授权。',
      'bank.read': '仅可按笔查看有权访问的在用单位及其有效账户。',
      'license.download': '需能查看该单位。可查阅和下载当前及历史证照。',
      'license.manage': '需能下载该单位证照。可上传、替换和解除关联。',
      'bank_file.download': '需能查看该单位及完整银行账号。包括单位与各账户的银行资料、授权书和历史原件。',
      'bank_file.manage': '需能下载银行资料和授权书。可上传、替换和解除关联。',
      'contract.download': '需能查看该草稿、合同金额及对应客户。包括历史合同。',
      'contract.manage': '需能下载该草稿合同。可上传、替换和解除关联。',
      'purchase.read': '采购按合同单笔或全公司授权。供应商、关联销售和采购金额另行授权。',
      'purchase.create': '新建须能查看供应商。选用销售订单须能查看该单，不自动获得采购查看权。',
      'purchase.amount': '仅对可查看的采购显示金额、汇率和定金。',
      'purchase.edit': '仅可编辑草稿和已驳回的采购。须能核对金额、供应商和关联销售。',
      'purchase.delete': '仅可删除能查看、无引用且从未提交的草稿。',
      'purchase.submit': '须能核对供应商、金额、原件和关联销售。须已上传有效采购合同。',
      'purchase.withdraw': '待审时可留因撤回，补正后再提交。',
      'purchase.approve': '须能核对供应商、金额、本轮原件和关联销售。提前采购只能由老板批准。',
      'purchase.correct': '已批可更正采购号、金额与定金，须核对影响、填写原因。',
      'purchase.void': '仅限误录且无有效下游的已批采购。',
      'purchase.download': '须能查看采购、金额和供应商。轮次原件还须能查该轮审批。',
      'purchase.manage': '须能下载该采购合同。草稿或已驳回时可上传、替换和解除关联。',
      'purchase.delivery': '仅按销售订单范围查询产品、数量和交期。',
      'purchase.reference': '仅限推荐有权选择的供应商。合同按单笔或全公司授权。',
      'payment.create': '可新增付款草稿。每行须能核对来源单据。新增不自动取得查看权。',
      'payment.read': '须能查看每行涉及的采购及销售订单。跨单申请按整单授权。',
      'payment.amount': '仅对可查看的付款申请显示各行金额、余额和汇率。',
      'payment.handle': '可编辑、提交、撤回及删除无引用的初次草稿。货款还须能查看采购金额。',
      'payment.approve': '可明确批准或驳回，须核对申请金额、全部来源和原件。批准不产生支出。',
      'payment.close': '可关闭整单余款并换户另建申请。须核对所有未付明细，重新提交审批。',
      'payment.void': '仅可作废误录且没有有效下游的申请，保留历史。',
      'payment.download': '可查阅申请附件和有权查看的历次原件，包括审批时的水单或说明。',
      'payment.manage': '须同时能下载附件。可维护申请附件，审批时可附水单或说明。',
      'payment.reveal': '须单独按笔查看完整账号。在册账户还需该单位的完整账号查看权。',
      'sale.create': '新建时须能查看所选客户。',
      'sale.edit': '仅对可查看的草稿生效。修改合同金额还需金额查看权。',
      'sale.delete': '仅可删除能查看、无引用且从未提交的草稿。',
      'sale.amount': '仅对可查看的订单显示合同金额和汇率。',
      'sale.read': '客户档案及金额需要分别授权。',
      'sale.receipts': '只可核对所选范围内订单的到账份额。',
      'receipt.reconcile': '可查看全公司的到账流水及整笔金额。',
    }[key];
    modal(section + ' · ' + label, `
      <div class="full-width rule-preview"><strong>${personal ? personName(target) : target.name}</strong>
        <p>当前权限&emsp;${summary(value, true)} · ${source}</p>
        ${personal ? `<p>岗位默认&emsp;${summary(rule(roleOf(target).id, key))}</p>` : ''}</div>
      <label>权限设置<select name="mode" autofocus>${options(modeOptions)}</select></label>
      <label>${required('数据范围')}<select name="scope" required>
        ${options(available.map(v => [v, scopes[v]]))}</select></label>
      <div class="full-width" data-selection>
        <strong>授权对象</strong>
        <div class="object-list">${checks || '暂无可选记录'}</div></div>
      ${note ? `<p class="full-width muted">${note}</p>` : ''}
      <p class="full-width impact">影响人员&emsp;${affected}</p>`, 'permission', null, '保存权限');
    const { mode, scope } = dialog.querySelector('form').elements;
    mode.value = ['follow', 'deny'].includes(selected) ? selected : 'allow';
    if (direct && mode.value === 'allow') scope.value = selected;
    function toggle() {
      scope.disabled = mode.value !== 'allow';
      scope.closest('label').hidden = scope.disabled;
      dialog.querySelector('[data-selection]').hidden = scope.disabled || !specific(scope.value);
    }
    mode.onchange = scope.onchange = toggle;
    toggle();
  }

  async function act(control) {
    if (control.dataset.action === 'set-rule') return edit(control);
    if (control.dataset.action !== 'permission-history') return;
    const events = await api('permissions/history');
    if (dialog.open) return;
    modal('权限变更记录', events.map(event => {
      const { section, label } = action(event.action.slice('permission.'.length));
      const state = item => item ? summary(item, true) : event.entity_type === 'permission_person' ? '跟随岗位' : '禁止';
      return `<article class="full-width"><strong>${escape(event.target)} · ${section} · ${label}</strong>
        <p>${state(event.before_state)} → ${state(event.after_state)} ${escape(event.reason || '')}</p>
        <span class="muted">${escape(event.actor)}（${escape(event.login)}） ·
          ${new Date(event.occurred_at).toLocaleString('zh-CN')}</span></article>`;
    }).join('') || '<p class="full-width muted">暂无权限变更记录</p>');
  }

  async function save(form, data, trigger) {
    const scope = data.mode === 'allow' ? data.scope : data.mode;
    const objects = specific(scope) ? new FormData(form).getAll('object') : [];
    if (specific(scope) && !objects.length) return showFieldError(form.elements.scope, '请至少选择一条授权记录');
    const direct = rule(target.id, current);
    if (scope === (direct?.scope || (kind === 'role' ? 'deny' : 'follow')) &&
        (direct?.objects.length || 0) === objects.length && objects.every(id => direct.objects.includes(id))) {
      return showFieldError(form.elements.mode, '权限没有变化');
    }
    const state = { kind, id: target.id, focus: captureContext(trigger) };
    await api('permissions', { revision: config.revision, kind, target: target.id, action: current, scope, objects });
    await refresh('权限已更新', state);
  }

  return { show, act, save };
}
