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

function group(caption, links, current) {
  if (!links.length) return '';
  return `<section class="nav-group"><p class="nav-caption">${caption}</p>
    ${links.map(([title, action, path]) => `
      <button class="nav-link" type="button" data-action="${action}" ${current === title ? 'aria-current="page"' : ''}>
        <svg viewBox="0 0 24 24" class="nav-icon" aria-hidden="true"><path d="${path}"/></svg>${title}
      </button>`).join('')}</section>`;
}

export function table(title, columns, rows) {
  if (!rows.length) return '<div class="empty"><strong>暂无匹配的记录</strong></div>';
  return `<div class="table-wrap"><table aria-label="${title}"><thead><tr>
    ${columns.map(label => `<th scope="col">${label}</th>`).join('')}
    </tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

export const reviewSales = access => ['sale.read', 'sale.amount', 'customer.read', 'sale.approve'].every(k => access.includes(k));
export const reviewPurchases = access => ['purchase.read', 'purchase.amount', 'party.read',
  'purchase.download', 'purchase.approve'].every(k => access.includes(k));
export const newPurchase = access => access.includes('purchase.create') && access.includes('party.read');

export function workspace({ title, manager, access, name, role, primary = '', content }) {
  const trade = [];
  if (['customer.read', 'customer.create', 'party.read', 'party.create', 'category.manage'].some(key => access.includes(key))) {
    trade.push(['客户管理', 'customers', 'M4 4h16v16H4zM9 4v16M13 9h3m-3 5h3']);
  }
  if (access.includes('sale.read') || access.includes('sale.create') && access.includes('customer.read')) {
    trade.push(['销售订单', 'sales', 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4']);
  }
  const documents = [];
  if (access.includes('purchase.read') || newPurchase(access)) {
    documents.push(['采购管理', 'purchases', 'M3 5h3l2 10h10l3-7H7M9 19h1m7 0h1']);
  }
  if (access.includes('payment.read') || access.includes('payment.create')) {
    documents.push(['付款管理', 'payments', 'M3 5h18v14H3zM3 10h18M7 15h3']);
  }
  const shield = 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 12l3 3 5-6';
  document.title = title + ' · 外贸财务';
  const users = 'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8v-1a7 7 0 0 1 14 0v1M16 4a4 4 0 0 1 0 8m2 2a7 7 0 0 1 4 6';
  const profile = 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8v-1a7 7 0 0 1 14 0v1';
  return `<a class="skip-link" href="#main-content">跳到主要内容</a>
    <aside class="sidebar">${brand}
      <nav aria-label="模块导航">
        ${reviewSales(access) || reviewPurchases(access) || access.includes('payment.read')
          ? group('待办', [['工作台', 'workbench', 'M3 4h18v16H3zM3 9h18M8 9v11M12 14l2 2 4-4']], title) : ''}
        ${group('销售管理', trade, title)}
        ${group('业务单据', documents, title)}
        ${manager ? group('系统管理', [['人员管理', 'directory', users], ['权限管理', 'permissions', shield]], title) : ''}
        ${group('个人中心', [[title === '设置登录密码' ? title : '我的账号', 'personal', profile]], title)}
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

export async function ownerField(api, me, current = me.id, name = me.display_name) {
  if (me.role !== 'owner') return `<div class="read-field">负责人<strong>${escape(name)}</strong></div>`;
  const people = (await api('people')).filter(p => !p.disabled_at);
  const retained = people.some(p => p.id === current) ? '' :
    `<option value="${current}" selected>${escape(name)}（已停用）</option>`;
  return `<label>${required('负责人')}<select name="owner" required>${retained}
    ${people.map(p => `<option value="${p.id}" ${p.id === current ? 'selected' : ''}>
      ${escape(p.display_name)} · ${escape(p.login)}</option>`).join('')}</select></label>`;
}
