const { test, expect } = require('@playwright/test');

test.use({ trace: 'on', viewport: { width: 1440, height: 900 } });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const selected = (select) => select.locator('option:checked');
const choose = async (select, number) => select.selectOption(await select.getByRole('option').filter({ hasText: number }).getAttribute('value'));
const customer = '合成草稿客户';
const supplier = '合成草稿供应商';
const cny = { date: '2026-08-01', currency: 'CNY', rate: 1 };

async function nav(page, name, number) {
  await page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
  if(number==='R1-AP-1') await page.getByRole('tab', { name: '付款申请', exact: true }).click();
  if (number) await main(page).getByRole('link', { name: number, exact: true }).click();
}

async function close(page) {
  await page.keyboard.press('Escape');
  await expect(modal(page)).toBeHidden();
}

async function approve(page, number) {
  await nav(page, '工作台');
  await button(main(page).getByRole('row').filter({ hasText: number }), '查看').click();
  await button(modal(page), '通过').click();
  await expect(modal(page)).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  const { createSession } = await import('../../src/demo-acceptance-adapter.mjs');
  const s = createSession();
  const customerId = s.createCustomer({ name: customer });
  const supplierId = s.createCustomer({ name: supplier, type: 'supplier' });
  const orders = ['A', 'B', 'C'].map((letter) => {
    const saleId = s.createSale({ ...cny, customerId, number: 'R1-S-' + letter, amount: 1000 }, { submit: true });
    if (letter !== 'C') {
      s.approveSale(saleId);
      const id = s.createReceivable({ ...cny, saleId, number: 'R1-AR-' + letter, sourceType: 'sale' });
      if (letter === 'A') s.confirmReceivable(id);
    }
    return saleId;
  });
  const purchaseId = s.createPurchase({ ...cny, supplierId, saleId: orders[0], number: 'R1-PC', amount: 500,
    description: '合成采购', attachments: [{ name: 'r1.txt', size: 1 }] }, { submit: true });
  s.approvePurchase(purchaseId);
  for (const number of ['R1-AP-1', 'R1-AP-2']) {
    const id = s.createPaymentApplication({ ...cny, number, purpose: '合成付款', payeeId: supplierId,
      lines: [{ type: 'goods', purchaseId, amount: 100 }] }, { submit: true });
    if (number === 'R1-AP-1') s.approvePaymentApplication(id);
  }
  const buffer = Buffer.from(JSON.stringify(await s.exportDemoState()));
  await page.goto('/');
  await button(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 'synthetic-r1.json', mimeType: 'application/json', buffer });
  await button(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
});

async function receipt(form, number, amount) {
  await field(form, '收款单号').fill(number);
  await field(form, '收款金额').fill(amount);
  await field(form, '收款日期').fill(cny.date);
  await field(form, '客户').selectOption({ label: customer });
}

async function collectOnA(page, amount) {
  await nav(page, '结汇管理', 'R1-AR-A');
  await button(main(page), '登记收款').click();
  const form = modal(page);
  await receipt(form, 'R1-SETTLE-' + amount, amount);
  await expect(field(form, '收款金额')).toHaveValue(amount);
  await expect(field(form, '本次核销金额')).toHaveValue(amount);
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
}

