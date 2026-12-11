import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from './TradeFinance/node_modules/@playwright/test/index.mjs';

const screenshots = process.argv[2];
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch();
const browserErrors = [];
const demoFile = {
  name: 'synthetic-support.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('TradeFinance synthetic demo evidence only.'),
};
let page;
const main = () => page.getByRole('main');
const dialog = () => page.getByRole('dialog');
const nav = (name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const button = (name, scope = main()) => scope.getByRole('button', { name, exact: true });
const field = (name, scope = dialog()) => scope.getByLabel(name, { exact: true });
const link = (name, scope = main()) => scope.getByRole('link', { name, exact: true });
const row = (number, scope = main()) => scope.getByRole('row').filter({ hasText: number });
const click = (name, scope = main()) => button(name, scope).click();
const pick = (name, label, scope = dialog()) => field(name, scope).selectOption({ label });
const fill = (name, value, scope = dialog()) => field(name, scope).fill(String(value));
const save = async (name) => {
  await click(name, dialog());
  await expect(dialog()).toBeHidden();
};
const open = async (module, number) => {
  await nav(module).click();
  await link(number).click();
};
const numberPattern = (value) => new RegExp(value.toLocaleString('en-US', { minimumFractionDigits: 2 }));
const amount = async (id, expected) => {
  const element = main().getByTestId(id);
  await expect(element).toBeVisible();
  await expect.poll(async () => Number((await element.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
};
const shot = async (file, scroll = 0) => {
  if (typeof scroll === 'number') await page.evaluate((position) => window.scrollTo(0, position), scroll);
  else await scroll.scrollIntoViewIfNeeded();
  await page.screenshot({ path: screenshots + '/' + file + '.png', animations: 'disabled' });
};
const report = (message) => console.log('PASS ' + message);

async function fresh() {
  if (page) await page.close();
  page = await browser.newPage({ viewport: { width: 1440, height: 1060 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.goto('http://127.0.0.1:4195');
  await expect(field('当前身份', page)).toHaveValue('owner');
}

async function party(name, code, type) {
  await nav('客户管理').click();
  await click('新建客户');
  await fill('客户名称', name);
  await fill('客户代码', code);
  await pick('客户类型', type);
  await save('保存');
}
async function approve(number) {
  await nav('工作台').click();
  const pending = row(number).filter({ has: page.getByRole('button', { name: '查看', exact: true }) });
  await click('查看', pending);
  await save('通过');
}
async function sale(customer, number, value, { draft = false, currency = 'CNY', rate = 1 } = {}) {
  await nav('销售管理').click();
  await click('新建销售订单');
  await pick('客户', customer);
  await fill('合同编号', number);
  await fill('合同金额', value);
  await pick('币种', currency);
  if (currency !== 'CNY') await fill('人民币汇率', rate);
  await fill('合同日期', '2026-06-01');
  await field('合同附件').setInputFiles(demoFile);
  await save(draft ? '保存草稿' : '提交审批');
  if (!draft) await approve(number);
}
async function purchase(saleNumber, supplier, number, value, draft = false) {
  await open('销售管理', saleNumber);
  await click('新增采购');
  await pick('供应商', supplier);
  await fill('采购合同编号', number);
  await fill('采购合同金额', value);
  await pick('币种', 'CNY');
  await fill('采购内容', '合成演示货物');
  await field('合同附件').setInputFiles(demoFile);
  await save(draft ? '保存草稿' : '提交审批');
  if (!draft) await approve(number);
}
async function confirmReceivable(number) {
  await open('结汇管理', number);
  await click('确认结汇');
  await save('确认结汇');
}
async function fromOrder(saleNumber, ref) {
  await open('销售管理', saleNumber);
  await click('生成结汇');
  await fill('结汇编号', ref);
  await save('保存草稿');
  await confirmReceivable(ref);
}
async function fromShipment(saleNumber, shipNumber, ref) {
  await open('销售管理', saleNumber);
  await click('新增出运');
  await fill('出运编号', shipNumber);
  await fill('出运金额', 95000);
  await pick('币种', 'CNY');
  await fill('交付概述', '合成出运 95,000 元');
  await save('保存');
  await open('出运管理', shipNumber);
  await click('生成结汇');
  await fill('结汇编号', ref);
  await click('添加调整', dialog());
  await fill('调整金额', 3000);
  await fill('调整原因', '模拟客户承担额外费用');
  await save('保存草稿');
  await confirmReceivable(ref);
}
async function registerReceipt(customer, ref, value, date, { currency = 'CNY', rate = 1, checkError = false } = {}) {
  await nav('收款管理').click();
  await click('登记收款');
  await pick('客户', customer);
  await fill('到账金额', value);
  await fill('实际到账日期', date);
  await pick('币种', currency);
  if (currency !== 'CNY') await fill('人民币汇率', rate);
  if (checkError) {
    await click('保存收款', dialog());
    await expect(dialog().getByRole('alert')).toHaveText('请填写水单编号。');
    await expect(field('水单编号')).toBeFocused();
    await expect(field('到账金额')).toHaveValue(String(value));
  }
  await fill('水单编号', ref);
  await field('水单附件').setInputFiles(demoFile);
  await save('保存收款');
}
async function allocate(ref, saleNumber, value) {
  await open('收款管理', ref);
  await click('分配订单');
  await pick('销售订单', saleNumber);
  await fill('分配金额', value);
  await save('确认分配');
}
async function collect(invoice, entries) {
  await open('结汇管理', invoice);
  await click('核对归集');
  for (const [ref, value] of entries) {
    const sourceRow = row(ref, dialog());
    const selected = sourceRow.getByRole('checkbox', { name: '选择该款项' });
    await expect(selected).not.toBeChecked();
    await selected.check();
    await fill('归集金额', value, sourceRow);
  }
  await save('确认归集');
}
async function reverse(ref, action, reason) {
  await click(action, row(ref));
  await fill('撤销原因', reason);
  await save('确认撤销');
}
async function company(received, paid, tax = 0, balance = received + tax - paid) {
  await nav('财务看板').click();
  await amount('cash-receipts', received);
  await amount('cash-payments', paid);
  await amount('cash-tax-refunds', tax);
  await amount('cash-balance', balance);
}
async function approveGoodsPayment(purchaseNumber, applicationNumber, value) {
  await open('采购管理', purchaseNumber);
  await click('申请付款');
  await fill('付款申请编号', applicationNumber);
  await fill('付款用途', '模拟付采购货款');
  await fill('申请金额', value);
  await save('提交审批');
  await approve(applicationNumber);
}
async function pay(application, ref, value, date) {
  await nav('工作台').click();
  await click('登记实付', row(application).filter({ has: page.getByRole('button', { name: '登记实付', exact: true }) }));
  await fill('实付金额', value);
  await fill('实际付款日期', date);
  await fill('付款流水号', ref);
  await save('确认实付');
}
async function directPayment(order, partyName, application, ref, value, purpose, date) {
  await nav('付款管理').click();
  await click('新建付款申请');
  await pick('收款方', partyName);
  await fill('付款申请编号', application);
  await pick('币种', 'CNY');
  await fill('付款用途', purpose);
  await pick('付款性质', '直接费用');
  await pick('关联销售订单', order);
  await fill('申请金额', value);
  await save('提交审批');
  await approve(application);
  await pay(application, ref, value, date);
}
async function startSettlement(order) {
  await nav('出口结算').click();
  await click('发起结算');
  await pick('销售订单', order);
  await save('提取数据');
}
async function saveSettlement(number, date) {
  await click('保存结算');
  await fill('结算编号', number);
  await fill('结算日期', date);
  await save('保存结算');
}

try {
  await fresh();
  const customerBC = '跨订单演示客户';
  const b = 'DEMO-BC-B';
  const c = 'DEMO-BC-C';
  const invB = 'DEMO-BC-INV-B';
  const invC = 'DEMO-BC-INV-C';
  const waterBC = 'DEMO-BC-RECEIPT';
  await party(customerBC, 'DEMO-CUST-BC', '客户');
  await sale(customerBC, b, 30000);
  await sale(customerBC, c, 50000);
  await fromOrder(b, invB);
  await registerReceipt(customerBC, waterBC, 100000, '2026-06-01', { checkError: true });
  await allocate(waterBC, b, 30000);
  await allocate(waterBC, c, 50000);
  await amount('receipt-unallocated-amount', 20000);
  await collect(invB, [[waterBC, 30000]]);
  await fromOrder(c, invC);
  await collect(invC, [[waterBC, 50000]]);
  await open('收款管理', waterBC);
  await expect(button('撤销订单分配', row(c))).toBeDisabled();
  await expect(row(c)).toContainText('请先撤销正式归集');
  await shot('01-bc-before-reversal');
  await open('结汇管理', invC);
  await reverse(waterBC, '撤销归集', '模拟修正正式归属，资金未退回');
  await amount('cash-formal-receipts', 0);
  await open('收款管理', waterBC);
  await amount('receipt-unallocated-amount', 20000);
  await expect(button('撤销订单分配', row(c))).toBeEnabled();
  await shot('02-bc-after-formal-reversal');
  await reverse(c, '撤销订单分配', '模拟改正订单分配，保留原始到账');
  await amount('receipt-unallocated-amount', 70000);
  await shot('03-bc-after-order-reversal');
  await company(100000, 0);
  report('B/C 先填金额时必填定位到水单号并保留输入，分配及正式归集后两次撤销，水单未分配 20,000 → 20,000 → 70,000，公司客户实收始终 100,000');

  await fresh();
  const lateCustomer = '补录场景演示客户';
  const lateSupplier = '补录场景演示供应商';
  const latePay = 'DEMO-LATE-PAYMENT';
  const lateSale = 'DEMO-LATE-SALE';
  const lateContract = 'DEMO-LATE-PROCUREMENT';
  const lateApplication = 'DEMO-LATE-APPLICATION';
  const lateInvoice = 'DEMO-LATE-RECEIVABLE';
  await party(lateSupplier, 'DEMO-SUP-LATE', '供应商');
  await nav('付款管理').click();
  await click('补录实际付款');
  await fill('付款流水号', latePay);
  await pick('收款方', lateSupplier);
  await fill('实付金额', 5000);
  await fill('实际付款日期', '2026-05-20');
  await fill('补录说明', '合成历史实付，待补订单、采购及申请');
  await save('保存实付');
  const lateUrl = page.url();
  await amount('cash-unassigned-payments', 5000);
  await shot('04-exceptional-before-link');
  await company(0, 5000);
  await party(lateCustomer, 'DEMO-CUST-LATE', '客户');
  await sale(lateCustomer, lateSale, 8000, { draft: true });
  await purchase(lateSale, lateSupplier, lateContract, 5000, true);
  await open('付款管理', latePay);
  await click('补充关联');
  await pick('付款性质', '货款');
  await pick('销售订单', lateSale);
  await pick('采购合同', lateContract);
  await fill('分配金额', 5000);
  await fill('关联说明', '核实合成采购合同，沿用原实付');
  await save('保存关联');
  await expect(row(lateContract)).toContainText('草稿');
  await amount('cash-unassigned-payments', 0);
  await open('销售管理', lateSale);
  await click('编辑订单');
  await save('提交审批');
  await approve(lateSale);
  await open('采购管理', lateContract);
  await click('编辑采购');
  await save('提交审批');
  await approve(lateContract);
  await approveGoodsPayment(lateContract, lateApplication, 5000);
  await open('付款管理', latePay);
  await click('补充手续', row(lateContract));
  const appOption = await field('付款申请明细').locator('option').filter({ hasText: lateApplication }).getAttribute('value');
  assert.ok(appOption);
  await field('付款申请明细').selectOption(appOption);
  await fill('关联说明', '后补已批准申请，核销同一笔实际付款');
  await save('保存关联');
  await expect(link(lateApplication)).toBeVisible();
  assert.equal(page.url(), lateUrl);
  await expect(main()).toContainText('2026-05-20');
  await shot('05-exceptional-after-link');
  await link(lateApplication).click();
  await expect(button('登记实付')).toHaveCount(0);
  await expect(main().getByRole('definition').filter({ hasText: numberPattern(5000) }).first()).toBeVisible();
  await fromOrder(lateSale, lateInvoice);
  await collect(lateInvoice, [[latePay, 5000]]);
  await amount('cash-formal-payments', 5000);
  await company(0, 5000);
  report('补录 5,000 后合同仍是草稿，显式审批后补申请、归集，原流水 URL 和 2026-05-20 未改，付款申请额度已占用，公司支出仍 5,000');

  await fresh();
  const customer = '结算场景演示客户';
  const supplier = '结算场景演示供应商';
  const forwarder = '结算场景演示货代';
  const order = 'DEMO-SETTLEMENT-ORDER';
  const invoice = 'DEMO-SETTLEMENT-RECEIVABLE';
  const v1 = 'DEMO-STATEMENT-V1';
  const v2 = 'DEMO-STATEMENT-V2';
  const first = 'DEMO-PREPAY-30000';
  const last = 'DEMO-RECEIPT-68000';
  const goods50 = 'DEMO-GOODS-50000';
  const goods10 = 'DEMO-GOODS-10000';
  const freight = 'DEMO-FREIGHT-8000';
  const after1 = 'DEMO-AFTERSALES-1000';
  const after2 = 'DEMO-AFTERSALES-2000';
  await party(customer, 'DEMO-CUST-A', '客户');
  await party(supplier, 'DEMO-SUP-A', '供应商');
  await party(forwarder, 'DEMO-FWD-A', '货代');
  await sale(customer, order, 100000);
  await purchase(order, supplier, 'DEMO-PROCUREMENT-50000', 50000);
  await purchase(order, supplier, 'DEMO-PROCUREMENT-10000', 10000);
  await fromShipment(order, 'DEMO-SHIPMENT-95000', invoice);
  await registerReceipt(customer, first, 30000, '2026-06-03');
  await allocate(first, order, 30000);
  await registerReceipt(customer, last, 68000, '2026-07-03');
  await allocate(last, order, 68000);
  await approveGoodsPayment('DEMO-PROCUREMENT-50000', 'DEMO-APPLICATION-50000', 50000);
  await pay('DEMO-APPLICATION-50000', goods50, 50000, '2026-07-04');
  await approveGoodsPayment('DEMO-PROCUREMENT-10000', 'DEMO-APPLICATION-10000', 10000);
  await pay('DEMO-APPLICATION-10000', goods10, 10000, '2026-07-05');
  await directPayment(order, forwarder, 'DEMO-APP-FREIGHT', freight, 8000, '合成物流直接费用', '2026-06-08');
  await directPayment(order, supplier, 'DEMO-APP-AFTER-1', after1, 1000, '合成已付售后费用', '2026-06-09');
  await collect(invoice, [[first, 30000], [last, 68000], [goods50, 50000], [goods10, 10000], [freight, 8000], [after1, 1000]]);
  await startSettlement(order);
  await amount('settlement-theoretical-refund', 6902.65);
  await amount('settlement-preview-result', 29000);
  await click('登记实际退税');
  await fill('退税流水号', 'DEMO-TAX-6000');
  await fill('到账金额', 6000);
  await fill('实际到账日期', '2026-08-01');
  await save('保存退税');
  await expect(main().getByText(/请重新提取/)).toBeVisible();
  await expect(button('保存结算')).toBeDisabled();
  await click('重新提取');
  await amount('settlement-preview-result', 35000);
  await saveSettlement(v1, '2026-08-02');
  await amount('settlement-saved-result', 35000);
  await directPayment(order, supplier, 'DEMO-APP-AFTER-2', after2, 2000, '合成后续已付售后费用', '2026-08-12');
  await collect(invoice, [[after2, 2000]]);
  await company(98000, 71000, 6000, 33000);
  await open('出口结算', v1);
  await expect(main().getByText('待更新', { exact: true }).first()).toBeVisible();
  await amount('settlement-saved-result', 35000);
  await shot('06-settlement-v1-stale');
  await click('重新提取');
  await amount('settlement-preview-result', 33000);
  await saveSettlement(v2, '2026-08-15');
  await amount('settlement-saved-result', 33000);
  await shot('07-settlement-v2');
  await expect(row(v1)).toContainText(numberPattern(35000));
  await expect(row(v2)).toContainText(numberPattern(33000));
  await shot('08-settlement-history', row(v1));
  await link(v1).click();
  await amount('settlement-saved-result', 35000);
  report('结算 A 实际退税独立登记并阻止旧提取保存，理论退税 6,902.65，旧版 35,000 待更新，新版 33,000，两个版本可追溯');

  await company(98000, 71000, 6000, 33000);
  await fill('资金起始日期', '2026-07-01', main());
  await fill('资金截止日期', '2026-07-31', main());
  await amount('cash-receipts', 68000);
  await amount('cash-payments', 60000);
  await amount('cash-tax-refunds', 0);
  await amount('cash-balance', 8000);
  await shot('09-july-date-filter');
  await main().getByRole('button', { name: /^查看客户实收明细/ }).click();
  await expect(main().getByRole('region', { name: '期间资金明细' })).toBeFocused();
  await expect(row(last)).toBeVisible();
  await expect(row(first)).toHaveCount(0);
  await shot('10-july-fund-drill', main().getByRole('region', { name: '期间资金明细' }));
  await link(last).click();
  await expect(main()).toContainText('2026-07-03');
  await expect(main().getByRole('button', { name: demoFile.name })).toBeVisible();
  await open('销售管理', order);
  await amount('cash-receipts', 98000);
  await nav('财务看板').click();
  await click('清除筛选');
  await amount('cash-receipts', 98000);
  await amount('cash-tax-refunds', 6000);
  report('公司资金 7 月筛选实收 68,000、付款 60,000、净收支 8,000，点击金额找到原水单及凭证，订单保留全周期 98,000，清除恢复全部日期');

  await fresh();
  const fxCustomer = '外币场景演示客户';
  const fxOrder = 'DEMO-FX-SALE';
  const fxInvoice = 'DEMO-FX-RECEIVABLE';
  const fx1 = 'DEMO-FX-RECEIPT-1';
  const fx2 = 'DEMO-FX-RECEIPT-2';
  await party(fxCustomer, 'DEMO-FX-CUST', '客户');
  await sale(fxCustomer, fxOrder, 10000, { currency: 'USD', rate: 6.7 });
  await fromOrder(fxOrder, fxInvoice);
  await registerReceipt(fxCustomer, fx1, 3000, '2026-07-04', { currency: 'USD', rate: 6.75 });
  await allocate(fx1, fxOrder, 3000);
  await collect(fxInvoice, [[fx1, 3000]]);
  await expect(main().locator('.metric').filter({ hasText: '原币未收' }).getByRole('strong').filter({ hasText: /US\$7,000\.00|\$7,000\.00/ })).toBeVisible();
  await registerReceipt(fxCustomer, fx2, 7000, '2026-07-05', { currency: 'USD', rate: 6.85 });
  await allocate(fx2, fxOrder, 7000);
  await collect(fxInvoice, [[fx2, 7000]]);
  await amount('cash-formal-receipts', 68200);
  await expect(main().locator('.metric').filter({ hasText: '原币未收' }).getByRole('strong').filter({ hasText: /US\$0\.00|^\$0\.00$/ })).toBeVisible();
  await expect(main().getByText(numberPattern(1200))).toBeVisible();
  await shot('11-fx-original-balance');
  await link(fx2).click();
  await expect(main().getByText('6.85', { exact: true })).toBeVisible();
  report('FX 收款保留 6.75 / 6.85，USD 原币未收 7,000 → 0，历史实收折合 68,200，兑换折算差异 1,200，点击归集可打开历史水单');

  const excess = 'DEMO-FX-UNFORMAL';
  await registerReceipt(fxCustomer, excess, 20, '2026-07-06', { currency: 'USD', rate: 7 });
  await allocate(excess, fxOrder, 20);
  await startSettlement(fxOrder);
  await amount('settlement-preview-result', 68200);
  const included = row(excess).filter({ has: page.getByRole('checkbox', { name: '纳入本次结算' }) });
  await included.getByRole('checkbox').check();
  await fill('纳入金额', 10, included);
  await fill('纳入依据', '核实 10 美元，作为阶段性结果纳入', included);
  await click('添加核算调整');
  await fill('调整金额', '-20', main());
  await fill('调整原因', '合成独立核算调整', main());
  await field('调整依据附件', main()).setInputFiles(demoFile);
  await click('更新预览');
  await amount('settlement-preview-result', 68250);
  await saveSettlement('DEMO-FX-WITH-ADJUSTMENT', '2026-07-10');
  await amount('settlement-saved-result', 68250);
  await expect(button(demoFile.name)).toBeVisible();
  await click('重新提取');
  await amount('settlement-preview-result', 68200);
  await company(68340, 0);
  report('显式纳入未归集 10 USD 加 70 CNY、独立调整 −20 得 68,250，保存依据附件，重提恢复 68,200，公司真实到账仍 68,340');
  assert.deepEqual(browserErrors, []);
  report('浏览器无未捕获异常，所有数据均由界面录入');
} finally {
  await browser.close();
}
