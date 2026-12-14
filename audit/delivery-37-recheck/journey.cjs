// Run from the checked out product root with vite preview on port 4578.
const { chromium, expect } = require(process.cwd() + '/node_modules/@playwright/test');
const { mkdir } = require('node:fs/promises');
const out = process.env.TF37_JOURNEY || 'test-results/owner-check';
(async () => {
  await mkdir(out, { recursive:true });
  const browser = await chromium.launch();
  const context = await browser.newContext({viewport:{width:1440, height:900}, locale:'zh-CN'});
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const main = page.getByRole('main'), d = page.getByRole('dialog');
  const by = (scope,role,name) => scope.getByRole(role,{name,exact:true});
  const nav = name => by(page.getByRole('navigation'),'link',name).click();
  const act = name => by(main,'button',name).click();
  const click = name => by(d,'button',name).click();
  const tab = name => by(main,'tab',name).click();
  const link = name => by(main,'link',name).click();
  const save = async name => { await click(name); await expect(d).toBeHidden(); };
  const field = name => d.locator('[name="'+name+'"]');
  const fill = (key,value) => field(key).fill(String(value));
  const select = (key,label) => field(key).selectOption({label});
  const shot = async name => {
    await page.screenshot({path:out+'/'+name+'.png', fullPage:true, animations:'disabled'});
    console.log(name, new URL(page.url()).hash);
  };
  const order = async()=>{ await nav('销售管理'); await link('XS-M37'); };
  const approve = async()=>{ await act('处理审批'); await save('通过'); };
  try {
    await context.tracing.start({screenshots:true,snapshots:true});
    await page.goto('http://127.0.0.1:4578/');
    await nav('客户管理');
    for (const [role,name] of [['客户','海岚商贸'],['供应商','启航工厂'],['货代','远洋货运']]) {
      await act('新建往来单位');
      await d.getByLabel('单位名称',{exact:true}).fill(name);
      await d.getByLabel('往来类型',{exact:true}).selectOption({label:role});
      await save('保存');
      await expect(main.getByRole('row').filter({hasText:name})).toContainText(role);
    }
    await shot('P01-units');
    await nav('销售管理'); await act('新建销售订单');
    await select('customerId','海岚商贸'); await fill('number','XS-M37');
    await fill('amount',100000); await fill('advanceRate',30); await save('提交审批');
    await link('XS-M37'); await approve();
    await act('登记收款'); await fill('amount',30000); await save('保存收款');
    await act('新增采购'); await fill('number','CG-M37'); await select('supplierId','启航工厂');
    await fill('amount',50000);
    await field('attachments').setInputFiles({name:'contract.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic contract 50000')});
    await save('提交审批'); await tab('采购'); await link('CG-M37'); await approve();
    await act('申请付款'); await fill('number','SQ-M37');
    await d.locator('[data-line-amount]').fill('50000');
    await expect(field('purpose')).toHaveValue(''); await save('提交审批'); await link('SQ-M37'); await approve();
    for (const n of [30000,20000]) {
      await act('登记付款'); await fill('amount',n); await save('保存付款'); await shot('P02-paid-'+n);
    }
    await order(); await act('新增出运'); await fill('amount',95000); await save('保存');
    await act('生成结汇单'); await fill('number','JH-M37'); await field('sourceType').selectOption('shipment');
    await expect(field('shipmentIds')).toBeChecked(); await click('添加调整');
    await fill('adjustmentReason','客户承担运费'); await fill('adjustmentAmount',3000);
    await save('保存草稿'); await act('确认应收'); await save('确认应收');
    await order(); await shot('P03-credited'); await act('核销收款');
    await field('selection').check(); await save('确认核销');
    await expect(main.getByTestId('receivable-outstanding-amount')).toHaveText('¥68,000.00');
    await act('登记收款'); await fill('amount',68000); await save('保存收款');
    await order(); await expect(main.locator('.ledger-head')).toContainText('已收齐');
    await act('申请付款'); await fill('number','SQ-F37'); await d.locator('[data-line-type]').selectOption('direct');
    await select('payeeId','远洋货运'); await fill('purpose','物流费');
    await d.locator('[data-line-amount]').fill('2500'); await save('提交审批');
    await tab('采购'); await link('SQ-F37'); await approve(); await act('登记付款');
    await fill('amount',2500); await save('保存付款'); await order(); await act('提取订单结算');
    await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥45,500.00');
    await act('登记实际退税'); await fill('amount',5000); await save('保存退税'); await act('重新提取');
    await expect(main.getByTestId('settlement-preview-result')).toHaveText('¥50,500.00');
    await act('保存结算'); await fill('number','JS-M37'); await save('保存结算');
    await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
    await page.reload();
    await expect(main.getByTestId('settlement-saved-result')).toHaveText('¥50,500.00');
    await expect(main.getByRole('row').filter({hasText:'远洋货运'})).toContainText('物流费');
    await expect(main.getByRole('row').filter({hasText:'启航工厂'})).toHaveCount(2);
    await shot('P04-verified');
    await nav('工作台'); await expect(main).toContainText('暂无待办'); await shot('P05-clear');
    await nav('财务看板'); await expect(main.getByTestId('cash-balance')).toHaveText('¥50,500.00');
    await shot('P06-cash');
    // One separate unassigned company receipt, after the completed order.
    const key = 'tradefinance.demo.state.v1';
    const original = await page.evaluate(key => {
      const setItem = Storage.prototype.setItem;
      window.restoreStorage = () => { Storage.prototype.setItem = setItem; };
      Storage.prototype.setItem = function(name,value) {
        if (this === localStorage && name === key) throw new DOMException('synthetic quota fault', 'QuotaExceededError');
        return setItem.call(this,name,value);
      };
      return localStorage.getItem(key);
    }, key);
    await nav('收款管理'); await act('登记收款');
    await fill('number','SK-RETRY'); await d.getByLabel('客户',{exact:true}).selectOption('');
    await d.getByLabel('付款人名称',{exact:true}).fill('境外临时汇款人');
    await d.getByLabel('未确认原因',{exact:true}).fill('等待客户确认');
    await fill('amount',123.45); await save('保存收款');
    await expect(page.getByTestId('demo-save-status')).toHaveText('保存失败');
    await expect(page.getByTestId('receipt-unallocated-amount')).toHaveText('¥123.45');
    await expect(page.locator('[data-notice]')).toHaveText('');
    const warning = await page.locator('[data-save-detail]').boundingBox();
    expect(warning.y + warning.height).toBeLessThanOrEqual((await main.boundingBox()).y);
    await shot('L07-save-failure');
    expect(await page.evaluate(key => localStorage.getItem(key),key)).toBe(original);
    await page.evaluate(() => window.restoreStorage());
    await by(page,'button','重试保存').click();
    await expect(page.getByTestId('demo-save-status')).toHaveText('已保存');
    await page.reload(); await expect(page.getByTestId('receipt-unallocated-amount')).toHaveText('¥123.45');
    await shot('L07-recovered');
    await nav('出口结算'); await link('JS-M37');
    await expect(main.getByTestId('settlement-saved-result')).toHaveText('¥50,500.00');
    expect(errors).toEqual([]);
    console.log('PASS separate receipt 123.45, storage fault, retry, reload, JS-M37 retained');
    console.log('PASS from blank to saved 50500 and no outstanding tasks');
  } catch(e) {
    await shot('inspect'); console.error(e, errors); process.exitCode = 1;
  } finally {
    await context.tracing.stop({path:out+'/journey.zip'});
    await browser.close();
  }
})();
