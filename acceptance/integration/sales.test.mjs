import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

// Contract at a public acceptance boundary; actual app operations must be shared with UI.
// createSession() starts an isolated empty session. Operations may be synchronous or async.
// IDs returned by createCustomer/createSale are strings; roles: owner, employeeA, employeeB.
// status: draft/pending/approved/rejected. getFinancials(): {effectiveContractAmount, actualReceipts, actualPayments} in CNY.
// listSales()/pendingApprovals(): arrays of {id, status, ...}; rejection reason in rejectionReason.
async function setup() {
  const s = await createSession();
  await s.setRole('employeeA');
  const customerId = await s.createCustomer({name:'演示客户A', type:'customer', code:'DEMO-C001'});
  const saleId = await s.createSale({customerId, number:'DEMO-S001', amount:100000, currency:'CNY', rate:1});
  await s.submitSale(saleId);
  return {s,customerId,saleId};
}
function byId(rows,id){ return rows.find(row => row.id === id); }
async function financials(s, amount){
  const f = await s.getFinancials();
  assert.equal(f.effectiveContractAmount,amount);
  assert.equal(f.actualReceipts,0);
  assert.equal(f.actualPayments,0);
}
test('D1: role separation, pending → approved, shared state, financial amount only after approval', async () => {
  const {s,saleId} = await setup();
  assert.equal(byId(await s.listSales(),saleId)?.status,'pending');
  await assert.rejects(async()=>{await s.approveSale(saleId)},'employee cannot approve');
  await assert.rejects(async()=>{await s.getFinancials()},'employee cannot read company finance');
  await s.setRole('employeeB');
  assert.equal(byId(await s.listSales(),saleId),undefined);
  await s.setRole('owner');
  await financials(s,0);
  assert.ok(byId(await s.pendingApprovals(),saleId));
  await s.approveSale(saleId);
  assert.equal(byId(await s.pendingApprovals(),saleId),undefined);
  await financials(s,100000);
  await s.setRole('employeeA');
  assert.equal(byId(await s.listSales(),saleId)?.status,'approved');
  await s.setRole('employeeB');
  assert.equal(byId(await s.listSales(),saleId),undefined);
});
test('D1: rejection stays visible to submitter; rejected contract is not effective; reset clears session', async () => {
  const {s,saleId} = await setup();
  await s.setRole('owner');
  await s.rejectSale(saleId,'请补充合同依据');
  assert.equal(byId(await s.pendingApprovals(),saleId),undefined);
  await financials(s,0);
  await s.setRole('employeeA');
  const sale=byId(await s.listSales(),saleId);
  assert.equal(sale?.status,'rejected');
  assert.equal(sale?.rejectionReason,'请补充合同依据');
  await s.setRole('owner');
  await s.reset();
  await s.setRole('owner');
  assert.equal((await s.listSales()).length,0);
  await financials(s,0);
});
