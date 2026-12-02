const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { DatabaseSync, backup } = require('node:sqlite');
const { setInterval } = require('node:timers/promises');

const backend = path.resolve(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: backend, encoding: 'utf8' });
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function roundTrip(file, destination, expectedHash) {
  assert.equal(sha256(file), expectedHash, 'backup checksum mismatch');
  fs.copyFileSync(file, destination, fs.constants.COPYFILE_EXCL);
  assert.equal(sha256(destination), expectedHash, 'restore checksum mismatch');
}

function snapshot(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const counts = Object.fromEntries(tables.map(({ name }) => {
    const identifier = '"' + name.replaceAll('"', '""') + '"';
    return [name, db.prepare('SELECT count(*) AS total FROM ' + identifier).get().total];
  }));
  const orders = db.prepare('SELECT o.orderCode, c.id, o.salesType, o.amount, o.amountWithoutTax, i.currency FROM orders o JOIN customers c ON c.id=o.customerId JOIN order_items i ON i.orderId=o.id ORDER BY o.orderCode').all();
  const settings = db.prepare("SELECT rate, prefix, config_json FROM currencies, code_rules, field_configs WHERE currencies.id='EUR' AND code_rules.id='fixture' AND field_configs.module='fixture'").get();
  return { counts, settings, orders: orders.map(row => Object.values(row)) };
}

function insertOrder(db, id, salesType, gross, net, currency) {
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO customers(id,companyName,salesType,updatedAt) VALUES(?,?,?,CURRENT_TIMESTAMP)').run(id, 'Fixture ' + id, salesType);
    db.prepare('INSERT INTO orders(id,orderCode,customerId,salesType,amount,amountWithoutTax,updatedAt) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)').run(id, id, id, salesType, gross, net);
    db.prepare('INSERT INTO order_items(id,orderId,currency) VALUES(?,?,?)').run(id, id, currency);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function main() {
  assert.equal(process.argv.length, 2, 'fixture only; no database path accepted');
  const candidate = git('rev-parse', 'HEAD').trim();
  const prefix = git('rev-parse', '--show-prefix').trim();
  const outputs = path.resolve(backend, '../outputs');
  fs.mkdirSync(outputs, { recursive: true });
  const run = fs.mkdtempSync(path.join(outputs, 'sqlite-restore-drill-'));
  const schema = path.join(run, 'schema.prisma');
  fs.writeFileSync(schema, git('show', candidate + ':' + prefix + 'prisma/schema.prisma'), { flag: 'wx' });
  const env = { HOME: run, USERPROFILE: run, APPDATA: run, LOCALAPPDATA: run, TEMP: run, TMP: run,
    DATABASE_URL: 'file:unused.sqlite', CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' };
  for (const key of ['PATH', 'SystemRoot', 'WINDIR']) if (process.env[key]) env[key] = process.env[key];
  const ddl = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'diff',
    '--from-empty', '--to-schema-datamodel', schema, '--script'], { cwd: run, env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(ddl.status, 0, 'offline SQLite schema generation failed');
  const source = new DatabaseSync(path.join(run, 'fixture.sqlite'));
  const rounds = [];
  const expected = [['A', 'A', 'INTERNAL', 113, 100, 'CNY'], ['B', 'B', 'EXTERNAL', 200, 200, 'EUR']];
  try {
    assert.equal(source.prepare('PRAGMA journal_mode=WAL').get().journal_mode, 'wal');
    source.exec('PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=0;');
    source.exec(ddl.stdout);
    source.exec(git('show', candidate + ':' + prefix + 'sql/setup_config_tables.sql'));
    source.exec("UPDATE currencies SET rate=8 WHERE id='EUR'; INSERT INTO code_rules (id,prefix) VALUES ('fixture','QA'); INSERT INTO field_configs (module,config_json) VALUES ('fixture','{}');");
    insertOrder(source, 'A', 'INTERNAL', 113, 100, 'CNY');
    for await (const tick of setInterval(1000, true)) {
      assert.equal(tick, true);
      const number = rounds.length + 1;
      const startedAt = new Date().toISOString();
      const original = snapshot(source);
      assert.deepEqual(original.orders, expected.slice(0, number));
      assert.deepEqual(Object.values(original.settings), [8, 'QA', '{}']);
      for (const table of ['currencies', 'code_rules', 'field_configs']) assert.ok(table in original.counts);
      assert.ok(fs.statSync(path.join(run, 'fixture.sqlite-wal')).size > 0);
      const filename = 'backup-' + number + '.sqlite';
      const file = path.join(run, filename);
      await backup(source, file);
      rounds.push({ number, startedAt, filename, sha256: sha256(file), original });
      if (number === 2) break;
      insertOrder(source, 'B', 'EXTERNAL', 200, 200, 'EUR');
    }
  } finally {
    source.close();
  }
  const rejected = path.join(run, 'must-not-exist.sqlite');
  assert.throws(() => roundTrip(path.join(run, rounds[0].filename), rejected, '0'.repeat(64)), /backup checksum mismatch/);
  assert.equal(fs.existsSync(rejected), false);
  assert.notEqual(rounds[0].sha256, rounds[1].sha256);
  for (const round of rounds) {
    const destination = path.join(run, 'restore-' + round.number + '.sqlite');
    roundTrip(path.join(run, round.filename), destination, round.sha256);
    const restored = new DatabaseSync(destination, { readOnly: true });
    try { assert.deepEqual(snapshot(restored), round.original); } finally { restored.close(); }
  }
  fs.writeFileSync(path.join(run, 'evidence.json'), JSON.stringify({ candidate, timer: 'in-process 1s',
    roundTrips: rounds, checksumMismatchRejected: true, integrityAndForeignKeysPassed: true }, null, 2), { flag: 'wx' });
  console.log(path.basename(run) + ': PASS two SQLite restore points, tables=' + Object.keys(rounds[1].original.counts).length);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
