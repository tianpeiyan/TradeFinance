const { test, expect } = require('@playwright/test');
// Stable accessible names are the user-facing contract, not prescribed layout or framework.
// data-testid: sales-row-{contract number}, approval-row-{contract number}, effective-contract-amount,
// actual-receipts, actual-payments. Amount may use commas, currency symbol, and two decimals.
const btn = (page,name) => page.getByRole('button',{name,exact:true});
const nav = (page,name) => page.getByRole('navigation').getByRole('link',{name,exact:true});
const role = async (page,name) => page.getByLabel('当前身份').selectOption({label:name});
async function reset(page){await page.goto('/'); await role(page,'老板'); if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await btn(page,'重置演示').click();}
async function customer(page){
  await nav(page,'客户管理').click(); await btn(page,'新建往来单位').click();
  await page.getByLabel('单位名称',{exact:true}).fill('演示客户A');
  await page.getByLabel('单位代码',{exact:true}).fill('DEMO-C001');
  await page.getByRole('dialog').getByLabel('往来类型',{exact:true}).selectOption({label:'客户'});
  await btn(page,'保存').click();
  await expect(page.getByText('演示客户A',{exact:true})).toBeVisible();
}
async function sale(page,number){
  await nav(page,'销售管理').click(); await btn(page,'新建销售订单').click();
  await page.getByLabel('客户',{exact:true}).selectOption({label:'演示客户A'});
  await page.getByLabel('订单号',{exact:true}).fill(number);
  await page.getByLabel('合同金额',{exact:true}).fill('100000');
  await page.getByLabel('币种',{exact:true}).selectOption({label:'CNY'});
  await page.getByLabel('合同附件',{exact:true}).setInputFiles({name:'demo-contract.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic demo only')});
  await btn(page,'提交审批').click();
  await expect(page.getByTestId('sales-row-'+number)).toContainText('待审批');
}
async function amounts(page,amount){
  await nav(page,'财务看板').click();
  for (const [id,value] of [['effective-contract-amount',amount],['actual-receipts',0],['actual-payments',0]]){
    await page.getByRole('tab', { name: id === 'effective-contract-amount' ? '当前往来' : '期间收支' }).click();
    const el=page.getByTestId(id); await expect(el).toBeVisible();
    await expect.poll(async()=>Number((await el.innerText()).replace(/[¥￥,\s]/g,''))).toBe(value);
  }
}
test('employee submits, owner approves from workbench, same session and finance update',async({page})=>{
  await reset(page); await role(page,'员工A'); await customer(page); await sale(page,'DEMO-S001');
  await expect(nav(page,'财务看板')).toHaveCount(0);
  await role(page,'老板'); await amounts(page,0); await nav(page,'工作台').click();
  const row=page.getByTestId('approval-row-DEMO-S001'); await expect(row).toBeVisible();
  await row.getByRole('button',{name:'查看',exact:true}).click();
  await expect(page.getByText('demo-contract.txt',{exact:true})).toBeVisible();
  await btn(page,'通过').click(); await expect(row).toHaveCount(0);
  await amounts(page,100000);
  await nav(page,'销售管理').click(); await expect(page.getByTestId('sales-row-DEMO-S001')).toContainText('通过');
  await page.getByTestId('sales-row-DEMO-S001').getByRole('link',{name:'DEMO-S001',exact:true}).click();
  await expect(page.getByRole('heading',{name:'订单详情'})).toBeVisible();
  await expect(page.getByText('DEMO-S001',{exact:true})).toBeVisible();
  await role(page,'员工A'); await nav(page,'工作台').click(); await expect(page.getByTestId('sales-row-DEMO-S001')).toContainText('通过');
  await role(page,'员工B'); await nav(page,'工作台').click(); await expect(page.getByTestId('sales-row-DEMO-S001')).toHaveCount(0);
});
test('rejection reason visible, contract not effective, explicit reset',async({page})=>{
  await reset(page); await role(page,'员工A'); await customer(page); await sale(page,'DEMO-S002');
  await role(page,'老板'); await nav(page,'工作台').click();
  const row=page.getByTestId('approval-row-DEMO-S002');
  await row.getByRole('button',{name:'查看',exact:true}).click();
  await btn(page,'驳回').click(); await page.getByLabel('驳回原因').fill('请补充合同依据'); await btn(page,'确认驳回').click();
  await expect(row).toHaveCount(0); await amounts(page,0);
  await role(page,'员工A'); await nav(page,'工作台').click();
  await expect(page.getByTestId('sales-row-DEMO-S002')).toContainText('请补充合同依据');
  await role(page,'老板'); if (!await page.locator('.toolbox[open]').count()) await page.locator('.toolbox summary').click(); await btn(page,'重置演示').click(); await nav(page,'销售管理').click();
  await expect(page.getByTestId('sales-row-DEMO-S002')).toHaveCount(0); await amounts(page,0);
});
