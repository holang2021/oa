'use strict';

// Run after `npm ci`, `npx prisma generate`, and `npm run build` in a clean
// checkout. This test never uses Vitest's default setup or an existing DB.
// Node 24 is required, matching the local-runtime scripts' node:sqlite usage.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const backendDir = path.resolve(__dirname, '../..');
// Optional compiled baseline for a red/green comparison; fixture DB/config stay isolated.
const sourceDist = process.env.OA_TEST_SOURCE_DIST
  ? path.resolve(process.env.OA_TEST_SOURCE_DIST)
  : path.join(backendDir, 'dist');
const guard = path.join(__dirname, 'block-outbound.cjs');
const serviceCase = path.join(__dirname, 'wecom-service-case.cjs');
const children = new Set();
const passes = [];
let tempDir;
let db;

function pass(name) {
  passes.push(name);
  console.log(`PASS ${name}`);
}

function cleanEnv(extra = {}) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { ...env, NODE_ENV: 'production', ...extra };
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(distDir, env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--require', guard, path.join(distDir, 'index.js')], {
    cwd: tempDir,
    env: cleanEnv({ ...env, PORT: String(port) }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-16000); });
  child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-16000); });
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`Backend exited before /health: ${output}`);
    try {
      const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(500) });
      if (response.status === 200 && (await response.json()).status === 'ok') return { child, origin };
    } catch { /* Wait only for this fresh fixture server to listen. */ }
    await delay(100);
  }
  throw new Error(`Backend did not become healthy: ${output}`);
}

async function stopServer(child) {
  if (child.exitCode !== null) { children.delete(child); return; }
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 3000);
  try { await exited; } finally { clearTimeout(force); children.delete(child); }
}

async function request(origin, route, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${origin}/api/v1${route}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  return { status: response.status, body: await response.json() };
}

function snapshotBusinessData() {
  return JSON.stringify(['users', 'wecom_departments', 'employee_reporting_lines'].map((table) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()
  ));
}

