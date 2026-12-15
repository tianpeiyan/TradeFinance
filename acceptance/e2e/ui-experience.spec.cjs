const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

// U1 independent acceptance: preserve business context while the interface changes.
// Only public session APIs create synthetic fixtures; the browser imports those
// fixtures through 演示数据. No product state, routing or animation method is patched.
//
// Additional visible contract:
// - A source opened from a settlement offers a LINK named 返回本次结算. It returns
//   to the same version/working review and the originating link's position/focus.
// - Esc still closes a sales editor. Reopening recovers this session's unsaved
//   fields, item rows and attachment bytes. Successful save/replacement/reset clears
//   that editor draft. Recovery does not create or submit a business record.
// - Normal dialogs have brief finite enter/exit feedback; reduced motion removes
//   spatial transitions. Feedback is sampled BEFORE the triggering action, using
//   browser animation observations, not an assertion after animation has finished.
// - Existing labels/test IDs are retained. No CSS class names are prescribed.
//
// Frame-rate claims require the separate headed-browser performance evidence.
// These tests verify behavior/feedback and cannot certify presented GPU frames.

test.setTimeout(25_000);
test.use({ viewport: { width: 1440, height: 900 } });

const nav = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const saleNumber = 'DEMO-D6-A';
const oldVersion = 'DEMO-D6-A-SET-1';
const attachment = {
  name: 'u1-unsaved-contract.txt', mimeType: 'text/plain',
  buffer: Buffer.from('U1 synthetic contract\n应随编辑草稿恢复的附件字节。\n4321.23 CNY\n'),
};
let sessionModule;

async function sessionApi() {
  sessionModule ??= import(pathToFileURL(resolve(__dirname, '../../src/demo-session.mjs')).href);
  return sessionModule;
}

// A narrow layout may collapse its navigation. Both an exposed navigation and
// a named menu trigger are valid; the acceptance does not prescribe its layout.
async function navigate(page, name) {
  const link = nav(page, name);
  if (!await link.isVisible()) {
    await page.getByRole('button', { name: /^(?:打开|展开)?(?:导航|导航菜单|菜单)$/ }).click();
  }
  await link.click();
}

async function saved(page) {
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
}

async function amount(scope, id, expected) {
  const value = scope.getByTestId(id);
  await expect(value).toBeVisible();
  await expect.poll(async () => Number((await value.innerText()).replace(/[¥￥,\s]/g, ''))).toBe(expected);
}

async function loadSample(page, scenario = 'A', stage = 'settled') {
  await button(page, '演示数据').click();
  await field(modal(page), '演示场景').selectOption(scenario);
  await field(modal(page), '场景阶段').selectOption(stage);
  await button(modal(page), '载入样例').click();
  await expect(modal(page)).toBeHidden();
  await saved(page);
}

async function importArchive(page, archive) {
  await button(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({
    name: 'u1-synthetic-archive.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(archive)),
  });
  await button(modal(page), '导入并替换').click();
  await expect(modal(page)).toBeHidden();
  await saved(page);
}

async function inspectExport(page) {
  await button(page, '演示数据').click();
  const pending = page.waitForEvent('download');
  await button(modal(page), '导出当前演示').click();
  const download = await pending;
  expect(await download.failure()).toBeNull();
  const archive = JSON.parse(await readFile(await download.path(), 'utf8'));
  await page.keyboard.press('Escape');
  await expect(modal(page)).toBeHidden();
  const { createSession } = await sessionApi();
  const reader = createSession();
  await reader.importDemoState(archive);
  return reader;
}

async function openRecord(page, module, number) {
  await navigate(page, module);
  await main(page).getByRole('link', { name: number, exact: true }).click();
}

async function sourcePosition(link) {
  return link.evaluate((element) => {
    const offsets = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      offsets.push({ top: node.scrollTop, left: node.scrollLeft });
    }
    return { y: element.getBoundingClientRect().y, scrolled: offsets.some(({ top }) => top > 100) };
  });
}

