import './style.css';
import '../src/compact.css';
import '../src/ui-motion.css';
import { refreshFieldError, showFieldError, validateForm } from '../src/form-validation.mjs';
import { markScrollableTables } from '../src/table-layout.mjs';
import { captureContext, restoreContext } from '../src/ui-context.mjs';
import { playMotion } from '../src/ui-motion.mjs';
import { savingAttachments, unsavedAttachments } from './attachments.js';
import { parties } from './parties.js';
import { permissions } from './permissions.js';
import { trade } from './trade.js';
import { brand, button, escape, panel, required, workspace } from './ui.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const roles = { owner: '老板', finance: '财务', purchase: '采购', sales: '业务员' };
const actions = { create: '开通账号', init: '首次开通', disable: '停用', enable: '启用',
  role: '改岗', reset: '重置密码', password: '修改密码', recover: '恢复账号' };
const channel = new BroadcastChannel('account');
let generation = 0;
let me;
let people = [];
let trigger;
let area;
let noticeTimer;
let interrupted = false;

async function api(path, data, { headers, download } = {}) {
  const upload = data instanceof File;
  const response = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET', cache: 'no-store',
    headers: data ? { ...headers, 'X-TradeFinance': '1',
      'Content-Type': upload ? 'application/octet-stream' : 'application/json' } : headers,
    body: upload ? data : data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) {
    const fallback = response.status === 413 ? '文件超过服务上限' : '请求失败，请重试';
    const error = await response.json().catch(() => null);
    throw Object.assign(new Error(error?.error || fallback), { status: response.status });
  }
  const accessVersion = response.headers.get('X-TradeFinance-Access');
  if (download) return { blob: await response.blob(), accessVersion };
  const result = await response.json();
  if (accessVersion && !Array.isArray(result)) result.accessVersion = accessVersion;
  return result;
}

function password(label, name, fresh = true) {
  return `<div class="field"><label for="account-${name}">${required(label)}</label>
    <div class="secret"><input type="password" id="account-${name}" name="${name}"
      maxlength="128" autocomplete="${fresh ? 'new' : 'current'}-password"
      ${fresh ? 'minlength="15" placeholder="15 至 128 个字符"' : ''} required>
      <button class="button quiet" type="button" data-action="reveal" aria-label="显示${label}">显示</button>
    </div></div>`;
}

const formError = '<p class="form-error" hidden role="alert"></p>';

function message(text, error = false) {
  const container = dialog.open ? dialog : app;
  const alert = container.querySelector('.form-error');
  if (alert) {
    alert.hidden = !text || !error;
    alert.textContent = error ? text : '';
    if (error) return;
  }
  const box = container.querySelector('[role="status"]');
  if (!box) return;
  clearTimeout(noticeTimer);
  box.textContent = text;
  box.classList.toggle('error', error);
  if (text && !error) {
    playMotion(box, 'feedback');
    noticeTimer = setTimeout(() => { box.textContent = ''; }, 5500);
  }
}

function login() {
  document.title = '登录 · 外贸财务';
  app.innerHTML = `<main class="signin">${brand}
    <section class="panel"><header class="panel-heading"><h1>登录</h1></header>
      <form data-form="login" class="panel-body" novalidate>
        <div role="status"></div>
        <label>${required('账号')}<input name="login" autocomplete="username" autocapitalize="none" required maxlength="40"></label>
        ${password('密码', 'password', false)}${formError}
        <button class="button primary" type="submit">登录</button>
        ${button('忘记密码？', 'help', 'quiet')}
      </form>
    </section></main>`;
}

function credentials() {
  return `<div class="full-width">${password('当前密码', 'current', false)}</div>
    ${password('新密码', 'password')}${password('确认新密码', 'repeat')}
    <p class="full-width muted">保存后，所有设备都需重新登录。</p>`;
}

function showPage(title, content, primary) {
  app.innerHTML = workspace({ title, content, primary, name: me.display_name, role: roles[me.role],
    access: me.access, manager: me.role === 'owner' && !me.must_change });
}

