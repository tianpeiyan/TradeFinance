const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');

const cny = { date: '2026-06-02', currency: 'CNY', rate: 1 };
const saleNumber = 'B1-CASH-SALE';
const purchase = 'B1-CASH-PURCHASE';
const receipt = 'B1-CASH-RECEIPT';
const supplier = 'B1 合成供应商';
const customer = 'B1 合成客户 A';
const bankReference = 'B1-SYNTHETIC-BANK-5000';
const bankAccount = 'B1 合成付款账户';
const proof = {
  name: 'synthetic-b1-payment.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Synthetic B1 payment proof. Principal CNY 5000.00; fee CNY 20.00.\n'),
};

const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const row = (scope, name) => scope.getByRole('row').filter({ hasText: name });

test.setTimeout(120_000);
test.use({ trace: 'on' });

async function seed(page, prepare) {
  const { createSession } = await import('../../src/demo-acceptance-adapter.mjs');
  const s = createSession();
  await prepare(s);
  const buffer = Buffer.from(JSON.stringify(await s.exportDemoState()));
  await page.goto('/');
  await button(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 'synthetic-b1-seed.json', mimeType: 'application/json', buffer });
  await button(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
}

function makeSale(s, customerId, number, amount) {
  const id = s.createSale({ ...cny, customerId, number, amount }, { submit: true });
  s.approveSale(id);
  return id;
}

async function openRecord(page, module, number) {
  await nav(page, module).click();
  if (number.startsWith('B1-CASH-APP-')) await page.getByRole('tab', { name: '付款申请', exact: true }).click();
  await main(page).getByRole('link', { name: number, exact: true }).click();
}

