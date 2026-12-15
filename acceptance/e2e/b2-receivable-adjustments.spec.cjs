const { CURRENT_BACKUP_VERSION } = require('../fixtures/archive-contract.cjs');
const { readFile } = require('node:fs/promises');
const { test, expect } = require('@playwright/test');

test.use({ trace: 'on' });
test.setTimeout(120_000);

const date = '2026-06-20';
const customer = 'B2 应收调整合成客户';
const receiptProof = {
  name: 'synthetic-b2-remittance.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Synthetic B2 remittance for CNY 900.'),
};
const adjustmentProof = {
  name: 'synthetic-b2-allowance.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Synthetic B2 allowance agreed after confirmation.'),
};

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const heading = (scope, name) => scope.getByRole('heading', { name, exact: true });
const modal = (page) => page.getByRole('dialog');
const main = (page) => page.getByRole('main');
const nav = (page, name) => link(page.getByRole('navigation'), name).click();
const row = (scope, text) => scope.getByRole('row').filter({ hasText: text });
const panel = (scope, name) => scope.locator('section.panel').filter({ has: heading(scope.page(), name) });

function records(journey) {
  return {
    sale: `B2-${journey}-SALE`,
    receivable: `B2-${journey}-AR`,
    receipt: `B2-${journey}-BANK`,
    firstVersion: `B2-${journey}-SET-1`,
    secondVersion: `B2-${journey}-SET-2`,
  };
}

async function openRecord(page, module, number) {
  await nav(page, module);
  await link(main(page), number).click();
}

async function amount(element, value) {
  await expect(element).toBeVisible();
  await expect.poll(async () => Number((await element.innerText()).replace(/[¥￥+,\s]/g, '').replace('−', '-'))).toBe(value);
}

const metric = (scope, id, value) => amount(scope.getByTestId(id), value);
const namedMetric = (scope, title, value) => amount(
  scope.locator('.metric').filter({ has: scope.page().getByText(title, { exact: true }) }).locator('strong'), value,
);
const detailAmount = (scope, label, value) => amount(
  scope.locator('dt').and(scope.getByText(label, { exact: true })).locator('..').locator('dd'), value,
);

async function shot(page, testInfo, name) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

async function allocateAndCollect(page, docs, value, collectedTotal = value) {
  await button(main(page), '核销收款').click();
  const candidate = row(modal(page), docs.receipt);
  await candidate.getByRole('checkbox', { name: '选择该款项', exact: true }).check();
  await field(candidate, '核销金额').fill(String(value));
  await button(modal(page), '确认核销').click();
  await expect(modal(page)).toBeHidden();
  await metric(main(page), 'cash-formal-receipts', collectedTotal);
}

async function createConfirmedAndCollect(page, docs) {
  await page.goto('/');
  await nav(page, '客户管理');
  await button(page, '新建往来单位').click();
  await field(modal(page), '单位名称').fill(customer);
  await field(modal(page), '往来类型').selectOption({ label: '客户' });
  await button(modal(page), '保存').click();
  await expect(modal(page)).toBeHidden();

  await nav(page, '销售管理');
  await button(page, '新建销售订单').click();
  await field(modal(page), '客户').selectOption({ label: customer });
  await field(modal(page), '订单号').fill(docs.sale);
  await field(modal(page), '合同金额').fill('1000');
  await field(modal(page), '合同附件').setInputFiles({
    name: 'synthetic-b2-contract.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetic B2 contract for CNY 1000.'),
  });
  await button(modal(page), '提交审批').click();
  await nav(page, '工作台');
  await button(row(main(page), docs.sale), '查看').click();
  await button(modal(page), '通过').click();
  await expect(modal(page)).toBeHidden();

  await openRecord(page, '销售管理', docs.sale);
  await button(main(page), '生成结汇单').click();
  await field(modal(page), '结汇单号').fill(docs.receivable);
  await field(modal(page), '结汇日期').fill(date);
  await button(modal(page), '保存草稿').click();
  await expect(modal(page)).toBeHidden();
  await button(main(page), '确认应收').click();
  await button(modal(page), '确认应收').click();
  await expect(modal(page)).toBeHidden();

  await nav(page, '收款管理');
  await button(page, '登记收款').click();
  await field(modal(page), '收款单号').fill(docs.receipt);
  await field(modal(page), '客户').selectOption({ label: customer });
  await field(modal(page), '收款金额').fill('900');
  await field(modal(page), '收款日期').fill(date);
  await modal(page).getByText('银行信息与凭证', { exact: true }).click();
  await field(modal(page), '银行回单').setInputFiles(receiptProof);
  await button(modal(page), '保存收款').click();
  await expect(modal(page)).toBeHidden();
  await openRecord(page, '收款管理', docs.receipt);
  await button(main(page), '关联订单').click();
  await field(modal(page), '销售订单').selectOption({ label: docs.sale });
  await field(modal(page), '分配金额').fill('900');
  await button(modal(page), '确认分配').click();
  await expect(modal(page)).toBeHidden();
  await openRecord(page, '结汇管理', docs.receivable);
  await allocateAndCollect(page, docs, 900);
  await metric(main(page), 'receivable-outstanding-amount', 100);
}