test('R1 receipt draft keeps order rows and amounts, uses fresh approvals and balances, and blocks closed receivables', async ({ page }) => {
  const open = async () => {
    await nav(page, '收款管理');
    await button(main(page), '登记收款').click();
  };
  const form = modal(page);
  const first = form.getByRole('group', { name: '订单分配 1', exact: true });
  const second = form.getByRole('group', { name: '订单分配 2', exact: true });
  await open();
  await receipt(form, 'R1-IN', '150');
  await page.getByRole('button', {name:'关联更多订单或结汇单'}).click();
  for (const [row, number, value] of [[first, 'R1-S-A', '100'], [second, 'R1-S-B', '50']]) {
    await button(form, '添加订单分配').click();
    await field(row, '销售订单').selectOption({ label: number });
    await field(row, '分配金额').fill(value);
  }
  await button(first, '添加收款核销').click();
  await choose(field(first, '结汇单'), 'R1-AR-A');
  await field(first, '核销金额').fill('80');
  await expect(button(second, '添加收款核销')).toBeDisabled();
  await expect(field(first, '销售订单')).not.toContainText('R1-S-C');
  await close(page);

  await approve(page, 'R1-S-C');
  await nav(page, '结汇管理', 'R1-AR-B');
  await button(main(page), '确认应收').click();
  await button(form, '确认应收').click();
  await expect(form).toBeHidden();
  await collectOnA(page, '300');
  await open();
  await expect(field(first, '销售订单')).toContainText('R1-S-C');
  await expect(selected(field(first, '销售订单'))).toHaveText('R1-S-A');
  await expect(selected(field(first, '结汇单'))).toContainText(/R1-AR-A.*700\.00/);
  await expect(field(first, '核销金额')).toHaveValue('80');
  await expect(selected(field(second, '销售订单'))).toHaveText('R1-S-B');
  await button(second, '添加收款核销').click();
  await choose(field(second, '结汇单'), 'R1-AR-B');
  await field(second, '核销金额').fill('50');
  await close(page);

  await collectOnA(page, '700');
  await open();
  await expect(form).toContainText(/结汇单.*失效.*重新选择/);
  await expect(field(first, '结汇单')).not.toContainText('R1-AR-A');
  await expect(field(first, '核销金额')).toHaveValue('80');
  await expect(selected(field(second, '结汇单'))).toContainText('R1-AR-B');
  await button(form, '保存收款').click();
  await expect(field(first, '结汇单')).toBeFocused();
  await button(first, '移除结汇单').click();
  await button(form, '保存收款').click();
  await expect(form).toBeHidden();
  await expect(main(page)).toContainText('R1-AR-B');
  await nav(page, '财务看板');
  await expect(main(page).getByTestId('cash-receipts')).toContainText('1,150.00');
});

async function payApproved(page, amount) {
  await nav(page, '付款管理', 'R1-AP-1');
  await button(main(page), '登记付款').click();
  await field(modal(page), '付款金额').fill(amount);
  await field(modal(page), '付款日期').fill(cny.date);
  await modal(page).getByText('银行信息与凭证', { exact: true }).click();
  await field(modal(page), '银行流水号').fill('R1-PAY-' + amount);
  await button(modal(page), '保存付款').click();
  await expect(modal(page)).toBeHidden();
}

test('R1 payment draft refreshes remaining credit and requires an explicit replacement for a settled optional application', async ({ page }) => {
  const open = async () => {
    await nav(page, '采购管理', 'R1-PC');
    await button(main(page), '登记付款').click();
  };
  const form = modal(page);
  const line = field(form, '付款申请明细');
  await open();
  await field(form, '付款单号').fill('R1-OUT');
  await field(form, '付款金额').fill('40');
  await field(form, '付款日期').fill(cny.date);
  await field(form, '补录说明').fill('合成实付登记');
  await field(form, '分配金额').fill('40');
  await field(form, '关联说明').fill('合成关联说明');
  await choose(line, 'R1-AP-1');
  await expect(line).not.toContainText('R1-AP-2');
  await close(page);

  await approve(page, 'R1-AP-2');
  await payApproved(page, '30');
  await open();
  await expect(selected(field(form, '收款方'))).toHaveText(supplier);
  await expect(selected(field(form, '采购合同'))).toHaveText('R1-PC');
  await expect(selected(line)).toContainText(/R1-AP-1.*70\.00/);
  await expect(line).toContainText('R1-AP-2');
  await expect(form).toContainText('余额已有变化');
  await close(page);

  await payApproved(page, '70');
  await open();
  await expect(form).toContainText(/付款申请明细.*失效.*重新选择/);
  await expect(line).not.toContainText('R1-AP-1');
  await expect(field(form, '分配金额')).toHaveValue('40');
  await expect(field(form, '关联说明')).toHaveValue('合成关联说明');
  await close(page);
  await open();
  await button(form, '保存付款').click();
  await expect(line).toBeFocused();
  await expect(form.getByRole('alert')).toContainText('重新选择付款申请明细');
  await choose(line, 'R1-AP-2');
  await button(form, '保存付款').click();
  await expect(form).toBeHidden();
  await expect(main(page).getByRole('row').filter({ hasText: 'R1-OUT' })).toContainText('R1-AP-2');
  await nav(page, '财务看板');
  await expect(main(page).getByTestId('cash-payments')).toContainText('140.00');
});

