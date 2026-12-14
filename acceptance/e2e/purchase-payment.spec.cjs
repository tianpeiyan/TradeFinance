const {test,expect}=require('@playwright/test');
const nav=(page,name)=>page.getByRole('navigation').getByRole('link',{name,exact:true});
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const label=(scope,name)=>scope.getByLabel(name,{exact:true});
const role=(page,name)=>label(page,'当前身份').selectOption({label:name});
const file={name:'synthetic-contract.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic demo only')};
async function customer(page,name,code,type){
  await nav(page,'客户管理').click();await btn(page,'新建往来单位').click();
  await label(page,'单位名称').fill(name);await label(page,'单位代码').fill(code);
  await label(page.getByRole('dialog'),'往来类型').selectOption({label:type});await btn(page,'保存').click();
}
async function approve(page,number){
  await nav(page,'工作台').click();
  const row=page.getByTestId('approval-row-'+number);
  await expect(row).toBeVisible();
  await btn(row,'查看').click();
  await btn(page,'通过').click();
  await expect(row).toHaveCount(0);
}
async function numberEquals(page,id,value){
  const metric=page.getByTestId(id);
  await expect(metric).toBeVisible();
  await expect.poll(async()=>Number((await metric.innerText()).replace(/[¥￥,\s]/g,''))).toBe(value);
}
test('D2: order → purchase → workbench approval → payment application → actual payment → linked finance',async({page})=>{
  await page.goto('/');await role(page,'老板');if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await btn(page,'重置演示').click();await role(page,'员工A');
  await customer(page,'D2演示客户','D2-EC','客户');
  await customer(page,'D2演示供应商','D2-ES','供应商');
  await nav(page,'销售管理').click();await btn(page,'新建销售订单').click();
  await label(page,'客户').selectOption({label:'D2演示客户'});
  await label(page,'订单号').fill('DEMO-D2-E2E');
  await label(page,'合同金额').fill('100000');
  await label(page,'币种').selectOption({label:'CNY'});
  await label(page,'合同附件').setInputFiles(file);
  await btn(page,'提交审批').click();
  await role(page,'老板');await approve(page,'DEMO-D2-E2E');
  await role(page,'员工A');await nav(page,'销售管理').click();
  await page.getByTestId('sales-row-DEMO-D2-E2E').getByRole('link',{name:'DEMO-D2-E2E',exact:true}).click();

  // D2 test names identify real accessible operations, not a specific layout.
  await btn(page,'新增采购').click();
  const purchase=page.getByRole('dialog');
  await expect(purchase).toContainText('DEMO-D2-E2E');
  await label(purchase,'供应商').selectOption({label:'D2演示供应商'});
  await label(purchase,'采购合同号').fill('DEMO-D2-E2E-1');
  await label(purchase,'合同金额').fill('50000');
  await label(purchase,'币种').selectOption({label:'CNY'});
  await label(purchase,'采购内容').fill('演示货物');
  await label(purchase,'合同附件').setInputFiles(file);
  await btn(purchase,'提交审批').click();
  await role(page,'老板');await approve(page,'DEMO-D2-E2E-1');
  await nav(page,'财务看板').click();await numberEquals(page,'actual-payments',0);

  await role(page,'员工A');await nav(page,'采购管理').click();
  const row=page.getByTestId('purchase-row-DEMO-D2-E2E-1');
  await expect(row).toContainText('通过');
  await row.getByRole('link',{name:'DEMO-D2-E2E-1',exact:true}).click();
  await btn(page,'申请付款').click();
  const payment=page.getByRole('dialog');
  // Purchase, supplier and sales order are carried over; user must not reselect them.
  await expect(payment).toContainText('DEMO-D2-E2E-1');
  await expect(payment).toContainText('D2演示供应商');
  await expect(payment).toContainText('DEMO-D2-E2E');
  await label(payment,'申请单号').fill('DEMO-D2-PAY');
  await label(payment,'用途').fill('采购首款');
  await label(payment,'申请金额').fill('20000');
  await btn(payment,'提交审批').click();

  await role(page,'老板');await approve(page,'DEMO-D2-PAY');
  await nav(page,'财务看板').click();await numberEquals(page,'actual-payments',0);
  await nav(page,'工作台').click();
  const pending=page.getByTestId('pending-payment-DEMO-D2-PAY');
  await expect(pending).toBeVisible();
  async function pay(value){
    await btn(pending,'登记付款').click();
    const modal=page.getByRole('dialog');
    await label(modal,'付款金额').fill(String(value));
    await label(modal,'付款日期').fill('2026-06-01');
    await btn(modal,'保存付款').click();
  }
  await pay(8000);
  await expect(pending).toContainText(/12,000|12000/);
  await nav(page,'财务看板').click();await numberEquals(page,'actual-payments',8000);
  await nav(page,'工作台').click();await pay(12000);
  await expect(pending).toHaveCount(0);
  await nav(page,'财务看板').click();await numberEquals(page,'actual-payments',20000);
  await nav(page,'销售管理').click();
  await page.getByTestId('sales-row-DEMO-D2-E2E').getByRole('link',{name:'DEMO-D2-E2E',exact:true}).click();
  await page.locator('summary').filter({ hasText: '收支与余额' }).click();
  await numberEquals(page,'actual-payments',20000);
  await expect(page.getByRole('main')).toContainText('DEMO-D2-E2E-1');
  await expect(page.getByRole('main')).toContainText('DEMO-D2-PAY');
  await role(page,'员工A');await nav(page,'付款管理').click();
  await expect(page.getByTestId('payment-row-DEMO-D2-PAY')).toContainText('已付');
  await role(page,'员工B');await nav(page,'付款管理').click();
  await expect(page.getByTestId('payment-row-DEMO-D2-PAY')).toHaveCount(0);
});
