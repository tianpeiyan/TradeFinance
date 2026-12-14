const { test, expect } = require('@playwright/test');

// D4-D5 independent user journeys. Synthetic records are created through the UI;
// no window/session injection, product calculator, or shared test data is used.
// Existing navigation and all D1-D3.1 accessible labels remain compatible.
//
// NEW USER-VISIBLE CONTRACT (layout and CSS are not prescribed):
// - 收款管理: 登记收款 -> 收款单号 / 客户 / 收款金额 / 收款日期 /
//   币种 / 人民币汇率 -> 保存收款. Water-slip numbers are links to 收款详情.
// - 收款单详情: 关联订单 -> 销售订单 / 分配金额 -> 确认分配.
//   Allocation rows show the sales number and 撤销订单分配. While downstream
//   formal collection exists, this action is disabled and the row explains
//   "请先撤销核销". No automatic formal collection occurs on order allocation.
// - 结汇单详情: 核销收款 / 关联结汇单 -> candidate rows show the water-slip number or actual
//   payment reference, checkbox 选择该款项, and 核销金额 / 关联金额 -> 确认核销 / 确认关联.
//   Collected rows retain the source reference and action 撤销核销 / 撤销关联.
// - Both reversal dialogs: 撤销原因 -> 确认撤销. Reversal changes attribution only.
// - 付款管理: 登记付款 -> 付款单号 / 收款方 / 付款金额 /
//   付款日期 / 币种 / 人民币汇率 / 补录说明 -> 保存付款.
//   The reference is a link to 付款单详情; unlinked facts show 未分配金额 and 补充关联.
// - 付款单详情: 补充关联 -> 付款类型 / 销售订单 / 采购合同 (for goods) /
//   分配金额 / 关联说明 -> 保存关联. Existing draft purchases may be linked to facts without
//   manufacturing approvals; original payment date and cash are preserved.
// - 出口结算: 发起结算 -> 销售订单 -> 提取数据. The review exposes editable
//   退税除数 / 退税乘数 (defaults 1.13 / 0.13), and 重新提取.
// - 登记实际退税 -> 退税单号 / 收款金额 / 收款日期 -> 保存退税.
//   Saving the actual refund visibly prompts "请重新提取"; it is a separate cash
//   event, not a side effect of saving a settlement.
// - 保存结算 opens a dialog with 结算单号 / 结算日期 and 保存结算.
//   Saved settlement numbers link to their immutable results; earlier numbers
//   remain accessible from the latest result's history. A stale result shows 待更新.
//
// NEW data-testid VALUES ARE FOR VISIBLE NUMERIC AMOUNTS ONLY:
// - cash-receipts, cash-payments, cash-tax-refunds, cash-balance:
//   company dashboard/order summaries, CNY customer receipts, actual payment
//   principal, actual tax refunds, and current net cash respectively.
// - cash-formal-receipts, cash-formal-payments: receivable detail, CNY effective
//   formally collected receipts/payments (not added to the original cash again).
// - cash-unassigned-payments: actual-payment detail, CNY not yet linked to an order.
// - receipt-unallocated-amount: receipt detail, remaining original-currency amount.
// - receipt-uncollected-amount: order detail, CNY receipts allocated to the order
//   but not yet formally collected. These journeys use CNY only.
// - settlement-theoretical-refund, settlement-preview-result: current extraction,
//   CNY theoretical refund and proposed saved result.
// - settlement-saved-result: displayed saved version's CNY result.
// All metric elements contain the amount (currency symbols/commas are permitted).
// The financial dashboard initially includes all cash dates, including these June
// fixtures when the current date is in December. Date filtering is an explicit user action.
// Existing actual-receipts / actual-payments ids must remain compatible with old tests.

test.setTimeout(120_000);

const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const syntheticContract = {
  name: 'synthetic-d45-contract.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Synthetic D4-D5 acceptance document; no real business data.'),
};

