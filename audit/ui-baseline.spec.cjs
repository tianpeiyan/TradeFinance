/* global process, Buffer, window, document, location, scrollX, scrollY, innerWidth, innerHeight, PerformanceObserver, matchMedia, performance, scrollBy, scrollTo, requestAnimationFrame, getComputedStyle */
/*
 * Read-only product audit: synthetic business changes exist only in this fresh
 * browser context. This is an evidence recorder, not a new business acceptance
 * gate. Captured failures remain in observations.json and are not silently
 * converted into product passes. Essential app/sample boot failures fail the run.
 *
 * Performance numbers are browser scheduling diagnostics, NOT displayed FPS.
 * No application/private session internals are used. The large fixture is built
 * by the exported business API then imported through the same visible UI.
 */
const { test, expect } = require('@playwright/test');
const { writeFile } = require('node:fs/promises');

const nav = (page, route) => page.locator(`nav a[href="#/${route}"]`);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const modal = (page) => page.getByRole('dialog');
const main = (page) => page.getByRole('main');
const routes = ['workbench', 'dashboard', 'customers', 'sales', 'purchasing', 'shipping', 'customs', 'receivables', 'receipts', 'payments', 'settlement', 'permissions'];

async function close(page) {
  if (await modal(page).isVisible()) await page.keyboard.press('Escape');
}
async function sample(page, stage = 'settled', scenario = 'A') {
  await close(page);
  await button(page, '演示数据').click();
  await field(modal(page), '演示场景').selectOption(scenario);
  await field(modal(page), '场景阶段').selectOption(stage);
  await button(modal(page), '载入样例').click();
  await expect(modal(page)).toBeHidden();
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存', { timeout: 15000 });
}
async function focusState(page) {
  return page.evaluate(() => ({
    hash: location.hash, scrollX, scrollY,
    active: { tag: document.activeElement?.tagName, id: document.activeElement?.id,
      text: document.activeElement?.textContent?.trim().slice(0, 100), name: document.activeElement?.getAttribute('name') },
    viewport: { width: innerWidth, height: innerHeight },
    documentWidth: document.documentElement.scrollWidth,
    documentHeight: document.documentElement.scrollHeight,
    openDialogs: document.querySelectorAll('dialog[open]').length,
  }));
}

