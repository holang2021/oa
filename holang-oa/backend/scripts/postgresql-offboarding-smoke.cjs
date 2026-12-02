const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const url = new URL(process.env.OA_DB004_TEST_URL);
  if (process.env.NODE_ENV !== 'test' || url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' || !/^\/oa_db004_test_[a-z0-9_]+$/.test(url.pathname) ||
      url.search || url.hash) throw new Error('Dedicated loopback database required');
  const root = fs.realpathSync(path.join(__dirname, '../outputs'));
  const artifact = fs.realpathSync(process.argv[2]);
  if (path.dirname(artifact) !== root || !/^oa-db004-offline-[a-zA-Z0-9]+$/.test(path.basename(artifact))) {
    throw new Error('Isolated generated client required');
  }
  const isolated = require(path.join(artifact, 'client'));
  const client = new isolated.PrismaClient({ datasourceUrl: url.href });
  try {
    const [identity] = await client.$queryRaw`SELECT current_database() AS name, host(inet_server_addr()) AS address`;
    assert.equal(identity.name, url.pathname.slice(1));
    assert.equal(identity.address, '127.0.0.1');
    assert.equal(await client.user.count(), 0);
    assert.equal(await client.todo.count(), 0);
    const original = require.resolve('@prisma/client');
    require(original);
    require.cache[original].exports = { ...isolated, PrismaClient: function () { return client; } };
    const { executeOffboarding } = require('../src/services/offboarding.service');
    const { listTodos, closeTodo } = require('../src/services/todos.service');
    const admin = await client.user.create({ data: { name: 'Fixture admin', role: 'ADMIN' } });
    const employee = await client.user.create({ data: { name: 'Fixture employee', role: 'EXTERNAL_SALES' } });
    const successor = await client.user.create({ data: { name: 'Fixture successor', role: 'EXTERNAL_SALES' } });
    const customer = await client.customer.create({ data: {
      companyName: 'Fixture customer', salesType: 'EXTERNAL', ownerId: employee.id, salesOwnerId: employee.id,
    } });
    const opportunity = await client.opportunity.create({ data: {
      name: 'Fixture opportunity', customerId: customer.id, salesType: 'EXTERNAL', ownerId: employee.id, salesOwnerId: employee.id,
    } });
    const result = await executeOffboarding({
      userId: employee.id, mode: 'transfer', targetUserId: successor.id, customerIds: [customer.id],
    }, admin.id);
    assert.equal(result.transferred, 1);
    assert.equal(result.oppTransferred, 1);
    assert.equal((await client.user.findUniqueOrThrow({ where: { id: employee.id } })).isActive, false);
    assert.equal((await client.customer.findUniqueOrThrow({ where: { id: customer.id } })).ownerId, successor.id);
    assert.equal((await client.opportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).ownerId, successor.id);
    assert.equal(await client.followUp.count({ where: { customerId: customer.id, userId: successor.id } }), 1);
    assert.equal(await client.auditLog.count({ where: { entityId: employee.id } }), 1);
    assert.deepEqual(await listTodos('EXTERNAL_SALES'), []);
    const [todo] = await listTodos('ADMIN');
    assert.equal(todo?.relatedUserId, employee.id);
    assert.equal(todo?.status, 'PENDING');
    await closeTodo(todo.id, admin.id, admin.name);
    const closed = await client.todo.findUniqueOrThrow({ where: { id: todo.id } });
    assert.equal(closed.status, 'DONE');
    assert.equal(closed.doneById, admin.id);
    assert.ok(closed.doneAt);
    console.log('OA-DB-004 PostgreSQL offboarding transfer and admin todo passed');
  } finally {
    await client.$disconnect();
  }
}

main().catch(error => {
  console.error('OA-DB-004 offboarding smoke failed:', /^[A-Z0-9_]+$/.test(error.code ?? '') ? error.code : 'assertion or service error');
  process.exitCode = 1;
});
