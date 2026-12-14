const { test, expect } = require('@playwright/test');

test.use({ trace: 'on' });
test.setTimeout(120_000);

const customer = 'B2 交付合成客户';
const sale = 'B2-U01-SALE';
const original = 'B2-U01-SHIP';
const invalid = 'B2-U01-VOID';
const invoice = 'B2-U01-AR';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const dialog = (page) => page.getByRole('dialog');
const panel = (page, name) => main(page).locator('section').filter({
  has: page.getByRole('heading', { name, exact: true }),
});
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const proof = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('B2 synthetic acceptance evidence only.') });

async function openRecord(page, pageName, record) {
  await nav(page, pageName);
  await link(main(page), record).click();
}

async function money(page, id, amount) {
  const metric = main(page).getByTestId(id);
  await expect(metric).toBeVisible();
  await expect.poll(async () => Number((await metric.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(amount);
}

async function attach(page, testInfo, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

async function createSale(page) {
  await nav(page, '客户管理');
  await button(page, '新建往来单位').click();
  await field(dialog(page), '单位名称').fill(customer);
  await button(dialog(page), '保存').click();
  await nav(page, '销售管理');
  await button(page, '新建销售订单').click();
  await field(dialog(page), '客户').selectOption({ label: customer });
  await field(dialog(page), '订单号').fill(sale);
  await field(dialog(page), '合同金额').fill('12000');
  await field(dialog(page), '合同附件').setInputFiles(proof('b2-u01-contract.txt'));
  await button(dialog(page), '提交审批').click();
  await nav(page, '工作台');
  await button(page.getByTestId('approval-row-' + sale), '查看').click();
  await button(dialog(page), '通过').click();
}

async function createShipment(page, number, amount) {
  await openRecord(page, '销售管理', sale);
  await button(main(page), '新增出运').click();
  await field(dialog(page), '出运单号').fill(number);
  await field(dialog(page), '出运金额').fill(String(amount));
  await field(dialog(page), '交付概述').fill('合成交付更正验收');
  await field(dialog(page), '出运附件').setInputFiles(proof('b2-u01-source.txt'));
  await button(dialog(page), '保存').click();
  await expect(dialog(page)).toBeHidden();
}

test('B2 U01: correct a shipment, re-review the same draft, and trace voids and protected sources', async ({ page }, testInfo) => {
  await page.goto('/');
  await createSale(page);

  let draftUrl;
  await test.step('登记误录 10,000 并生成原结汇草稿', async () => {
    await createShipment(page, original, 10000);
  await page.getByRole('tab', { name: '收付款', exact: true }).click();
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
    await money(page, 'shipped-amount', 10000);
  await page.getByRole('tab', { name: '出运与结汇', exact: true }).click();
    await link(panel(page, '关联出运单'), original).click();
    await button(main(page), '生成结汇单').click();
    await field(dialog(page), '结汇单号').fill(invoice);
    await button(dialog(page), '保存草稿').click();
    await expect(dialog(page)).toBeHidden();
    draftUrl = page.url();
    await expect(panel(page, '应收金额')).toContainText('10,000.00');
  });

  await test.step('在原出运更正为 1,000，并核对受影响草稿和更正历史', async () => {
    await link(panel(page, '引用来源'), original).click();
    await button(main(page), '更正出运').click();
    await field(dialog(page), '出运金额').fill('1000');
    await field(dialog(page), '更正原因').fill('按照合成提单更正录入金额');
    await button(dialog(page), '保存更正').click();
    await main(page).getByText('出运变更记录', { exact: true }).click();
    await expect(panel(page, '出运更正历史')).toContainText('按照合成提单更正录入金额');
    await expect(panel(page, '出运更正历史')).toContainText('10,000.00');
    await expect(panel(page, '出运更正历史')).toContainText('1,000.00');
    await expect(panel(page, '结汇引用')).toContainText('请重新核对相关结汇单草稿的出运信息');
    await attach(page, testInfo, 'b2-u01-corrected-shipment-with-history');
    await openRecord(page, '销售管理', sale);
  await page.getByRole('tab', { name: '收付款', exact: true }).click();
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
    await money(page, 'shipped-amount', 1000);
    await expect(main(page)).toContainText('最终应收尚未确认');
    await nav(page, '财务看板');
  await page.getByRole('tab', { name: '当前往来', exact: true }).click();
    await money(page, 'receivable-amount', 0);
    await openRecord(page, '销售管理', sale);
  });

  await test.step('原草稿旧来源确认被拦截，重新核对并确认同一单据', async () => {
  await page.getByRole('tab', { name: '出运与结汇', exact: true }).click();
    await link(panel(page, '关联结汇单'), invoice).click();
    await expect(page).toHaveURL(draftUrl);
    const comparison = panel(page, '来源待重新核对');
    await expect(comparison).toContainText('10,000.00');
    await expect(comparison).toContainText('1,000.00');
    await button(main(page), '确认应收').click();
    await button(dialog(page), '确认应收').click();
    await expect(dialog(page).getByRole('alert')).toContainText('结汇来源已变化');
    await attach(page, testInfo, 'b2-u01-stale-confirmation-blocked');
    await button(dialog(page), '取消').click();
    await button(main(page), '重新核对来源').click();
    await expect(dialog(page).getByRole('status')).toContainText('1,000.00');
    await button(dialog(page), '保存核对结果').click();
    await expect(dialog(page)).toBeHidden();
    await expect(page).toHaveURL(draftUrl);
    await main(page).getByText('来源变更记录', { exact: true }).click();
    await expect(panel(page, '来源核对历史')).toContainText('来源版本 1');
    await expect(panel(page, '来源核对历史')).toContainText('来源版本 2');
    await button(main(page), '确认应收').click();
    await button(dialog(page), '确认应收').click();
    await expect(dialog(page)).toBeHidden();
    await expect(panel(page, '结汇信息')).toContainText('已确认');
    await attach(page, testInfo, 'b2-u01-same-receivable-confirmed');
  });

  await test.step('已确认实际来源锁住关键字段，并能补充船务资料', async () => {
    await link(panel(page, '引用来源'), original).click();
    await expect(panel(page, '结汇引用')).toContainText('只能补充船务信息，不能作废');
    await expect(button(main(page), '作废出运')).toHaveCount(0);
    await button(main(page), '补充船务信息').click();
    await expect(link(dialog(page), invoice)).toBeVisible();
    await expect(field(dialog(page), '出运金额')).toBeDisabled();
    await expect(field(dialog(page), '币种')).toBeDisabled();
    await field(dialog(page), '船名').fill('B2 合成船名');
    await field(dialog(page), '补充出运附件').setInputFiles(proof('b2-u01-supplement.txt'));
    await field(dialog(page), '更正原因').fill('补充合成船务凭证');
    await button(dialog(page), '保存更正').click();
    await main(page).getByText('出运变更记录', { exact: true }).click();
    await expect(panel(page, '出运更正历史')).toContainText('B2 合成船名');
    await expect(button(panel(page, '出运附件'), 'b2-u01-source.txt')).toBeVisible();
    await expect(button(panel(page, '出运附件'), 'b2-u01-supplement.txt')).toBeVisible();
  });

  await test.step('作废另一份未引用出运，累计移除且新单无法引用作废来源', async () => {
    await createShipment(page, invalid, 500);
  await page.getByRole('tab', { name: '收付款', exact: true }).click();
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
    await money(page, 'shipped-amount', 1500);
  await page.getByRole('tab', { name: '出运与结汇', exact: true }).click();
    await link(panel(page, '关联出运单'), invalid).click();
    await button(main(page), '作废出运').click();
    await field(dialog(page), '作废原因').fill('合成验收单据作废');
    await button(dialog(page), '确认作废').click();
    await expect(panel(page, '交付信息')).toContainText('已作废');
    await expect(panel(page, '交付信息')).toContainText('500.00');
    await main(page).getByText('出运变更记录', { exact: true }).click();
    await expect(panel(page, '出运更正历史')).toContainText('合成验收单据作废');
    await expect(button(main(page), '生成结汇单')).toHaveCount(0);
    await attach(page, testInfo, 'b2-u01-void-with-retained-history');
    await openRecord(page, '销售管理', sale);
  await page.getByRole('tab', { name: '收付款', exact: true }).click();
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
    await money(page, 'shipped-amount', 1000);
    await money(page, 'receivable-amount', 1000);
    await button(main(page), '生成结汇单').click();
    await field(dialog(page), '来源方式').selectOption('shipment');
    await expect(dialog(page).getByRole('checkbox', { name: new RegExp(original) })).toBeVisible();
    await expect(dialog(page).getByRole('checkbox', { name: new RegExp(original) })).toBeDisabled();
    await expect(dialog(page).getByRole('checkbox', { name: new RegExp(invalid) })).toHaveCount(0);
    await button(dialog(page), '取消').click();
    await nav(page, '财务看板');
  await page.getByRole('tab', { name: '当前往来', exact: true }).click();
    await money(page, 'shipped-amount', 1000);
    await money(page, 'receivable-amount', 1000);
  await page.getByRole('tab', { name: '期间收支', exact: true }).click();
    await money(page, 'cash-receipts', 0);
  });
});
