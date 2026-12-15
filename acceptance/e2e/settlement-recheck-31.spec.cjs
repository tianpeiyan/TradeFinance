const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');

test.use({ trace: 'on', viewport: { width: 1366, height: 768 } });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
const main = (page) => page.getByRole('main');
const tab = (page, name) => main(page).getByRole('tab', { name, exact: true });
const open = (page, name) => main(page).getByRole('link', { name, exact: true }).first().click();
async function capture(page, info, name) {
  const body = await page.screenshot({ animations: 'disabled' });
  await info.attach(name, { body, contentType: 'image/png' });
  if (process.env.TF31_EVIDENCE) await fs.writeFile(path.join(process.env.TF31_EVIDENCE, name + '.png'), body);
}

async function seed(page, session) {
  await page.goto('/');
  await button(page, '演示数据').click();
  await page.locator('#demo-backup').setInputFiles({
    name: 'synthetic.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(await session.exportDemoState())),
  });
  await button(page.getByRole('dialog'), '导入并替换').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
}

test('B1-13 pending claim is excluded in the order and settlement, company cash remains intact', async ({ page }, info) => {
  const { order } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId, receipt, receivable } = order({ amount: 1000, currency: 'CNY', rate: 1 });
  const receivableId = receivable();
  receipt('MATCHED', 1000, [{ saleId, amount: 1000, collections: [{ receivableId, amount: 1000 }] }]);
  const id = receipt('PENDING', 2000, [], { customerId: '', payerName: '待认领汇款人', reason: '合成核对' });
  s.allocateReceipt(id, { saleId, amount: 700 });
  await seed(page, s);
  await nav(page, '财务看板');
  await expect(page.getByTestId('cash-receipts')).toContainText('3,000.00');
  await tab(page, '订单结算').click();
  await expect(main(page).getByRole('row').filter({ hasText: 'S2-SALE' })).not.toContainText('1,700.00');
  await open(page, 'S2-SALE');
  await expect(main(page).getByTestId('cash-receipts')).toHaveText('¥1,000.00');
  const pendingReceipt = main(page).getByRole('row').filter({ hasText: 'PENDING' });
  await expect(pendingReceipt).toContainText('待认领暂定分配 ¥700.00');
  await expect(pendingReceipt.locator('td.number')).toHaveText(['—', '—']);
  await capture(page, info, 'B1-order');
  await button(main(page), '提取订单结算').click();
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('¥1,000.00');
  await expect(main(page).locator('.result-line')).toContainText(/阶段结算.*待认领.*700/s);
  await capture(page, info, 'B1-extraction');
  await button(main(page), '查看待处理事项').click();
  await open(page, 'PENDING');
  await button(main(page), '认领客户').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name=customerId]').selectOption({ label: 'S2 合成客户' });
  await dialog.locator('[name=reason]').fill('合成凭证确认');
  await button(dialog, '确认认领').click();
  await expect(dialog).toHaveCount(0);
  await nav(page, '销售管理');
  await open(page, 'S2-SALE');
  await button(main(page), '提取订单结算').click();
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('¥1,700.00');
  await expect(main(page).locator('.result-line')).toContainText(/阶段结算.*多收待处理/s);
  await capture(page, info, 'B1-claimed');
  await nav(page, '财务看板');
  await expect(page.getByTestId('cash-receipts')).toContainText('3,000.00');
});

test('S2-07 a partial selection shows only the excluded cost as pending, preserving uncollected totals', async ({ page }, info) => {
  const { stage, save } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId, share } = stage();
  save(s, saleId, 'PARTIAL-SET', {
    includedUncollected: [{ fundAllocationId: share.id, amount: 10000, reason: '部分纳入' }],
  });
  await seed(page, s);
  await nav(page, '出口结算');
  await open(page, 'PARTIAL-SET');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('¥5,480.00');
  await expect(main(page).locator('.issue-summary')).toContainText('53,280.00');
  await button(main(page), '查看待处理事项').click();
  const pending = main(page).getByRole('row').filter({ has: page.getByRole('cell', { name: '未结算支出 采购合同 S2-PO' }) });
  await expect(pending).toContainText('53,280.00');
  await expect(pending).not.toContainText('63,280.00');
  await main(page).getByText('分配明细', { exact: true }).click();
  await expect(main(page).getByRole('row').filter({ hasText: '63,280.00' })).toContainText('PAY-actual-7');
  await tab(page, '收支明细').click();
  const source = main(page).getByRole('row').filter({ has: page.getByRole('link', { name: 'PAY-actual-7', exact: true }) });
  await source.getByText('查看明细').click();
  await expect(source).toContainText('S2-PAID');
  await expect(source).toContainText('63,280.00');
  await tab(page, '待处理事项').click();
  await capture(page, info, 'S2-partial');
});

