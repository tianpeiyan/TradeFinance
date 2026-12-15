const {test,expect}=require('@playwright/test');
const {readFile}=require('node:fs/promises');
const {CURRENT_BACKUP_VERSION}=require('../fixtures/archive-contract.cjs');

test.use({viewport:{width:1440,height:900}});
test.setTimeout(120000);
const main=page=>page.getByRole('main');
const dialog=page=>page.getByRole('dialog');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});
const link=(scope,name)=>scope.getByRole('link',{name,exact:true});
const nav=(page,name)=>link(page.getByRole('navigation'),name).click();
const customer='R2 合成客户';
const file={name:'r2-contract.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic R2 contract')};

async function sale(page,number,amount,quantity) {
  await nav(page,'销售管理');
  await button(main(page),'新建销售订单').click();
  const form=dialog(page);
  await field(form,'客户').selectOption({label:customer});
  await field(form,'订单号').fill(number);
  await field(form,'合同金额').fill(String(amount));
  await field(form,'币种').selectOption('USD');
  await field(form,'人民币汇率').fill('7');
  if(quantity) {
    await button(form,'添加商品明细').click();
    const row=form.getByTestId('sale-item-row').last();
    await field(row,'商品名称').fill(number+' 合成定制品');
    await field(row,'数量').fill(String(quantity));
    await field(row,'金额').fill(String(amount));
  }
  await field(form,'合同附件').setInputFiles(file);
  await button(form,'提交审批').click();
  await expect(form).toBeHidden();
  await nav(page,'工作台');
  await button(page.getByTestId('approval-row-'+number),'查看').click();
  await button(dialog(page),'通过').click();
  await expect(dialog(page)).toBeHidden();
}

async function source(form,index,number,mode,value){
  const row=form.getByTestId('shipment-source-row').nth(index);
  await expect(row).toBeVisible();
  await field(row,'销售订单').selectOption({label:number});
  // Stable, accessible business input; no prescription of visual layout.
  await field(row,'登记方式').selectOption(mode);
  if(mode==='quantity'){
    const item=field(row,'商品明细');
    await item.selectOption({index:1});
    await field(row,'本次出运数量').fill(String(value));
  }else{
    await field(row,'出运金额').fill(String(value));
  }
}
async function createCombined(page,number,qa,qb){
  await nav(page,'出运管理');
  await button(main(page),'新增出运').click();
  const form=dialog(page);
  await field(form,'出运单号').fill(number);
  await source(form,0,'R2-WEB-A','quantity',qa);
  await button(form,'添加销售订单').click();
  await source(form,1,'R2-WEB-B','quantity',qb);
  await field(form,'交付概述').fill('合成分批交付');
  await field(form,'出运附件').setInputFiles(file);
  await button(form,'保存').click();
  await expect(form).toBeHidden();
}
async function open(page,area,number){
  await nav(page,area);
  await link(main(page),number).click();
}
async function progress(page,number,shipped,remaining){
  await open(page,'销售管理',number);
  await expect(main(page).getByTestId('shipment-progress-shipped')).toContainText(shipped);
  await expect(main(page).getByTestId('shipment-progress-remaining')).toContainText(remaining);
}
async function exportBackup(page){
  await button(page,'演示数据').click();
  const pending=page.waitForEvent('download');
  await button(dialog(page),'导出当前演示').click();
  const download=await pending;
  const bytes=await readFile(await download.path());
  expect(JSON.parse(bytes.toString('utf8')).schemaVersion).toBe(CURRENT_BACKUP_VERSION);
  await page.keyboard.press('Escape');
  return bytes;
}
async function importBackup(page,bytes){
  await button(page,'演示数据').click();
  await field(dialog(page),'演示备份文件').setInputFiles({name:'r2-backup.json',mimeType:'application/json',buffer:bytes});
  await button(dialog(page),'导入并替换').click();
  await expect(dialog(page)).toBeHidden();
}

