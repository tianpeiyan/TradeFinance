const { CURRENT_BACKUP_VERSION } = require('../fixtures/archive-contract.cjs');
const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');

// D6 independent user journeys. Every business record and relationship is loaded
// or changed through the actual UI. Playwright gives each test fresh storage.
// A single editable session is replaced by loading a sample or importing a backup;
// switching samples does not promise separate workspaces or retained edits.
//
// MINIMUM VISIBLE CONTRACT (no CSS/layout or internal snapshot shape prescribed):
// - Owner's global 演示数据 opens one dialog. It explains 替换 and exporting first.
//   演示场景 selects A/B/FX; 场景阶段 selects the stage value; 载入样例 replaces the
//   current session, closes the dialog, and returns to workbench/scenario overview.
// - The same dialog offers 导出当前演示 (JSON download), 演示备份文件 (file input),
//   and 导入并替换. Invalid input leaves the dialog open with a visible role=alert
//   and keeps the existing business and saved state. A close control may use the
//   existing 关闭窗口 or 关闭 label. Successful import closes the dialog.
// - The only NEW data-testid is demo-save-status, globally visible with 保存中 /
//   已保存 / 保存失败. A failed save offers 重试保存 without discarding live edits.
// - 教学任务卡 opens a dialog with 关闭 and real sales-number links. Clicking a
//   sales link closes the dialog and navigates to the actual order detail.
// - Dashboard 有效合同金额 / 累计出运 / 确认应收 remain visible with an explicit
//   全量 / 不受资金日期筛选影响 scope explanation. A shared scope or per-card
//   descriptions are accepted; visual review checks that it covers those cards.
// - Existing cash-* / receipt-* / settlement-* numeric test ids remain unchanged.
// - localStorage key tradefinance.demo.state.v1 stores a JSON envelope containing
//   kind: 'trade-finance-demo', schemaVersion: CURRENT_BACKUP_VERSION. No other payload fields are read.
//   Storage access below is read-only, except a temporary setItem failure shim.
//   That shim injects a browser storage fault ONLY; it never inserts business data.

test.setTimeout(180_000);

const STORAGE_KEY = 'tradefinance.demo.state.v1';
const SALE_A = 'DEMO-D6-A';
const SALE_B = 'DEMO-D6-B';
const SALE_FX = 'DEMO-D6-FX';
const OLD_SETTLEMENT = 'DEMO-D6-A-SET-1';
const NEW_SETTLEMENT = 'DEMO-D6-E2E-RECOVERED-SET-2';
const DRAFT_SALE = 'DEMO-D6-E2E-BACKUP-DRAFT';
const RETRY_RECEIPT = 'DEMO-D6-E2E-RETRY-RECEIPT';

const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const saveStatus = (page) => page.getByTestId('demo-save-status');

const attachment = {
  name: 'synthetic-d6-contract.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Synthetic D6 contract\n附件恢复验收：字节必须完全一致。\nAmount: CNY 4321.00\n', 'utf8'),
};

