import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';

const origin = process.env.TF_ORIGIN;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const ownerPassword = readFileSync(0, 'utf8');
const secret = () => randomBytes(24).toString('base64url');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.locator(`input[name="${name}"]`);

async function signIn(page, name, password) {
  await field(page, 'login').fill(name);
  await field(page, 'password').fill(password);
  await button(page, '登录').click();
}

async function signOut(page) {
  await button(page, '退出登录').click();
  await expect(field(page, 'login')).toBeVisible();
}

async function create(page, name, login, role) {
  await button(page, '开通账号').click();
  const dialog = page.getByRole('dialog');
  const password = secret();
  await field(dialog, 'name').fill(name);
  await field(dialog, 'login').fill(login);
  await dialog.locator('select').selectOption(role);
  await field(dialog, 'password').fill(password);
  await field(dialog, 'repeat').fill(password);
  await button(dialog, '开通账号').click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: login })).toContainText('待改密');
  return password;
}

async function activate(page, login, password, landing = '我的账号') {
  await signIn(page, login, password);
  await expect(page.getByRole('heading', { name: '设置登录密码' })).toBeVisible();
  const fresh = secret();
  await field(page, 'current').fill(password);
  await field(page, 'password').fill(fresh);
  await field(page, 'repeat').fill(fresh);
  await button(page, '保存并重新登录').click();
  await expect(field(page, 'login')).toBeVisible();
  await signIn(page, login, fresh);
  await expect(page.getByRole('heading', { name: landing })).toBeVisible();
  return fresh;
}

function scenario(name, check) {
  test(name, async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', () => errors.push('page error'));
    await page.goto(origin);
    await expect(field(page, 'login')).toBeVisible();
    await expect(page.locator('nav, table, .session-controls')).toHaveCount(0);
    await signIn(page, 'director', ownerPassword);
    await expect(page.getByRole('heading', { name: '人员管理' })).toBeVisible();
    await check(page);
    assert.deepEqual(errors, []);
  });
}

test('发布物只包含正式入口及其资源', () => {
  const files = readdirSync('dist', { recursive: true, withFileTypes: true }).filter(f => !f.isDirectory());
  const sources = files.map(file => {
    assert.ok(file.isFile());
    const path = file.parentPath + '/' + file.name;
    assert.match(path, /^dist\/(index\.html|assets\/(index-[\w-]+\.(js|css)|mark-[\w-]+\.svg))$/);
    return readFileSync(path, 'utf8');
  }).join('');
  assert.ok(sources.includes('人员管理') && sources.includes('临时密码'));
  assert.doesNotMatch(sources, /trade-finance-demo|localStorage|indexedDB|sessionStorage|试用|演示|教学|切换身份|样例|模拟数据|demo-session|demo-management|harbour|data-role=/);
});

scenario('只有老板也能建客户和销售草稿、查回并打开权限管理', async page => {
  await expect(page.locator('tbody tr')).toHaveCount(1);
  const dialog = page.getByRole('dialog');
  await button(page, '客户管理').click();
  await button(page, '新增客户').click();
  await field(dialog, 'name').fill('蓝港贸易');
  await field(dialog, 'code').fill('BLUE');
  await field(dialog, 'contact').fill('林女士');
  await button(dialog, '保存客户').click();
  await expect(page.locator('tbody')).toContainText('林女士');
  await button(page, '销售订单').click();
  await button(page, '新增销售草稿').click();
  await dialog.locator('[name=customer]').selectOption({ label: '蓝港贸易 · BLUE' });
  await field(dialog, 'amount').fill('345.67');
  await field(dialog, 'description').fill('阀门');
  await button(dialog, '保存草稿').click();
  await expect(page.locator('tbody')).toContainText('345.67');
  await expect(page.locator('tbody')).toContainText('蓝港贸易');
  await button(page, '权限管理').click();
  await expect(page.getByRole('table', { name: '操作权限' })).toBeVisible();
  await expect(page.locator('[name=kind] option[value=person]')).toBeDisabled();
  await expect(page.locator('tbody .active')).toHaveCount(0);
  await expect(page.locator('.unavailable')).toContainText('未开放');
  await expect(page.locator('.unavailable button')).toHaveCount(0);
});

