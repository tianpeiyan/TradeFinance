import { test, expect } from '../../accounts/owner.mjs';

const key = () => globalThis.crypto.randomUUID();
const unique = () => key().slice(0, 8);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (form, name) => form.locator(`[name="${name}"]`);
const modal = page => page.getByRole('dialog');
const row = (page, number, name = '采购合同') =>
  page.getByRole('table', { name, exact: true }).getByRole('row').filter({ hasText: number });
const capture = async (page, name) => {
  const dir = globalThis.process.env.TF_BROWSER_SCREENSHOTS;
  if (dir) await page.screenshot({ animations: 'disabled', path: dir + '/purchase-' + name + '.png' });
};

test.afterEach(async ({ page }, info) => {
  if (info.status !== 'passed') await capture(page, 'failure-' + info.line);
});

function fixture(page) {
  const origin = globalThis.process.env.TF_ORIGIN;
  const get = async path => {
    const response = await page.request.get(origin + '/api/' + path);
    expect(response.status()).toBe(200);
    return response.json();
  };
  const post = async (path, data, status = 200) => {
    const response = await page.request.post(origin + '/api/' + path, {
      data: { key: key(), ...data }, headers: { Origin: origin, 'X-TradeFinance': '1' },
    });
    expect(response.status()).toBe(status);
    return response.json();
  };
  async function sale(number, currency = 'CNY', state = 'approved') {
    const owner = (await get('me')).id;
    const client = await post('customers', { owner, name: '港机' + number, code: '', contact: '' }, 201);
    const { id } = await post('sales', { customer: client.id, owner, number, date: '2026-12-22',
      currency, rate: currency === 'CNY' ? '1' : '7.2', amount: '5000', description: '合成配件' }, 201);
    const path = 'sales/' + id;
    const draft = await get(path);
    await post(path + '/submit', { revision: draft.revision, customer_revision: String(draft.customer_revision), opinion: '' });
    if (state === 'approved') await post(path + '/approve', { revision: (await get(path)).revision, opinion: '' });
    return id;
  }
  return { get, post, sale };
}

async function visit(page, name, query, status) {
  await button(page, name).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('searchbox').fill(query);
  if (status) await field(page, 'status').selectOption(status);
  await button(page, '查询').click();
  await expect(button(page, '查询')).toBeEnabled();
}

async function vendor(dialog, code, category) {
  await dialog.getByText('新增供应商', { exact: true }).click();
  await field(dialog, 'vendorName').fill('东桥机电');
  await field(dialog, 'vendorCode').fill(code);
  if (category) await dialog.getByLabel(category).check();
  await button(dialog, '保存供应商并选用').click();
  await expect(field(dialog, 'supplier').locator('option:checked')).toContainText(code);
  return field(dialog, 'supplier').inputValue();
}

async function attach(page, scope, name) {
  const file = { name, mimeType: 'image/png', buffer: await page.locator('.brand').screenshot() };
  await button(scope, '合同附件').click();
  await modal(page).locator('[data-picker] input[type=file]').setInputFiles(file);
  await expect(modal(page).locator('[data-current]')).toContainText(name);
  await page.keyboard.press('Escape');
}

async function send(page, number) {
  await visit(page, '采购管理', number);
  await button(row(page, number), '提交审批').click();
  await button(modal(page), '确认提交').click();
  await expect(row(page, number)).toContainText('待审批');
}

async function review(page, number, decision) {
  await visit(page, '工作台', number);
  await button(row(page, number, '采购审批'), '审批').click();
  await field(modal(page), 'decision').selectOption(decision);
}

