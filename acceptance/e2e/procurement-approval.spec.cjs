const { test, expect } = require('@playwright/test');

// D3.1 independent user-task acceptance. All records are synthetic and entered through the UI.
// New semantic contracts (layout, CSS, and implementation remain unconstrained):
// - purchase-upstream-status: visible current sales approval status in purchase form/review/detail.
// - An unapproved source disables ordinary "通过" and explains "关联销售订单尚未通过审批".
// - Owner exception actions: "提前采购", field "提前采购原因", then "确认提前采购".
// - Blank/whitespace reasons produce a visible alert containing "请填写提前采购原因".
// - purchase-approval-exception: visible reason, approver, confirmation date/time,
//   and sales status at approval. Ordinary approval has no visible exception record.
// Existing accessible labels must remain stable when adding visual required-field markers.

const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const setRole = (page, name) => field(page, '当前身份').selectOption({ label: name });
const contract = {
  name: 'synthetic-d31-contract.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('D3.1 synthetic demonstration contract; no real company data.'),
};
const customerName = 'D3.1模拟客户';
const supplierName = 'D3.1模拟供应商';

async function createParty(page, name, code, type) {
  await nav(page, '客户管理').click();
  await button(page, '新建客户').click();
  const form = page.getByRole('dialog');
  await field(form, '客户名称').fill(name);
  await field(form, '客户代码').fill(code);
  await field(form, '客户类型').selectOption({ label: type });
  await button(form, '保存').click();
  await expect(form).toBeHidden();
}

async function createSale(page, number, status = 'pending') {
  await nav(page, '销售管理').click();
  await button(page, '新建销售订单').click();
  const form = page.getByRole('dialog');
  await field(form, '客户').selectOption({ label: customerName });
  await field(form, '合同编号').fill(number);
  await field(form, '合同金额').fill('10000');
  await field(form, '币种').selectOption({ label: 'CNY' });
  await field(form, '合同附件').setInputFiles(contract);
  await button(form, status === 'draft' ? '保存草稿' : '提交审批').click();
  await expect(page.getByTestId('sales-row-' + number)).toContainText(status === 'draft' ? '草稿' : '待审批');
}

async function openSale(page, number) {
  await nav(page, '销售管理').click();
  await page.getByTestId('sales-row-' + number).getByRole('link', { name: number, exact: true }).click();
  await expect(page.getByRole('heading', { name: '订单详情', exact: true })).toBeVisible();
}

async function purchaseFromSale(page, saleNumber, purchaseNumber, submit = true) {
  await openSale(page, saleNumber);
  await button(page, '新增采购').click();
  const form = page.getByRole('dialog');
  await expect(form).toContainText(saleNumber);
  await field(form, '供应商').selectOption({ label: supplierName });
  await field(form, '采购合同编号').fill(purchaseNumber);
  await field(form, '采购合同金额').fill('2000');
  await field(form, '币种').selectOption({ label: 'CNY' });
  await field(form, '采购内容').fill('模拟订单配套采购');
  await field(form, '合同附件').setInputFiles(contract);
  await button(form, submit ? '提交审批' : '保存草稿').click();
  await expect(form).toBeHidden();
}

async function openPurchase(page, number) {
  await nav(page, '采购管理').click();
  const row = page.getByTestId('purchase-row-' + number);
  await expect(row).toBeVisible();
  await row.getByRole('link', { name: number, exact: true }).click();
  await expect(page.getByRole('heading', { name: '采购详情', exact: true })).toBeVisible();
}

async function openReview(page, number) {
  await nav(page, '工作台').click();
  const row = page.getByTestId('approval-row-' + number);
  await expect(row).toBeVisible();
  await button(row, '查看').click();
  const review = page.getByRole('dialog');
  await expect(review).toBeVisible();
  return review;
}

async function expectUpstream(scope, status) {
  const upstream = scope.getByTestId('purchase-upstream-status');
  await expect(upstream).toBeVisible();
  await expect(upstream).toContainText(status);
  if (status === '通过') await expect(upstream).not.toContainText(/草稿|待审批|驳回|未通过/);
}

