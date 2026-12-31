import { test, expect } from '../../accounts/owner.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.locator(`[name="${name}"]`);
const capture = async (page, name) => {
  const dir = globalThis.process.env.TF_BROWSER_SCREENSHOTS;
  if (dir) await page.screenshot({ animations: 'disabled', path: dir + '/sales-' + name + '.png' });
};

test('老板自提、驳回补件、工作台批准、窄屏回查原件及更正', async ({ page }) => {
  const number = 'F31-' + globalThis.crypto.randomUUID().slice(0, 8);
  const dialog = page.getByRole('dialog');
  const row = page.getByRole('row').filter({ hasText: number });
  const search = async query => {
    await page.getByRole('searchbox').fill(query);
    const control = button(page, '查询');
    await control.click();
    await expect(control).toBeEnabled();
  };
  const submit = async (op, confirm) => {
    await button(row, op).click();
    await expect(dialog).toContainText('30000');
    await button(dialog, confirm).click();
    await expect(dialog).toHaveCount(0);
  };
  const review = async decision => {
    await button(page, '工作台').click();
    await button(row, '审批').click();
    await expect(dialog).toContainText('30000');
    await expect(dialog).toContainText('外部合同号');
    await expect(dialog).toContainText('样品阀');
    await field(dialog, 'decision').selectOption(decision);
    if (decision === 'reject') await field(dialog, 'opinion').fill('请补签章');
    else await expect(dialog).toContainText('签章.png');
    await button(dialog, '确认审批').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-list] .facts')).toBeVisible();
    await expect(row).toHaveCount(0);
    await button(page, '销售订单').click();
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, '销售订单').click();
  await button(page, '新增销售草稿').click();
  await field(dialog, 'number').fill(number);
  await dialog.getByText('新增客户', { exact: true }).click();
  await field(dialog, 'clientName').fill('北港机械' + number);
  await button(dialog, '保存客户并选用').click();
  await expect(field(dialog, 'customer')).not.toHaveValue('');
  await expect(field(dialog, 'number')).toHaveValue(number);
  await field(dialog, 'customer_contract_number').fill('外部合同号' + number);
  await field(dialog, 'amount').fill('100000');
  await field(dialog, 'deposit_value').fill('30');
  await button(dialog, '添加商品明细').click();
  await field(dialog, 'itemName').fill('样品阀');
  await field(dialog, 'quantity').fill('3');
  await field(dialog, 'itemAmount').fill('95000');
  await expect(dialog).toContainText('请核对或填写差异说明');
  await field(dialog, 'item_total_reason').fill('含运费');
  await expect(field(dialog, 'amount')).toHaveValue('100000');
  await capture(page, 'form');
  await button(dialog, '保存草稿').click();
  await submit('提交审批', '确认提交');
  await search(number);
  await expect(row).toContainText('待审批');
  await expect(page.locator('.facts')).toContainText('其中已批准有效合同额人民币 0.00 元');
  await review('reject');
  await expect(row).toContainText('已驳回');
  await button(page, '客户管理').click();
  await search(number);
  await button(row, '查看').click();
  await button(dialog, '编辑资料').click();
  await field(dialog, 'name').fill('北港机电' + number);
  await button(dialog, '保存修改').click();
  await expect(row).toContainText('北港机电' + number);
  await button(page, '销售订单').click();
  await expect(row).toContainText('北港机械' + number);
  await button(row, '详情').click();
  await expect(dialog).toContainText('当前档案名称 · 北港机电' + number);
  await page.keyboard.press('Escape');
  await button(row, '合同附件').click();
  await dialog.locator('[data-picker] input[type=file]').setInputFiles({
    name: '签章.png', mimeType: 'image/png', buffer: await page.locator('.brand').screenshot(),
  });
  await expect(dialog.locator('[data-current]')).toContainText('签章.png');
  await page.keyboard.press('Escape');
  await expect(button(row, '合同附件')).toBeFocused();
  await submit('提交审批', '确认提交');
  await review('approve');
  await search(number);
  await expect(row).toContainText('已批准');
  await expect(page.locator('.facts')).toContainText('其中已批准有效合同额人民币 100000.00 元');
  await capture(page, 'approved');
  await page.setViewportSize({ width: 390, height: 844 });
  await search('外部合同号' + number);
  await expect(row).toContainText('CNY 100000');
  await capture(page, 'narrow');
  await button(row, '详情').click();
  for (const value of ['第 1 轮 · 驳回', '请补签章', '第 2 轮 · 批准', '30000', '含运费']) {
    await expect(dialog).toContainText(value);
  }
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const old = dialog.locator('article').filter({ hasText: '第 2 轮 · 申请' });
  const first = dialog.locator('article').filter({ hasText: '第 1 轮 · 申请' });
  await first.locator('summary').click();
  await expect(first).toContainText('北港机械' + number);
  await old.locator('summary').click();
  await expect(old).toContainText('北港机电' + number);
  const download = page.waitForEvent('download');
  await button(old, '下载 · 签章.png').click();
  expect((await download).suggestedFilename()).toBe('签章.png');
  await page.keyboard.press('Escape');
  await expect(button(row, '详情')).toBeFocused();
  await button(row, '详情').click();
  await button(dialog, '更正金额与定金').click();
  await field(dialog, 'amount').fill('90000');
  await field(dialog, 'reason').fill('核对签字件');
  await expect(dialog).toContainText('27000');
  await button(dialog, '确认更正').click();
  await expect(row).toContainText('CNY 90000');
  await button(row, '详情').click();
  await expect(dialog).toContainText('核对签字件');
  await expect(dialog).toContainText('申请金额 CNY 100000');
  await capture(page, 'detail');
});

