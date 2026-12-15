const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const proof = {
  name: 'contract.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Delivery 31 synthetic purchase contract'),
};
test.use({ trace: 'on', viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });

function steps(page, info) {
  const main = page.getByRole('main'),
    d = page.getByRole('dialog');
  const role = (scope, role, name) => scope.getByRole(role, { name, exact: true });
  const btn = (scope, name) => role(scope, 'button', name);
  const link = (name) => role(main, 'link', name).first().click();
  const nav = (name) => role(page.getByRole('navigation'), 'link', name).click();
  const tab = (name) => role(main, 'tab', name).click();
  const f = (name) => d.locator('[name="' + name + '"]');
  const fill = (name, value) => f(name).fill(String(value));
  const select = (name, label) => f(name).selectOption({ label });
  const act = (name) => btn(main, name).click();
  const click = (name) => btn(d, name).click();
  const done = async (name) => {
    await click(name);
    await expect(d).toHaveCount(0, { timeout: 1800 });
  };
  const number = async (name) => {
    await expect(f('number')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
    await fill('number', name);
  };
  const attach = async (label) => {
    const image = await page.screenshot({ animations: 'disabled' });
    await info.attach(label, { body: image, contentType: 'image/png' });
    if (process.env.TF31_EVIDENCE) await fs.writeFile(path.join(process.env.TF31_EVIDENCE, label + '.png'), image);
  };
  const saved = () => expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  async function backup(name) {
    await saved();
    await btn(page, '演示数据').click();
    const download = page.waitForEvent('download');
    await click('导出当前演示');
    const file = info.outputPath(name + '.json');
    await (await download).saveAs(file);
    await info.attach(name, { path: file, contentType: 'application/json' });
    await page.keyboard.press('Escape');
    return JSON.parse(await fs.readFile(file, 'utf8'));
  }
  async function load(state, bad = false) {
    await btn(page, '演示数据').click();
    await page
      .locator('#demo-backup')
      .setInputFiles({
        name: 'synthetic.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(state)),
      });
    await click('导入并替换');
    if (bad) {
      await expect(d.getByRole('alert')).toBeVisible();
      await page.keyboard.press('Escape');
    } else {
      await expect(d).toHaveCount(0);
      await saved();
    }
  }
  async function approve() {
    await act('处理审批');
    await done('通过');
  }
  async function order(id = 'XS-31') {
    await nav('销售管理');
    await link(id);
  }
  async function sale(name = 'XS-31', amount = 100000, currency = 'CNY') {
    await nav('销售管理');
    await act('新建销售订单');
    if (!(await f('customerId').count())) {
      await click('新建客户');
      await fill('name', '明川客户');
      await click('保存');
    }
    await select('customerId', '明川客户');
    await number(name);
    if (currency !== 'CNY') {
      await f('currency').selectOption(currency);
      await fill('rate', '7.2');
    }
    await fill('amount', amount);
    await fill('advanceRate', 30);
    await done('提交审批');
    await link(name);
    await approve();
  }
  async function vendor(name = '启禾供应商') {
    await click('新建供应商');
    await fill('name', name);
    await click('保存');
    await expect(f('supplierId').locator('option:checked')).toHaveText(name);
  }
  async function purchase(amount = 50000, currency = 'CNY') {
    await act('新增采购');
    await number('CG-31');
    await fill('amount', amount);
    if (currency !== 'CNY') {
      await f('currency').selectOption(currency);
      await fill('rate', '7.2');
    }
    await f('attachments').setInputFiles(proof);
    await vendor();
    await expect(f('amount')).toHaveValue(String(amount));
    await expect(f('currency')).toHaveValue(currency);
    await expect(f('attachments')).toHaveValue(/contract.txt/);
    if (currency !== 'CNY') await f('currencyReviewed').check();
    await done('提交审批');
    await tab('采购');
    await link('CG-31');
    await approve();
    await act('申请付款');
    await number('FK-31');
    await expect(d).toContainText('启禾供应商');
    await expect(d).toContainText('货款');
    await d.locator('[data-line-amount]').fill(String(amount));
    await expect(f('purpose')).toHaveValue('');
    await done('提交审批');
    await link('FK-31');
    await approve();
  }
  async function pay(amount, fee = 0) {
    await act('登记付款');
    await number('ZF-' + amount);
    await fill('amount', amount);
    await d.getByText('银行信息与凭证', { exact: true }).click();
    await fill('account', '合成付款户');
    await fill('reference', 'OUT-' + amount);
    if (fee) {
      await fill('fee', fee);
      await fill('rate', 7.2);
    }
    await done('保存付款');
  }
  async function cost(numberText, party, amount) {
    await act('登记付款');
    await number(numberText);
    await select('payeeId', party);
    await f('currency').selectOption('CNY');
    await fill('amount', amount);
    await d.getByText('银行信息与凭证', { exact: true }).click();
    await fill('account', '合成付款户');
    await fill('bankReference', 'SYN-' + numberText);
    await fill('reason', '先付后补申请');
    await d.locator('[data-funding-field=type]').selectOption('direct');
    await expect(d.locator('[data-funding-field=allocationAmount]')).toHaveValue(String(amount));
    await d.locator('[data-funding-field=reason]').fill('本单费用');
    await done('保存付款');
  }
  async function submitSettlement(name, expected) {
    await expect(main.getByTestId('settlement-preview-result')).toHaveText(expected);
    await act('保存结算');
    await number(name);
    await done('保存结算');
    await expect(main.getByTestId('settlement-saved-result')).toHaveText(expected);
  }
  return {
    main,
    d,
    btn,
    link,
    nav,
    tab,
    f,
    fill,
    select,
    act,
    click,
    done,
    number,
    attach,
    saved,
    backup,
    load,
    approve,
    order,
    sale,
    purchase,
    pay,
    cost,
    submitSettlement,
  };
}

test('31 A01–A11 · blank to two versions, B01–B09 from independent imports', async ({ page }, info) => {
  test.setTimeout(180000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const {
    main,
    d,
    link,
    nav,
    tab,
    f,
    fill,
    select,
    act,
    click,
    done,
    number,
    attach,
    saved,
    backup,
    load,
    approve,
    order,
    sale,
    purchase,
    pay,
    cost,
    submitSettlement,
  } = steps(page, info);
  await page.goto('/');
  await sale();
  await expect(main).toContainText('最终应收尚未确认');
  await expect(main).toContainText('距约定定金尚差 ¥30,000.00');
  await attach('A01-contract');
  await act('登记收款');
  await number('SK-31-A');
  await fill('amount', 30000);
  await expect(f('order').locator('option:checked')).toHaveText('XS-31');
  await expect(d).toContainText('¥30,000.00');
  await done('保存收款');
  await expect(main).toContainText('距约定定金尚差 ¥0.00');
  await attach('A02-deposit');
  await purchase();
  await attach('A03-approved');
  await pay(30000);
  await expect(main).toContainText('20,000.00');
  await pay(20000);
  await expect(main).toContainText('50,000.00');
  await attach('A04-paid');
  await order();
  await act('新增出运');
  await number('CY-31');
  await fill('amount', 95000);
  await done('保存');
  await tab('出运与结汇');
  await link('CY-31');
  await act('生成结汇单');
  await expect(f('shipmentIds')).toBeChecked();
  await attach('A05-shipment');
  await click('取消');
  await order();
  await act('生成结汇单');
  await number('JH-31');
  await f('sourceType').selectOption('shipment');
  await expect(f('shipmentIds')).toBeChecked();
  await expect(f('invoiceNumber')).toHaveCount(0);
  await expect(f('settlementMethod')).toHaveCount(0);
  await click('添加调整');
  await fill('adjustmentReason', '客户承担运费');
  await fill('adjustmentAmount', 3000);
  await expect(d).toContainText('98,000.00');
  await attach('A05-order');
  await done('保存草稿');
  await act('确认应收');
  await done('确认应收');
  const ready = await backup('ready');
  await nav('工作台');
  await expect(main.locator('[data-receivable-task]').filter({ hasText: 'SK-31-A' })).toContainText('收 · 明川客户');
  await expect(main.locator('[data-receivable-task]').filter({ hasText: 'SK-31-A' })).toContainText('待核销收款 ¥30,000.00');
  await expect(main.locator('[data-collection-task]').filter({ hasText: '付 · 启禾供应商' })).toHaveCount(0);
  await expect(main).not.toContainText('预收预付及分批追溯');
  await attach('D02-parties');
  await link('JH-31');
  await act('核销收款');
  await d.locator('tr').filter({ hasText: 'SK-31-A' }).locator('[name=selection]').check();
  await done('确认核销');
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText('¥68,000.00');
  await act('登记收款');
  await number('SK-31-B');
  await fill('amount', 68000);
  await expect(d).toContainText('保存时核销 ¥68,000.00');
  await attach('A06-balance');
  await done('保存收款');
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText('¥0.00');
  await order();
  await expect(main.locator('.ledger-head')).toContainText('已收齐');
  await expect(main.locator('.ledger-head')).not.toContainText('待核销收款');
  await attach('L06-cleared-order');
  await cost('ZF-31-L', '启禾供应商', 2500);
  await act('提取订单结算');
  await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥45,500.00');
  await attach('A07-logistics');
  await act('登记实际退税');
  await number('TS-31');
  await fill('amount', 5000);
  await done('保存退税');
  await act('重新提取');
  await expect(main.getByTestId('settlement-theoretical-refund')).toHaveCount(0);
  await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥50,500.00');
  await submitSettlement('JS-31-1', '¥50,500.00');
  await attach('A08-first');
  await order();
  await cost('ZF-31-S', '启禾供应商', 2000);
  await expect(main).toContainText('48,500.00');
  await tab('结算');
  await expect(main).toContainText('待更新');
  await attach('A09-stale');
  await act('申请付款');
  await number('FK-31-S');
  await d.locator('[data-line-type]').selectOption('direct');
  await select('payeeId', '启禾供应商');
  await d.locator('[data-line-amount]').fill('2000');
  await done('提交审批');
  await tab('采购');
  await link('FK-31-S');
  await approve();
  const unlinked = await backup('unlinked');
  await act('关联已有付款');
  await expect(d.locator('input:checked')).toHaveCount(0);
  await d.locator('label').filter({ hasText: 'ZF-31-S' }).click();
  await attach('A10-link');
  await done('确认关联');
  await expect(page.locator('[data-notice]')).toContainText('已关联原付款');
  await order();
  await act('提取订单结算');
  await submitSettlement('JS-31-2', '¥48,500.00');
  await tab('历史版本');
  await expect(main).toContainText('50,500.00');
  await attach('A11-history');
  await nav('财务看板');
  await expect(page.getByTestId('cash-balance')).toHaveText('¥48,500.00');
  await saved();
  await page.reload();
  await expect(page.getByTestId('cash-balance')).toHaveText('¥48,500.00');
  const base = await backup('A11');
  expect(base.state.tables.payments.length).toBe(4);
  expect(base.state.tables.purchases[0].attachments[0].bytes).toBe(proof.buffer.toString('base64'));
  expect(base.state.tables.settlements.map((v) => v.result)).toEqual([50500, 48500]);
  expect(errors).toEqual([]);

  const net = async (value) => {
    await nav('财务看板');
    await expect(page.getByTestId('cash-balance')).toHaveText(value);
  };
  async function checkVersion(value, label) {
    await net(value);
    await order();
    await expect(main.locator('.money-strip')).toContainText(value);
    await tab('结算');
    await expect(main).toContainText('待更新');
    await expect(main.locator('tr').filter({ hasText: 'JS-31-1' })).toContainText('50,500.00');
    await expect(main.locator('tr').filter({ hasText: 'JS-31-2' })).toContainText('48,500.00');
    await act('提取订单结算');
    await expect(main.getByTestId('settlement-preview-result')).toHaveText(value);
    await attach(label);
  }
  const edit = async (id, value) => {
    await load(base);
    await order();
    await link(id);
    await act(value ? '更正记录' : '作废误录');
    if (value) await fill('amount', value);
    await fill('reason', '银行对账单复核录入错误');
  };
  for (const [label, id, value, result] of [
    ['B01', 'ZF-31-S', 1800, '¥48,700.00'],
    ['B03', 'ZF-31-S', 0, '¥50,500.00'],
    ['B09-edit', 'TS-31', 4500, '¥48,000.00'],
    ['B09-void', 'TS-31', 0, '¥43,500.00'],
  ]) {
    await edit(id, value);
    await expect(d.locator('[data-impact]')).toContainText(result);
    if (label === 'B01') await expect(d.locator('[data-impact]')).toContainText('¥200.00');
    await attach(label + '-confirm');
    await done(value ? '确认更正' : '确认作废');
    await expect(main).toContainText('银行对账单复核录入错误');
    await checkVersion(result, label + '-result');
    const copy = await backup(label);
    expect(copy.state.tables.payments).toHaveLength(4);
    expect(copy.state.tables.receipts).toHaveLength(2);
    expect(copy.state.tables.settlements).toEqual(base.state.tables.settlements);
    if (id === 'ZF-31-S') {
      await order();
      await tab('采购');
      await link('FK-31-S');
      await expect(main).toContainText(value ? '¥200.00' : '¥2,000.00');
    }
  }
  await load(base);
  const beforeCancel = await backup('beforeCancel');
  await edit('SK-31-B', 67000);
  await expect(f('applied')).toHaveValue('67000');
  await expect(d.locator('[data-impact]')).toContainText('¥1,000.00');
  await click('取消');
  expect((await backup('cancelled')).state).toEqual(beforeCancel.state);
  await act('更正记录');
  await fill('amount', 67000);
  await fill('applied', 68000);
  await fill('reason', '超额验证');
  await click('确认更正');
  await expect(d.getByRole('alert').first()).toBeVisible();
  await click('取消');
  expect((await backup('rejected')).state).toEqual(beforeCancel.state);
  await edit('SK-31-B', 67000);
  await attach('B02-balance');
  await done('确认更正');
  await checkVersion('¥47,500.00', 'B02-result');
  await order();
  await expect(main.locator('.ledger-head')).toContainText('¥97,000.00');
  await expect(main.locator('.ledger-head')).toContainText('未核销金额 ¥1,000.00');
  const short = await backup('B02');
  await load(base);
  await order();
  await tab('采购');
  await link('CG-31');
  await act('更正单据');
  await fill('amount', 49000);
  await fill('reason', '合同复核');
  await done('确认更正');
  for (const value of ['49,000.00', '50,000.00', '1,000.00', '超付金额']) await expect(main).toContainText(value);
  await attach('B04-overpaid');
  await net('¥48,500.00');

  await edit('ZF-31-S', 2000);
  await fill('date', '2024-01-03');
  await d.getByText('银行信息与凭证', { exact: true }).click();
  await fill('account', '合成户二');
  await done('确认更正');
  await order();
  await act('更正单据');
  await fill('number', 'XS-31-NEW');
  await fill('notes', '附件另存');
  await fill('reason', '合同编号修订');
  await done('确认更正');
  await expect(main.locator('h1')).toHaveText('XS-31-NEW');
  await link('ZF-31-S');
  await expect(main).toContainText('合成户二');
  expect((await backup('B05')).state.tables.settlements).toEqual(base.state.tables.settlements);
  await net('¥48,500.00');
  await main.locator('[name=to]').fill('2024-01-03');
  await act('查询');
  await expect(page.getByTestId('cash-balance')).toHaveText(/-.*2,000.00/);
  await attach('B05-date');
  await tab('当前往来');
  await expect(main.locator('[name=to]')).toBeHidden();
  await attach('D03-balances');
  await tab('订单结算');
  await expect(main).toContainText('48,500.00');
  await attach('D03-orders');
  await load(base);
  await nav('销售管理');
  await act('新建销售订单');
  await number('XS-EMPTY');
  await select('customerId', '明川客户');
  await fill('amount', 2000);
  await done('保存草稿');
  await link('XS-EMPTY');
  await act('删除草稿');
  await done('确认删除');
  await expect(main).not.toContainText('XS-EMPTY');
  await link('XS-31');
  await expect(main.getByRole('button', { name: '删除草稿' })).toHaveCount(0);
  await expect(main.getByRole('button', { name: '更正单据' })).toBeVisible();
  await attach('B06-protection');

  await load(base);
  await sale('XS-B', 30000);
  await act('提取订单结算');
  await submitSettlement('JS-B', '¥0.00');
  await order();
  await link('ZF-31-L');
  await act('更正记录');
  await select('order', 'XS-B');
  await fill('reason', '物流归属复核');
  await expect(d.locator('[data-impact]')).toContainText('51,000.00');
  await attach('B07-move');
  await done('确认更正');
  await net('¥48,500.00');
  for (const [id, value] of [
    ['XS-31', '51,000.00'],
    ['XS-B', '2,500.00'],
  ]) {
    await order(id);
    await expect(main.locator('.money-strip')).toContainText(value);
    await tab('结算');
    await expect(main).toContainText('待更新');
  }
  await order('XS-B');
  await link('ZF-31-L');
  await act('更正记录');
  await fill('portion', 1500);
  await click('增加归属');
  await f('portion').nth(1).fill('1000');
  await f('order').nth(1).selectOption({ label: 'XS-31' });
  await f('nature').nth(1).selectOption('direct');
  await fill('reason', '分摊');
  await done('确认更正');
  const split = await backup('split');
  await act('更正记录');
  await fill('amount', 2400);
  await fill('reason', '核对多份额');
  await expect(f('portion').first()).toHaveValue('1500');
  await expect(f('portion').nth(1)).toHaveValue('1000');
  await click('确认更正');
  await expect(d.getByRole('alert').first()).toBeVisible();
  await attach('B08-reject');
  await click('取消');
  expect((await backup('B08')).state).toEqual(split.state);

  for (const advance of [false, true]) {
    await load(short);
    await order();
    await tab('出运与结汇');
    await link('JH-31');
    await act('登记收款');
    await fill('amount', 1200);
    await expect(d).toContainText('客户待分配 ¥200.00');
    if (advance) {
      await d.locator('summary').filter({ hasText: '调整核销金额' }).click();
      await f('advance').check();
      await expect(d).toContainText('订单预收 ¥200.00');
    }
    await attach('C03-' + (advance ? 'advance' : 'unassigned'));
    await done('保存收款');
    await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText('¥0.00');
    await net('¥48,700.00');
    await order();
    await expect(main.locator('.ledger-head')).toContainText(advance ? '98,200.00' : '98,000.00');
  }
  await load(ready);
  await nav('收款管理');
  await act('登记收款');
  await fill('searchDoc', 'JH-31');
  await f('due').selectOption({ index: 1 });
  await expect(f('customerId').locator('option:checked')).toHaveText('明川客户');
  await expect(f('order').locator('option:checked')).toHaveText('XS-31');
  await fill('amount', 68000);
  await attach('C01-direct');
  await done('保存收款');
  await net('¥48,000.00');
  await load(base);
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    async function screen(name) {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBeTruthy();
      await attach('D01-' + width + '-' + name);
    }
    await nav('工作台');
    await screen('workbench');
    await order();
    await screen('order');
    await act('登记收款');
    await screen('receipt');
    await click('取消');
    await nav('付款管理');
    await screen('payments');
    await act('新建付款申请');
    await expect(d.locator('[data-line-type]')).toHaveValue('');
    await screen('application');
    await click('取消');
    await nav('出口结算');
    await link('JS-31-2');
    await screen('settlement');
    await nav('财务看板');
    await screen('dashboard');
  }
  await load(unlinked);
  await order();
  await link('ZF-31-S');
  await act('补充手续');
  await f('applicationLine').selectOption({ index: 1 });
  await fill('reason', '按售后申请补手续');
  await attach('A10-from-payment');
  await done('保存关联');
  await net('¥48,500.00');
  expect((await backup('from-payment')).state.tables.payments).toHaveLength(4);
  await order();
  await tab('采购');
  await link('FK-31-S');
  await expect(main).toContainText('已付');
  expect(errors).toEqual([]);
});

test('31 C10 · approved USD payment with bank fee', async ({ page }, info) => {
  const { sale, purchase, pay, nav, order, act, main, attach } = steps(page, info);
  await page.goto('/');
  await sale();
  await purchase(1000, 'USD');
  await pay(1000, 5);
  await expect(main).toContainText('1,000.00');
  await nav('财务看板');
  await expect(page.getByTestId('cash-balance')).toHaveText('-¥7,236.00');
  await expect(main).toContainText('付款手续费 ¥36.00');
  await attach('C10-company');
  await order();
  await act('提取订单结算');
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('-¥7,200.00');
  await attach('C10-order');
});
test('31 C11 · historical USD rates, local costs and unsupported settlement currency', async ({ page }, info) => {
  const { sale, purchase, pay, order, cost, act, number, fill, f, done, main, d, attach, nav, link } = steps(
    page,
    info,
  );
  await page.goto('/');
  await sale('XS-31', 10000, 'USD');
  await purchase();
  await pay(50000);
  await order();
  await cost('CNY-FREIGHT', '启禾供应商', 2500);
  await act('生成结汇单');
  await number('JH-USD');
  await expect(f('rate')).toHaveValue('7.2');
  await done('保存草稿');
  await act('确认应收');
  await done('确认应收');
  for (const [amount, rate] of [
    [3000, 7.1],
    [7000, 7.3],
  ]) {
    await act('登记收款');
    await number('IN-' + amount);
    await fill('amount', amount);
    if (amount === 3000) {
      await f('currency').selectOption('CNY');
      await expect(f('due')).toHaveValue('');
      await expect(d.locator('[data-reselect-notice]')).toBeVisible();
      await attach('C11-currency');
      await f('due').selectOption({ index: 1 });
      await expect(f('currency')).toHaveValue('USD');
    }
    await fill('rate', rate);
    await done('保存收款');
  }
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText(/[^0-9]0\.00$/);
  await expect(main.locator('.metric').filter({ hasText: '人民币折算差额' })).toContainText('¥400.00');
  await attach('C11-FX');
  await order();
  await expect(main.locator('.money-strip')).toContainText('¥72,400.00');
  await act('提取订单结算');
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('¥19,900.00');
  await attach('C11-result');
  await nav('财务看板');
  await expect(page.getByTestId('cash-balance')).toHaveText('¥19,900.00');
  await link('IN-7000');
  await expect(main).toContainText('7.3');
});
const legacy = async (name) =>
  JSON.parse(await fs.readFile(path.join(__dirname, '../fixtures/delivery31/legacy-' + name + '.json'), 'utf8'));
test('31 C04 · old adjusted 800 and new provisional 900 including 100', async ({ page }, info) => {
  const { load, nav, link, main, act, attach } = steps(page, info);
  await page.goto('/');
  await load(await legacy('b2'));
  await nav('出口结算');
  await link('C04-V1');
  await expect(main.getByTestId('settlement-saved-result')).toHaveText('¥800.00');
  await attach('C04-old');
  await act('重新提取');
  await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥900.00');
  await expect(main.locator('.result-line')).toContainText('多收待处理');
  await expect(main.locator('.result-line')).toContainText('100.00');
  await expect(main.locator('.result-line')).toContainText('阶段结算');
  await attach('C04-current');
});
test('31 D05 D06 · import d55cf76, correct, collect, pay, save, reimport, reject corruption', async ({
  page,
}, info) => {
  const { load, nav, link, main, d, act, attach, fill, done, submitSettlement, number, order, backup, saved, cost } =
    steps(page, info);
  const old = await legacy('s2');
  await page.goto('/');
  await load(old);
  for (const [number, value] of [
    ['S2-V1', '¥15,480.00'],
    ['S2-V2', '¥5,480.00'],
  ]) {
    await nav('出口结算');
    await link(number);
    await expect(main.getByTestId('settlement-saved-result')).toHaveText(value);
    await expect(main).toContainText('历史范围');
    await attach('D06-' + number);
  }
  await act('重新提取');
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('-¥47,800.00');
  await attach('D06-current');
  await nav('付款管理');
  await link('PAY-actual-7');
  await act('更正记录');
  await d.getByText('银行信息与凭证', { exact: true }).click();
  await fill('account', 'S2-RECONCILED');
  await fill('reason', '合成旧账复核');
  await done('确认更正');
  await nav('结汇管理');
  await link('S2-AR');
  await act('登记收款');
  await number('AFTER-IN');
  await fill('amount', 1000);
  await fill('rate', 7.1);
  await done('保存收款');
  await order('S2-SALE');
  await cost('AFTER-OUT', 'S2 合成货代', 300);
  await act('提取订单结算');
  await submitSettlement('AFTER-V3', '-¥41,000.00');
  await attach('D05-continued');
  const current = await backup('continued');
  expect(current.state.tables.settlements.slice(0, 2)).toEqual(old.state.tables.settlements);
  expect(current.state.tables.purchases[0].attachments).toEqual(old.state.tables.purchases[0].attachments);
  expect(current.state.tables.collections.filter((x) => x.status === 'active')).toHaveLength(3);
  await load(current);
  await page.reload();
  await saved();
  const bad = structuredClone(current);
  bad.state.tables.sales = [];
  await load(bad, true);
  expect((await backup('restored')).state).toEqual(current.state);
  await nav('出口结算');
  await link('AFTER-V3');
  await expect(main.getByTestId('settlement-saved-result')).toHaveText('-¥41,000.00');
  await attach('D05-restored');
});
test('31 C02 C05 C06 C07 D04 · unknown cash, unassigned balance, drafts and inline forwarder', async ({
  page,
}, info) => {
  const { load, nav, main, d, act, click, number, fill, f, done, select, attach, backup } = steps(page, info);
  await page.goto('/');
  await load(await legacy('s2'));
  await nav('收款管理');
  for (const known of [true, false]) {
    await act('登记收款');
    await number(known ? 'KNOWN' : 'UNKNOWN');
    await fill('amount', known ? 101 : 202);
    if (known) await select('customerId', 'S2 合成客户');
    else {
      await fill('payerName', '合成待认领');
      await fill('reason', '待核实');
    }
    await done('保存收款');
    await expect(main.getByTestId('receipt-unallocated-amount')).toHaveText(known ? '¥101.00' : '¥202.00');
    await attach(known ? 'C02-known' : 'C02-claim');
    await nav('收款管理');
  }
  await act('登记收款');
  await f('due').selectOption({ index: 1 });
  await fill('amount', 100);
  await d.locator('summary').filter({ hasText: '调整核销金额' }).click();
  await fill('writeOff', 80);
  await fill('amount', 110);
  await expect(f('writeOff')).toHaveValue('80');
  await f('customerId').selectOption('');
  await expect(f('due')).toHaveValue('');
  await expect(d.locator('[data-reselect-notice]')).toBeVisible();
  await click('取消');
  await nav('付款管理');
  await act('新建付款申请');
  await number('FK-FWD');
  await expect(d.locator('[data-line-type]')).toHaveValue('');
  await d.locator('[data-line-type]').selectOption('direct');
  await d.locator('[data-line-sale]').selectOption({ index: 1 });
  await d.locator('[data-line-amount]').fill('302');
  await f('currency').selectOption('USD');
  await fill('rate', 7.3);
  await f('attachments').setInputFiles(proof);
  await click('新建收款方');
  await click('取消');
  await expect(f('attachments')).toHaveValue(/contract.txt/);
  await click('新建收款方');
  await click('保存');
  await expect(d.getByRole('alert').first()).toBeVisible();
  await fill('name', '新合成货代');
  await click('保存');
  await expect(f('payeeId').locator('option:checked')).toHaveText('新合成货代');
  await expect(f('currency')).toHaveValue('USD');
  await expect(f('rate')).toHaveValue('7.3');
  await expect(d.locator('[data-line-amount]')).toHaveValue('302');
  await expect(f('attachments')).toHaveValue(/contract.txt/);
  await attach('C07-inline');
  await done('提交审批');
  const result = await backup('forwarder');
  expect(result.state.tables.applications.at(-1).number).toBe('FK-FWD');
});

test('31 Q01 C08 C09 · partial deposit, two shipments, double click and duplicate reference', async ({
  page,
}, info) => {
  const { sale, order, act, number, fill, f, main, d, attach, click, done, backup } = steps(page, info);
  await page.goto('/');
  await sale();
  await act('登记收款');
  await fill('amount', 20000);
  await d.getByText('银行信息与凭证', { exact: true }).click();
  await fill('account', 'SYN-A');
  await fill('bankReference', 'REF-001');
  await d.getByRole('button', { name: '保存收款' }).dblclick();
  await expect(main.locator('.facts').first()).toContainText('距约定定金尚差 ¥10,000.00');
  await attach('Q01-partial');
  await act('登记收款');
  await fill('amount', 20000);
  await d.getByText('银行信息与凭证', { exact: true }).click();
  await fill('account', 'SYN-A');
  await fill('bankReference', 'REF-001');
  await click('保存收款');
  await expect(d).toContainText('已有记录');
  await attach('C09-blocked');
  await click('取消');
  expect((await backup('C09')).state.tables.receipts).toHaveLength(1);
  for (const n of ['CY-A', 'CY-B']) {
    await order();
    await act('新增出运');
    await number(n);
    await fill('amount', 50000);
    await done('保存');
  }
  await act('生成结汇单');
  await f('sourceType').selectOption('shipment');
  await expect(f('shipmentIds')).toHaveCount(2);
  await expect(d.locator('[name=shipmentIds]:checked')).toHaveCount(0);
  await attach('Q08-two-sources');
});
