import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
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

// TAP emits the result and duration only after a test ends. Leave a start marker
// in the captured stream so the parent can identify unfinished work on timeout.
beforeEach(t => console.log('TF_BROWSER_START', Date.now(), t.name));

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
  const screenshots = process.env.TF_BROWSER_SCREENSHOTS;
  if (screenshots) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: screenshots + '/accounts-1440.png' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await expect(dialog.locator('article').filter({ hasText: '2222' })).toContainText('默认');
  if (screenshots) await page.screenshot({ path: screenshots + '/accounts-390.png' });
  await button(dialog, '查看完整账号').click();
  await expect(dialog).toContainText('0000555544442222');
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toContainText('0000555544442222');
  await expect(button(supplier, '查看')).toBeFocused();
});

const sample = (name, path) => ({
  name, mimeType: 'application/octet-stream', buffer: readFileSync(process.env.TF_BROWSER_FILES + '/' + path),
});

async function original(page, row, file) {
  const saved = page.waitForEvent('download');
  await button(row, '下载').click();
  const download = await saved;
  assert.equal(download.suggestedFilename(), file.name);
  assert.ok(readFileSync(await download.path()).equals(file.buffer));
}

scenario('私有附件 · 老板从单位拖入证照、粘贴截图、多选文件，丢失响应只重试失败项', async page => {
  await expect(page.locator('tbody tr')).toHaveCount(1);
  const dialog = page.getByRole('dialog');
  const open = button(page.getByRole('row').filter({ hasText: 'JQ-79' }), '查看');
  const files = dialog.locator('[data-file]');
  const picker = dialog.locator('input[type=file][multiple]');
  const account = dialog.locator('.bank-entry').filter({ hasText: '3789' });
  await button(page, '客户管理').click();
  await button(page, '新增往来单位').click();
  await field(dialog, 'name').fill('金桥阀门');
  await field(dialog, 'code').fill('JQ-79');
  await button(dialog, '保存单位').click();
  await open.click();
  await button(dialog, '新增账户').click();
  await field(dialog, 'number').fill('0000000000003789');
  await field(dialog, 'bank_name').fill('宁江支行');
  await button(dialog, '保存账户').click();
  await expect(account).toContainText('宁江支行');
  await button(dialog, '单位证照').click();
  await expect(button(dialog, '选择文件')).toBeVisible();
  await expect(dialog).toContainText(/PDF/i);
  await expect(dialog).toContainText('16 MiB');

  // Synthetic File events exercise Chromium. No assumptions about the WeChat clipboard.
  const uploads = [];
  page.on('request', request => {
    if (request.url().endsWith('/upload')) uploads.push(decodeURIComponent(request.headers()['x-file-name']));
  });
  const badge = page.locator('.brand');
  const jpg = { name: '营业执照.jpg', mimeType: 'image/jpeg', buffer: await badge.screenshot({ type: 'jpeg' }) };
  const png = { name: '年检截图.png', mimeType: 'image/png', buffer: await badge.screenshot() };
  async function transfer(type, file, text) {
    return dialog.locator('[data-drop]').evaluate((el, { type, name, mimeType, bytes, text }) => {
      const data = new globalThis.DataTransfer();
      if (bytes) data.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
      else if (text) data.setData('text/plain', text);
      const init = { bubbles: true, cancelable: true, dataTransfer: data, clipboardData: data };
      return el.dispatchEvent(type === 'drop' ? new globalThis.DragEvent(type, init) :
        new globalThis.ClipboardEvent(type, init));
    }, { type, name: file?.name, mimeType: file?.mimeType, bytes: file && [...file.buffer], text });
  }
  assert.ok(await transfer('paste', null, '普通文字'));
  assert.ok(await transfer('drop', null, '普通文字'));
  await expect(dialog.locator('[role=alert]:visible')).toHaveCount(0);
  // An unreadable drop has no payload, unlike a plain-text transfer.
  await transfer('drop');
  await expect(dialog).toContainText('无法读取文件，请使用「选择文件」');
  await expect(button(dialog, '选择文件')).toBeEnabled();
  await transfer('drop', jpg);
  await expect(files).toHaveText([/营业执照.jpg/]);
  await transfer('paste', png);
  await expect(files).toHaveCount(2);
  assert.deepEqual(uploads, [jpg.name, png.name]);

  const doc = sample('金桥阀门_登记资料及生产许可_2026年12月修订.docx', 'doc.docx');
  const sheet = sample('产品清单.xlsx', 'sheet.xlsx');
  const pdf = sample('资质证明.pdf', 'scan.pdf');
  const attempts = [];
  let committed;
  await page.route('**/party_license/upload', async route => {
    const headers = route.request().headers();
    if (decodeURIComponent(headers['x-file-name']) === sheet.name) {
      attempts.push(headers['x-request-id']);
      if (attempts.length === 1) {
        // Lose the reply after a real commit. The browser cannot know whether it succeeded.
        committed = (await route.fetch()).status();
        return route.abort();
      }
    }
    await route.continue();
  });
  const choose = page.waitForEvent('filechooser');
  await button(dialog, '选择文件').click();
  await (await choose).setFiles([doc, sheet, pdf, { ...pdf, name: '空白.pdf', buffer: Buffer.alloc(0) },
    { ...pdf, name: '超限.pdf', buffer: Buffer.alloc(16 * 1024 * 1024 + 1) },
    { ...pdf, name: '伪装.pdf', buffer: jpg.buffer }]);
  const pending = name => dialog.locator('[data-upload]').filter({ hasText: name });
  await expect(pending('空白.pdf')).toContainText('空文件');
  await expect(pending('超限.pdf')).toContainText('超过单个文件上限');
  await expect(pending('伪装.pdf')).toContainText('PDF 格式不符');
  await expect(files.filter({ hasText: doc.name })).toBeVisible();
  await expect(files.filter({ hasText: pdf.name })).toBeVisible();
  await button(pending(sheet.name), '重试').click();
  await expect.poll(() => attempts.length).toBe(2);
  assert.equal(committed, 201);
  assert.ok(attempts[0] && attempts[0] === attempts[1]);
  await expect(pending(sheet.name)).toHaveCount(0);
  assert.ok(!uploads.includes('空白.pdf') && !uploads.includes('超限.pdf'));
  for (const file of [doc, pdf, jpg, png]) assert.equal(uploads.filter(n => n === file.name).length, 1);

  await page.reload();
  await button(page, '客户管理').click();
  await open.click();
  await button(dialog, '单位证照').click();
  await expect(files).toHaveCount(5);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await files.evaluateAll(rows => rows.every(r => r.scrollWidth <= r.clientWidth)));
    const visible = await files.count();
    const size = await dialog.evaluate(el => [el.clientWidth, el.scrollWidth]);
    console.log(`附件区 ${width}×${height} · 重新打开后 ${visible} 份 · 弹窗可视/内容宽度 ${size.join('/')} px · 各行无横向溢出`);
    if (process.env.TF_BROWSER_SCREENSHOTS) {
      await page.screenshot({ path: process.env.TF_BROWSER_SCREENSHOTS + '/license-' + width + '.png' });
    }
  }
  for (const file of [jpg, png, doc, sheet, pdf]) {
    await original(page, files.filter({ hasText: file.name }), file);
  }
  console.log('窄屏逐项下载 JPEG、PNG、DOCX、XLSX、PDF，与五份上传原件逐字节相同');
  await button(dialog, '返回单位资料').click();
  await button(account, '授权书').click();
  const mandate = { ...png, name: '账户授权书.png' };
  await picker.setInputFiles(mandate);
  await expect(files).toHaveCount(1);
  await original(page, files, mandate);
  await button(dialog, '返回单位资料').click();
  await button(dialog, '单位授权书').click();
  await expect(picker).toBeAttached();
  await expect(files).toHaveCount(0);
  await button(dialog, '返回单位资料').click();
  await button(account, '换号').click();
  await field(dialog, 'number').fill('0000000000007154');
  await button(dialog, '确认换号').click();
  await expect(account).toContainText('已停用');
  await button(dialog.locator('.bank-entry').filter({ hasText: '7154' }), '授权书').click();
  await expect(picker).toBeAttached();
  await expect(files).toHaveCount(0);
  await button(dialog, '返回单位资料').click();
  await button(account, '授权书').click();
  await original(page, files, mandate);
  await expect(picker).toHaveCount(0);
});

