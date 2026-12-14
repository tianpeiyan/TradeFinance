const { test, expect } = require('@playwright/test');

test.use({ trace: 'on' });
test.setTimeout(120_000);

const customer = 'B1 分批交付合成客户';
const sale = 'B1-UI-SALES-1000';
const first = { ship: 'B1-UI-SHIP-600', receivable: 'B1-UI-INV-600', receipt: 'B1-UI-WIRE-600', amount: 600 };
const second = { ship: 'B1-UI-SHIP-400', receivable: 'B1-UI-INV-400', receipt: 'B1-UI-WIRE-400', amount: 400 };
const v1 = 'B1-UI-SET-V1';
const v2 = 'B1-UI-SET-V2';
const date = '2026-06-20';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const dialog = (page) => page.getByRole('dialog');
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const row = (scope, number) => scope.getByRole('row').filter({ hasText: number });

async function openRecord(page, module, number) {
  await nav(page, module);
  await link(main(page), number).click();
}

async function money(page, id, value) {
  const element = main(page).getByTestId(id);
  await expect(element).toBeVisible();
  await expect.poll(async () => Number((await element.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(value);
}

async function shot(page, testInfo, name) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

async function createSale(page) {
  await nav(page, '客户管理');
  await button(page, '新建往来单位').click();
  await field(dialog(page), '单位名称').fill(customer);
  await field(dialog(page), '往来类型').selectOption({ label: '客户' });
  await button(dialog(page), '保存').click();
  await nav(page, '销售管理');
  await button(page, '新建销售订单').click();
  await field(dialog(page), '客户').selectOption({ label: customer });
  await field(dialog(page), '订单号').fill(sale);
  await field(dialog(page), '合同金额').fill('1000');
  await field(dialog(page), '币种').selectOption({ label: 'CNY' });
  await field(dialog(page), '合同附件').setInputFiles({
    name: 'synthetic-b1-coverage.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic B1 two-part delivery.'),
  });
  await button(dialog(page), '提交审批').click();
  await nav(page, '工作台');
  await button(row(main(page), sale), '查看').click();
  await button(dialog(page), '通过').click();
  await expect(dialog(page)).toBeHidden();
}

async function createDelivery(page, batch) {
  await openRecord(page, '销售管理', sale);
  await button(page, '新增出运').click();
  await field(dialog(page), '出运单号').fill(batch.ship);
  await field(dialog(page), '出运金额').fill(String(batch.amount));
  await field(dialog(page), '交付概述').fill('模拟分批交付');
  await button(dialog(page), '保存').click();
  await openRecord(page, '出运管理', batch.ship);
  await button(page, '生成结汇单').click();
  await field(dialog(page), '结汇单号').fill(batch.receivable);
  await button(dialog(page), '保存草稿').click();
  await expect(dialog(page)).toBeHidden();
}

async function confirm(page) {
  await button(main(page), '确认应收').click();
  await button(dialog(page), '确认应收').click();
  await expect(dialog(page)).toBeHidden();
}

async function registerAndCollect(page, batch) {
  await nav(page, '收款管理');
  await button(page, '登记收款').click();
  await field(dialog(page), '收款单号').fill(batch.receipt);
  await field(dialog(page), '客户').selectOption({ label: customer });
  await field(dialog(page), '收款金额').fill(String(batch.amount));
  await field(dialog(page), '收款日期').fill(date);
  await button(dialog(page), '保存收款').click();
  await openRecord(page, '收款管理', batch.receipt);
  await button(page, '关联订单').click();
  await field(dialog(page), '销售订单').selectOption({ label: sale });
  await field(dialog(page), '分配金额').fill(String(batch.amount));
  await button(dialog(page), '确认分配').click();
  await openRecord(page, '结汇管理', batch.receivable);
  await button(page, '核销收款').click();
  const source = row(dialog(page), batch.receipt);
  await source.getByRole('checkbox', { name: '选择该款项', exact: true }).check();
  await field(source, '核销金额').fill(String(batch.amount));
  await button(dialog(page), '确认核销').click();
  await money(page, 'cash-formal-receipts', batch.amount);
}

async function saveSettlement(page, number) {
  await button(main(page), '保存结算').click();
  await field(dialog(page), '结算单号').fill(number);
  await field(dialog(page), '结算日期').fill(date);
  await button(dialog(page), '保存结算').click();
  await expect(dialog(page)).toBeHidden();
}

test('B1 UI 3: later delivery and its draft require review without rewriting the 600 settlement', async ({ page }, testInfo) => {
  await page.goto('/');
  await createSale(page);
  await createDelivery(page, first);
  await confirm(page);
  await registerAndCollect(page, first);

  await nav(page, '出口结算');
  await button(page, '发起结算').click();
  await field(dialog(page), '销售订单').selectOption({ label: sale });
  await button(dialog(page), '提取数据').click();
  await money(page, 'settlement-preview-result', 600);
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
  await expect(main(page).getByText('暂无未结事项', { exact: true })).toBeVisible();
  await saveSettlement(page, v1);
  await money(page, 'settlement-saved-result', 600);

  await createDelivery(page, second);
  await nav(page, '财务看板');
  await money(page, 'cash-receipts', 600);
  await openRecord(page, '出口结算', v1);
  await money(page, 'settlement-saved-result', 600);
  await expect(main(page).getByText(/来源已变化/)).toBeVisible();
  await expect(main(page).getByRole('heading', { name: '当前交付待核对' })).toBeVisible();
  await expect(row(main(page), second.ship)).toContainText('出运尚无已确认结汇覆盖');
  await expect(row(main(page), second.receivable)).toContainText('结汇草稿待确认');
  await expect(main(page).getByText('暂无未结事项', { exact: true })).toHaveCount(0);
  await shot(page, testInfo, 'b1-coverage-v1-stale-600');

  await link(main(page), second.ship).click();
  await expect(main(page).getByRole('heading', { name: '出运单详情' })).toBeVisible();
  await expect(main(page).getByText(second.ship, { exact: true })).toBeVisible();
  await page.goBack();
  await button(main(page), '重新提取').click();
  await money(page, 'settlement-preview-result', 600);
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
  await expect(row(main(page), second.ship)).toContainText('400.00');
  await expect(row(main(page), second.receivable)).toContainText('400.00');
  await shot(page, testInfo, 'b1-coverage-preview-600-and-second-batch');
  await link(main(page), second.receivable).click();
  await expect(main(page).getByRole('heading', { name: '结汇单详情' })).toBeVisible();
  await confirm(page);
  await registerAndCollect(page, second);

  await openRecord(page, '出口结算', v1);
  await button(main(page), '重新提取').click();
  await money(page, 'settlement-preview-result', 1000);
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
  await expect(main(page).getByText('暂无未结事项', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '收支明细', exact: true }).click();
  await expect(row(main(page), first.receipt)).toContainText('600.00');
  await expect(row(main(page), second.receipt)).toContainText('400.00');
  await saveSettlement(page, v2);
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  await page.reload();
  await money(page, 'settlement-saved-result', 1000);
  for (const number of [first.receipt, second.receipt]) {
    await row(main(page), number).getByText('查看明细', { exact: true }).click();
  }
  await expect(link(main(page), first.receivable)).toBeVisible();
  await expect(link(main(page), second.receivable)).toBeVisible();
  await shot(page, testInfo, 'b1-coverage-v2-1000-restored');

  await page.getByRole('tab', { name: '历史版本', exact: true }).click();
  await link(main(page), v1).click();
  await money(page, 'settlement-saved-result', 600);
  await expect(link(main(page), second.receivable)).toHaveCount(0);
  await nav(page, '财务看板');
  await money(page, 'cash-receipts', 1000);
});