function personal() {
  if (me.must_change) {
    showPage('设置登录密码', panel('首次登录', `
      <form data-form="password" class="panel-body" novalidate>
        <div class="form-grid"><p class="full-width muted">请将临时密码更换为本人使用的新密码。</p>
          ${credentials()}</div>${formError}
        <div class="dialog-actions"><button class="button primary" type="submit">保存并重新登录</button></div>
      </form>`));
    return;
  }
  showPage('我的账号', panel('账号信息', `<div class="panel-body">
    <dl class="details"><div><dt>姓名</dt><dd>${escape(me.display_name)}</dd></div>
    <div><dt>账号</dt><dd>${escape(me.login)}</dd></div><div><dt>岗位</dt><dd>${roles[me.role]}</dd></div></dl>
    </div>`), button('修改密码', 'password', 'primary'));
}

function roleOptions(current) {
  return Object.entries(roles).map(([key, name]) =>
    `<option value="${key}" ${key === current ? 'selected' : ''}>${name}</option>`).join('');
}

function directory(previous) {
  const active = people.filter(p => !p.disabled_at).length;
  const filters = `<form class="filters" data-form="filters" autocomplete="off">
    <label>搜索<input name="query" type="search" placeholder="姓名 / 账号"></label>
    <div class="field"><label for="filter-role">岗位</label>
      <select id="filter-role" name="role"><option value="">全部岗位</option>${roleOptions()}</select></div>
    <div class="field"><label for="filter-status">账号状态</label>
      <select id="filter-status" name="status"><option value="">全部状态</option>
        <option>正常</option><option>待改密</option><option>已停用</option></select></div>
    <button class="button secondary" type="submit">查询</button>
    ${button('清除筛选', 'clear-filters', 'quiet')}
  </form>`;
  showPage('人员管理', panel('人员列表', filters + '<div data-filter-results></div>',
    `<span class="muted">在用 ${active} 人 · 已停用 ${people.length - active} 人</span>`),
  button('开通账号', 'create', 'primary'));
  const form = app.querySelector('.filters');
  form.oninput = event => { if (!event.isComposing) rows(form); };
  form.oncompositionend = () => rows(form);
  if (previous) {
    for (const [name, value] of previous.filters) form.elements.namedItem(name).value = value;
  }
  rows(form);
  if (previous) {
    const row = app.querySelector(`tr[data-id="${previous.id}"]`);
    const fallback = row ? previous.next && row.querySelector(`[data-action="${previous.next}"]`) : form.elements.query;
    restoreContext(previous.focus, fallback);
  }
}

function status(person) {
  return person.disabled_at ? '已停用' : person.must_change ? '待改密' : '正常';
}

function rows(form) {
  const filters = Object.fromEntries(new FormData(form));
  const term = filters.query.trim().toLowerCase();
  const filtered = people.filter(p =>
    (!filters.role || p.role === filters.role) && (!filters.status || status(p) === filters.status) &&
    [p.display_name, p.login].some(value => value.toLowerCase().includes(term)));
  const results = app.querySelector('[data-filter-results]');
  results.innerHTML = filtered.length ? `<div class="table-wrap"><table aria-label="人员列表">
    <thead><tr>${['姓名', '账号', '岗位', '账号状态', '操作'].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${filtered.map(p => `<tr data-id="${p.id}">
      <th scope="row">${escape(p.display_name)}${p.id === me.id ? '（我）' : ''}</th>
      <td>${escape(p.login)}</td>
      <td>${roles[p.role]}</td>
      <td><span class="badge ${p.disabled_at ? 'off' : p.must_change ? 'pending' : 'active'}">${status(p)}</span></td>
      <td><div class="row-actions">${button('改岗', 'role', 'secondary', p.id)}
        ${!p.disabled_at && p.id !== me.id ? button('重置密码', 'reset', 'secondary', p.id) : ''}
        ${button('记录', 'history', 'secondary', p.id)}
        ${p.disabled_at ? button('启用', 'enable', 'secondary', p.id) : button('停用', 'disable', 'danger', p.id)}
      </div></td>
    </tr>`).join('')}</tbody></table></div>` :
    '<div class="empty"><strong>暂无匹配的人员</strong><p>可清除或调整筛选条件。</p></div>';
  markScrollableTables(results);
  return filtered.length;
}