scenario('私有附件 · 草稿同名替换失败保留原件，成功后按原因追溯两份合同', async page => {
  await expect(page.locator('tbody tr')).toHaveCount(1);
  const dialog = page.getByRole('dialog');
  await button(page, '客户管理').click();
  await button(page, '新增客户').click();
  await field(dialog, 'name').fill('南榆机械');
  await field(dialog, 'code').fill('NY-79');
  await button(dialog, '保存客户').click();
  await expect(page.locator('tbody')).toContainText('南榆机械');
  await button(page, '销售订单').click();
  await button(page, '新增销售草稿').click();
  await dialog.locator('[name=customer]').selectOption({ label: '南榆机械 · NY-79' });
  await field(dialog, 'amount').fill('1000.00');
  await field(dialog, 'description').fill('定制闸阀');
  await button(dialog, '保存草稿').click();
  const row = page.getByRole('row').filter({ hasText: '定制闸阀' });
  await button(row, '合同附件').click();
  const old = sample('签字合同.pdf', 'scan.pdf');
  const next = { ...old, buffer: await page.pdf() };
  assert.ok(!next.buffer.equals(old.buffer));
  const current = dialog.locator('[data-file]').filter({ has: button(page, '替换') });
  await dialog.locator('input[type=file][multiple]').setInputFiles(old);
  await button(current, '替换').click();
  const reason = field(current, 'reason');
  const file = current.locator('input[type=file]');
  await reason.fill('补齐客户签章');
  await file.setInputFiles({ ...next, buffer: Buffer.from('not a PDF') });
  await button(current, '确认替换').click();
  await expect(current).toContainText('保存失败');
  await expect(reason).toHaveValue('补齐客户签章');
  await original(page, current, old);
  await file.setInputFiles(next);
  await button(current, '确认替换').click();
  await expect(reason).toHaveCount(0);
  await original(page, current, next);
  await button(current, '解除关联').click();
  await reason.fill('客户改签');
  await button(current, '确认解除').click();
  await expect(current).toHaveCount(0);
  await button(dialog, '关闭').click();
  await button(row, '合同附件').click();
  await dialog.locator('details summary').click();
  const history = dialog.locator('details [data-file]');
  await expect(history).toHaveCount(2);
  await original(page, history.filter({ hasText: '补齐客户签章' }), old);
  await original(page, history.filter({ hasText: '客户改签' }), next);
  await expect(current).toHaveCount(0);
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
  await expect(filter).toBeFocused();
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

scenario('私有附件 · 单独撤销银行资料下载权，旧页面和迟到的清单不再显示敏感文件名', async manager => {
  const staff = await manager.context().browser().newPage();
  await staff.goto(origin);
  const password = await activate(staff, 'archive79', await create(manager, '资料员甲', 'archive79', 'finance'));
  const target = (await (await staff.request.get(origin + '/api/me')).json()).id;
  const party = await submitAs(manager, 'parties', {
    owner: target, kind: 'supplier', name: '江凌制造', short_name: '', code: 'JL-79',
    key: crypto.randomUUID(), contact: '', categories: [],
  }, 201);
  const base = origin + '/api/attachments/party/' + party.id + '/';
  const sensitive = '专用银行资料.pdf';
  const url = base + 'bank_record';
  async function upload(purpose, name) {
    const response = await manager.request.post(base + purpose + '/upload', {
      data: sample(name, 'scan.pdf').buffer,
      headers: { Origin: origin, 'X-TradeFinance': '1', 'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(name), 'X-Request-Id': crypto.randomUUID() },
    });
    assert.equal(response.status(), 201);
    return base + purpose + '/current/' + (await response.json()).id;
  }
  const link = await upload('bank_record', sensitive);
  const routine = await upload('party_license', '普通证照.pdf');
  async function grant(action, allow = true) {
    const { revision } = await (await manager.request.get(origin + '/api/permissions')).json();
    await submitAs(manager, 'permissions', { revision, kind: 'person', target, action,
      scope: allow ? 'granted' : 'deny', objects: allow ? [party.id] : [] });
  }
  for (const key of ['party.read', 'bank.read', 'license.download', 'bank_file.download']) await grant(key);
  const dialog = staff.getByRole('dialog');
  const bank = button(dialog, '单位银行资料');
  const body = staff.locator('body');
  async function open() {
    await staff.reload();
    await button(staff, '客户管理').click();
    await button(staff.getByRole('row').filter({ hasText: 'JL-79' }), '查看').click();
  }
  await open();
  await bank.click();
  await expect(dialog).toContainText(sensitive);
  await expect(button(dialog, '选择文件')).toHaveCount(0);
  await expect(button(dialog, '替换')).toHaveCount(0);
  await expect(dialog.locator('[data-drop], input[type=file]')).toHaveCount(0);
  await original(staff, dialog, sample(sensitive, 'scan.pdf'));
  await grant('bank_file.download', false);
  await expect(body).not.toContainText(sensitive);
  assert.equal((await staff.request.get(link)).status(), 403);
  assert.equal((await staff.request.get(routine)).status(), 200);

  // Hold an authorized response, then revoke only attachment access before delivery.
  await grant('bank_file.download');
  await open();
  const held = Promise.withResolvers();
  await staff.route(url, route => held.resolve(route), { times: 1 });
  await bank.click();
  const route = await held.promise;
  const old = await route.fetch();
  assert.equal((await old.json()).rows[0].name, sensitive);
  await grant('bank_file.download', false);
  const denied = await staff.request.get(url);
  assert.equal(denied.status(), 403);
  assert.ok(!(await denied.text()).includes(sensitive));
  const detail = await staff.request.get(origin + '/api/parties/' + party.id);
  assert.equal(detail.status(), 200);
  assert.equal((await detail.json()).reveal, true);
  await body.evaluate((el, name) => {
    el.dataset.disclosed = 'no';
    new globalThis.MutationObserver(() => {
      if (el.textContent.includes(name)) el.dataset.disclosed = 'yes';
    }).observe(el, { childList: true, subtree: true, characterData: true });
  }, sensitive);
  const delivered = staff.waitForResponse(url);
  await route.fulfill({ response: old });
  await (await delivered).finished();
  await expect(button(dialog, '单位证照')).toBeVisible();
  await expect(bank).toHaveCount(0);
  await expect(body).not.toContainText(sensitive);
  await expect(body).toHaveAttribute('data-disclosed', 'no');
  await button(dialog, '单位证照').click();
  await original(staff, dialog, sample('普通证照.pdf', 'scan.pdf'));
  await expect(body).not.toContainText(sensitive);

  // The account keeps its grants, but the exact link expires mid-download.
  const pending = Promise.withResolvers();
  await staff.route(routine, route => pending.resolve(route), { times: 1 });
  const downloads = [];
  staff.on('download', file => downloads.push(file.suggestedFilename()));
  await button(dialog, '下载').click();
  const transfer = await pending.promise;
  const bytes = await transfer.fetch();
  assert.equal(bytes.status(), 200);
  await submitAs(manager, 'attachments/party/' + party.id + '/party_license/' + routine.split('/').at(-1) + '/remove',
    { key: crypto.randomUUID(), reason: '证照已过期' });
  assert.equal((await staff.request.get(routine)).status(), 404);
  await transfer.fulfill({ response: bytes });
  await expect(dialog).toContainText('附件关联已变更');
  assert.deepEqual(downloads, []);

  // A separate tab in the owner's browser switches to the restricted account.
  await button(manager, '客户管理').click();
  await manager.getByRole('searchbox').fill('JL-79');
  await button(manager, '查询').click();
  await button(manager.getByRole('row').filter({ hasText: 'JL-79' }), '查看').click();
  await button(manager.getByRole('dialog'), '单位银行资料').click();
  await expect(manager.getByRole('dialog')).toContainText(sensitive);
  const other = await manager.context().newPage();
  await other.goto(origin);
  await signOut(other);
  await expect(field(manager, 'login')).toBeVisible();
  await signIn(other, 'archive79', password);
  await expect(manager.locator('.session-controls strong')).toHaveText('资料员甲');
  await expect(manager.locator('body')).not.toContainText(sensitive);
  assert.equal((await manager.request.get(link)).status(), 403);
});

async function attachmentParty(page, code, purpose) {
  const owner = (await (await page.request.get(origin + '/api/me')).json()).id;
  const { id } = await submitAs(page, 'parties', {
    owner, kind: 'supplier', code, name: '合成档案' + code, short_name: '', contact: '', categories: [],
    key: crypto.randomUUID(),
  }, 201);
  const open = async () => {
    await button(page, '客户管理').click();
    await page.getByRole('searchbox').fill(code);
    await button(page, '查询').click();
    await button(page.getByRole('row').filter({ hasText: code }), '查看').click();
    await button(page.getByRole('dialog'), purpose).click();
    await expect(button(page.getByRole('dialog'), '选择文件')).toBeVisible();
  };
  await open();
  return { open, id, base: origin + '/api/attachments/party/' + id + '/' };
}

// Commit the first file on the real service, but hold the reply while the other two are queued.
async function holdBatch(page, url, prefix) {
  const dialog = page.getByRole('dialog');
  const held = Promise.withResolvers();
  await page.route(url + '/upload', route => held.resolve(route), { times: 1 });
  const buffer = await page.locator('.brand').screenshot();
  const names = ['甲', '乙', '丙'].map(label => prefix + label + '.png');
  await dialog.locator('input[multiple]').setInputFiles(names.map(name => ({ name, mimeType: 'image/png', buffer })));
  const route = await held.promise;
  const response = await route.fetch();
  assert.equal(response.status(), 201);
  await expect(dialog.locator('[data-upload]')).toHaveText([/正在上传/, /等待上传/, /等待上传/]);
  return async () => {
    const replied = page.waitForResponse(url + '/upload');
    await route.fulfill({ response });
    await (await replied).finished();
    await expect(page.locator('[data-upload]')).toHaveCount(0);
    await expect(page.locator('[data-attachments][aria-busy="true"]')).toHaveCount(0);
  };
}

scenario('私有附件 · 多选保存时关闭、返回和 Esc 均须等待，重开后每份只保存一次', async page => {
  const { open, base, id } = await attachmentParty(page, 'QUEUE-86', '单位证照');
  const dialog = page.getByRole('dialog');
  const counts = [];
  for (const exit of ['关闭窗口', '关闭', 'Esc', '返回单位资料']) {
    if (exit === 'Esc') await page.setViewportSize({ width: 390, height: 720 });
    const finish = await holdBatch(page, base + 'party_license', exit + '-');
    if (exit === 'Esc') await page.keyboard.press('Escape');
    else await button(dialog, exit).click();
    const stayed = await dialog.locator('[data-attachments]').isVisible();
    const explained = await dialog.getByText(/附件.*保存.*请.*(等待|稍后)/).isVisible();
    await finish();
    await page.reload();
    await open();
    const names = await dialog.locator('[data-current] [data-file] strong').allTextContents();
    const saved = names.filter(name => name.startsWith(exit + '-'));
    counts.push({ exit, stayed, explained, saved: saved.sort() });
  }
  for (const { exit, saved } of counts) console.log(`${exit}后重新打开，实际保存 ${saved.length}/3`);
  for (const { exit, stayed, explained, saved } of counts) {
    assert.deepEqual(saved, ['甲', '乙', '丙'].map(label => exit + '-' + label + '.png').sort());
    assert.ok(stayed && explained, exit);
  }

  // The user clicked return just before starting another upload. A late reply
  // must not replace the dialog while any of those files are still pending.
  const waiting = Promise.withResolvers();
  const details = origin + '/api/parties/' + id;
  // Keep interception active until both overlapping requests are released.
  await page.route(details, route => waiting.resolve(route));
  const back = button(dialog, '返回单位资料');
  await back.click();
  const route = await waiting.promise;
  const finish = await holdBatch(page, base + 'party_license', '迟到');
  await route.continue();
  await expect(back).toBeEnabled();
  await expect(dialog.getByText(/附件.*保存.*请.*稍后/)).toBeInViewport();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await finish();
  await page.unroute(details);
  await back.click();
  await button(dialog, '单位证照').click();
  await expect(dialog.locator('[data-file]').filter({ hasText: '迟到' })).toHaveCount(3);
});

scenario('私有附件 · 保存时权限版本刷新或换人先清空队列，提示核对且不跨账号续传', async page => {
  await page.setViewportSize({ width: 390, height: 540 });
  const { base, id } = await attachmentParty(page, 'INTERRUPT-86', '单位银行资料');
  // The interruption notice must be visible even when account details fill the dialog.
  await submitAs(page, 'parties/' + id + '/accounts', {
    account_type: 'corporate', holder: '合成单位', bank_name: '合成支行', number: '000077778888',
    key: crypto.randomUUID(), revision: 1, is_default: true,
  }, 201);
  const url = base + 'bank_record';
  const dialog = page.getByRole('dialog');
  const body = page.locator('body');
  const sent = [];
  page.on('request', req => { if (req.url() === url + '/upload') sent.push(req.headers()['x-file-name']); });
  const password = secret();
  const finish = await holdBatch(page, url, '银行凭证');
  await submitAs(page, 'people', { name: '另一员工', login: 'switch86', role: 'finance', password }, 201);
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  await expect(button(dialog, '单位银行资料')).toBeVisible();
  await expect(body).not.toContainText('银行凭证');
  await expect(body.getByText(/附件.*中断.*核对/)).toBeVisible();
  await expect(body.getByText(/附件.*中断.*核对/)).toBeInViewport();
  await finish();
  assert.equal(sent.length, 1);
  await expect(body).not.toContainText('银行凭证');
  await button(dialog, '单位银行资料').click();
  await expect(dialog.locator('[data-file]')).toHaveText([/银行凭证甲/]);

  const other = await page.context().newPage();
  await other.goto(origin);
  const release = await holdBatch(page, url, '账户资料');
  await signOut(other);
  await expect(field(page, 'login')).toBeVisible();
  await expect(body.getByText(/附件.*中断.*核对/)).toBeVisible();
  await expect(body).not.toContainText(/银行凭证|账户资料/);
  await signIn(other, 'switch86', password);
  await expect(page.locator('.session-controls strong')).toHaveText('另一员工');
  await release();
  assert.equal(sent.length, 2);
  await expect(body).not.toContainText(/银行凭证|账户资料/);
  await expect(page.locator('dialog *')).toHaveCount(0);
});

scenario('私有附件 · 替换区拖放和粘贴只选新文件，取消不写入，确认后原合同可追溯', async page => {
  const owner = (await (await page.request.get(origin + '/api/me')).json()).id;
  const customer = await submitAs(page, 'customers', {
    owner, name: '澄海仪表', code: 'EDIT-86', contact: '', key: crypto.randomUUID(),
  }, 201);
  const sale = await submitAs(page, 'sales', {
    customer: customer.id, owner, date: '2026-11-20', amount: '100', description: '附件替换测试',
    currency: 'CNY', rate: '1', key: crypto.randomUUID(),
  }, 201);
  const url = origin + '/api/attachments/sale/' + sale.id + '/contract';
  const list = async () => (await (await page.request.get(url)).json()).rows;
  await button(page, '销售订单').click();
  const open = button(page.getByRole('row').filter({ hasText: '附件替换测试' }), '合同附件');
  await open.click();
  const dialog = page.getByRole('dialog');
  const panel = dialog.locator('.file-editor');
  const reason = field(panel, 'reason');
  const current = dialog.locator('[data-current] [data-file]');
  const old = sample('原合同.pdf', 'scan.pdf');
  await dialog.locator('input[multiple]').setInputFiles(old);
  await expect(current).toHaveCount(1);
  const before = await list();
  const writes = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().startsWith(url)) writes.push(req.headers());
  });
  const image = { name: '新合同.png', buffer: await page.locator('.brand').screenshot() };
  const pasted = { name: '签章.png', buffer: await dialog.locator('h2').screenshot() };

  async function select(type, file) {
    const target = type === 'drop' ? panel : reason;
    return target.evaluate((el, { type, name, bytes }) => {
      const transfer = new globalThis.DataTransfer();
      if (bytes) transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
      else transfer.setData('text/plain', '补签');
      const init = { bubbles: true, cancelable: true, clipboardData: transfer, dataTransfer: transfer };
      return el.dispatchEvent(type === 'drop' ? new globalThis.DragEvent(type, init)
        : new globalThis.ClipboardEvent(type, init));
    }, { type, name: file?.name, bytes: file && [...file.buffer] });
  }

  await button(current, '替换').click();
  await reason.fill('补签');
  assert.ok(await select('paste'));
  await select('drop', image);
  await select('paste', pasted);
  await button(panel, '取消').click();
  await button(dialog, '关闭').click();
  await open.click();
  await expect(button(dialog, '选择文件')).toBeVisible();
  assert.equal(writes.length, 0);
  assert.deepEqual(await list(), before);
  await original(page, current, old);

  await button(current, '替换').click();
  await reason.fill('补签');
  await select('drop', image);
  await expect(panel).toContainText(image.name);
  await select('paste', pasted);
  await expect(panel).toContainText(pasted.name);
  await expect(reason).toHaveValue('补签');
  assert.equal(writes.length, 0);
  const held = Promise.withResolvers();
  await page.route(url + '/upload', route => held.resolve(route), { times: 1 });
  await button(panel, '确认替换').click();
  const route = await held.promise;
  assert.equal(writes.length, 1);
  assert.equal(writes[0]['x-replace-id'], before[0].id);
  assert.equal(decodeURIComponent(writes[0]['x-reason']), '补签');
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  // The selected name is already present inside the old row's editor.
  // Wait for the actual new link before targeting the download button.
  await expect(button(current, '下载')).toBeDisabled();
  const committed = page.waitForResponse(url + '/upload');
  await route.continue();
  const response = await committed;
  assert.equal(response.status(), 201);
  const link = (await response.json()).id;
  assert.notEqual(link, before[0].id);
  await expect(current).toHaveAttribute('data-file', link);
  await expect(current).toHaveText([/签章.png/]);
  await original(page, current, pasted);
  await dialog.locator('details summary').click();
  const history = dialog.locator('details [data-file]');
  await expect(history).toHaveText([/原合同.pdf.*补签/s]);
  await original(page, history, old);
  assert.equal((await list()).length, 2);

  await button(current, '解除关联').click();
  await reason.fill('重新签订');
  await select('paste', image);
  await expect(panel).toContainText('解除关联无需上传文件');
  assert.equal(writes.length, 1);
  const removal = Promise.withResolvers();
  await page.route(url + '/*/remove', route => removal.resolve(route), { times: 1 });
  await button(panel, '确认解除').click();
  const unlink = await removal.promise;
  await button(dialog, '关闭').click();
  await expect(panel).toBeVisible();
  // As soon as the write succeeds, a slow list refresh alone must not keep
  // the modal locked or lose the user's subsequent close and reopen.
  const refresh = Promise.withResolvers();
  await page.route(url, route => refresh.resolve(route));
  await unlink.continue();
  const delayed = await refresh.promise;
  await expect(current).toHaveCount(0);
  await button(dialog, '关闭').click();
  await expect(dialog).not.toBeVisible();
  await delayed.continue();
  await page.unroute(url);
  await open.click();
  await dialog.locator('details summary').click();
  await expect(history).toHaveCount(2);
  await expect(current).toHaveCount(0);
  await button(dialog, '关闭').click();
  await expect(dialog).not.toBeVisible();
});

