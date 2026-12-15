// Playwright reproduction in fresh profiles. Only synthetic business inputs.
import { chromium, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { argv } from 'node:process';
import assert from 'node:assert/strict';
const base=argv[2] || 'http://127.0.0.1:4173';
const root=fileURLToPath(new globalThis.URL('./',import.meta.url));
const out=argv[3] || root+'screens';
mkdirSync(out,{recursive:true});
const browser=await chromium.launch();
const errors=[];
const log=(msg,obj)=>globalThis.console.log(msg,JSON.stringify(obj));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
let page;
const file={name:'demo-contract.txt',mimeType:'text/plain',buffer:Buffer.from('R1 DEMO contract only')};
async function fresh(){
  page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.goto(base);
  await page.locator('main').waitFor();
}
const role=(r,name,scope=page)=>scope.getByRole(r,{name,exact:true});
const click=(name,scope)=>role('button',name,scope).click();
const tab=name=>role('tab',name).click();
const nav=name=>role('link',name,page.getByRole('navigation')).click();
const dialog=()=>page.getByRole('dialog');
const field=name=>dialog().locator('[name="'+name+'"]');
const fill=(name,value)=>field(name).fill(String(value));
const shot=async name=>{
  await page.evaluate(()=>globalThis.document.fonts.ready);
  await page.screenshot({path:out+'/'+name+'.png',fullPage:true,animations:'disabled'});
};
async function saved(){
  await expect(dialog()).toHaveCount(0);
  await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  return page.evaluate(()=>JSON.parse(globalThis.localStorage.getItem('tradefinance.demo.state.v1')));
}
async function approve(number){
  await nav('工作台');
  const row=page.getByTestId('approval-row-'+number);
  await click('查看',row);
  if(number==='DEMO-P') {
    await expect(dialog()).toContainText('未关联销售订单');
    await expect(role('button','通过')).toBeEnabled();
    await shot('02-approval');
  }
  await click('通过');
  await saved();
}
async function party(name,type,bank=false){
  await nav('客户管理');await click('新建往来单位');
  await fill('name',name);
  await field('type').selectOption(type);
  if(bank){
    await fill('accountName','合成账户持有人');
    await fill('accountNumber','DEMO-ACCOUNT-001');
    await fill('bankName','演示银行营业部');
    await shot('01-bank');
  }
  await click('保存');await saved();
}
async function order(number,amount){
  await nav('销售管理');await click('新建销售订单');
  await field('customerId').selectOption({label:'合成海外客户'});
  await fill('number',number);
  await field('currency').selectOption('USD');
  await fill('rate',7);
  await fill('amount',amount);
  await field('attachments').setInputFiles(file);
  await click('提交审批');await saved();await approve(number);
}
async function pay(app,number,amount,method){
  await nav('工作台');
  await click('登记付款',page.getByTestId('pending-payment-'+app));
  await fill('amount',amount);await fill('date','2026-12-03');await fill('number',number);
  if(app==='DEMO-R'){
    await expect(field('paymentMethod')).toHaveValue('现金');
    await expect(field('payeeAccount')).toHaveValue('DEMO-ACCOUNT-001');
    await expect(field('payeeAccountName')).toHaveValue('合成账户持有人');
  }
  await fill('paymentMethod',method);
  if(app==='DEMO-R')await shot('03-payment');
  await click('保存付款');
  return saved();
}
async function purchase(){
  await nav('采购管理');
  await role('link','DEMO-P').click();
}
async function exportFile(label='导出当前演示'){
  await click('演示数据');
  const wait=page.waitForEvent('download');
  await click(label);
  const data=readFileSync(await (await wait).path());
  await click('关闭窗口');
  return data;
}
async function restore(buffer){
  await click('演示数据');
  await page.locator('#demo-backup').setInputFiles({name:'demo.json',mimeType:'application/json',buffer});
  await click('导入并替换');
  return saved();
}
async function checkPhase(phase,orderPayment,waiting) {
  await nav('财务看板');
  await expect(page.getByTestId('actual-payments')).toContainText('18,000.00');
  const company=await page.getByTestId('actual-payments').innerText();
  await shot(phase+'-company');
  await tab('当前往来');
  const panel=page.locator('[data-pane="1"]');
  await expect(panel.getByText('待确定订单归属货款')).toBeVisible();
  const value=panel.getByText('待确定订单归属货款').locator('..');
  await expect(value).toContainText(waiting);
  const pending=await value.innerText();
  await shot(phase+'-waiting');
  await tab('订单结算');
  const row=page.getByRole('row').filter({has:role('link','A')});
  await expect(row.locator('td').nth(3)).toContainText(orderPayment);
  await shot(phase+'-A');
  const data=(await saved()).state.tables;
  assert.equal(data.payments.length,1);
  const p=data.payments[0];
  log(phase,{company,orderPayment:await row.locator('td').nth(3).innerText(),waiting:pending,id:p.id,allocation:p.allocations[0].id,amountCents:p.amountCents,
    rateUnits:p.rateUnits,date:p.date,sale:p.allocations[0].saleId,applicationSale:data.applications[0].lines[0].saleId});
}
try{
  log('Chromium',browser.version());
  await fresh();
  await party('合成供货商','supplier',true);
  await nav('采购管理');await click('新增采购');
  await expect(field('saleId')).toHaveValue('');
  await field('supplierId').selectOption({label:'合成供货商'});
  await fill('number','DEMO-P');await fill('amount',42000);
  await field('attachments').setInputFiles(file);
  await click('提交审批');await saved();await approve('DEMO-P');
  await purchase();await click('申请付款');await fill('number','DEMO-R');
  await fill('paymentMethod','现金');
  await dialog().locator('[data-line-amount]').fill('18000');
  await expect(field('payeeAccount')).toHaveValue('DEMO-ACCOUNT-001');
  await click('提交审批');await saved();await approve('DEMO-R');
  const original=await pay('DEMO-R','DEMO-FK',18000,'银行转账');
  assert.equal(original.state.tables.sales.length,0);
  await page.reload();await saved();await purchase();
  await expect(page.locator('main')).toContainText('24,000.00');
  await shot('04-unbound-purchase');
  await party('合成海外客户','customer');
  await order('A',10000);
  await checkPhase('05-before','¥0.00','18,000.00');
  await purchase();await click('关联销售订单');
  await field('saleId').selectOption({index:1});await shot('06-bind');
  await click('取消');
  assert.equal((await saved()).state.tables.purchases[0].saleId,'');
  await click('关联销售订单');await field('saleId').selectOption({index:1});await click('确认关联');
  const bound=await saved();
  assert.equal(bound.state.tables.purchases[0].saleId,bound.state.tables.sales[0].id);
  const expected=globalThis.structuredClone(original.state.tables.payments[0]);
  expected.allocations[0].saleId=bound.state.tables.sales[0].id;
  assert.deepEqual(bound.state.tables.payments[0],expected);
  await page.reload();await saved();
  await shot('07-bound-purchase');
  await checkPhase('08-after','18,000.00','¥0.00');
  await nav('客户管理');
  await click('查看',page.getByRole('row').filter({hasText:'合成供货商'}));await click('编辑资料');
  await fill('accountNumber','000002');await fill('accountName','新持有人');await fill('bankName','新开户行');
  await click('保存');await saved();
  await nav('付款管理');await role('link','DEMO-FK').click();
  await page.locator('summary').filter({hasText:'银行信息与凭证'}).click();
  await expect(page.locator('main')).toContainText('DEMO-ACCOUNT-001');await shot('09-snapshot');
  await order('B',5000);
  for(const [n,value,method] of [['A',1800,'微信付款'],['B',900,'二维码付款']]){
    await nav('付款管理');await click('新建付款申请');
    await fill('payeeName','临时收款方 '+n);await fill('number','R-'+n);
    await dialog().locator('[data-line-type]').selectOption('direct');
    await dialog().locator('[data-line-sale]').selectOption({label:n});
    await dialog().locator('[data-line-amount]').fill(String(value));
    if(n==='A')await shot('10-manual');
    await click('提交审批');await saved();await approve('R-'+n);
    await pay('R-'+n,'FK-'+n,value,method);
  }
  await nav('付款管理');await click('登记付款');
  await fill('number','FK-C');await fill('payeeName','临时承运人');
  await fill('amount',25);await fill('paymentMethod','自定义支付');
  await click('保存付款');await saved();await page.reload();await saved();
  await nav('付款管理');await shot('11-methods');
  const data=await exportFile();
  const backup=JSON.parse(data);
  assert.equal(backup.schemaVersion,2);
  assert.equal(backup.state.tables.customers.length,2);
  assert.deepEqual(backup.state.tables.payments.map(x=>x.paymentMethod),['银行转账','微信付款','二维码付款','自定义支付']);
  await fresh();await restore(data);await page.reload();
  assert.deepEqual((await saved()).state,backup.state);
  log('R1 download, isolated restore, reload',{sha256:hash(data),payments:backup.state.tables.payments.map(x=>[x.number,x.payeeName,x.paymentMethod,x.amountCents])});
  const v1=readFileSync(root+'synthetic-v1.json');
  await fresh();await restore(v1);await page.reload();const upgraded=await saved();
  assert.equal(upgraded.schemaVersion,2);
  assert.deepEqual(upgraded.state.tables.settlements,JSON.parse(v1).state.tables.settlements);
  assert.deepEqual(await exportFile('下载升级前备份'),v1);
  await nav('付款管理');await expect(page.locator('main')).toContainText('未记录');
  await shot('12-legacy');
  await pay('DEMO-V1-APP','DEMO-CONTINUE',2,'微信付款');
  const next=await exportFile();await fresh();await restore(next);await page.reload();
  const final=await saved();
  assert.deepEqual(final.state,JSON.parse(next).state);
  assert.equal(final.state.tables.payments.at(-1).payeeAccount,'0001');
  log('v1 → v2 → pay remaining 2 → export → new browser → reload',{originalSHA256:hash(v1),exportedSHA256:hash(next),
    versions:final.state.tables.settlements.map(v=>v.result),paymentCount:final.state.tables.payments.length});
  await nav('付款管理');await shot('13-continued');
  assert.deepEqual(errors,[]);
  log('PASS',{errors});
}catch(error){
  log('page errors',errors);
  log('current page',await page.locator('body').innerText());
  await page.screenshot({path:out+'/failure.png',fullPage:true});
  throw error;
}finally{await browser.close();}
