// Minimal control-model test, NOT a browser or full DOM implementation.
// Reads the real generated form HTML; runs real UI callbacks/draft service/business APIs.
// Models only controls, FormData serialization and containers these callbacks access.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {createSession} from '../../../src/demo-session.mjs';
import {createEditorDrafts} from '../../../src/ui-drafts.mjs';
globalThis.window={matchMedia:()=>({matches:true,addEventListener(){}})};
const {createShippingUi}=await import('../../../src/shipping-ui.mjs');

const decode=v=>String(v??'').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
function attrs(raw){return Object.fromEntries([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(m=>[m[1],decode(m[2]??'')]));}
class Control {
  constructor(tag,a,body,scope,form){
    Object.assign(this,{tag,name:a.name??'',type:a.type??(tag==='select'?'select-one':'text'),scope,form,
      readOnly:Object.hasOwn(a,'readonly'),disabled:Object.hasOwn(a,'disabled'),checked:Object.hasOwn(a,'checked'),
      max:a.max??'',validity:{badInput:false},dataset:{},attributes:a,labels:[{querySelector:()=>({textContent:this.name})}]});
    this.options=tag==='select'?[...body.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g)].map(m=>{const o=attrs(m[1]);return {value:o.value??decode(m[2]),textContent:decode(m[2]),disabled:Object.hasOwn(o,'disabled'),selected:Object.hasOwn(o,'selected')};}):[];
    this._value=tag==='select'?(this.options.find(o=>o.selected)?.value??this.options[0]?.value??''):tag==='textarea'?decode(body):a.value??'';
    if(this.type==='file')this.files=[];
  }
  get value(){return this._value;}
  set value(v){this._value=this.tag==='select'&&!this.options.some(o=>o.value===String(v))?'':String(v);}
  get selectedOptions(){return this.options.filter(o=>o.value===this.value);}
  set selectedIndex(v){this._value=this.options[v]?.value??'';}
  closest(){return this.scope;}
  matches(sel){if(sel===':disabled')return this.disabled;return sel.split(',').some(x=>x.trim()===this.tag);}
  hasAttribute(name){return Object.hasOwn(this.attributes,name)||(name==='data-draft-reselect'&&Object.hasOwn(this.dataset,'draftReselect'));}
}
function controls(html,scope,form){return [...html.matchAll(/<(input)\b([^>]*)>|<(select|textarea)\b([^>]*)>([\s\S]*?)<\/\3>/g)].map(m=>new Control(m[1]??m[3],attrs(m[2]??m[4]),m[5]??'',scope,form));}
class Box {
  constructor(form,kind){this.form=form;this.kind=kind;this.children=[];this.textContent='';this.hidden=false;this._html='';}
  set innerHTML(html){
    this._html=html;
    if(this.kind==='adjustments')this.children=[...html.matchAll(/<div class="receivable-adjustment"[\s\S]*?<\/div>/g)].map(m=>{
      const row={};row.controls=controls(m[0],row,this.form);row.querySelector=s=>row.controls.find(c=>s.includes('"'+c.name+'"'));return row;
    });
    if(this.kind==='shipments')this.controls=controls(html,this,this.form);
  }
  get innerHTML(){return this._html;}
  insertAdjacentHTML(_where,html){this._html+=html;}
}
class Form {
  constructor(html){
    const a=attrs(html.match(/<form\b([^>]*)>/)[1]);this.dataset={};
    for(const[k,v]of Object.entries(a))if(k.startsWith('data-'))this.dataset[k.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=v;
    this.boxes={};for(const key of ['adjustments','shipments','preview','customer','context','picker','error','review'])this.boxes[key]=new Box(this,key);
    const adjustmentHtml=html.match(/<div class="receivable-adjustments" data-adjustments>([\s\S]*?)<\/div>\s*<button/)[1];
    this.boxes.adjustments.innerHTML=adjustmentHtml;
    const shipHtml=html.match(/<div data-shipment-choices>([\s\S]*?)<\/div>/)[1];this.boxes.shipments.innerHTML=shipHtml;
    const plain=html.replace(adjustmentHtml,'').replace(shipHtml,'');this.base=controls(plain,this,this);
    this.notices=[];
  }
  get elements(){const a=[...this.base,...this.boxes.adjustments.children.flatMap(r=>r.controls),...(this.boxes.shipments.controls??[])];for(const c of a)a[c.name]=c;return a;}
  querySelectorAll(selector){if(selector==='details')return [];if(selector==='[name="shipmentIds"]:checked')return this.elements.filter(c=>c.name==='shipmentIds'&&c.checked);return this.elements.filter(c=>c.matches(selector));}
  querySelector(selector){const map={'[data-adjustments]':'adjustments','[data-shipment-choices]':'shipments','[data-receivable-preview]':'preview','[data-shipping-customer]':'customer','[data-shipping-context]':'context','[data-shipment-picker]':'picker','[data-shipment-error]':'error','[data-source-review]':'review'};if(map[selector])return this.boxes[map[selector]];return this.elements.find(c=>selector.includes('"'+c.name+'"'));}
  before(el){this.notices.push(el);}
}
class ModelFormData {
  constructor(form){this.rows=form.elements.flatMap(c=>c.disabled||!c.name||c.type==='checkbox'&&!c.checked?[]:c.type==='file'?c.files.map(f=>[c.name,f]):[[c.name,c.value]]);}
  [Symbol.iterator](){return this.rows[Symbol.iterator]();}
  getAll(name){return this.rows.filter(([key])=>key===name).map(([,v])=>v);}
}
const originalFormData=globalThis.FormData,originalDocument=globalThis.document;
globalThis.FormData=ModelFormData;
globalThis.document={createElement:()=>({setAttribute(){},querySelector:()=>({append(){}})})};
const s=createSession(), date='2026-06-20';
const a=s.createCustomer({name:'合成客户 A'}), b=s.createCustomer({name:'合成客户 B'});
function sale(customerId,number){const id=s.createSale({customerId,number,date,currency:'CNY',rate:1,amount:10000},{submit:true});s.approveSale(id);return id;}
const saleA=sale(a,'SYN-A'),saleB=sale(b,'SYN-B');
const ship=s.createShipment({saleId:saleA,number:'SHIP-A',date,currency:'CNY',rate:1,amount:10000,description:'合成出运'});
const ar=s.createReceivable({saleId:saleA,number:'AR-A',date,currency:'CNY',rate:1,sourceType:'shipment',shipmentIds:[ship],adjustments:[{amount:-720,reason:'原人民币折让'}]});
let form,callbacks,finished;
const dialog={querySelector:()=>form};
const drafts=createEditorDrafts(dialog,()=>s.role);
const ui=createShippingUi(s,{openDialog(_title,html,options){form=new Form(html);callbacks=options;},finish:(message,route)=>{finished={message,route};},downloadFile(){}});
const output={type:'Minimal control model, not browser execution',baseline:'5bb0a7d6790832a3c200801b2b911f9b2db1418a'};
try {
  ui.actions['edit-receivable']({dataset:{id:ar}});
  callbacks.initialize(form);drafts.restore({id:ar},callbacks);
  form.elements.notes.value='关窗后继续核对';drafts.close(true);
  s.updateShipment(ship,{changes:{currency:'USD',rate:7.2},reason:'核对出运正确币种与汇率',expectedVersion:s.getShipment(ship).version});
  ui.actions['edit-receivable']({dataset:{id:ar}});
  callbacks.initialize(form);
  output.B01_fresh={currency:form.elements.currency.value,rate:form.elements.rate.value,adjustment:form.boxes.adjustments.children[0].controls[0].value};
  drafts.restore({id:ar},callbacks);
  output.B01_after_real_draft_restore={currency:form.elements.currency.value,rate:form.elements.rate.value,adjustment:form.boxes.adjustments.children[0].controls[0].value,notes:form.elements.notes.value};
  assert.equal(output.B01_fresh.rate,'7.2');assert.equal(form.elements.rate.value,'1');assert.equal(form.elements.currency.value,'USD');
  ui.forms['save-receivable'](form,new ModelFormData(form));s.confirmReceivable(ar);
  const saved=s.getReceivable(ar);output.B01_saved_confirmed={currency:saved.currency,rate:saved.rate,adjustments:saved.adjustments,cnyAmount:saved.cnyAmount,status:saved.status};
  assert.equal(saved.cnyAmount,9280);output.B01_correct_if_discount_remains_CNY720=10000*7.2-720;output.B01_difference=output.B01_correct_if_discount_remains_CNY720-saved.cnyAmount;

  ui.actions['new-receivable']();callbacks.initialize(form);
  form.elements.saleId.value=saleA;ui.change(form.elements.saleId);
  form.elements.number.value='A-ONLY-NUMBER';form.elements.invoiceNumber.value='A-ONLY-INVOICE';form.elements.notes.value='A客户说明';
  form.boxes.adjustments.innerHTML='<div class="receivable-adjustment" data-draft-row><input name="adjustmentAmount" value="-500"><input name="adjustmentReason" value="A客户折让协议"></div>';
  form.elements.attachments.files=[new File(['synthetic A agreement bytes'],'A-agreement.txt',{type:'text/plain'})];
  form.elements.saleId.value=saleB;ui.change(form.elements.saleId);
  output.B02_after_real_order_change={saleId:form.elements.saleId.value,customer:form.boxes.customer.textContent,number:form.elements.number.value,invoice:form.elements.invoiceNumber.value,notes:form.elements.notes.value,adjustments:form.boxes.adjustments.children.map(r=>Object.fromEntries(r.controls.map(c=>[c.name,c.value]))),attachments:form.elements.attachments.files.map(f=>f.name)};
  ui.forms['save-receivable'](form,new ModelFormData(form));
  const newId=finished.route.split('/')[1],doc=s.getReceivable(newId);
  output.B02_saved={id:doc.id,saleId:doc.saleId,customerId:doc.customerId,number:doc.number,invoiceNumber:doc.invoiceNumber,notes:doc.notes,adjustments:doc.adjustments,attachments:doc.attachments.map(f=>f.name),attachmentText:await doc.attachments[0].text(),amount:doc.amount};
  assert.equal(doc.saleId,saleB);assert.equal(doc.customerId,b);assert.equal(doc.amount,9500);assert.equal(doc.attachments[0].name,'A-agreement.txt');
  await writeFile(new URL('./control-model-results.json',import.meta.url),JSON.stringify(output,null,2));console.log(JSON.stringify(output,null,2));
}finally{globalThis.FormData=originalFormData;globalThis.document=originalDocument;}
