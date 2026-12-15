// R5 one-order journey. Run with node after npm ci, build and Chromium installation.
// The tested application is the working directory's dist. No API seeding or storage writes.
import {createRequire} from 'node:module';
import {mkdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const req=createRequire(resolve('package.json'));
const {chromium,expect}=req('@playwright/test');
const {preview}=await import(pathToFileURL(req.resolve('vite')));
const out=resolve(process.env.R5_OUT || 'test-results/r5-independent');
await mkdir(out,{recursive:true});
const server=await preview({preview:{host:'127.0.0.1',port:0,strictPort:true,open:false}});
const base='http://127.0.0.1:'+server.httpServer.address().port;
const errors=[];
const proof=Buffer.from('R5 synthetic purchase evidence, no customer data');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const link=(scope,name)=>scope.getByRole('link',{name,exact:true}).first();
let browser;
async function run(label,width,height,task){
  const ctx=await browser.newContext({viewport:{width,height},locale:'zh-CN',acceptDownloads:true});
  await ctx.tracing.start({screenshots:true,snapshots:true,sources:false});
  const page=await ctx.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>errors.push(e.message));
  const main=page.getByRole('main'), d=page.getByRole('dialog');
  const nav=name=>link(page.getByRole('navigation'),name).click();
  const open=name=>link(main,name).click();
  const act=name=>button(main,name).click();
  const click=name=>button(d,name).click();
  const field=name=>d.locator('[name="'+name+'"]');
  const fill=(name,value)=>field(name).fill(String(value));
  const done=async name=>{await click(name);await expect(d).toBeHidden()};
  const snap=async name=>page.screenshot({path:resolve(out,label+'-'+name+'.png'),animations:'disabled'});
  const saved=()=>expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
  const exportFile=async()=>{
    await saved();
    await button(page,'演示数据').click();
    const next=page.waitForEvent('download');
    await click('导出当前演示');
    const data=JSON.parse(await readFile(await (await next).path(),'utf8'));
    await page.keyboard.press('Escape');
    await expect(d).toBeHidden();
    assert.equal(data.schemaVersion,5);
    return data;
  };
  const load=async(data,bad=false)=>{
    await button(page,'演示数据').click();
    await d.getByLabel('演示备份文件',{exact:true}).setInputFiles({name:'R5-synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    await click('导入并替换');
    if(bad){
      await expect(d.getByRole('alert')).toContainText('当前记录未改变');
      await snap('rejected');
      await page.keyboard.press('Escape');
    }
    await expect(d).toBeHidden();
    await saved();
  };
  try{
    await page.goto(base);
    await expect(main).toBeVisible();
    return await task({page,main,d,nav,open,act,click,field,fill,done,snap,saved,exportFile,load});
  }catch(error){
    console.error(label, (await page.locator('body').innerText()).slice(-1100));
    await snap('failure');
    throw error;
  }finally{
    await ctx.tracing.stop({path:resolve(out,label+'.zip')});
    await ctx.close();
  }
}

try{
  browser=await chromium.launch({headless:true});
  console.log('Chromium',browser.version());
  const current=await run('blank',1366,768,async({page,main,d,nav,open,act,click,field,fill,done,snap,saved,exportFile})=>{
    const approve=async()=>{await act('处理审批');await done('通过')};
    const sale=async()=>{await nav('销售管理');await open('R5-SALE')};
    await nav('销售管理');await act('新建销售订单');
    await click('新建客户');await fill('name','R5 单单合成客户');await click('保存');
    await field('customerId').selectOption({label:'R5 单单合成客户'});
    await fill('number','R5-SALE');await fill('amount',10000);
    await done('提交审批');await open('R5-SALE');await approve();
    await act('新增采购');await fill('number','R5-PO');await fill('amount',6000);
    await field('attachments').setInputFiles({name:'r5-po.txt',mimeType:'text/plain',buffer:proof});
    await click('新建供应商');await fill('name','R5 合成供应商');await click('保存');
    await expect(field('amount')).toHaveValue('6000');
    await done('提交审批');
    await main.getByRole('tab',{name:'采购',exact:true}).click();
    await open('R5-PO');await approve();
    await act('申请付款');await fill('number','R5-APP');await d.locator('[data-line-amount]').fill('6000');
    await done('提交审批');await open('R5-APP');await approve();
    await act('登记付款');await fill('number','R5-OUT');await fill('amount',6000);await fill('paymentMethod','微信付款');
    await snap('payment');await done('保存付款');
    await sale();await act('新增出运');await fill('number','R5-SHIP');await fill('amount',10000);await done('保存');
    await main.getByRole('tab',{name:'出运与结汇',exact:true}).click();await open('R5-SHIP');
    await act('生成结汇单');await expect(field('shipmentIds')).toBeChecked();
    await expect(field('invoiceNumber')).toHaveCount(0);await expect(field('settlementMethod')).toHaveCount(0);
    await fill('number','R5-AR');await done('保存草稿');
    await act('确认应收');await done('确认应收');
    await act('登记收款');await fill('number','R5-IN');await fill('amount',10000);
    await expect(d).toContainText('保存时核销 ¥10,000.00');
    await snap('receipt');await done('保存收款');
    await expect(main.getByTestId('receivable-outstanding-amount')).toHaveText('¥0.00');
    await sale();await act('提取订单结算');
    await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥4,000.00');
    await act('登记实际退税');await fill('number','R5-TAX');await fill('amount',300);await done('保存退税');
    await expect(button(main,'保存结算')).toBeDisabled();
    await act('重新提取');await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥4,300.00');
    await expect(main.getByTestId('settlement-theoretical-refund')).toHaveCount(0);
    await act('保存结算');await fill('number','R5-SET');await done('保存结算');
    await expect(main.getByTestId('settlement-saved-result')).toHaveText('¥4,300.00');
    await saved();await snap('result');await page.reload();await saved();
    const data=await exportFile(), t=data.state.tables;
    for(const name of ['sales','purchases','applications','shipments','receivables','receipts','payments','taxReceipts','collections','settlements']) assert.equal(t[name].length,1,name);
    assert.equal(t.payments[0].paymentMethod,'微信付款');
    assert.equal(t.settlements[0].result,4300);
    assert.equal(t.settlements[0].refundBasis,'actual');
    assert.equal(t.collections[0].receivableLineId,t.receivables[0].lines[0].id);
    assert.deepEqual(Buffer.from(t.purchases[0].attachments[0].bytes,'base64'),proof);
    console.log('PASS blank 1366x768 through UI, 10000 + 300 - 6000 = 4300. One receipt, one collection, proof intact.');
    return data;
  });
  await run('isolated',1440,900,async({page,main,nav,open,snap,saved,load,exportFile})=>{
    await load(current);await page.reload();await saved();
    await nav('出口结算');await open('R5-SET');
    await expect(main.getByTestId('settlement-saved-result')).toHaveText('¥4,300.00');
    await nav('财务看板');await expect(page.getByTestId('cash-balance')).toHaveText('¥4,300.00');await snap('cash');
    assert.deepEqual((await exportFile()).state,current.state);
    const bad=structuredClone(current);
    bad.state.tables.settlements[0].actualRefund+=1;
    bad.state.tables.settlements[0].result+=1;
    await load(bad,true);await page.reload();await saved();
    assert.deepEqual((await exportFile()).state,current.state);
    console.log('PASS isolated 1440x900 restore, reject actual+result +1, reload matches all IDs, money, relationships and bytes.');
  });
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  await server.close();
}
