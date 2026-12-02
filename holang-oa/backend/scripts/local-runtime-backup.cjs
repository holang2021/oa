const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

const runtimeDir = path.resolve(process.env.HOLANG_OA_RUNTIME_DIR || 'F:\\HOLANG_OA_RUNTIME');
const dbPath = path.join(runtimeDir, 'data', 'holang-crm.db');
const backupsDir = path.join(runtimeDir, 'backups');
const verifyRestore = process.argv.includes('--verify-restore');

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function main() {
  assert.equal(fs.existsSync(dbPath), true, 'Runtime database does not exist: ' + dbPath);
  fs.mkdirSync(backupsDir, { recursive: true });

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupsDir, `holang-crm-${ts}.db`);
  const shaFile = backupFile + '.sha256';

  const source = new DatabaseSync(dbPath, { timeout: 5000 });
  try {
    await backup(source, backupFile);
  } finally {
    source.close();
  }

  const hash = sha256(backupFile);
  fs.writeFileSync(shaFile, `${hash}  ${path.basename(backupFile)}\n`, 'utf8');

  let restoreSummary = null;
  if (verifyRestore) {
    const tempRestore = path.join(backupsDir, `_verify_restore_${ts}.db`);
    try {
      fs.copyFileSync(backupFile, tempRestore, fs.constants.COPYFILE_EXCL);
      assert.equal(sha256(tempRestore), hash, 'Restore SHA-256 mismatch');
      const restored = new DatabaseSync(tempRestore, { readOnly: true });
      try {
        assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(restored.prepare('PRAGMA foreign_key_check').all().length, 0);
        const counts = {};
        for (const tbl of ['users', 'currencies', 'code_rules', 'field_configs']) {
          counts[tbl] = restored.prepare(`SELECT count(*) AS c FROM "${tbl}"`).get().c;
        }
        restoreSummary = { integrity: 'ok', foreignKeys: 0, counts };
      } finally {
        restored.close();
      }
    } finally {
      if (fs.existsSync(tempRestore)) fs.unlinkSync(tempRestore);
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      timestamp: new Date().toISOString(),
      backupFile: path.basename(backupFile),
      sha256: hash,
      verifyRestore: restoreSummary,
    })
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exitCode = 1;
});
