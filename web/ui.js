import mark from './mark.svg';

export const brand = `<div class="brand"><img src="${mark}" alt="" width="36" height="36">
  <span><strong>外贸财务</strong><small>财务工作台</small></span></div>`;

export function escape(value) {
  const node = document.createElement('span');
  node.textContent = value;
  return node.innerHTML;
}

export function button(label, action, style = 'secondary', id) {
  return `<button type="button" class="button ${style}" data-action="${action}"${id ? ` data-id="${id}"` : ''}>${label}</button>`;
}

export function required(label) {
  return `<span><span class="field-name">${label}</span><span class="required-marker" aria-hidden="true"></span></span>`;
}

export function panel(title, body, trailing = '') {
  return `<section class="panel"><header class="panel-heading"><h2>${title}</h2>${trailing}</header>${body}</section>`;
}

function group(caption, title, action, path, current) {
  return `<section class="nav-group"><p class="nav-caption">${caption}</p>
    <button class="nav-link" type="button" data-action="${action}" ${current === title ? 'aria-current="page"' : ''}>
      <svg viewBox="0 0 24 24" class="nav-icon" aria-hidden="true"><path d="${path}"/></svg>${title}
    </button></section>`;
}

export function workspace({ title, manager, name, role, primary = '', content }) {
  document.title = title + ' · 外贸财务';
  const users = 'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8v-1a7 7 0 0 1 14 0v1M16 4a4 4 0 0 1 0 8m2 2a7 7 0 0 1 4 6';
  const profile = 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8v-1a7 7 0 0 1 14 0v1';
  return `<a class="skip-link" href="#main-content">跳到主要内容</a>
    <aside class="sidebar">${brand}
      <nav aria-label="模块导航">
        ${manager ? group('系统管理', '人员管理', 'directory', users, title) : ''}
        ${group('个人中心', manager ? '我的账号' : title, 'personal', profile, title)}
      </nav>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="header-context">
          <div class="breadcrumb"><span>外贸财务</span><span aria-hidden="true">/</span><strong>${title}</strong></div>
          <div class="notice" role="status"></div>
        </div>
        <div class="session-controls"><strong>${escape(name)}</strong><span>${role}</span>
          ${button('退出登录', 'logout', 'quiet')}</div>
      </header>
      <main id="main-content" tabindex="-1">
        <header class="page-heading"><h1>${title}</h1>${primary}</header>
        ${content}
      </main>
    </div>`;
}
