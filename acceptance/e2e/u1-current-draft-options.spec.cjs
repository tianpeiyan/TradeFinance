const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const dialog = (page) => page.getByRole('dialog');
const main = (page) => page.getByRole('main');
const field = (scope, name) => scope.getByLabel(name, { exact: true });

async function createCustomer(page, name, code) {
  await nav(page, '客户管理').click();
  await button(main(page), '新建客户').click();
  await field(dialog(page), '客户名称').fill(name);
  await field(dialog(page), '客户代码').fill(code);
  await field(dialog(page), '客户类型').selectOption({ label: '客户' });
  await button(dialog(page), '保存').click();
  await expect(dialog(page)).toBeHidden();
  await expect(main(page).getByText(name, { exact: true })).toBeVisible();
}

test('U1 R1: a preserved sales draft uses current customer choices after another customer is created, without losing its fields or attachment', async ({ page }) => {
  const file = { name: 'u1-r1-synthetic-contract.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic U1 R1 attachment only') };
  await page.goto('/');
  await page.getByLabel('当前身份').selectOption({ label: '老板' });
  if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '重置演示').click();
  await createCustomer(page, 'U1 R1 合成客户 A', 'U1-R1-A');
  await nav(page, '销售管理').click();
  await button(main(page), '新建销售订单').click();
  await field(dialog(page), '客户').selectOption({ label: 'U1 R1 合成客户 A' });
  await field(dialog(page), '合同编号').fill('U1-R1-ORDER');
  await field(dialog(page), '合同金额').fill('1000');
  await field(dialog(page), '货物概述').fill('需要保留的合成业务说明');
  await field(dialog(page), '合同附件').setInputFiles(file);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(main(page).getByRole('link', { name: 'U1-R1-ORDER', exact: true })).toHaveCount(0);

  await createCustomer(page, 'U1 R1 合成客户 B', 'U1-R1-B');
  await nav(page, '销售管理').click();
  await button(main(page), '新建销售订单').click();
  await expect(field(dialog(page), '合同编号')).toHaveValue('U1-R1-ORDER');
  await expect(field(dialog(page), '合同金额')).toHaveValue('1000');
  await expect(field(dialog(page), '货物概述')).toHaveValue('需要保留的合成业务说明');

  // The saved draft must be merged with current business choices. Merely
  // replacing the newly rendered form with an old DOM loses customer B.
  await field(dialog(page), '客户').selectOption({ label: 'U1 R1 合成客户 B' });
  await button(dialog(page), '保存草稿').click();
  await expect(dialog(page)).toBeHidden();
  const row = main(page).getByTestId('sales-row-U1-R1-ORDER');
  await expect(row).toContainText('U1 R1 合成客户 B');
  await row.getByRole('link', { name: 'U1-R1-ORDER', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('tab', { name: '合同资料与记录', exact: true }).click();
  await button(main(page), file.name).click();
  const downloaded = await pending;
  expect(await readFile(await downloaded.path())).toEqual(file.buffer);
});
