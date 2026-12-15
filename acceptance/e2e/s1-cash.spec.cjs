const { CURRENT_BACKUP_VERSION } = require('../fixtures/archive-contract.cjs');
const { test, expect } = require('@playwright/test');
const { readFile, writeFile } = require('node:fs/promises');

test.use({ trace: 'on', viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
test.setTimeout(60_000);

const main = page => page.getByRole('main');
const dialog = page => page.getByRole('dialog');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (page, name) => dialog(page).getByLabel(name, { exact: true });
const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
const submit = (page, name) => button(dialog(page), name).click();
const saved = async page => {
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
};
async function evidence(filename, body, contentType) {
  const path = test.info().outputPath(filename);
  await writeFile(path, body);
  await test.info().attach(filename, { contentType, path });
}
async function proof(page, label) {
  const fullPage = !await dialog(page).isVisible();
  await evidence(label + '.png', await page.screenshot({ animations: 'disabled', fullPage }), 'image/png');
}
const slip = {
  name: 's1-synthetic-bank-slip.txt', mimeType: 'text/plain',
  buffer: Buffer.from('Synthetic S1 bank evidence\n合成收款凭证\nBANK-0001\nCNY 2500.00\n'),
};
const customer = 'S1 合成收款客户';
const account = '6222 0000 1111 2222';
const compact = '6222000011112222';
const reference = 'BANK-0001';

async function amount(page, id, expected) {
  const metric = main(page).getByTestId(id);
  await expect(metric).toBeVisible();
  await expect.poll(async () => Number((await metric.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
}

async function download(page, target) {
  const event = page.waitForEvent('download');
  await target.click();
  const file = await event;
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

async function backup(page, filename) {
  await button(page, '演示数据').click();
  const buffer = await download(page, button(dialog(page), '导出当前演示'));
  expect(JSON.parse(buffer.toString('utf8'))).toMatchObject({ kind: 'trade-finance-demo', schemaVersion: CURRENT_BACKUP_VERSION });
  await evidence(filename, buffer, 'application/json');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  return { name: filename, mimeType: 'application/json', buffer };
}

async function loadA(page, stage = 'settled') {
  await button(page, '演示数据').click();
  await field(page, '演示场景').selectOption('A');
  await field(page, '场景阶段').selectOption(stage);
  await submit(page, '载入样例');
  await saved(page);
}

async function customerSetup(page) {
  await nav(page, '客户管理');
  await button(main(page), '新建往来单位').click();
  await field(page, '单位名称').fill(customer);
  await field(page, '单位代码').fill('S1-C');
  await field(page, '往来类型').selectOption({ label: '客户' });
  await submit(page, '保存');
  await saved(page);
}

async function receive(page, number, accountNumber = '', bankReference = '') {
  await nav(page, '收款管理');
  await button(main(page), '登记收款').click();
  await field(page, '收款单号').fill(number);
  await field(page, '客户').selectOption({ label: customer });
  await field(page, '收款金额').fill('2500');
  await field(page, '收款日期').fill('2026-06-20');
  await dialog(page).getByText('银行信息与凭证', { exact: true }).click();
  await field(page, '收款账户').fill(accountNumber);
  await field(page, '银行流水号').fill(bankReference);
}

test('S1-03/07: formatted account duplicate blocked after export, replacement, import, refresh and slip download', async ({ page }) => {
  await page.goto('/');
  await customerSetup(page);
  await receive(page, 'S1-IN-1', account, reference);
  await field(page, '银行回单').setInputFiles(slip);
  await submit(page, '保存收款');
  await saved(page);
  const source = await backup(page, 'S1-03-receipt-2500.json');
  await loadA(page);
  await nav(page, '财务看板');
  await amount(page, 'cash-receipts', 98000);

  await button(page, '演示数据').click();
  await field(page, '演示备份文件').setInputFiles(source);
  await submit(page, '导入并替换');
  await saved(page);
  await page.reload();
  await saved(page);
  await nav(page, '收款管理');
  await main(page).getByRole('link', { name: 'S1-IN-1', exact: true }).click();
  await main(page).getByText('银行信息与凭证', { exact: true }).click();
  await expect(main(page)).toContainText(account);
  expect(await download(page, button(main(page), slip.name))).toEqual(slip.buffer);
  await proof(page, 'S1-03-restored-slip');

  await receive(page, 'S1-IN-2', compact, reference);
  await submit(page, '保存收款');
  await expect(dialog(page)).toContainText(/已有|重复|冲突/);
  await expect(dialog(page)).toContainText('S1-IN-1');
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(0);
  await proof(page, 'S1-03-duplicate-blocked');
  await dialog(page).getByRole('link', { name: /S1-IN-1/ }).click();
  await expect(main(page)).toContainText('S1-IN-1');
  await amount(page, 'receipt-unallocated-amount', 2500);
  await nav(page, '财务看板');
  await amount(page, 'cash-receipts', 2500);
  await proof(page, 'S1-03-single-credit-2500');
});

test('S1-03: two same-day 500 receipts save normally and remain 1000 after date correction and refresh', async ({ page }) => {
  await page.goto('/');
  await customerSetup(page);
  await receive(page, 'S1-UNKNOWN-1');
  await field(page, '收款金额').fill('500');
  await submit(page, '保存收款');
  await saved(page);
  await receive(page, 'S1-UNKNOWN-2');
  await field(page, '收款金额').fill('500');
  await submit(page, '保存收款');
  await saved(page);
  for (const correctedDate of ['2026-06-21', '2026-06-20']) {
    await button(main(page), '更正记录').click();
    await field(page, '收款日期').fill(correctedDate);
    await field(page, '更正原因').fill('核对原回单日期');
    await submit(page, '确认更正');
    await saved(page);
  }
  await page.reload();
  await saved(page);
  await proof(page, 'S1-03-independent-receipts');
  const archived = await backup(page, 'S1-03-independent-receipts.json');
  const rows = JSON.parse(archived.buffer.toString('utf8')).state.tables.receipts;
  expect(rows).toHaveLength(2);
  expect(rows.map(row => row.date)).toEqual(['2026-06-20', '2026-06-20']);
  await nav(page, '财务看板');
  await amount(page, 'cash-receipts', 1000);
  await expect(main(page).getByRole('link', { name: 'S1-UNKNOWN-1', exact: true })).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'S1-UNKNOWN-2', exact: true })).toBeVisible();
  await proof(page, 'L11-two-receipts');
});

async function extract(page) {
  await nav(page, '出口结算');
  await button(main(page), '发起结算').click();
  await field(page, '销售订单').selectOption({ label: 'DEMO-D6-A' });
  await submit(page, '提取数据');
  await expect(dialog(page)).toBeHidden();
}

async function fillTax(page, number, date, accountNumber = '', bankReference = '') {
  await button(main(page), '登记实际退税').click();
  await field(page, '退税单号').fill(number);
  await field(page, '收款金额').fill('6000');
  await field(page, '收款日期').fill(date);
  await dialog(page).getByText('银行信息与凭证', { exact: true }).click();
  await field(page, '收款账户').fill(accountNumber);
  await field(page, '银行流水号').fill(bankReference);
}

test('S1-04: A/settled rejects full-width tax retry and retains both saved and extracted 35,000', async ({ page }) => {
  await page.goto('/');
  await loadA(page);
  await extract(page);
  await amount(page, 'settlement-preview-result', 35000);
  await fillTax(page, 'ＤＥＭＯ－Ｄ６－Ａ－ＴＡＸ', '2026-07-06');
  await submit(page, '保存退税');
  await expect(dialog(page)).toContainText(/已存在|已有|重复/);
  await expect(dialog(page)).toContainText('DEMO-D6-A-TAX');
  await proof(page, 'S1-04-fullwidth-blocked');
  await page.keyboard.press('Escape');
  await button(main(page), '重新提取').click();
  await amount(page, 'settlement-preview-result', 35000);
  await proof(page, 'S1-04-unchanged-preview');
  await nav(page, '财务看板');
  await amount(page, 'cash-tax-refunds', 6000);
  await amount(page, 'cash-balance', 35000);
  await nav(page, '出口结算');
  await main(page).getByRole('link', { name: 'DEMO-D6-A-SET-1', exact: true }).click();
  await amount(page, 'settlement-saved-result', 35000);
  await main(page).getByRole('link', { name: 'DEMO-D6-A-TAX', exact: true }).click();
  await main(page).getByText('银行信息与凭证', { exact: true }).click();
  for (const name of ['收款账户', '银行流水号']) {
    await expect(main(page).getByText(name, { exact: true }).locator('+ dd')).toHaveText('未填写');
  }
});

test('S1-04/07: double click, refresh and retry with a new tax number cannot duplicate a complete bank identity', async ({ page }) => {
  await page.goto('/');
  // Start before the teaching scenario's refund, so the new 6,000 is the only tax credit.
  await loadA(page, 'receivable_ready');
  await extract(page);
  await amount(page, 'settlement-preview-result', 0);
  await fillTax(page, 'S1-TAX-1', '2026-07-20', account, 'TAX-BANK-01');
  await button(dialog(page), '保存退税').dblclick();
  await saved(page);
  const source = await backup(page, 'S1-04-tax-6000.json');
  const entries = JSON.parse(source.buffer.toString('utf8')).state.tables.taxReceipts;
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ number: 'S1-TAX-1', account, bankReference: 'TAX-BANK-01' });
  expect(entries[0].submissionId).toBeTruthy();
  await page.reload();
  await extract(page);
  await amount(page, 'settlement-preview-result', 6000);
  await fillTax(page, 'S1-TAX-2', '2026-07-20', compact, 'ＴＡＸ－ＢＡＮＫ－０１');
  await submit(page, '保存退税');
  await expect(dialog(page)).toContainText(/已有|重复|冲突/);
  await expect(dialog(page)).toContainText('S1-TAX-1');
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(0);
  await proof(page, 'S1-04-new-number-same-bank');
  await dialog(page).getByRole('link', { name: /S1-TAX-1/ }).click();
  await expect(main(page)).toContainText('TAX-BANK-01');
  await main(page).getByText('银行信息与凭证', { exact: true }).click();
  await expect(main(page)).toContainText(account);
  await nav(page, '财务看板');
  await amount(page, 'cash-tax-refunds', 6000);
  await amount(page, 'cash-balance', 6000);
});