async function amount(scope, id, value) {
  const metric = scope.getByTestId(id);
  await expect(metric).toBeVisible();
  await expect.poll(async () => Number((await metric.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(value);
}

async function photograph(page, testInfo, name) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

async function closeDialog(page) {
  await button(modal(page), '关闭窗口').click();
  await expect(modal(page)).toBeHidden();
}

test('B1 UI 1: unknown receipt to claim and formal collection, with another customer blocked', async ({ page }, testInfo) => {
  const payer = 'B1 合成银行汇款原文';
  const basis = 'B1 已核对合成客户的汇款通知';
  const orders = [
    [customer, saleNumber, 'B1-CASH-AR-A'],
    ['B1 合成客户 B', 'B1-CASH-SALE-B', 'B1-CASH-AR-B'],
  ];
  await seed(page, (s) => {
    for (const [name, number, receivable] of orders) {
      const id = s.createCustomer({ name });
      const saleId = makeSale(s, id, number, 1000);
      const due = s.createReceivable({ ...cny, saleId, number: receivable, sourceType: 'sale' });
      s.confirmReceivable(due);
    }
  });
  await test.step('保存未认领到账 2,000 并核对唯一公司资金事实', async () => {
    await nav(page, '收款管理').click();
    await button(page, '登记收款').click();
    const form = modal(page);
    await field(form, '收款单号').fill(receipt);
    await field(form, '付款人名称').fill(payer);
    await field(form, '未确认原因').fill('等待核对原始汇款资料');
    await field(form, '收款金额').fill('2000');
    await field(form, '收款日期').fill(cny.date);
    await button(form, '保存收款').click();
    await expect(form).toBeHidden();
    await nav(page, '财务看板').click();
    await amount(main(page), 'cash-receipts', 2000);
    await openRecord(page, '收款管理', receipt);
    await amount(main(page), 'receipt-unallocated-amount', 2000);
    await expect(main(page)).toContainText('待认领');
  });
  await test.step('暂定订单不能完成正式核销', async () => {
    await button(main(page), '关联订单').click();
    await field(modal(page), '销售订单').selectOption({ label: saleNumber });
    await field(modal(page), '分配金额').fill('1000');
    await button(modal(page), '确认分配').click();
    await expect(modal(page)).toBeHidden();
    await openRecord(page, '结汇管理', orders[0][2]);
    await amount(main(page), 'cash-formal-receipts', 0);
    await button(main(page), '核销收款').click();
    const candidate = row(modal(page), receipt);
    await expect(candidate.getByRole('checkbox', { name: '选择该款项' })).toBeDisabled();
    await expect(candidate).toContainText(/认领/);
    await photograph(page, testInfo, '01-before-claim');
    await closeDialog(page);
  });
  await test.step('认领 A 后核销 1,000，禁止给 B 分配或核销，刷新保留认领依据', async () => {
    await openRecord(page, '收款管理', receipt);
    await button(main(page), '认领客户').click();
    await field(modal(page), '归属客户').selectOption({ label: customer });
    await field(modal(page), '认领依据').fill(basis);
    await button(modal(page), '确认认领').click();
    await expect(modal(page)).toBeHidden();
    await button(main(page), '关联订单').click();
    await expect(field(modal(page), '销售订单').locator('option')).toHaveText(['请选择销售订单', saleNumber]);
    await closeDialog(page);
    await openRecord(page, '结汇管理', orders[1][2]);
    await expect(button(main(page), '核销收款')).toHaveCount(0);
    await expect(button(main(page), '关联已有收款')).toHaveCount(0);
    await expect(row(main(page), receipt)).toHaveCount(0);
    await amount(main(page), 'cash-formal-receipts', 0);
    await openRecord(page, '结汇管理', orders[0][2]);
    await button(main(page), '核销收款').click();
    const candidate = row(modal(page), receipt);
    await candidate.getByRole('checkbox', { name: '选择该款项' }).check();
    await field(candidate, '核销金额').fill('1000');
    await button(modal(page), '确认核销').click();
    await expect(modal(page)).toBeHidden();
    await amount(main(page), 'cash-formal-receipts', 1000);
    await photograph(page, testInfo, '02-after-collection');
    await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
    await page.reload();
    await amount(main(page), 'cash-formal-receipts', 1000);
    await openRecord(page, '收款管理', receipt);
    await amount(main(page), 'receipt-unallocated-amount', 1000);
    await expect(main(page)).toContainText(payer);
    await expect(main(page)).toContainText(basis);
    await photograph(page, testInfo, '03-claim-after-reload');
    await nav(page, '财务看板').click();
    await amount(main(page), 'cash-receipts', 2000);
  });
});

async function enterPayment(page, number) {
  await nav(page, '付款管理').click();
  await button(page, '登记付款').click();
  const form = modal(page);
  await field(form, '付款单号').fill(number);
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await field(form, '银行流水号').fill(bankReference);
  await field(form, '收款方').selectOption({ label: supplier });
  await field(form, '付款金额').fill('5000');
  await field(form, '付款日期').fill(cny.date);
  await field(form, '手续费').fill('20');
  await field(form, '付款账户').fill(bankAccount);
  await field(form, '补录说明').fill('合成付款发生在审批前');
  await field(form, '付款凭证').setInputFiles(proof);
  await button(form, '保存付款').click();
}

async function application(page, number, value) {
  await openRecord(page, '采购管理', purchase);
  await button(page, '申请付款').click();
  await field(modal(page), '申请单号').fill(number);
  await field(modal(page), '用途').fill('补齐已发生货款手续');
  await field(modal(page), '申请金额').fill(String(value));
  await button(modal(page), '提交审批').click();
  await expect(modal(page)).toBeHidden();
  await nav(page, '工作台').click();
  await button(row(main(page), number), '查看').click();
  await button(modal(page), '通过').click();
  await expect(modal(page)).toBeHidden();
}

test('B1 UI 2: one bank payment split into two later applications without recording another payment', async ({ page }, testInfo) => {
  const record = 'B1-CASH-INTERNAL-5000';
  const first = 'B1-CASH-APP-3000';
  const second = 'B1-CASH-APP-2000';
  await seed(page, (s) => {
    const customerId = s.createCustomer({ name: customer });
    const supplierId = s.createCustomer({ name: supplier, type: 'supplier' });
    const saleId = makeSale(s, customerId, saleNumber, 10000);
    const purchaseId = s.createPurchase({ ...cny, saleId, supplierId, number: purchase, amount: 5000,
      description: '合成采购前置条件',
      attachments: [new File(['Synthetic B1 purchase.'], 'synthetic-b1-purchase.txt', { type: 'text/plain' })],
    }, { submit: true });
    s.approvePurchase(purchaseId);
  });
  await test.step('先补录一笔实付 5,000 加费 20，并全部归订单', async () => {
    await enterPayment(page, record);
    await expect(modal(page)).toBeHidden();
    await openRecord(page, '付款管理', record);
    await button(main(page), '补充关联').click();
    await field(modal(page), '付款类型').selectOption({ label: '货款' });
    await field(modal(page), '销售订单').selectOption({ label: saleNumber });
    await field(modal(page), '分配金额').fill('5000');
    await field(modal(page), '关联说明').fill('先全部归入合成订单，之后补齐申请');
    await button(modal(page), '保存关联').click();
    await expect(modal(page)).toBeHidden();
    await amount(main(page), 'cash-unassigned-payments', 0);
    await photograph(page, testInfo, '04-one-original-bank-payment');
  });
  await test.step('提交并批准 3,000 和 2,000 两张申请，拆分原付款', async () => {
    await application(page, first, 3000);
    await application(page, second, 2000);
    await openRecord(page, '付款管理', record);
    await button(main(page), '拆分或重分配').click();
    const form = modal(page);
    const lines = form.getByRole('combobox', { name: '付款申请明细', exact: true });
    await expect(lines).toHaveCount(2);
    for (const [i, [number, value]] of [[first, 3000], [second, 2000]].entries()) {
      const choice = lines.nth(i).locator('option').filter({ hasText: number });
      await lines.nth(i).selectOption(await choice.getAttribute('value'));
      await field(form, '分配金额').nth(i).fill(String(value));
    }
    await field(form, '拆分依据').fill('两张后补申请据实承接原订单份额');
    await button(form, '确认拆分').click();
    await expect(form).toBeHidden();
    await photograph(page, testInfo, '05-split-with-retained-history');
  });
  await test.step('两张申请未付为零，原始费和凭证可追溯，重复登记被拦截', async () => {
    for (const [number, value] of [[first, 3000], [second, 2000]]) {
      await openRecord(page, '付款管理', number);
      await expect(main(page)).toContainText(/申请待付\s*[¥￥]?\s*0\.00/);
      await expect(main(page)).toContainText(new RegExp(value.toLocaleString('en-US') + '\\.00'));
    }
    await photograph(page, testInfo, '06-application-with-original-payment');
    await main(page).getByRole('link', { name: record, exact: true }).click();
    await main(page).getByText('银行信息与凭证', { exact: true }).click();
    await expect(main(page)).toContainText(bankAccount);
    await expect(main(page)).toContainText('20.00');
    const download = page.waitForEvent('download');
    await button(main(page), proof.name).click();
    const file = await download;
    expect(await readFile(await file.path())).toEqual(proof.buffer);
    await main(page).getByRole('link', { name: second, exact: true }).click();
    await expect(main(page).getByRole('heading', { name: '付款申请详情', exact: true })).toBeVisible();
    await enterPayment(page, 'B1-CASH-DUPLICATE-ATTEMPT');
    await expect(modal(page)).toBeVisible();
    await expect(modal(page)).toContainText('同账户、银行流水号及付款事实均一致');
    const reuse = modal(page).getByRole('link', { name: '查看并复用付款单 ' + record, exact: true });
    await expect(reuse).toBeVisible();
    await photograph(page, testInfo, '07-duplicate-bank-fact-blocked');
    await reuse.click();
    await expect(modal(page)).toBeHidden();
    await expect(main(page).getByRole('heading', { name: '付款单详情', exact: true })).toBeVisible();
    await nav(page, '财务看板').click();
    await amount(main(page), 'cash-payments', 5000);
    await amount(main(page), 'cash-balance', -5020);
    await openRecord(page, '销售管理', saleNumber);
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
    await amount(main(page), 'cash-payments', 5000);
  });
});