async function amount(scope, id, expected) {
  const value = scope.getByTestId(id);
  await expect(value).toBeVisible();
  await expect.poll(async () => Number((await value.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
}

async function openRecord(page, module, number) {
  await nav(page, module).click();
  await main(page).getByRole('link', { name: number, exact: true }).click();
}

function actionRow(page, number, action, scope = main(page)) {
  return scope.getByRole('row').filter({ hasText: number }).filter({
    has: page.getByRole('button', { name: action, exact: true }),
  });
}

async function companyCash(page, receipts, payments, refunds, balance) {
  await nav(page, '财务看板').click();
  await amount(main(page), 'cash-receipts', receipts);
  await amount(main(page), 'cash-payments', payments);
  if (refunds !== undefined) await amount(main(page), 'cash-tax-refunds', refunds);
  if (balance !== undefined) await amount(main(page), 'cash-balance', balance);
}

async function party(page, name, code, type) {
  await nav(page, '客户管理').click();
  await button(page, '新建往来单位').click();
  const form = modal(page);
  await field(form, '单位名称').fill(name);
  await field(form, '单位代码').fill(code);
  await field(form, '往来类型').selectOption({ label: type });
  await button(form, '保存').click();
  await expect(form).toBeHidden();
}

async function approve(page, number) {
  await nav(page, '工作台').click();
  const row = actionRow(page, number, '查看');
  await button(row, '查看').click();
  await button(modal(page), '通过').click();
  await expect(modal(page)).toBeHidden();
}

async function sale(page, customer, number, value, { draft = false } = {}) {
  await nav(page, '销售管理').click();
  await button(page, '新建销售订单').click();
  const form = modal(page);
  await field(form, '客户').selectOption({ label: customer });
  await field(form, '订单号').fill(number);
  await field(form, '合同金额').fill(String(value));
  await field(form, '币种').selectOption({ label: 'CNY' });
  await field(form, '合同附件').setInputFiles(syntheticContract);
  await button(form, draft ? '保存草稿' : '提交审批').click();
  await expect(form).toBeHidden();
  if (!draft) await approve(page, number);
}

async function purchase(page, saleNumber, supplier, number, value, { draft = false } = {}) {
  await openRecord(page, '销售管理', saleNumber);
  await button(page, '新增采购').click();
  const form = modal(page);
  await field(form, '供应商').selectOption({ label: supplier });
  await field(form, '采购合同号').fill(number);
  await field(form, '合同金额').fill(String(value));
  await field(form, '币种').selectOption({ label: 'CNY' });
  await field(form, '采购内容').fill('模拟订单配套货物');
  await field(form, '合同附件').setInputFiles(syntheticContract);
  await button(form, draft ? '保存草稿' : '提交审批').click();
  await expect(form).toBeHidden();
  if (!draft) await approve(page, number);
}

async function confirmReceivable(page, number) {
  await openRecord(page, '结汇管理', number);
  await button(page, '确认应收').click();
  await button(modal(page), '确认应收').click();
  await expect(modal(page)).toBeHidden();
}

async function receivableFromSale(page, saleNumber, number) {
  await openRecord(page, '销售管理', saleNumber);
  await button(page, '生成结汇单').click();
  await field(modal(page), '结汇单号').fill(number);
  await button(modal(page), '保存草稿').click();
  await expect(modal(page)).toBeHidden();
  await confirmReceivable(page, number);
}

async function shipmentReceivable(page, saleNumber, shipmentNumber, receivableNumber) {
  await openRecord(page, '销售管理', saleNumber);
  await button(page, '新增出运').click();
  await field(modal(page), '出运单号').fill(shipmentNumber);
  await field(modal(page), '出运金额').fill('95000');
  await field(modal(page), '币种').selectOption({ label: 'CNY' });
  await field(modal(page), '交付概述').fill('模拟实际出运 95,000 元');
  await button(modal(page), '保存').click();
  await openRecord(page, '出运管理', shipmentNumber);
  await button(page, '生成结汇单').click();
  const form = modal(page);
  await field(form, '结汇单号').fill(receivableNumber);
  await button(form, '添加调整').click();
  await field(form, '调整金额').fill('3000');
  await field(form, '调整原因').fill('客户确认承担额外费用');
  await button(form, '保存草稿').click();
  await confirmReceivable(page, receivableNumber);
}

async function receipt(page, customer, number, value) {
  await nav(page, '收款管理').click();
  await button(page, '登记收款').click();
  const form = modal(page);
  await field(form, '收款单号').fill(number);
  await field(form, '客户').selectOption({ label: customer });
  await field(form, '收款金额').fill(String(value));
  await field(form, '收款日期').fill('2026-06-01');
  await field(form, '币种').selectOption({ label: 'CNY' });
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
}

async function allocateReceipt(page, receiptNumber, saleNumber, value) {
  await openRecord(page, '收款管理', receiptNumber);
  await button(page, '关联订单').click();
  const form = modal(page);
  await field(form, '销售订单').selectOption({ label: saleNumber });
  await field(form, '分配金额').fill(String(value));
  await button(form, '确认分配').click();
  await expect(form).toBeHidden();
}

async function collect(page, receivableNumber, sources, outgoing = false) {
  await openRecord(page, '结汇管理', receivableNumber);
  await button(page, outgoing ? '关联结汇单' : '核销收款').click();
  const form = modal(page);
  for (const [reference, value] of sources) {
    const row = form.getByRole('row').filter({ hasText: reference });
    await expect(row).toBeVisible();
    await row.getByRole('checkbox', { name: '选择该款项', exact: true }).check();
    await field(row, outgoing ? '关联金额' : '核销金额').fill(String(value));
  }
  await button(form, outgoing ? '确认关联' : '确认核销').click();
  await expect(form).toBeHidden();
}

async function reverse(page, row, action, reason) {
  await button(row, action).click();
  await field(modal(page), '撤销原因').fill(reason);
  await button(modal(page), '确认撤销').click();
  await expect(modal(page)).toBeHidden();
}

async function actualPayment(page, applicationNumber, reference, value, date = '2026-06-03') {
  await nav(page, '工作台').click();
  await button(actionRow(page, applicationNumber, '登记付款'), '登记付款').click();
  const form = modal(page);
  await field(form, '付款金额').fill(String(value));
  await field(form, '付款日期').fill(date);
  await form.getByText('银行信息与凭证', { exact: true }).click();
  await field(form, '银行流水号').fill(reference);
  await button(form, '保存付款').click();
  await expect(form).toBeHidden();
}

async function goodsPayment(page, purchaseNumber, applicationNumber, reference, value) {
  await openRecord(page, '采购管理', purchaseNumber);
  await button(page, '申请付款').click();
  await field(modal(page), '申请单号').fill(applicationNumber);
  await field(modal(page), '用途').fill('模拟采购货款');
  await field(modal(page), '申请金额').fill(String(value));
  await button(modal(page), '提交审批').click();
  await approve(page, applicationNumber);
  await actualPayment(page, applicationNumber, reference, value);
}

async function directPayment(page, saleNumber, payee, applicationNumber, reference, value, purpose, date) {
  await nav(page, '付款管理').click();
  await button(page, '新建付款申请').click();
  const form = modal(page);
  await field(form, '收款方').selectOption({ label: payee });
  await field(form, '申请单号').fill(applicationNumber);
  await field(form, '币种').selectOption({ label: 'CNY' });
  await field(form, '用途').fill(purpose);
  await field(form, '付款类型').selectOption({ label: '直接费用' });
  await field(form, '关联销售订单').selectOption({ label: saleNumber });
  await field(form, '申请金额').fill(String(value));
  await button(form, '提交审批').click();
  await approve(page, applicationNumber);
  await actualPayment(page, applicationNumber, reference, value, date);
}

async function saveSettlement(page, number, date) {
  await button(page, '保存结算').click();
  const form = modal(page);
  await field(form, '结算单号').fill(number);
  await field(form, '结算日期').fill(date);
  await button(form, '保存结算').click();
  await expect(form).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await field(page, '当前身份').selectOption({ label: '老板' });
  if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '重置演示').click();
});

test('D4: a receipt is split across two orders, formally collected, then reversed at each attribution layer without refunding cash', async ({ page }) => {
  const customer = 'D45跨订单模拟客户';
  const saleB = 'DEMO-D45-S-B';
  const saleC = 'DEMO-D45-S-C';
  const invoiceB = 'DEMO-D45-INV-B';
  const invoiceC = 'DEMO-D45-INV-C';
  const waterSlip = 'DEMO-D45-RECEIPT-BC';
  await party(page, customer, 'D45-C-BC', '客户');
  await sale(page, customer, saleB, 30000);
  await sale(page, customer, saleC, 50000);
  await receivableFromSale(page, saleB, invoiceB);
  await receipt(page, customer, waterSlip, 100000);
  await allocateReceipt(page, waterSlip, saleB, 30000);
  await allocateReceipt(page, waterSlip, saleC, 50000);
  await amount(main(page), 'receipt-unallocated-amount', 20000);
  await companyCash(page, 100000, 0);

  // The order can hold an advance receipt while its receivable does not yet exist.
  await openRecord(page, '销售管理', saleC);
  await amount(main(page), 'cash-receipts', 50000);
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
  await amount(main(page), 'receipt-uncollected-amount', 50000);
  await openRecord(page, '结汇管理', invoiceB);
  await amount(main(page), 'cash-formal-receipts', 0);
  await collect(page, invoiceB, [[waterSlip, 30000]]);
  await amount(main(page), 'cash-formal-receipts', 30000);
  await receivableFromSale(page, saleC, invoiceC);
  await amount(main(page), 'cash-formal-receipts', 0);
  await collect(page, invoiceC, [[waterSlip, 50000]]);
  await amount(main(page), 'cash-formal-receipts', 50000);
  await companyCash(page, 100000, 0);

  await openRecord(page, '收款管理', waterSlip);
  const allocationC = actionRow(page, saleC, '撤销订单分配');
  await expect(button(allocationC, '撤销订单分配')).toBeDisabled();
  await expect(allocationC).toContainText('请先撤销核销');
  await openRecord(page, '结汇管理', invoiceC);
  await reverse(page, actionRow(page, waterSlip, '撤销核销'), '撤销核销', '模拟修正正式归属，未发生退款');
  await amount(main(page), 'cash-formal-receipts', 0);
  await openRecord(page, '销售管理', saleC);
  await amount(main(page), 'cash-receipts', 50000);
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
  await amount(main(page), 'receipt-uncollected-amount', 50000);
  await openRecord(page, '收款管理', waterSlip);
  await amount(main(page), 'receipt-unallocated-amount', 20000);

  await reverse(page, actionRow(page, saleC, '撤销订单分配'), '撤销订单分配', '模拟改正订单分配，保留原始到账');
  await amount(main(page), 'receipt-unallocated-amount', 70000);
  await openRecord(page, '销售管理', saleC);
  await amount(main(page), 'cash-receipts', 0);
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
  await amount(main(page), 'receipt-uncollected-amount', 0);
  await companyCash(page, 100000, 0);
});

test('D4: an already-paid fact is recorded before paperwork, linked later and collected without creating another payment or approval', async ({ page }) => {
  const customer = 'D45补录模拟客户';
  const supplier = 'D45补录模拟供应商';
  const reference = 'DEMO-D45-HISTORICAL-PAYMENT';
  const saleNumber = 'DEMO-D45-S-LATE';
  const purchaseNumber = 'DEMO-D45-P-LATE';
  const invoiceNumber = 'DEMO-D45-INV-LATE';
  await party(page, supplier, 'D45-SUP-LATE', '供应商');
  await nav(page, '付款管理').click();
  await button(page, '登记付款').click();
  const fact = modal(page);
  await field(fact, '付款单号').fill(reference);
  await field(fact, '收款方').selectOption({ label: supplier });
  await field(fact, '付款金额').fill('5000');
  await field(fact, '付款日期').fill('2026-05-20');
  await field(fact, '币种').selectOption({ label: 'CNY' });
  await field(fact, '补录说明').fill('模拟系统外已付款，订单、合同和审批尚未录入。');
  await button(fact, '保存付款').click();
  await openRecord(page, '付款管理', reference);
  await expect(main(page)).toContainText('未分配金额');
  await expect(button(main(page), '补充关联')).toBeVisible();
  await expect(main(page)).toContainText(/2026[年/.-]0?5[月/.-]20日?/);
  await amount(main(page), 'cash-unassigned-payments', 5000);
  await companyCash(page, 0, 5000);

  await party(page, customer, 'D45-C-LATE', '客户');
  await sale(page, customer, saleNumber, 8000, { draft: true });
  await purchase(page, saleNumber, supplier, purchaseNumber, 5000, { draft: true });
  await openRecord(page, '付款管理', reference);
  await button(page, '补充关联').click();
  const association = modal(page);
  await field(association, '付款类型').selectOption({ label: '货款' });
  await field(association, '销售订单').selectOption({ label: saleNumber });
  await field(association, '采购合同').selectOption({ label: purchaseNumber });
  await field(association, '分配金额').fill('5000');
  await field(association, '关联说明').fill('核对模拟采购合同后补充归属，保留原付款日期和缺手续事实。');
  await button(association, '保存关联').click();
  await expect(association).toBeHidden();
  await amount(main(page), 'cash-unassigned-payments', 0);
  await expect(main(page)).toContainText(/2026[年/.-]0?5[月/.-]20日?/);
  await expect(main(page).getByRole('link', { name: purchaseNumber, exact: true })).toBeVisible();
  await nav(page, '销售管理').click();
  await expect(main(page).getByRole('row').filter({ hasText: saleNumber })).toContainText('草稿');
  await nav(page, '采购管理').click();
  await expect(main(page).getByRole('row').filter({ hasText: purchaseNumber })).toContainText('草稿');
  await companyCash(page, 0, 5000);

  // Finish the paperwork explicitly at the current time; linking did not invent it.
  await openRecord(page, '销售管理', saleNumber);
  await button(page, '编辑订单').click();
  await button(modal(page), '提交审批').click();
  await approve(page, saleNumber);
  await openRecord(page, '采购管理', purchaseNumber);
  await button(page, '编辑采购').click();
  await button(modal(page), '提交审批').click();
  await approve(page, purchaseNumber);
  await receivableFromSale(page, saleNumber, invoiceNumber);
  await amount(main(page), 'cash-formal-payments', 0);
  await collect(page, invoiceNumber, [[reference, 5000]], true);
  await amount(main(page), 'cash-formal-payments', 5000);
  await companyCash(page, 0, 5000);
  await openRecord(page, '结汇管理', invoiceNumber);
  await reverse(page, actionRow(page, reference, '撤销关联'), '撤销关联', '模拟付款归集纠错，资金未退回');
  await amount(main(page), 'cash-formal-payments', 0);
  await companyCash(page, 0, 5000);
});

test('D5: formal cash produces a 35000 saved result, a later paid expense makes it stale, and a new 33000 version preserves the original', async ({ page }) => {
  const customer = 'D45完整模拟客户';
  const supplier = 'D45完整模拟供应商';
  const forwarder = 'D45模拟货代';
  const saleNumber = 'DEMO-D45-S-A';
  const invoice = 'DEMO-D45-INV-A';
  const receipt30 = 'DEMO-D45-R-DEPOSIT';
  const receipt68 = 'DEMO-D45-R-BALANCE';
  const goods50 = 'DEMO-D45-BANK-GOODS50';
  const goods10 = 'DEMO-D45-BANK-GOODS10';
  const freight8 = 'DEMO-D45-BANK-FREIGHT8';
  const after1 = 'DEMO-D45-BANK-AFTER1';
  const after2 = 'DEMO-D45-BANK-AFTER2';
  const settlement1 = 'DEMO-D45-SETTLEMENT-V1';
  const settlement2 = 'DEMO-D45-SETTLEMENT-V2';
  await party(page, customer, 'D45-C-A', '客户');
  await party(page, supplier, 'D45-SUP-A', '供应商');
  await party(page, forwarder, 'D45-FWD-A', '货代');
  await sale(page, customer, saleNumber, 100000);
  await purchase(page, saleNumber, supplier, 'DEMO-D45-P-A50', 50000);
  await purchase(page, saleNumber, supplier, 'DEMO-D45-P-A10', 10000);
  await shipmentReceivable(page, saleNumber, 'DEMO-D45-SHIP-A', invoice);
  await receipt(page, customer, receipt30, 30000);
  await allocateReceipt(page, receipt30, saleNumber, 30000);
  await receipt(page, customer, receipt68, 68000);
  await allocateReceipt(page, receipt68, saleNumber, 68000);
  await goodsPayment(page, 'DEMO-D45-P-A50', 'DEMO-D45-APP-G50', goods50, 50000);
  await goodsPayment(page, 'DEMO-D45-P-A10', 'DEMO-D45-APP-G10', goods10, 10000);
  await directPayment(page, saleNumber, forwarder, 'DEMO-D45-APP-F8', freight8, 8000, '模拟已付运输费用');
  await directPayment(page, saleNumber, supplier, 'DEMO-D45-APP-A1', after1, 1000, '模拟已付售后费用');

  // Match the two receipts, then link all four payments without booking new cash.
  await collect(page, invoice, [
    [receipt30, 30000], [receipt68, 68000],
  ]);
  await collect(page, invoice, [
    [goods50, 50000],
    [goods10, 10000], [freight8, 8000], [after1, 1000],
  ], true);
  await amount(main(page), 'cash-formal-receipts', 98000);
  await amount(main(page), 'cash-formal-payments', 69000);
  await companyCash(page, 98000, 69000, 0, 29000);
  await nav(page, '出口结算').click();
  await button(page, '发起结算').click();
  await field(modal(page), '销售订单').selectOption({ label: saleNumber });
  await button(modal(page), '提取数据').click();
  await expect(modal(page)).toBeHidden();
  await expect(field(page, '退税除数')).toHaveValue('1.13');
  await expect(field(page, '退税乘数')).toHaveValue('0.13');
  await amount(main(page), 'settlement-theoretical-refund', 6902.65);
  await amount(main(page), 'settlement-preview-result', 29000);

  await button(page, '登记实际退税').click();
  await field(modal(page), '退税单号').fill('DEMO-D45-TAX-A');
  await field(modal(page), '收款金额').fill('6000');
  await field(modal(page), '收款日期').fill('2026-06-20');
  await button(modal(page), '保存退税').click();
  await expect(page.getByText(/请重新提取/).first()).toBeVisible();
  await button(page, '重新提取').click();
  await amount(main(page), 'settlement-preview-result', 35000);
  await amount(main(page), 'settlement-theoretical-refund', 6902.65);
  await saveSettlement(page, settlement1, '2026-06-20');
  await amount(main(page), 'settlement-saved-result', 35000);
  await companyCash(page, 98000, 69000, 6000, 35000);

  await directPayment(page, saleNumber, supplier, 'DEMO-D45-APP-A2', after2, 2000, '模拟后续已付售后费用', '2026-06-25');
  await collect(page, invoice, [[after2, 2000]], true);
  await amount(main(page), 'cash-formal-payments', 71000);
  await companyCash(page, 98000, 71000, 6000, 33000);
  await openRecord(page, '出口结算', settlement1);
  await amount(main(page), 'settlement-saved-result', 35000);
  await expect(main(page)).toContainText('待更新');
  await button(page, '重新提取').click();
  await amount(main(page), 'settlement-preview-result', 33000);
  await amount(main(page), 'settlement-theoretical-refund', 6902.65);
  await saveSettlement(page, settlement2, '2026-06-25');
  await amount(main(page), 'settlement-saved-result', 33000);
  await page.getByRole('tab', { name: '历史版本', exact: true }).click();
  await main(page).getByRole('link', { name: settlement1, exact: true }).click();
  await amount(main(page), 'settlement-saved-result', 35000);
  await companyCash(page, 98000, 71000, 6000, 33000);
});
