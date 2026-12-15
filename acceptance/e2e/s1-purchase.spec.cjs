const { test, expect } = require('@playwright/test');
const { readFile, writeFile } = require('node:fs/promises');

test.use({ trace: 'on', viewport: { width: 1440, height: 900 } });
const modal = page => page.getByRole('dialog');
const main = page => page.getByRole('main');
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
async function attach(info, name, bytes, contentType = 'application/json') {
  const path = info.outputPath(name);
  await writeFile(path, bytes);
  await info.attach(name, { contentType, path });
}
const shot = async (page, info, name) => attach(info, name + '.png', await page.screenshot(), 'image/png');

async function restore(page, buffer) {
  await btn(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 's1-synthetic.json', mimeType: 'application/json', buffer });
  await btn(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
}

async function restart(page, info, name) {
  await btn(page, '演示数据').click();
  const next = page.waitForEvent('download');
  await btn(modal(page), '导出当前演示').click();
  const body = await readFile(await (await next).path());
  await attach(info, name + '.json', body);
  await page.keyboard.press('Escape');
  await restore(page, body);
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  await page.reload();
}

async function open(page, area, number) {
  await nav(page, area);
  if (number === 'S1-AP') await page.getByRole('tab', { name: '付款申请', exact: true }).click();
  await main(page).getByRole('link', { name: number, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  const { purchaseScenario } = await import('../fixtures/s1-purchase.mjs');
  const { s } = purchaseScenario();
  await page.goto('/');
  await restore(page, Buffer.from(JSON.stringify(await s.exportDemoState())));
});

test('S1-05/07: select B without preselecting a purchase, save 4000 and recover the two balances', async ({ page }, info) => {
  const form = modal(page);
  await nav(page, '付款管理');
  await btn(main(page), '登记付款').click();
  await form.getByText('银行信息与凭证', { exact: true }).click();
  for (const [key, value] of [['付款单号', 'S1-OUT-4000'], ['银行流水号', 'S1-OUT-BANK'],
    ['付款账户', 'S1-TEST'], ['付款金额', '4000'], ['付款日期', '2026-10-21'], ['补录说明', '合成银行记录']]) {
    await field(form, key).fill(value);
  }
  await field(form, '收款方').selectOption({ label: '合成核对供应商' });
  await btn(form, '添加付款分配').click();
  await field(form, '付款类型').selectOption('goods');
  await field(form, '销售订单').selectOption({ label: 'S1-SALE' });
  await field(form, '分配金额').fill('4000');
  await field(form, '关联说明').fill('核对采购 B');
  const purchase = field(form, '采购合同');
  await expect(purchase).toHaveValue('');
  const lines = field(form, '付款申请明细');
  await expect(lines.locator('option')).toHaveText([
    '稍后补充付款申请', /S1-AP.*明细 1.*S1-PO-A.*货款.*CNY.*10,000.00/, /S1-AP.*明细 2.*S1-PO-B.*货款.*CNY.*10,000.00/,
  ]);
  await attach(info, 'S1-05-options.json', JSON.stringify(await lines.locator('option').allTextContents()));
  await lines.selectOption({ index: 2 });
  await expect(purchase.locator('option:checked')).toHaveText('S1-PO-B');
  const preview = form.getByRole('status').filter({ hasText: /S1-SALE.*S1-AP.*明细 2.*S1-PO-B.*分配后剩余.*6,000.00/ });
  await expect(preview).toBeVisible();
  await preview.scrollIntoViewIfNeeded();
  await shot(page, info, 'S1-05-contract-B-6000');
  await btn(form, '保存付款').click();
  await expect(form).toBeHidden();
  await expect(main(page)).toContainText('S1-PO-B');
  await restart(page, info, 'S1-05-payment-b');
  await nav(page, '采购管理');
  await expect(main(page).getByRole('row').filter({ hasText: 'S1-PO-A' })).toContainText(/10,000\.00\s*[¥￥]0\.00/);
  await expect(main(page).getByRole('row').filter({ hasText: 'S1-PO-B' })).toContainText(/10,000\.00\s*[¥￥]4,000\.00/);
  await shot(page, info, 'S1-05-recovered-contracts');
  for (const [contract, amount] of [['S1-PO-A', '10,000.00'], ['S1-PO-B', '6,000.00']]) {
    await open(page, '采购管理', contract);
    await expect(main(page).getByText('合同未付', { exact: true }).locator('..')).toContainText(amount);
  }
  await nav(page, '财务看板');
  await expect(main(page).getByTestId('cash-payments')).toContainText('4,000.00');
  await open(page, '付款管理', 'S1-OUT-4000');
  await btn(main(page), '拆分或重分配').click();
  for (const [index, value] of ['1500', '2500'].entries()) {
    const selector = form.getByRole('combobox', { name: '付款申请明细', exact: true }).nth(index);
    await expect(selector.locator('option').nth(2)).toContainText(/明细 2.*S1-PO-B.*货款.*CNY.*10,000.00/);
    await selector.selectOption({ index: 2 });
    await field(form, '分配金额').nth(index).fill(value);
  }
  await expect(form.getByRole('status').filter({ hasText: /S1-PO-B.*分配后剩余.*6,000.00/ })).toHaveCount(2);
  await shot(page, info, 'S1-05-split-credit');
  await form.getByRole('combobox', { name: '采购合同', exact: true }).nth(1).selectOption({ label: 'S1-PO-A' });
  await field(form, '拆分依据').fill('合成错误关联');
  await btn(form, '确认拆分').click();
  await expect(form.getByRole('alert')).toContainText(/付款申请明细.*采购合同/);
  await page.keyboard.press('Escape');
  await nav(page, '财务看板');
  await expect(main(page).getByTestId('cash-payments')).toContainText('4,000.00');
});

test('S1-06/07: keep entered purchase currency across sales, recheck currency changes and resume a foreign purchase', async ({ page }, info) => {
  const form = modal(page);
  await nav(page, '采购管理');
  await btn(main(page), '新增采购').click();
  const sale = field(form, '销售订单');
  const currency = field(form, '币种');
  const rate = field(form, '人民币汇率');
  const amount = field(form, '合同金额');
  await sale.selectOption({ label: 'S1-USD' });
  await field(form, '供应商').selectOption({ label: '合成核对供应商' });
  await field(form, '采购合同号').fill('S1-FX-PO');
  await currency.selectOption('CNY');
  await amount.fill('7200');
  await field(form, '定金约定方式').selectOption('amount');
  await field(form, '约定定金').fill('720');
  await field(form, '采购内容').fill('合成外币核对采购');
  await sale.selectOption({ label: 'S1-EUR' });
  await expect(currency).toHaveValue('CNY');
  await expect(rate).toHaveValue('1');
  await expect(amount).toHaveValue('7200');
  await shot(page, info, 'S1-06-kept-CNY');
  await btn(form, '保存草稿').click();
  await expect(form).toBeHidden();
  await open(page, '采购管理', 'S1-FX-PO');
  await btn(main(page), '编辑采购').click();
  await currency.selectOption('USD');
  await expect(rate).toHaveValue('');
  await expect(form).toContainText(/原 CNY.*7200.*汇率 1.*定金 720/);
  await rate.fill('7.25');
  await sale.selectOption({ label: 'S1-USD' });
  await expect(rate).toHaveValue('7.25');
  await btn(form, '保存修改').click();
  await expect(form.getByRole('alert')).toContainText(/核对.*定金/);
  await shot(page, info, 'S1-06-review-required');
  await page.keyboard.press('Escape');
  await btn(main(page), '编辑采购').click();
  await expect(rate).toHaveValue('7.25');
  await expect(form).toContainText(/原 CNY.*7200.*汇率 1.*定金 720/);
  const check = field(form, '已核对采购币种、汇率、合同金额和定金');
  await expect(check).not.toBeChecked();
  await amount.fill('1000');
  await check.check();
  await field(form, '约定定金').fill('100');
  await expect(check).not.toBeChecked();
  await check.check();
  await btn(form, '保存修改').click();
  await expect(form).toBeHidden();
  await restart(page, info, 'S1-06-foreign-purchase');
  await open(page, '采购管理', 'S1-FX-PO');
  await expect(main(page)).toContainText(/S1-USD.*人民币汇率\s*7\.25.*合同折合人民币\s*[¥￥]7,250\.00/s);
  await expect(main(page)).toContainText(/约定定金\s*(US)?\$100\.00/);
  await shot(page, info, 'S1-06-recovered-USD');
});

test('S1-05: the same line is identifiable in normal payment and follow-up linking, direct costs have no purchase', async ({ page }, info) => {
  const { purchaseScenario, date } = await import('../fixtures/s1-purchase.mjs');
  const { s, saleId, supplierId } = purchaseScenario();
  const expense = s.createPaymentApplication({ date, payeeId: supplierId, number: 'S1-EXP', purpose: '合成运费',
    lines: [{ type: 'direct', saleId, amount: 500 }] }, { submit: true });
  s.approvePaymentApplication(expense);
  const id = s.recordExceptionalPayment({ paymentMethod: '银行转账', number: 'S1-FOLLOW', bankReference: 'S1-FOLLOW-BANK', account: 'TEST',
    amount: 4200, date, payeeId: supplierId, reason: '合成补充手续' });
  s.allocateExceptionalPayment(id, { saleId, type: 'goods', amount: 4000, reason: '先归订单' });
  await restore(page, Buffer.from(JSON.stringify(await s.exportDemoState())));
  const form = modal(page);
  await open(page, '付款管理', 'S1-AP');
  await btn(main(page), '登记付款').click();
  await field(form, '付款金额').fill('4000');
  await expect(form.getByRole('group', { name: '本次分配' })).toContainText(/S1-SALE.*明细 1.*S1-PO-A.*分配后剩余.*6,000.00/s);
  await page.keyboard.press('Escape');
  await open(page, '付款管理', 'S1-FOLLOW');
  await btn(main(page), '补充手续').click();
  const lines = field(form, '付款申请明细');
  await expect(lines.locator('option').nth(2)).toContainText(/S1-AP.*明细 2.*S1-PO-B.*货款.*CNY.*10,000.00/);
  await lines.selectOption({ index: 2 });
  await expect(form.getByRole('status').filter({ hasText: /S1-PO-B.*分配后剩余.*6,000.00/ })).toBeVisible();
  await field(form, '关联说明').fill('核实为合同B');
  await shot(page, info, 'S1-05-link-B');
  await btn(form, '保存关联').click();
  await expect(form).toBeHidden();
  await btn(main(page), '补充关联').click();
  await field(form, '付款类型').selectOption('direct');
  await field(form, '销售订单').selectOption({ label: 'S1-SALE' });
  await field(form, '分配金额').fill('200');
  await lines.selectOption({ index: 1 });
  await expect(form.getByRole('status').filter({ hasText: /S1-SALE.*S1-EXP.*无采购合同.*直接费用.*CNY.*分配后剩余.*300.00/ })).toBeVisible();
  await field(form, '关联说明').fill('合成运费');
  await shot(page, info, 'S1-05-direct-cost');
  await btn(form, '保存关联').click();
  await expect(form).toBeHidden();
  await nav(page, '财务看板');
  await expect(main(page).getByTestId('cash-payments')).toContainText('4,200.00');
});
