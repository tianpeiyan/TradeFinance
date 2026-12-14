const { test, expect } = require('@playwright/test');
const { readFile, writeFile } = require('node:fs/promises');

test.use({ trace: 'on', viewport: { width: 1440, height: 900 } });
test.setTimeout(90000);

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const dialog = (page) => page.getByRole('dialog');
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const proof = { name: 'synthetic-A-terms.txt', mimeType: 'text/plain', buffer: Buffer.from('S1 synthetic A-only terms\n签收依据') };
async function screenshot(page, info, name) {
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path, fullPage: !(await dialog(page).isVisible()), animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}
async function open(page, area, number) {
  await nav(page, area);
  await link(main(page), number).click();
}
async function close(page) {
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
}
async function replace(page, buffer) {
  await button(page, '演示数据').click();
  await field(dialog(page), '演示备份文件').setInputFiles({ name: 's1-synthetic.json', mimeType: 'application/json', buffer });
  await button(dialog(page), '导入并替换').click();
  await expect(dialog(page)).toBeHidden();
}
async function download(page, scope, label) {
  const event = page.waitForEvent('download');
  await button(scope, label).click();
  const file = await event;
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}
async function backup(page, info, name) {
  await button(page, '演示数据').click();
  const buffer = await download(page, dialog(page), '导出当前演示');
  const path = info.outputPath(name + '.json');
  await writeFile(path, buffer);
  await info.attach(name + '.json', { path, contentType: 'application/json' });
  await close(page);
  return buffer;
}
async function enterTerms(form, discount) {
  await field(form, '结汇单号').fill('S1-AR-A');
  await field(form, '发票号码').fill('S1-INV-A');
  await field(form, '备注').fill('甲单独有的约定');
  await field(form, '预计收款日期').fill('2026-12-31');
  await field(form, '结汇方式').fill('甲单付款条件');
  await button(form, '添加调整').click();
  await field(form, '调整金额').fill(discount);
  await field(form, '调整原因').fill('甲单约定折让');
  await field(form, '结汇附件').setInputFiles(proof);
}
async function expectBlank(form) {
  for (const name of ['结汇单号', '发票号码', '备注', '预计收款日期', '结汇方式', '结汇附件']) {
    await expect(field(form, name)).toHaveValue(name === '结汇单号' ? /^[A-Z]+-[A-F0-9]{8}$/ : '');
  }
  await expect(field(form, '调整金额')).toHaveCount(0);
  await expect(form).not.toContainText('甲单约定折让');
}
async function expectTerms(form) {
  await expect(field(form, '结汇单号')).toHaveValue('S1-AR-A');
  await expect(field(form, '发票号码')).toHaveValue('S1-INV-A');
  await expect(field(form, '备注')).toHaveValue('甲单独有的约定');
  await expect(field(form, '预计收款日期')).toHaveValue('2026-12-31');
  await expect(field(form, '结汇方式')).toHaveValue('甲单付款条件');
  await expect(field(form, '调整金额')).toHaveValue('-500');
  await expect(field(form, '调整原因')).toHaveValue('甲单约定折让');
  await expect(field(form, '结汇附件')).toHaveValue(/synthetic-A-terms\.txt$/);
}

test.beforeEach(async ({ page }) => {
  const { createSession } = await import('../../src/demo-acceptance-adapter.mjs');
  const s = createSession();
  const a = s.createCustomer({ name: '合成客户甲' });
  const b = s.createCustomer({ name: '合成客户乙' });
  const date = '2026-06-20';
  for (const [number, customerId] of [['S1-A', a], ['S1-A2', a], ['S1-B', b]]) {
    const saleId = s.createSale({ number, customerId, date, amount: 10000 }, { submit: true });
    s.approveSale(saleId);
    if (number === 'S1-A') s.createShipment({ saleId, date, number: 'S1-SHIP', amount: 10000, description: '合成出运' });
  }
  await page.goto('/');
  await replace(page, Buffer.from(JSON.stringify(await s.exportDemoState())));
});

