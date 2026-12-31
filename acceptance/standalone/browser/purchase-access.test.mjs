import { test, expect } from '../../accounts/owner.mjs';

const key = () => globalThis.crypto.randomUUID();
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const origin = globalThis.process.env.TF_ORIGIN;
const get = async (page, path) => {
  const response = await page.request.get(origin + '/api/' + path);
  expect(response.status()).toBe(200);
  return response.json();
};
const post = async (page, path, data, status = 200, headers = {}) => {
  const response = await page.request.post(origin + '/api/' + path, {
    data, headers: { Origin: origin, 'X-TradeFinance': '1', ...headers },
  });
  expect(response.status()).toBe(status);
  return response.json();
};

async function employee(manager, staff) {
  const login = 'staff-' + key().slice(0, 8);
  const temporary = key(), password = key();
  const { id } = await post(manager, 'people', { login, name: '采购员', role: 'purchase', password: temporary }, 201);
  await post(staff, 'login', { login, password: temporary });
  await post(staff, 'password', { current: temporary, password });
  await post(staff, 'login', { login, password });
  return async (action, object) => post(manager, 'permissions', {
    revision: (await get(manager, 'permissions')).revision, kind: 'person',
    target: id, action, scope: object ? 'granted' : 'deny', objects: object ? [object] : [],
  });
}

async function setup(page, number, file) {
  const owner = (await get(page, 'me')).id;
  const customer = (await post(page, 'customers', { key: key(), owner, name: '待保密客户', code: '', contact: '' }, 201)).id;
  const supplier = (await post(page, 'parties', { key: key(), owner, name: '合成厂商', code: '', contact: '',
    kind: 'supplier', short_name: '', categories: [] }, 201)).id;
  const { id: sale } = await post(page, 'sales', { key: key(), customer, owner, date: '2026-12-17',
    number: 'XS-' + number, currency: 'CNY', rate: '1', amount: '8932.15', description: '合成配件' }, 201);
  const sale_revision = String((await get(page, 'sales/' + sale)).revision);
  const data = { key: key(), number, supplier, sale, sale_revision, amount: '7351.56', currency: 'CNY', rate: '1',
    deposit_basis: '', deposit_value: '', date: '2026-12-18', delivery_date: '', delivery_place: '', coordinator: '',
    invoice_required: false, notes: '', contact: '', email: '', description: '合成零件' };
  const { id } = await post(page, 'purchases', data, 201);
  await post(page, 'purchases', { ...data, key: key(), number: 'OTH-' + number, amount: '2391.07' }, 201);
  const path = 'purchases/' + id;
  const bytes = await page.locator('.brand').screenshot();
  await post(page, 'attachments/purchase/' + id + '/contract/upload', bytes, 201, {
    'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file),
    'X-Request-Id': key(), 'X-Purchase-Context': encodeURIComponent(supplier + ':' + number),
  });
  const current = await get(page, path);
  await post(page, path + '/submit', { key: key(), revision: current.revision,
    supplier_revision: String(current.supplier_revision), opinion: '逐件核对合成合同' });
  return { id, supplier, sale };
}

// Hold only the delivery of a real authorized response. The server's next
// request sees the revocation even if the browser still holds the prior bytes.
async function hold(page, pattern, action) {
  const held = Promise.withResolvers();
  await page.route(pattern, route => held.resolve(route), { times: 1 });
  await action();
  const route = await held.promise;
  const response = await route.fetch();
  expect(response.status()).toBe(200);
  return () => route.fulfill({ response });
}

test('只授权交期和推荐看不到采购，单笔授权起效，撤权后迟到下载及查询均不回显', async ({ page, browser }) => {
  const number = 'PO-' + key().slice(0, 8), file = '受限原件.png';
  const { id, sale, supplier } = await setup(page, number, file);
  const staff = await browser.newPage();
  const errors = [], downloads = [];
  staff.on('pageerror', () => errors.push('page error'));
  staff.on('download', () => downloads.push('download'));
  const grant = await employee(page, staff);
  await grant('purchase.reference', id);
  await grant('purchase.delivery', sale);
  await staff.goto(origin);
  await expect(button(staff, '我的账号')).toBeVisible();
  await expect(button(staff, '采购管理')).toHaveCount(0);
  await expect(button(staff, '工作台')).toHaveCount(0);

  await grant('sale.read', sale);
  await grant('party.read', supplier);
  for (const right of ['read', 'amount', 'approve', 'download']) await grant('purchase.' + right, id);
  await staff.reload();
  await button(staff, '工作台').click();
  const body = staff.locator('body'), dialog = staff.getByRole('dialog');
  const row = staff.getByRole('row').filter({ hasText: number });
  await expect(row).toContainText('7351.56');
  await button(row, '审批').click();
  await expect(dialog).toContainText('逐件核对合成合同');
  await expect(dialog.locator('option[value=early]')).toHaveCount(0);
  await expect(dialog.locator('option[value=approve]')).toBeDisabled();
  await expect(body).not.toContainText(/待保密客户|8932\.15|OTH-|2391\.07/);
  const original = dialog.getByRole('article').filter({ hasText: '第 1 轮 · 申请' });
  const release = await hold(staff, '**/contract/round/**', () => button(original, '下载 · ' + file).click());
  await grant('purchase.download');
  await release();
  await expect(dialog).toHaveCount(0);
  await expect(button(staff, '工作台')).toHaveCount(0);
  await expect(body).not.toContainText(file);
  await button(staff, '采购管理').click();
  await expect(row).toContainText('7351.56');
  await button(row, '详情').click();
  await expect(dialog).toContainText('7351.56');
  await expect(dialog).not.toContainText(/受限原件|逐件核对合成合同/);
  await staff.keyboard.press('Escape');
  const list = await hold(staff, '**/api/purchases/search', () => button(staff, '查询').click());
  await grant('purchase.amount');
  await list();
  await expect(body).not.toContainText(/7351\.56|受限原件/);
  await button(staff, '采购管理').click();
  await expect(row).toContainText(number);
  await expect(body).not.toContainText(/7351\.56|合同应付|已付货款|受限原件|OTH-/);
  await button(row, '详情').click();
  await button(dialog, '查看销售订单').click();
  await expect(dialog).toHaveAccessibleName('订单详情');
  await expect(dialog).toContainText(number);
  await expect(dialog).not.toContainText(/待保密客户|8932\.15|7351\.56|受限原件|OTH-|2391\.07|预计毛利/);
  await expect(button(dialog, '新增采购')).toHaveCount(0);
  expect(downloads).toEqual([]);
  expect(errors).toEqual([]);
  await staff.close();
});