scenario('老板区分同名供应商、保留冲突输入、调整供货类别并换号', async page => {
  await expect(page.locator('tbody tr')).toHaveCount(1);
  const dialog = page.getByRole('dialog');
  const rows = page.locator('tbody tr');
  const supplier = rows.filter({ hasText: 'MT-1' });
  await button(page, '客户管理').click();
  await button(page, '管理供货类别').click();
  for (const tag of ['接头', '铜管']) {
    await field(dialog, 'name').fill(tag);
    await button(dialog, '新增类别').click();
    await expect(dialog.locator('article')).toContainText([tag]);
  }
  await page.keyboard.press('Escape');
  for (const code of ['MT-1', ' mt-1 ']) {
    await button(page, '新增往来单位').click();
    await field(dialog, 'name').fill('明途制造');
    await field(dialog, 'short_name').fill('明途');
    await field(dialog, 'code').fill(code);
    await field(dialog, 'contact').fill('陈先生');
    await dialog.getByRole('checkbox', { name: '铜管' }).check();
    await dialog.getByRole('checkbox', { name: '接头' }).check();
    await button(dialog, '保存单位').click();
    if (code !== 'MT-1') {
      await expect(dialog.getByRole('alert')).toContainText('编码已使用');
      await expect(field(dialog, 'code')).toBeFocused();
      await expect(field(dialog, 'name')).toHaveValue('明途制造');
      await expect(dialog.getByRole('checkbox', { name: '铜管' })).toBeChecked();
      await field(dialog, 'code').fill('');
      await button(dialog, '保存单位').click();
    }
    await expect(dialog).not.toBeVisible();
  }
  const search = page.getByRole('searchbox');
  await page.locator('select[name=kind]').selectOption('supplier');
  await search.fill('铜管');
  await button(page, '查询').click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('tbody')).toContainText('WL-');
  await button(supplier, '查看').click();
  await button(dialog, '编辑资料').click();
  await field(dialog, 'short_name').fill('明途北厂');
  await dialog.getByRole('checkbox', { name: '铜管' }).uncheck();
  await button(dialog, '保存修改').click();
  await expect(rows).toHaveCount(1);
  await expect(rows).not.toContainText('MT-1');
  await expect(search).toHaveValue('铜管');
  await search.fill('明途北厂');
  await button(page, '查询').click();
  await button(supplier, '查看').click();
  await expect(dialog).toContainText('接头');
  await expect(dialog).not.toContainText('铜管');
  await button(dialog, '新增账户').click();
  await field(dialog, 'number').fill('0011223344556677');
  await field(dialog, 'bank_name').fill('东城支行');
  await dialog.getByRole('checkbox').check();
  await button(dialog, '保存账户').click();
  await expect(dialog).toContainText('•••• 6677');
  await expect(dialog).not.toContainText('00112233');
  await button(dialog, '换号').click();
  await expect(field(dialog, 'number')).toHaveValue('');
  await field(dialog, 'number').fill('0000555544442222');
  await button(dialog, '确认换号').click();
  const old = dialog.locator('article').filter({ hasText: '6677' });
  await expect(old).toContainText('已停用');
  await expect(old.getByRole('button')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await expect(dialog.locator('article').filter({ hasText: '2222' })).toContainText('默认');
  await button(dialog, '查看完整账号').click();
  await expect(dialog).toContainText('0000555544442222');
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toContainText('0000555544442222');
  await expect(button(supplier, '查看')).toBeFocused();
});

scenario('老板开通员工、强制首登改密、同浏览器换人并返回旧页面', async page => {
  const finance = await create(page, '财务甲', 'finance1', 'finance');
  const sales = await create(page, '业务甲', 'staff1', 'sales');
  await page.getByRole('searchbox').fill('finance1');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await button(page.locator('tbody'), '改岗').click();
  await expect(page.getByRole('dialog')).toContainText('财务甲');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('searchbox')).toHaveValue('finance1');
  await signOut(page);
  await expect(page.locator('nav, table, [type=search], dialog *')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('财务甲');
  await activate(page, 'finance1', finance);
  await expect(page.locator('dl')).toContainText('财务甲');
  await expect(page.locator('table, ul')).toHaveCount(0);
  // A real second history entry leaves the signed-in finance page behind.
  await page.goto('about:blank');
  await page.goto(origin);
  await signOut(page);
  await activate(page, 'staff1', sales);
  await page.goBack();
  await page.goBack();
  await expect(page.locator('dl')).toContainText('业务甲');
  await expect(page.locator('body')).not.toContainText('财务甲');
  await expect(page.locator('body')).not.toContainText('finance1');
  await expect(page.locator('[type=search], dialog *')).toHaveCount(0);
  await expect(page.locator('nav')).not.toContainText('人员管理');
  await expect(page.locator('table, ul')).toHaveCount(0);
  assert.equal(await page.evaluate(() => globalThis.document.cookie), '');
  await signOut(page);
  await button(page, '忘记密码？').click();
  await expect(page.getByRole('dialog')).toContainText('联系老板');
});

