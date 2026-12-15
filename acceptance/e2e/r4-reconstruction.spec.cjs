const {test,expect}=require('@playwright/test');
const {readFile}=require('node:fs/promises');
const path=require('node:path');
const {CURRENT_BACKUP_VERSION}=require('../fixtures/archive-contract.cjs');

test.use({viewport:{width:1440,height:900}});
test.setTimeout(120000);
const main=page=>page.getByRole('main');
const modal=page=>page.getByRole('dialog');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});
const link=(scope,name)=>scope.getByRole('link',{name,exact:true});
const nav=(page,name)=>link(page.getByRole('navigation'),name).click();
async function open(page,area,number){
  await nav(page,area);await link(main(page),number).first().click();
}
async function seed(page,bytes){
  await page.goto('/');
  await button(page,'演示数据').click();
  await field(modal(page),'演示备份文件').setInputFiles({name:'r4-synthetic.json',mimeType:'application/json',buffer:bytes});
  await button(modal(page),'导入并替换').click();
  await expect(modal(page)).toBeHidden();
}
async function backup(page){
  await button(page,'演示数据').click();
  const download=page.waitForEvent('download');
  await button(modal(page),'导出当前演示').click();
  const bytes=await readFile(await (await download).path());
  await page.keyboard.press('Escape');
  await expect(modal(page)).toBeHidden();
  return bytes;
}
async function absent(page){
  for(const label of ['退税除数','退税乘数','退税核对说明']) await expect(field(main(page),label)).toHaveCount(0);
  await expect(main(page).getByTestId('settlement-theoretical-refund')).toHaveCount(0);
  await expect(main(page).locator('[data-refund-difference]')).toHaveCount(0);
}
async function save(page,number,value){
  await expect(main(page).getByTestId('settlement-preview-result')).toHaveText(value);
  await absent(page);
  await button(main(page),'保存结算').click();
  await field(modal(page),'结算单号').fill(number);
  await field(modal(page),'结算日期').fill('2026-12-15');
  await button(modal(page),'保存结算').click();
  await expect(modal(page)).toBeHidden();
  await expect(main(page).getByTestId('settlement-saved-result')).toHaveText(value);
  await absent(page);
}

