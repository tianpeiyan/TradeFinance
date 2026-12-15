const { test, expect } = require('@playwright/test');

test.use({ trace: 'on', viewport: { width: 1280, height: 800 } });
test('S1-03/07: a reviewed payment exception requires every candidate and survives refresh', async ({ page }, info) => {
  const { purchaseScenario, date } = await import('../fixtures/s1-purchase.mjs');
  const { s, supplierId } = purchaseScenario();
  const payment = {
    account: '0001 0024', bankReference: 'BANK-S1-PAY', amount: 2500,
    date, payeeId: supplierId, reason: '核对合成付款凭证',
  };
  const first = s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, number: 'PAY-S1-01' });
  s.recordExceptionalPayment({ paymentMethod: '银行转账', ...payment, number: 'PAY-S1-02', confirmDistinct: true,
    reviewedPaymentIds: [first], distinctReason: '第二笔有独立的银行凭证' });
  await page.goto('/');
  const dialog = page.getByRole('dialog');
  const main = page.getByRole('main');
  const field = (name) => dialog.getByLabel(name, { exact: true });
  const submit = () => dialog.getByRole('button', { name: '保存付款', exact: true }).click();
  await page.getByRole('button', { name: '演示数据' }).click();
  await field('演示备份文件').setInputFiles({ name: 's1-review.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(await s.exportDemoState())) });
  await dialog.getByRole('button', { name: '导入并替换' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('navigation').getByRole('link', { name: '付款管理' }).click();
  await main.getByRole('button', { name: '登记付款' }).click();
  await field('收款方').selectOption({ label: '合成核对供应商' });
  await dialog.getByText('银行信息与凭证', { exact: true }).click();
  for (const [name, value] of [['付款单号', 'PAY-S1-03'], ['付款账户', '０００１００２４'],
    ['银行流水号', 'bank-s1-pay'], ['付款金额', '2500'], ['付款日期', date], ['补录说明', '第三张合成回单']]) {
    await field(name).fill(value);
  }
  await submit();
  const candidates = dialog.getByRole('checkbox', { name: /已核实与/ });
  await expect(candidates).toHaveCount(2);
  await candidates.first().check();
  const reason = '第三份流水单已和前两份逐一核对';
  await field('不同交易核实依据').fill(reason);
  await submit();
  await expect(dialog.getByRole('alert')).toContainText('逐项核对');
  await expect(candidates.first()).toBeChecked();
  await expect(candidates.last()).not.toBeChecked();
  const path = info.outputPath('S1-03-payment-needs-both.png');
  await page.screenshot({ path });
  await info.attach('S1-03-payment-needs-both', { path, contentType: 'image/png' });
  await candidates.last().check();
  await submit();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  await page.reload();
  await main.getByText('银行信息与凭证', { exact: true }).click();
  await expect(main).toContainText(reason);
  for (const number of ['PAY-S1-01', 'PAY-S1-02']) await expect(main.getByRole('link', { name: number })).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: '财务看板' }).click();
  await expect(main.getByTestId('cash-payments')).toContainText('7,500.00');
});