test('保留重号输入，按版查看预计毛利和未估算', async ({ page }) => {
  const number = 'ML-' + globalThis.crypto.randomUUID().slice(0, 8);
  const dialog = page.getByRole('dialog');
  const row = page.getByRole('row').filter({ hasText: number + '-B' });
  await button(page, '销售订单').click();
  await button(page, '新增销售草稿').click();
  await dialog.getByText('新增客户', { exact: true }).click();
  await field(dialog, 'clientName').fill('港机' + number);
  await button(dialog, '保存客户并选用').click();
  await expect(field(dialog, 'customer')).not.toHaveValue('');
  const customer = await field(dialog, 'customer').inputValue();
  for (const suffix of ['-A', '-B']) {
    if (suffix === '-B') {
      await button(page, '新增销售草稿').click();
      await field(dialog, 'customer').selectOption(customer);
    }
    await field(dialog, 'amount').fill('5000');
    await field(dialog, 'number').fill(number + '-A');
    await button(dialog, '保存草稿').click();
    if (suffix === '-B') {
      await expect(dialog.locator('.field-error')).toContainText('订单号已使用');
      await expect(field(dialog, 'amount')).toHaveValue('5000');
      await field(dialog, 'number').fill(number + suffix);
      await button(dialog, '保存草稿').click();
    }
    await expect(dialog).toHaveCount(0);
  }
  for (const [cost, result] of [['', '未估算'], ['0', '2000.00'], ['300', '1700.00']]) {
    await button(row, '详情').click();
    await button(dialog, '新增试算').click();
    await expect(field(dialog, 'revenue_cny')).toHaveValue('5000.00');
    await field(dialog, 'purchase_cny').fill('3000');
    await field(dialog, 'direct_cost_cny').fill(cost);
    await expect(dialog.locator('[data-profit]')).toHaveText(result);
    await button(dialog, '保存试算').click();
    await expect(dialog).toHaveCount(0);
  }
  await button(row, '详情').click();
  for (const result of ['第 1 版 未估算', '第 2 版 2000.00 元', '第 3 版 1700.00 元']) {
    await expect(dialog).toContainText(result);
  }
});

test('90 行商品保存后仍可重排、修改并保留原行', async ({ page }) => {
  const number = 'LONG-' + globalThis.crypto.randomUUID().slice(0, 8);
  const dialog = page.getByRole('dialog');
  const row = page.getByRole('row').filter({ hasText: number });
  await button(page, '销售订单').click();
  await button(page, '新增销售草稿').click();
  await dialog.getByText('新增客户', { exact: true }).click();
  await field(dialog, 'clientName').fill('合成长单' + number);
  await button(dialog, '保存客户并选用').click();
  await expect(field(dialog, 'customer')).not.toHaveValue('');
  await field(dialog, 'number').fill(number);
  await field(dialog, 'amount').fill('9000');
  await dialog.evaluate(el => {
    const add = el.querySelector('[data-append]');
    for (let i = 0; i < 90; i++) {
      add.click();
      const line = el.querySelector('[data-items]').lastElementChild;
      line.querySelector('[name=itemName]').value = 'part-' + String(i).padStart(3, '0');
      line.querySelector('[name=quantity]').value = '1';
      line.querySelector('[name=itemAmount]').value = '100';
    }
  });
  await button(dialog, '保存草稿').click();
  await expect(dialog).toHaveCount(0);
  await button(row, '编辑').click();
  const ids = () => field(dialog, 'itemId').evaluateAll(nodes => nodes.map(n => n.value));
  await expect(field(dialog, 'itemId')).toHaveCount(90);
  const original = await ids();
  expect(new Set(original).size).toBe(90);
  await button(dialog, '下移').first().click();
  await field(dialog, 'itemName').first().fill('part-001B');
  const saved = page.waitForResponse(r => r.url().endsWith('/edit'));
  await button(dialog, '保存').click();
  expect((await saved).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await button(row, '编辑').click();
  await expect(field(dialog, 'itemName').first()).toHaveValue('part-001B');
  await expect(field(dialog, 'itemName').nth(1)).toHaveValue('part-000');
  expect(await ids()).toEqual([original[1], original[0], ...original.slice(2)]);
  await expect(dialog.locator('[data-sum]')).toHaveText('明细合计 CNY 9000.00');
});