async function main() {
  assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Use Node 24 or newer');
  for (const envFile of [path.join(backendDir, '.env'), path.join(backendDir, '../.env'), path.join(backendDir, 'prisma/.env')]) {
    assert.ok(!fs.existsSync(envFile), 'Use a clean checkout without .env files; the test will not read existing configuration');
  }
  assert.ok(fs.existsSync(path.join(sourceDist, 'index.js')), 'Run npm run build first');

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'holang-startup-regression-'));
  const isolatedBackend = path.join(tempDir, 'app', 'backend');
  const distDir = path.join(isolatedBackend, 'dist');
  fs.mkdirSync(isolatedBackend, { recursive: true });
  fs.cpSync(sourceDist, distDir, { recursive: true });
  fs.symlinkSync(path.join(backendDir, 'node_modules'), path.join(isolatedBackend, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const schemaPath = path.join(tempDir, 'schema.prisma');
  fs.copyFileSync(path.join(backendDir, 'prisma/schema.prisma'), schemaPath);
  const dbPath = path.join(tempDir, 'fixture.db');
  const networkLog = path.join(tempDir, 'outbound-attempts.log');
  fs.writeFileSync(networkLog, '');
  const jwtSecret = crypto.randomBytes(48).toString('hex');
  const env = {
    DATABASE_URL: `file:${dbPath.replace(/\\/g, '/')}`,
    JWT_SECRET: jwtSecret,
    EMAIL_CRED_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    OA_TEST_NETWORK_LOG: networkLog,
  };
  const ddl = execFileSync(process.execPath, [path.join(backendDir, 'node_modules/prisma/build/index.js'), 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schemaPath, '--script'], {
    cwd: tempDir, env: cleanEnv(env), encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
  });
  db = new DatabaseSync(dbPath);
  db.exec(ddl);
  db.exec(fs.readFileSync(path.join(backendDir, 'sql/setup_config_tables.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(backendDir, 'sql/setup_rbac_menu.sql'), 'utf8'));
  const password = crypto.randomBytes(20).toString('hex');
  const passwordHash = await bcrypt.hash(password, 10);
  const insert = db.prepare('INSERT INTO users (id, name, email, password, role, isActive, must_change_password, wecomUserId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [id, name, role, active, mustChange, wecomId, email] of [
    ['fixture-admin', 'Fixture Admin', 'ADMIN', 1, 0, null, 'admin@example.invalid'],
    ['fixture-sales', 'Fixture Sales', 'SALES', 1, 0, null, 'sales@example.invalid'],
    ['fixture-first', 'Fixture First', 'SALES', 1, 1, null, 'first@example.invalid'],
    ['fixture-disabled', 'Fixture Disabled', 'SALES', 0, 0, null, 'disabled@example.invalid'],
    ['fixture-oauth-user', 'Fixture OAuth', 'SALES', 1, 0, 'fixture-wecom', 'oauth@example.invalid'],
  ]) insert.run(id, name, email, passwordHash, role, active, mustChange, wecomId, Date.now(), Date.now());

  const running = await startServer(distDir, env);
  assert.deepEqual(await request(running.origin, '/auth/capabilities'), { status: 200, body: { wecomEnabled: false } });
  pass('compiled index starts and /health returns 200 without WeCom credentials');
  const login = (username, suppliedPassword = password) => request(running.origin, '/auth/login', { method: 'POST', body: { username, password: suppliedPassword } });
  const adminLogin = await login('Fixture Admin');
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.body.data.token;
  assert.equal(jwt.verify(adminToken, jwtSecret).id, 'fixture-admin');
  const salesLogin = await login('Fixture Sales');
  assert.equal(salesLogin.status, 200);
  const salesToken = salesLogin.body.data.token;
  assert.equal((await login('Fixture Admin', 'wrong-password')).status, 401);
  assert.equal((await login('Fixture Disabled')).status, 401);
  const firstLogin = await login('Fixture First');
  assert.equal(firstLogin.status, 200);
  assert.equal(firstLogin.body.mustChangePassword, true);
  assert.equal(firstLogin.body.data, null);
  assert.equal(firstLogin.body.token, undefined);
  const newPassword = crypto.randomBytes(20).toString('hex');
  const changed = await request(running.origin, '/auth/force-change-password', { method: 'POST', body: { username: 'Fixture First', oldPassword: password, newPassword } });
  assert.equal(changed.status, 200);
  assert.equal(jwt.verify(changed.body.data.token, jwtSecret).id, 'fixture-first');
  assert.equal(db.prepare('SELECT must_change_password AS required FROM users WHERE id = ?').get('fixture-first').required, 0);
  assert.equal((await login('Fixture First')).status, 401);
  const afterChange = await login('Fixture First', newPassword);
  assert.equal(afterChange.status, 200);
  assert.equal(jwt.verify(afterChange.body.data.token, jwtSecret).id, 'fixture-first');
  pass('password login, wrong/disabled rejection and first-login password change');

  const tampered = jwt.sign({ id: 'fixture-admin' }, crypto.randomBytes(48).toString('hex'));
  const expired = jwt.sign({ id: 'fixture-admin' }, jwtSecret, { expiresIn: -1 });
  for (const token of [undefined, tampered, expired]) {
    assert.equal((await request(running.origin, '/wecom/contacts', { token })).status, 401);
  }
  assert.equal((await request(running.origin, '/wecom/sync', { method: 'POST', token: salesToken })).status, 403);
  pass('missing/forged/expired JWT and non-admin sync remain denied');

  const beforeUnavailable = snapshotBusinessData();
  for (const [route, options] of [
    ['/wecom/contacts', { token: adminToken }],
    ['/wecom/sync', { method: 'POST', token: adminToken }],
    ['/auth/wecom/url', {}],
    ['/auth/wecom/callback?code=fixture-code', {}],
    ['/auth/wecom/login', { method: 'POST', body: { code: 'fixture-code' } }],
  ]) {
    const response = await request(running.origin, route, options);
    assert.equal(response.status, 503, `${route}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.code, 503);
    assert.equal(response.body.data, null);
    assert.equal(typeof response.body.traceId, 'string');
    assert.ok(response.body.traceId.length > 0);
    assert.match(response.body.message, /企微|企业微信|WeCom|WECOM/);
  }
  assert.equal(snapshotBusinessData(), beforeUnavailable, 'failed WeCom calls must not change directory/user business data');
  for (const route of ['/wecom/users', '/wecom/departments']) {
    const response = await request(running.origin, route, { token: adminToken });
    assert.equal(response.status, 200, 'local database-backed routes remain usable');
  }
  assert.equal(fs.readFileSync(networkLog, 'utf8'), '', 'startup/login/unavailable requests must make zero outbound attempts');
  pass('unconfigured WeCom HTTP routes return 503, preserve business data and make zero outbound requests');
  await stopServer(running.child);

  const withoutJwt = { ...env };
  delete withoutJwt.JWT_SECRET;
  const noJwtServer = await startServer(distDir, withoutJwt);
  const refusedLogin = await request(noJwtServer.origin, '/auth/login', { method: 'POST', body: { username: 'Fixture Admin', password } });
  assert.equal(refusedLogin.status, 500);
  assert.ok(!refusedLogin.body.data?.token);
  const refusedProfile = await request(noJwtServer.origin, '/auth/profile', { token: adminToken });
  assert.equal(refusedProfile.status, 500);
  await stopServer(noJwtServer.child);
  assert.equal(fs.readFileSync(networkLog, 'utf8'), '');
  pass('missing JWT secret cannot sign or authenticate a business token');

  const cases = {
    'both missing': {},
    'both whitespace': { WECOM_CORPSECRET: ' \t ', WECOM_OAUTH_SECRET: ' \t ' },
    'directory only': { WECOM_CORPSECRET: 'fixture-directory' },
    'OAuth only': { WECOM_OAUTH_SECRET: 'fixture-oauth' },
    'both configured': { WECOM_CORPSECRET: 'fixture-directory', WECOM_OAUTH_SECRET: 'fixture-oauth' },
    'directory and blank OAuth': { WECOM_CORPSECRET: 'fixture-directory', WECOM_OAUTH_SECRET: ' \t ' },
    'OAuth and blank directory': { WECOM_OAUTH_SECRET: 'fixture-oauth', WECOM_CORPSECRET: ' \t ' },
  };
  for (const [name, config] of Object.entries(cases)) {
    const output = execFileSync(process.execPath, ['--require', guard, serviceCase], {
      cwd: tempDir,
      env: cleanEnv({ ...env, ...config, WECOM_CORPID: 'fixture-corp', OAUTH_REDIRECT_URI: 'https://example.invalid/callback', OA_TEST_DIST: distDir, OA_TEST_DB: dbPath, OA_TEST_CASE: name }),
      encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
    });
    process.stdout.write(output);
  }
  assert.equal(fs.readFileSync(networkLog, 'utf8'), '');
  pass('7 independent configuration cases and configured token caches use mocks only');
  console.log(JSON.stringify({ result: 'PASS', groups: passes.length, serviceCases: Object.keys(cases).length, outboundAttempts: 0, existingDatabaseUsed: false }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const child of children) await stopServer(child);
  if (db) db.close();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});
