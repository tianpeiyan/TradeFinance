import { showFieldError } from '../src/form-validation.mjs';
import { markScrollableTables } from '../src/table-layout.mjs';
import { captureContext, restoreContext } from '../src/ui-context.mjs';
import { attachments, savingAttachments } from './attachments.js';
import { button, escape, ownerField, panel, required, table } from './ui.js';

const kinds = { customer: '客户', supplier: '供应商', forwarder: '货代', other: '其他' };
const types = { corporate: '对公', personal: '个人' };
const options = map => Object.entries(map).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
const field = (label, name, needed = true, attrs = '') =>
  `<label>${needed ? required(label) : label}<input name="${name}" maxlength="128" ${needed ? 'required' : ''} ${attrs}></label>`;
const heading = row => `<p class="full-width rule-preview"><strong>${escape(row.name)}</strong> · ${escape(row.code)}</p>`;
const retired = '<span class="badge off">已停用</span>';

function listing(rows) {
  return table('往来单位', ['单位名称 / 简称', '单位编码', '往来类型', '供货类别', '联系人', '负责人', '操作'],
    rows.map(row => `<tr>
      <th scope="row">${escape(row.name)} ${row.disabled ? retired : ''}<small>${escape(row.short_name || '')}</small></th>
      <td>${escape(row.code)}</td><td>${kinds[row.kind]}</td><td>${escape(row.categories.join('、') || '—')}</td>
      <td>${escape(row.contact || '—')}</td><td>${escape(row.owner)}</td>
      <td>${button('查看', 'open-party', 'secondary', row.id)}</td></tr>`));
}

function accountList(row) {
  if (!row.accounts) return '';
  const manage = !row.disabled && row.manage;
  const items = row.accounts.map(item => {
    const active = !row.disabled && !item.disabled;
    const action = (text, key, style = 'secondary') => button(text, key + '-account', style, item.id);
    return `<div class="bank-entry"><article class="bank-row">
      <p><strong>${escape(item.holder)}</strong> · ${types[item.account_type]}
        ${item.disabled ? retired : item.is_default ? '<span class="badge active">默认</span>' : ''}</p>
      <p>${escape(item.bank_name || '—')} · <b data-tail="${item.last_four}">•••• ${item.last_four}</b></p>
      <div class="row-actions">
        ${active && row.reveal ? action('查看完整账号', 'reveal') : ''}
        ${active && manage ? (item.is_default ? '' : action('设为默认', 'default')) +
          action('换号', 'replace') + action('停用账户', 'disable', 'danger') : ''}
      </div></article>
      ${row.bank_files ? `<div class="row-actions">
        ${button('银行资料', 'bank_record', 'quiet', item.id)}
        ${button('授权书', 'mandate', 'quiet', item.id)}</div>` : ''}
      </div>`;
  });
  return `<section class="full-width bank-list">
    <header><strong>收款账户</strong>${manage ? button('新增账户', 'add-account') : ''}</header>
    ${items.join('') || '<p class="muted">暂无收款账户</p>'}
  </section>`;
}

function details(row) {
  const info = [['单位名称', row.name], ['单位简称', row.short_name], ['单位编码', row.code],
    ['往来类型', kinds[row.kind]], ['联系人', row.contact], ['负责人', row.owner]];
  if (row.kind === 'supplier') info.push(['供货类别',
    row.categories.map(c => c.name + (c.disabled ? '（已停用）' : '')).join('、')]);
  return `<dl class="details full-width">${info.map(([title, value]) =>
    `<div><dt>${title}</dt><dd>${escape(value || '—')}</dd></div>`).join('')}</dl>
    <div class="row-actions full-width">
      ${row.disabled ? retired : row.edit ? button('编辑资料', 'edit-party', 'primary') : ''}
      ${button('刷新资料', 'reload-party')}
      ${!row.disabled && row.disable ? button('停用单位', 'disable-party', 'danger') : ''}
    </div>
    ${row.license_files || row.bank_files ? `<div class="row-actions full-width party-files">
      ${row.license_files ? button('单位证照', 'party_license') : ''}
      ${row.bank_files ? button('单位银行资料', 'bank_record') + button('单位授权书', 'mandate') : ''}
    </div>` : ''}${accountList(row)}`;
}