const initialValues = new WeakMap();
const values = form => JSON.stringify([...new FormData(form)]);

function businessModal(...args) {
  modal(...args);
  const form = dialog.querySelector('form');
  // Editors prefill dates, owners, amounts and checkboxes immediately after opening.
  if (form.dataset.form) queueMicrotask(() => initialValues.set(form, values(form)));
}

function requestLeave(leave) {
  if (savingAttachments(dialog) || dialog.querySelector('[role=alertdialog]')) return;
  const form = dialog.querySelector('form');
  if (initialValues.has(form)) {
    if (form.querySelector('[type=submit]:disabled')) return message('正在保存，请稍后再关闭', true);
    if (initialValues.get(form) === values(form) && !unsavedAttachments(dialog)) return leave();
  } else if (!unsavedAttachments(dialog)) return leave();

  // Keep the original form mounted. A forced session refresh removes both dialogs.
  const prompt = document.createElement('dialog');
  prompt.setAttribute('role', 'alertdialog');
  prompt.setAttribute('aria-labelledby', 'discard-title');
  prompt.className = 'discard';
  prompt.innerHTML = `<h2 id="discard-title">放弃未保存的修改？</h2>
    <div class="dialog-actions">
      <button type="button" class="button primary" autofocus>继续编辑</button>
      <button type="button" class="button danger">放弃修改</button>
    </div>`;
  const [keep, discard] = prompt.querySelectorAll('button');
  function dismiss() {
    prompt.close();
    prompt.remove();
  }
  prompt.oncancel = event => {
    event.preventDefault();
    dismiss();
  };
  keep.onclick = dismiss;
  discard.onclick = () => {
    dismiss();
    leave();
  };
  dialog.append(prompt);
  prompt.showModal();
}

function close({ reset = false } = {}) {
  if (savingAttachments(dialog)) {
    if (!reset) return;
    // Never keep a queue or its filenames alive across a session/access refresh.
    interrupted = true;
  }
  dialog.close();
  dialog.replaceChildren();
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  trigger = undefined;
}

function clear() {
  generation++;
  clearTimeout(noticeTimer);
  me = null;
  people = [];
  area?.stop?.();
  area = undefined;
  trigger = undefined;
  close({ reset: true });
  app.replaceChildren();
  markScrollableTables(app);
}

async function load(note = '', { profile, previous, page, state } = {}) {
  clear();
  const version = generation;
  try {
    const account = await api('me');
    if (version !== generation) return;
    if (page) {
      me = account;
      // In-flight replies may outlive this page, including after a login in another tab.
      const current = async (...args) => {
        const result = await api(...args);
        if (generation !== version) throw new Error('页面已关闭');
        return result;
      };
      const refresh = (note, next) => load(note, { page, state: { ...next, user: account.id } });
      const module = { permissions, customers: parties, sales: trade, purchases: trade, payments: trade, workbench: trade }[page];
      area = module({ me, api: current, app, dialog, showPage, refresh, message, page, requestLeave,
        modal: page === 'permissions' ? modal : businessModal });
      await area.show(state?.user === account.id ? state : {});
      if (version === generation) message(note);
      return;
    }
    const list = !profile && account.role === 'owner' && !account.must_change ? await api('people') : null;
    if (generation !== version) return;
    me = account;
    if (list) {
      people = list;
      directory(previous?.owner === account.id ? previous : null);
    } else personal();
    message(note);
  } catch (err) {
    if (generation !== version) return;
    if (page) return load(err.status === 403 ? '登录状态或权限已变更' : '读取失败，请重新打开后核对');
    login();
    if (err.status === 401) message(note);
    else message('暂时无法读取账号，请重新登录。', true);
  } finally {
    if (interrupted && version === generation) {
      interrupted = false;
      // A resumed party may have a long account list. Show this warning first.
      if (dialog.open) {
        const alert = dialog.querySelector('.form-error');
        alert.classList.add('full-width');
        dialog.querySelector('.form-grid').prepend(alert);
      }
      message('附件保存已中断，请重新打开原记录核对保存结果。', true);
    }
  }
}

