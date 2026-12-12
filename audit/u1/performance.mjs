import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { log } from 'node:console';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { cpus, platform, release, tmpdir } from 'node:os';
import process from 'node:process';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { URL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { chromium } from '@playwright/test';

/* global window, document, PerformanceObserver, performance, requestAnimationFrame, cancelAnimationFrame, getComputedStyle, innerWidth, innerHeight, devicePixelRatio, scrollY, scrollTo, screen, fetch */

const [product, fixtureDir, outputDir] = process.argv.slice(2);
if (!product || !fixtureDir || !outputDir) {
  throw new Error('用法：node audit/u1/performance.mjs <产品目录> <样本目录> <结果目录> [--headed]');
}
const headed = process.argv.includes('--headed');
const rafDiagnostic = process.argv.includes('--raf-diagnostic');
const candidatePath = resolve(product);
const output = resolve(outputDir);
const port = Number(process.env.U1_PERF_PORT ?? '4385');
const url = `http://127.0.0.1:${port}`;
const viewport = { width: 1440, height: 900 };
const profile = await mkdtemp(join(tmpdir(), 'tf-u1-chrome-'));
const pressFixture = await readFile(join(fixtureDir, 'pressure-backup.json'));
const ledger = JSON.parse(await readFile(join(fixtureDir, 'pressure-manifest.json'), 'utf8'));
assert.equal(createHash('sha256').update(pressFixture).digest('hex'), ledger.sha256);
assert.ok(ledger.approvedOrders >= 300 && ledger.rawReceipts + ledger.rawPayments >= 500);
await mkdir(output, { recursive: true });

const readEnv = (command, args = []) => {
  try { return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
};
const host = platform() === 'darwin' ? {
  osVersion: readEnv('sw_vers'),
  display: JSON.parse(readEnv('python3', [fileURLToPath(new URL('display-macos.py', import.meta.url))]) ?? 'null'),
  power: readEnv('pmset', ['-g']), powerSource: readEnv('pmset', ['-g', 'batt']),
} : {};
const report = {
  measuredVersion: process.env.U1_PERF_REVISION ?? readEnv('git', ['-C', candidatePath, 'rev-parse', 'HEAD']),
  time: new Date().toISOString(),
  environment: { platform: platform(), kernel: release(), processor: cpus()[0]?.model, logicalCores: cpus().length,
    node: process.version, headed, viewport, configuredDpr: 1, browserCpuThrottling: 'none', browserNetworkThrottling: 'none',
    font: 'same host system fonts', colorScheme: 'light', rafDiagnostic, ...host },
  fixture: ledger, errors: [], samples: [],
};
const gzipTrace = promisify(gzip);
const traceCategories = ['-*', 'toplevel', 'benchmark', 'blink.user_timing', 'cc', 'viz', 'gpu',
  'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
  'disabled-by-default-devtools.timeline.stack', 'latencyInfo'];

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
const record = (page, name) => main(page).getByRole('link', { name, exact: true });
const nav = (page, route) => page.locator(`nav a[href="#/${route}"]`);
const tabHeading = { sales: '销售管理', receipts: '收款管理', settlement: '出口结算', dashboard: '财务看板', receivables: '结汇管理' };

async function go(page, route) {
  await nav(page, route).click();
  await main(page).getByRole('heading', { name: tabHeading[route], exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
}

async function importPressure(page) {
  await button(page, '演示数据').click();
  await field(modal(page), '演示备份文件').setInputFiles({ name: 'u1-perf-synthetic.json', mimeType: 'application/json', buffer: pressFixture });
  await button(modal(page), '导入并替换').click();
  await modal(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('[data-testid="demo-save-status"]').textContent === '已保存');
}

async function sample(page, scenario, stage) {
  await button(page, '演示数据').click();
  await field(modal(page), '演示场景').selectOption(scenario);
  await field(modal(page), '场景阶段').selectOption(stage);
  await button(modal(page), '载入样例').click();
  await modal(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('[data-testid="demo-save-status"]').textContent === '已保存');
}

function monetaryValue(display) {
  return Number(display.replace(/[^\d.-]/g, ''));
}

async function amount(page, testId, expected) {
  const element = main(page).getByTestId(testId);
  await element.waitFor();
  const display = await element.innerText();
  assert.equal(monetaryValue(display), expected, testId);
  return display;
}

async function trace(cdp, name, job) {
  await cdp.send('Tracing.start', { transferMode: 'ReturnAsStream', categories: traceCategories.join(',') });
  try { return await job(); }
  finally {
    const tracingComplete = new Promise((done) => cdp.once('Tracing.tracingComplete', done));
    await cdp.send('Tracing.end');
    const { stream, dataLossOccurred } = await tracingComplete;
    const chunks = [];
    let result;
    do {
      result = await cdp.send('IO.read', { handle: stream });
      chunks.push(Buffer.from(result.data, result.base64Encoded ? 'base64' : 'utf8'));
    } while (!result.eof);
    await cdp.send('IO.close', { handle: stream });
    await writeFile(join(output, `${name}.json.gz`), await gzipTrace(Buffer.concat(chunks)));
    if (dataLossOccurred) report.errors.push({ trace: name, detail: 'CDP trace dropped events' });
  }
}

async function installObservers(page) {
  await page.addInitScript(() => {
    const entries = { longtask: [], 'layout-shift': [], event: [] };
    for (const type of Object.keys(entries)) {
      if (PerformanceObserver.supportedEntryTypes.includes(type)) {
        new PerformanceObserver((batch) => entries[type].push(...batch.getEntries().map((entry) => ({
          startTime: entry.startTime, duration: entry.duration, name: entry.name,
          value: entry.value, hadRecentInput: entry.hadRecentInput, interactionId: entry.interactionId,
          attribution: entry.attribution?.map(({ name, containerType, containerSrc }) => ({ name, containerType, containerSrc })),
          shiftedElements: entry.sources?.map(({ node }) => node?.id || node?.tagName),
        })))).observe({ type, buffered: true, ...(type === 'event' ? { durationThreshold: 16 } : {}) });
      }
    }
    window.u1Metrics = { entries, actions: {}, scrolls: {} };
  });
}

async function arm(page, rule) {
  await page.evaluate(({ label, eventType, selector, contains, absent, expectedRows }) => {
    const complete = () => {
      const target = document.querySelector(selector);
      if (absent) return !target || target.hidden || target.getClientRects().length === 0;
      return !!target && target.getClientRects().length > 0 && (!contains ||
        target.textContent.includes(contains) || target.getAttribute('aria-label') === contains) &&
        (expectedRows === undefined || target.querySelectorAll('tbody tr').length === expectedRows);
    };
    document.addEventListener(eventType, (event) => {
      const before = document.querySelector('main')?.getBoundingClientRect().top + scrollY;
      const source = event.target instanceof window.Element ? event.target.tagName : String(event.target);
      performance.mark(`U1:${label}:input`);
      const sample = (now) => {
        if (complete() || now - event.timeStamp > 3000) {
          performance.mark(`U1:${label}:feedback`);
          window.u1Metrics.actions[label] = {
            happened: complete(), browserMs: now - event.timeStamp, source, startMs: event.timeStamp,
            fixedLayoutShiftPx: document.querySelector('main')?.getBoundingClientRect().top + scrollY - before,
          };
        } else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    }, { once: true, capture: true });
  }, rule);
}

async function timing(page, rule, perform) {
  await arm(page, { eventType: 'click', ...rule });
  const start = performance.now();
  await perform();
  await page.waitForFunction((label) => window.u1Metrics.actions[label], rule.label);
  const data = await page.evaluate((label) => window.u1Metrics.actions[label], rule.label);
  return { ...data, driverMs: performance.now() - start };
}

async function continuousScroll(page, cdp, name) {
  await page.evaluate(({ name, diagnostic }) => {
    performance.mark(`U1:${name}:begin`);
    const start = performance.now();
    const rowCount = document.querySelectorAll('tbody tr').length;
    let latestTime;
    let frame;
    const intervals = [];
    let firstScroll;
    let lastScroll;
    const startY = scrollY;
    const onScroll = () => { firstScroll ??= performance.now(); lastScroll = performance.now(); };
    const tick = (ts) => {
      if (latestTime != null) intervals.push(ts - latestTime);
      latestTime = ts;
      frame = requestAnimationFrame(tick);
    };
    if (diagnostic) {
      document.addEventListener('scroll', onScroll, { passive: true });
      frame = requestAnimationFrame(tick);
    }
    window.u1Metrics.scrolls[name] = () => {
      if (diagnostic) {
        cancelAnimationFrame(frame);
        document.removeEventListener('scroll', onScroll);
      }
      performance.mark(`U1:${name}:end`);
      return { startMs: start, endMs: performance.now(), startY, scrollDelta: scrollY - startY,
        scrollEventDurationMs: diagnostic ? lastScroll - firstScroll : null, intervals, rowCount };
    };
  }, { name, diagnostic: rafDiagnostic });
  await cdp.send('Input.synthesizeScrollGesture', { x: 960, y: 620, yDistance: -5300, speed: 970, gestureSourceType: 'mouse', preventFling: true });
  const sample = await page.evaluate((name) => window.u1Metrics.scrolls[name](), name);
  assert.ok(!rafDiagnostic || sample.scrollEventDurationMs >= 5000, `Actual scroll events must span >=5s (${JSON.stringify({
    ms: sample.scrollEventDurationMs, delta: sample.scrollDelta, rowCount: sample.rowCount,
  })})`);
  assert.ok(sample.scrollDelta > 4000 && sample.endMs - sample.startMs >= 5000, `List scrolled ${sample.scrollDelta}px`);
  const sorted = [...sample.intervals].sort((a, b) => a - b);
  return { ...sample, gestureElapsedMs: sample.endMs - sample.startMs,
    ...(rafDiagnostic ? { rafP95Ms: sorted[Math.floor(sorted.length * 0.95)], rafMaxMs: sorted.at(-1),
      rafOver33ms: sorted.filter((interval) => interval > 33.34).length } : {}) };
}

async function pressureRun(page, cdp, prefix) {
  const actions = {};
  await go(page, 'sales');
  assert.equal(await main(page).locator('tbody tr').count(), ledger.approvedOrders);
  await page.evaluate(() => scrollTo(0, 0));
  const orders = await continuousScroll(page, cdp, `${prefix}:order-scroll`);
  const target = record(page, ledger.traceOrder);
  await target.scrollIntoViewIfNeeded();
  const before = await target.evaluate((link) => ({ top: link.getBoundingClientRect().top, y: scrollY }));
  actions.openOrder = await timing(page, { label: `${prefix}:open-order`, selector: 'main h1', contains: '订单详情' }, () => target.click());
  await main(page).getByRole('heading', { name: '订单详情', exact: true }).waitFor();
  const detailY = await page.evaluate(() => scrollY);
  const payment = record(page, ledger.tracePayment);
  const receipt = record(page, ledger.traceReceipt);
  await receipt.scrollIntoViewIfNeeded();
  assert.match(await receipt.locator('xpath=ancestor::tr').innerText(), /¥240\.00/);
  assert.match(await payment.locator('xpath=ancestor::tr').innerText(), /¥90\.00/);
  const receivable = record(page, ledger.traceReceivable);
  await receivable.first().click();
  await main(page).getByRole('heading', { name: '结汇详情', exact: true }).waitFor();
  assert.match(await record(page, ledger.traceReceipt).first().locator('xpath=ancestor::tr').innerText(), /¥210\.00/);
  assert.match(await record(page, ledger.tracePayment).first().locator('xpath=ancestor::tr').innerText(), /¥90\.00/);
  await record(page, ledger.traceReceipt).first().click();
  await main(page).getByRole('heading', { name: '收款详情', exact: true }).waitFor();
  assert.match(await main(page).innerText(), /U1-PERF-IN-0040/);
  await page.goBack();
  await page.goBack();
  await main(page).getByRole('heading', { name: '订单详情', exact: true }).waitFor();
  actions.returnOrder = await timing(page, { label: `${prefix}:return-order`, selector: 'main h1', contains: '销售管理' },
    () => main(page).getByRole('link', { name: /返回销售管理/ }).click());
  const after = await target.evaluate((link) => ({ top: link.getBoundingClientRect().top, y: scrollY, focused: link === document.activeElement }));
  const search = main(page).getByRole('searchbox');
  actions.filter = await timing(page, { label: `${prefix}:sales-filter`, eventType: 'input', selector: '[data-filter-results]',
    contains: 'U1-PERF-S-0299', expectedRows: 1 }, () => search.fill('U1-PERF-S-0299'));
  assert.equal(await main(page).locator('tbody tr').count(), 1);
  actions.clear = await timing(page, { label: `${prefix}:sales-clear`, selector: '[data-filter-results]', expectedRows: 300 },
    () => button(main(page), '清除筛选').click());
  actions.dashboard = await timing(page, { label: `${prefix}:dashboard`, selector: '#cash-movements', expectedRows: 600 }, () => nav(page, 'dashboard').click());
  assert.equal(await page.locator('#cash-movements tbody tr').count(), ledger.rawReceipts + ledger.rawPayments);
  await amount(page, 'actual-receipts', ledger.receiptCny);
  await amount(page, 'actual-payments', ledger.paymentCny);
  await amount(page, 'cash-balance', ledger.netCny);
  await page.evaluate(() => scrollTo(0, 0));
  const funds = await continuousScroll(page, cdp, `${prefix}:funds-scroll`);
  const cashLink = page.locator('#cash-movements').getByRole('link', { name: ledger.traceReceipt, exact: true });
  await cashLink.click();
  await main(page).getByRole('heading', { name: '收款详情', exact: true }).waitFor();
  await record(page, ledger.traceOrder).click();
  await main(page).getByRole('heading', { name: '订单详情', exact: true }).waitFor();
  return { orders, funds, actions, before, detailY, after };
}

async function openSampleRecord(page, route, name) {
  await go(page, route);
  await record(page, name).click();
}

async function sampleRun(page, prefix) {
  const checkpoints = [];
  const actions = {};
  const aStages = [
    ['prepayment', 30000, 30000, 0], ['receivable_ready', 30000, 30000, 0],
    ['settled', 98000, 69000, 35000], ['stale', 98000, 71000, 33000], ['updated', 98000, 71000, 33000],
  ];
  for (const [stage, receipts, payments, net] of aStages) {
    await sample(page, 'A', stage);
    actions[`dashboard-${stage}`] = await timing(page, { label: `${prefix}:dashboard-${stage}`, selector: '[data-testid="cash-balance"]' },
      () => nav(page, 'dashboard').click());
    const seen = [await amount(page, 'cash-receipts', receipts), await amount(page, 'cash-payments', payments), await amount(page, 'cash-balance', net)];
    if (stage === 'prepayment' || stage === 'receivable_ready') {
      await openSampleRecord(page, 'sales', 'DEMO-D6-A');
      await button(main(page), '提取订单结算').click();
      seen.push(await amount(page, 'settlement-theoretical-refund', 3451.33));
    }
    if (stage === 'stale') {
      await openSampleRecord(page, 'settlement', 'DEMO-D6-A-SET-1');
      seen.push(await amount(page, 'settlement-saved-result', 35000));
      await button(main(page), '重新提取').click();
      seen.push(await amount(page, 'settlement-preview-result', 33000));
    }
    if (stage === 'updated') {
      await openSampleRecord(page, 'settlement', 'DEMO-D6-A-SET-2');
      seen.push(await amount(page, 'settlement-saved-result', 33000));
    }
    checkpoints.push({ scenario: 'A', stage, verifiedAmounts: seen });
  }

  await sample(page, 'B', 'ready');
  await go(page, 'dashboard');
  checkpoints.push({ scenario: 'B', stage: 'ready', verifiedAmounts: [await amount(page, 'cash-receipts', 100000),
    await amount(page, 'cash-payments', 51000), await amount(page, 'cash-balance', 49000)] });
  await go(page, 'receipts');
  const bLink = main(page).locator('a[href^="#/receipts/"]').first();
  await bLink.click();
  await amount(page, 'receipt-unallocated-amount', 20000);
  await sample(page, 'FX', 'settled');
  await go(page, 'dashboard');
  checkpoints.push({ scenario: 'FX', stage: 'settled', verifiedAmounts: [await amount(page, 'receivable-amount', 67000), await amount(page, 'cash-receipts', 68200)] });
  await go(page, 'receivables');
  await main(page).locator('a[href^="#/receivables/"]').first().click();
  assert.match(await main(page).innerText(), /1,200\.00/);

  await sample(page, 'A', 'settled');
  await openSampleRecord(page, 'settlement', 'DEMO-D6-A-SET-1');
  await record(page, 'DEMO-D6-A-RECEIPT-1').first().click();
  await main(page).getByRole('heading', { name: '收款详情', exact: true }).waitFor();
  const returnLink = main(page).getByRole('link', { name: '返回本次结算', exact: true });
  if (await returnLink.count()) await returnLink.click(); else await page.goBack();
  await amount(page, 'settlement-saved-result', 35000);
  await button(main(page), '重新提取').click();
  await amount(page, 'settlement-preview-result', 35000);
  await field(main(page), '退税乘数').fill('0.08');
  await button(main(page), '添加核算调整').click();
  await field(main(page), '调整金额').fill('-100');
  await field(main(page), '调整原因').fill('U1 合成性能核对');
  actions.preview = await timing(page, { label: `${prefix}:settlement-preview`, selector: '[data-testid="settlement-preview-result"]', contains: '34,900.00' },
    () => button(main(page), '更新预览').click());
  await amount(page, 'settlement-preview-result', 34900);
  await button(main(page), '登记实际退税').click();
  await field(modal(page), '退税流水号').fill('U1-PERF-TAX');
  await field(modal(page), '到账金额').fill('100');
  await field(modal(page), '实际到账日期').fill('2026-07-10');
  actions.tax = await timing(page, { label: `${prefix}:tax-subtask`, selector: 'dialog[open]', absent: true }, () => button(modal(page), '保存退税').click());
  await modal(page).waitFor({ state: 'hidden' });
  assert.equal(await button(main(page), '保存结算').isDisabled(), true);
  const afterTax = await field(main(page), '退税乘数').inputValue();

  await go(page, 'sales');
  actions.longFormOpen = await timing(page, { label: `${prefix}:long-form-open`, selector: 'dialog[open]' },
    () => button(main(page), '新建销售订单').click());
  const editor = modal(page);
  await field(editor, '合同编号').fill('U1-PERF-DRAFT');
  await field(editor, '合同金额').fill('1234');
  await field(editor, '客户合同号').fill('U1-SYNTHETIC-CUSTOMER-CONTRACT');
  for (let index = 0; index < 12; index++) await button(editor, '添加商品明细').click();
  const rows = editor.locator('[data-sale-items] input[name="itemName"]');
  assert.equal(await rows.count(), 12);
  await rows.last().fill('十二行中的最后一行');
  await button(editor, '移除').last().click();
  assert.equal(await rows.count(), 11);
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  await button(main(page), '新建销售订单').click();
  const draftRecovery = await field(editor, '合同编号').inputValue() === 'U1-PERF-DRAFT';
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });

  await go(page, 'receipts');
  const openClose = [];
  const open = button(main(page), '登记收款');
  for (let n = 0; n < 10; n++) {
    const on = await timing(page, { label: `${prefix}:open-${n + 1}`, selector: 'dialog[open]' }, () => open.click({ force: true }));
    const off = await timing(page, { label: `${prefix}:escape-${n + 1}`, eventType: 'keydown', selector: 'dialog[open]', absent: true },
      () => page.keyboard.press('Escape'));
    openClose.push({ open: on.browserMs, close: off.browserMs, visible: on.happened, closed: off.happened });
  }
  await open.click();
  // New and old receipt forms expose a cash-only choice by default.
  await field(editor, '水单编号').fill('U1-PERF-SAVED-IN');
  await field(editor, '客户').selectOption('');
  await field(editor, '付款人名称').fill('U1 合成付款人');
  await field(editor, '未确认原因').fill('稍后核对订单');
  await field(editor, '到账金额').fill('-123.45');
  await field(editor, '实际到账日期').fill('2026-06-12');
  actions.validation = await timing(page, { label: `${prefix}:invalid-amount`, selector: 'dialog [role="alert"]:not([hidden])' },
    () => button(editor, '保存收款').click());
  const invalid = await editor.getByRole('alert').innerText();
  await field(editor, '到账金额').fill('123.45');
  actions.save = await timing(page, { label: `${prefix}:save-receipt`, selector: 'main [data-testid="receipt-unallocated-amount"]', contains: '123.45' },
    () => button(editor, '保存收款').click());
  await amount(page, 'receipt-unallocated-amount', 123.45);
  return { checkpoints, actions, openClose, draftRecovery, afterTax, validationText: invalid };
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values, median: sorted[Math.floor(sorted.length / 2)], worst: sorted.at(-1) };
}

function summarize(samples) {
  const details = {};
  for (const [section, entries] of [['pressure', samples.map((sample) => sample.pressure.actions)],
    ['normal', samples.map((sample) => sample.normal.actions)]]) {
    details[section] = Object.fromEntries(Object.keys(entries[0]).map((name) => [name, {
      browserMs: stats(entries.map((sample) => sample[name].browserMs)),
      playwrightWallClockMs: stats(entries.map((sample) => sample[name].driverMs)),
      allCorrectFeedbackObserved: entries.every((sample) => sample[name].happened),
      outerLayoutShiftPx: entries.map((sample) => sample[name].fixedLayoutShiftPx),
    }]));
  }
  for (const scrolled of ['orders', 'funds']) {
    const runs = samples.map((sample) => sample.pressure[scrolled]);
    const metrics = ['gestureElapsedMs', ...(rafDiagnostic ? ['scrollEventDurationMs', 'rafP95Ms', 'rafMaxMs', 'rafOver33ms'] : [])];
    details[scrolled] = Object.fromEntries(metrics.map((metric) => [metric, stats(runs.map((r) => r[metric]))]));
  }
  details.tenOpenClose = {
    openBrowserMs: stats(samples.map(({ normal }) => Math.max(...normal.openClose.map((e) => e.open)))),
    closeBrowserMs: stats(samples.map(({ normal }) => Math.max(...normal.openClose.map((e) => e.close)))),
  };
  details.longTaskCount = stats(samples.map(({ events }) => events.longtask.length));
  details.longTaskMaxMs = stats(samples.map(({ events }) => Math.max(0, ...events.longtask.map(({ duration }) => duration))));
  details.clsWithoutRecentInput = stats(samples.map(({ events }) => events['layout-shift'].filter((e) => !e.hadRecentInput).reduce((sum, e) => sum + e.value, 0)));
  return details;
}

let server;
let context;
try {
  const vite = join(candidatePath, 'node_modules', 'vite', 'bin', 'vite.js');
  const build = join(profile, 'build');
  execFileSync(process.execPath, [vite, 'build', '--outDir', build], { cwd: candidatePath, stdio: 'inherit' });
  server = spawn(process.execPath, [vite, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--outDir', build],
    { cwd: candidatePath, stdio: 'inherit' });
  let connected = false;
  for (let i = 0; i < 50 && !connected; i++) {
    connected = await fetch(url).then((response) => response.ok, () => false);
    if (!connected) await sleep(150);
  }
  assert.ok(connected, 'Vite production preview did not start');
  const chromeArgs = ['--window-size=1450,925', '--window-position=0,26'];
  if (headed) chromeArgs.push('--app=about:blank');
  context = await chromium.launchPersistentContext(join(profile, 'chrome'), {
    viewport, headless: !headed, executablePath: process.env.U1_CHROME_PATH, deviceScaleFactor: 1, locale: 'zh-CN',
    colorScheme: 'light', reducedMotion: 'no-preference', args: chromeArgs,
    ignoreDefaultArgs: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  const page = context.pages()[0];
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => report.errors.push({ page: String(error) }));
  await installObservers(page);
  await page.goto(url);
  await page.bringToFront();
  await page.evaluate(() => document.fonts.ready);
  const cdp = await context.newCDPSession(page);
  report.environment.browser = await cdp.send('Browser.getVersion');
  report.environment.window = await cdp.send('Browser.getWindowForTarget');
  report.environment.page = await page.evaluate(() => ({ visible: document.visibilityState, focused: document.hasFocus(),
    cssViewport: [innerWidth, innerHeight], dpr: devicePixelRatio, screen: [screen.width, screen.height],
    font: getComputedStyle(document.body).fontFamily,
    supportedObservers: PerformanceObserver.supportedEntryTypes,
  }));
  if (headed) log('Headed window:', JSON.stringify(report.environment.page));
  for (let run = 0; run <= 3; run++) {
    const prefix = run ? `run-${run}` : 'warmup';
    log(`${prefix}: import synthetic pressure backup`);
    await importPressure(page);
    await page.evaluate(() => {
      for (const values of Object.values(window.u1Metrics.entries)) values.length = 0;
    });
    const exercise = await trace(cdp, `${prefix}-devtools`, async () => {
      const pressure = await pressureRun(page, cdp, prefix);
      log(`${prefix}: exercised 300 orders and 600 original cash records`);
      const normal = await sampleRun(page, prefix);
      log(`${prefix}: exercised 7 teaching checkpoints and dialog/validation cases`);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const events = await page.evaluate(() => window.u1Metrics.entries);
      return { run, pressure, normal, events };
    });
    if (run) report.samples.push(exercise);
    else report.warmup = { complete: true, gestureMs: [exercise.pressure.orders.gestureElapsedMs, exercise.pressure.funds.gestureElapsedMs] };
    await writeFile(join(output, 'timings.json'), JSON.stringify(report, null, 2) + '\n');
  }
  report.summary = summarize(report.samples);
  assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
} catch (error) {
  report.errors.push({ run: String(error), stack: error.stack });
  const page = context?.pages()[0];
  if (page) {
    await page.screenshot({ path: join(output, 'capture-error.png') }).catch(() => {});
    await writeFile(join(output, 'capture-error.html'), await page.content().catch(() => ''));
  }
  throw error;
} finally {
  await writeFile(join(output, 'timings.json'), JSON.stringify(report, null, 2) + '\n');
  if (context) await context.close();
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, 'exit');
  }
  await rm(profile, { recursive: true, force: true });
}
