const { test, expect } = require('@playwright/test');

const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const main = (page) => page.getByRole('main');
const dialog = (page) => page.getByRole('dialog');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });

async function sample(page, scenario, stage) {
  await button(page, '演示数据').click();
  await field(dialog(page), '演示场景').selectOption(scenario);
  await field(dialog(page), '场景阶段').selectOption(stage);
  await button(dialog(page), '载入样例').click();
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
}

async function amount(scope, id, expected) {
  const value = scope.getByTestId(id);
  await expect.poll(async () => Number((await value.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
}

test.use({ trace: 'on', viewport: { width: 1440, height: 900 } });
for (const reducedMotion of ['no-preference', 'reduce']) {
  test.describe(reducedMotion, () => {
    test.use({ reducedMotion });
    test('U1 trace: fast commands, recoverable edits, A/B/FX and actual cash', async ({ page }, testInfo) => {
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const shot = async (name) => {
        const path = testInfo.outputPath(name + '.png');
        await page.screenshot({ path });
        await testInfo.attach(name, { path, contentType: 'image/png' });
      };
      await page.goto('/');
      await sample(page, 'A', 'updated');
      await page.evaluate(() => {
        for (const key of ['customers', 'receipts', 'sales']) document.querySelector(`nav a[href="#/${key}"]`).click();
      });
      await expect(main(page).getByRole('heading', { name: '销售管理', exact: true })).toBeVisible();
      const search = main(page).getByRole('searchbox');
      const aOrder = link(main(page), 'DEMO-D6-A');
      await search.focus();
      await search.evaluate((input) => {
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        input.value = '无匹配的合成搜索';
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
      });
      await page.waitForTimeout(180);
      await expect(aOrder).toBeVisible();
      await search.evaluate((input) => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
      await expect(main(page)).toContainText('暂无匹配的销售订单');
      await expect(search).toBeFocused();
      await button(main(page), '清除筛选').click();
      await expect(aOrder).toBeVisible();
      const open = button(main(page), '新建销售订单');
      for (let repetition = 0; repetition < 10; repetition++) {
        await open.evaluate((control) => control.click());
        await page.keyboard.press('Escape');
      }
      await expect(open).toBeFocused();
      await open.click();
      await field(dialog(page), '合同编号').fill('U1-MOTION-UNSAVED');
      await button(dialog(page), '添加商品明细').click();
      await button(dialog(page), '添加商品明细').click();
      await button(dialog(page), '移除').first().click();
      await field(dialog(page), '商品名称').fill('合成商品');
      await page.keyboard.press('Escape');
      await open.click();
      await expect(field(dialog(page), '合同编号')).toHaveValue('U1-MOTION-UNSAVED');
      await expect(field(dialog(page), '商品名称')).toHaveValue('合成商品');
      await shot('session-draft');
      await button(dialog(page), '放弃未保存编辑').click();
      await expect(field(dialog(page), '合同编号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
      await page.keyboard.press('Escape');

      await nav(page, '出口结算').click();
      await link(main(page), 'DEMO-D6-A-SET-1').click();
      await amount(main(page), 'settlement-saved-result', 35000);
      const source = link(main(page), 'DEMO-D6-A-RECEIPT-1');
      await source.click();
      await link(main(page), '返回本次结算').click();
      await expect(source).toBeFocused();
      await amount(main(page), 'settlement-saved-result', 35000);
      await shot('historical-source-return');
  await page.getByRole('tab', { name: '历史版本', exact: true }).click();
      await link(main(page), 'DEMO-D6-A-SET-2').click();
      await amount(main(page), 'settlement-saved-result', 33000);

      await nav(page, '收款管理').click();
      await button(main(page), '登记收款').click();
      await field(dialog(page), '水单编号').fill('U1-MOTION-CASH');
      await field(dialog(page), '付款人名称').fill('合成未知付款人');
      await field(dialog(page), '未确认原因').fill('演练中暂未核对归属');
      await field(dialog(page), '到账金额').fill('-123.45');
      await field(dialog(page), '实际到账日期').fill('2026-07-11');
      await button(dialog(page), '保存收款').click();
      await expect(field(dialog(page), '到账金额')).toBeFocused();
      await expect(dialog(page).getByRole('alert')).toContainText('到账金额');
      await shot('localized-error');
      await field(dialog(page), '到账金额').fill('123.45');
      await button(dialog(page), '保存收款').click();
      await amount(main(page), 'receipt-unallocated-amount', 123.45);
      await shot('cash-saved');

      await sample(page, 'B', 'ready');
      await nav(page, '收款管理').click();
      await link(main(page), 'DEMO-D6-BC-RECEIPT').click();
      await expect(main(page)).toContainText(/20,000\.00/);
      await shot('b-shared-receipt');
      await sample(page, 'FX', 'settled');
      await nav(page, '结汇管理').click();
      await link(main(page), 'DEMO-D6-FX-RECEIVABLE').click();
      await expect(main(page)).toContainText(/68,200\.00/);
      await expect(main(page)).toContainText(/1,200\.00/);
      await shot('fx-receivable');
      expect(errors).toEqual([]);
    });
  });
}