test('销售详情建采购，驳回换件重提，旧页失效，原件按轮次查回，更正及误录作废', async ({ page }) => {
  const { post, sale } = fixture(page);
  const order = 'XS-' + unique(), number = 'CG-' + order + '-01';
  const category = '密封件' + unique(), code = 'DQ-' + unique();
  const dialog = modal(page);
  const linked = dialog.getByRole('article').filter({ hasText: number });
  const orderRow = row(page, order, '销售订单');
  const purchase = row(page, number);
  await sale(order);
  await post('categories', { name: category }, 201);
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit(page, '销售订单', order);
  await button(orderRow, '详情').click();
  await button(dialog, '新增采购').click();
  await expect(field(dialog, 'sale').locator('option:checked')).toContainText(order + ' · 已批准');
  await field(dialog, 'amount').fill('3000');
  await field(dialog, 'deposit_value').fill('30');
  await field(dialog, 'description').fill('耐油密封圈');
  await vendor(dialog, code, category);
  await expect(field(dialog, 'amount')).toHaveValue('3000');
  await expect(dialog.locator('[data-deposit]')).toContainText('CNY 900.00');
  await capture(page, 'editor');
  await dialog.getByText('交付及联系信息').click();
  await field(dialog, 'delivery_date').fill('2027-02-03');
  await field(dialog, 'invoice_required').check();
  await button(dialog, '保存草稿').click();
  await expect(linked).toContainText('2027-02-03');
  await button(linked, '提交审批').click();
  await expect(dialog.getByRole('alert')).toContainText('合同原件');
  await attach(page, linked, '初稿.png');
  await send(page, number);

  const older = await page.context().newPage();
  await older.goto(page.url());
  await review(older, number, 'approve');
  await review(page, number, 'reject');
  await field(dialog, 'opinion').fill('补签后再报');
  await button(dialog, '确认审批').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '采购管理', number, 'rejected');
  await button(purchase, '合同附件').click();
  await button(dialog, '替换').click();
  const replacement = dialog.locator('.file-editor');
  await replacement.locator('input[type=file]').setInputFiles({
    name: '签字版.png', mimeType: 'image/png', buffer: await page.locator('.brand').screenshot(),
  });
  await field(replacement, 'reason').fill('已补签');
  await replacement.locator('input[type=file]').dispatchEvent('cancel', { bubbles: true });
  await expect(replacement).toContainText('签字版.png');
  await button(replacement, '确认替换').click();
  await expect(dialog.locator('[data-history]')).toContainText('初稿.png');
  await expect(dialog.locator('[data-current] strong')).toHaveText('签字版.png');
  await page.keyboard.press('Escape');
  await send(page, number);
  await button(modal(older), '确认审批').click();
  await expect(modal(older).getByRole('alert')).toContainText('已变更');
  await older.close();
  await review(page, number, 'approve');
  const round = index => dialog.getByRole('article').filter({ hasText: '第 ' + index + ' 轮 · 申请' });
  await expect(round(1)).toContainText('初稿.png');
  await expect(round(1)).not.toContainText('签字版.png');
  await expect(round(2)).toContainText('签字版.png');
  await capture(page, 'review');
  await button(dialog, '确认审批').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '采购管理', code, 'approved');
  await expect(page.locator('.purchase-totals')).toContainText('CNY 3000.00');
  await expect(page.locator('.purchase-totals')).toContainText('已付货款人民币 0.00 元');
  await capture(page, 'list');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, 'narrow');
  await button(purchase, '详情').click();
  await expect(dialog).toContainText('补签后再报');
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, 'narrow-detail');
  const download = page.waitForEvent('download');
  await button(round(1), '下载 · 初稿.png').click();
  expect((await download).suggestedFilename()).toBe('初稿.png');
  await button(dialog, '更正金额与定金').click();
  await field(dialog, 'amount').fill('3200');
  await field(dialog, 'reason').fill('核对签字金额');
  await expect(dialog.locator('[data-deposit]')).toContainText('CNY 960.00');
  await button(dialog, '确认更正').click();
  await expect(purchase).toContainText('CNY 3200');
  await button(purchase, '详情').click();
  await expect(dialog).toContainText('核对签字金额');
  await expect(dialog).toContainText('CNY 960');
  const change = dialog.getByRole('article').filter({ hasText: '核对签字金额' });
  await expect(change).toContainText(/定金.*900\.00.*→.*960\.00/);
  await round(2).getByText('当时的合同', { exact: true }).click();
  await expect(round(2)).toContainText('CNY 3000');
  await expect(round(2)).toContainText('CNY 900');
  await expect(round(2)).toContainText(order);
  await button(dialog, '查看销售订单').click();
  await expect(dialog).toHaveAccessibleName('订单详情');
  await expect(linked).toContainText('CNY 3200');
  await expect(dialog).toContainText('关联业务有采购合同');
  await expect(button(dialog, '错客作废')).toHaveCount(0);
  await button(linked, '详情').click();
  await button(dialog, '误录作废').click();
  await field(dialog, 'confirm').fill(number);
  await field(dialog, 'reason').fill('采购误录');
  await button(dialog, '确认作废').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '销售订单', order);
  await button(orderRow, '详情').click();
  await expect(linked).toContainText('已作废');
  await expect(button(dialog, '错客作废')).toBeVisible();
  await expect(dialog.locator('.purchase-totals')).toContainText('折合人民币0.00 元');
});