export function parties({ me, api, app, dialog, showPage, modal, refresh, message, requestLeave }) {
  const has = key => me.access.includes(key);
  const canRead = has('customer.read') || has('party.read');
  const otherKinds = { supplier: kinds.supplier, forwarder: kinds.forwarder, other: kinds.other };
  let filters, current, dictionary, requestId = 0;
  let cursors = [''];
  const criteria = () => filters && Object.fromEntries(new FormData(filters));
  const context = control => ({ filters: criteria(), focus: captureContext(control), cursors });

  // The DOM is the only place a revealed number lives. Clear it before the next
  // request, including a still-authorized read, and invalidate delayed reveals.
  function conceal() {
    requestId++;
    const shown = dialog.querySelector('[data-action="hide-account"]');
    if (!shown) return;
    const text = shown.closest('article').querySelector('[data-tail]');
    text.textContent = '•••• ' + text.dataset.tail;
    shown.dataset.action = 'reveal-account';
    shown.textContent = '查看完整账号';
  }

  async function read(path, data, resume) {
    conceal();
    const version = requestId;
    let result;
    try {
      result = await api(path, data);
    } catch (err) {
      if (err.status === 409 && version !== requestId) return;
      throw err;
    }
    if (result.accessVersion !== me.accessVersion) {
      await refresh('权限或档案已变更', { filters: criteria(), resume });
      return;
    }
    if (version === requestId) return result;
  }

  async function search(pages = ['']) {
    let result;
    try {
      result = await read('parties/search', { ...criteria(), cursor: pages.at(-1) });
    } catch (err) {
      if (err.status === 409 && pages.length > 1 && filters.isConnected) {
        const rows = await search();
        if (rows) message('档案列表已变更，已从第一页重新查询');
        return rows;
      }
      throw err;
    }
    if (!result) return;
    cursors = pages;
    const list = app.querySelector('[data-list]');
    list.innerHTML = `<div class="facts">共 ${result.count} 家
      ${pages.length > 1 || result.next ? `<div class="row-actions">
        ${pages.length > 1 ? button('上一页', 'previous') : ''}第 ${pages.length} 页
        ${result.next ? button('下一页', 'next', 'secondary', result.next) : ''}</div>` : ''}
      </div>${listing(result.rows)}`;
    markScrollableTables(list);
    return result.rows;
  }

  async function show(state) {
    const add = `<div class="row-actions">
      ${has('customer.create') ? button('新增客户', 'add-customer', has('party.create') ? 'secondary' : 'primary') : ''}
      ${has('party.create') ? button('新增往来单位', 'add-party', 'primary') : ''}</div>`;
    const body = `<form class="filters" data-form="search" autocomplete="off">
      <label>搜索<input type="search" name="query" maxlength="128" placeholder="名称 / 简称 / 编码 / 类别 / 联系人 / 负责人"></label>
      <label>往来类型<select name="kind">${options({ '': '全部类型', ...kinds })}</select></label>
      <label>状态<select name="status">${options({ active: '在用', disabled: '已停用', '': '全部状态' })}</select></label>
      <button type="submit" class="button secondary">查询</button>${button('清除筛选', 'reset-search', 'quiet')}
    </form><div data-list></div>`;
    showPage('客户管理', panel('往来单位', canRead ? body : '<div class="empty muted">当前没有查看权限。</div>',
      has('category.manage') ? button('管理供货类别', 'categories') : ''), add);
    if (canRead) {
      filters = app.querySelector('.filters');
      for (const [key, value] of Object.entries(state.filters || {})) filters.elements.namedItem(key).value = value;
      filters.oninput = filters.onreset = () => {
        requestId++;
        cursors = [''];
        app.querySelector('[data-list] .facts .row-actions')?.remove();
      };
      const rows = await search(state.cursors);
      if (!rows) return;
      if (state.focus) restoreContext(state.focus);
      if (state.resume && rows.some(r => r.id === state.resume)) {
        const opener = app.querySelector(`[data-action="open-party"][data-id="${state.resume}"]`);
        opener.focus({ preventScroll: true });
        await openParty(opener, state.resume);
      }
    }
    if (state.categories && has('category.manage')) await manageCategories();
  }

  async function openParty(control, id) {
    if (savingAttachments(dialog)) return;
    const row = await read('parties/' + id, undefined, id);
    if (!row || !control.isConnected) return;
    // Recheck after the read: a file or a reason may have been added meanwhile.
    requestLeave(() => {
      current = row;
      modal('单位资料', details(row));
    });
  }

  function editor(title, content, action, submit, id = '') {
    modal(title, content, action, null, submit);
    const form = dialog.querySelector('form');
    form.autocomplete = 'off';
    form.dataset.id = id;
    form.dataset.key = crypto.randomUUID();
    return form;
  }

  async function manageCategories(control) {
    const result = await read('categories');
    if (!result || control && !control.isConnected) return;
    dictionary = result.rows;
    const items = dictionary.map(c => `<article class="category-row"><span>${escape(c.name)}</span>
      ${c.disabled ? retired : button('停用', 'disable-category', 'danger', c.id)}</article>`);
    editor('管理供货类别', `<div class="full-width">${field('新类别名称', 'name', true, 'autofocus')}</div>
      <div class="full-width">${items.join('') || '暂无供货类别'}</div>`, 'add-category', '新增类别');
  }

  async function profile(control, kind, row) {
    const owner = await ownerField(api, me, row?.owner_id, row?.owner);
    const customer = kind === 'customer';
    const choices = row ? { [kind]: kinds[kind] } : customer ? { customer: kinds.customer } : otherKinds;
    let tags = '';
    if (kind === 'supplier') {
      const result = await read('categories');
      if (!result) return;
      const checks = result.rows.filter(c => !c.disabled).map(c =>
        `<label><input type="checkbox" name="categories" value="${c.id}"
          ${row?.categories.some(link => link.id === c.id) ? 'checked' : ''}>${escape(c.name)}</label>`);
      if (checks.length) tags = `<div class="full-width" data-tags>供货类别<div class="object-list">${checks.join('')}</div></div>`;
    }
    if (!control.isConnected) return;
    const form = editor(row ? '编辑资料' : customer ? '新增客户' : '新增往来单位', `
      ${field(customer ? '客户名称' : '单位名称', 'name', true, 'autofocus')}
      ${field('单位简称', 'short_name', false)}
      ${field(customer ? '客户编码' : '单位编码', 'code', !!row, row ? '' : 'placeholder="留空自动生成"')}
      <label>${required('往来类型')}<select name="kind" required>${options(choices)}</select></label>
      ${field('联系人', 'contact', false)}${owner}${tags}`,
    row ? 'edit-party' : 'create-party', row ? '保存修改' : customer ? '保存客户' : '保存单位');
    if (row) {
      for (const key of ['name', 'short_name', 'code', 'contact']) form.elements.namedItem(key).value = row[key] || '';
    }
    if (tags) form.elements.kind.onchange = () => {
      form.querySelector('[data-tags]').hidden = form.elements.kind.value !== 'supplier';
    };
  }

  function accountEditor(action, item) {
    const title = item ? '更换收款账户' : '新增收款账户';
    const form = editor(title, heading(current) + (item ?
      `<p class="full-width">保存后将停用尾号 ${item.last_four} 的旧账户，原单据仍保留旧账户。</p>` : '') + `
      <label>${required('账户类型')}<select name="account_type" required>${options(types)}</select></label>
      ${field('户名', 'holder')}${field('银行账号', 'number', true, 'autocomplete="off" spellcheck="false"')}
      ${field('开户行', 'bank_name')}
      <label class="bank-default full-width"><input name="is_default" type="checkbox">设为默认收款账户</label>`,
    action, item ? '确认换号' : '保存账户', item?.id);
    const { account_type: type, holder, bank_name: bank, is_default: preferred, number } = form.elements;
    type.value = item?.account_type || 'corporate';
    holder.value = item ? item.holder : current.name;
    bank.value = item?.bank_name || '';
    preferred.checked = !!item?.is_default;
    type.onchange = () => {
      if (type.value === 'personal' && holder.value === current.name) holder.value = '';
      if (type.value === 'corporate' && !holder.value) holder.value = current.name;
    };
    number.focus();
  }

  async function act(control) {
    const { action, id } = control.dataset;
    if (action !== 'reveal-account') conceal();
    switch (action) {
      case 'hide-account': return;
      case 'reset-search':
        filters.reset();
        filters.elements.query.focus();
        return search();
      case 'next': return search([...cursors, id]);
      case 'previous': return search(cursors.slice(0, -1));
      case 'categories': return manageCategories(control);
      case 'disable-category': {
        const name = dictionary.find(item => item.id === id).name;
        return requestLeave(() => editor('停用供货类别', `<p class="full-width">停用「${escape(name)}」后不再推荐该类别，保留原有关联。</p>`,
          action, '确认停用', id));
      }
      case 'add-customer': return profile(control, 'customer');
      case 'add-party': return profile(control, 'supplier');
      case 'open-party': return openParty(control, id);
      case 'reload-party': return openParty(control, current.id);
      case 'party_license': case 'bank_record': case 'mandate': {
        const item = current.accounts?.find(account => account.id === id);
        const subject = heading(current) + (item ? `<p class="full-width">
          ${escape(item.holder)} · ${escape(item.bank_name)} · 尾号 ${item.last_four}</p>` : '');
        return attachments({ api, dialog, modal, me, subject, title: control.textContent,
          path: `attachments/party/${current.id}/${action}` + (item ? '/' + item.id : ''),
          back: button('返回单位资料', 'reload-party'),
          invalidate: () => refresh('登录状态或权限已变更', { filters: criteria(), resume: current.id }),
        });
      }
      case 'edit-party': return profile(control, current.kind, current);
      case 'disable-party':
        return editor('停用往来单位', heading(current) +
          '<p class="full-width">停用后，新单不再提供该单位及其账户。原单据与历史资料保留。</p>', action, '确认停用');
      case 'reveal-account': {
        const result = await read(`parties/${current.id}/accounts/${id}/reveal`, {}, current.id);
        if (!result || !control.isConnected) return;
        control.closest('article').querySelector('[data-tail]').textContent = result.number;
        control.dataset.action = 'hide-account';
        control.textContent = '隐藏账号';
        return;
      }
      case 'add-account': case 'replace-account': return accountEditor(action, current.accounts.find(item => item.id === id));
      case 'default-account': case 'disable-account': {
        const item = current.accounts.find(item => item.id === id);
        const text = `${escape(item.holder)} · ${escape(item.bank_name || '')} · 尾号 ${item.last_four}`;
        const disable = action === 'disable-account';
        return editor(disable ? '停用账户' : '设为默认账户', heading(current) + `<p class="full-width">${text}</p>
          <p class="full-width">${disable ? '新单不再提供此账户。' : '将替换原默认设置。'}历史单据不变。</p>`,
        action, disable ? '确认停用' : '确认设置', id);
      }
    }
  }

  async function save(form, data, trigger) {
    const { form: action, id, key } = form.dataset;
    if (action === 'search') return search();
    conceal();
    const state = context(trigger);
    data.key = key;
    if (action.endsWith('-category')) {
      await api(id ? `categories/${id}/disable` : 'categories', data);
      return refresh('供货类别已更新', { ...state, categories: true });
    }
    const create = action === 'create-party';
    if (!create) data.revision = current.revision;
    if (action.endsWith('-account')) {
      const path = `parties/${current.id}/accounts`;
      if (data.account_type) data.is_default = form.elements.is_default.checked;
      await api(id ? `${path}/${id}/${action.split('-')[0]}` : path, data);
      return refresh('收款账户已更新', { ...state, resume: current.id });
    }
    if (action === 'disable-party') {
      await api(`parties/${current.id}/disable`, data);
      return refresh('单位已停用', { ...state, cursors: [''] });
    }
    data.categories = data.kind === 'supplier' ? new FormData(form).getAll('categories') : [];
    data.owner ||= create ? me.id : current.owner_id;
    try {
      await api(create ? 'parties' : `parties/${current.id}/edit`, data);
    } catch (err) {
      if (err.status === 409 && err.message.includes('编码')) return showFieldError(form.elements.code, err.message);
      throw err;
    }
    await refresh(data.kind === 'customer' ? '客户已保存' : '单位已保存', state);
  }

  return { show, act, save };
}