async function startSettlement(page, sale) {
  await nav(page, '出口结算');
  await button(page, '发起结算').click();
  await field(modal(page), '销售订单').selectOption({ label: sale });
  await button(modal(page), '提取数据').click();
  await expect(modal(page)).toBeHidden();
}

async function saveSettlement(page, number) {
  await button(main(page), '保存结算').click();
  await field(modal(page), '结算单号').fill(number);
  await field(modal(page), '结算日期').fill(date);
  await button(modal(page), '保存结算').click();
  await expect(modal(page)).toBeHidden();
}

async function enterAdjustment(page, value, reason) {
  await button(main(page), '调整应收').click();
  await expect(modal(page)).toBeVisible();
  await field(modal(page), '调整金额').fill(String(value));
  await field(modal(page), '调整原因').fill(reason);
}

async function checkAdjustmentPreview(page, effective, collected, outstanding) {
  await detailAmount(modal(page), '原确认应收', 1000);
  await detailAmount(modal(page), '调整后应收', effective);
  await detailAmount(modal(page), '已核销金额', collected);
  await detailAmount(modal(page), '调整后未核销金额', outstanding);
}

async function submitAdjustment(page) {
  await button(modal(page), '确认调整').click();
  await expect(modal(page)).toBeHidden();
}

async function download(page, control) {
  const event = page.waitForEvent('download');
  await control.click();
  const file = await event;
  expect(await file.failure()).toBeNull();
  return { name: file.suggestedFilename(), data: await readFile(await file.path()) };
}

async function seeCompanyBalances(page, receivable, outstanding) {
  await nav(page, '财务看板');
  await metric(main(page), 'cash-receipts', 900);
  await metric(main(page), 'cash-payments', 0);
  await page.getByRole('tab', { name: '当前往来', exact: true }).click();
  await metric(main(page), 'receivable-amount', receivable);
  await detailAmount(main(page), '未核销金额', outstanding);
}

test('B2 U02: an agreed allowance closes the receivable and preserves both 900 settlements', async ({ page }, testInfo) => {
  const docs = records('U02');
  const reason = '合成客户同意折让一百元';
  await test.step('确认原应收 1,000 并核销实际到账 900', () => createConfirmedAndCollect(page, docs));
  await test.step('保存包含未收 100 的第一版结算', async () => {
    await startSettlement(page, docs.sale);
    await metric(main(page), 'settlement-preview-result', 900);
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
    const outstanding = row(panel(main(page), '未结事项'), docs.receivable);
    await expect(outstanding).toContainText('未核销金额');
    await expect(outstanding.getByRole('cell', { name: '¥100.00', exact: true })).toHaveCount(2);
    await saveSettlement(page, docs.firstVersion);
    await metric(main(page), 'settlement-saved-result', 900);
  });
  await test.step('预览后追加折让，待核销清零且现金仍为 900', async () => {
    await openRecord(page, '结汇管理', docs.receivable);
    await enterAdjustment(page, -100, reason);
    await field(modal(page), '调整凭证').setInputFiles(adjustmentProof);
    await checkAdjustmentPreview(page, 900, 900, 0);
    await shot(page, testInfo, 'b2-u02-allowance-preview-900');
    await submitAdjustment(page);
    await metric(main(page), 'receivable-outstanding-amount', 0);
    await metric(main(page), 'cash-formal-receipts', 900);
    const history = panel(main(page), '确认后应收调整');
    await expect(history).toContainText(reason);
    const signedAmount = row(history, reason).getByRole('cell').filter({ hasText: /^(?:[-−][¥￥]|[¥￥][-−])100\.00$/ });
    await amount(signedAmount, -100);
    const evidence = await download(page, button(history, adjustmentProof.name));
    expect(evidence).toEqual({ name: adjustmentProof.name, data: adjustmentProof.buffer });
    await seeCompanyBalances(page, 900, 0);
    await openRecord(page, '收款管理', docs.receipt);
    await namedMetric(main(page), '收款金额', 900);
  });
  await test.step('核对旧版待更新并保存同额新版，折让未重复扣减', async () => {
    await openRecord(page, '出口结算', docs.firstVersion);
    await metric(main(page), 'settlement-saved-result', 900);
    await expect(main(page).getByText('待更新', { exact: true }).first()).toBeVisible();
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
    const history = row(panel(main(page), '保存时的未结事项'), docs.receivable);
    await expect(history.getByRole('cell', { name: '¥100.00', exact: true })).toHaveCount(2);
    await shot(page, testInfo, 'b2-u02-previous-settlement-900-stale');
    await button(main(page), '重新提取').click();
    await metric(main(page), 'settlement-preview-result', 900);
  await page.locator('summary').filter({ hasText: '查看结算明细与退税差异' }).click();
    await detailAmount(panel(main(page), '结算金额'), '独立核算调整', 0);
  await page.getByRole('tab', { name: '待处理事项', exact: true }).click();
    await expect(main(page).getByText('暂无未结事项', { exact: true })).toBeVisible();
    await saveSettlement(page, docs.secondVersion);
    await metric(main(page), 'settlement-saved-result', 900);
  await page.getByRole('tab', { name: '历史版本', exact: true }).click();
    await expect(row(panel(main(page), '版本记录'), docs.secondVersion)).toContainText('已保存');
    await shot(page, testInfo, 'b2-u02-new-settlement-900');
  });
});