test('采购切换销售保留原币，重复编号保留输入，换币后逐项复核，旧附件页不能跟随改号', async ({ page }) => {
  const { get, post, sale } = fixture(page);
  const a = await sale('USD-' + unique(), 'USD');
  const b = await sale('EUR-' + unique(), 'EUR');
  const number = 'FX-' + unique(), next = number + '-B';
  const code = 'SC-' + unique(), group = '铜材-' + unique();
  await post('categories', { name: group }, 201);
  const dialog = modal(page);
  const edit = name => field(dialog, name);
  await button(page, '采购管理').click();
  await button(page, '新增采购').click();
  const id = await vendor(dialog, code, group);
  await edit('number').fill(number);
  await edit('sale').selectOption(a);
  await edit('amount').fill('7200');
  await edit('deposit_basis').selectOption('amount');
  await edit('deposit_value').fill('720');
  await edit('sale').selectOption(b);
  for (const [name, value] of Object.entries({ currency: 'CNY', amount: '7200', rate: '1', deposit_value: '720' })) {
    await expect(edit(name)).toHaveValue(value);
  }
  await button(dialog, '保存草稿').click();
  await expect(row(page, number)).toContainText('CNY 7200');
  await button(page, '新增采购').click();
  await vendor(dialog, 'SC-' + unique());
  await dialog.getByRole('searchbox').fill(group);
  await button(dialog, '查找').click();
  await expect(edit('supplier').locator('option')).toHaveCount(2);
  await edit('supplier').selectOption(id);
  await expect(edit('supplier').locator('option:checked')).toContainText(code);
  await edit('number').fill(number.toLowerCase());
  await edit('amount').fill('601');
  await button(dialog, '保存草稿').click();
  await expect(dialog.locator('.field-error')).toContainText('采购合同号已使用');
  await expect(edit('amount')).toHaveValue('601');
  await page.keyboard.press('Escape');
  await button(page.getByRole('alertdialog'), '放弃修改').click();

  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await visit(tab, '采购管理', number);
  await button(row(tab, number), '合同附件').click();
  await expect(modal(tab).locator('[data-picker]')).toContainText('选择文件');
  await button(row(page, number), '编辑采购').click();
  await edit('number').fill(next);
  await edit('currency').selectOption('USD');
  await expect(edit('rate')).toHaveValue('');
  await expect(dialog).toContainText(/原 CNY 7200.*汇率 1.*定金 720/);
  await edit('rate').fill('7.25');
  await edit('sale').selectOption(a);
  await expect(edit('rate')).toHaveValue('7.25');
  await button(dialog, '保存修改').click();
  await expect(dialog.getByRole('alert')).toContainText('核对采购币种');
  const check = dialog.getByRole('checkbox', { name: /已核对采购币种/ });
  for (const [name, value] of [['amount', '1000'], ['rate', '7.24'], ['rate', '7.25'], ['deposit_value', '100']]) {
    await check.check();
    await edit(name).fill(value);
    await expect(check).not.toBeChecked();
  }
  await check.check();
  await edit('currency').selectOption('CNY');
  await expect(check).toBeVisible();
  await expect(check).not.toBeChecked();
  await expect(dialog).toContainText(/原 USD 1000.*汇率 7.25.*定金 100/);
  await edit('currency').selectOption('USD');
  await edit('rate').fill('7.25');
  await expect(dialog.locator('[data-deposit]')).toContainText('7250.00 元');
  await check.check();
  await edit('sale').selectOption(b);
  await expect(check).not.toBeChecked();
  await check.check();
  await capture(page, 'currency');
  const saved = page.waitForResponse(r => r.url().endsWith('/edit'));
  await button(dialog, '保存修改').click();
  expect((await saved).status()).toBe(200);
  await expect(row(page, next)).toContainText('USD 1000');
  await modal(tab).locator('[data-picker] input[type=file]').setInputFiles({
    name: '旧窗口.png', mimeType: 'image/png', buffer: await page.locator('.brand').screenshot(),
  });
  await expect(modal(tab).locator('[data-queue]')).toContainText('采购合同号已变更');
  const path = 'purchases/' + rowId(await saved);
  expect((await get(path)).files).toEqual([]);
  await tab.close();
  await button(row(page, next), '详情').click();
  await expect(dialog).toContainText('USD 100');
  await expect(dialog).toContainText('7250.00 元');
});

function rowId(response) {
  return response.url().split('/').at(-2);
}

