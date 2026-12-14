import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { chromium } from '@playwright/test';

/* global document, innerWidth, innerHeight, devicePixelRatio, URL */

const modules = [
  ['workbench', '工作台'], ['dashboard', '财务看板'], ['customers', '客户管理'], ['sales', '销售管理'],
  ['purchasing', '采购管理'], ['shipping', '出运管理'], ['receivables', '结汇管理'], ['receipts', '收款管理'],
  ['payments', '付款管理'], ['settlement', '出口结算'],
];
const details = [
  ['sales', 'DEMO-D6-A'], ['purchasing', 'DEMO-D6-A-PURCHASE-1'], ['shipping', 'DEMO-D6-A-SHIPMENT'],
  ['receivables', 'DEMO-D6-A-RECEIVABLE'], ['receipts', 'DEMO-D6-A-RECEIPT-1'], ['payments', 'DEMO-D6-A-PAY-2'],
  ['settlement', 'DEMO-D6-A-SET-1'], ['settlement', 'DEMO-D6-A-SET-2'],
];
const forms = [
  ['customers', '新建往来单位'], ['sales', '新建销售订单'], ['purchasing', '新增采购'], ['shipping', '新增出运'],
  ['receivables', '新建结汇单'], ['receipts', '登记收款'], ['payments', '新建付款申请'], ['payments', '登记付款'],
  ['settlement', '发起结算'],
];

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
const main = (page) => page.getByRole('main');
const modal = (page) => page.getByRole('dialog');
async function navigate(page, key) {
  const [, name] = modules.find(([module]) => module === key);
  const link = page.getByRole('navigation').getByRole('link', { name, exact: true });
  if (await link.getAttribute('aria-current') !== 'page' || !page.url().endsWith('#/' + key)) {
    await link.click();
    await page.waitForURL('**/#/' + key);
  }
  await main(page).getByRole('heading', { name, exact: true, level: 1 }).waitFor();
}

async function sample(page, scenario, stage) {
  await button(page, '演示数据').click();
  await field(modal(page), '演示场景').selectOption(scenario);
  await field(modal(page), '场景阶段').selectOption(stage);
  await button(modal(page), '载入样例').click();
  await modal(page).waitFor({ state: 'hidden' });
  await page.getByTestId('demo-save-status').filter({ hasText: /^已保存$/ }).waitFor();
}

async function capture(page, output, key) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const image = join(output, key + '.png');
  await page.screenshot({ path: image, animations: 'disabled' });
  const layout = await page.evaluate(() => {
    const critical = [...document.querySelectorAll('main .metric strong')].flatMap((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      const lines = [...range.getClientRects()];
      if (!element.textContent.trim()) return [];
      return [{ value: element.textContent.trim(), lines: new Set(lines.map((line) => Math.round(line.top))).size,
        right: Math.round(rect.right), visible: rect.left >= -1 && rect.right <= innerWidth + 1 }];
    });
    const dialog = document.querySelector('dialog[open]');
    return {
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      documentOverflow: document.documentElement.scrollWidth - innerWidth,
      dialogOverflow: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
      pageHeading: document.querySelector('main h1')?.textContent?.trim(), critical,
      wideTables: [...document.querySelectorAll('.table-wrap')].filter((item) => item.scrollWidth > item.clientWidth).length,
    };
  });
  return { key, image, ...layout };
}