scenario('手机宽度下改岗、停用、启用并查询人员记录', async page => {
  await page.setViewportSize({ width: 390, height: 844 });
  await create(page, '采购乙', 'mobile', 'purchase');
  const dialog = page.getByRole('dialog');
  const row = page.getByRole('row').filter({ hasText: 'mobile' });
  await page.getByRole('searchbox').fill('mobile');
  await button(page, '查询').click();
  await button(row, '改岗').click();
  await expect(dialog).toBeVisible();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button(dialog, '取消').click();
  await expect(button(row, '改岗')).toBeFocused();
  await expect(page.getByRole('searchbox')).toHaveValue('mobile');
  await button(row, '改岗').click();
  await dialog.locator('select').selectOption('finance');
  await button(dialog, '改岗').click();
  await expect(row).toContainText('财务');
  await expect(page.getByRole('searchbox')).toHaveValue('mobile');
  await expect(button(row, '改岗')).toBeFocused();
  await button(row, '停用').click();
  await button(dialog, '停用').click();
  await expect(row).toContainText('已停用');
  await expect(button(row, '启用')).toBeFocused();
  await button(row, '启用').click();
  await button(dialog, '启用').click();
  await expect(row).toContainText('待改密');
  await button(row, '记录').click();
  await expect(dialog.locator('article')).toHaveCount(4);
  await expect(dialog).toContainText('采购 · 待改密 → 财务 · 待改密');
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
});

scenario('账号重置后在另一页签重新登录，旧人员列表同步清除', async page => {
  await create(page, '人员丙', 'resetme', 'sales');
  const row = page.getByRole('row').filter({ hasText: 'resetme' });
  await button(row, '重置密码').click();
  const dialog = page.getByRole('dialog');
  const temporary = secret();
  await field(dialog, 'password').fill(temporary);
  await field(dialog, 'repeat').fill(temporary);
  await button(dialog, '重置密码').click();
  await expect(dialog).not.toBeVisible();
  const other = await page.context().newPage();
  await other.goto(origin);
  await expect(other.getByRole('table', { name: '人员列表' })).toBeVisible();
  await other.getByRole('searchbox').fill('resetme');
  await button(other.locator('tbody'), '改岗').click();
  await expect(other.getByRole('dialog')).toContainText('人员丙');
  await signOut(page);
  await expect(other.locator('table, ul')).toHaveCount(0);
  await expect(other.locator('nav, [type=search], dialog *')).toHaveCount(0);
  await expect(other.locator('body')).not.toContainText('人员丙');
  await activate(page, 'resetme', temporary);
  await expect(other.locator('dl')).toContainText('人员丙');
  await expect(other.locator('table, ul')).toHaveCount(0);
});