async function expectRestoredPosition(link, before) {
  await expect(link).toBeFocused();
  await expect.poll(async () => Math.abs((await link.boundingBox()).y - before.y)).toBeLessThanOrEqual(3);
}

async function fillUnassignedReceipt(page, number, value = '123.45') {
  await field(modal(page), '收款单号').fill(number);
  await field(modal(page), '客户').selectOption('');
  await field(modal(page), '付款人名称').fill('U1 合成付款人');
  await field(modal(page), '未确认原因').fill('独立界面验收，稍后核实订单归属。');
  await field(modal(page), '收款金额').fill(value);
  await field(modal(page), '收款日期').fill('2026-06-12');
}

async function startMotionCapture(page) {
  await page.evaluate(() => {
    const capture = { active: true, observations: new Map() };
    window.__u1MotionCapture = capture;
    function sample() {
      if (!capture.active) return;
      for (const animation of document.getAnimations()) {
        const effect = animation.effect;
        const target = effect?.target;
        if (!(target instanceof Element) || !target.closest('dialog, [role="dialog"]')) continue;
        const timing = effect.getComputedTiming();
        const frames = effect.getKeyframes();
        const varying = (property) => new Set(frames.map((frame) => JSON.stringify(frame[property]))).size > 1;
        const observed = capture.observations.get(animation) ?? {
          duration: timing.duration, delay: timing.delay, iterations: timing.iterations,
          visual: ['opacity', 'transform', 'translate', 'scale', 'rotate', 'clipPath'].some(varying),
          spatial: ['transform', 'translate', 'scale', 'rotate', 'top', 'left', 'right', 'bottom', 'width', 'height', 'clipPath'].some(varying),
          states: [],
        };
        observed.states.push(animation.playState);
        capture.observations.set(animation, observed);
      }
      capture.frame = requestAnimationFrame(sample);
    }
    capture.frame = requestAnimationFrame(sample);
  });
}

async function stopMotionCapture(page) {
  // Observation started before the action. This short sampling window includes
  // its beginning/middle/end and does not merely inspect an already settled UI.
  await page.waitForTimeout(280);
  return page.evaluate(() => {
    const capture = window.__u1MotionCapture;
    capture.active = false;
    cancelAnimationFrame(capture.frame);
    const observations = [...capture.observations.values()];
    delete window.__u1MotionCapture;
    return observations;
  });
}

function expectBriefFeedback(observations, label) {
  const visible = observations.filter((entry) => entry.visual && entry.duration > 0);
  expect(visible.length, label + ': normal mode must explain the transition').toBeGreaterThan(0);
  for (const entry of visible) {
    expect(entry.iterations, label + ': must finish').toBe(1);
    expect(entry.delay, label + ': no artificial waiting').toBeLessThanOrEqual(20);
    expect(entry.duration, label + ': brief feedback').toBeLessThanOrEqual(240);
  }
  return Math.max(...visible.map(({ duration }) => duration));
}

test.beforeEach(async ({ page }) => {
  page.setDefaultTimeout(5_000);
  await page.goto('/');
  await field(page, '当前身份').selectOption({ label: '老板' });
});