test('R4 T20-T23 | actual refund entry, stale extraction, two order settlements and saved V1 after V2',async({page,browser},info)=>{
  const {buildV1,collectMiddle,addTail,saveVersion}=await import('../fixtures/r4-world.mjs');
  const w=buildV1();
  collectMiddle(w);
  const av1=saveVersion(w.s,w.a,'R4-A-V1');
  const bv1=saveVersion(w.s,w.b,'R4-B-V1');
  expect([av1.result,bv1.result]).toEqual([23580,7660]);
  // Real upstream API provides the later bank receipt, goods and direct costs;
  // the new actual refund, extraction, save and history traversal are UI actions.
  addTail(w,{includeRefund:false});
  await seed(page,Buffer.from(JSON.stringify(await w.s.exportDemoState())));
  await open(page,'出口结算','R4-A-V1');
  await expect(main(page).getByTestId('settlement-saved-result')).toHaveText('¥23,580.00');
  await expect(main(page)).toContainText('待更新');
  await button(main(page),'重新提取').click();
  await expect(main(page).getByTestId('settlement-preview-result')).toHaveText('¥27,680.00');
  await absent(page);
  await button(main(page),'登记实际退税').click();
  const form=modal(page);
  await field(form,'退税单号').fill('R4-TAX-A-2');
  await field(form,'收款金额').fill('500');
  await field(form,'收款日期').fill('2026-12-15');
  await field(form,'备注').fill('Synthetic subsequent actual refund');
  await form.getByText('银行信息与凭证',{exact:true}).click();
  await field(form,'退税到账凭证').setInputFiles({name:'r4-tax-receipt.txt',mimeType:'text/plain',buffer:Buffer.from('R4 actual refund evidence')});
  await button(form,'保存退税').click();
  await expect(form).toBeHidden();
  await expect(button(main(page),'保存结算')).toBeDisabled();
  await button(main(page),'重新提取').click();
  await save(page,'R4-A-V2','¥28,180.00');
  await info.attach('a-v2',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  await open(page,'出口结算','R4-B-V1');
  await expect(main(page).getByTestId('settlement-saved-result')).toHaveText('¥7,660.00');
  await button(main(page),'重新提取').click();
  await save(page,'R4-B-V2','¥14,760.00');
  await nav(page,'财务看板');
  await expect(page.getByTestId('cash-balance')).toHaveText('¥42,340.00');
  const bytes=await backup(page);
  expect(JSON.parse(bytes.toString('utf8')).schemaVersion).toBe(CURRENT_BACKUP_VERSION);
  const context=await browser.newContext();
  try{
    const fresh=await context.newPage();
    await seed(fresh,bytes);
    await open(fresh,'出口结算','R4-A-V1');
    await expect(main(fresh).getByTestId('settlement-saved-result')).toHaveText('¥23,580.00');
    await open(fresh,'出口结算','R4-B-V1');
    await expect(main(fresh).getByTestId('settlement-saved-result')).toHaveText('¥7,660.00');
    await open(fresh,'出口结算','R4-A-V2');
    await expect(main(fresh).getByTestId('settlement-saved-result')).toHaveText('¥28,180.00');
    await absent(fresh);
    await nav(fresh,'财务看板');
    await expect(fresh.getByTestId('cash-balance')).toHaveText('¥42,340.00');
  }finally{await context.close();}
  const {createSession}=await import('../../src/demo-acceptance-adapter.mjs');
  const reader=createSession();await reader.importDemoState(JSON.parse(bytes.toString('utf8')));
  expect(reader.listSettlements(w.a).map(x=>x.result)).toEqual([23580,28180]);
  expect(reader.listSettlements(w.b).map(x=>x.result)).toEqual([7660,14760]);
  expect(reader.listReceipts()).toHaveLength(3);
  expect(reader.listActualPayments()).toHaveLength(7);
  expect(reader.listTaxReceipts()).toHaveLength(3);
  const refund=reader.listTaxReceipts(w.a).find(x=>x.number==='R4-TAX-A-2');
  expect(await refund.attachments[0].text()).toBe('R4 actual refund evidence');
});

test('R4 T23/T24 | historical V4 comparison remains readable while a new settlement uses actual refunds only',async({page},info)=>{
  const bytes=await readFile(path.join(__dirname,'../fixtures/r4/legacy-v4-settlements.json'));
  await seed(page,bytes);
  await open(page,'出口结算','R4-OLD-V2');
  await expect(main(page).getByTestId('settlement-saved-result')).toHaveText('¥25,880.00');
  await expect(main(page).getByTestId('settlement-theoretical-refund')).toHaveText('¥18,080.00');
  await main(page).locator('summary').filter({hasText:'查看结算明细'}).click();
  await expect(main(page)).toContainText('Historical custom parameters');
  await expect(main(page).locator('[data-refund-difference]')).toHaveText('¥7,680.00');
  await info.attach('legacy-parameters',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  await button(main(page),'重新提取').click();
  await save(page,'R4-NEW-ACTUAL','-¥37,400.00');
  await open(page,'出口结算','R4-OLD-V1');
  await expect(main(page).getByTestId('settlement-saved-result')).toHaveText('¥24,980.00');
  await expect(main(page).getByTestId('settlement-theoretical-refund')).toHaveText('¥10,400.00');
  const current=await backup(page);
  expect(JSON.parse(current.toString('utf8')).schemaVersion).toBe(CURRENT_BACKUP_VERSION);
  await seed(page,current);
  await open(page,'出口结算','R4-NEW-ACTUAL');
  await expect(main(page).getByTestId('settlement-saved-result')).toHaveText('-¥37,400.00');
  await absent(page);
});
