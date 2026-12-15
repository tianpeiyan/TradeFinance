// Independent R0 comparator for three *synthetic UI downloads*. No product imports.
// node r5-exports.mjs V1.json V2.json after-isolated-restore.json
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const files=process.argv.slice(2);
assert.equal(files.length,3,'Use the V1, V2 and restored V2 exports, in order');
const data=await Promise.all(files.map(async f=>JSON.parse(await readFile(f,'utf8'))));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function one(rows,test){
  const found=rows.filter(test);
  assert.equal(found.length,1,'expected exactly one matching record');
  return found[0];
}
const total=rows=>rows.reduce((sum,x)=>sum+BigInt(x.cnyCents),0n);
const sorted=values=>values.slice().sort((a,b)=>a-b);
function inspect(book,version){
  assert.equal(book.schemaVersion,5);
  const t=book.state.tables, end=version===2;
  for(const [name,n] of Object.entries({sales:2,purchases:2,shipments:2,receivables:2,receipts:end?3:2,payments:end?7:5,taxReceipts:end?3:2,settlements:2*version})){
    assert.equal(t[name].length,n,name);
    assert.equal(new Set(t[name].map(x=>x.id)).size,n,name+' IDs');
    assert.ok(t[name].every(x=>x.id&&!x.voided),name);
  }
  const sales=[10000,5000].map(amount=>one(t.sales,x=>x.amount===amount));
  assert.equal(sales[0].customerId,sales[1].customerId);
  const shipments=[700000,800000].map(n=>one(t.shipments,x=>Number(x.amountCents)===n));
  const ars=[695000,800000].map(n=>one(t.receivables,x=>Number(x.amountCents)===n));
  const collections=t.collections.filter(c=>c.kind==='receipt'&&c.status==='active');
  const payments=t.payments.flatMap(p=>p.allocations.filter(x=>x.status==='active'));
  assert.equal(collections.length,end?8:6);
  assert.equal(new Set(collections.map(x=>x.id)).size,collections.length);
  const inCents=[3500000,3564000,...(end?[3550000]:[])];
  const incoming=inCents.map(amount=>one(t.receipts,x=>Number(x.cnyCents)===amount));
  const seen=new Set();
  for(const [k,sale] of sales.entries()){
    assert.equal(sale.currency,'USD');
    assert.equal(sale.status,'approved');
    const item=one(sale.items,x=>x.quantity===[100,50][k]);
    const p=one(t.purchases,x=>x.saleId===sale.id);
    assert.equal(Number(p.amountCents),[4200000,2100000][k]);
    const shares=payments.filter(x=>x.saleId===sale.id);
    const goods=shares.filter(x=>x.type==='goods');
    if(!k) assert.ok(p.binding?.allocationIds.includes(one(goods,x=>x.cnyCents==='1800000').id),'A deposit must predate binding');
    assert.ok(goods.every(x=>x.purchaseId===p.id));
    assert.deepEqual(sorted(goods.map(x=>Number(x.cnyCents))),k?[2100000]:end?[1800000,2400000]:[1800000]);
    assert.deepEqual(sorted(shares.filter(x=>x.type==='direct').map(x=>Number(x.cnyCents))),k?[90000]:end?[30000,180000]:[180000]);
    assert.deepEqual(sorted(t.taxReceipts.filter(x=>x.saleId===sale.id).map(x=>Number(x.cnyCents))),k?[80000]:end?[50000,150000]:[150000]);
    for(const [j,sh] of shipments.entries()){
      const ar=ars[j],q=[[40,30],[60,20]][j][k];
      assert.equal(sh.lines.length,2);assert.equal(ar.lines.length,2);
      assert.equal(sh.status,'active');assert.equal(ar.status,'confirmed');
      for(const header of [sh,ar])assert.deepEqual([header.customerId,header.currency,header.rateUnits],[sale.customerId,'USD','7000000']);
      const sl=one(sh.lines,x=>x.saleId===sale.id),rl=one(ar.lines,x=>x.saleId===sale.id);
      assert.deepEqual([sl.itemId,sl.mode,Number(sl.quantityUnits),Number(sl.amountCents)],[item.id,'quantity',q*1e6,q*1e4]);
      assert.equal(rl.sources.length,1);
      assert.deepEqual([rl.sources[0].shipmentId,rl.sources[0].shipmentLineId],[sh.id,sl.id]);
      assert.equal(Number(rl.amountCents),[[390000,305000],[600000,200000]][j][k]);
      assert.equal(Number(rl.adjustedCents),[[-10000,5000],[0,0]][j][k]);
      if(!j)assert.ok(rl.adjustments.some(x=>x.reason?.trim()),'adjustment reason');
      for(const id of [sl.id,rl.id]){assert.ok(id&&!seen.has(id));seen.add(id)}
      const hits=collections.filter(x=>x.receivableLineId===rl.id);
      assert.equal(Number(rl.amountCents)-hits.reduce((sum,c)=>sum+Number(c.amountCents),0),j&&!end?[400000,100000][k]:0);
      for(const [n,bank] of incoming.entries()){
        const expected=[[[3000,2000],[0,0]],[[900,1050],[2000,1000]],[[0,0],[4000,1000]]][n][j][k];
        const links=hits.filter(x=>x.sourceId===bank.id);
        assert.equal(links.length,expected?1:0);
        if(expected){
          const link=links[0], share=one(bank.allocations,x=>x.id===link.fundAllocationId);
          assert.deepEqual([share.saleId,share.status,link.saleId,link.receivableId,Number(link.amountCents)],[sale.id,'active',sale.id,ar.id,expected*100]);
          assert.equal(Number(link.cnyCents),expected*[700,720,710][n]);
        }
      }
    }
    for(let v=1;v<=version;v++){
      const row=one(t.settlements,x=>x.saleId===sale.id&&x.version===v);
      const facts=[[[41880,18000,1800,1500,23580],[28760,21000,900,800,7660]],[[70280,42000,2100,2000,28180],[35860,21000,900,800,14760]]][v-1][k];
      assert.deepEqual([row.receipts,row.goodsPayments,row.directExpenses,row.actualRefund,row.result],facts);
      assert.deepEqual([row.refundBasis,row.options.scopeMode,row.adjustmentTotal],['actual','order',0]);
      assert.ok(!('theoreticalRefund' in row)&&!('taxDivisor' in row.options));
      if(k===0&&v===1)for(const kind of ['goods','authorization']){
        assert.equal(row.obligations.filter(x=>x.kind===kind).reduce((sum,x)=>sum+x.cnyAmount,0),24000,kind);
      }
    }
  }
  for(const [n,r] of incoming.entries()){
    assert.deepEqual([r.currency,Number(r.amountCents),Number(r.rateUnits)],['USD',[500000,495000,500000][n],[7000000,7200000,7100000][n]]);
    assert.equal(total(collections.filter(x=>x.sourceId===r.id)),BigInt(r.cnyCents));
    const active=r.allocations.filter(x=>x.status==='active');
    assert.equal(total(active),BigInt(r.cnyCents));
    assert.equal(r.customerId,sales[0].customerId);
    for(const [k,sale] of sales.entries()){
      const shares=active.filter(x=>x.saleId===sale.id);
      assert.equal(total(shares),BigInt([[2100000,1400000],[2088000,1476000],[2840000,710000]][n][k]));
      for(const share of shares){
        const applied=collections.filter(x=>x.fundAllocationId===share.id);
        assert.equal(total(applied),BigInt(share.cnyCents));
        assert.equal(applied.reduce((v,c)=>v+BigInt(c.amountCents),0n),BigInt(share.amountCents));
      }
    }
  }
  for(const payment of t.payments){
    assert.ok(payment.feeCnyCents==='0'&&payment.currency==='CNY'&&payment.paymentMethod);
    const rows=payment.allocations.filter(x=>x.status==='active');
    assert.equal(total(rows),BigInt(payment.cnyCents));
    for(const x of rows)if(x.type==='indirect')assert.ok(!x.saleId);
  }
  assert.ok(t.taxReceipts.every(r=>r.currency==='CNY'));
  assert.equal(total(payments.filter(x=>x.type==='indirect')),60000n);
  const parts=[total(t.receipts),total(t.payments),total(t.taxReceipts)];
  assert.deepEqual(parts,end?[10614000n,6660000n,280000n]:[7064000n,4230000n,230000n]);
  assert.equal(parts[0]-parts[1]+parts[2],end?4234000n:3064000n);
  const files=t.purchases.flatMap(p=>p.attachments).concat(t.receipts.flatMap(r=>r.attachments),t.taxReceipts.flatMap(r=>r.attachments));
  assert.ok(files.some(f=>f.bytes),'Use at least one synthetic proof');
  console.log('PASS version',version,'active receipt matches',collections.length,'company net CNY',end?42340:30640,'attachment SHA256',files.map(f=>hash(Buffer.from(f.bytes,'base64'))));
}
inspect(data[0],1);
inspect(data[1],2);
for(const old of data[0].state.tables.settlements) assert.deepEqual(one(data[1].state.tables.settlements,x=>x.id===old.id),old);
assert.equal(data[2].schemaVersion,5);
assert.deepEqual(data[2].state,data[1].state);
console.log('PASS V1 snapshots unchanged, restored V2 full state equal including all IDs, attachments and history');