test('销售尚未批准时只能明确提前采购，销售后来生效仍保留原决定的依据', async ({ page }) => {
  const { get, post, sale } = fixture(page);
  const order = 'SO-' + unique();
  const id = await sale(order, 'CNY', 'pending');
  const dialog = modal(page);
  const number = 'CG-' + order + '-01';
  await button(page, '采购管理').click();
  await button(page, '新增采购').click();
  await field(dialog, 'sale').selectOption(id);
  await vendor(dialog, 'DW-' + unique());
  await field(dialog, 'amount').fill('2000');
  await button(dialog, '保存草稿').click();
  await expect(row(page, number)).toContainText(order + ' · 待审批');
  await attach(page, row(page, number), '订货.png');
  await send(page, number);
  await review(page, number, 'early');
  await expect(field(dialog, 'decision').locator('[value=approve]')).toBeDisabled();
  await button(dialog, '确认审批').click();
  await expect(dialog.getByRole('alert')).toContainText('提前采购原因');
  await field(dialog, 'exception_reason').fill('限期锁定排产');
  await capture(page, 'early');
  await button(dialog, '确认审批').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '销售订单', order);
  await expect(page.locator('[data-list] .facts')).toContainText('其中已批准有效合同额人民币 0.00 元');
  const path = 'sales/' + id;
  await post(path + '/approve', { revision: (await get(path)).revision, opinion: '' });
  await visit(page, '采购管理', order);
  await expect(page.locator('.purchase-totals')).toContainText('CNY 2000.00');
  await button(row(page, number), '详情').click();
  await expect(dialog).toContainText(order + ' · 已批准');
  await expect(dialog).toContainText('确认时销售状态 待审批');
  await expect(dialog).toContainText('限期锁定排产');
});

test('独立采购经批准后仅能补关联已批销售，取消无影响，迟到预览不能覆盖新选择', async ({ page }) => {
  const { sale } = fixture(page);
  const order = 'XS-' + unique(), number = 'CG-' + unique();
  const a = await sale('XS-' + unique());
  const b = await sale(order);
  const pending = await sale('XS-' + unique(), 'CNY', 'pending');
  const dialog = modal(page);
  const purchase = row(page, number);
  await button(page, '采购管理').click();
  await button(page, '新增采购').click();
  await expect(field(dialog, 'sale')).toHaveValue('');
  await vendor(dialog, 'L-' + unique());
  await field(dialog, 'number').fill(number);
  await field(dialog, 'amount').fill('3000');
  await button(dialog, '保存草稿').click();
  await expect(purchase).toContainText('暂未关联');
  await attach(page, purchase, '独立采购.png');
  await send(page, number);
  await review(page, number, 'approve');
  await button(dialog, '确认审批').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '采购管理', number);
  await button(purchase, '详情').click();
  await button(dialog, '补关联销售订单').click();
  const selector = field(dialog, 'sale');
  await expect(selector.locator(`option[value="${pending}"]`)).toHaveCount(0);
  await selector.selectOption(a);
  await expect(dialog.locator('[data-impact]')).toContainText('合同未付 CNY 3000');
  await button(dialog, '取消').click();
  await button(page.getByRole('alertdialog'), '放弃修改').click();
  await expect(purchase).toContainText('暂未关联');
  await button(purchase, '详情').click();
  await button(dialog, '补关联销售订单').click();
  const held = Promise.withResolvers();
  await page.route('**/binding/' + a, route => held.resolve(route), { times: 1 });
  await selector.selectOption(a);
  const route = await held.promise;
  const old = await route.fetch();
  expect(old.status()).toBe(200);
  await selector.selectOption(b);
  const preview = dialog.locator('[data-impact]');
  await expect(preview).toContainText(order);
  await route.fulfill({ response: old });
  await field(dialog, 'reason').fill('买方订单已确定');
  await expect(preview).toContainText(order);
  await expect(preview).toContainText('公司支出不变');
  await capture(page, 'binding');
  await button(dialog, '确认关联').click();
  await expect(purchase).toContainText(order);
  await button(purchase, '详情').click();
  await expect(dialog).toContainText('买方订单已确定');
  await expect(dialog).toContainText('独立采购.png');
  await expect(button(dialog, '补关联销售订单')).toHaveCount(0);
  await button(dialog, '查看销售订单').click();
  await expect(dialog).toHaveAccessibleName('订单详情');
  await expect(dialog).toContainText(number);
  await expect(dialog.locator('.purchase-totals')).toContainText('CNY 3000.00');
});
