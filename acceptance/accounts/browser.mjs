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
  await button(page, '＋ 开通账号').click();
  const dialog = page.getByRole('dialog');
  const password = secret();
  await field(dialog, 'name').fill(name);
  await field(dialog, 'login').fill(login);
  await dialog.locator('select').selectOption(role);
  await field(dialog, 'password').fill(password);
  await field(dialog, 'repeat').fill(password);
  await button(dialog, '开通账号').click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: login })).toContainText('待改密');
  return password;
}

async function activate(page, login, password) {
  await signIn(page, login, password);
  await expect(page.getByRole('heading', { name: '设置登录密码' })).toBeVisible();
  const fresh = secret();
  await field(page, 'current').fill(password);
  await field(page, 'password').fill(fresh);
  await field(page, 'repeat').fill(fresh);
  await button(page, '保存并重新登录').click();
  await expect(field(page, 'login')).toBeVisible();
  await signIn(page, login, fresh);
  await expect(page.getByRole('heading', { name: '我的账号' })).toBeVisible();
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
  assert.doesNotMatch(sources, /trade-finance-demo|localStorage|indexedDB|sessionStorage|试用|演示|教学|切换身份|样例|模拟数据/);
});

scenario('老板开通员工、强制首登改密、同浏览器换人并返回旧页面', async page => {
  const finance = await create(page, '财务甲', 'finance1', 'finance');
  const sales = await create(page, '业务甲', 'staff1', 'sales');
  await signOut(page);
  await activate(page, 'finance1', finance);
  await expect(page.locator('dl')).toContainText('财务甲');
  await expect(page.locator('ul')).toHaveCount(0);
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
  await expect(page.locator('ul')).toHaveCount(0);
  assert.equal(await page.evaluate(() => globalThis.document.cookie), '');
  await signOut(page);
  await button(page, '忘记密码？').click();
  await expect(page.getByRole('dialog')).toContainText('联系老板');
});

scenario('手机宽度下改岗、停用、启用并查询人员记录', async page => {
  await page.setViewportSize({ width: 390, height: 844 });
  await create(page, '采购乙', 'mobile', 'purchase');
  const dialog = page.getByRole('dialog');
  const row = page.getByRole('listitem').filter({ hasText: 'mobile' });
  await button(row, '改岗').click();
  await dialog.locator('select').selectOption('finance');
  await button(dialog, '改岗').click();
  await expect(row).toContainText('财务');
  await button(row, '停用').click();
  await button(dialog, '停用').click();
  await expect(row).toContainText('已停用');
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
  const row = page.getByRole('listitem').filter({ hasText: 'resetme' });
  await button(row, '重置密码').click();
  const dialog = page.getByRole('dialog');
  const temporary = secret();
  await field(dialog, 'password').fill(temporary);
  await field(dialog, 'repeat').fill(temporary);
  await button(dialog, '重置密码').click();
  await expect(dialog).not.toBeVisible();
  const other = await page.context().newPage();
  await other.goto(origin);
  await expect(other.locator('ul')).toBeVisible();
  await signOut(page);
  await expect(other.locator('ul')).toHaveCount(0);
  await activate(page, 'resetme', temporary);
  await expect(other.locator('dl')).toContainText('人员丙');
  await expect(other.locator('ul')).toHaveCount(0);
});
