const { test, expect } = require('@playwright/test');
const { readFile, writeFile } = require('node:fs/promises');

test.use({ trace: 'on', viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
test.setTimeout(90000);
const main = page => page.getByRole('main');
const modal = page => page.getByRole('dialog');
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const panel = (page, name) => main(page).locator('section.panel').filter({ has: page.getByRole('heading', { name, exact: true }) });
const row = (scope, hasText) => scope.getByRole('row').filter({ hasText });

async function open(page, area, number) {
  await nav(page, area);
  await link(main(page), number).click();
}

async function attach(info, name, bytes, contentType = 'application/json') {
  const path = info.outputPath(name);
  await writeFile(path, bytes);
  await info.attach(name, { contentType, path });
}

async function shot(page, info, name) {
  const fullPage = !await modal(page).isVisible();
  if (fullPage) await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await attach(info, name + '.png', await page.screenshot({ fullPage, animations: 'disabled' }), 'image/png');
}

async function importBackup(page, buffer) {
  await btn(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 's2-synthetic.json', mimeType: 'application/json', buffer });
  await btn(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
}

async function seed(page, info, name, session) {
  await page.clock.setFixedTime(new Date('2026-12-12T04:00:00Z'));
  await page.goto('/');
  const bytes = Buffer.from(JSON.stringify(await session.exportDemoState()));
  await attach(info, name + '.json', bytes);
  await importBackup(page, bytes);
}

async function restart(page, info, name) {
  await btn(page, '演示数据').click();
  const download = page.waitForEvent('download');
  await btn(modal(page), '导出当前演示').click();
  const bytes = await readFile(await (await download).path());
  await attach(info, name + '.json', bytes);
  await page.keyboard.press('Escape');
  await page.reload();
  await importBackup(page, bytes);
  await page.reload();
}

async function collect(page, info, number, amount, receipt) {
  if (receipt) {
    const due = main(page).locator('[data-receivable-task]').filter({ hasText: number });
    await expect(due).toHaveCount(1);
    await expect(due).toContainText('待核销收款');
    await btn(due, '核销收款').click();
  } else {
    await expect(main(page).locator('[data-collection-task]').filter({ hasText: number })).toHaveCount(0);
    await open(page, '结汇管理', 'S2-AR');
    await btn(main(page), '关联结汇单').click();
  }
  const form = modal(page);
  await expect(form.locator('[data-fund]')).toHaveCount(1);
  await expect(form).toContainText(number);
  await field(form, '选择该款项').check();
  await expect(field(form, receipt ? '核销金额' : '关联金额')).toHaveValue(String(amount));
  await shot(page, info, number + '-confirm');
  await btn(form, receipt ? '确认核销' : '确认关联').click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText(/^\D*0\.00$/);
}

test('S2-04/05/12: verify an overdue USD balance against cash in hand and clear both workbench reminders', async ({ page }, info) => {
  const { stage } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId, receipt, share, receivableId } = stage();
  s.confirmCollections([{ fundAllocationId: share.id, receivableId, amount: 63280 }]);
  receipt('S2-REST', 14200, [{ saleId, amount: 14200 }]);
  await seed(page, info, 'S2-04-overdue-with-USD', s);
  await nav(page, '工作台');
  const pending = main(page).locator('[data-receivable-task]');
  for (const text of ['S2-AR', 'S2-SALE', 'S2 合成客户', '2026-11-30', '已逾期', 'USD', '14,200.00', '待核销收款']) {
    await expect(pending).toContainText(text);
  }
  await expect(main(page)).not.toContainText('暂无待办');
  await shot(page, info, 'S2-04-workbench');
  await link(pending, 'S2-SALE').click();
  await page.getByRole('tab', { name: '出运与结汇', exact: true }).click();
  const summary = panel(page, '原币应收与到账');
  await expect(row(summary, 'USD').getByRole('cell')).toHaveText([/20,200\.00/, /6,000\.00/, /14,200\.00/, /14,200\.00/]);
  await summary.getByText('USD 结汇单与收款单').click();
  await expect(link(summary, 'S2-REST')).toBeVisible();
  await expect(link(summary, 'S2-AR')).toBeVisible();
  await shot(page, info, 'S2-05-order-USD');
  await nav(page, '工作台');
  await field(page, '当前身份').selectOption({ label: '员工A' });
  await expect(main(page)).not.toContainText(/S2-REST|待核销收款|可关联结汇单|14,200\.00/);
  await field(page, '当前身份').selectOption({ label: '老板' });
  await collect(page, info, 'S2-REST', 14200, true);
  await nav(page, '工作台');
  await expect(pending).toHaveCount(0);
  await expect(main(page).locator('[data-collection-task]')).toHaveCount(0);
  await expect(main(page)).toContainText('暂无待办');
  await shot(page, info, 'S2-05-workbench-clear');
  await restart(page, info, 'S2-05-fully-collected');
  await open(page, '销售管理', 'S2-SALE');
  await page.getByRole('tab', { name: '出运与结汇', exact: true }).click();
  await expect(row(summary, 'USD').getByRole('cell')).toHaveText([/20,200\.00/, /20,200\.00/, /^\D*0\.00$/, /^\D*0\.00$/]);
});

async function disclosure(scope, excluded) {
  const note = scope.locator('[data-settlement-scope]');
  const partial = excluded !== '0.00';
  const labels = partial ? ['部分结算', '未结算支出 ¥' + excluded, '未结算收入 ¥0.00'] : ['全单结算'];
  for (const text of ['阶段结算', ...labels, '2026-12-09 至 2026-12-10']) {
    await expect(note).toContainText(text);
  }
  await expect(link(note, '查看当前待办')).toBeVisible();
}

async function checkVersion(page, result, excluded, saved = false) {
  await expect(page.getByTestId(saved ? 'settlement-saved-result' : 'settlement-preview-result')).toHaveText('¥' + result);
  await page.locator('summary').filter({ hasText: '查看结算明细与退税差异' }).click();
  const cash = main(page).locator('.metric').filter({ hasText: saved ? '保存时收支差额' : '提取时收支差额' });
  await expect(cash).toContainText('-¥47,800.00');
  await disclosure(main(page).locator('.result-line'), excluded);
  await expect(panel(page, '结算金额')).toContainText('提取于');
  if (saved) await expect(main(page)).toContainText('结算日期 2026-11-30');
}

async function saveVersion(page, number) {
  await btn(main(page), '保存结算').click();
  await field(modal(page), '结算单号').fill(number);
  await field(modal(page), '结算日期').fill('2026-11-30');
  await expect(modal(page)).toContainText('结算日期不限制收付日期');
  await btn(modal(page), '保存结算').click();
  await expect(modal(page)).toBeHidden();
}

test('S2-07/08/09/12: compare actual cash with both saved scopes and their real funding dates', async ({ page }, info) => {
  const { stage } = await import('../fixtures/s2-orders.mjs');
  await seed(page, info, 'S2-07-stage', stage().s);
  await open(page, '销售管理', 'S2-SALE');
  await btn(main(page), '提取订单结算').click();
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('-¥47,800.00');
  await disclosure(main(page).locator('.result-line'), '0.00');
  // Full scope has no extra range controls. Check both zero exclusions against
  // the independent receipt and payment amounts in the visible ledger.
  const ledger = panel(page, '收支明细');
  await expect(ledger.locator('tbody tr')).toHaveCount(2);
  const income = row(ledger, 'S2-IN-6000').locator('td.number').first();
  const expense = row(ledger, 'S2-PAID').locator('td.number').last();
  await expect(income).toHaveText('¥42,600.00');
  await expect(expense).toHaveText('¥90,400.00');
  expect(42600 - Number((await income.innerText()).replace(/[¥,]/g, ''))).toBe(0);
  expect(90400 - Number((await expense.innerText()).replace(/[¥,]/g, ''))).toBe(0);
  await page.getByRole('tab', { name: '调整与退税', exact: true }).click();
  await page.locator('summary').filter({ hasText: '选择结算范围' }).click();
  await page.locator('[data-settlement-fund] [name=include]').uncheck();
  await page.getByRole('button', { name: '更新预览' }).click();
  await checkVersion(page, '15,480.00', '63,280.00');
  await expect(panel(page, '结算金额')).toContainText('42,600.00');
  await expect(panel(page, '结算金额')).toContainText('27,120.00');
  await shot(page, info, 'S2-07-preview');
  await saveVersion(page, 'S2-V1');
  await checkVersion(page, '15,480.00', '63,280.00', true);
  await shot(page, info, 'S2-09-record-and-funding-dates');
  await nav(page, '财务看板');
  await page.getByRole('tab', { name: '订单结算', exact: true }).click();
  const dashboard = row(panel(page, '订单收支与结算'), 'S2-SALE');
  for (const text of ['S2-V1', '已保存', '结算日期 2026-11-30', '90,400.00', '-¥47,800.00', '¥15,480.00']) {
    await expect(dashboard).toContainText(text);
  }
  await disclosure(dashboard, '63,280.00');
  await shot(page, info, 'S2-07-dashboard');
  await link(dashboard, 'S2-SALE').click();
  await page.getByRole('tab', { name: '结算', exact: true }).click();
  const versions = panel(page, '已保存结算');
  await disclosure(row(versions, 'S2-V1'), '63,280.00');
  await link(versions, 'S2-V1').click();
  await btn(main(page), '重新提取').click();
  await page.getByRole('tab', { name: '调整与退税', exact: true }).click();
  await page.locator('summary').filter({ hasText: '选择结算范围' }).click();
  const cost = main(page).locator('[data-settlement-fund]');
  await field(cost, '本次结算').check();
  await field(cost, '结算金额').fill('10000');
  await field(cost, '调整说明').fill('已核对本批货物的部分成本');
  await btn(main(page), '更新预览').click();
  await checkVersion(page, '5,480.00', '53,280.00');
  await shot(page, info, 'S2-08-include-10000');
  await saveVersion(page, 'S2-V2');
  await checkVersion(page, '5,480.00', '53,280.00', true);
  await restart(page, info, 'S2-08-both-versions');
  await nav(page, '财务看板');
  await page.getByRole('tab', { name: '订单结算', exact: true }).click();
  await expect(dashboard).toContainText('S2-V2');
  await disclosure(dashboard, '53,280.00');
  await link(dashboard, 'S2-SALE').click();
  await page.getByRole('tab', { name: '结算', exact: true }).click();
  await disclosure(row(versions, 'S2-V1'), '63,280.00');
  await disclosure(row(versions, 'S2-V2'), '53,280.00');
  await shot(page, info, 'S2-08-order-history');
  await link(versions, 'S2-V1').click();
  await checkVersion(page, '15,480.00', '63,280.00', true);
});

async function verifyPayment(page, info, state, filename) {
  await nav(page, '付款管理');
  const entry = page.getByTestId('payment-row-S2-EXTRA');
  await expect(entry).toContainText(state);
  await expect(page.getByTestId('payment-row-S2-FREIGHT')).toContainText('S2 合成货代');
  const payment = row(panel(page, '实际付款'), 'S2-EXTRA-BANK');
  await payment.getByText('查看关联').click();
  await expect(payment).toContainText(state);
  await shot(page, info, filename + '-payments');
  await page.getByRole('tab', { name: '付款申请', exact: true }).click();
  await link(entry, 'S2-EXTRA').click();
  await expect(row(panel(page, '申请明细'), 'S2-PO')).toContainText(state);
  await open(page, '采购管理', 'S2-PO');
  await expect(entry).toContainText(state);
  await expect(row(panel(page, '本合同实际付款'), 'S2-EXTRA-BANK')).toContainText(state);
  await expect(page.getByTestId('payment-row-S2-FREIGHT')).toHaveCount(0);
  const stats = panel(page, '货款进度');
  for (const [label, amount] of [['合同未付', '0.00'], ['已付货款', '10,400.00'], ['超付金额', '400.00'], ['申请待付', '600.00']]) {
    await expect(stats.getByText(label, { exact: true }).locator('+ dd')).toHaveText('¥' + amount);
  }
  await shot(page, info, filename + '-purchase');
}

async function submitApplication(page, number, amount, purpose) {
  const form = modal(page);
  await field(form, '申请金额').fill(amount);
  await field(form, '申请单号').fill(number);
  await field(form, '用途').fill(purpose);
  if (number === 'S2-EXTRA') {
    await btn(form, '提交审批').click();
    await expect(form).toBeVisible();
    await form.getByRole('checkbox', { name: /已核对补差/ }).check();
  }
  await btn(form, '提交审批').click();
  await expect(form).toBeHidden();
}

test('S2-01/03/10/11/12: distinguish freight from a supplement, pay 400, collect and reverse across pages', async ({ page }, info) => {
  const { paidContract } = await import('../fixtures/s2-orders.mjs');
  await seed(page, info, 'S2-10-paid-contract', paidContract().s);
  await open(page, '销售管理', 'S2-SALE');
  const form = modal(page);
  await btn(main(page), '新增采购').click();
  await expect(field(form, '币种')).toHaveValue('CNY');
  await expect(field(form, '人民币汇率')).toHaveValue('1');
  await expect(field(form, '币种')).toBeEnabled();
  await expect(field(form, '币种').locator('option[value=USD]')).toHaveCount(1);
  await shot(page, info, 'S2-10-CNY');
  await field(form, '币种').selectOption('USD');
  await expect(field(form, '人民币汇率')).toHaveValue('');
  await field(form, '人民币汇率').fill('7.15');
  await field(form, '供应商').selectOption({ label: 'S2 合成供应商' });
  await field(form, '采购合同号').fill('S2-FOREIGN');
  await field(form, '合同金额').fill('80');
  await field(form, '采购内容').fill('合成外币采购');
  await page.keyboard.press('Escape');
  await btn(main(page), '新增采购').click();
  await expect(field(form, '币种')).toHaveValue('USD');
  await expect(field(form, '人民币汇率')).toHaveValue('7.15');
  await shot(page, info, 'S2-10-restored-USD');
  await btn(form, '保存草稿').click();
  await expect(form).toBeHidden();
  await page.reload();
  await open(page, '采购管理', 'S2-FOREIGN');
  await btn(main(page), '编辑采购').click();
  await expect(field(form, '币种')).toHaveValue('USD');
  await expect(field(form, '人民币汇率')).toHaveValue('7.15');
  await expect(field(form, '合同金额')).toHaveValue('80');
  await page.keyboard.press('Escape');

  await open(page, '销售管理', 'S2-SALE');
  await btn(main(page), '申请付款').click();
  await expect(field(form, '付款类型')).toHaveValue('');
  await expect(field(form, '收款方')).toHaveValue('');
  await field(form, '付款类型').selectOption('goods');
  await expect(field(form, '采购合同')).toHaveValue('');
  await field(form, '采购合同').selectOption({ label: 'S2-PO' });
  await expect(field(form, '收款方').locator('option:checked')).toHaveText('S2 合成供应商');
  await field(form, '付款类型').selectOption('direct');
  await expect(field(form, '收款方')).toHaveValue('');
  await expect(field(form, '采购合同')).toBeDisabled();
  await field(form, '收款方').selectOption({ label: 'S2 合成货代' });
  await shot(page, info, 'S2-11-freight');
  await submitApplication(page, 'S2-FREIGHT', '150', '本单运费');

  await btn(main(page), '申请付款').click();
  await expect(field(form, '付款类型')).toHaveValue('');
  await field(form, '付款类型').selectOption('goods');
  await field(form, '采购合同').selectOption({ label: 'S2-PO' });
  await expect(form).toContainText('已付清。请核对补差');
  await shot(page, info, 'S2-11-supplement');
  await submitApplication(page, 'S2-EXTRA', '1000', '按补充协议支付单价差额');
  await nav(page, '工作台');
  await btn(page.getByTestId('approval-row-S2-EXTRA'), '查看').click();
  await expect(form).toContainText('按补充协议支付单价差额');
  await btn(form, '通过').click();
  const pending = page.getByTestId('pending-payment-S2-EXTRA');
  await btn(pending, '登记付款').click();
  await field(form, '付款金额').fill('400');
  await field(form, '付款日期').fill('2026-12-12');
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await field(form, '银行流水号').fill('S2-EXTRA-BANK');
  await field(form, '付款账户').fill('S2-OUT');
  await btn(form, '保存付款').click();
  await expect(pending).toContainText('600.00');
  await expect(pending).toContainText('已付 ¥400.00');
  await expect(pending).not.toContainText('未关联结汇单');
  await verifyPayment(page, info, '未关联结汇单', 'S2-03-before');
  await nav(page, '工作台');
  await collect(page, info, 'S2-EXTRA-BANK', 400, false);
  await verifyPayment(page, info, '已关联结汇单', 'S2-03-collected');
  await open(page, '销售管理', 'S2-SALE');
  await btn(main(page), '提取订单结算').click();
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
  const auth = row(panel(page, '合同与申请余额'), 'S2-EXTRA');
  for (const text of ['S2-PO', '申请待付 · 货款', '600.00', '按补充协议支付单价差额']) await expect(auth).toContainText(text);
  await expect(row(panel(page, '未结事项'), 'S2-EXTRA')).toContainText('600.00');
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('¥349,600.00');
  await shot(page, info, 'S2-01-authorization');
  await saveVersion(page, 'S2-APPROVAL');
  await open(page, '结汇管理', 'S2-AR');
  await btn(row(main(page), 'S2-EXTRA-BANK'), '撤销关联').click();
  await field(form, '撤销原因').fill('重新核对成本份额');
  await btn(form, '确认撤销').click();
  await expect(row(main(page), 'S2-EXTRA-BANK')).toContainText('已撤销');
  await restart(page, info, 'S2-12-reversed-payment');
  await verifyPayment(page, info, '未关联结汇单', 'S2-03-reversed');
  await btn(main(page), '申请付款').click();
  await expect(form).toContainText('采购合同 S2-PO 已付清');
  await expect(form.getByRole('checkbox', { name: /已核对补差/ })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await nav(page, '工作台');
  await expect(pending).toContainText('600.00');
  await expect(pending).toContainText('已付 ¥400.00');
  await expect(pending).not.toContainText('未关联结汇单');
  await expect(main(page).locator('[data-collection-task]').filter({ hasText: 'S2-EXTRA-BANK' })).toHaveCount(0);
  await shot(page, info, 'S2-12-restored-workbench');
  await open(page, '出口结算', 'S2-APPROVAL');
  await expect(main(page)).toContainText('待更新');
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
  await expect(row(panel(page, '保存时的未结事项'), 'S2-EXTRA')).toContainText('600.00');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('¥349,600.00');
});

test('S2-06: choose between two USD targets for one CNY cost and separate ineligible receipts', async ({ page }, info) => {
  const { order, date } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId, sale, receivable, receipt, purchase, application, pay } = order();
  for (const number of [1, 2]) {
    const id = s.createShipment({ saleId, number: 'S2-SHIP-' + number, date, description: '分批出运',
      currency: 'USD', rate: 7.1, amount: number * 100 });
    receivable({ number: 'S2-AR-' + number, sourceType: 'shipment', shipmentIds: [id] });
  }
  const purchaseId = purchase({ amount: 800 });
  const id = application('S2-GOODS', [{ type: 'goods', purchaseId, amount: 800 }]);
  pay(id, 800, 'S2-CNY-COST');
  receipt('S2-NO-CLAIM', 210, [], { customerId: '', payerName: '合成汇款人', reason: '无附言' });
  receipt('S2-NO-ORDER', 220);
  receipt('S2-NO-AR', 230, [{ saleId: sale('S2-DEPOSIT'), amount: 230 }]);
  receipt('S2-FX', 240, [{ saleId, amount: 240 }], { currency: 'EUR', rate: 8 });
  await seed(page, info, 'S2-06-two-targets', s);
  await nav(page, '工作台');
  const unassigned = panel(page, '待办事项');
  await expect(row(unassigned, 'S2-NO-CLAIM')).toContainText('待认领');
  await expect(row(unassigned, 'S2-NO-ORDER')).toContainText('待分配');
  const pending = main(page).locator('[data-receivable-task]');
  for (const reminder of await pending.all()) await expect(reminder).not.toContainText(/逾期|待核销收款/);
  await expect(pending.getByText('未约定收款日', { exact: true })).toHaveCount(2);
  const funds = main(page);
  await expect(funds.locator('[data-collection-task]')).toHaveCount(1);
  await expect(row(funds, 'S2-NO-AR')).toHaveCount(0);
  await expect(row(funds, 'S2-FX')).toContainText('收款币种待核对');
  await expect(row(funds, 'S2-FX').getByRole('button')).toHaveCount(0);
  const cost = row(funds, 'S2-CNY-COST');
  await expect(cost).toHaveCount(0);
  await shot(page, info, 'S2-06-actual-tasks');
  await open(page, '结汇管理', 'S2-AR-1');
  await btn(main(page), '关联结汇单').click();
  await expect(modal(page)).toContainText('S2-CNY-COST');
  await expect(modal(page)).toContainText('S2-AR-1');
  await page.keyboard.press('Escape');
  await open(page, '结汇管理', 'S2-AR-2');
  await btn(main(page), '关联结汇单').click();
  await expect(modal(page)).toContainText('S2-CNY-COST');
  await shot(page, info, 'S2-06-choose-once');
  await expect(modal(page)).toContainText('S2-AR-2');
  await field(modal(page), '选择该款项').check();
  await expect(field(modal(page), '关联金额')).toHaveValue('');
  await field(modal(page), '关联金额').fill('800');
  await btn(modal(page), '确认关联').click();
  await expect(page.getByTestId('cash-formal-payments')).toHaveText('¥800.00');
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText(/200\.00$/);
  await nav(page, '工作台');
  await expect(cost).toHaveCount(0);
  await expect(funds.locator('[data-collection-task]')).toHaveCount(1);
  await open(page, '结汇管理', 'S2-AR-1');
  await expect(btn(main(page), '关联结汇单')).toHaveCount(0);
});