for (const savedDraft of [true, false]) {
  test('S1-01: correct CNY to USD and recover ' + (savedDraft ? 'a saved draft' : 'an unsaved editor'), async ({ page }, info) => {
    const form = dialog(page);
    const key = savedDraft ? 's1-01-saved' : 's1-01-unsaved';
    await open(page, '出运管理', 'S1-SHIP');
    await button(main(page), '生成结汇单').click();
    await enterTerms(form, '-720');
    if (savedDraft) {
      await button(form, '保存草稿').click();
      await button(main(page), '编辑草稿').click();
    }
    await field(form, '备注').fill('关窗后继续核对');
    await close(page);
    await open(page, '出运管理', 'S1-SHIP');
    await button(main(page), '更正出运').click();
    if (!savedDraft) await field(form, '出运金额').clear();
    await field(form, '币种').selectOption('USD');
    await expect(field(form, '出运金额')).toHaveValue('');
    await expect(field(form, '人民币汇率')).toHaveValue('');
    await expect(form).toContainText('CNY 10000');
    await field(form, '出运金额').fill('10000');
    await field(form, '人民币汇率').fill('7.2');
    await field(form, '更正原因').fill('核对合成美元发票');
    await button(form, '保存更正').click();
    await expect(form.getByRole('alert')).toContainText('已核对新币种');
    await field(form, '已核对新币种的出运金额及汇率').check();
    await button(form, '保存更正').click();
    await expect(form).toBeHidden();
    if (savedDraft) await open(page, '结汇管理', 'S1-AR-A');
    await button(main(page), savedDraft ? '重新核对来源' : '生成结汇单').click();
    await expect(field(form, '币种')).toHaveValue('USD');
    await expect(field(form, '人民币汇率')).toHaveValue('7.2');
    await expect(field(form, '调整金额')).toHaveValue('');
    await expect(field(form, '备注')).toHaveValue('关窗后继续核对');
    await expect(form).toContainText('CNY -720');
    await expect(form).not.toContainText('9,280.00');
    await field(form, '已核对新币种的来源金额、汇率和全部调整').scrollIntoViewIfNeeded();
    await screenshot(page, info, key + '-review');
    await field(form, '调整金额').fill('-100');
    const check = field(form, '已核对新币种的来源金额、汇率和全部调整');
    await check.check();
    if (savedDraft) await button(form, '刷新来源预览').click();
    await close(page);
    await button(main(page), savedDraft ? '重新核对来源' : '生成结汇单').click();
    await expect(check).not.toBeChecked();
    await expect(field(form, '调整金额')).toHaveValue('-100');
    await expect(form).toContainText('71,280.00');
    const save = button(form, savedDraft ? '保存核对结果' : '保存草稿');
    await save.click();
    await expect(form.getByRole('alert')).toContainText('已核对新币种');
    await check.check();
    await save.click();
    await expect(form).toBeHidden();
    await button(main(page), '确认应收').click();
    await button(form, '确认应收').click();
    await expect(form).toBeHidden();
    await expect(main(page)).toContainText('已确认');
    await expect(main(page)).toContainText('71,280.00');
    await expect(main(page)).toContainText('9,900.00');
    if (savedDraft) {
      await main(page).getByText('来源变更记录', { exact: true }).click();
      await expect(main(page)).toContainText('原币种核对');
      await expect(main(page)).toContainText('新币种核对');
    }
    await screenshot(page, info, key + '-confirmed');
    const bytes = await backup(page, info, key);
    await replace(page, bytes);
    await page.reload();
    await open(page, '结汇管理', 'S1-AR-A');
    await expect(main(page)).toContainText('71,280.00');
    expect(await download(page, main(page), proof.name)).toEqual(proof.buffer);
  });
}

test('S1-02: editable orders stay isolated across customers, same-customer orders, closing and saving the other order', async ({ page }, info) => {
  const form = dialog(page);
  const choose = (label) => field(form, '销售订单').selectOption({ label });
  await nav(page, '结汇管理');
  await button(main(page), '新建结汇单').click();
  await choose('S1-A');
  await enterTerms(form, '-500');
  await choose('S1-B');
  await expectBlank(form);
  await expect(form).toContainText('合成客户乙');
  await screenshot(page, info, 's1-02-customer-B-empty');
  await field(form, '结汇单号').fill('S1-AR-B');
  await field(form, '备注').fill('乙独立内容');
  await choose('S1-A2');
  await expectBlank(form);
  await expect(form).toContainText('合成客户甲');
  await choose('S1-A');
  await expectTerms(form);
  await close(page);
  await button(main(page), '新建结汇单').click();
  await expectTerms(form);
  await choose('S1-B');
  await expect(field(form, '结汇单号')).toHaveValue('S1-AR-B');
  await expect(field(form, '备注')).toHaveValue('乙独立内容');
  await expect(field(form, '结汇附件')).toHaveValue('');
  await button(form, '保存草稿').click();
  await expect(main(page)).toContainText('乙独立内容');
  await expect(main(page)).not.toContainText(proof.name);
  await nav(page, '结汇管理');
  await button(main(page), '新建结汇单').click();
  await choose('S1-A');
  await expectTerms(form);
  await screenshot(page, info, 's1-02-customer-A-restored');
  await button(form, '保存草稿').click();
  await expect(main(page)).toContainText('9,500.00');
  const bytes = await backup(page, info, 's1-02-isolated');
  await replace(page, bytes);
  await page.reload();
  await open(page, '结汇管理', 'S1-AR-A');
  expect(await download(page, main(page), proof.name)).toEqual(proof.buffer);
  await open(page, '结汇管理', 'S1-AR-B');
  await expect(main(page)).not.toContainText(proof.name);
  await expect(main(page)).toContainText('10,000.00');
});

test('S1-02: moving a shipment to a different customer cannot restore the previous order editor', async ({ page }, info) => {
  const form = dialog(page);
  await open(page, '出运管理', 'S1-SHIP');
  await button(main(page), '生成结汇单').click();
  await enterTerms(form, '-500');
  await close(page);
  await button(main(page), '更正出运').click();
  await field(form, '销售订单').selectOption({ label: 'S1-B' });
  await field(form, '更正原因').fill('更正合成订单归属');
  await button(form, '保存更正').click();
  await expect(form).toBeHidden();
  await button(main(page), '生成结汇单').click();
  await expectBlank(form);
  await expect(form).toContainText('合成客户乙');
  await screenshot(page, info, 's1-02-moved-shipment');
  await close(page);
  await button(main(page), '更正出运').click();
  await field(form, '销售订单').selectOption({ label: 'S1-A' });
  await field(form, '更正原因').fill('返回合成原单');
  await button(form, '保存更正').click();
  await expect(form).toBeHidden();
  await button(main(page), '生成结汇单').click();
  await expectTerms(form);
});
