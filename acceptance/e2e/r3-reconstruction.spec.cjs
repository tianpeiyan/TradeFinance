const {test,expect}=require('@playwright/test');
const {readFile}=require('node:fs/promises');
const path=require('node:path');
const {CURRENT_BACKUP_VERSION}=require('../fixtures/archive-contract.cjs');

test.use({viewport:{width:1440,height:900}});
test.setTimeout(120000);
const main=page=>page.getByRole('main');
const form=page=>page.getByRole('dialog');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});
const link=(scope,name)=>scope.getByRole('link',{name,exact:true});
const nav=(page,name)=>link(page.getByRole('navigation'),name).click();
const group=(scope,n)=>scope.getByRole('group',{name:'订单分配 '+n,exact:true});
const customer='R3 WEB 合成客户',date='2026-12-15',usd={date,currency:'USD',rate:7};
const proof={name:'r3-bank.txt',mimeType:'text/plain',buffer:Buffer.from('R3 synthetic bank evidence')};

async function importBackup(page,bytes) {
  await page.goto('/');
  await button(page,'演示数据').click();
  await field(form(page),'演示备份文件').setInputFiles({name:'r3-backup.json',mimeType:'application/json',buffer:bytes});
  await button(form(page),'导入并替换').click();
  await expect(form(page)).toBeHidden();
}
async function exportBackup(page) {
  await button(page,'演示数据').click();
  const next=page.waitForEvent('download');
  await button(form(page),'导出当前演示').click();
  const bytes=await readFile(await (await next).path());
  expect(JSON.parse(bytes.toString('utf8')).schemaVersion).toBe(CURRENT_BACKUP_VERSION);
  await page.keyboard.press('Escape');
  await expect(form(page)).toBeHidden();
  return bytes;
}
async function open(page,area,number) {
  await nav(page,area);
  await link(main(page),number).click();
}
async function seed(page) {
  const {createSession}=await import('../../src/demo-acceptance-adapter.mjs');
  const s=createSession(),customerId=s.createCustomer({name:customer});
  function sale(number,amount){
    const id=s.createSale({...usd,customerId,number,amount},{submit:true});
    s.approveSale(id);return id;
  }
  const a=sale('R3-WEB-A',10000),b=sale('R3-WEB-B',5000);
  const shipment=(number,aa,bb)=>s.createShipment({...usd,number,description:'合成出运',lines:[
    {saleId:a,mode:'amount',amount:aa},{saleId:b,mode:'amount',amount:bb}
  ]});
  shipment('R3-WEB-S1',4000,3000);
  shipment('R3-WEB-S2',6000,2000);
  await importBackup(page,Buffer.from(JSON.stringify(await s.exportDemoState())));
  return {a,b};
}
const editorRow=(dialog,sale)=>dialog.getByTestId('receivable-order-row').filter({hasText:sale});
const detailRow=(page,sale)=>main(page).getByTestId('receivable-order-detail-row').filter({hasText:sale});
async function adjustment(row,amount,reason){
  await button(row,'添加调整').click();
  await field(row,'调整金额').fill(String(amount));
  await field(row,'调整原因').fill(reason);
}
async function generate(page,shipment,number,first=false){
  await open(page,'出运管理',shipment);
  const entry=button(main(page),'生成结汇单');
  await expect(entry).toBeEnabled();
  await entry.click();
  const dialog=form(page),a=editorRow(dialog,'R3-WEB-A'),b=editorRow(dialog,'R3-WEB-B');
  await expect(a).toBeVisible();await expect(b).toBeVisible();
  await expect(dialog.getByTestId('receivable-order-row')).toHaveCount(2);
  await expect(field(dialog,'发票号码')).toHaveCount(0);
  await expect(field(dialog,'结汇方式')).toHaveCount(0);
  await field(dialog,'结汇单号').fill(number);
  await expect(a).toContainText(first?'4,000.00':'6,000.00');
  await expect(b).toContainText(first?'3,000.00':'2,000.00');
  if(first){
    await adjustment(a,-100,'甲质量扣款');
    await adjustment(b,50,'乙装箱费');
  }
  await button(dialog,'保存草稿').click();
  await expect(dialog).toBeHidden();
  await expect(main(page)).toContainText(first?'6,950.00':'8,000.00');
  await button(main(page),'确认应收').click();
  await button(dialog,'确认应收').click();
  await expect(dialog).toBeHidden();
  await expect(detailRow(page,'R3-WEB-A')).toContainText(first?'3,900.00':'6,000.00');
  await expect(detailRow(page,'R3-WEB-B')).toContainText(first?'3,050.00':'2,000.00');
}
async function selectDue(scope,number,amount){
  const selector=field(scope,'结汇单');
  const option=selector.getByRole('option').filter({hasText:number});
  await expect(option).toHaveCount(1);
  await selector.selectOption(await option.getAttribute('value'));
  await field(scope,'核销金额').fill(String(amount));
}
async function allocate(dialog,index,sale,amount,one,two){
  await button(dialog,'添加订单分配').click();
  const row=group(dialog,index);
  await field(row,'销售订单').selectOption({label:sale});
  await field(row,'分配金额').fill(String(amount));
  await button(row,'添加收款核销').click();
  await selectDue(row.locator('[data-funding-collection]').nth(0),'R3-WEB-AR1',one);
  await button(row,'添加收款核销').click();
  await selectDue(row.locator('[data-funding-collection]').nth(1),'R3-WEB-AR2',two);
}

