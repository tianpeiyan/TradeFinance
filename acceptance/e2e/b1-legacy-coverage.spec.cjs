const { resolve } = require('node:path');
const { test, expect } = require('@playwright/test');

test.use({ trace: 'on' });

const fixture = resolve(__dirname, '../fixtures/b1-legacy-coverage.json');
const version = 'LEG-SET-1';
const shipment = 'LEG-SHIP-2';
const draft = 'LEG-INV-2';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const heading = (scope, name) => scope.getByRole('heading', { name, exact: true });
const main = (page) => page.getByRole('main');
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const panel = (page, name) => main(page).locator('section').filter({ has: heading(page, name) });

async function expectAmount(page, id, expected) {
  const metric = main(page).getByTestId(id);
  await expect(metric).toBeVisible();
  await expect.poll(async () => Number((await metric.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
}

async function expectPendingDelivery(page) {
  await expect(heading(main(page), '结算详情')).toBeVisible();
  await expect(main(page).getByText('待更新', { exact: true }).first()).toBeVisible();
  await expectAmount(page, 'settlement-saved-result', 600);
  const coverage = panel(page, '当前交付待核对');
  await expect(coverage).toBeVisible();
  for (const [number, reason] of [
    [shipment, '出运尚无已确认结汇覆盖'],
    [draft, '结汇草稿待确认'],
  ]) {
    const row = coverage.getByRole('row').filter({ has: link(page, number) });
    await expect(row).toContainText(reason);
    await expect(row.getByRole('cell', { name: '¥400.00', exact: true })).toHaveCount(2);
  }
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
  const history = panel(page, '保存时的未结事项');
  await expect(history).toBeVisible();
  await expect(history.getByRole('link')).toHaveCount(0);
  await expect(main(page).getByText('暂无未结事项', { exact: true })).toHaveCount(0);
}

async function screenshot(page, testInfo, name) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

test('B1 R1: importing a real legacy backup exposes later delivery without rewriting the saved 600', async ({ page }, testInfo) => {
  await page.goto('/');
  await test.step('Import the unedited legacy backup using the demo-data form', async () => {
    await button(page, '演示数据').click();
    const dialog = page.getByRole('dialog', { name: '演示数据' });
    await dialog.getByLabel('演示备份文件', { exact: true }).setInputFiles(fixture);
    await button(dialog, '导入并替换').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  });

  await test.step('Open the original settlement and follow both pending-document links', async () => {
    await nav(page, '出口结算');
    const row = main(page).getByRole('row').filter({ has: link(page, version) });
    await expect(row).toContainText('待更新');
    await link(row, version).click();
    await expectPendingDelivery(page);
    await screenshot(page, testInfo, 'b1-r1-legacy-settlement-600-current-coverage');

    const coverage = panel(page, '当前交付待核对');
    await link(coverage, shipment).click();
    await expect(heading(main(page), '出运单详情')).toBeVisible();
    await expect(panel(page, '交付信息').getByText(shipment, { exact: true })).toBeVisible();
    await page.goBack();

    await link(coverage, draft).click();
    await expect(heading(main(page), '结汇单详情')).toBeVisible();
    await expect(panel(page, '结汇信息').getByText(draft, { exact: true })).toBeVisible();
    await expect(link(panel(page, '引用来源'), shipment)).toBeVisible();
    await expect(button(main(page), '确认应收')).toBeVisible();
    await screenshot(page, testInfo, 'b1-r1-legacy-400-receivable-draft');
    await page.goBack();
  });

  await test.step('Reopen the local save and verify company cash remains 600', async () => {
    await page.reload();
    await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
    await expectPendingDelivery(page);
    await nav(page, '财务看板');
    await expectAmount(page, 'cash-receipts', 600);
    await screenshot(page, testInfo, 'b1-r1-legacy-company-cash-600');
  });
});