test('R1 existing receipt reloads current unassigned funds, preserves the intended allocation and never doubles cash', async ({ page }) => {
  const form = modal(page);
  const source = field(form, '收款单');
  async function add(number) {
    await nav(page, '收款管理');
    await button(main(page), '登记收款').click();
    await receipt(form, number, '250');
    await form.getByText('银行信息与凭证', { exact: true }).click();
    await field(form, '收款账户').fill('TEST-ACCOUNT-01');
    await field(form, '银行流水号').fill(number === 'R1-BANK-1' ? 'TEST-REF-001' : 'TEST-REF-002');
    await button(form, '保存收款').click();
    await expect(form).toBeHidden();
  }
  async function open() {
    await nav(page, '销售管理', 'R1-S-A');
    await button(main(page), '关联已有收款').click();
  }
  async function allocate(amount) {
    await nav(page, '收款管理', 'R1-BANK-1');
    await button(main(page), '关联订单').click();
    await field(form, '销售订单').selectOption({ label: 'R1-S-B' });
    await field(form, '分配金额').fill(amount);
    await button(form, '确认分配').click();
    await expect(form).toBeHidden();
  }
  await add('R1-BANK-1');
  await open();
  await choose(source, 'R1-BANK-1');
  await field(form, '分配金额').fill('200');
  await close(page);
  await add('R1-BANK-2');
  await allocate('100');
  await open();
  await expect(selected(source)).toContainText(/R1-BANK-1.*150\.00/);
  await expect(source).toContainText('R1-BANK-2');
  await expect(form).toContainText('分配超出可用余额 ¥50.00');
  await button(form, '确认所选关联').click();
  await expect(form.getByRole('alert')).toContainText('余额');
  await close(page);

  await allocate('150');
  await open();
  await expect(form).toContainText('收款单原选择已失效');
  await expect(source).not.toContainText('R1-BANK-1');
  await expect(selected(field(form, '销售订单'))).toHaveText('R1-S-A');
  await expect(field(form, '分配金额')).toHaveValue('200');
  await choose(source, 'R1-BANK-2');
  await expect(form).toContainText('保存后未分配 ¥50.00');
  await button(form, '确认所选关联').click();
  await expect(form).toBeHidden();
  await nav(page, '财务看板');
  await expect(main(page).getByTestId('cash-receipts')).toContainText('500.00');
});

test('R1 purchase application rebuilds dependent rows, recomputes totals and discards only this draft', async ({ page }) => {
  const form = modal(page);
  const open = async () => {
    await nav(page, '付款管理');
    await button(main(page), '新建付款申请').click();
  };
  const lines = form.getByRole('group', { name: '付款明细', exact: true });
  await open();
  await field(form, '收款方').selectOption({ label: supplier });
  await field(form, '申请单号').fill('R1-MIXED');
  await field(lines.first(), '付款类型').selectOption('goods');
  await field(lines.first(), '采购合同').selectOption({ label: 'R1-PC' });
  await field(lines.first(), '申请金额').fill('40');
  await button(form, '添加付款明细').click();
  await field(lines.last(), '付款类型').selectOption('direct');
  await field(lines.last(), '关联销售订单').selectOption({ label: 'R1-S-B' });
  await field(lines.last(), '申请金额 2').fill('15');
  await close(page);
  await nav(page, '客户管理');
  await button(main(page), '新建往来单位').click();
  await field(form, '单位名称').fill('另一家合成供应商');
  await field(form, '往来类型').selectOption({ label: '供应商' });
  await button(form, '保存').click();
  await expect(form).toBeHidden();

  await open();
  await expect(selected(field(form, '收款方'))).toHaveText(supplier);
  await expect(field(form, '收款方')).toContainText('另一家合成供应商');
  await expect(lines).toHaveCount(2);
  await expect(selected(field(lines.first(), '采购合同'))).toHaveText('R1-PC');
  await expect(selected(field(lines.last(), '关联销售订单'))).toHaveText('R1-S-B');
  await expect(form).toContainText('申请合计 ¥55.00');
  await button(form, '添加付款明细').click();
  await expect(field(form, '申请金额 3')).toBeVisible();
  await button(form, '放弃未保存编辑').click();
  await expect(lines).toHaveCount(1);
  await expect(field(form, '申请单号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
  await expect(field(form, '收款方')).toContainText('另一家合成供应商');
  await close(page);
  await open();
  await expect(button(form, '放弃未保存编辑')).toHaveCount(0);
});