test('R3 T11/T14/T15 | combined shipment to confirmed receivables and one real bank record across four line targets',async({page,browser},info)=>{
  const {a,b}=await seed(page);
  await generate(page,'R3-WEB-S1','R3-WEB-AR1',true);
  await generate(page,'R3-WEB-S2','R3-WEB-AR2');
  await nav(page,'收款管理');
  await button(main(page),'登记收款').click();
  const dialog=form(page);
  await field(dialog,'客户').selectOption({label:customer});
  await field(dialog,'币种').selectOption('USD');
  await field(dialog,'人民币汇率').fill('7.1');
  await field(dialog,'收款单号').fill('R3-WEB-BANK');
  await field(dialog,'收款金额').fill('9950');
  await field(dialog,'收款日期').fill(date);
  await dialog.getByText('银行信息与凭证',{exact:true}).click();
  await field(dialog,'银行流水号').fill('R3-WEB-BANK-REFERENCE');
  await field(dialog,'收款账户').fill('Synthetic R3 bank');
  await field(dialog,'银行回单').setInputFiles(proof);
  await button(dialog,'关联更多订单或结汇单').click();
  await allocate(dialog,1,'R3-WEB-A',5900,3900,2000);
  await allocate(dialog,2,'R3-WEB-B',4050,3050,1000);
  // Over-collect the last target by one cent. The first three must not be persisted.
  const last=group(dialog,2).locator('[data-funding-collection]').nth(1);
  await field(last,'核销金额').fill('1000.01');
  await button(dialog,'保存收款').click();
  await expect(dialog).toBeVisible();
  await expect(field(last,'核销金额')).toHaveValue('1000.01');
  await field(last,'核销金额').fill('1000');
  await button(dialog,'保存收款').click();
  await expect(dialog).toBeHidden();
  await open(page,'结汇管理','R3-WEB-AR1');
  await expect(main(page).getByTestId('receivable-outstanding-amount')).toContainText('0.00');
  await open(page,'结汇管理','R3-WEB-AR2');
  await expect(detailRow(page,'R3-WEB-A').getByTestId('receivable-line-outstanding')).toContainText('4,000.00');
  await expect(detailRow(page,'R3-WEB-B').getByTestId('receivable-line-outstanding')).toContainText('1,000.00');
  await expect(main(page).getByTestId('receivable-outstanding-amount')).toContainText('5,000.00');
  const bytes=await exportBackup(page);
  const ctx=await browser.newContext();
  try{
    const fresh=await ctx.newPage();
    await importBackup(fresh,bytes);
    await open(fresh,'结汇管理','R3-WEB-AR2');
    await expect(detailRow(fresh,'R3-WEB-A').getByTestId('receivable-line-outstanding')).toContainText('4,000.00');
    await expect(detailRow(fresh,'R3-WEB-B').getByTestId('receivable-line-outstanding')).toContainText('1,000.00');
    await info.attach('restored-receivable',{body:await fresh.screenshot({fullPage:true}),contentType:'image/png'});
  }finally{await ctx.close();}
  // Inspect the actual browser export through the same business session, not mocked data.
  const {createSession}=await import('../../src/demo-acceptance-adapter.mjs');
  const s=createSession();await s.importDemoState(JSON.parse(bytes.toString('utf8')));
  expect(s.listReceipts()).toHaveLength(1);
  const bank=s.listReceipts()[0];
  expect(bank.amount).toBe(9950);
  expect(bank.cnyAmount).toBe(70645);
  expect(bank.allocations.map(row=>[row.saleId,row.amount])).toEqual([[a,5900],[b,4050]]);
  expect(s.listReceivables().flatMap(row=>s.listCollections(row.id))).toHaveLength(4);
  expect(s.getFinancials().actualReceipts).toBe(70645);
});

test('R3 T23/T24 | migrated V3 receivable retains old invoice/method as history and stale draft must be reviewed',async({page},info)=>{
  const bytes=await readFile(path.join(__dirname,'../fixtures/r3/legacy-v3-history.json'));
  await importBackup(page,bytes);
  await open(page,'结汇管理','R3-V3-CONFIRMED');
  await expect(main(page)).toContainText('OLD-INV-47');
  await expect(main(page)).toContainText('OLD-METHOD-47');
  await expect(main(page)).toContainText('520.00');
  await expect(main(page).getByTestId('receivable-outstanding-amount')).toContainText('270.00');
  await open(page,'结汇管理','R3-V3-DRAFT');
  await expect(main(page)).toContainText('160.00');
  await button(main(page),'确认应收').click();
  await button(form(page),'确认应收').click();
  await expect(form(page).getByRole('alert')).toContainText('来源');
  await button(form(page),'取消').click();
  await button(main(page),'重新核对来源').click();
  await expect(field(form(page),'发票号码')).toHaveCount(0);
  await expect(field(form(page),'结汇方式')).toHaveCount(0);
  await expect(form(page).getByRole('status')).toContainText('200.00');
  await button(form(page),'保存核对结果').click();
  await expect(form(page)).toBeHidden();
  await button(main(page),'确认应收').click();
  await button(form(page),'确认应收').click();
  await expect(form(page)).toBeHidden();
  await expect(main(page)).toContainText('200.00');
  await info.attach('historical-draft-rechecked',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});