async function expectNoActualFunds(page) {
  await nav(page, '财务看板').click();
  for (const id of ['actual-receipts', 'actual-payments']) {
    const metric = page.getByTestId(id);
    await expect(metric).toBeVisible();
    await expect.poll(async () => Number((await metric.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(0);
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await setRole(page, '老板');
  if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '重置演示').click();
  await setRole(page, '员工A');
  await createParty(page, customerName, 'D31-CUSTOMER', '客户');
  await createParty(page, supplierName, 'D31-SUPPLIER', '供应商');
});

test('D3.1: employee prepares a purchase draft while the sales order is still a draft', async ({ page }) => {
  const saleNumber = 'DEMO-D31-S-DRAFT';
  const purchaseNumber = 'DEMO-D31-P-DRAFT';
  await createSale(page, saleNumber, 'draft');
  await openSale(page, saleNumber);
  await button(page, '新增采购').click();
  const form = page.getByRole('dialog');
  await expectUpstream(form, '草稿');
  await expect(button(form, '提前采购')).toHaveCount(0);
  await field(form, '供应商').selectOption({ label: supplierName });
  await field(form, '采购合同编号').fill(purchaseNumber);
  await field(form, '采购合同金额').fill('2000');
  await field(form, '币种').selectOption({ label: 'CNY' });
  await field(form, '采购内容').fill('先准备合同，尚未确认采购');
  await field(form, '合同附件').setInputFiles(contract);
  await button(form, '保存草稿').click();
  await expect(form).toBeHidden();

  await nav(page, '采购管理').click();
  await expect(page.getByTestId('purchase-row-' + purchaseNumber)).toContainText('草稿');
  await openPurchase(page, purchaseNumber);
  await expectUpstream(page.getByRole('main'), '草稿');
  await expect(button(page, '申请付款')).toHaveCount(0);
  await expect(button(page, '提前采购')).toHaveCount(0);
  await expect(page.getByTestId('purchase-approval-exception')).toBeHidden();

  await setRole(page, '老板');
  await nav(page, '工作台').click();
  await expect(page.getByTestId('approval-row-' + purchaseNumber)).toHaveCount(0);
  await expectNoActualFunds(page);
});

test('D3.1: owner waits for sales approval before ordinary purchase approval', async ({ page }) => {
  const saleNumber = 'DEMO-D31-S-WAIT';
  const purchaseNumber = 'DEMO-D31-P-WAIT';
  await createSale(page, saleNumber);
  await purchaseFromSale(page, saleNumber, purchaseNumber);
  await setRole(page, '老板');

  let review = await openReview(page, purchaseNumber);
  await expectUpstream(review, '待审批');
  await expect(review.getByText('关联销售订单尚未通过审批', { exact: false })).toBeVisible();
  await expect(button(review, '通过')).toBeDisabled();
  await button(review, '取消').click();
  await expect(page.getByTestId('approval-row-' + purchaseNumber)).toBeVisible();
  await nav(page, '采购管理').click();
  await expect(page.getByTestId('purchase-row-' + purchaseNumber)).toContainText('待审批');
  await expectNoActualFunds(page);

  // The same purchase can proceed normally after its source sales order is approved.
  review = await openReview(page, saleNumber);
  await button(review, '通过').click();
  review = await openReview(page, purchaseNumber);
  await expectUpstream(review, '通过');
  await expect(button(review, '通过')).toBeEnabled();
  await button(review, '通过').click();
  await expect(page.getByTestId('approval-row-' + purchaseNumber)).toHaveCount(0);
  await nav(page, '采购管理').click();
  await expect(page.getByTestId('purchase-row-' + purchaseNumber)).toContainText('通过');
  await openPurchase(page, purchaseNumber);
  await expect(page.getByTestId('purchase-approval-exception')).toBeHidden();
  await expectNoActualFunds(page);
});

test('D3.1: owner explicitly confirms early procurement with a traceable reason and no funds movement', async ({ page }) => {
  const saleNumber = 'DEMO-D31-S-EARLY';
  const purchaseNumber = 'DEMO-D31-P-EARLY';
  const reason = '模拟长交期采购：销售仍待审批，老板同意先锁定本次供货。';
  await createSale(page, saleNumber);
  await purchaseFromSale(page, saleNumber, purchaseNumber);
  await openPurchase(page, purchaseNumber);
  await expect(button(page, '提前采购')).toHaveCount(0);
  await setRole(page, '老板');

  const review = await openReview(page, purchaseNumber);
  await expectUpstream(review, '待审批');
  await button(review, '提前采购').click();
  const exceptionForm = page.getByRole('dialog');
  await field(exceptionForm, '提前采购原因').fill('   ');
  await button(exceptionForm, '确认提前采购').click();
  await expect(exceptionForm).toBeVisible();
  await expect(exceptionForm.getByRole('alert').filter({ hasText: '请填写提前采购原因' })).toBeVisible();
  await expect(field(exceptionForm, '提前采购原因')).toBeEditable();

  await field(exceptionForm, '提前采购原因').fill(reason);
  await button(exceptionForm, '确认提前采购').click();
  await expect(exceptionForm).toBeHidden();
  await expect(page.getByTestId('approval-row-' + purchaseNumber)).toHaveCount(0);
  await nav(page, '采购管理').click();
  await expect(page.getByTestId('purchase-row-' + purchaseNumber)).toContainText('通过');

  async function expectExceptionRecord() {
    await openPurchase(page, purchaseNumber);
    await expectUpstream(page.getByRole('main'), '待审批');
    const record = page.getByTestId('purchase-approval-exception');
    await expect(record).toBeVisible();
    await expect(record).toContainText(reason);
    await expect(record).toContainText('老板');
    await expect(record).toContainText('待审批');
    // Readable confirmation date/time, without tying presentation to a timezone or DOM tag.
    await expect(record).toContainText(/确认时间[\s\S]*\d{4}[年/.-]\d{1,2}[月/.-]\d{1,2}日?[\s\S]*\d{1,2}:\d{2}/);
  }

  await expectExceptionRecord();
  await nav(page, '销售管理').click();
  await expect(page.getByTestId('sales-row-' + saleNumber)).toContainText('待审批');
  await expectNoActualFunds(page);
  // Reopening the record proves this is retained business history, not a transient success toast.
  await expectExceptionRecord();
});