scenario('私有附件 · 双页签排队替换和解除只作用于原关联，冲突须明确告知', async page => {
  const other = await page.context().newPage();
  await other.goto(origin);
  const owner = (await (await page.request.get(origin + '/api/me')).json()).id;
  const customer = await submitAs(page, 'customers', {
    owner, name: '合成双页签客户', code: 'DUAL-86', contact: '', key: crypto.randomUUID(),
  }, 201);
  const contract = '同名合同.png';
  const appendix = '附录.png';
  // Different bytes under the same name distinguish the two revisions from the original.
  const [old, first, second, extra] = (await page.evaluate(() => {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d');
    return ['black', 'orange', 'blue', 'red'].map(color => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 8, 8);
      return canvas.toDataURL().split(',')[1];
    });
  })).map(data => Buffer.from(data, 'base64'));
  const file = (name, buffer) => ({ name, buffer, mimeType: 'image/png' });
  const cases = [
    ['正常替换', '替换', null],
    ['直接冲突', '替换', '替换', false],
    ['排队替换遇替换', '替换', '替换'],
    ['排队替换遇解除', '替换', '解除关联'],
    ['排队解除遇替换', '解除关联', '替换'],
    ['正常解除', '解除关联', null],
  ];
  const drafts = [];
  for (const [description, action, rival, queued = true] of cases) {
    const sale = await submitAs(page, 'sales', {
      customer: customer.id, owner, date: '2026-12-01', amount: '100', description,
      currency: 'CNY', rate: '1', key: crypto.randomUUID(),
    }, 201);
    const url = origin + '/api/attachments/sale/' + sale.id + '/contract';
    const uploaded = await page.request.post(url + '/upload', {
      data: old, headers: { Origin: origin, 'Content-Type': 'application/octet-stream', 'X-TradeFinance': '1',
        'X-File-Name': encodeURIComponent(contract), 'X-Request-Id': crypto.randomUUID() },
    });
    assert.equal(uploaded.status(), 201);
    drafts.push({ description, action, rival, queued, url, id: (await uploaded.json()).id });
  }
  for (const tab of [page, other]) await button(tab, '销售订单').click();
  const a = page.getByRole('dialog');
  const b = other.getByRole('dialog');
  const conflicts = [];
  for (const { description, action, rival, queued, url, id } of drafts) {
    const row = dialog => dialog.locator(`[data-current] [data-file="${id}"]`);
    async function prepare(dialog, operation, reason, bytes) {
      await button(row(dialog), operation).click();
      await field(row(dialog), 'reason').fill(reason);
      if (operation === '替换') await row(dialog).locator('input[type=file]').setInputFiles(file(contract, bytes));
      return button(row(dialog), operation === '替换' ? '确认替换' : '确认解除');
    }
    for (const tab of [page, other]) {
      await button(tab.getByRole('row').filter({ hasText: description }), '合同附件').click();
      await expect(row(tab.getByRole('dialog'))).toBeVisible();
    }
    const confirm = await prepare(a, action, '甲页确认', first);
    const writes = [];
    const record = response => {
      if (response.request().method() === 'POST' && response.url().startsWith(url + '/')) writes.push(response);
    };
    page.on('response', record);
    let release;
    if (queued) {
      // Only delay delivery. Both tabs commit through the real service.
      const held = Promise.withResolvers();
      await page.route(url + '/upload', route => held.resolve(route), { times: 1 });
      await a.locator('input[multiple]').setInputFiles(file(appendix, extra));
      const route = await held.promise;
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      release = () => route.fulfill({ response });
      await confirm.click();
      await expect(row(a)).toContainText('正在保存');
    }
    if (rival) {
      const otherConfirm = await prepare(b, rival, '乙页确认', second);
      await otherConfirm.click();
      await expect(row(b)).toHaveCount(0);
    }
    if (queued) await release();
    else await confirm.click();
    await expect(a.locator('[aria-busy=true]')).toHaveCount(0);
    page.off('response', record);

    const { rows } = await (await page.request.get(url)).json();
    const live = rows.filter(r => !r.removed_at && r.name === contract);
    const history = rows.filter(r => r.removed_at);
    const replaced = (rival || action) === '替换';
    assert.deepEqual(history.map(r => [r.id, r.reason]), [[id, rival ? '乙页确认' : '甲页确认']]);
    assert.equal(live.length, replaced ? 1 : 0);
    assert.equal(rows.length, 1 + live.length + Number(queued));
    async function checkBytes(path, bytes) {
      const result = await page.request.get(url + '/' + path);
      assert.equal(result.status(), 200);
      assert.ok((await result.body()).equals(bytes));
    }
    await checkBytes('history/' + id, old);
    if (replaced) await checkBytes('current/' + live[0].id, rival ? second : first);
    if (queued) {
      const extras = rows.filter(r => r.name === appendix);
      assert.equal(extras.length, 1);
      await checkBytes('current/' + extras[0].id, extra);
      assert.equal(writes[0].status(), 201);
      assert.equal(writes[0].request().headers()['x-replace-id'], undefined);
      await expect(a.locator('[data-current]')).toContainText(appendix);
      await expect(a.locator('[data-current] [data-file]')).toHaveCount(1 + live.length);
      if (replaced) await expect(a.locator(`[data-current] [data-file="${live[0].id}"]`)).toHaveCount(1);
    } else {
      await expect(field(row(a), 'reason')).toHaveValue('甲页确认');
      await expect(row(a)).toContainText('原关联已变更');
    }
    if (queued && rival) {
      const alerts = await a.locator('[role=alert]:visible').allTextContents();
      const informed = alerts.some(t => t.includes(action) && /未生效.*核对最新版本/.test(t));
      conflicts.push([description, writes.map(w => w.status()), informed]);
    } else {
      assert.deepEqual(writes.map(w => w.status()), queued ? [201, replaced ? 201 : 200] : [409]);
    }
    if (writes.length > Number(queued)) {
      const req = writes.at(-1).request();
      if (action === '替换') assert.equal(req.headers()['x-replace-id'], id);
      else assert.equal(req.url(), url + '/' + id + '/remove');
    }
    await button(a, '关闭').click();
    // A direct 409 keeps its unsaved file and reason until explicitly discarded.
    if (!queued) await button(page.getByRole('alertdialog'), '放弃修改').click();
    await button(b, '关闭').click();
  }
  assert.equal(conflicts.length, 3);
  for (const [name, statuses, informed] of conflicts) console.log(name, statuses, '冲突提示', informed);
  assert.deepEqual(conflicts, drafts.filter(d => d.queued && d.rival).map(d => [d.description, [201, 409], true]));
});

