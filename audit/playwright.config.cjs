/* global __dirname */
const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: '.',
  testMatch: /ui-(baseline|reference)\.spec\.cjs/,
  timeout: 175000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: '../audit-results',
  reporter: [['list'], ['html', { outputFolder: '../audit-report', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    actionTimeout: 5000,
    navigationTimeout: 10000,
    trace: 'on',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173',
    cwd: require('node:path').resolve(__dirname, '..'),
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 30000,
  },
});