function rolePicker(current) {
  return `<div class="field"><label for="position">${required('岗位')}</label>
    <select id="position" name="role" required ${current ? 'autofocus' : ''}>
      <option value="">请选择岗位</option>${roleOptions(current)}
    </select></div><p class="full-width muted">老板可管理全部人员，请核实后授权。${current ? '改岗将收回个人允许和单笔授权，单独禁止保留。' : ''}</p>`;
}

function modal(title, content, action = '', target, submit = actions[action]) {
  // A permission refresh can replace the opener with a newly focused button.
  if (!trigger?.isConnected) trigger = document.activeElement;
  const subject = target ? `<div class="read-field">姓名 / 账号<strong>${escape(target.display_name)} · ${escape(target.login)}</strong></div>` : '';
  dialog.innerHTML = `<header class="dialog-heading"><h2 id="dialog-title">${title}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="关闭窗口">×</button></header>
    <div class="dialog-body"><form data-form="${action}" data-id="${target?.id || ''}" novalidate>
      <div class="form-grid">${subject}${content}</div>${formError}
      <div class="dialog-actions">
        ${button(action ? '取消' : '关闭', 'close', 'quiet')}
        ${action ? `<button type="submit" class="button ${['disable', 'delete-sale', 'void-sale', 'delete-purchase', 'void-purchase', 'delete-payment', 'void-payment', 'close-payment', 'disable-party', 'disable-account', 'disable-category'].includes(action) ? 'danger solid' : 'primary'}">
          ${action === 'password' ? '保存并重新登录' : submit}</button>` : ''}
      </div>
    </form></div>`;
  dialog.showModal();
  dialog.scrollTop = 0;
}

function state(row) {
  return row ? `${roles[row.role]} · ${status(row)}` : '';
}

async function act(control) {
  const key = control.dataset.action;
  const target = people.find(p => p.id === control.dataset.id);
  const temporary = () => `${password('临时密码', 'password')}${password('确认临时密码', 'repeat')}
    <p class="full-width muted">临时密码 24 小时内有效，请通过安全渠道单独交给本人。首次登录须改密。</p>`;
  if (!dialog.open) trigger = control;
  switch (key) {
    case 'reveal': {
      const input = control.parentElement.querySelector('input');
      input.type = input.type === 'password' ? 'text' : 'password';
      control.textContent = input.type === 'password' ? '显示' : '隐藏';
      control.setAttribute('aria-label', control.textContent + input.labels[0].querySelector('.field-name').textContent);
      break;
    }
    case 'clear-filters':
      control.form.reset();
      rows(control.form);
      control.form.elements.query.focus();
      break;
    case 'customers': case 'workbench': case 'purchases': case 'payments': case 'sales': case 'permissions':
      await load('', { page: key });
      app.querySelector('main')?.focus();
      break;
    case 'directory': case 'personal':
      if (!control.hasAttribute('aria-current')) {
        await load('', { profile: key === 'personal' });
        app.querySelector('main')?.focus();
      }
      break;
    case 'help':
      modal('恢复账号', '<p class="full-width">请联系老板核实身份并重置临时密码。老板本人忘记密码时，请联系系统运维人员办理账号恢复。</p>');
      break;
    case 'logout':
      await api('logout', {});
      channel.postMessage('changed');
      await load('已安全退出');
      break;
    case 'create':
      modal(actions[key], `<label>${required('姓名')}<input name="name" maxlength="50" required autofocus></label>
        <label>${required('账号')}<input name="login" autocomplete="off" maxlength="40" placeholder="3 至 40 位，以字母或数字开头" required></label>
        ${rolePicker()}${temporary()}`, key);
      break;
    case 'password': modal('修改密码', credentials(), key); break;
    case 'role': modal('更改岗位', rolePicker(target.role), key, target); break;
    case 'reset': modal('重置密码', '<p class="full-width">重置后该人员的所有登录将立即失效。</p>' + temporary(), key, target); break;
    case 'disable': modal('停用账号', '<p class="full-width">该人员将立即从所有设备退出，历史记录保留。</p>', key, target); break;
    case 'enable': modal('启用账号', '<p class="full-width">启用后需要重新登录，原会话不会恢复。</p>', key, target); break;
    case 'history': {
      const list = await api(`people/${target.id}/history`);
      if (!people.includes(target) || dialog.open) return;
      trigger = control;
      modal('操作记录', list.map(event => `<article class="full-width">
        <strong>${actions[event.action.slice(8)]}</strong>
        <p>${event.before_state ? state(event.before_state) + ' → ' : ''}${state(event.after_state)}</p>
        <span class="muted">${escape(event.actor)}（${escape(event.login)}） · ${new Date(event.occurred_at).toLocaleString('zh-CN')}</span>
        </article>`).join(''), '', target);
      break;
    }
    default: await area?.act(control);
  }
}

