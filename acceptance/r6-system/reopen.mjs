// Run only against the synthetic trial build. Never opens an existing profile.
import {createRequire} from 'node:module';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const req=createRequire(resolve('package.json'));
const {chromium,expect}=req('@playwright/test');
const base='http://127.0.0.1:17863';
const channel=process.argv[2],mode=process.argv[3];
assert.ok(['msedge','chrome'].includes(channel));
assert.ok(['--preflight','--package'].includes(mode));
const seed=JSON.parse(await readFile('audit/r5/downloads/V2.json','utf8'));
assert.deepEqual(seed.state.tables.settlements.map(x=>x.result),[23580,7660,28180,14760]);
const root=await mkdtemp(join(tmpdir(),'R6 synthetic '));
let server;
const errors=[];
async function session(name,task){
  const ctx=await chromium.launchPersistentContext(join(root,name),{channel,headless:true,acceptDownloads:true,locale:'zh-CN',viewport:{width:1366,height:768}});
  try{
    const p=ctx.pages()[0]||await ctx.newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==base)errors.push('External request')});
    p.on('dialog',d=>d.accept());
    await p.goto(base);
    await expect(p.getByRole('main')).toBeVisible();
    assert.equal(new URL(p.url()).origin,base);
    console.log(channel,mode,name,await p.evaluate(()=>navigator.userAgent));
    const d=p.getByRole('dialog');
    const status=p.getByTestId('demo-save-status');
    const saved=()=>expect(status).toHaveText('已保存');
    const fresh=()=>expect(status).toHaveText('尚无本地保存');
    const action=a=>p.locator('[data-action="'+a+'"]').click();
    const exportUI=async()=>{
      await saved();
      await action('manage-demo');
      const download=p.waitForEvent('download');
      await action('export-demo');
      const data=JSON.parse(await readFile(await (await download).path(),'utf8'));
      await p.keyboard.press('Escape');
      await expect(d).toBeHidden();
      assert.equal(data.schemaVersion,5);
      assert.deepEqual(data.state,seed.state);
      return data;
    };
    const restore=async(data,bad=false)=>{
      await action('manage-demo');
      await d.locator('#demo-backup').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
      await action('import-demo');
      if(bad){
        await expect(d.getByRole('alert')).toContainText('当前记录未改变');
        await p.keyboard.press('Escape');
      }
      await expect(d).toBeHidden();
      await saved();
    };
    return await task({fresh,restore,exportUI,p});
  }finally{await ctx.close()}
}
try{
  if(mode==='--preflight'){
    const {preview}=await import(pathToFileURL(req.resolve('vite')));
    server=await preview({preview:{host:'127.0.0.1',port:17863,strictPort:true,open:false}});
  }
  await session('A',async({fresh,restore,exportUI})=>{await fresh();await restore(seed);await exportUI()});
  const backup=await session('A',({exportUI})=>exportUI());
  console.log('PASS restart, V5 payload and attachments intact');
  await session('B',async({fresh,restore,exportUI,p})=>{
    await fresh();await restore(backup);await exportUI();
    const bad=structuredClone(backup);
    bad.state.tables.settlements[0].actualRefund+=1;
    bad.state.tables.settlements[0].result+=1;
    await restore(bad,true);await p.reload();await exportUI();
  });
  await session('A',async({exportUI})=>{await exportUI()});
  assert.deepEqual(errors,[]);
  console.log('PASS fresh B, isolated restore, corrupt replacement rejected, original A unchanged');
}finally{
  await server?.close();
  await rm(root,{force:true,recursive:true,maxRetries:8,retryDelay:300});
}