scenario('桌面分组导航、人员筛选及改岗弹窗焦点', async page => {
  await create(page, '林舟', 'linzhou', 'purchase');
  for (const [width, height] of [[1366, 768], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    const managers = page.locator('nav section').filter({ hasText: '系统管理' });
    await expect(button(managers, '人员管理')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.breadcrumb')).toContainText('外贸财务 / 人员管理', { useInnerText: true });
    await expect(page.locator('.topbar')).toContainText('负责人');
    await expect(page.locator('.topbar')).toContainText('老板');
    await expect(page.locator('.topbar')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(button(page, '开通账号')).toHaveCSS('background-color', 'rgb(35, 86, 181)');
    await expect(page.locator('nav, .topbar').locator('select, [data-role]')).toHaveCount(0);
    const query = page.getByRole('searchbox', { name: '搜索' });
    await query.fill('林舟');
    const role = page.getByLabel('岗位', { exact: true });
    const status = page.getByLabel('账号状态', { exact: true });
    await role.selectOption('finance');
    await expect(page.getByText('暂无匹配的人员')).toBeVisible();
    await role.selectOption('purchase');
    await status.selectOption('待改密');
    await button(page, '查询').click();
    const row = page.locator('tbody tr');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('linzhou');
    const edit = button(row, '改岗');
    const dialog = page.getByRole('dialog');
    for (const method of ['Escape', '关闭窗口', '取消']) {
      await edit.focus();
      await edit.press('Enter');
      await expect(dialog).toContainText('林舟');
      await expect(dialog.getByRole('combobox')).toBeFocused();
      await dialog.getByRole('combobox').selectOption('finance');
      if (method === 'Escape') await page.keyboard.press(method);
      else await button(dialog, method).click();
      await expect(edit).toBeFocused();
      await expect(query).toHaveValue('林舟');
      await expect(role).toHaveValue('purchase');
      await expect(status).toHaveValue('待改密');
      await expect(row).toContainText('采购');
    }
    if (width === 1440) {
      await edit.click();
      await dialog.getByRole('combobox').selectOption('finance');
      await button(dialog, '改岗').click();
      await expect(page.getByText('暂无匹配的人员')).toBeVisible();
      await expect(query).toBeFocused();
      await expect(query).toHaveValue('林舟');
      await expect(role).toHaveValue('purchase');
    }
    await button(page, '清除筛选').click();
    await expect(query).toHaveValue('');
    await expect(role).toHaveValue('');
    await expect(status).toHaveValue('');
    await expect(page.getByRole('row', { name: /director/ })).toBeVisible();
    assert.ok(await page.locator('.table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await button(page.locator('nav'), '我的账号').click();
  await expect(page.locator('dl')).toContainText('负责人');
  await expect(page.locator('table')).toHaveCount(0);
  await button(page.locator('nav'), '人员管理').click();
  await expect(page.getByRole('table', { name: '人员列表' })).toBeVisible();
});

// Two independent cookie jars. Only the delivery of the real server response
// is delayed, so the test also checks which operation the server rejected.
for (const [login, title, operation, denied] of [
  ['repaint', '改岗后搜索重绘，迟到的 403 清除原人员资料', 'history', 403],
  ['dismiss', '改岗后 Esc 关闭弹窗，迟到的 403 按新岗位显示', 'role', 403],
  ['disabled', '停用后重绘并打开另一弹窗，迟到的 401 清空页面并退出', 'history', 401],
  ['switched', '换人后旧账号的 403 不重载新账号或清空其弹窗', 'history', 403],
]) {
  scenario(title, async manager => {
    const temporary = await create(manager, '财务负责人', login, 'owner');
    const page = await manager.context().browser().newPage();
    await page.goto(origin);
    await activate(page, login, temporary, '人员管理');

    // Reload the account revision after first-login password rotation.
    await manager.reload();
    const row = manager.getByRole('row').filter({ hasText: login });
    const change = denied === 401 ? '停用' : '改岗';
    await button(row, change).click();
    const editor = manager.getByRole('dialog');
    if (denied === 403) await editor.getByRole('combobox').selectOption('purchase');
    await button(editor, change).click();
    await expect(row).toContainText(denied === 401 ? '已停用' : '采购');

    const pattern = `**/api/people/*/${operation}`;
    const held = Promise.withResolvers();
    await page.route(pattern, route => held.resolve(route), { times: 1 });
    const target = page.getByRole('row').filter({ hasText: 'director' });
    const dialog = page.getByRole('dialog');
    const search = page.getByRole('searchbox');
    if (operation === 'role') {
      await button(target, '改岗').click();
      await dialog.getByRole('combobox').selectOption('finance');
      await button(dialog, '改岗').click();
    } else {
      await button(target, '记录').click();
    }
    const route = await held.promise;
    const response = await route.fetch();
    assert.equal(response.status(), denied);

    if (operation === 'role') {
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
    } else if (login === 'switched') {
      await signOut(page);
      await signIn(page, 'director', ownerPassword);
      await search.fill(login);
      await button(page.locator('tbody'), '改岗').click();
    } else {
      await search.fill('财务负责人');
      await expect(target).toHaveCount(0);
      if (denied === 401) await button(page, '开通账号').click();
    }

    let identityReads = 0;
    page.on('request', req => { if (req.url() === origin + '/api/me') identityReads++; });
    const delivered = page.waitForResponse(pattern);
    await route.fulfill({ response });
    await (await delivered).finished();
    if (login === 'switched') {
      await expect(dialog).toContainText(login);
      await button(dialog, '取消').click();
      await expect(search).toHaveValue(login);
      await expect(page.locator('.session-controls strong')).toHaveText('负责人');
      assert.equal(identityReads, 0);
      return;
    }
    if (denied === 401) {
      await expect(page.locator('form[data-form="login"]')).toBeVisible();
      await expect(page.locator('nav, .session-controls')).toHaveCount(0);
    } else {
      await expect(page.getByRole('heading', { name: '我的账号' })).toBeVisible();
      await expect(page.locator('.session-controls')).toContainText('采购');
    }
    assert.equal(identityReads, 1);
    await expect(page.locator('table, [type=search], dialog *')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('人员管理');
    await expect(page.locator('body')).not.toContainText('director');
  });
}

scenario('岗位、个人和单笔授权改变实际范围，旧编辑页被拒绝且没有残留', async manager => {
  const initial = await create(manager, '经办甲', 'clerk', 'purchase');
  const staff = await manager.context().browser().newPage();
  await staff.goto(origin);
  await activate(staff, 'clerk', initial);
  await expect(button(staff, '权限管理')).toHaveCount(0);
  await expect(button(staff, '销售订单')).toHaveCount(0);
  const editor = manager.getByRole('dialog');
  await button(manager, '客户管理').click();
  await button(manager, '新增客户').click();
  await field(editor, 'name').fill('远洋贸易');
  await field(editor, 'code').fill('SEA');
  await button(editor, '保存客户').click();
  await expect(manager.locator('tbody')).toContainText('远洋贸易');
  await button(manager, '销售订单').click();
  await button(manager, '新增销售草稿').click();
  await editor.locator('[name=customer]').selectOption({ label: '远洋贸易 · SEA' });
  await field(editor, 'amount').fill('806.31');
  await field(editor, 'description').fill('指定只读草稿');
  await button(editor, '保存草稿').click();
  const shared = manager.getByRole('row').filter({ hasText: '指定只读草稿' });
  await expect(shared).toBeVisible();
  const number = await shared.locator('th').evaluate(el => el.firstChild.textContent);
  await button(manager, '新增销售草稿').click();
  await editor.locator('[name=customer]').selectOption({ label: '远洋贸易 · SEA' });
  await editor.locator('[name=owner]').selectOption({ label: '经办甲 · clerk' });
  await field(editor, 'amount').fill('912.30');
  await field(editor, 'description').fill('员工草稿');
  await button(editor, '保存草稿').click();
  await expect(manager.locator('tbody')).toContainText('员工草稿');
  await button(manager, '权限管理').click();
  const subjects = manager.locator('[name=subject]');
  await subjects.selectOption({ label: '采购' });
  const setting = name => button(manager.getByRole('row').filter({ has: manager.getByText(name, { exact: true }) }), '设置');
  async function set(name, mode, scope) {
    await setting(name).click();
    await expect(editor).toContainText('经办甲');
    await editor.locator('[name=mode]').selectOption(mode);
    if (scope) await editor.locator('[name=scope]').selectOption(scope);
    if (scope === 'own_granted') await editor.getByRole('checkbox', { name: new RegExp(number) }).check();
    await button(editor, '保存权限').click();
    await expect(editor).not.toBeVisible();
    await expect(manager.getByRole('status')).toHaveText('权限已更新');
  }
  await set('查看订单', 'allow', 'own');
  await set('编辑草稿', 'allow', 'own');
  await staff.reload();
  await button(staff, '销售订单').click();
  await expect(staff.locator('tbody tr')).toHaveCount(1);
  await expect(staff.locator('tbody')).toContainText('员工草稿');
  await expect(staff.locator('body')).not.toContainText('远洋贸易');
  await expect(staff.locator('body')).not.toContainText('912');
  await expect(button(staff, '删除草稿')).toHaveCount(0);
  await button(staff, '编辑').click();
  const dialog = staff.getByRole('dialog');
  await expect(field(dialog, 'amount')).toHaveCount(0);
  await field(dialog, 'description').fill('未经授权的写入');

  await manager.locator('[name=kind]').selectOption('person');
  await subjects.selectOption({ label: '经办甲 · clerk（采购）' });
  await set('编辑草稿', 'deny');
  await set('删除草稿', 'allow', 'own');
  const denied = staff.waitForResponse(r => r.url().endsWith('/edit'));
  await button(dialog, '保存').click();
  assert.equal((await denied).status(), 403);
  await expect(dialog).not.toBeVisible();
  await expect(staff.locator('body')).not.toContainText('未经授权的写入');
  await button(staff, '销售订单').click();
  await expect(staff.locator('tbody')).toContainText('员工草稿');
  await expect(button(staff, '编辑')).toHaveCount(0);
  await expect(button(staff, '删除草稿')).toBeVisible();

  await set('查看订单', 'allow', 'own_granted');
  await button(staff, '销售订单').click();
  await expect(staff.locator('tbody tr')).toHaveCount(2);
  await expect(staff.locator('tbody')).toContainText(number);
  await expect(staff.locator('tbody')).not.toContainText('806.31');
  await expect(button(staff, '删除草稿')).toHaveCount(1);
  await expect(staff.locator('body')).not.toContainText('远洋贸易');
  await manager.setViewportSize({ width: 390, height: 844 });
  await setting('查看订单').click();
  await expect(editor.getByRole('checkbox', { name: new RegExp(number) })).toBeChecked();
  assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
  await manager.keyboard.press('Escape');
  await expect(setting('查看订单')).toBeFocused();
  await set('查看订单', 'follow');
  await button(staff, '销售订单').click();
  await expect(staff.locator('tbody tr')).toHaveCount(1);
  await button(manager, '变更记录').click();
  await expect(editor).toContainText('跟随岗位');
  await expect(editor).toContainText(number);
  await expect(editor).toContainText('经办甲');
  await signOut(staff);
  await expect(staff.locator('body')).not.toContainText('员工草稿');
});

scenario('部分撤权后详情仍为 200，列表、合计、弹窗和导航同步更新，迟到的查询不能恢复金额', async manager => {
  const temporary = await create(manager, '采购丁', 'partial', 'finance');
  const staff = await manager.context().browser().newPage();
  await staff.goto(origin);
  await activate(staff, 'partial', temporary);
  const employee = (await (await staff.request.get(origin + '/api/me')).json()).id;

  // The manager uses their own browser session to prepare real records and change access.
  async function post(path, data, status = 200) {
    const response = await manager.request.post(origin + '/api/' + path, {
      data, headers: { Origin: origin, 'X-TradeFinance': '1' },
    });
    assert.equal(response.status(), status);
    return response.json();
  }
  async function grant(action, scope) {
    const { revision } = await (await manager.request.get(origin + '/api/permissions')).json();
    await post('permissions', { revision, kind: 'person', target: employee, action, scope, objects: [] });
  }
  for (const action of ['sale.read', 'sale.amount', 'sale.edit', 'sale.delete', 'customer.read', 'sale.create']) {
    await grant(action, 'own');
  }
  const customer = await post('customers', {
    key: crypto.randomUUID(), name: '青洲机械', code: 'QZ', contact: '', owner: employee,
  }, 201);
  async function draft(description, amount) {
    return post('sales', {
      key: crypto.randomUUID(), customer: customer.id, owner: employee, description, amount,
      date: '2026-10-07', currency: 'CNY', rate: '1',
    }, 201);
  }
  const sale = await draft('联轴器甲', '976.53');
  await draft('联轴器乙', '220.47');
  await draft('其他产品', '51.00');
  await staff.reload();
  await button(staff, '销售订单').click();
  const query = staff.getByRole('searchbox');
  const status = staff.locator('select[name=status]');
  const list = staff.locator('[data-list]');
  const dialog = staff.getByRole('dialog');
  const edit = button(staff.getByRole('row').filter({ hasText: '联轴器甲' }), '编辑');
  await query.fill('联轴器');
  await status.selectOption('draft');
  await button(staff, '查询').click();
  for (const text of ['976.53', '220.47', '1197.00', '青洲机械']) await expect(list).toContainText(text);
  await expect(button(staff, '客户管理')).toBeVisible();
  await expect(button(staff, '新增销售草稿')).toBeVisible();
  await expect(button(staff, '删除草稿')).toHaveCount(2);

  // Hold only delivery. The original response was authorized and includes both prices.
  const search = '**/api/sales/search';
  const held = Promise.withResolvers();
  await staff.route(search, route => held.resolve(route), { times: 1 });
  await button(staff, '查询').click();
  const route = await held.promise;
  const old = await route.fetch();
  assert.equal((await old.json()).total_cny, '1197.00');
  await grant('sale.amount', 'deny');
  const url = origin + '/api/sales/' + sale.id;
  const detail = staff.waitForResponse(url);
  await edit.click();
  const response = await detail;
  assert.equal(response.status(), 200);
  const row = await response.json();
  assert.equal(row.operations.edit, '');
  for (const key of ['amount', 'contract_cny', 'currency', 'rate']) assert.ok(!Object.hasOwn(row, key));
  await expect(dialog).toBeVisible();
  await expect(field(dialog, 'amount')).toHaveCount(0);
  await staff.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  async function checkList() {
    await expect(query).toHaveValue('联轴器');
    await expect(status).toHaveValue('draft');
    await expect(list.locator('tbody tr')).toHaveCount(2);
    await expect(list).not.toContainText(/976\.53|220\.47|1197\.00|可见合同金额|其他产品/);
  }
  await checkList();
  await expect(edit).toBeFocused();
  const delivered = staff.waitForResponse(search);
  await route.fulfill({ response: old });
  await (await delivered).finished();
  await checkList();

  await grant('customer.read', 'deny');
  await grant('sale.create', 'deny');
  await grant('sale.delete', 'deny');
  await button(staff, '查询').click();
  await expect(list).not.toContainText('青洲机械');
  await expect(button(staff, '删除草稿')).toHaveCount(0);
  await expect(button(staff, '新增销售草稿')).toHaveCount(0);
  await expect(button(staff, '客户管理')).toHaveCount(0);
  await checkList();
  await edit.click();
  await expect(field(dialog, 'amount')).toHaveCount(0);
  await field(dialog, 'description').fill('联轴器甲 · 已复核');
  const saved = staff.waitForResponse(url + '/edit');
  await button(dialog, '保存').click();
  const result = await saved;
  assert.equal(result.status(), 200);
  assert.ok(!Object.hasOwn(result.request().postDataJSON(), 'amount'));
  await expect(list).toContainText('联轴器甲 · 已复核');
  await checkList();
  const verified = await (await manager.request.get(url)).json();
  assert.equal(verified.description, '联轴器甲 · 已复核');
  assert.equal(verified.amount, '976.53');
});

scenario('完整账号单独授权，撤权后单位详情仍返回 200，旧页和迟到响应均不再显示完整账号', async manager => {
  const staff = await manager.context().browser().newPage();
  await staff.goto(origin);
  await activate(staff, 'cashier78', await create(manager, '出纳甲', 'cashier78', 'finance'));
  const target = (await (await staff.request.get(origin + '/api/me')).json()).id;
  const owner = (await (await manager.request.get(origin + '/api/me')).json()).id;
  const headers = { Origin: origin, 'X-TradeFinance': '1' };
  async function post(path, data, status = 200) {
    const response = await manager.request.post(origin + '/api/' + path, { data, headers });
    assert.equal(response.status(), status);
    return response.json();
  }
  const party = await post('parties', {
    owner, key: crypto.randomUUID(), kind: 'supplier', name: '星沙电器', short_name: '星沙',
    contact: '林女士', code: 'STAR-78', categories: [],
  }, 201);
  const number = '1234000056780098';
  const account = await post('parties/' + party.id + '/accounts', {
    revision: 1, key: crypto.randomUUID(), holder: '星沙电器', bank_name: '南城支行', number,
    account_type: 'corporate', is_default: true,
  }, 201);
  const url = origin + '/api/parties/' + party.id;
  const reveal = url + '/accounts/' + account.id + '/reveal';
  async function grant(action, allow = true) {
    const { revision } = await (await manager.request.get(origin + '/api/permissions')).json();
    await post('permissions', { revision, kind: 'person', target, action,
      scope: allow ? 'granted' : 'deny', objects: allow ? [party.id] : [] });
  }
  for (const key of ['party.read', 'payee.select', 'party.edit']) await grant(key);
  await staff.reload();
  await button(staff, '客户管理').click();
  const filter = staff.getByRole('searchbox');
  await filter.fill('STAR-78');
  await button(staff, '查询').click();
  await button(staff.getByRole('row').filter({ hasText: 'STAR-78' }), '查看').click();
  const dialog = staff.getByRole('dialog');
  const view = button(dialog, '查看完整账号');
  const body = staff.locator('body');

  async function masked() {
    await expect(dialog).toContainText('•••• 0098');
    await expect(button(dialog, '编辑资料')).toBeVisible();
    await expect(button(dialog, '换号')).toHaveCount(0);
    await expect(button(dialog, '新增账户')).toHaveCount(0);
    await expect(view).toHaveCount(0);
    await expect(body).not.toContainText(number);
    await expect(filter).toHaveValue('STAR-78');
  }
  async function revoke() {
    await grant('bank.read', false);
    const detail = staff.waitForResponse(url);
    await button(dialog, '刷新资料').click();
    const response = await detail;
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).reveal, false);
    assert.ok(!(await response.text()).includes(number));
    await masked();
    assert.equal((await staff.request.post(reveal, { data: {}, headers })).status(), 403);
  }
  await masked();
  await grant('bank.read');
  await button(dialog, '刷新资料').click();
  await view.click();
  await expect(dialog).toContainText(number);
  await revoke();

  await grant('bank.read');
  await button(dialog, '刷新资料').click();
  const held = Promise.withResolvers();
  await staff.route(reveal, route => held.resolve(route), { times: 1 });
  await view.click();
  const route = await held.promise;
  const previous = await route.fetch();
  assert.equal((await previous.json()).number, number);
  await revoke();
  const delivered = staff.waitForResponse(reveal);
  await route.fulfill({ response: previous });
  await (await delivered).finished();
  await staff.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() =>
    globalThis.requestAnimationFrame(resolve))));
  await masked();
  await staff.keyboard.press('Escape');
  await expect(body).not.toContainText(number);
});

async function submitAs(page, path, data, status = 200) {
  const response = await page.request.post(origin + '/api/' + path, {
    data, headers: { Origin: origin, 'X-TradeFinance': '1' },
  });
  assert.equal(response.status(), status);
  return response.json();
}

scenario('停用客户后原样保存不改授权，新增和明确撤回分别保留或移除历史查看权', async manager => {
  const staff = await manager.context().browser().newPage();
  await staff.goto(origin);
  await activate(staff, 'reader83', await create(manager, '资料员', 'reader83', 'finance'));
  const reader = (await (await staff.request.get(origin + '/api/me')).json()).id;
  const owner = (await (await manager.request.get(origin + '/api/me')).json()).id;
  const ids = [];
  for (const code of ['HIST-A', 'HIST-B', 'HIST-C']) {
    const customer = await submitAs(manager, 'customers', {
      code, name: '客户' + code, owner, contact: '', key: crypto.randomUUID(),
    }, 201);
    ids.push(customer.id);
  }
  const [a, b, c] = ids;
  const sale = await submitAs(manager, 'sales', {
    customer: a, owner: reader, date: '2026-12-01', amount: '100', description: '原客户名称',
    currency: 'CNY', rate: '1', key: crypto.randomUUID(),
  }, 201);
  const settings = async () => (await manager.request.get(origin + '/api/permissions')).json();
  for (const action of ['sale.read', 'customer.read']) {
    await submitAs(manager, 'permissions', {
      revision: (await settings()).revision, kind: 'person', target: reader, action,
      scope: action === 'sale.read' ? 'own' : 'granted', objects: action === 'sale.read' ? [] : [a, b],
    });
  }
  await submitAs(manager, 'parties/' + a + '/disable', { revision: 1, key: crypto.randomUUID() });
  const before = await settings();
  const writes = [];
  manager.on('request', req => {
    if (req.url() === origin + '/api/permissions' && req.method() === 'POST') writes.push(req.postDataJSON().objects);
  });
  const customerName = async () => {
    const response = await staff.request.get(origin + '/api/sales/' + sale.id);
    assert.equal(response.status(), 200);
    return (await response.json()).customer_name;
  };
  assert.equal(await customerName(), '客户HIST-A');
  await button(manager, '权限管理').click();
  await manager.locator('select[name=kind]').selectOption('person');
  await manager.locator('select[name=subject]').selectOption(reader);
  const edit = button(manager.getByRole('row').filter({ hasText: '查看客户和联系人' }), '设置');
  const dialog = manager.getByRole('dialog');
  const item = code => dialog.getByRole('checkbox', { name: new RegExp('HIST-' + code) });
  const save = button(dialog, '保存权限');
  await edit.click();
  await save.click();
  await expect.poll(async () => writes.length > 0 || await dialog.getByRole('alert').isVisible()).toBe(true);
  assert.deepEqual(writes, []);
  assert.equal((await settings()).revision, before.revision);
  await expect(dialog.getByRole('alert')).toHaveText('权限没有变化');
  await expect(item('A')).toBeChecked();
  await expect(item('A')).toHaveAccessibleName(/已停用/);
  await expect(item('B')).toBeChecked();
  await item('C').check();
  await save.click();
  await expect(manager.getByRole('status')).toHaveText('权限已更新');
  assert.deepEqual(writes[0].sort(), [...ids].sort());
  assert.equal(await customerName(), '客户HIST-A');
  await edit.click();
  await item('A').uncheck();
  await save.click();
  await expect(manager.getByRole('status')).toHaveText('权限已更新');
  assert.deepEqual(writes[1].sort(), [b, c].sort());
  assert.equal(await customerName(), undefined);
  await edit.click();
  await expect(item('B')).toBeChecked();
  await expect(item('A')).toHaveCount(0);
});

scenario('首屏迟到不能把旧游标带进新筛选，翻页时末行改名会回到首屏', async manager => {
  const page = await manager.context().browser().newPage();
  await page.goto(origin);
  await activate(page, 'paging83', await create(manager, '档案员', 'paging83', 'purchase'));
  const owner = (await (await page.request.get(origin + '/api/me')).json()).id;
  const { revision } = await (await manager.request.get(origin + '/api/permissions')).json();
  await submitAs(manager, 'permissions', {
    revision, kind: 'person', target: owner, action: 'party.read', scope: 'own', objects: [],
  });
  const matching = [2, 3, 20, 25];
  let anchor, second;
  for (let n = 1; n <= 43; n++) {
    const data = { kind: 'supplier', code: 'PAGE-' + n, name: 'A' + String(n * 10).padStart(4, '0'),
      short_name: matching.includes(n) ? 'ABC' : '', contact: '', owner, key: crypto.randomUUID(), categories: [] };
    const { id } = await submitAs(manager, 'parties', data, 201);
    if (n === 20) anchor = { data, id };
    if (n === 40) second = { data, id };
  }
  await page.reload();
  const url = origin + '/api/parties/search';
  const held = Promise.withResolvers();
  await page.route(url, route => held.resolve(route), { times: 1 });
  await button(page, '客户管理').click();
  const route = await held.promise;
  const old = await route.fetch();
  const first = await old.json();
  assert.equal(first.count, 43);
  assert.equal(first.rows[19].id, anchor.id);
  const filter = page.getByRole('searchbox');
  const next = button(page, '下一页');
  await filter.fill('ABC');
  const delivered = page.waitForResponse(url);
  await route.fulfill({ response: old });
  await (await delivered).finished();
  await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() =>
    globalThis.requestAnimationFrame(resolve))));
  await expect(next).toHaveCount(0);
  const fresh = page.waitForRequest(url);
  await button(page, '查询').click();
  assert.equal((await fresh).postDataJSON().cursor, '');
  await expect(page.locator('tbody tr')).toHaveCount(4);
  assert.deepEqual(await page.locator('tbody td:first-of-type').allTextContents(), matching.map(n => 'PAGE-' + n));
  await button(page, '清除筛选').click();
  await expect(next).toBeVisible();
  await submitAs(manager, 'parties/' + anchor.id + '/edit', {
    ...anchor.data, name: 'A0295', key: crypto.randomUUID(), revision: 1,
  });
  const stale = page.waitForResponse(url);
  await next.click();
  assert.equal((await stale).status(), 409);
  await expect(page.getByRole('status')).toContainText('已从第一页重新查询');
  await expect(page.locator('[data-list]')).toContainText('第 1 页');
  await expect(page.locator('tbody tr').last()).toContainText('A0210');
  await next.click();
  await expect(page.locator('[data-list]')).toContainText('第 2 页');
  await expect(page.locator('tbody tr').first()).toContainText('A0220');

  // A delayed conflict from the previous criteria must not start a new search.
  const conflict = Promise.withResolvers();
  await page.route(url, route => conflict.resolve(route), { times: 1 });
  await next.click();
  const pending = await conflict.promise;
  await submitAs(manager, 'parties/' + second.id + '/edit', {
    ...second.data, name: 'A0500', key: crypto.randomUUID(), revision: 1,
  });
  const response = await pending.fetch();
  assert.equal(response.status(), 409);
  await filter.fill('ABC');
  const requests = [];
  page.on('request', req => { if (req.url() === url) requests.push(req.postDataJSON()); });
  const late = page.waitForResponse(url);
  await pending.fulfill({ response });
  await (await late).finished();
  await expect(next).toHaveCount(0);
  await button(page, '查询').click();
  await expect(page.locator('tbody tr')).toHaveCount(4);
  assert.deepEqual(requests.map(r => [r.query, r.cursor]), [['ABC', '']]);
});