test('R2 T06–T09/T30 | boss creates two sales, combines shipments twice, validates progress, restores a backup and keeps ordinary entry simple',async({page,browser},info)=>{
  await page.goto('/');
  await nav(page,'客户管理');
  await button(main(page),'新建往来单位').click();
  await field(dialog(page),'单位名称').fill(customer);
  await button(dialog(page),'保存').click();
  await sale(page,'R2-WEB-A',10000,100);
  await sale(page,'R2-WEB-B',5000,50);
  await createCombined(page,'R2-WEB-1',40,30);
  await open(page,'出运管理','R2-WEB-1');
  const detail=main(page);
  await expect(detail).toContainText('7,000.00');
  const rows=detail.getByTestId('shipment-source-detail-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({hasText:'R2-WEB-A'})).toContainText('4,000.00');
  await expect(rows.filter({hasText:'R2-WEB-B'})).toContainText('3,000.00');
  // R3 replaces the temporary R2 restriction with a safe source-line entry.
  const combined=button(detail,'生成结汇单');
  await expect(combined).toBeEnabled();
  await combined.click();
  const arForm=dialog(page);
  const orderRows=arForm.getByTestId('receivable-order-row');
  await expect(orderRows).toHaveCount(2);
  await expect(orderRows.filter({hasText:'R2-WEB-A'})).toContainText('4,000.00');
  await expect(orderRows.filter({hasText:'R2-WEB-B'})).toContainText('3,000.00');
  await button(arForm,'取消').click();
  await expect(arForm).toBeHidden();
  await progress(page,'R2-WEB-A','4,000.00','6,000.00');
  await progress(page,'R2-WEB-B','3,000.00','2,000.00');
  await createCombined(page,'R2-WEB-2',60,20);
  await progress(page,'R2-WEB-A','10,000.00','0.00');
  await progress(page,'R2-WEB-B','5,000.00','0.00');

  // No SKU / no extra rows: use the preselected order entry.
  await sale(page,'R2-WEB-MANUAL',10000,0);
  await open(page,'销售管理','R2-WEB-MANUAL');
  await button(main(page),'新增出运').click();
  const form=dialog(page);
  await field(form,'出运单号').fill('R2-WEB-M1');
  await field(form,'出运金额').fill('2500');
  await field(form,'交付概述').fill('定制货物按金额登记');
  await button(form,'保存').click();
  await expect(form).toBeHidden();
  await progress(page,'R2-WEB-MANUAL','2,500.00','7,500.00');
  await button(main(page),'新增出运').click();
  await field(form,'出运单号').fill('R2-WEB-BAD');
  await field(form,'出运金额').fill('7500.01');
  await field(form,'交付概述').fill('合成超额校验');
  await button(form,'保存').click();
  await expect(form).toBeVisible();
  await expect(field(form,'出运金额')).toHaveValue('7500.01');
  await field(form,'出运金额').fill('7500');
  await button(form,'保存').click();
  await expect(form).toBeHidden();
  await progress(page,'R2-WEB-MANUAL','10,000.00','0.00');
  const bytes=await exportBackup(page);
  await page.reload();
  await progress(page,'R2-WEB-A','10,000.00','0.00');
  const ctx=await browser.newContext();
  try{
    const fresh=await ctx.newPage();
    await fresh.goto(new URL(page.url()).origin);
    await importBackup(fresh,bytes);
    await open(fresh,'出运管理','R2-WEB-2');
    await expect(main(fresh).getByTestId('shipment-source-detail-row')).toHaveCount(2);
    await expect(main(fresh)).toContainText('8,000.00');
    await nav(fresh,'财务看板');
    await fresh.getByRole('tab',{name:'当前往来',exact:true}).click();
    await expect(main(fresh).getByTestId('shipped-amount')).toContainText('175,000.00');
    await expect(main(fresh).getByTestId('receivable-amount')).toContainText('0.00');
    await fresh.getByRole('tab',{name:'期间收支',exact:true}).click();
    await expect(main(fresh).getByTestId('actual-receipts')).toContainText('0.00');
    await expect(main(fresh).getByTestId('actual-payments')).toContainText('0.00');
    await info.attach('restored-finance',{body:await fresh.screenshot({fullPage:true}),contentType:'image/png'});
  }finally{await ctx.close();}
});