test('current UI state-change evidence and scheduling baseline', async ({ page, browser }, testInfo) => {
  const report = {
    kind: 'tradefinance-ui-baseline', revision: process.env.AUDIT_BASE_SHA || '22150c496fff0802433570b93ef2186dd0fb24c9',
    recordedAt: new Date().toISOString(), browser: browser.version(),
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    environment: { headless: true, platform: process.platform, cpuThrottling: 'none' },
    limitations: ['RAF intervals measure main-thread scheduling, not presented frame rate.',
      'Headless CI does not certify Apple-like visual quality or physical display smoothness.',
      'Screenshots and recorded observations require independent human/agent interpretation.'],
    observations: [], screenshots: [], consoleErrors: [], pageErrors: [],
  };
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()); });
  let sequence = 0;
  async function shot(name, fullPage = false) {
    const filename = `${String(++sequence).padStart(2, '0')}-${name}.png`;
    const path = testInfo.outputPath(filename);
    await page.screenshot({ path, fullPage, animations: 'allow' });
    report.screenshots.push({ filename, ...(await focusState(page)) });
  }
  async function record(name, body) {
    const started = Date.now();
    try {
      const data = await body();
      report.observations.push({ name, status: 'recorded', elapsedMs: Date.now() - started, data });
    } catch (error) {
      report.observations.push({ name, status: 'capture-error', elapsedMs: Date.now() - started, error: String(error) });
      await close(page).catch(() => {});
    }
  }
  async function go(route) {
    await close(page);
    await nav(page, route).click();
    await expect(main(page)).toBeVisible();
  }
  async function detail(route, selector = `a[href^="#/${route}/"]`) {
    await go(route);
    const link = main(page).locator(selector).first();
    if (!await link.count()) return { unavailable: true };
    const text = await link.innerText();
    await link.click();
    return { text, ...(await focusState(page)) };
  }
  await page.addInitScript(() => {
    window.__uiBaseline = { longTasks: [], layoutShifts: [] };
    for (const [type, key] of [['longtask', 'longTasks'], ['layout-shift', 'layoutShifts']]) {
      try { new PerformanceObserver(list => list.getEntries().forEach(entry => {
        window.__uiBaseline[key].push({ startTime: entry.startTime, duration: entry.duration,
          value: entry.value, hadRecentInput: entry.hadRecentInput });
      })).observe({ type, buffered: true }); } catch { /* Unsupported entry types are reported below. */ }
    }
  });
  try {
    await page.goto('/');
    await expect(main(page)).toBeVisible();
    await shot('empty-workbench-1440', true);
    await go('sales');
    await shot('empty-sales-1440');
    await sample(page);
    await shot('sample-a-workbench-1440', true);

    for (const route of routes) await record(`route:${route}`, async () => {
      await go(route);
      await shot(`route-${route}-1440`, ['dashboard'].includes(route));
      return { text: (await main(page).innerText()).slice(0, 13000), ...(await focusState(page)) };
    });

    for (const route of ['sales', 'purchasing', 'shipping', 'receivables', 'receipts', 'payments', 'settlement']) {
      await record(`detail:${route}`, async () => {
        const result = await detail(route);
        if (!result.unavailable) await shot(`detail-${route}-1440`, ['sales', 'settlement'].includes(route));
        return result;
      });
    }
    await record('detail:actual-payment', async () => {
      const result = await detail('payments', 'a[href^="#/payments/actual-"]');
      if (!result.unavailable) await shot('detail-actual-payment-1440', true);
      return result;
    });
    await record('detail:customer', async () => {
      await go('customers');
      await main(page).getByRole('button', { name: '查看', exact: true }).first().click();
      await shot('detail-customer-dialog-1440');
      const text = await modal(page).innerText();
      await close(page);
      return { text };
    });

    const forms = [
      ['customers', '新建客户'], ['sales', '新建销售订单'], ['purchasing', '新增采购'],
      ['shipping', '新增出运'], ['receivables', '新建结汇'], ['receipts', '登记收款'],
      ['payments', '新建付款申请'], ['payments', '补录实际付款'], ['settlement', '发起结算'],
    ];
    for (const [route, name] of forms) await record(`open-close:${name}`, async () => {
      await go(route);
      await button(main(page), name).click();
      const opened = await focusState(page);
      await shot(`form-${route}-${name}-1440`);
      const text = await modal(page).innerText();
      await close(page);
      return { opened, closed: await focusState(page), text };
    });

    await record('demo-management-and-teaching', async () => {
      await button(page, '演示数据').click();
      await shot('demo-management-1440');
      await button(modal(page), '导入并替换').click();
      await shot('demo-import-error-1440');
      const error = await modal(page).getByRole('alert').innerText();
      await close(page);
      await button(page, '教学任务卡').click();
      await shot('teaching-card-1440');
      await close(page);
      return { importWithoutFileError: error };
    });

    await record('filter:nonempty-to-no-results', async () => {
      await go('sales');
      const input = main(page).getByRole('searchbox');
      await input.fill('BASELINE-NO-SUCH-CONTRACT');
      await expect(main(page)).toContainText('暂无匹配的销售订单');
      const focus = await focusState(page);
      await shot('search-no-results-1440');
      await button(main(page), '清除筛选').click();
      return { focus, recoveredCount: await main(page).locator('tbody tr').count() };
    });

    await record('dirty-sale-form:escape-and-reopen', async () => {
      await go('sales');
      await button(main(page), '新建销售订单').click();
      await field(modal(page), '合同编号').fill('UIBASE-UNSAVED');
      await field(modal(page), '合同金额').fill('2345');
      await shot('sale-dirty-before-escape-1440');
      await page.keyboard.press('Escape');
      const afterEscape = await focusState(page);
      if (await modal(page).isVisible()) return { afterEscape, guarded: true, text: await modal(page).innerText() };
      await button(main(page), '新建销售订单').click();
      const reopened = { number: await field(modal(page), '合同编号').inputValue(), amount: await field(modal(page), '合同金额').inputValue() };
      await close(page);
      return { afterEscape, reopened };
    });

    await record('sale-form:validation-error-correct-and-save', async () => {
      await go('sales');
      await button(main(page), '新建销售订单').click();
      await field(modal(page), '客户').selectOption({ index: 1 });
      await field(modal(page), '合同编号').fill('UIBASE-SAVED-DRAFT');
      await field(modal(page), '合同金额').fill('0');
      await button(modal(page), '保存草稿').click();
      const invalid = { focus: await focusState(page), alerts: await modal(page).getByRole('alert').allTextContents(),
        fields: await modal(page).locator('[aria-invalid="true"]').count() };
      await shot('sale-amount-error-1440');
      await field(modal(page), '合同金额').fill('1234');
      await button(modal(page), '保存草稿').click();
      await expect(modal(page)).toBeHidden();
      await shot('sale-save-success-1440');
      return { invalid, saved: await focusState(page), notice: await page.locator('[data-notice]').innerText() };
    });

    await sample(page);
    await record('settlement:unapplied-options-and-tax-dialog', async () => {
      await detail('settlement');
      await button(main(page), '重新提取').click();
      await field(main(page), '退税乘数').fill('0.08');
      await button(main(page), '添加核算调整').click();
      await field(main(page), '调整金额').fill('-100');
      await field(main(page), '调整原因').fill('未更新预览的审查草稿');
      const before = { multiplier: await field(main(page), '退税乘数').inputValue(), adjustmentRows: await main(page).locator('[data-settlement-adjustment]').count() };
      await shot('settlement-unapplied-options-1440');
      await button(main(page), '登记实际退税').click();
      await field(modal(page), '退税流水号').fill('UIBASE-TAX');
      await field(modal(page), '到账金额').fill('100');
      await button(modal(page), '保存退税').click();
      await expect(modal(page)).toBeHidden();
      const after = { multiplier: await field(main(page), '退税乘数').inputValue(), adjustmentRows: await main(page).locator('[data-settlement-adjustment]').count(),
        saveDisabled: await button(main(page), '保存结算').isDisabled(), text: (await main(page).innerText()).slice(0, 500) };
      await shot('settlement-after-tax-context-1440');
      return { before, after };
    });

    await sample(page, 'stale');
    await record('source-changed:saved-settlement', async () => {
      await detail('settlement');
      await shot('settlement-stale-1440', true);
      return { text: (await main(page).innerText()).slice(0, 1800) };
    });

    await record('viewport:1280', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      for (const route of ['workbench', 'dashboard', 'sales']) {
        await go(route);
        await shot(`route-${route}-1280`);
      }
      await button(main(page), '新建销售订单').click();
      await shot('sale-form-1280');
      const result = await focusState(page);
      await close(page);
      return result;
    });
    await record('viewport:390-overflow-smoke', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await go('dashboard');
      await shot('dashboard-390');
      return await page.evaluate(() => ({
        width: innerWidth, documentWidth: document.documentElement.scrollWidth,
        overflowing: [...document.querySelectorAll('main,header,.sidebar,.metrics,.panel,.filters')].map(el => ({
          tag: el.tagName, class: el.className, left: el.getBoundingClientRect().left,
          right: el.getBoundingClientRect().right, client: el.clientWidth, scroll: el.scrollWidth,
        })).filter(el => el.left < -1 || el.right > innerWidth + 1 || el.scroll > el.client + 1),
      }));
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await record('reduced-motion:open-close-and-navigation', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await go('sales');
      await button(main(page), '新建销售订单').click();
      const result = await page.evaluate(() => ({
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        animations: document.getAnimations().map(a => ({ playState: a.playState, timing: a.effect?.getTiming(), keyframes: a.effect?.getKeyframes() })),
      }));
      await shot('reduced-motion-sale-form-1440');
      await close(page);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      return result;
    });

    await record('stress:300-related-approved-sales', async () => {
      // Public, exported business APIs create a valid archive. Import is through UI.
      const fixture = await page.evaluate(async () => {
        const { createSession } = await import('/src/demo-session.mjs');
        const session = createSession();
        const customerId = session.createCustomer({ name: 'UI压力测试合成客户', type: 'customer', code: 'UIBASE-STRESS-C' });
        for (let index = 0; index < 300; index++) {
          const id = session.createSale({ customerId, number: 'UIBASE-' + String(index + 1).padStart(4, '0'),
            amount: '10000', currency: 'CNY', rate: 1, date: '2026-12-01' }, { submit: true });
          session.approveSale(id);
        }
        return JSON.stringify(await session.exportDemoState());
      });
      await button(page, '演示数据').click();
      await field(modal(page), '演示备份文件').setInputFiles({ name: 'synthetic-ui-stress-300.json', mimeType: 'application/json', buffer: Buffer.from(fixture) });
      await button(modal(page), '导入并替换').click();
      await expect(modal(page)).toBeHidden();
      await go('sales');
      await expect(main(page).locator('tbody tr')).toHaveCount(300);
      await shot('stress-sales-300-top-1440');
      const samples = [];
      // One warm-up + three measured scroll sequences, each ~0.7 seconds.
      for (let run = 0; run < 4; run++) {
        const metrics = await page.evaluate(async () => {
          const started = performance.now();
          const frames = [];
          let last;
          await new Promise(resolve => {
            function frame(now) {
              if (last !== undefined) frames.push(now - last);
              last = now;
              scrollBy(0, 56);
              if (now - started < 700) requestAnimationFrame(frame); else resolve();
            }
            requestAnimationFrame(frame);
          });
          const sorted = [...frames].sort((a, b) => a - b);
          return { started, ended: performance.now(), frameCount: frames.length, intervalsMs: frames,
            p50Ms: sorted[Math.floor(sorted.length * 0.5)], p95Ms: sorted[Math.floor(sorted.length * 0.95)],
            maxMs: sorted.at(-1), over33ms: frames.filter(n => n > 33.34).length,
            longTasks: window.__uiBaseline.longTasks.filter(t => t.startTime >= started),
            layoutShifts: window.__uiBaseline.layoutShifts.filter(t => t.startTime >= started) };
        });
        if (run) samples.push(metrics);
        await page.evaluate(() => scrollTo(0, 0));
      }
      const target = main(page).getByRole('link', { name: 'UIBASE-0040', exact: true });
      await target.scrollIntoViewIfNeeded();
      await target.focus();
      const beforeDetail = await focusState(page);
      await target.click();
      const inDetail = await focusState(page);
      await main(page).getByRole('link', { name: '← 返回销售管理', exact: true }).click();
      const afterReturn = await focusState(page);
      await shot('stress-list-return-1440');
      const input = main(page).getByRole('searchbox');
      const began = Date.now();
      await input.fill('UIBASE-0299');
      await expect(main(page).locator('tbody tr')).toHaveCount(1);
      const searchWallClockMs = Date.now() - began;
      await shot('stress-filter-one-result-1440');
      return { orders: 300, fixtureBytes: Buffer.byteLength(fixture), samples, beforeDetail, inDetail, afterReturn,
        searchWallClockMs, searchTimingIncludes: 'Playwright driver + fill + product debounce + assertion polling; not INP',
        performanceClaim: 'RAF scheduling and Long Task diagnostics only; not presented FPS' };
    });

    await record('computed-style-and-animation-inventory', async () => {
      await go('dashboard');
      return page.evaluate(() => ({
        supportedPerformanceEntries: PerformanceObserver.supportedEntryTypes,
        styleSample: ['body', 'h1', '.page-subtitle', '.panel-description', 'th', 'td', '.button', '.nav-link', '.metric-value'].map(selector => {
          const el = document.querySelector(selector); if (!el) return { selector, absent: true };
          const s = getComputedStyle(el);
          return { selector, fontSize: s.fontSize, lineHeight: s.lineHeight, color: s.color, backgroundColor: s.backgroundColor,
            transition: s.transition, animation: s.animation, fontVariantNumeric: s.fontVariantNumeric };
        }),
        animationRules: [...document.styleSheets].flatMap(sheet => { try { return [...sheet.cssRules].filter(rule =>
          /transition|animation|prefers-reduced-motion/.test(rule.cssText)).map(rule => rule.cssText); } catch { return []; } }),
        diagnostics: window.__uiBaseline,
      }));
    });
  } finally {
    report.completedAt = new Date().toISOString();
    report.captureErrors = report.observations.filter(item => item.status === 'capture-error').length;
    const path = testInfo.outputPath('observations.json');
    await writeFile(path, JSON.stringify(report, null, 2));
    await testInfo.attach('UI baseline observations', { path, contentType: 'application/json' });
  }
});