// Let Chromium cancel its own picker. Clearing the input or dispatching a JS
// event would not exercise the browser's trusted, bubbling cancel event.
async function cancelChooser(page, choose, multiple) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true, cancel: true });
  await page.evaluate(() => {
    globalThis.pickerCancel = null;
    globalThis.document.addEventListener('cancel', e => {
      globalThis.pickerCancel = [e.isTrusted, e.bubbles, e.target.type, e.target.multiple];
    }, { capture: true, once: true });
  });
  await choose.press('Enter');
  const event = await page.evaluate(() => globalThis.pickerCancel);
  await cdp.detach();
  assert.deepEqual(event, [true, true, 'file', multiple]);
  const stillOpen = await page.locator('#dialog').evaluate(el => el.open);
  console.log('原生取消', event, '业务窗口保留', stillOpen);
  assert.ok(stillOpen);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('#dialog [role=alert]:visible')).toHaveCount(0);
}

scenario('私有附件 · 原生取消后可重选，替换文件与原因可单独保留和移除', async page => {
  const owner = (await (await page.request.get(origin + '/api/me')).json()).id;
  const customer = await submitAs(page, 'customers', {
    owner, name: '海宁五金', code: 'SALE-89', contact: '', key: crypto.randomUUID(),
  }, 201);
  const sale = await submitAs(page, 'sales', {
    customer: customer.id, owner, date: '2026-12-01', amount: '960', description: '签章核对',
    currency: 'CNY', rate: '1', key: crypto.randomUUID(),
  }, 201);
  const url = origin + '/api/attachments/sale/' + sale.id + '/contract';
  const list = async () => (await (await page.request.get(url)).json()).rows;
  await button(page, '销售订单').click();
  const open = button(page.getByRole('row').filter({ hasText: '签章核对' }), '合同附件');
  await open.click();
  const dialog = page.getByRole('dialog');
  const choose = button(dialog, '选择文件');
  const current = dialog.locator('[data-current] [data-file]');
  const panel = current.locator('.file-editor');
  const reason = field(panel, 'reason');
  const writes = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().startsWith(url)) writes.push(decodeURIComponent(req.headers()['x-file-name']));
  });
  await cancelChooser(page, choose, true);
  assert.deepEqual(writes, []);
  const first = sample('A.pdf', 'scan.pdf');
  const picker = page.waitForEvent('filechooser');
  await choose.click();
  await (await picker).setFiles(first);
  await expect(current).toHaveText([/A.pdf/]);
  const before = await list();
  await button(current, '替换').click();
  await reason.fill('补签章');
  const input = panel.locator('input[type=file]');
  const next = sample('B.pdf', 'scan.pdf');
  await input.setInputFiles(next);
  await cancelChooser(page, button(panel, '选择新文件'), false);
  await expect(reason).toHaveValue('补签章');
  await expect(panel).toContainText(next.name);
  assert.equal(await input.evaluate(el => el.files[0].name), next.name);
  await page.keyboard.press('Escape');
  await button(page.getByRole('alertdialog'), '继续编辑').click();
  await expect(panel).toContainText(next.name);
  await button(panel, '移除').click();
  await expect(reason).toHaveValue('补签章');
  await expect(panel).not.toContainText(next.name);
  assert.equal(await input.evaluate(el => el.files.length), 0);
  await button(dialog, '关闭窗口').click();
  await button(page.getByRole('alertdialog'), '继续编辑').click();
  await expect(reason).toHaveValue('补签章');
  await input.setInputFiles(next);
  await button(panel, '取消').click();
  await expect(panel).toHaveCount(0);
  await expect(current).toHaveText([/A.pdf/]);
  assert.deepEqual(writes, ['A.pdf']);
  assert.deepEqual(await list(), before);
  await original(page, current, first);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();

  // The discard prompt must not hold either the old view or its inputs across logout.
  const other = await page.context().newPage();
  await other.goto(origin);
  await open.click();
  await button(current, '替换').click();
  await input.setInputFiles(next);
  await reason.fill('补签章');
  await button(dialog, '关闭').click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await signOut(other);
  await expect(field(page, 'login')).toBeVisible();
  await expect(page.locator('dialog *')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('B.pdf');
  assert.deepEqual(writes, ['A.pdf']);
});