test('U1-01: return from an order restores the filtered long-list position and source focus', async ({ page }) => {
  const { createSession } = await sessionApi();
  const fixture = createSession();
  const customerId = fixture.createCustomer({ name: 'U1 长列表合成客户', code: 'U1-LONG-CUSTOMER' });
  for (let index = 1; index <= 120; index++) {
    fixture.createSale({ customerId, number: 'U1-LONG-' + String(index).padStart(3, '0'), amount: '12345.67', date: '2026-06-12' });
  }
  fixture.createSale({ customerId, number: 'U1-EXCLUDED-ROW', amount: '1', date: '2026-06-13' });
  await importArchive(page, await fixture.exportDemoState());
  await navigate(page, '销售管理');
  await field(main(page), '搜索').fill('U1-LONG');
  await field(main(page), '审批状态').selectOption('draft');
  await button(main(page), '查询').click();
  await expect(main(page).getByRole('link', { name: 'U1-EXCLUDED-ROW', exact: true })).toHaveCount(0);
  const source = main(page).getByRole('link', { name: 'U1-LONG-060', exact: true });
  const rows = main(page).getByRole('link', { name: /^U1-LONG-\d{3}$/ });
  let advancedPage = false;
  // Public long-list contract: pagination exposes one enabled 下一页 button/link;
  // continuous/virtual lists use the document or an ordinary overflow-y scroller.
  // Reach the source through those controls, without assuming all 120 rows exist
  // in the DOM. Sixteen advances bound both runtime and a broken/stuck control.
  for (let step = 0; step < 16 && await source.count() === 0; step++) {
    const next = main(page).getByRole('button', { name: '下一页', exact: true })
      .or(main(page).getByRole('link', { name: '下一页', exact: true }));
    expect(await next.count(), '下一页 must identify one unambiguous public control').toBeLessThanOrEqual(1);
    if (await next.count() && await next.isVisible() && await next.isEnabled()) {
      const previousRows = await rows.allTextContents();
      await next.click();
      await expect.poll(() => rows.allTextContents(), { message: 'next page changes the displayed records' }).not.toEqual(previousRows);
      advancedPage = true;
      continue;
    }
    await expect(rows.first()).toBeAttached();
    const scroll = await rows.first().evaluate((element) => {
      let container = element.parentElement;
      while (container && container !== document.scrollingElement) {
        const overflow = getComputedStyle(container).overflowY;
        if (['auto', 'scroll'].includes(overflow) && container.scrollHeight > container.clientHeight + 1) break;
        container = container.parentElement;
      }
      container ??= document.scrollingElement;
      const isDocument = container === document.scrollingElement;
      const rect = (isDocument ? element.closest('main') : container).getBoundingClientRect();
      const top = isDocument ? 0 : Math.max(0, rect.top);
      const bottom = isDocument ? innerHeight : Math.min(innerHeight, rect.bottom);
      return {
        x: Math.max(1, Math.min(innerWidth - 1, rect.left + rect.width / 2)),
        y: top + (bottom - top) * 0.7,
        delta: Math.min(640, Math.max(220, container.clientHeight * 0.8)),
        canAdvance: container.scrollTop < container.scrollHeight - container.clientHeight - 1,
      };
    });
    expect(scroll.canAdvance, 'the source must be reachable by pagination or normal scrolling').toBe(true);
    await page.mouse.move(scroll.x, scroll.y);
    await page.mouse.wheel(0, scroll.delta);
    // Let a standard virtual list respond to the actual wheel event before the
    // next bounded attempt; this does not invoke its renderer or read its state.
    await page.waitForTimeout(100);
  }
  await expect(source, 'reach a non-first-screen source through the public list UI').toHaveCount(1);
  await source.scrollIntoViewIfNeeded();
  const before = await sourcePosition(source);
  expect(advancedPage || before.scrolled, 'the return must be tested on a later page or away from the first screen').toBe(true);
  await source.click();
  await expect(main(page).getByRole('heading', { name: '订单详情', exact: true })).toBeVisible();
  await main(page).getByRole('link', { name: /返回销售管理/ }).click();
  await expect(field(main(page), '搜索')).toHaveValue('U1-LONG');
  await expect(field(main(page), '审批状态')).toHaveValue('draft');
  await expectRestoredPosition(source, before);
});

