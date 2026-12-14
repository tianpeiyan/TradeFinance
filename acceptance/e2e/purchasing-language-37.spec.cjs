const { test, expect } = require('@playwright/test');

test.use({ trace: 'on', viewport: { width: 1366, height: 768 }, locale: 'zh-CN' });

test('L02 L06 L09 | 采购与申请分付同一笔货款，已有到账核销后清除待办', async ({ page }, info) => {
  const { order } = await import('../fixtures/s2-orders.mjs');
  const w = order({ amount: 100000, currency: 'CNY', rate: 1 });
  const purchaseId = w.purchase({ amount: 50000 });
  w.application('L37-AP', [10000, 40000].map(amount => ({ type: 'goods', purchaseId, amount })), { purpose: '' });
  w.receivable({ adjustments: [{ amount: -2000, reason: '合成折让' }] });
  w.receipt('L37-IN', 98000, [{ saleId: w.saleId, amount: 98000 }]);

  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const main = page.getByRole('main');
  const form = page.getByRole('dialog');
  const field = name => form.getByLabel(name, { exact: true });
  const nav = name => page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
  const open = name => main.getByRole('link', { name, exact: true }).click();
  const shot = async name => {
    const path = info.outputPath(name + '.png');
    await page.screenshot({ path, animations: 'disabled' });
    await info.attach(name + '.png', { path, contentType: 'image/png' });
  };

  await page.goto('/');
  await button(page, '演示数据').click();
  await field('演示备份文件').setInputFiles({
    name: 'l37-business.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(await w.s.exportDemoState())),
  });
  await button(form, '导入并替换').click();
  await expect(form).toBeHidden();
  await nav('付款管理');
  await main.getByRole('tab', { name: '付款申请', exact: true }).click();
  await open('L37-AP');
  await expect(main).not.toContainText('按申请明细付款');
  await button(main, '登记付款').click();
  await expect(field('付款单号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
  await field('付款单号').fill('L37-OUT-A');
  await field('付款金额').fill('30000');
  await field('确认本次分配').check();
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await expect(field('银行流水号')).toHaveValue('');
  await field('银行流水号').fill('L37-BANK-A');
  await field('付款账户').fill('合成账户');
  await field('银行流水号').scrollIntoViewIfNeeded();
  await shot('L02-payment-identities');
  await button(form, '保存付款').click();
  await expect(form).toBeHidden();

  const balance = label => main.getByText(label, { exact: true }).locator('+ dd');
  await expect(balance('申请待付')).toHaveText('¥20,000.00');
  await nav('采购管理');
  const contract = page.getByTestId('purchase-row-S2-PO');
  await expect(contract.locator('td.number')).toHaveText(['¥50,000.00', '¥30,000.00', '¥20,000.00']);
  await open('S2-PO');
  await expect(balance('合同未付')).toHaveText('¥20,000.00');
  await expect(balance('申请待付')).toHaveText('¥20,000.00');
  const first = main.getByRole('row').filter({ hasText: 'L37-OUT-A' });
  await expect(first).toHaveCount(1);
  await expect(first.locator('td.number')).toHaveText('¥30,000.00');
  await expect(first).toContainText('L37-AP · 明细 1 · ¥10,000.00');
  await expect(first).toContainText('L37-AP · 明细 2 · ¥20,000.00');
  await first.getByText('银行流水号', { exact: true }).click();
  await expect(first.getByRole('link', { name: 'L37-BANK-A', exact: true })).toBeVisible();
  await shot('L09-same-payment');

  await nav('付款管理');
  await main.getByRole('tab', { name: '付款申请', exact: true }).click();
  await open('L37-AP');
  await button(main, '登记付款').click();
  await field('付款金额').fill('20000');
  await button(form, '保存付款').click();
  await expect(form).toBeHidden();
  await expect(balance('申请待付')).toHaveText('¥0.00');
  await nav('采购管理');
  await expect(contract.locator('td.number')).toHaveText(['¥50,000.00', '¥50,000.00', '¥0.00']);

  await nav('销售管理');
  const sale = page.getByTestId('sales-row-S2-SALE');
  await expect(sale).toContainText('待核销');
  await nav('结汇管理');
  const invoice = page.getByTestId('receivable-row-S2-AR');
  await expect(invoice.locator('td.number')).toHaveText(['¥98,000.00', '¥0.00', '¥98,000.00']);
  await open('S2-AR');
  await button(main, '核销收款').click();
  await field('选择该款项').check();
  await expect(field('核销金额')).toHaveValue('98000');
  await button(form, '确认核销').click();
  await expect(form).toBeHidden();
  await expect(button(main, '核销收款')).toHaveCount(0);
  await expect(button(main, '登记收款')).toHaveCount(0);
  await expect(button(main, '关联结汇单')).toBeVisible();
  await shot('L06-fully-matched');
  await nav('结汇管理');
  await expect(invoice.locator('td.number')).toHaveText(['¥98,000.00', '¥98,000.00', '¥0.00']);
  await expect(invoice).toContainText('已结清');
  await shot('L06-invoice-list');
  await nav('销售管理');
  await expect(sale).toContainText('已收齐');
  await nav('财务看板');
  await expect(page.getByTestId('actual-receipts')).toHaveText('¥98,000.00');
  await expect(page.getByTestId('actual-payments')).toHaveText('¥50,000.00');
});