async function amount(scope, id, expected) {
  const value = scope.getByTestId(id);
  await expect(value).toBeVisible();
  await expect.poll(async () => Number((await value.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
}

async function saved(page) {
  await expect(saveStatus(page)).toBeVisible();
  await expect(saveStatus(page)).toHaveText('已保存', { timeout: 15_000 });
}

async function companyCash(page, receipts, payments, refunds, balance) {
  await nav(page, '财务看板').click();
  await amount(main(page), 'cash-receipts', receipts);
  if (payments !== undefined) await amount(main(page), 'cash-payments', payments);
  if (refunds !== undefined) await amount(main(page), 'cash-tax-refunds', refunds);
  if (balance !== undefined) await amount(main(page), 'cash-balance', balance);
}

async function openRecord(page, module, number) {
  await nav(page, module).click();
  await main(page).getByRole('link', { name: number, exact: true }).click();
}

async function openManagement(page) {
  await button(page, '演示数据').click();
  await expect(modal(page)).toBeVisible();
}

async function closeManagement(page) {
  if (await modal(page).isVisible()) {
    await modal(page).getByRole('button', { name: /^关闭(?:窗口)?$/ }).first().click();
    await expect(modal(page)).toBeHidden();
  }
}

async function loadSample(page, scenario, stage) {
  await openManagement(page);
  await expect(modal(page)).toContainText(/替换/);
  await expect(modal(page)).toContainText(/导出/);
  await field(modal(page), '演示场景').selectOption(scenario);
  await field(modal(page), '场景阶段').selectOption(stage);
  await button(modal(page), '载入样例').click();
  await expect(modal(page)).toBeHidden();
  await saved(page);
}

async function reloadAsOwner(page) {
  await page.reload();
  await field(page, '当前身份').selectOption({ label: '老板' });
}

async function downloadBytes(download) {
  expect(await download.failure()).toBeNull();
  const path = await download.path();
  expect(path).not.toBeNull();
  return readFile(path);
}

async function exportBackup(page) {
  await openManagement(page);
  const event = page.waitForEvent('download');
  await button(modal(page), '导出当前演示').click();
  const download = await event;
  expect(download.suggestedFilename()).toMatch(/\.json$/i);
  const bytes = await downloadBytes(download);
  const envelope = JSON.parse(bytes.toString('utf8'));
  expect(envelope).toMatchObject({ kind: 'trade-finance-demo', schemaVersion: CURRENT_BACKUP_VERSION });
  await closeManagement(page);
  return { bytes, envelope };
}

async function importBackup(page, name, bytes) {
  await openManagement(page);
  await field(modal(page), '演示备份文件').setInputFiles({ name, mimeType: 'application/json', buffer: bytes });
  await button(modal(page), '导入并替换').click();
}

async function addDraftWithAttachment(page) {
  const customer = 'D6备份模拟客户';
  await nav(page, '客户管理').click();
  await button(page, '新建往来单位').click();
  await field(modal(page), '单位名称').fill(customer);
  await field(modal(page), '单位代码').fill('DEMO-D6-E2E-CUSTOMER');
  await field(modal(page), '往来类型').selectOption({ label: '客户' });
  await button(modal(page), '保存').click();
  await expect(modal(page)).toBeHidden();
  await nav(page, '销售管理').click();
  await button(page, '新建销售订单').click();
  await field(modal(page), '客户').selectOption({ label: customer });
  await field(modal(page), '订单号').fill(DRAFT_SALE);
  await field(modal(page), '合同金额').fill('4321');
  await field(modal(page), '币种').selectOption({ label: 'CNY' });
  await field(modal(page), '合同附件').setInputFiles(attachment);
  await button(modal(page), '保存草稿').click();
  await expect(modal(page)).toBeHidden();
  await saved(page);
}

async function assertDownloadedAttachment(page) {
  await openRecord(page, '销售管理', DRAFT_SALE);
  const event = page.waitForEvent('download');
  await page.getByRole('tab', { name: '合同资料与记录' }).click();
  await button(main(page), attachment.name).click();
  const download = await event;
  expect(download.suggestedFilename()).toBe(attachment.name);
  expect(await downloadBytes(download)).toEqual(attachment.buffer);
}

async function addUnassignedReceipt(page) {
  await nav(page, '收款管理').click();
  await button(page, '登记收款').click();
  await field(modal(page), '收款单号').fill(RETRY_RECEIPT);
  await field(modal(page), '客户').selectOption('');
  await field(modal(page), '付款人名称').fill('D6模拟待核实付款人');
  await field(modal(page), '未确认原因').fill('模拟保存失败后的重试，尚未确认订单归属。');
  await field(modal(page), '收款金额').fill('123.45');
  await field(modal(page), '收款日期').fill('2026-06-26');
  await field(modal(page), '币种').selectOption({ label: 'CNY' });
  await button(modal(page), '保存收款').click();
  await expect(modal(page)).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  // A fresh browser context must remain an empty session until the user loads a
  // sample. Do not call reset first: that could conceal unwanted auto-seeding.
  await page.goto('/');
  await field(page, '当前身份').selectOption({ label: '老板' });
  await companyCash(page, 0, 0, 0, 0);
  await nav(page, '销售管理').click();
  await expect(main(page).getByRole('link', { name: /^DEMO-D6-/ })).toHaveCount(0);
});

test('D6: a restored stale settlement can produce a new version, survive reopening, and reset to saved empty data', async ({ page, context }) => {
  await loadSample(page, 'A', 'stale');
  await companyCash(page, 98000, 71000, 6000, 33000);
  const stored = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);
  expect(JSON.parse(stored)).toMatchObject({ kind: 'trade-finance-demo', schemaVersion: CURRENT_BACKUP_VERSION });

  await reloadAsOwner(page);
  await companyCash(page, 98000, 71000, 6000, 33000);
  await openRecord(page, '销售管理', SALE_A);
  await expect(main(page).getByRole('heading', { name: '订单详情', exact: true })).toBeVisible();
  await openRecord(page, '出口结算', OLD_SETTLEMENT);
  await amount(main(page), 'settlement-saved-result', 35000);
  await expect(main(page)).toContainText('待更新');

  // Reopen in the same browser storage, then close the old tab before edits.
  // This tests ordinary reopening, not simultaneous multi-tab collaboration.
  const reopened = await context.newPage();
  await reopened.goto('/');
  await field(reopened, '当前身份').selectOption({ label: '老板' });
  await page.close();
  await companyCash(reopened, 98000, 71000, 6000, 33000);
  await openRecord(reopened, '出口结算', OLD_SETTLEMENT);
  await amount(main(reopened), 'settlement-saved-result', 35000);
  await expect(main(reopened)).toContainText('待更新');
  await button(reopened, '重新提取').click();
  await amount(main(reopened), 'settlement-preview-result', 33000);
  await button(reopened, '保存结算').click();
  await field(modal(reopened), '结算单号').fill(NEW_SETTLEMENT);
  await field(modal(reopened), '结算日期').fill('2026-06-26');
  await button(modal(reopened), '保存结算').click();
  await expect(modal(reopened)).toBeHidden();
  await amount(main(reopened), 'settlement-saved-result', 33000);
  await saved(reopened);

  await reloadAsOwner(reopened);
  await openRecord(reopened, '出口结算', NEW_SETTLEMENT);
  await amount(main(reopened), 'settlement-saved-result', 33000);
  await reopened.getByRole('tab', { name: '历史版本' }).click();
  await main(reopened).getByRole('link', { name: OLD_SETTLEMENT, exact: true }).click();
  await amount(main(reopened), 'settlement-saved-result', 35000);
  await expect(main(reopened)).toContainText('待更新');
  await companyCash(reopened, 98000, 71000, 6000, 33000);

  if (!await reopened.locator('.toolbox[open]').count()) await reopened.locator('.toolbox summary').click(); await button(reopened, '重置演示').click();
  await expect(modal(reopened)).toBeHidden();
  await saved(reopened);
  await reloadAsOwner(reopened);
  await companyCash(reopened, 0, 0, 0, 0);
  await nav(reopened, '销售管理').click();
  await expect(main(reopened).getByRole('link', { name: SALE_A, exact: true })).toHaveCount(0);
  await nav(reopened, '出口结算').click();
  await expect(main(reopened).getByRole('link', { name: OLD_SETTLEMENT, exact: true })).toHaveCount(0);
  await expect(main(reopened).getByRole('link', { name: NEW_SETTLEMENT, exact: true })).toHaveCount(0);
});

test('D6: export and replacement import restore real attachment bytes; invalid backups preserve the saved session', async ({ page }) => {
  await loadSample(page, 'A', 'settled');
  await companyCash(page, 98000, 69000, 6000, 35000);
  await addDraftWithAttachment(page);
  const backup = await exportBackup(page);

  // Explicit sample loading replaces the current session; reloading it does not
  // append another copy. The previous custom draft is recoverable via the backup.
  await loadSample(page, 'FX', 'settled');
  await companyCash(page, 68200);
  await loadSample(page, 'FX', 'settled');
  await companyCash(page, 68200);
  await nav(page, '销售管理').click();
  await expect(main(page).getByRole('link', { name: SALE_FX, exact: true })).toHaveCount(1);
  await expect(main(page).getByRole('link', { name: SALE_A, exact: true })).toHaveCount(0);
  await expect(main(page).getByRole('link', { name: DRAFT_SALE, exact: true })).toHaveCount(0);

  await importBackup(page, 'synthetic-d6-valid-backup.json', backup.bytes);
  await expect(modal(page)).toBeHidden();
  await saved(page);
  await reloadAsOwner(page);
  await companyCash(page, 98000, 69000, 6000, 35000);
  await nav(page, '销售管理').click();
  await expect(main(page).getByRole('link', { name: SALE_FX, exact: true })).toHaveCount(0);
  await expect(main(page).getByRole('link', { name: DRAFT_SALE, exact: true })).toHaveCount(1);
  await assertDownloadedAttachment(page);

  const invalidBackups = [
    { name: 'synthetic-d6-invalid-json.json', bytes: Buffer.from('{"kind":"trade-finance-demo",') },
    { name: 'synthetic-d6-unsupported-version.json', bytes: Buffer.from(JSON.stringify({ ...backup.envelope, schemaVersion: 999 })) },
  ];
  for (const invalid of invalidBackups) {
    await importBackup(page, invalid.name, invalid.bytes);
    await expect(modal(page)).toBeVisible();
    await expect(modal(page).getByRole('alert')).toBeVisible();
    await expect(modal(page).getByRole('alert')).toContainText(/导入|备份|格式|版本|JSON/i);
    await closeManagement(page);
    await companyCash(page, 98000, 69000, 6000, 35000);
    await reloadAsOwner(page);
    await companyCash(page, 98000, 69000, 6000, 35000);
    await nav(page, '销售管理').click();
    await expect(main(page).getByRole('link', { name: DRAFT_SALE, exact: true })).toHaveCount(1);
  }
  await assertDownloadedAttachment(page);
});

test('D6: the B teaching card links to real data; a failed automatic save can be retried without losing the new receipt', async ({ page }) => {
  await loadSample(page, 'B', 'ready');
  await companyCash(page, 100000, 51000, 0, 49000);
  await openRecord(page, '收款管理', 'DEMO-D6-BC-RECEIPT');
  await amount(main(page), 'receipt-unallocated-amount', 20000);

  if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '教学任务卡').click();
  await expect(modal(page)).toBeVisible();
  await expect(modal(page).getByRole('link', { name: SALE_B, exact: true })).toBeVisible();
  await button(modal(page), '关闭').click();
  await expect(modal(page)).toBeHidden();
  if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '教学任务卡').click();
  await modal(page).getByRole('link', { name: SALE_B, exact: true }).click();
  await expect(modal(page)).toBeHidden();
  await expect(main(page).getByRole('heading', { name: '订单详情', exact: true })).toBeVisible();
  await expect(main(page)).toContainText(SALE_B);
  await amount(main(page), 'cash-receipts', 30000);

  await nav(page, '财务看板').click();
  await field(main(page), '资金起始日期').fill('2026-07-01');
  await field(main(page), '资金截止日期').fill('2026-07-31');
  await button(main(page), '查询').click();
  await page.getByRole('tab', { name: '当前往来', exact: true }).click();
  for (const title of ['有效合同金额', '累计出运', '确认应收']) {
    await expect(main(page).getByText(title).first()).toBeVisible();
  }
  await expect(field(main(page), '资金起始日期')).toBeHidden();
  await expect(field(main(page), '资金截止日期')).toBeHidden();
  await amount(main(page), 'effective-contract-amount', 80000);
  await page.getByRole('tab', { name: '期间收支', exact: true }).click();
  await button(main(page), '清除筛选').click();
  await expect(field(main(page), '资金起始日期')).toHaveValue('');
  await expect(field(main(page), '资金截止日期')).toHaveValue('');
  await companyCash(page, 100000, 51000, 0, 49000);
  await saved(page);
  const lastReadableSave = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);
  expect(lastReadableSave).not.toBeNull();

  // Simulate quota exhaustion only for the agreed persistence key. Other storage
  // writes still use the browser's original method; no product data is injected.
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    window.__d6StorageFault = { original };
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key) {
        throw new DOMException('Synthetic D6 quota failure', 'QuotaExceededError');
      }
      return original.call(this, name, value);
    };
  }, STORAGE_KEY);
  try {
    await addUnassignedReceipt(page);
    await expect(saveStatus(page)).toHaveText('保存失败', { timeout: 15_000 });
    await expect(button(page, '重试保存')).toBeVisible();
    await expect(page.locator('[data-notice]')).toHaveText('');
    const warning = page.locator('[data-save-detail]');
    await expect(warning).toBeVisible();
    const rect = await warning.boundingBox();
    expect(rect.y + rect.height).toBeLessThanOrEqual((await main(page).boundingBox()).y);
    await test.info().attach('L07-failed-write', { body: await page.screenshot(), contentType: 'image/png' });
    await amount(main(page), 'receipt-unallocated-amount', 123.45);
    await companyCash(page, 100123.45, 51000, 0, 49123.45);
    await expect(saveStatus(page)).toHaveText('保存失败');
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe(lastReadableSave);
  } finally {
    await page.evaluate(() => {
      Storage.prototype.setItem = window.__d6StorageFault.original;
      delete window.__d6StorageFault;
    });
  }

  await button(page, '重试保存').click();
  await saved(page);
  await reloadAsOwner(page);
  await companyCash(page, 100123.45, 51000, 0, 49123.45);
  await openRecord(page, '收款管理', RETRY_RECEIPT);
  await amount(main(page), 'receipt-unallocated-amount', 123.45);
  await expect(main(page)).toContainText('D6模拟待核实付款人');
  await expect(main(page)).toContainText('2026-06-26');
  await openRecord(page, '收款管理', 'DEMO-D6-BC-RECEIPT');
  await amount(main(page), 'receipt-unallocated-amount', 20000);
});