test('U1-02: drilling into a source returns to the same historical settlement and source position', async ({ page }) => {
  await loadSample(page, 'A', 'updated');
  await openRecord(page, '出口结算', oldVersion);
  await amount(main(page), 'settlement-saved-result', 35000);
  const originalUrl = page.url();
  const source = main(page).getByRole('link', { name: 'DEMO-D6-A-RECEIPT-1', exact: true });
  await source.scrollIntoViewIfNeeded();
  const before = await sourcePosition(source);
  await source.click();
  await expect(main(page).getByRole('heading', { name: '收款单详情', exact: true })).toBeVisible();
  await main(page).getByRole('link', { name: '返回本次结算', exact: true }).click();
  await expect(page).toHaveURL(originalUrl);
  await amount(main(page), 'settlement-saved-result', 35000);
  await expect(main(page)).toContainText(oldVersion);
  await expectRestoredPosition(source, before);
});

test('U1-03: recording actual tax keeps unapplied settlement edits and requires source review', async ({ page }) => {
  await loadSample(page);
  await openRecord(page, '出口结算', oldVersion);
  await button(main(page), '重新提取').click();
  await amount(main(page), 'settlement-preview-result', 35000);
  await page.getByRole('tab', { name: '调整与退税' }).click();
  await expect(field(main(page), '退税乘数')).toHaveCount(0);
  await button(main(page), '添加核算调整').click();
  await field(main(page), '调整金额').fill('-100');
  await field(main(page), '调整原因').fill('U1 尚未更新预览的核算草稿');
  // Deliberately DO NOT click 更新预览. This is the edit-loss boundary.
  await button(main(page), '登记实际退税').click();
  await field(modal(page), '退税单号').fill('U1-TAX-100');
  await field(modal(page), '收款金额').fill('100');
  await field(modal(page), '收款日期').fill('2026-07-10');
  await button(modal(page), '保存退税').click();
  await expect(modal(page)).toBeHidden();
  await expect(field(main(page), '退税乘数')).toHaveCount(0);
  await expect(field(main(page), '调整金额')).toHaveValue('-100');
  await expect(field(main(page), '调整原因')).toHaveValue('U1 尚未更新预览的核算草稿');
  await expect(main(page).getByRole('status').filter({ hasText: /重新提取/ })).toBeVisible();
  await expect(button(main(page), '保存结算')).toBeDisabled();
  await amount(main(page), 'settlement-preview-result', 35000);
  const reader = await inspectExport(page);
  const sale = reader.listSales().find(({ number }) => number === saleNumber);
  const versions = reader.listSettlements(sale.id);
  expect(versions).toHaveLength(1);
  expect(versions[0].result).toBe(35000);
  expect(versions[0].options.taxMultiplier).toBeUndefined();
  expect(versions[0].actualRefund).toBe(6000);
  expect(reader.getOrderFinancials(sale.id).actualTaxReceipts).toBe(6100);
});