export async function visualReview(page, output, { viewport, label = 'zoom200', representative = false } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  await mkdir(output, { recursive: true });
  const observations = [];
  const shot = async (name) => observations.push(await capture(page, output, label + '-' + name));
  await sample(page, 'A', 'updated');
  // Retired placeholders must remain absent from both navigation and tools.
  for (const route of ['customs', 'permissions']) {
    if (await page.locator('a[href="#/' + route + '"]').count()) throw new Error('Unexpected placeholder: ' + route);
    await page.goto('/#/' + route);
    await page.waitForURL('**/#/workbench');
    await shot('return-from-' + route);
  }
  for (const [route] of modules) {
    await navigate(page, route);
    await shot(route);
  }
  for (const [route, number] of representative ? details : details.filter(([route]) => route === 'sales' || route === 'settlement').slice(0, 2)) {
    await navigate(page, route);
    if (route === 'payments') {
      // The fixed D6 payment is identified here by its bank reference.
      await main(page).getByRole('searchbox', { name: '搜索', exact: true }).fill(number);
      await button(main(page), '查询').click();
    }
    await main(page).getByRole('link', { name: number, exact: true }).first().click();
    await page.waitForURL((url) => url.hash.split('/').length === 3);
    await shot(number);
  }
  for (const [route, title] of representative ? forms : forms.filter(([route]) => route === 'sales' || route === 'receipts')) {
    await navigate(page, route);
    await button(main(page), title).click();
    await modal(page).waitFor();
    await shot('form-' + route + '-' + title);
    await page.keyboard.press('Escape');
    await modal(page).waitFor({ state: 'hidden' });
  }
  if (representative) {
    for (const [route, number, title] of [
      ['sales', 'DEMO-D6-A', '登记收款'],
      ['shipping', 'DEMO-D6-A-SHIPMENT', '补充船务信息'],
      ['receivables', 'DEMO-D6-A-RECEIVABLE', '调整应收'],
    ]) {
      await navigate(page, route);
      await main(page).getByRole('link', { name: number, exact: true }).click();
      await button(main(page), title).click();
      await modal(page).waitFor();
      await shot('form-detail-' + route + '-' + title);
      await page.keyboard.press('Escape');
      await modal(page).waitFor({ state: 'hidden' });
    }
    await button(page, '演示数据').click();
    await shot('demo-tools');
    await page.keyboard.press('Escape');
    await page.locator('.toolbox summary').click();
    await button(page, '教学任务卡').click();
    await shot('teaching');
    await page.keyboard.press('Escape');
    for (const [scenario, stage, route, number] of [
      ['A', 'prepayment', 'sales', 'DEMO-D6-A'], ['A', 'receivable_ready', 'receivables', 'DEMO-D6-A-RECEIVABLE'],
      ['A', 'settled', 'settlement', 'DEMO-D6-A-SET-1'], ['A', 'stale', 'settlement', 'DEMO-D6-A-SET-1'],
      ['B', 'ready', 'receipts', 'DEMO-D6-BC-RECEIPT'], ['FX', 'settled', 'receivables', 'DEMO-D6-FX-RECEIVABLE'],
    ]) {
      await sample(page, scenario, stage);
      await navigate(page, route);
      await main(page).getByRole('link', { name: number, exact: true }).click();
      await page.waitForURL((url) => url.hash.split('/').length === 3);
      await shot([scenario, stage, route].join('-'));
      if (scenario === 'A' && stage === 'stale') {
        await navigate(page, 'workbench');
        await shot('workbench-sources-changed');
      }
    }
  }
  await writeFile(join(output, label + '-layout.json'), JSON.stringify(observations, (key, value) => key === 'image' ? undefined : value, 2));
  return observations;
}

export async function zoomReview(url, output) {
  const temporary = await mkdtemp(join(tmpdir(), 'tradefinance-u1-zoom-'));
  const extension = join(temporary, 'extension');
  await mkdir(extension);
  // Browser zoom uses the Chrome tabs API, so layout reflows at 200%.
  await writeFile(join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3, version: '1', name: 'TradeFinance visual audit zoom', permissions: ['tabs'],
    background: { service_worker: 'worker.js' },
  }));
  await writeFile(join(extension, 'worker.js'), 'chrome.runtime.onInstalled.addListener(() => {});\n');
  const context = await chromium.launchPersistentContext(join(temporary, 'profile'), {
    channel: 'chromium', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce',
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  try {
    const page = context.pages()[0];
    await page.goto(url);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const zoom = await worker.evaluate(async (address) => {
      const chrome = globalThis.chrome;
      const [tab] = await chrome.tabs.query({ url: new URL(address).origin + '/*' });
      await chrome.tabs.setZoom(tab.id, 2);
      return chrome.tabs.getZoom(tab.id);
    }, url);
    if (zoom !== 2 || await page.evaluate(() => innerWidth) !== 720) throw new Error('Unable to establish native reflow at 200% zoom.');
    return await visualReview(page, output);
  } finally {
    await context.close();
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , url, output] = process.argv;
  if (!url || !output) throw new Error('Usage: node audit/u1/visual.mjs <running Vite URL> <evidence directory>');
  const layouts = await zoomReview(url, output);
  const broken = layouts.filter((item) => item.documentOverflow > 1 || item.dialogOverflow > 1 || item.critical.some((value) => !value.visible));
  process.stdout.write(JSON.stringify({ zoom: 2, screenshots: layouts.length, broken: broken.map((item) => item.key) }) + '\n');
  if (broken.length) process.exitCode = 1;
}