test('S3 historical tax links keep the original bank reference, note and evidence count after a correction', async ({ page }, info) => {
  const { stage, save, date, evidence } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId } = stage();
  const id = s.recordTaxReceipt({ saleId, date, amount: 9500, number: 'TAX-OLD', notes: '原始说明',
    attachments: [evidence], account: 'REFUND', bankReference: 'BANK-OLD' });
  save(s, saleId, 'TAX-V1');
  s.correctFund('taxReceipts', id, { number: 'TAX-NEW', bankReference: 'BANK-NEW', reason: '资料复核',
    notes: '修订说明', attachments: [evidence] });
  await seed(page, s);
  await nav(page, '出口结算');
  await open(page, 'TAX-V1');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('-¥38,300.00');
  const tax = main(page).getByRole('row').filter({ hasText: 'TAX-OLD' });
  await tax.getByText('查看明细', { exact: true }).click();
  await expect(tax).toContainText('BANK-OLD');
  await expect(tax).toContainText('原始说明');
  await expect(tax).toContainText('原始凭证 1 份');
  await expect(tax).not.toContainText('修订说明');
  await tax.scrollIntoViewIfNeeded();
  await capture(page, info, 'S3-before-and-current');
  await main(page).getByText('变更记录', { exact: true }).click();
  await open(page, 'TAX-NEW');
  await expect(main(page)).toContainText('修订说明');
});

test('U1-03 save reveals an invalid field in a hidden adjustment tab, retaining the draft and original total', async ({ page }, info) => {
  const { stage } = await import('../fixtures/s2-orders.mjs');
  await seed(page, stage().s);
  await nav(page, '销售管理');
  await open(page, 'S2-SALE');
  await button(main(page), '提取订单结算').click();
  await tab(page, '调整与退税').click();
  await expect(main(page).getByLabel('退税除数', { exact: true })).toHaveCount(0);
  await button(main(page), '添加核算调整').click();
  const adjustment = main(page).getByLabel('调整金额', { exact: true });
  await main(page).getByLabel('调整原因', { exact: true }).fill('保留本次草稿');
  await tab(page, '收支明细').click();
  await button(main(page), '保存结算').click();
  await expect(adjustment).toBeFocused();
  await expect(main(page).locator('.field-error')).toBeInViewport({ ratio: 1 });
  await expect(main(page).getByRole('alert')).toContainText('调整金额');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(main(page).getByLabel('调整原因', { exact: true })).toHaveValue('保留本次草稿');
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('-¥47,800.00');
  await capture(page, info, 'U1-invalid-tab');
  await adjustment.fill('-100');
  await button(main(page), '保存结算').click();
  await expect(page.getByRole('dialog')).toContainText('-¥47,900.00');
});

test('R1 a closed receivable in a simple draft cannot silently become an order advance through split mode', async ({ page }, info) => {
  const { order } = await import('../fixtures/s2-orders.mjs');
  const { s, receivable } = order({ amount: 1000, currency: 'CNY', rate: 1 });
  receivable();
  await seed(page, s);
  const dialog = page.getByRole('dialog');
  const slips = async () => {
    await nav(page, '收款管理');
    await button(main(page), '登记收款').click();
  };
  await slips();
  await dialog.locator('[name=due]').selectOption({ index: 1 });
  await dialog.locator('[name=amount]').fill('200');
  await dialog.locator('[name=number]').fill('DRAFT-200');
  await page.keyboard.press('Escape');
  await nav(page, '结汇管理');
  await open(page, 'S2-AR');
  await button(main(page), '登记收款').click();
  await dialog.locator('[name=amount]').fill('1000');
  await dialog.locator('[name=number]').fill('SETTLED-1000');
  await button(dialog, '保存收款').click();
  await expect(dialog).toHaveCount(0);
  await slips();
  await expect(dialog.locator('[name=amount]')).toHaveValue('200');
  await expect(dialog).toContainText('失效');
  await button(dialog, '关联更多订单或结汇单').click();
  await button(dialog, '保存收款').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert').first()).toBeVisible();
  await expect(dialog.locator('form .approval-note:visible').filter({ hasText: '失效' })).toHaveCount(1);
  await expect(dialog.locator('[name=number]')).toHaveValue('DRAFT-200');
  await capture(page, info, 'R1-stale-draft');
  await page.keyboard.press('Escape');
  await slips();
  await button(dialog, '保存收款').click();
  await expect(dialog).toBeVisible();
  await button(dialog, '确认仅登记到账').click();
  await expect(dialog.getByText(/原关联已失效|原订单和结汇单已失效/)).toBeHidden();
  await button(dialog, '保存收款').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('receipt-unallocated-amount')).toHaveText('¥200.00');
  await nav(page, '销售管理');
  await open(page, 'S2-SALE');
  await expect(page.getByTestId('cash-receipts')).toHaveText('¥1,000.00');
  await nav(page, '财务看板');
  await expect(page.getByTestId('cash-receipts')).toContainText('1,200.00');
});
