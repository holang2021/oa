const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let stage = 'target';

async function main() {
  const connection = new URL(process.env.OA_DB004_TEST_URL);
  if (process.env.NODE_ENV !== 'test' || connection.protocol !== 'postgresql:' ||
      !['127.0.0.1', '[::1]'].includes(connection.hostname) ||
      !/^\/oa_db004_test_[a-z0-9_]+$/.test(connection.pathname) ||
      [...connection.searchParams].some(([key]) => !['schema', 'sslmode'].includes(key))) {
    throw new Error('Isolated test target required');
  }
  const outputs = fs.realpathSync(path.resolve(__dirname, '../outputs'));
  const directory = fs.realpathSync(process.argv[2]);
  if (path.dirname(directory) !== outputs || !/^oa-db004-offline-[a-zA-Z0-9]+$/.test(path.basename(directory))) {
    throw new Error('Generated isolated client required');
  }
  stage = 'client';
  const isolated = require(path.join(directory, 'client'));
  const { PrismaClient } = isolated;
  const client = new PrismaClient({ datasourceUrl: connection.href });
  const rollback = new Error('Successful smoke rollback');
  try {
    stage = 'transaction';
    await client.$transaction(async transaction => {
      const [identity] = await transaction.$queryRaw`
        SELECT current_database() AS name,
          COALESCE(inet_server_addr() IN ('127.0.0.1'::inet, '::1'::inet), false) AS local
      `;
      assert.equal(identity.name, connection.pathname.slice(1));
      assert.equal(identity.local, true);
      stage = 'adapters';
      globalThis.prisma = transaction;
      const modulePath = require.resolve('@prisma/client');
      require(modulePath);
      const originalExports = require.cache[modulePath].exports;
      require.cache[modulePath].exports = { ...isolated, PrismaClient: function () { return transaction; } };
      try {
        const currency = require('../src/services/currency.service');
        const rules = require('../src/services/codeRule.service');
        const fields = require('../src/services/fieldConfig.service');
        stage = 'currency';
        await currency.createCurrency({ id: 'XTEST', name: 'Fixture', rate: 2.5, isActive: false });
        assert.equal((await currency.updateCurrency('XTEST', { rate: 3.5 })).rate, 3.5);
        assert.equal((await currency.getCurrencyById('XTEST')).isActive, false);
        stage = 'code-rules';
        await rules.createCodeRule({ id: 'DB004_SMOKE', name: 'Fixture', prefix: 'TEST' });
        await rules.updateCodeRule('DB004_SMOKE', { isActive: false });
        assert.equal((await rules.getCodeRuleById('DB004_SMOKE')).isActive, false);
        stage = 'field-config';
        const fixture = [{ name: 'Fixture', visible: true }];
        await fields.upsertModuleConfig('DB004_SMOKE', []);
        await fields.upsertModuleConfig('DB004_SMOKE', fixture);
        assert.deepEqual((await fields.listAllConfigs()).DB004_SMOKE, fixture);
        throw rollback;
      } finally {
        require.cache[modulePath].exports = originalExports;
        delete globalThis.prisma;
      }
    });
  } catch (error) {
    if (error !== rollback) throw error;
    const [residue] = await client.$queryRaw`
      SELECT EXISTS(SELECT FROM currencies WHERE id='XTEST') OR
        EXISTS(SELECT FROM code_rules WHERE id='DB004_SMOKE') OR
        EXISTS(SELECT FROM field_configs WHERE module='DB004_SMOKE') AS present
    `;
    assert.equal(residue.present, false);
    console.log('OA-DB-004 configuration services passed; synthetic rows rolled back');
  } finally {
    await client.$disconnect();
  }
}

main().catch(error => {
  const code = /^[A-Z0-9_]+$/.test(error.code ?? '') ? error.code : 'unknown';
  console.error('OA-DB-004 configuration service smoke failed:', stage, code);
  process.exitCode = 1;
});
