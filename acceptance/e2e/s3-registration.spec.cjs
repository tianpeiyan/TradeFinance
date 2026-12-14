const { test, expect } = require('@playwright/test');
const { readFile, writeFile } = require('node:fs/promises');

test.use({ trace: 'on', viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
test.setTimeout(90000);
const main = page => page.getByRole('main');
const modal = page => page.getByRole('dialog');
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const row = (scope, hasText) => scope.getByRole('row').filter({ hasText });
const panel = (page, name) => main(page).locator('section.panel').filter({ has: page.getByRole('heading', { name, exact: true }) });
const proof = { name: 'S3-proof.txt', mimeType: 'text/plain', buffer: Buffer.from('S3 合成凭证\n0123456789\n') };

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

async function download(page, scope, label) {
  const event = page.waitForEvent('download');
  await btn(scope, label).click();
  return readFile(await (await event).path());
}

async function seed(page, info, name, session) {
  const buffer = Buffer.from(JSON.stringify(await session.exportDemoState()));
  await attach(info, name + '.json', buffer);
  await page.goto('/');
  await btn(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 's3-synthetic.json', mimeType: 'application/json', buffer });
  await btn(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
}

async function backup(page, info, name) {
  await btn(page, '演示数据').click();
  const bytes = await download(page, modal(page), '导出当前演示');
  await attach(info, name + '.json', bytes);
  await page.keyboard.press('Escape');
  const { createSession } = await import('../../src/demo-acceptance-adapter.mjs');
  const s = createSession();
  await s.importDemoState(JSON.parse(bytes));
  expect((await s.exportDemoState()).state).toEqual(JSON.parse(bytes).state);
  return s;
}

async function checkFile(input) {
  const bytes = await input.evaluate(async el => Array.from(new Uint8Array(await el.files[0].arrayBuffer())));
  expect(Buffer.from(bytes)).toEqual(proof.buffer);
}

test('S3-01/02 | 空供应商列表就地建档，取消、重码、关闭恢复和最终合同附件', async ({ page }, info) => {
  const { orders } = await import('../fixtures/s3-records.mjs');
  await seed(page, info, 'S3-01-empty', orders().s);
  await open(page, '销售管理', 'S3-A');
  const form = modal(page);
  const add = btn(main(page), '新增采购');
  await add.click();
  const supplier = field(form, '供应商');
  const create = btn(form, '新建供应商');
  await expect(supplier.locator('option')).toHaveCount(1);
  const values = { '人民币汇率': '7.81', '合同金额': '130.05', '定金比例 %': '20',
    '采购合同号': 'PO-1', '签约日期': '2026-12-01', '采购内容': '合成配件' };
  await field(form, '币种').selectOption('EUR');
  for (const [label, value] of Object.entries(values)) await field(form, label).fill(value);
  await field(form, '合同附件').setInputFiles(proof);
  async function preserved() {
    await expect(field(form, '币种')).toHaveValue('EUR');
    for (const [label, value] of Object.entries(values)) await expect(field(form, label)).toHaveValue(value);
    await expect(field(form, '约定定金')).toHaveValue('26.01');
    await checkFile(field(form, '合同附件'));
  }
  await create.click();
  await expect(field(form, '往来类型')).toHaveValue('supplier');
  await field(form, '供应商名称').fill('合成供应商甲');
  await field(form, '供应商代码').fill('s3-c');
  await btn(form, '保存').click();
  await expect(form.getByRole('alert')).toContainText('代码已存在');
  await shot(page, info, 'S3-01-duplicate');
  await btn(form, '取消').click();
  await expect(create).toBeFocused();
  await preserved();
  await expect(supplier).toHaveValue('');
  await create.click();
  await expect(field(form, '供应商名称')).toHaveValue('合成供应商甲');
  await field(form, '供应商代码').fill('S3-V1');
  await btn(form, '保存').click();
  await expect(supplier).toBeFocused();
  await expect(supplier.locator('option:checked')).toHaveText('合成供应商甲');
  await preserved();
  await shot(page, info, 'S3-01-return');
  await create.click();
  await field(form, '供应商名称').fill('合成供应商乙');
  await btn(form, '保存').click();
  await expect(supplier.locator('option:checked')).toHaveText('合成供应商乙');
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await add.click();
  await expect(supplier.locator('option:checked')).toHaveText('合成供应商乙');
  await expect(supplier.locator('option')).toHaveCount(3);
  await preserved();
  await shot(page, info, 'S3-02-restored');
  await btn(form, '保存草稿').click();
  await expect(form).toBeHidden();
  await page.reload();
  await open(page, '采购管理', 'PO-1');
  expect(await download(page, main(page), proof.name)).toEqual(proof.buffer);
  await shot(page, info, 'S3-02-saved');
  const s = await backup(page, info, 'S3-02-purchase');
  expect(s.listCustomers().filter(row => row.type === 'supplier')).toHaveLength(2);
  expect(s.listPurchases()[0].supplierId).toBe(s.listCustomers().find(row => row.name === '合成供应商乙').id);
});

test('S3-03/04 | 单来源、同号、不同号、缺号和同客户不同订单的手填隔离', async ({ page }, info) => {
  const { shipments } = await import('../fixtures/s3-records.mjs');
  const { s, a, b } = shipments();
  await seed(page, info, 'S3-03-shipments', s);
  const form = modal(page);
  const invoice = field(form, '发票号码');
  const check = name => form.getByRole('checkbox', { name: new RegExp(name) });
  await open(page, '出运管理', 'S3-SHIP-1');
  await btn(main(page), '生成结汇单').click();
  await expect(invoice).toHaveValue('INV-SINGLE');
  await expect(form.locator('[data-invoice-source]')).toContainText('S3-SHIP-1 · INV-SINGLE');
  await shot(page, info, 'S3-03-single');
  await check('S3-SHIP-2').check();
  await expect(invoice).toHaveValue('INV-SINGLE');
  await expect(btn(form, '使用 INV-SINGLE')).toHaveCount(1);
  await shot(page, info, 'S3-03-same');
  await check('S3-SHIP-3').check();
  await expect(invoice).toHaveValue('');
  await expect(form).toContainText('不一致');
  await expect(btn(form, '使用 INV-SINGLE')).toBeVisible();
  await expect(btn(form, '使用 INV-OTHER')).toBeVisible();
  await shot(page, info, 'S3-03-choice');
  await check('S3-SHIP-3').uncheck();
  await check('S3-SHIP-4').check();
  await expect(invoice).toHaveValue('');
  await expect(form).toContainText('未填发票号');
  await check('S3-SHIP-3').check();
  await btn(form, '使用 INV-OTHER').click();
  await expect(invoice).toHaveValue('INV-OTHER');
  await check('S3-SHIP-4').uncheck();
  await expect(invoice).toHaveValue('INV-OTHER');
  await page.keyboard.press('Escape');

  await nav(page, '结汇管理');
  await btn(main(page), '新建结汇单').click();
  const order = field(form, '销售订单');
  await order.selectOption(a);
  await field(form, '来源方式').selectOption('shipment');
  await check('S3-SHIP-1').check();
  await expect(invoice).toHaveValue('INV-SINGLE');
  await invoice.fill('INV-CHECKED-A');
  await field(form, '结汇单号').fill('S3-AR-A');
  await field(form, '结汇附件').setInputFiles(proof);
  await btn(form, '刷新来源预览').click();
  await expect(invoice).toHaveValue('INV-CHECKED-A');
  await order.selectOption(b);
  await expect(invoice).toHaveValue('');
  await expect(field(form, '结汇附件')).toHaveValue('');
  await field(form, '来源方式').selectOption('shipment');
  await check('S3-SHIP-B').check();
  await expect(invoice).toHaveValue('INV-B');
  await shot(page, info, 'S3-04-order-B');
  await order.selectOption(a);
  await expect(invoice).toHaveValue('INV-CHECKED-A');
  await checkFile(field(form, '结汇附件'));
  await btn(form, '刷新来源预览').click();
  await expect(invoice).toHaveValue('INV-CHECKED-A');
  await shot(page, info, 'S3-04-return-A');
  await btn(form, '保存草稿').click();
  await btn(main(page), '编辑草稿').click();
  await invoice.clear();
  await btn(form, '刷新来源预览').click();
  await expect(invoice).toHaveValue('');
  await btn(form, '保存草稿').click();
  await btn(main(page), '编辑草稿').click();
  await expect(invoice).toHaveValue('');
  await expect(btn(form, '使用 INV-SINGLE')).toBeVisible();
  await invoice.fill('INV-REVIEWED');
  await btn(form, '刷新来源预览').click();
  await expect(invoice).toHaveValue('INV-REVIEWED');
  await btn(form, '保存草稿').click();
  await btn(main(page), '确认应收').click();
  await btn(form, '确认应收').click();
  await expect(main(page)).toContainText('INV-REVIEWED');
  expect(await download(page, main(page), proof.name)).toEqual(proof.buffer);
  const copy = await backup(page, info, 'S3-04-confirmed');
  expect(copy.listReceivables().map(row => [row.saleId, row.invoiceNumber, row.amount])).toEqual([[a, 'INV-REVIEWED', 250]]);
});

const section = (scope, n) => scope.getByRole('group', { name: '订单分配 ' + n, exact: true });
const allocate = scope => btn(scope, '分配全部剩余').click();
const collect = scope => btn(scope, '填入可核销金额').click();
async function newReceipt(page, number, amount) {
  const form = modal(page);
  await btn(main(page), '登记收款').click();
  await field(form, '收款单号').fill(number);
  await field(form, '收款日期').fill('2026-12-10');
  await field(form, '收款金额').fill(amount);
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await field(form, '收款账户').fill('S3-ACCOUNT');
  await field(form, '银行流水号').fill('BANK-' + number);
  await field(form, '银行回单').setInputFiles(proof);
}

test('S3-05 | 到账1200、核销1000、原水单待处理200，搜索追溯同一次到账', async ({ page }, info) => {
  const { orders } = await import('../fixtures/s3-records.mjs');
  const { s, a, due } = orders();
  const ar = due(a, 'S3-AR');
  await seed(page, info, 'S3-05-order', s);
  await open(page, '结汇管理', 'S3-AR');
  await newReceipt(page, 'CREDIT-1', '1200');
  const form = modal(page);
  await expect(form).toContainText('客户待分配 ¥200.00');
  await page.locator('summary').filter({ hasText: '调整核销金额' }).click();
  await expect(field(form, '收款金额')).toHaveValue('1200');
  await expect(field(form, '本次核销金额')).toHaveValue('1000');
  await form.locator('[name=advance]').check();
  await expect(form).toContainText('保存时核销 ¥1,000.00');
  await expect(form).toContainText('订单预收 ¥200.00');
  await shot(page, info, 'S3-05-preview');
  await btn(form, '保存收款').click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText('¥0.00');
  await expect(page.getByTestId('cash-formal-receipts')).toHaveText('¥1,000.00');
  const href = await link(main(page), 'CREDIT-1').getAttribute('href');
  await link(main(page), 'CREDIT-1').click();
  await expect(main(page)).toContainText('多收待处理 ¥200.00');
  await expect(page.getByTestId('receipt-unallocated-amount')).toHaveText('¥0.00');
  await main(page).getByText('银行信息与凭证', { exact: true }).click();
  expect(await download(page, main(page), proof.name)).toEqual(proof.buffer);
  await shot(page, info, 'S3-05-balance');
  await nav(page, '收款管理');
  const search = field(main(page), '搜索');
  await search.fill('not-found');
  await expect(link(main(page), 'CREDIT-1')).toHaveCount(0);
  await search.fill('bank-credit-1');
  await expect(link(main(page), 'CREDIT-1')).toHaveAttribute('href', href);
  await nav(page, '财务看板');
  await expect(page.getByTestId('cash-receipts')).toHaveText('¥1,200.00');
  await expect(link(main(page), 'CREDIT-1')).toHaveAttribute('href', href);
  await shot(page, info, 'S3-05-cash');
  const copy = await backup(page, info, 'S3-05-after');
  expect(copy.listReceipts()).toHaveLength(1);
  expect(copy.getReceivableFinancials(ar).outstandingAmount).toBe(0);
  expect(copy.getOrderFinancials(a).uncollectedReceipts).toBe(200);
});

test('S3-06 | 两个独立应收及同一目标占用，手改、重复点击、非法提交无部分落账', async ({ page }, info) => {
  const { orders } = await import('../fixtures/s3-records.mjs');
  const { s, a, b, due } = orders(600, 400);
  const ar = due(a, 'S3-AR-A');
  const br = due(b, 'S3-AR-B');
  await seed(page, info, 'S3-06-orders', s);
  await open(page, '结汇管理', 'S3-AR-A');
  await newReceipt(page, 'CREDIT-2', '1000');
  const form = modal(page);
  const one = section(form, 1);
  const two = section(form, 2);
  await page.getByRole('button', {name:'关联更多订单或结汇单'}).click();
  await field(one, '分配金额').fill('600');
  await collect(one);
  await btn(form, '添加订单分配').click();
  await expect(two).toContainText('选择销售订单后');
  await field(two, '销售订单').selectOption(b);
  await btn(two, '添加收款核销').click();
  await field(two, '结汇单').selectOption(br);
  for (let i = 0; i < 2; i++) {
    await allocate(two);
    await allocate(one);
    await collect(two);
    await collect(one);
    for (const [part, amount] of [[one, '600'], [two, '400']]) {
      await expect(field(part, '分配金额')).toHaveValue(amount);
      await expect(field(part, '核销金额')).toHaveValue(amount);
    }
  }
  await shot(page, info, 'S3-06-independent');
  await field(one, '核销金额').fill('450');
  await field(two, '销售订单').selectOption(a);
  await field(two, '结汇单').selectOption(ar);
  await expect(field(one, '核销金额')).toHaveValue('450');
  await expect(field(two, '核销金额')).toHaveValue('400');
  await collect(two);
  await collect(two);
  await expect(field(two, '核销金额')).toHaveValue('150');
  await shot(page, info, 'S3-06-shared');
  await field(two, '核销金额').fill('151');
  await btn(form, '保存收款').click();
  await expect(form.getByRole('alert')).toContainText('剩余应收');
  await expect(field(two, '核销金额')).toBeFocused();
  await shot(page, info, 'S3-06-overflow');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('receivable-outstanding-amount')).toHaveText('¥600.00');
  const failed = await backup(page, info, 'S3-06-rollback');
  expect(failed.listReceipts()).toHaveLength(0);
  expect(failed.listCollections(ar)).toHaveLength(0);
  await btn(main(page), '登记收款').click();
  await expect(field(two, '核销金额')).toHaveValue('151');
  await checkFile(field(form, '银行回单'));
  await field(two, '销售订单').selectOption(b);
  await field(two, '结汇单').selectOption(br);
  await collect(two);
  await collect(one);
  await btn(form, '保存收款').click();
  await expect(form).toBeHidden();
  const copy = await backup(page, info, 'S3-06-after');
  expect(copy.getFinancials().actualReceipts).toBe(1000);
  expect(copy.listReceipts()[0].allocations.map(item => [item.saleId, item.collectedAmount])).toEqual([[a, 600], [b, 400]]);
});

test('S3-06 | 已有水单使用实时余额，分配内多行扣除占用，无应收时指明等待条件', async ({ page }, info) => {
  const { orders } = await import('../fixtures/s3-records.mjs');
  const { s, a, customerId } = orders();
  const ar = [1, 2].map(i => {
    const id = s.createShipment({ saleId: a, date: '2026-12-01', number: 'SHIP-' + i, amount: 500, description: '合成货物' });
    const result = s.createReceivable({ saleId: a, date: '2026-12-02', sourceType: 'shipment', shipmentIds: [id], number: 'AR-' + i });
    s.confirmReceivable(result);
    return result;
  });
  const id = s.createReceipt({ number: 'OLD-1', customerId, amount: 800, date: '2026-12-03', bankReference: 'S3-BANK-OLD',
    allocations: [{ saleId: a, amount: 200, collections: [{ receivableId: ar[0], amount: 200 }] }] });
  await seed(page, info, 'S3-06-existing', s);
  await open(page, '销售管理', 'S3-A');
  const form = modal(page);
  await btn(main(page), '关联已有收款').click();
  await field(form, '收款单').selectOption(id);
  await field(form, '分配金额').fill('411');
  await field(form, '收款单').selectOption('');
  await field(form, '收款单').selectOption(id);
  await expect(field(form, '分配金额')).toHaveValue('411');
  await expect(form).toContainText('未分配金额 ¥600.00');
  await allocate(form);
  await expect(field(form, '分配金额')).toHaveValue('600');
  for (const [i, target] of ar.entries()) {
    await btn(form, '添加收款核销').click();
    await field(form, '结汇单').nth(i).selectOption(target);
    await btn(form, '填入可核销金额').nth(i).click();
    await expect(field(form, '核销金额').nth(i)).toHaveValue('300');
  }
  await field(form, '核销金额').first().fill('240.01');
  await btn(form, '填入可核销金额').last().click();
  await expect(field(form, '核销金额').last()).toHaveValue('359.99');
  await shot(page, info, 'S3-06-partial');
  await btn(form, '确认所选关联').click();
  await expect(form).toBeHidden();
  await open(page, '销售管理', 'S3-B');
  await btn(main(page), '登记收款').click();
  await page.getByRole('button', {name:'关联更多订单或结汇单'}).click();
  await expect(btn(form, '添加收款核销')).toBeDisabled();
  await expect(form).toContainText('确认应收后再核销');
  await page.keyboard.press('Escape');
  const copy = await backup(page, info, 'S3-06-existing-after');
  expect(copy.getFinancials().actualReceipts).toBe(800);
  expect(copy.getReceipt(id).unallocatedAmount).toBe(0);
  expect(ar.map(key => copy.getReceivableFinancials(key).outstandingAmount)).toEqual([59.99, 140.01]);
});

test('S3-07 | 同一实付跨入口双号与稳定链接，缺参考号、不同账户共用参考号和结算追溯', async ({ page }, info) => {
  const { payments } = await import('../fixtures/s3-records.mjs');
  const { s, id, ar } = payments();
  await seed(page, info, 'S3-07-payments', s);
  const href = '#/payments/' + id;
  async function sameSource(scope) {
    const source = row(scope, 'PAY-TEST');
    await expect(source).toHaveCount(1);
    const expand = source.locator('details:not([open]) > summary').filter({ hasText: /^(银行流水号|查看明细)$/ });
    if (await expand.count()) await expand.click();
    await expect(source).toContainText(/银行流水号\s*BANK-TEST/);
    await expect(link(source, 'PAY-TEST')).toBeVisible();
    await expect(link(source, 'BANK-TEST')).toBeVisible();
    await expect(link(source, 'PAY-TEST')).toHaveAttribute('href', href);
    await expect(link(source, 'BANK-TEST')).toHaveAttribute('href', href);
  }
  await nav(page, '付款管理');
  const list = panel(page, '实际付款');
  await sameSource(list);
  await expect(link(row(list, 'PAY-MISSING'), 'PAY-MISSING')).toBeVisible();
  await expect(row(list, 'PAY-MISSING')).not.toContainText(/银行流水号|undefined/);
  await shot(page, info, 'S3-07-list');
  for (const [area, label] of [['付款管理', '搜索'], ['财务看板', '搜索收支明细']]) {
    await nav(page, area);
    const search = field(main(page), label);
    await search.fill('bank-test');
    await expect(row(main(page), 'PAY-MISSING')).toHaveCount(0);
    await expect(row(main(page), 'BANK-TEST')).toHaveCount(2);
    await sameSource(main(page));
    await search.fill('pay-test');
    await expect(row(main(page), 'PAY-OTHER')).toHaveCount(0);
    await sameSource(main(page));
    await shot(page, info, area === '财务看板' ? 'S3-07-dashboard' : 'S3-07-search');
    await link(main(page), 'PAY-TEST').click();
    await expect(page).toHaveURL(new RegExp(href + '$'));
    await expect(main(page).getByText('PAY-TEST', { exact: true })).toBeVisible();
    await main(page).getByText('银行信息与凭证', { exact: true }).click();
    await expect(main(page).getByText('银行流水号', { exact: true }).locator('..')).toContainText('BANK-TEST');
  }
  await open(page, '销售管理', 'S3-A');
  await sameSource(panel(page, '订单资金明细'));
  await shot(page, info, 'S3-07-order');
  await open(page, '结汇管理', 'S3-AR-A');
  await btn(main(page), '关联结汇单').click();
  const form = modal(page);
  await sameSource(form);
  await shot(page, info, 'S3-07-collection');
  await field(form, '选择该款项').check();
  await field(form, '关联金额').fill('180');
  await btn(form, '确认关联').click();
  await expect(form).toBeHidden();
  await sameSource(panel(page, '核销与付款关联'));
  await open(page, '销售管理', 'S3-A');
  await btn(main(page), '提取订单结算').click();
  await sameSource(panel(page, '收支明细'));
  await saveVersion(page, 'S3-SET');
  const saved = panel(page, '收支明细');
  await sameSource(saved);
  await shot(page, info, 'S3-07-history');
  await link(saved, 'PAY-TEST').click();
  await expect(page).toHaveURL(new RegExp(href + '$'));
  await link(main(page), '返回本次结算').click();
  await expect(link(saved, 'PAY-TEST')).toBeFocused();
  const copy = await backup(page, info, 'S3-07-saved');
  expect(copy.listCollections(ar)[0].sourceId).toBe(id);
  expect(copy.getActualPayment(id).amount).toBe(180);
  expect(copy.getFinancials().actualPayments).toBe(410);
});

async function saveVersion(page, number) {
  await btn(main(page), '保存结算').click();
  await field(modal(page), '结算单号').fill(number);
  await field(modal(page), '结算日期').fill('2026-12-12');
  await btn(modal(page), '保存结算').click();
  await expect(modal(page)).toBeHidden();
  await expect(page.getByRole('heading', { name: '结算详情', exact: true })).toBeVisible();
}

test('S3-08/09 | 退税差异正、零、负及说明分版保存，凭证可追溯，现金和应收不被差异改变', async ({ page }, info) => {
  const { stage } = await import('../fixtures/s2-orders.mjs');
  const { s, saleId } = stage();
  await seed(page, info, 'S3-08-stage', s);
  await open(page, '销售管理', 'S2-SALE');
  await btn(main(page), '提取订单结算').click();
  const form = modal(page);
  const difference = main(page).locator('[data-refund-difference]');
  const note = field(main(page), '退税核对说明');
  const reason = '分批到账，依据合成退税回执 TAX-1';
  async function tax(number, amount) {
    await btn(main(page), '登记实际退税').click();
    await field(form, '退税单号').fill(number);
    await field(form, '收款金额').fill(amount);
    await form.getByText('银行信息与凭证', { exact: true }).click();
    await field(form, '收款账户').fill('S3-TAX');
    await field(form, '银行流水号').fill('BANK-' + number);
    await field(form, '收款日期').fill('2026-12-11');
    await field(form, '备注').fill('合成到账凭证 ' + number);
    await field(form, '退税到账凭证').setInputFiles(proof);
    await btn(form, '保存退税').click();
    await expect(form).toBeHidden();
    await expect(btn(main(page), '保存结算')).toBeDisabled();
    await btn(main(page), '重新提取').click();
  await page.getByRole('tab', { name: '调整与退税', exact: true }).click();
  await page.locator('summary').filter({ hasText: '选择结算范围' }).click();
  await page.locator('[data-settlement-fund] [name=include]').uncheck();
  await page.getByRole('button', { name: '更新预览' }).click();
  await page.locator('summary').filter({ hasText: '查看结算明细' }).click();
  }
  await expect(page.getByTestId('settlement-theoretical-refund')).toHaveText('¥10,400.00');
  await tax('TAX-1', '9500');
  await expect(difference).toHaveText('¥900.00');
  await expect(page.getByTestId('settlement-preview-result')).toHaveText('¥24,980.00');
  await note.fill(reason);
  await btn(main(page), '更新预览').click();
  await expect(panel(page, '结算金额')).toContainText(reason);
  await shot(page, info, 'S3-08-positive');
  await page.getByRole('tab', { name: '收支明细', exact: true }).click();
  await link(panel(page, '收支明细'), 'TAX-1').click();
  await expect(main(page)).toContainText('合成到账凭证 TAX-1');
  await main(page).getByText('银行信息与凭证', { exact: true }).click();
  expect(await download(page, main(page), proof.name)).toEqual(proof.buffer);
  await link(main(page), '返回本次结算').click();
  await expect(note).toHaveValue(reason);
  await saveVersion(page, 'S3-V1');
  await expect(difference).toHaveText('¥900.00');
  await btn(main(page), '重新提取').click();
  await tax('TAX-2', '900');
  await expect(difference).toHaveText('¥0.00');
  await expect(panel(page, '结算金额')).toContainText('无差异');
  await note.fill('已核对第二次到账');
  await saveVersion(page, 'S3-V2');
  await shot(page, info, 'S3-09-zero');
  await btn(main(page), '重新提取').click();
  await tax('TAX-3', '1.01');
  await expect(difference).toHaveText('-¥1.01');
  await note.fill('待核对');
  await saveVersion(page, 'S3-V3');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('¥25,881.01');
  await shot(page, info, 'S3-09-negative');
  await page.reload();
  await open(page, '出口结算', 'S3-V1');
  await expect(difference).toHaveText('¥900.00');
  await page.locator('summary').filter({ hasText: '查看结算明细' }).click();
  await expect(panel(page, '结算金额')).toContainText(reason);
  await expect(panel(page, '结算金额')).not.toContainText('已核对第二次到账');
  await expect(page.getByTestId('settlement-saved-result')).toHaveText('¥24,980.00');
  await shot(page, info, 'S3-08-old-version');
  const copy = await backup(page, info, 'S3-09-history');
  expect(copy.getFinancials().actualTaxReceipts).toBe(10401.01);
  expect(copy.listReceivables()).toHaveLength(1);
  expect(copy.listSettlements(saleId).map(doc => [doc.refundDifference, doc.options.refundReview])).toEqual(
    [[900, reason], [0, '已核对第二次到账'], [-1.01, '待核对']]);
});