test('U1-04: Esc recovers unsaved sales fields and attachment bytes; save, sample replacement and reset clear the editor draft', async ({ page }) => {
  await loadSample(page);
  await navigate(page, '销售管理');
  await button(main(page), '新建销售订单').click();
  await field(modal(page), '客户').selectOption({ label: '样例 A 出口客户' });
  await field(modal(page), '订单号').fill('U1-RECOVER-ORDER');
  await field(modal(page), '合同金额').fill('4321.23');
  await field(modal(page), '货物概述').fill('关闭后仍应恢复的订单内容');
  await field(modal(page), '合同附件').setInputFiles(attachment);
  await button(modal(page), '添加商品明细').click();
  await field(modal(page), '商品名称').fill('U1 合成商品');
  await field(modal(page), '数量').fill('3');
  await field(modal(page), '金额').fill('4321.23');
  await page.keyboard.press('Escape');
  await expect(modal(page)).toBeHidden();
  await expect(main(page).getByRole('link', { name: 'U1-RECOVER-ORDER', exact: true })).toHaveCount(0);
  await button(main(page), '新建销售订单').click();
  await expect(field(modal(page), '订单号')).toHaveValue('U1-RECOVER-ORDER');
  await expect(field(modal(page), '合同金额')).toHaveValue('4321.23');
  await expect(field(modal(page), '货物概述')).toHaveValue('关闭后仍应恢复的订单内容');
  await expect(field(modal(page), '商品名称')).toHaveValue('U1 合成商品');
  // A recovered File may appear as an existing attachment or in the native file
  // input. The download assertion after save checks the real bytes either way.
  await button(modal(page), '保存草稿').click();
  await expect(modal(page)).toBeHidden();
  await openRecord(page, '销售管理', 'U1-RECOVER-ORDER');
  const pending = page.waitForEvent('download');
  await page.getByRole('tab', { name: '合同资料与记录' }).click();
  await button(main(page), attachment.name).click();
  const download = await pending;
  expect(await readFile(await download.path())).toEqual(attachment.buffer);
  await navigate(page, '销售管理');
  await button(main(page), '新建销售订单').click();
  await expect(field(modal(page), '订单号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
  await field(modal(page), '订单号').fill('U1-CLEAR-ON-REPLACE');
  await page.keyboard.press('Escape');
  await loadSample(page, 'FX', 'settled');
  await navigate(page, '销售管理');
  await button(main(page), '新建销售订单').click();
  await expect(field(modal(page), '订单号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
  await field(modal(page), '订单号').fill('U1-CLEAR-ON-RESET');
  await page.keyboard.press('Escape');
  if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '重置演示').click();
  await navigate(page, '客户管理');
  await button(main(page), '新建往来单位').click();
  await field(modal(page), '单位名称').fill('U1 重置后的合成客户');
  await button(modal(page), '保存').click();
  await expect(modal(page)).toBeHidden();
  await navigate(page, '销售管理');
  await button(main(page), '新建销售订单').click();
  await expect(field(modal(page), '订单号')).toHaveValue(/^[A-Z]+-[A-F0-9]{8}$/);
});

test('U1-05: ten uninterrupted open/Esc cycles retain focus and leave no blocking overlay', async ({ page }) => {
  await navigate(page, '客户管理');
  const trigger = button(main(page), '新建往来单位');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (let index = 0; index < 10; index++) {
    await trigger.click();
    // Esc is sent immediately, without waiting for the entrance animation.
    await page.keyboard.press('Escape');
    await expect(modal(page)).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await trigger.click();
  await expect(modal(page)).toBeVisible();
  await page.waitForTimeout(280);
  await expect(modal(page)).toHaveCount(1);
  await expect(field(modal(page), '单位名称')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal(page)).toBeHidden();
  await expect(trigger).toBeFocused();
  // A genuine click after closing detects stray backdrops/inertness; do not force.
  await navigate(page, '收款管理');
  await button(main(page), '登记收款').click();
  await expect(field(modal(page), '收款单号')).toBeEditable();
  expect(errors).toEqual([]);
});

test('U1-06: normal dialog feedback is finite and consistent; reduced motion preserves the same business result', async ({ page }) => {
  const durations = [];
  const results = [];
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await button(page, '重置演示').click();
    await navigate(page, '客户管理');
    await startMotionCapture(page);
    await button(main(page), '新建往来单位').click();
    const customerEnter = await stopMotionCapture(page);
    await startMotionCapture(page);
    await button(modal(page), '关闭窗口').click();
    const customerExit = await stopMotionCapture(page);
    await expect(modal(page)).toBeHidden();
    await navigate(page, '收款管理');
    await startMotionCapture(page);
    await button(main(page), '登记收款').click();
    const receiptEnter = await stopMotionCapture(page);
    await fillUnassignedReceipt(page, 'U1-MOTION-RECEIPT');
    await startMotionCapture(page);
    await button(modal(page), '保存收款').click();
    const receiptExit = await stopMotionCapture(page);
    await expect(modal(page)).toBeHidden();
    const all = [customerEnter, customerExit, receiptEnter, receiptExit];
    if (reducedMotion === 'no-preference') {
      all.forEach((observations, index) => durations.push(expectBriefFeedback(observations, ['customer enter', 'customer exit', 'receipt enter', 'receipt exit'][index])));
      expect(Math.abs(durations[0] - durations[2]), 'same semantic entrance has one rhythm').toBeLessThanOrEqual(32);
      expect(Math.abs(durations[1] - durations[3]), 'same semantic exit has one rhythm').toBeLessThanOrEqual(32);
    } else {
      expect(all.flat().filter(({ spatial }) => spatial), 'reduce removes nonessential movement').toEqual([]);
    }
    await amount(main(page), 'receipt-unallocated-amount', 123.45);
    await navigate(page, '财务看板');
    await amount(main(page), 'cash-receipts', 123.45);
    await amount(main(page), 'cash-balance', 123.45);
    results.push(await main(page).getByTestId('cash-balance').innerText());
  }
  expect(results[1]).toBe(results[0]);
  // Runtime preference changes must not require a reload to regain normal use.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await navigate(page, '客户管理');
  await button(main(page), '新建往来单位').click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('Escape');
  await expect(modal(page)).toBeHidden();
  await button(main(page), '新建往来单位').click();
  await expect(field(modal(page), '单位名称')).toBeFocused();
});

test('U1-07: an invalid amount keeps its form context; correction displays only the true saved amount', async ({ page }) => {
  await navigate(page, '收款管理');
  await button(main(page), '登记收款').click();
  await fillUnassignedReceipt(page, 'U1-ERROR-RECEIPT', '-123.45');
  await button(modal(page), '保存收款').click();
  await expect(field(modal(page), '收款金额')).toBeFocused();
  await expect(field(modal(page), '收款金额')).toHaveAttribute('aria-invalid', 'true');
  await expect(modal(page).getByRole('alert')).toBeVisible();
  await expect(modal(page).getByRole('alert')).toContainText('收款金额');
  await expect(modal(page).getByRole('alert')).toContainText(/大于|正数|至少|不小于/);
  await expect(modal(page).getByRole('alert')).not.toContainText(/Value must|Please (?:fill|select|enter)|greater than|less than|valid value/i);
  await expect(field(modal(page), '收款单号')).toHaveValue('U1-ERROR-RECEIPT');
  await expect(field(modal(page), '付款人名称')).toHaveValue('U1 合成付款人');
  await field(modal(page), '收款金额').fill('123.45');
  await page.evaluate(() => {
    const observations = { values: [] };
    const sample = () => {
      const element = document.querySelector('[data-testid="receipt-unallocated-amount"]');
      if (!element || !element.getClientRects().length) return;
      const text = element.textContent.trim();
      if (!text) return;
      const value = Number(text.replace(/[¥￥,\s]/g, ''));
      if (Number.isFinite(value)) observations.values.push(value);
    };
    observations.observer = new MutationObserver(sample);
    observations.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const tick = () => { sample(); observations.frame = requestAnimationFrame(tick); };
    observations.frame = requestAnimationFrame(tick);
    window.__u1AmountObservations = observations;
  });
  await button(modal(page), '保存收款').click();
  await expect(modal(page)).toBeHidden();
  await amount(main(page), 'receipt-unallocated-amount', 123.45);
  await page.waitForTimeout(280);
  const values = await page.evaluate(() => {
    const observations = window.__u1AmountObservations;
    observations.observer.disconnect();
    cancelAnimationFrame(observations.frame);
    delete window.__u1AmountObservations;
    return observations.values;
  });
  expect(values.length).toBeGreaterThan(0);
  expect([...new Set(values)], 'financial feedback must not count through invented intermediate amounts').toEqual([123.45]);
  await navigate(page, '财务看板');
  await amount(main(page), 'cash-receipts', 123.45);
});

test('U1-08: 1280, 1440 and 390 pixel views contain their layout and keep money readable', async ({ page }) => {
  const { createSession } = await sessionApi();
  const fixture = createSession();
  await fixture.loadTeachingScenario({ scenarioId: 'A', stage: 'settled' });
  const customerId = fixture.createCustomer({ name: 'U1 超长客户名称用于验证窄视口下财务表格仍然可读', code: 'U1-LAYOUT' });
  const id = fixture.createSale({ customerId, number: 'U1-LONG-NUMBER-1234567890', amount: '123456789.12', date: '2026-06-12' }, { submit: true });
  fixture.approveSale(id);
  await importArchive(page, await fixture.exportDemoState());
  for (const width of [1280, 1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await navigate(page, '财务看板');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), { message: width + ': no page-level horizontal overflow' }).toBeLessThanOrEqual(1);
    for (const testId of ['effective-contract-amount', 'shipped-amount', 'receivable-amount', 'cash-receipts', 'cash-balance']) {
      await page.getByRole('tab', { name: testId.startsWith('cash-') ? '期间收支' : '当前往来' }).click();
      const value = main(page).getByTestId(testId);
      await value.scrollIntoViewIfNeeded();
      const layout = await value.evaluate((element) => {
        // Read text-node rects only: Range.selectNodeContents(container) can also
        // include an inline button's box, which is not an additional text line.
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const lines = [];
        let node;
        while ((node = walker.nextNode())) {
          if (!/\d/.test(node.textContent)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          lines.push(...[...range.getClientRects()].filter((rect) => rect.width > 0));
        }
        const topPositions = new Set(lines.map((rect) => Math.round(rect.top)));
        return {
          fontSize: parseFloat(getComputedStyle(element).fontSize),
          lines: topPositions.size,
          inside: lines.every((rect) => rect.left >= -1 && rect.right <= innerWidth + 1),
        };
      });
      expect(layout.fontSize, testId + ' remains readable at ' + width).toBeGreaterThanOrEqual(18);
      expect(layout.lines, testId + ' remains one unbroken monetary amount').toBe(1);
      expect(layout.inside, testId + ' is not clipped outside the viewport').toBe(true);
    }
    const uncontained = await main(page).getByRole('table').evaluateAll((tables) => tables.flatMap((table) => {
      if (table.getBoundingClientRect().width <= innerWidth) return [];
      for (let parent = table.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowX;
        if (['auto', 'scroll'].includes(overflow) && parent.clientWidth < parent.scrollWidth && parent.getBoundingClientRect().right <= innerWidth + 1) return [];
      }
      return [table.textContent.slice(0, 100)];
    }));
    expect(uncontained, 'wide tables scroll locally instead of stretching the page').toEqual([]);
    await navigate(page, '销售管理');
    await button(main(page), '新建销售订单').click();
    const box = await modal(page).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    await expect(field(modal(page), '合同金额')).toBeEditable();
    await page.keyboard.press('Escape');
    await expect(modal(page)).toBeHidden();
  }
});

test('U1-09: current business pages no longer claim that implemented cash and persistence features are future work', async ({ page }) => {
  await loadSample(page);
  const obsolete = /后续阶段可认领|收款将在后续阶段登记|文件仅保存在当前演示会话/;
  for (const module of ['工作台', '客户管理', '销售管理', '采购管理', '出运管理', '结汇管理', '收款管理', '付款管理', '出口结算', '财务看板']) {
    await navigate(page, module);
    await expect.soft(main(page), module + ': copy describes current behavior').not.toContainText(obsolete);
  }
  await openRecord(page, '销售管理', saleNumber);
  await expect.soft(main(page)).not.toContainText(obsolete);
  await navigate(page, '销售管理');
  await button(main(page), '新建销售订单').click();
  await expect.soft(modal(page)).not.toContainText(obsolete);
});
