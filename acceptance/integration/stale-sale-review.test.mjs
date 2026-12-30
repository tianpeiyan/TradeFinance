import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/demo-acceptance-adapter.mjs';

test('A stale rejection after approval cannot undo a contract or change its effective amount', async () => {
  const session = await createSession();
  await session.setRole('employeeA');
  const customerId = await session.createCustomer({ name: '合成审批客户' });
  const id = await session.createSale({ customerId, number: 'REVIEW-01', amount: 1250, currency: 'CNY', rate: 1 });
  await session.submitSale(id);
  await session.setRole('owner');
  await session.approveSale(id);

  await assert.rejects(async () => session.rejectSale(id, '另一页仍显示待审批'), /待审批/);
  assert.equal((await session.listSales()).find(sale => sale.id === id)?.status, 'approved');
  assert.equal((await session.getFinancials()).effectiveContractAmount, 1250);
  assert.equal((await session.pendingApprovals()).length, 0);
});
