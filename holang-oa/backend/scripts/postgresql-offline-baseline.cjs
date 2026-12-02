const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const backend = path.resolve(__dirname, '..');
const outputs = path.join(backend, 'outputs');
const source = fs.readFileSync(path.join(backend, 'prisma/schema.prisma'), 'utf8');
const provider = /^\s*provider\s*=\s*"sqlite"\s*$/gm;
if ((source.match(provider) ?? []).length !== 1) throw new Error('Expected exactly one SQLite provider');
fs.mkdirSync(outputs, { recursive: true });
const directory = fs.mkdtempSync(path.join(outputs, 'oa-db004-offline-'));
const schema = path.join(directory, 'schema.prisma');
const postgresSchema = source.replace(provider, '  provider = "postgresql"')
  .replace(/provider\s*=\s*"prisma-client-js"/, '$&\n  output = "./client"');
fs.writeFileSync(schema, postgresSchema, { flag: 'wx' });

const env = {};
for (const key of ['SystemRoot', 'WINDIR', 'Path', 'PATH']) {
  if (process.env[key]) env[key] = process.env[key];
}
Object.assign(env, {
  HOME: directory, USERPROFILE: directory, TEMP: directory, TMP: directory, TMPDIR: directory,
  APPDATA: directory, LOCALAPPDATA: directory, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1',
});
const result = spawnSync(process.execPath, [
  path.join(backend, 'node_modules/prisma/build/index.js'), 'migrate', 'diff',
  '--from-empty', '--to-schema-datamodel', schema, '--script',
], { cwd: directory, env, encoding: 'utf8', timeout: 30000, windowsHide: true });
if (result.status !== 0) throw new Error('Prisma offline DDL generation failed');
const supplement = fs.readFileSync(path.join(backend, 'sql/setup_config_tables.postgresql.sql'), 'utf8');
const supplementalTables = ['currencies', 'code_rules', 'field_configs'];
if (!/CREATE TABLE "employee_reporting_lines"/.test(result.stdout) ||
    supplementalTables.some(table => result.stdout.includes('CREATE TABLE "' + table + '"') ||
      !supplement.includes('CREATE TABLE IF NOT EXISTS ' + table + ' ('))) {
  throw new Error('Baseline and supplemental table inventory mismatch');
}
const verification = fs.readFileSync(path.join(backend, 'sql/verify_customer_order_baseline.sql'), 'utf8');
fs.writeFileSync(path.join(directory, 'baseline.sql'), result.stdout + '\n' + verification, { flag: 'wx' });
if (process.argv.includes('--generate-client')) {
  const generated = spawnSync(process.execPath, [
    path.join(backend, 'node_modules/prisma/build/index.js'), 'generate', '--schema', schema,
  ], { cwd: directory, env: { ...env, PRISMA_GENERATE_SKIP_AUTOINSTALL: '1' },
    encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (generated.status !== 0 || !fs.existsSync(path.join(directory, 'client/index.js'))) {
    throw new Error('Isolated PostgreSQL client generation failed');
  }
}
console.log(path.basename(directory) + ': offline PostgreSQL artifacts generated; no database connection');
