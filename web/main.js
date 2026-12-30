import mark from './mark.svg';

const app = document.querySelector('#app');
const dialog = document.querySelector('dialog');
const roles = { owner: '老板', finance: '财务', purchase: '采购', sales: '业务员' };
const actions = { create: '开通账号', init: '首次开通', disable: '停用', enable: '启用',
  role: '改岗', reset: '重置密码', password: '修改密码', recover: '恢复账号' };
const brand = `<div class="brand"><img src="${mark}" alt="">TradeFinance</div>`;
const channel = new BroadcastChannel('account');
let generation = 0;
let me;
let people = [];

function escape(value) {
  const node = document.createElement('span');
  node.textContent = value;
  return node.innerHTML;
}

async function api(path, data) {
  const response = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET', cache: 'no-store',
    headers: data ? { 'Content-Type': 'application/json', 'X-TradeFinance': '1' } : {},
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function password(label, name, fresh = true) {
  return `<label>${label}<span class="secret"><input type="password" name="${name}"
    maxlength="128" autocomplete="${fresh ? 'new' : 'current'}-password"
    ${fresh ? 'minlength="15" placeholder="15 至 128 个字符"' : ''} required>
    <button type="button" data-action="reveal" aria-label="显示${label}">显示</button></span></label>`;
}

function message(text, error = false) {
  const box = (dialog.open ? dialog : app).querySelector('[role="status"]');
  if (box) {
    box.textContent = text;
    box.classList.toggle('error', error);
  }
}

function login() {
  app.innerHTML = `<div class="signin">
    <section class="art">${brand}<h1>外贸财务工作台</h1></section>
    <section class="entry"><form data-form="login">
      <h2>登录</h2>
      <label>账号<input name="login" autocomplete="username" autocapitalize="none" required maxlength="40"></label>
      ${password('密码', 'password', false)}
      <div role="status"></div>
      <button class="primary">登录</button>
      <button class="link" type="button" data-action="help">忘记密码？</button>
    </form></section></div>`;
}

function credentials() {
  return `${password('当前密码', 'current', false)}
    ${password('新密码', 'password')}${password('确认新密码', 'repeat')}
    <p>保存后，所有设备都需重新登录。</p>`;
}

function header() {
  return `<header>${brand}<div class="operator"><span>${escape(me.display_name)} · ${roles[me.role]}</span>
    <button data-action="logout">退出登录</button></div></header>`;
}

function personal() {
  if (me.must_change) {
    app.innerHTML = `${header()}<section class="panel narrow">
      <h1>设置登录密码</h1><p>请先将临时密码更换为本人使用的新密码。</p>
      <form data-form="password">${credentials()}<div role="status"></div>
      <button class="primary">保存并重新登录</button></form></section>`;
    return;
  }
  app.innerHTML = `${header()}<section class="panel narrow">
    <h1>我的账号</h1>
    <dl><dt>姓名</dt><dd>${escape(me.display_name)}</dd>
    <dt>账号</dt><dd>${escape(me.login)}</dd><dt>岗位</dt><dd>${roles[me.role]}</dd></dl>
    <button class="primary" data-action="password">修改密码</button>
    <div role="status"></div></section>`;
}

function directory() {
  const active = people.filter(p => !p.disabled_at).length;
  app.innerHTML = `${header()}<section class="workspace">
    <div class="title"><div><h1>人员管理</h1>
    <p>在用 ${active} 人 <span>·</span> 已停用 ${people.length - active} 人</p></div>
    <button class="primary" data-action="create">＋ 开通账号</button></div>
    <div class="panel">
      <div class="toolbar"><input type="search" aria-label="搜索人员" placeholder="搜索姓名或账号">
        <button data-action="password">修改我的密码</button></div>
      <div role="status"></div>
      <div class="columns"><span>姓名 / 账号</span><span>岗位</span><span>账号状态</span><span>操作</span></div>
      <ul></ul>
    </div></section>`;
  rows();
  app.querySelector('input').oninput = event => rows(event.target.value.trim().toLowerCase());
}

function rows(query = '') {
  const filtered = people.filter(p => (p.display_name + ' ' + p.login).toLowerCase().includes(query));
  app.querySelector('ul').innerHTML = filtered.map(p => `
    <li data-id="${p.id}">
      <div><strong>${escape(p.display_name)}${p.id === me.id ? '（我）' : ''}</strong>
        <small>${escape(p.login)}</small></div>
      <span>${roles[p.role]}</span>
      <span class="badge ${p.disabled_at ? 'off' : p.must_change ? 'waiting' : ''}">
        ${p.disabled_at ? '已停用' : p.must_change ? '待改密' : '正常'}</span>
      <div class="buttons">
        <button data-action="role">改岗</button>
        ${!p.disabled_at && p.id !== me.id ? '<button data-action="reset">重置密码</button>' : ''}
        <button data-action="history">记录</button>
        ${p.disabled_at ? '<button data-action="enable">启用</button>' :
    '<button class="danger" data-action="disable">停用</button>'}
      </div>
    </li>`).join('') || '<li>没有匹配的人员</li>';
}

function close() {
  dialog.close();
  dialog.replaceChildren();
}

function clear() {
  generation++;
  me = null;
  people = [];
  close();
  app.replaceChildren();
}

async function load(note = '') {
  clear();
  const version = generation;
  try {
    const account = await api('me');
    const list = account.role === 'owner' && !account.must_change ? await api('people') : null;
    if (generation !== version) return;
    me = account;
    if (list) {
      people = list;
      directory();
    } else personal();
    message(note);
  } catch (err) {
    if (generation !== version) return;
    login();
    if (err.status === 401) message(note);
    else message('暂时无法读取账号，请重新登录。', true);
  }
}

function rolePicker(current) {
  return `<label>岗位<select name="role" required><option value="">请选择岗位</option>
    ${Object.entries(roles).map(([key, name]) =>
    `<option value="${key}" ${key === current ? 'selected' : ''}>${name}</option>`).join('')}
    </select></label><small>老板可管理全部人员，请核实后授权。</small>`;
}

function modal(title, content, action = '', target) {
  dialog.innerHTML = `<h2 id="dialog-title">${title}</h2>
    <form data-form="${action}" data-id="${target?.id || ''}">
      ${target ? `<p class="subject">${escape(target.display_name)} · ${escape(target.login)}</p>` : ''}
      ${content}<div role="status"></div>
      <footer><button type="button" data-action="close">${action ? '取消' : '关闭'}</button>
      ${action ? `<button class="${action === 'disable' ? 'stop' : 'primary'}">
        ${action === 'password' ? '保存并重新登录' : actions[action]}</button>` : ''}</footer>
    </form>`;
  dialog.showModal();
}

function state(row) {
  return row ? `${roles[row.role]} · ${row.disabled_at ? '已停用' : row.must_change ? '待改密' : '正常'}` : '';
}

async function act(button) {
  const key = button.dataset.action;
  const target = people.find(p => p.id === button.closest('li')?.dataset.id);
  const temporary = () => `${password('临时密码', 'password')}${password('确认临时密码', 'repeat')}
    <p>临时密码 24 小时内有效，请通过安全渠道单独交给本人。首次登录须改密。</p>`;
  switch (key) {
    case 'reveal': {
      const input = button.previousElementSibling;
      input.type = input.type === 'password' ? 'text' : 'password';
      button.textContent = input.type === 'password' ? '显示' : '隐藏';
      button.setAttribute('aria-label', button.textContent + button.closest('label').firstChild.textContent);
      break;
    }
    case 'close': close(); break;
    case 'help':
      modal('恢复账号', '<p>请联系老板核实身份并重置临时密码。老板本人忘记密码时，请联系系统运维人员办理账号恢复。</p>');
      break;
    case 'logout':
      await api('logout', {});
      channel.postMessage('changed');
      await load('已安全退出');
      break;
    case 'create':
      modal(actions[key], `<label>姓名<input name="name" maxlength="50" required></label>
        <label>账号<input name="login" autocomplete="off" maxlength="40" placeholder="3 至 40 位，以字母或数字开头" required></label>
        ${rolePicker()}${temporary()}`, key);
      break;
    case 'password': modal('修改密码', credentials(), key); break;
    case 'role': modal('更改岗位', rolePicker(target.role), key, target); break;
    case 'reset': modal('重置密码', '<p>重置后该人员的所有登录将立即失效。</p>' + temporary(), key, target); break;
    case 'disable': modal('停用账号', '<p>该人员将立即从所有设备退出，历史记录保留。</p>', key, target); break;
    case 'enable': modal('启用账号', '<p>启用后需要重新登录，原会话不会恢复。</p>', key, target); break;
    case 'history': {
      const list = await api(`people/${target.id}/history`);
      if (!people.includes(target)) return;
      modal('操作记录', list.map(event => `<article>
        <strong>${actions[event.action.slice(8)]}</strong>
        <p>${event.before_state ? state(event.before_state) + ' → ' : ''}${state(event.after_state)}</p>
        <small>${escape(event.actor)}（${escape(event.login)}） · ${new Date(event.occurred_at).toLocaleString('zh-CN')}</small>
        </article>`).join(''), '', target);
    }
  }
}

async function save(form) {
  const data = Object.fromEntries(new FormData(form));
  const action = form.dataset.form;
  if (Object.hasOwn(data, 'repeat')) {
    if (data.password !== data.repeat) return message('两次输入的密码不一致', true);
    delete data.repeat;
  }
  const target = people.find(p => p.id === form.dataset.id);
  if (action === 'role' && data.role === target.role) return message('请选择新的岗位', true);
  if (target) data.revision = target.revision;
  const path = target ? `people/${target.id}/${action}` : action === 'create' ? 'people' : action;
  await api(path, data);
  if (['login', 'password'].includes(action) || target?.id === me?.id) channel.postMessage('changed');
  await load(action === 'login' ? '' : action === 'password' ? '密码已更新，请重新登录' : '人员信息已更新');
}

async function run(button, task) {
  if (button.disabled) return;
  button.disabled = true;
  message('');
  try {
    await task();
  } catch (err) {
    if (!button.isConnected) return;
    if (me && [401, 403].includes(err.status)) await load('登录状态或权限已变更');
    else message(err.status ? err.message : '网络异常，请刷新后核实操作结果', true);
  } finally {
    button.disabled = false;
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (button) run(button, () => act(button));
});
document.addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter || event.target.querySelector('button:not([type])'), () => save(event.target));
});
dialog.addEventListener('cancel', close);
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', () => load());
channel.onmessage = () => load();
