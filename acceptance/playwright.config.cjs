const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir:'./e2e', fullyParallel:false, retries:0, workers:1,
  reporter:[['list'],['html',{outputFolder:'../playwright-report',open:'never'}]],
  use:{
    baseURL:'http://127.0.0.1:4173',
    browserName:'chromium',
    headless:true,
    trace:'retain-on-failure',
    screenshot:'only-on-failure',
  },
  webServer:{command:'npm run dev -- --host 127.0.0.1 --port 4173',cwd:require('node:path').resolve(__dirname,'..'),url:'http://127.0.0.1:4173',reuseExistingServer:false,timeout:60000},
});
