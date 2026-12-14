const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');

test.use({ trace: 'on', viewport: { width: 1366, height: 768 } });
const main = page => page.getByRole('main');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const tab = (page, name) => main(page).getByRole('tab', { name, exact: true }).click();
const ledger = page => main(page).locator('[data-pane="0"] table').first();

async function capture(page, info, label) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  const body = await page.screenshot({ fullPage: true, animations: 'disabled' });
  await info.attach(label, { body, contentType: 'image/png' });
  if (process.env.TF31_EVIDENCE) await fs.writeFile(path.join(process.env.TF31_EVIDENCE, label + '.png'), body);
}

async function loadVersion(page, session, number) {
  await page.goto('/');
  await button(page, '演示数据').click();
  await page.locator('#demo-backup').setInputFiles({
    name: 'test-ledger.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(await session.exportDemoState())),
  });
  await button(page.getByRole('dialog'), '导入并替换').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  await page.reload();
  await link(page.getByRole('navigation'), '出口结算').click();
  await link(main(page), number).click();
}

test('L04 L08 · one payment, two parts, original references after corrections', async ({ page }, info) => {
  const { stage, save } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId, share, purchaseId, applicationId, receivableId, supplierId } = stage();
  s.correctFund('payments', share.sourceId, { number: 'FK-20261210-001', reason: '合成单号' });
  save(s, saleId, 'JS-001');
  const supplier = s.listCustomers().find(p => p.id === supplierId);
  s.updateCustomer(supplierId, { ...supplier, name: '更名供应商' });
  s.correctFund('payments', share.sourceId, { number: 'FK-002', bankReference: 'BANK-NEW', payeeId: supplierId, payeeName: '不应覆盖已选单位', reason: '更正单号和名称' });
  expect(s.getActualPayment(share.sourceId).payeeName).toBe('更名供应商');
  expect(s.correctionHistory(share.sourceId).at(-1).before.payeeName).toBe('S2 合成供应商');
  for (const [kind, id, number] of [['purchases', purchaseId, 'PO-NEW'], ['applications', applicationId, 'APP-NEW'],
    ['receivables', receivableId, 'AR-NEW'], ['sales', saleId, 'SALE-NEW']]) {
    s.correctDocument(kind, id, { number, reason: '更正单号' });
  }
  await loadVersion(page, s, 'JS-001');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('-¥47,800.00');
  const table = ledger(page);
  await expect(table.getByRole('columnheader')).toHaveText(['收付日期', '单据号', '往来单位', '收支项目', '收入', '支出']);
  await expect(table.locator('tbody tr')).toHaveCount(2);
  const paid = table.getByRole('row').filter({ has: link(page, 'FK-20261210-001') });
  await expect(paid.getByRole('cell')).toHaveText(['2026-12-10', 'S2 合成供应商', '货款', '—', '¥90,400.00']);
  await expect(table).not.toContainText(/FK-002|BANK-NEW|APP-NEW|PO-NEW|SALE-NEW|AR-NEW|正式归集|纳入依据|份额依据/);
  await expect(main(page).getByText('变更记录', { exact: true })).toBeVisible();
  await capture(page, info, 'L04-90400');
  await paid.getByText('查看明细').click();
  await expect(paid.locator('li b')).toHaveText(['¥27,120.00', '¥63,280.00']);
  for (const saved of ['S2-PO', 'S2-COST', 'S2-AR', 'S2-PAID']) await expect(link(paid, saved).first()).toBeVisible();
  await capture(page, info, 'L04-27120-63280');
  await main(page).getByText('变更记录', { exact: true }).click();
  const changes = main(page).locator('details[open]').filter({ hasText: '变更记录' });
  for (const name of ['FK-002', 'BANK-NEW', '更名供应商', 'PO-NEW', 'APP-NEW', 'SALE-NEW', 'AR-NEW']) {
    await expect(changes).toContainText(name);
  }
  await capture(page, info, 'L08-history');
  await link(changes, 'FK-002').click();
  await expect(main(page)).toContainText('FK-002');
  await link(main(page), '返回本次结算').click();
  await expect(link(main(page), 'FK-002')).toBeFocused();
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('-¥47,800.00');
});

test('L05 · separate transactions, shared by two orders, partial income and costs', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { order, save } = await import('../fixtures/s2-orders.mjs');
  const { s, sale, saleId, receipt, application, pay } = order({ currency: 'CNY', rate: 1, amount: 1000 });
  const other = sale('SALE-B');
  receipt('SK-1', 1000, [{ saleId, amount: 800 }, { saleId: other, amount: 200 }]);
  for (const n of [1, 2]) {
    const app = application('APP-' + n, [{ saleId, amount: 300, type: 'direct' },
      { saleId: other, amount: 200, type: 'direct' }], { purpose: n === 1 ? '物流' : '' });
    pay(app, 500, 'SAME-REF', { account: 'ACCOUNT-' + n, number: 'FK-' + n });
  }
  save(s, saleId, 'JS-2');
  await loadVersion(page, s, 'JS-2');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('¥200.00');
  await expect(ledger(page).locator('tbody tr')).toHaveCount(3);
  await expect(ledger(page).locator('tbody tr td:nth-child(4)')).toHaveText(['客户收款', '物流', '直接费用']);
  await expect(ledger(page).locator('tbody tr td.number')).toHaveText(['¥800.00', '—', '—', '¥300.00', '—', '¥300.00']);
  const cost = ledger(page).getByRole('row').filter({ has: link(page, 'FK-1') });
  await cost.getByText('查看明细').click();
  for (const label of ['付款金额 ¥500.00', '分配金额 ¥300.00']) await expect(cost.getByText(label)).toBeVisible();
  await capture(page, info, 'L05-two-orders');
  await button(main(page), '重新提取').click();
  await tab(page, '调整与退税');
  await main(page).getByText('选择结算范围').click();
  for (const [number, amount] of [['SK-1', '600'], ['FK-1', '150']]) {
    const item = main(page).locator('[data-settlement-fund]').filter({ has: link(page, number) });
    await item.getByLabel('结算金额').fill(amount);
    await item.getByLabel('结算金额').blur();
    await expect(item.getByLabel('调整说明')).toHaveValue('');
    await item.getByLabel('调整说明').fill('按合同分批结算');
  }
  await button(main(page), '更新预览').click();
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('¥150.00');
  await button(main(page), '保存结算').click();
  await button(page.getByRole('dialog'), '保存结算').click();
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('¥150.00');
  await tab(page, '待处理事项');
  const panel = main(page).locator('[data-pane="1"]');
  await expect(panel.getByRole('columnheader', { name: '结算收入', exact: true })).toBeVisible();
  await expect(panel.getByRole('columnheader', { name: '结算支出', exact: true })).toBeVisible();
  const amounts = (number) => panel.getByRole('row').filter({ has: link(page, number) })
    .filter({ has: page.locator('td.number:nth-child(5)') }).locator('td.number');
  await expect(amounts('SK-1')).toHaveText(['¥1,000.00', '¥800.00', '¥600.00', '¥200.00']);
  await expect(amounts('FK-1')).toHaveText(['¥500.00', '¥300.00', '¥150.00', '¥150.00']);
  await expect(amounts('FK-2')).toHaveText(['¥500.00', '¥300.00', '¥300.00', '¥0.00']);
  await capture(page, info, 'L05-scope');
});
