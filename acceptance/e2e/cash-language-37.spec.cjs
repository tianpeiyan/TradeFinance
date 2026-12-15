const { test, expect } = require('@playwright/test');

test.use({ trace: 'on', viewport: { width: 1440, height: 900 } });

test('L01 L06 L11 | 代付资料随草稿恢复，核销保留实际到账，间接费用不要求关联订单', async ({ page }, info) => {
  const { order, date } = await import('../fixtures/s2-orders.mjs');
  const w = order({ currency: 'CNY', rate: 1, amount: 1000 });
  w.receivable();
  w.s.recordExceptionalPayment({ paymentMethod: '银行转账',
    number: 'L37-FEE', payeeId: w.supplierId, date, amount: 80, reason: '办公用品',
    allocations: [{ type: 'indirect', amount: 80, reason: '公司支出' }],
  });
  const main = page.getByRole('main');
  const form = page.getByRole('dialog');
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const field = name => form.getByLabel(name, { exact: true });
  const nav = name => page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
  const open = name => main.getByRole('link', { name, exact: true }).click();
  const shot = async name => {
    const path = info.outputPath(name + '.png');
    await page.screenshot({ path, animations: 'disabled' });
    await info.attach(name, { path, contentType: 'image/png' });
  };

  await page.goto('/');
  await button(page, '演示数据').click();
  await field('演示备份文件').setInputFiles({
    name: 'l37-funds.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(await w.s.exportDemoState())),
  });
  await button(form, '导入并替换').click();
  await expect(form).toBeHidden();
  await nav('销售管理');
  await open('S2-SALE');
  await button(main, '登记收款').click();
  await expect(field('付款人名称')).toBeHidden();
  await expect(form.locator('[data-simple-summary]')).toBeHidden();
  await expect(field('收款单号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
  await field('收款单号').fill('L37-IN');
  await field('收款金额').fill('1000');
  await shot('L01-order-receipt');
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await form.getByText('他人代付', { exact: true }).click();
  await field('代付人名称').fill('合成代付方');
  await field('银行流水号').fill('L37-REF');
  await field('银行回单').setInputFiles({
    name: 'l37.txt', mimeType: 'text/plain', buffer: Buffer.from('L37-REF'),
  });
  await page.keyboard.press('Escape');
  await button(main, '登记收款').click();
  await expect(field('代付人名称')).toHaveValue('合成代付方');
  await expect(field('银行流水号')).toHaveValue('L37-REF');
  await expect(field('银行回单')).toHaveValue(/l37\.txt$/);
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await expect(main.getByTestId('actual-receipts')).toHaveText('¥1,000.00');
  await expect(main).toContainText('待核销收款 ¥1,000.00');
  await nav('工作台');
  await expect(main).not.toContainText('L37-FEE');
  await expect(main.getByRole('row').filter({ hasText: 'S2-AR' }).filter({ hasText: '待核销收款' }).first()).toBeVisible();
  await shot('L06-pending-cash');
  await nav('收款管理');
  await expect(main.getByRole('row').filter({ hasText: 'L37-IN' })).toContainText('S2 合成客户');
  await expect(main.getByRole('row').filter({ hasText: 'L37-IN' })).toContainText('待核销收款');
  await open('L37-IN');
  await expect(main).toContainText('合成代付方');
  await button(main, '核销收款 · S2-AR').click();
  await field('选择该款项').check();
  await expect(field('核销金额')).toHaveValue('1000');
  await button(form, '确认核销').click();
  await expect(form).toBeHidden();
  await page.reload();
  await expect(main.getByTestId('receivable-outstanding-amount')).toHaveText('¥0.00');
  await expect(main.getByTestId('cash-formal-receipts')).toHaveText('¥1,000.00');
  await expect(main).not.toContainText('请先核对');
  await expect(button(main, '核销收款')).toHaveCount(0);
  await nav('工作台');
  await expect(main).not.toContainText('待核销收款');
  await expect(main).not.toContainText('L37-FEE');
  await nav('付款管理');
  await expect(main.getByRole('row').filter({ hasText: 'L37-FEE' })).toContainText('间接费用');
  await expect(main.getByRole('row').filter({ hasText: 'L37-FEE' })).toContainText('已付款');
  await nav('财务看板');
  await expect(main.getByTestId('actual-receipts')).toHaveText('¥1,000.00');
  await expect(main.getByTestId('cash-balance')).toHaveText('¥920.00');
  await expect(main).toContainText('间接费用 ¥80.00');
  await main.getByRole('tab', { name: '当前往来' }).click();
  await expect(main.getByText('未分配付款', { exact: true }).locator('+ dd')).toHaveText('¥0.00');
  await shot('L06-no-unassigned-payment');
});
