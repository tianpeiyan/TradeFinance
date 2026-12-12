/* global document, innerWidth */
const { test, expect } = require('@playwright/test');
const { writeFile } = require('node:fs/promises');

async function settledScreenshot(page, options) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const animations = document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
  });
  await page.screenshot(options);
}

test('design reference screenshots and interaction states', async ({ page }, info) => {
  const observations = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/docs/ui/ui-reference.html');
  await expect(page.locator('.reference-banner')).toContainText('设计参考');
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({width, height: width === 390 ? 844 : 900});
    for (const view of ['workbench', 'order', 'settlement']) {
      await page.locator('nav').locator('[data-view="' + view + '"]').click();
      await settledScreenshot(page, {path: info.outputPath('reference-' + view + '-' + width + '.png'), fullPage: true});
      const layout = await page.evaluate(() => ({width:innerWidth, documentWidth:document.documentElement.scrollWidth}));
      observations.push({width, view, layout});
      expect(layout.documentWidth).toBeLessThanOrEqual(width + 1);
    }
  }
  await page.setViewportSize({width:1440, height:900});
  await page.locator('[data-action="save"]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await settledScreenshot(page, {path:info.outputPath('reference-save-dialog.png')});
  await page.getByRole('dialog').getByRole('button', {name:'保存结算', exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('填写的编号和日期已保留');
  await settledScreenshot(page, {path:info.outputPath('reference-error-preserved.png')});
  await page.getByRole('button', {name:'重试保存', exact:true}).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('#view')).toContainText('第 2 版');
  await settledScreenshot(page, {path:info.outputPath('reference-saved-with-history.png'),fullPage:true});
  await page.emulateMedia({reducedMotion:'reduce'});
  for (let index=0;index<5;index++) {
    await page.getByRole('button',{name:'教学任务卡',exact:true}).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  expect(errors).toEqual([]);
  await writeFile(info.outputPath('reference-observations.json'),JSON.stringify({observations,errors},null,2));
});