scenario('业务表单 · 仅未保存的改动需确认放弃，继续编辑保留内容，保存中不能关闭', async page => {
  await button(page, '客户管理').click();
  const add = button(page, '新增客户');
  const dialog = page.getByRole('dialog');
  const prompt = page.getByRole('alertdialog');
  await add.click();
  const name = field(dialog, 'name');
  await name.fill('合成客户');
  await button(dialog, '关闭窗口').click();
  assert.ok(await prompt.isVisible(), '有输入时需确认放弃');
  await page.keyboard.press('Escape');
  await expect(name).toHaveValue('合成客户');
  await name.fill('');
  await button(dialog, '取消').click();
  await expect(add).toBeFocused();

  await add.click();
  await name.fill('合成客户');
  await field(dialog, 'code').fill('FORM-89');
  const held = Promise.withResolvers();
  await page.route('**/api/parties', route => held.resolve(route), { times: 1 });
  await button(dialog, '保存客户').click();
  const route = await held.promise;
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(name).toHaveValue('合成客户');
  await route.continue();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('searchbox').fill('FORM-89');
  await button(page, '查询').click();
  await expect(page.getByRole('row').filter({ hasText: 'FORM-89' })).toContainText('合成客户');

  await button(page, '销售订单').click();
  const draft = button(page, '新增销售草稿');
  await draft.click();
  await expect(field(dialog, 'amount')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(draft).toBeFocused();
  await draft.click();
  await field(dialog, 'amount').fill('256.80');
  await button(dialog, '取消').click();
  await button(prompt, '继续编辑').click();
  await expect(field(dialog, 'amount')).toHaveValue('256.80');
  await page.keyboard.press('Escape');
  await button(prompt, '放弃修改').click();
  await expect(draft).toBeFocused();
});

scenario('私有附件 · 拖入未松手、切换落点、拖出、取消和放下只作用于当前区域', async page => {
  const { id, base } = await attachmentParty(page, 'DROP-89', '单位证照');
  const dialog = page.getByRole('dialog');
  const add = dialog.locator('[data-picker] [data-drop]');
  const panel = dialog.locator('.file-editor');
  const replace = panel.locator('[data-drop]');
  const current = dialog.locator('[data-current] [data-file]');
  const cdp = await page.context().newCDPSession(page);
  const sent = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().startsWith(base)) sent.push(decodeURIComponent(req.headers()['x-file-name']));
  });
  const files = names => ({ items: [], files: names.map(n => process.env.TF_BROWSER_FILES + '/' + n), dragOperationsMask: 1 });
  const pair = files(['scan.pdf', 'doc.docx']);
  const one = files(['sheet.xlsx']);
  async function drag(type, target, data = pair) {
    const { x, y, width, height } = await target.boundingBox();
    await cdp.send('Input.dispatchDragEvent', { type, x: x + width / 2, y: y + height / 2, data });
  }
  const capture = async name => {
    if (process.env.TF_BROWSER_SCREENSHOTS) {
      await page.screenshot({ path: process.env.TF_BROWSER_SCREENSHOTS + '/89-' + name + '.png' });
    }
  };
  const colors = zone => zone.evaluate(el => {
    const style = globalThis.getComputedStyle(el);
    return [style.borderColor, style.backgroundColor];
  });
  const adding = '松开即可上传并自动保存';
  const replacing = '松开选为替换文件，确认后生效';
  await page.setViewportSize({ width: 1440, height: 900 });
  await capture('before');
  const normal = await colors(add);
  const choose = button(add, '选择文件');
  await drag('dragEnter', choose);
  await drag('dragOver', choose);
  await capture('over');
  assert.ok(await add.getByText(adding).isVisible(), '文件未松手须提示自动保存');
  assert.deepEqual(sent, []);
  const active = await colors(add);
  assert.ok(active.every((color, i) => color !== normal[i]));
  for (const target of [add.locator('svg'), add.getByText(adding), choose]) {
    await drag('dragOver', target);
    await expect(add.getByText(adding)).toBeVisible();
    assert.deepEqual(await colors(add), active);
  }
  await drag('dragOver', dialog.locator('h2'));
  await expect(add.getByText('选择文件或拖到这里')).toBeVisible();
  await expect(add).toHaveCSS('border-top-style', 'dashed');
  assert.deepEqual(await colors(add), normal);
  assert.deepEqual(sent, []);
  await drag('dragOver', choose);
  await expect(add.getByText(adding)).toBeVisible();
  // CDP dragCancel ends the protocol operation without a DOM key event.
  await page.keyboard.press('Escape');
  assert.deepEqual(await colors(add), normal);
  await drag('dragCancel', choose);
  await expect(add).toContainText('粘贴截图');
  const text = { items: [{ mimeType: 'text/plain', data: '普通文字' }], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await drag(type, choose, text);
    assert.deepEqual(await colors(add), normal);
    await expect(dialog.getByText(adding)).toHaveCount(0);
  }
  await expect(dialog.locator('[role=alert]:visible')).toHaveCount(0);
  await drag('dragEnter', choose);
  await drag('dragOver', choose);
  assert.deepEqual(sent, []);
  await drag('drop', choose);
  await expect(current).toHaveCount(2);
  assert.deepEqual(sent, ['scan.pdf', 'doc.docx']);
  for (const name of sent) await expect(current.filter({ hasText: name })).toContainText(/\d (?:B|KiB).*已保存/s);
  await capture('saved');

  await button(current.filter({ hasText: 'scan.pdf' }), '替换').click();
  const idle = await colors(replace);
  await drag('dragEnter', choose, one);
  await drag('dragOver', choose, one);
  await expect(add.getByText(adding)).toBeVisible();
  const reselect = button(panel, '选择新文件');
  await drag('dragOver', reselect, one);
  await expect(replace.getByText(replacing)).toBeVisible();
  assert.ok((await colors(replace)).every((color, i) => color !== idle[i]));
  assert.deepEqual(await colors(add), normal);
  await expect(add.getByText(adding)).toHaveCount(0);
  assert.deepEqual(sent, ['scan.pdf', 'doc.docx']);
  await capture('replace');
  await drag('drop', reselect, one);
  await expect(panel).toContainText('sheet.xlsx');
  assert.deepEqual(await colors(replace), idle);
  assert.deepEqual(sent, ['scan.pdf', 'doc.docx']);
  await button(dialog, '返回单位资料').click();
  await button(page.getByRole('alertdialog'), '继续编辑').click();
  await expect(panel).toContainText('sheet.xlsx');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('narrow');
  await button(panel, '确认替换').scrollIntoViewIfNeeded();
  await capture('narrow-selected');
  await button(panel, '取消').click();
  await cancelChooser(page, choose, true);
  await expect(current).toHaveCount(2);
  await submitAs(page, 'parties/' + id + '/accounts', {
    account_type: 'corporate', holder: '合成单位', bank_name: '合成支行', number: '000012348901',
    key: crypto.randomUUID(), revision: 1, is_default: true,
  }, 201);
  await button(dialog, '返回单位资料').click();
  await button(dialog.locator('.bank-entry'), '银行资料').click();
  await cancelChooser(page, button(dialog, '选择文件'), true);
  await expect(dialog).toContainText('尾号 8901');
  assert.deepEqual(sent, ['scan.pdf', 'doc.docx']);
});
