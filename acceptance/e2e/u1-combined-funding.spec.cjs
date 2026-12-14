const { test, expect } = require('@playwright/test');

const cny = { date: '2026-06-20', currency: 'CNY', rate: 1 };
const customerA = 'U1 合成客户 A';
const supplier = 'U1 合成供应商';
const orderA = 'U1-FUND-A';
const orderA2 = 'U1-FUND-A2';
const orderB = 'U1-FUND-B';
const orderFx = 'U1-FUND-FX';
const dueA = 'U1-FUND-AR-A';
const dueA2 = 'U1-FUND-AR-A2';
const dueDraft = 'U1-FUND-AR-DRAFT';
const purchaseA = 'U1-FUND-PC-A';
const applicationA = 'U1-FUND-AP-A';
const note = '核对合成水单及原始银行用途说明';
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const group = (scope, name) => scope.getByRole('group', { name, exact: true });
const row = (scope, text) => scope.getByRole('row').filter({ hasText: text });
const nav = (page, name) => link(page.getByRole('navigation'), name);

test.setTimeout(45_000);
test.use({ trace: 'on', viewport: { width: 1440, height: 900 } });

async function seed(page) {
  const { createSession } = await import('../../src/demo-acceptance-adapter.mjs');
  const s = createSession();
  const a = s.createCustomer({ name: customerA });
  const b = s.createCustomer({ name: 'U1 合成客户 B' });
  const vendor = s.createCustomer({ name: supplier, type: 'supplier' });
  function sale(number, customerId, values = cny) {
    const id = s.createSale({ ...values, customerId, number, amount: 1000 }, { submit: true });
    s.approveSale(id);
    return id;
  }
  function receivable(number, saleId, confirmed, values = cny) {
    const id = s.createReceivable({ ...values, saleId, number, sourceType: 'sale' });
    if (confirmed) s.confirmReceivable(id);
  }
  const a1 = sale(orderA, a);
  const a2 = sale(orderA2, a);
  const another = sale(orderB, b);
  const fx = { ...cny, currency: 'USD', rate: 6.8 };
  receivable(dueA, a1, true);
  receivable(dueA2, a2, true);
  receivable(dueDraft, a2, false);
  receivable('U1-FUND-AR-B', another, true);
  receivable('U1-FUND-AR-FX', sale(orderFx, a, fx), true, fx);
  const purchaseId = s.createPurchase({ ...cny, saleId: a1, supplierId: vendor, number: purchaseA, amount: 5000,
    description: '合成 UI 采购及实付', attachments: [{ name: 'synthetic-terms.txt', size: 1 }] }, { submit: true });
  s.approvePurchase(purchaseId);
  const application = s.createPaymentApplication({ ...cny, number: applicationA, payeeId: vendor, purpose: '合成采购货款',
    lines: [{ type: 'goods', purchaseId, amount: 3000 }] }, { submit: true });
  s.approvePaymentApplication(application);
  const buffer = Buffer.from(JSON.stringify(await s.exportDemoState()));
  await page.goto('/');
  await button(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 'synthetic-u1-funding.json', mimeType: 'application/json', buffer });
  await button(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
}

async function openRecord(page, module, number) {
  await nav(page, module).click();
  await link(main(page), number).click();
}

