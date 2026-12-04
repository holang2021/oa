const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const backendDir = path.resolve(__dirname, '..');
const bcrypt = require(path.join(backendDir, 'node_modules', 'bcrypt'));
const runtimeDir = path.resolve(process.env.HOLANG_OA_RUNTIME_DIR || 'F:\\HOLANG_OA_RUNTIME');

function ensureDirs() {
  for (const sub of ['', 'data', 'backups', 'logs']) {
    fs.mkdirSync(path.join(runtimeDir, sub), { recursive: true });
  }
}

function applyCrmSchema(db) {
  const readSql = name => fs.readFileSync(path.join(backendDir, 'sql', name), 'utf8');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('pis') WHERE name='items_json'").get()) {
    db.exec(readSql('setup_pi_items.sql'));
  }
  for (const name of ['setup_customer_grade_defaults.sql', 'setup_export_docs.sql', 'setup_rbac_menu.sql']) {
    db.exec(readSql(name));
  }
}

function initDatabase(dbPath) {
  if (fs.existsSync(dbPath)) {
    return { created: false };
  }
  const schemaPath = path.join(backendDir, 'prisma', 'schema.prisma');
  const readSql = name => fs.readFileSync(path.join(backendDir, 'sql', name), 'utf8');
  const configSql = readSql('setup_config_tables.sql');
  const env = {
    HOME: runtimeDir,
    USERPROFILE: runtimeDir,
    APPDATA: runtimeDir,
    LOCALAPPDATA: runtimeDir,
    TEMP: runtimeDir,
    TMP: runtimeDir,
    DATABASE_URL: 'file:unused.sqlite',
    CHECKPOINT_DISABLE: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
  };
  for (const key of ['PATH', 'SystemRoot', 'WINDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const ddl = spawnSync(
    process.execPath,
    [
      require.resolve('prisma/build/index.js', { paths: [backendDir] }),
      'migrate',
      'diff',
      '--from-empty',
      '--to-schema-datamodel',
      schemaPath,
      '--script',
    ],
    { cwd: path.dirname(dbPath), env, encoding: 'utf8', timeout: 30000, windowsHide: true }
  );
  assert.equal(ddl.status, 0, 'Prisma offline SQLite DDL generation failed');
  try {
    fs.closeSync(fs.openSync(dbPath, 'wx'));
  } catch (error) {
    if (error.code === 'EEXIST') return { created: false };
    throw error;
  }
  const db = new DatabaseSync(dbPath);
  try {
    assert.equal(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode, 'wal');
    db.exec('PRAGMA foreign_keys=ON;');
    db.exec('BEGIN');
    db.exec(ddl.stdout);
    db.exec(configSql);
    applyCrmSchema(db);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return { created: true };
}

function initEnv(envPath, dbPath) {
  if (fs.existsSync(envPath)) {
    return { created: false };
  }
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const emailEncKey = crypto.randomBytes(32).toString('hex');
  const dbUrl = 'file:' + dbPath.replace(/\\/g, '/');
  const content = [
    '# HOLANG OA Local Runtime Environment (never commit to git)',
    'PORT=3001',
    'NODE_ENV=production',
    `DATABASE_URL=${dbUrl}`,
    `JWT_SECRET=${jwtSecret}`,
    'JWT_EXPIRES_IN=7d',
    `EMAIL_CRED_ENCRYPTION_KEY=${emailEncKey}`,
    'FRONTEND_URL=http://192.168.3.157:3001',
    '',
  ].join('\n');
  fs.writeFileSync(envPath, content, { encoding: 'utf8', flag: 'wx' });
  return { created: true };
}

function ensureAdmin(dbPath, handoffPath) {
  const db = new DatabaseSync(dbPath);
  try {
    const existing = db.prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    if (existing) {
      return { created: false };
    }
    const id = 'usr_' + crypto.randomBytes(8).toString('hex');
    const rawPass = crypto.randomBytes(12).toString('base64url');
    const hash = bcrypt.hashSync(rawPass, 10);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, isActive, must_change_password, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 'ADMIN', 1, 1, ?, ?)`
    ).run(id, 'holang_admin', 'admin@holang.local', hash, now, now);

    const handoff = [
      'HOLANG All In One v3.0 - First Login Handoff (CONFIDENTIAL)',
      '==========================================================',
      'Local URL: http://127.0.0.1:3001',
      'LAN URL:   http://192.168.3.157:3001',
      'Username:  holang_admin  (or email: admin@holang.local)',
      `Password:  ${rawPass}`,
      '',
      'IMPORTANT:',
      '1. You will be forced to change this password on first login.',
      '2. Delete this file immediately after changing the password.',
      '',
    ].join('\r\n');
    fs.writeFileSync(handoffPath, handoff, { encoding: 'utf8', flag: 'w' });
    return { created: true };
  } finally {
    db.close();
  }
}

function writeCmdHelpers() {
  const startScript = path.join(__dirname, 'local-runtime-start.cjs');
  const backupScript = path.join(__dirname, 'local-runtime-backup.cjs');
  fs.writeFileSync(
    path.join(runtimeDir, 'start-oa.cmd'),
    `@echo off\r\nset HOLANG_OA_RUNTIME_DIR=${runtimeDir}\r\n"${process.execPath}" "${startScript}"\r\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(runtimeDir, 'run-backup.cmd'),
    `@echo off\r\nset HOLANG_OA_RUNTIME_DIR=${runtimeDir}\r\n"${process.execPath}" "${backupScript}" --verify-restore >> "${path.join(runtimeDir, 'logs', 'backup.log')}" 2>&1\r\n`,
    'utf8'
  );
}

function main() {
  ensureDirs();
  const dbPath = path.join(runtimeDir, 'data', 'holang-crm.db');
  const envPath = path.join(runtimeDir, '.env');
  const handoffPath = path.join(runtimeDir, 'FIRST_LOGIN_HANDOFF.txt');

  const dbRes = initDatabase(dbPath);
  const envRes = initEnv(envPath, dbPath);
  const adminRes = ensureAdmin(dbPath, handoffPath);
  writeCmdHelpers();

  console.log(
    JSON.stringify({
      ok: true,
      runtimeDir,
      dbCreated: dbRes.created,
      envCreated: envRes.created,
      adminCreated: adminRes.created,
      handoffFile: adminRes.created ? handoffPath : 'existing-admin-retained',
    })
  );
}

if (require.main === module) main();

module.exports = { initDatabase, applyCrmSchema };