async function save(form) {
  const action = form.dataset.form;
  if (action === 'filters') return message(`找到 ${rows(form)} 条记录。`);
  if (!validateForm(form)) return;
  const data = Object.fromEntries(new FormData(form));
  if (area) return area.save(form, data, trigger);
  if (Object.hasOwn(data, 'repeat')) {
    if (data.password !== data.repeat) return showFieldError(form.elements.repeat, '两次输入的密码不一致');
    delete data.repeat;
  }
  const target = people.find(p => p.id === form.dataset.id);
  if (action === 'role' && data.role === target.role) return showFieldError(form.elements.role, '请选择新的岗位');
  if (target) data.revision = target.revision;
  const path = target ? `people/${target.id}/${action}` : action === 'create' ? 'people' : action;
  // Only restore list context after this user's own successful edit. Never
  // carry a query in browser history, storage, or across an identity change.
  const previous = target && {
    owner: me.id, id: target.id, filters: new FormData(app.querySelector('.filters')),
    focus: captureContext(trigger), next: { disable: 'enable', enable: 'disable' }[action],
  };
  const version = generation;
  await api(path, data);
  if (version !== generation) return;
  if (['login', 'password'].includes(action) || target?.id === me?.id) channel.postMessage('changed');
  await load(action === 'login' ? '' : action === 'password' ? '密码已更新，请重新登录' : '人员信息已更新', { previous });
}

async function run(control, task) {
  if (!control || control.disabled) return;
  const version = generation;
  control.disabled = true;
  message('');
  try {
    await task();
  } catch (err) {
    // A redraw can remove the button without ending this page's session.
    if (version !== generation) return;
    if (me && [401, 403].includes(err.status)) await load('登录状态或权限已变更');
    else if (control.isConnected) message(err.status ? err.message : '网络异常，请刷新后核实操作结果', true);
  } finally {
    control.disabled = false;
  }
}

document.addEventListener('click', event => {
  const control = event.target.closest('button[data-action]');
  if (control?.dataset.action === 'close') return requestLeave(close);
  if (control) run(control, () => act(control));
});
document.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, () => save(event.target));
});
document.addEventListener('input', event => refreshFieldError(event.target));
dialog.addEventListener('cancel', event => {
  // A native file picker also emits a bubbling cancel on its input.
  if (event.target !== dialog) return;
  event.preventDefault();
  requestLeave(close);
});
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', () => load());
channel.onmessage = () => load();