async function amount(page, id, value) {
  const metric = main(page).getByTestId(id);
  await expect(metric).toBeVisible();
  await expect.poll(async () => Number((await metric.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(value);
}

async function selectPrefix(select, prefix) {
  const option = select.getByRole('option').filter({ hasText: prefix });
  await expect(option).toHaveCount(1);
  await select.selectOption(await option.getAttribute('value'));
}

async function fillReceipt(page, number, principal) {
  const form = modal(page);
  await field(form, '收款单号').fill(number);
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await field(form, '银行流水号').fill(number + '-BANK');
  await field(form, '收款账户').fill('U1 合成收款户');
  await field(form, '收款金额').fill(String(principal));
  await field(form, '收款日期').fill(cny.date);
}

async function fillPayment(page, number, principal) {
  const form = modal(page);
  await field(form, '付款单号').fill(number);
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await field(form, '银行流水号').fill(number + '-BANK');
  await field(form, '付款日期').fill(cny.date);
  await field(form, '付款账户').fill('U1 合成付款户');
  await field(form, '付款金额').fill(String(principal));
  await field(form, '补录说明').fill(note);
}

async function proof(page, testInfo, label) {
  await testInfo.attach(label, { contentType: 'image/png', body: await page.screenshot({ fullPage: true }) });
}

test('U1 cash UI 1: order prepayment and one-step receipt 1,200 / allocation 1,200 / collection 1,000', async ({ page }, testInfo) => {
  await seed(page);
  await openRecord(page, '销售管理', orderA);
  await button(main(page), '登记收款').click();
  const form = modal(page);
  const simple = form.locator('[data-simple]');
  await expect(field(form, '客户').locator('option:checked')).toHaveText(customerA);
  await expect(field(simple, '销售订单').locator('option:checked')).toHaveText(orderA);
  await fillReceipt(page, 'U1-CASH-ON-ORDER', 600);
  await expect(simple).toContainText('¥600.00 归本订单');
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await expect(row(main(page), 'U1-CASH-ON-ORDER')).toContainText('600.00');
  await nav(page, '财务看板').click();
  await amount(page, 'cash-receipts', 600);

  await openRecord(page, '结汇管理', dueA2);
  await button(main(page), '登记收款').click();
  await expect(field(simple, '结汇单').locator('option:checked')).toContainText('未核销 ¥1,000.00');
  await expect(field(simple, '销售订单').locator('option:checked')).toHaveText(orderA2);
  await expect(field(simple, '结汇单').locator('option:checked')).toContainText(dueA2);
  await fillReceipt(page, 'U1-CASH-1200', 1200);
  await expect(simple).toContainText('客户待分配 ¥200.00');
  await page.locator('summary').filter({ hasText: '调整核销金额' }).click();
  await expect(field(simple, '本次核销金额')).toHaveValue('1000');
  await simple.getByRole('checkbox').check();
  await expect(form).toContainText('订单预收 ¥200.00');
  await proof(page, testInfo, 'receipt-distinct-allocation-and-collection');
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await amount(page, 'receivable-outstanding-amount', 0);
  await amount(page, 'cash-formal-receipts', 1000);
  await link(main(page), 'U1-CASH-1200').click();
  await expect(main(page)).toContainText('多收待处理 ¥200.00');
  await expect(main(page).getByText('收款金额', { exact: true }).locator('+ strong')).toHaveText('¥1,200.00');
  await amount(page, 'receipt-unallocated-amount', 0);
  await proof(page, testInfo, 'receipt-pending-200-on-original-bank-record');
  await link(main(page), '返回结汇单详情').click();
  await amount(page, 'receivable-outstanding-amount', 0);
  await nav(page, '财务看板').click();
  await amount(page, 'cash-receipts', 1800);
  await amount(page, 'cash-payments', 0);
  await amount(page, 'cash-balance', 1800);
});

test('U1 cash UI 2: unknown cash then claim and reuse, plus one known receipt allocated to two orders', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seed(page);
  await nav(page, '收款管理').click();
  await button(main(page), '登记收款').click();
  const form = modal(page);
  await fillReceipt(page, 'U1-CASH-UNKNOWN', 500);
  await field(form, '付款人名称').fill('U1 合成未认领汇款');
  await field(form, '未确认原因').fill('银行原文待确认');
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await amount(page, 'receipt-unallocated-amount', 500);
  await expect(main(page)).toContainText('待认领');
  await button(main(page), '认领客户').click();
  await field(form, '归属客户').selectOption({ label: customerA });
  await field(form, '认领依据').fill(note);
  await button(form, '确认认领').click();
  await expect(form).toBeHidden();

  await openRecord(page, '结汇管理', dueA);
  await button(main(page), '关联已有收款').click();
  await selectPrefix(field(form, '收款单'), 'U1-CASH-UNKNOWN');
  const first = group(form, '订单分配 1');
  await expect(field(first, '分配金额')).toHaveValue('');
  await field(first, '分配金额').fill('500');
  await field(first, '核销金额').fill('500');
  await form.getByText('查看单据', { exact: true }).click();
  await link(form, 'U1-CASH-UNKNOWN').click();
  await amount(page, 'receipt-unallocated-amount', 500);
  await link(main(page), '返回关联已有收款').click();
  await expect(form).toBeVisible();
  await expect(field(first, '核销金额')).toHaveValue('500');
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await amount(page, 'receivable-outstanding-amount', 1000);
  await button(main(page), '关联已有收款').click();
  await expect(form).not.toContainText('尚未保存');
  await expect(field(first, '核销金额')).toHaveValue('500');
  await button(form, '确认所选关联').click();
  await expect(form).toBeHidden();
  await amount(page, 'receivable-outstanding-amount', 500);
  await expect(button(main(page), '关联已有收款')).toHaveCount(0);
  await link(main(page), 'U1-CASH-UNKNOWN').click();
  await amount(page, 'receipt-unallocated-amount', 0);
  await nav(page, '财务看板').click();
  await amount(page, 'cash-receipts', 500);

  await nav(page, '收款管理').click();
  await button(main(page), '登记收款').click();
  await fillReceipt(page, 'U1-CASH-MULTI', 1200);
  await field(form, '客户').selectOption({ label: customerA });
  await page.getByRole('button', {name:'关联更多订单或结汇单'}).click();
  await button(form, '添加订单分配').click();
  await field(first, '销售订单').selectOption({ label: orderA });
  await field(first, '分配金额').fill('700');
  await button(first, '添加收款核销').click();
  await selectPrefix(field(first, '结汇单'), dueA);
  await field(first, '核销金额').fill('500');
  await button(form, '添加订单分配').click();
  const second = group(form, '订单分配 2');
  await field(second, '销售订单').selectOption({ label: orderA2 });
  await field(second, '分配金额').fill('300');
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await amount(page, 'receipt-unallocated-amount', 200);
  await expect(row(main(page), orderA).filter({ hasText: '700.00' })).toContainText(dueA);
  await expect(row(main(page), orderA2)).toContainText('300.00');
  await proof(page, testInfo, 'same-customer-multiple-order-shares');
  await nav(page, '财务看板').click();
  await amount(page, 'cash-receipts', 1700);
});

test('U1 cash UI 3: unsafe targets are unavailable; invalid later row leaves no half transaction; cash-only retry is deliberate', async ({ page }, testInfo) => {
  await seed(page);
  await openRecord(page, '结汇管理', dueDraft);
  await expect(button(main(page), '登记收款')).toHaveCount(0);
  await nav(page, '收款管理').click();
  await button(main(page), '登记收款').click();
  const form = modal(page);
  await fillReceipt(page, 'U1-CASH-ATOMIC-FAIL', 1200);
  await field(form, '客户').selectOption({ label: customerA });
  await page.getByRole('button', {name:'关联更多订单或结汇单'}).click();
  await button(form, '添加订单分配').click();
  const first = group(form, '订单分配 1');
  await expect(field(first, '销售订单').getByRole('option', { name: orderB, exact: true })).toHaveCount(0);
  await field(first, '销售订单').selectOption({ label: orderA });
  await field(first, '分配金额').fill('300');
  await button(first, '添加收款核销').click();
  await selectPrefix(field(first, '结汇单'), dueA);
  await field(first, '核销金额').fill('300');
  await button(form, '添加订单分配').click();
  const second = group(form, '订单分配 2');
  await field(second, '销售订单').selectOption({ label: orderFx });
  await expect(button(second, '添加收款核销')).toBeDisabled();
  await field(second, '销售订单').selectOption({ label: orderA2 });
  await field(second, '分配金额').fill('1000');
  await button(second, '添加收款核销').click();
  await expect(field(second, '结汇单').getByRole('option').filter({ hasText: dueDraft })).toHaveCount(0);
  await selectPrefix(field(second, '结汇单'), dueA2);
  await field(second, '核销金额').fill('1000');
  await button(form, '保存收款').click();
  await expect(field(second, '分配金额')).toBeFocused();
  await expect(form.getByRole('alert')).toContainText('超过收款单未分配余额');
  await proof(page, testInfo, 'invalid-later-row-focused-and-input-preserved');
  await page.keyboard.press('Escape');
  await nav(page, '财务看板').click();
  await amount(page, 'cash-receipts', 0);
  await openRecord(page, '结汇管理', dueA);
  await amount(page, 'receivable-outstanding-amount', 1000);
  await nav(page, '收款管理').click();
  await button(main(page), '登记收款').click();
  await expect(field(second, '分配金额')).toHaveValue('1000');
  await button(form, '改为仅保存到账').click();
  await expect(form).toContainText('本次只登记收款。');
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await amount(page, 'receipt-unallocated-amount', 1200);
  await expect(main(page)).toContainText('尚无订单分配');
  await openRecord(page, '结汇管理', dueA);
  await amount(page, 'receivable-outstanding-amount', 1000);
  await nav(page, '财务看板').click();
  await amount(page, 'cash-receipts', 1200);
});

test('U1 cash UI 4: known exceptional payment saves purchase and approved application in one operation', async ({ page }, testInfo) => {
  await seed(page);
  await openRecord(page, '采购管理', purchaseA);
  await button(main(page), '登记付款').click();
  const form = modal(page);
  const first = group(form, '付款分配 1');
  await expect(field(form, '收款方').locator('option:checked')).toHaveText(supplier);
  await expect(field(first, '采购合同').locator('option:checked')).toHaveText(purchaseA);
  await fillPayment(page, 'U1-PAID-ONE', 3000);
  await field(form, '手续费').fill('20');
  await field(first, '分配金额').fill('3000');
  await field(first, '关联说明').fill(note);
  await selectPrefix(field(first, '付款申请明细'), applicationA);
  await button(form, '保存付款').click();
  await expect(form).toBeHidden();
  const share = row(main(page), 'U1-PAID-ONE');
  await expect(share).toContainText('3,000.00');
  await expect(share).toContainText(applicationA);
  await proof(page, testInfo, 'purchase-shows-one-funded-application-share');
  await link(share, 'U1-PAID-ONE').click();
  await amount(page, 'cash-unassigned-payments', 0);
  await expect(main(page)).toContainText(purchaseA);
  await expect(main(page)).toContainText(applicationA);
  await expect(main(page)).toContainText('3,020.00');
  await link(main(page), '返回采购合同详情').click();
  await expect(row(main(page), 'U1-PAID-ONE')).toHaveCount(1);
  await nav(page, '财务看板').click();
  await amount(page, 'cash-payments', 3000);
  await amount(page, 'cash-balance', -3020);
  await openRecord(page, '结汇管理', dueA);
  await amount(page, 'receivable-outstanding-amount', 1000);
});

test('U1 cash UI 5: exceptional payment recorded without attribution can be reused from order without recording cash twice', async ({ page }, testInfo) => {
  await seed(page);
  await nav(page, '付款管理').click();
  await button(main(page), '登记付款').click();
  const form = modal(page);
  await fillPayment(page, 'U1-PAID-REUSE', 1400);
  await field(form, '收款方').selectOption({ label: supplier });
  await button(form, '保存付款').click();
  await expect(form).toBeHidden();
  await amount(page, 'cash-unassigned-payments', 1400);
  await openRecord(page, '销售管理', orderA);
  await button(main(page), '关联已有付款').click();
  await selectPrefix(field(form, '付款单'), 'U1-PAID-REUSE');
  const first = group(form, '付款分配 1');
  await field(first, '付款类型').selectOption('direct');
  await expect(field(first, '销售订单').locator('option:checked')).toHaveText(orderA);
  await field(first, '分配金额').fill('1400');
  await field(first, '关联说明').fill(note);
  await button(form, '确认所选关联').click();
  await expect(form).toBeHidden();
  await expect(row(main(page), 'U1-PAID-REUSE')).toContainText('1,400.00');
  await proof(page, testInfo, 'reused-payment-explicit-order-cost');
  await button(main(page), '关联已有付款').click();
  await expect(form).toContainText('暂无可分配付款。');
  await page.keyboard.press('Escape');
  await nav(page, '财务看板').click();
  await amount(page, 'cash-payments', 1400);
});