test('B2 U03: an over-collection blocks the reduction, and re-collection leaves 100 pending after backup recovery', async ({ page }, testInfo) => {
  const docs = records('U03');
  const reason = '合成客户同意折让二百元';
  const reversalReason = '应收调减前解除原九百元核销';
  await test.step('登记并核销到账 900，验证折让 -200 被阻止', async () => {
    await createConfirmedAndCollect(page, docs);
    await enterAdjustment(page, -200, reason);
    await button(modal(page), '确认调整').click();
    await expect(modal(page)).toBeVisible();
    await expect(modal(page)).toContainText(/低于已核销.*超出(?:的)?\s*[¥￥]?100\.00/);
    await expect(field(modal(page), '调整金额')).toHaveValue('-200');
    await expect(field(modal(page), '调整原因')).toHaveValue(reason);
    await shot(page, testInfo, 'b2-u03-blocked-over-collection-100');
  });
  await test.step('从提示进入原归集，有痕撤销并继续原调整', async () => {
    await link(modal(page), '查看相关核销').click();
    await expect(modal(page)).toBeHidden();
    await metric(main(page), 'cash-formal-receipts', 900);
    await button(row(panel(main(page), '核销与付款关联'), docs.receipt), '撤销核销').click();
    await field(modal(page), '撤销原因').fill(reversalReason);
    await button(modal(page), '确认撤销').click();
    await expect(modal(page)).toBeHidden();
    await metric(main(page), 'cash-formal-receipts', 0);
    await button(main(page), '调整应收').click();
    await expect(field(modal(page), '调整金额')).toHaveValue('-200');
    await expect(field(modal(page), '调整原因')).toHaveValue(reason);
    await checkAdjustmentPreview(page, 800, 0, 800);
    await submitAdjustment(page);
    await metric(main(page), 'receivable-outstanding-amount', 800);
    await allocateAndCollect(page, docs, 800);
    await metric(main(page), 'receivable-outstanding-amount', 0);
  });
  const seeRecoveredCollections = async () => {
    const collections = panel(main(page), '核销与付款关联');
    const reversed = row(collections, reversalReason);
    await expect(reversed).toContainText('已撤销');
    await expect(reversed.getByRole('cell', { name: '¥900.00', exact: true })).toHaveCount(2);
    const active = row(collections, docs.receipt).filter({ hasText: '已核销' });
    await expect(active.getByRole('cell', { name: '¥800.00', exact: true })).toHaveCount(2);
    await expect(panel(main(page), '确认后应收调整')).toContainText(reason);
    return link(active, docs.receipt);
  };
  const seePendingReceiptBalance = async (receiptLink) => {
    await receiptLink.click();
    await namedMetric(main(page), '收款金额', 900);
    await metric(main(page), 'receipt-unallocated-amount', 0);
    const allocation = row(panel(main(page), '订单分配'), docs.sale);
    await expect(allocation).toContainText('多收待处理 ¥100.00');
    await expect(allocation.locator('td.number')).toHaveText(['¥900.00', '¥900.00', '¥800.00']);
    // The entire 900 receipt remains assigned, including the excess 100.
    await namedMetric(main(page), '已分配金额', 900);
  };
  await test.step('核对待处理余额和真实资金，先核对全订单 900，再明确选择原范围保存 800', async () => {
    await seePendingReceiptBalance(await seeRecoveredCollections());
    await shot(page, testInfo, 'b2-u03-recollected-800-pending-100');
    await seeCompanyBalances(page, 800, 0);
    await startSettlement(page, docs.sale);
    await metric(main(page), 'settlement-preview-result', 900);
    await expect(main(page).locator('.result-line')).toContainText(/阶段结算.*多收待处理/s);
  await page.getByRole('tab', { name: '调整与退税', exact: true }).click();
  await page.locator('summary').filter({ hasText: '选择结算范围' }).click();
  await page.locator('[data-settlement-fund] [name=include]').uncheck();
  await page.getByRole('button', { name: '更新预览' }).click();
    await metric(main(page), 'settlement-preview-result', 800);
  await page.locator('summary').filter({ hasText: '查看结算明细与退税差异' }).click();
    await detailAmount(panel(main(page), '结算金额'), '独立核算调整', 0);
    await detailAmount(panel(main(page), '结算金额'), '未核销收款', 100);
    await saveSettlement(page, docs.firstVersion);
    await metric(main(page), 'settlement-saved-result', 800);
  });
  await test.step('导出实际界面办理的备份，清空并重新导入，复核资金与历史', async () => {
    await button(page, '演示数据').click();
    const archive = await download(page, button(modal(page), '导出当前演示'));
    expect(JSON.parse(archive.data.toString('utf8'))).toMatchObject({ kind: 'trade-finance-demo', schemaVersion: CURRENT_BACKUP_VERSION });
    await button(modal(page), '关闭窗口').click();
    if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '重置演示').click();
    await nav(page, '收款管理');
    await expect(main(page)).toContainText('暂无收款单');
    await button(page, '演示数据').click();
    await field(modal(page), '演示备份文件').setInputFiles({
      name: archive.name, mimeType: 'application/json', buffer: archive.data,
    });
    await button(modal(page), '导入并替换').click();
    await expect(modal(page)).toBeHidden();
    await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
    await openRecord(page, '结汇管理', docs.receivable);
    await metric(main(page), 'receivable-outstanding-amount', 0);
    await metric(main(page), 'cash-formal-receipts', 800);
    await seePendingReceiptBalance(await seeRecoveredCollections());
    await main(page).getByText('银行信息与凭证', { exact: true }).click();
    const proof = await download(page, button(main(page), receiptProof.name));
    expect(proof).toEqual({ name: receiptProof.name, data: receiptProof.buffer });
    await openRecord(page, '出口结算', docs.firstVersion);
    await metric(main(page), 'settlement-saved-result', 800);
  await page.locator('summary').filter({ hasText: '查看结算明细与退税差异' }).click();
    await detailAmount(panel(main(page), '结算金额'), '未核销收款', 100);
    await shot(page, testInfo, 'b2-u03-restored-settlement-800-pending-100');
  });
  await test.step('恢复后按新确认的加收处置剩余 100，继续使用同一笔水单', async () => {
    await openRecord(page, '结汇管理', docs.receivable);
    await enterAdjustment(page, 100, '恢复后合成客户另行确认加收一百元');
    await checkAdjustmentPreview(page, 900, 800, 100);
    await submitAdjustment(page);
    await allocateAndCollect(page, docs, 100, 900);
    await metric(main(page), 'receivable-outstanding-amount', 0);
    await openRecord(page, '收款管理', docs.receipt);
    await namedMetric(main(page), '收款金额', 900);
    await metric(main(page), 'receipt-unallocated-amount', 0);
    const allocation = row(panel(main(page), '订单分配'), docs.sale);
    await expect(allocation.locator('td.number')).toHaveText(['¥900.00', '¥900.00', '¥900.00']);
    const amounts = await allocation.locator('td.number').allInnerTexts();
    const [assigned, , writtenOff] = amounts.map(text => Number(text.replace(/[¥,]/g, '')));
    expect(assigned - writtenOff).toBe(0);
    await expect(allocation).not.toContainText('多收待处理');
    await seeCompanyBalances(page, 900, 0);
    await openRecord(page, '出口结算', docs.firstVersion);
    await expect(main(page).getByText('待更新', { exact: true }).first()).toBeVisible();
    await metric(main(page), 'settlement-saved-result', 800);
    await shot(page, testInfo, 'b2-u03-restored-balance-collected-old-800-stale');
  });
});
