const { test, expect } = require('@playwright/test');

const viewports = [
  { width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 390, height: 844 },
];

async function attachAndCheck(testInfo, observations, label) {
  for (const { key, image, documentOverflow, dialogOverflow, critical } of observations) {
    expect.soft(documentOverflow, key + ' page overflow').toBeLessThanOrEqual(1);
    expect.soft(dialogOverflow, key + ' dialog overflow').toBeLessThanOrEqual(1);
    expect.soft(critical.filter(({ visible }) => !visible), key + ' amounts visible').toEqual([]);
    await testInfo.attach(key, { path: image, contentType: 'image/png' });
  }
  await testInfo.attach('layout', { path: testInfo.outputPath('visual', label + '-layout.json'), contentType: 'application/json' });
}

test.use({ reducedMotion: 'reduce' });
for (const viewport of viewports) {
  test(`U1 visual review at ${viewport.width}×${viewport.height}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const { visualReview } = await import('../../audit/u1/visual.mjs');
    await page.goto('/');
    const observations = await visualReview(page, testInfo.outputPath('visual'), {
      viewport, label: String(viewport.width), representative: viewport.width === 1440,
    });
    await attachAndCheck(testInfo, observations, viewport.width);
  });
}

test('U1 visual review at native 200% browser zoom', async ({ baseURL }, testInfo) => {
  test.setTimeout(90_000);
  const { zoomReview } = await import('../../audit/u1/visual.mjs');
  const observations = await zoomReview(baseURL, testInfo.outputPath('visual'));
  expect(observations.map(({ width }) => width)).toEqual(observations.map(() => 720));
  await attachAndCheck(testInfo, observations, 'zoom200');
});
