const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { DatabaseSync, backup } = require('node:sqlite')

const project = path.resolve(__dirname, '../..')
const releaseFiles = [
  'backend/package.json', 'backend/package-lock.json', 'backend/tsconfig.json', 'backend/prisma/schema.prisma',
  'backend/scripts/local-runtime-backup.cjs', 'backend/sql/setup_config_tables.sql', 'backend/sql/setup_pi_items.sql',
  'backend/sql/setup_customer_grade_defaults.sql', 'backend/sql/setup_export_docs.sql', 'backend/sql/setup_rbac_menu.sql',
  'packages/oa/package.json', 'packages/oa/package-lock.json', 'packages/oa/index.html', 'packages/oa/tsconfig.json',
  'packages/oa/vite.config.ts', 'packages/oa/tailwind.config.js', 'packages/oa/postcss.config.js',
  ...['HOLANG.png','HOLANG_Logo_Official.png','auth-callback.html','auth-callback.js','vite.svg',
    'aftersale-tickets-mock.json','huoban_blueprint.json'].map(name => 'packages/oa/public/' + name),
]
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true }).trim()

async function sha256(file) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function verifyDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    for (const name of ['customers','pis','orders','export_docs','rbac_menu_config']) {
      assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table', name))
    }
    assert.ok(db.prepare("SELECT 1 FROM users WHERE role='ADMIN' AND isActive=1 LIMIT 1").get(), 'No active administrator')
    assert.equal(db.prepare('SELECT count(*) n FROM email_bindings').get().n, 0, 'Mail bindings require separate encryption-key custody before migration')
    for (const [table, field] of [['contracts','filePath'], ['customers','attachments'], ['customers','contractFile'],
      ['orders','contractFile'], ['invoices','invoiceFile']]) {
      assert.ok(!db.prepare(`SELECT 1 FROM ${table} WHERE trim(coalesce(${field},'')) NOT IN ('','[]','null') LIMIT 1`).get(),
        'External attachments must be reconciled before a database-only migration')
    }
  } finally { db.close() }
}

function archiveRelease(target, sha) {
  const root = git(project, 'rev-parse', '--show-toplevel')
  const tree = sha + ':' + path.relative(root, project).split(path.sep).join('/')
  const dirs = ['backend/src', 'packages/oa/src']
  const sources = git(root, 'ls-tree', '-r', tree, '--', ...dirs).split('\n')
  for (const entry of sources) {
    assert.match(entry, /^100(644|755) blob [0-9a-f]+\t(?:backend|packages\/oa)\/src\/[\w./-]+\.(?:tsx?|css|md)$/)
  }
  const scripts = ['cloud-bootstrap-ubuntu.sh','rollback.sh'].map(name => 'deploy/cloud-migration/' + name)
    .filter(name => git(root, 'ls-tree', tree, '--', name))
  for (const name of [...releaseFiles, ...scripts]) {
    assert.match(git(root, 'ls-tree', tree, '--', name), /^100(644|755) blob /, 'Missing regular release file: ' + name)
  }
  git(root, 'archive', '--format=tar', '--output=' + target, tree, '--', ...dirs, ...releaseFiles, ...scripts,
    ':(exclude,glob)**/__tests__/**', ':(exclude,glob)**/*.test.ts', ':(exclude,glob)**/*.md')
}

async function exportBundle(runtimeDir, sha) {
  assert.match(sha, /^[0-9a-f]{40}$/)
  const sourceFile = path.join(runtimeDir, 'data', 'holang-crm.db')
  const privateRoot = path.join(runtimeDir, 'backups')
  for (const name of [runtimeDir, path.dirname(sourceFile), sourceFile, privateRoot]) {
    assert.equal(fs.realpathSync.native(name).toLowerCase(), path.resolve(name).toLowerCase(), 'Refuse redirected runtime path')
  }
  for (const name of ['uploads','config']) {
    const folder = path.join(runtimeDir, name)
    if (fs.existsSync(folder)) {
      assert.ok(!fs.lstatSync(folder).isSymbolicLink() && !fs.readdirSync(folder, {recursive:true, withFileTypes:true}).some(entry => !entry.isDirectory()),
        'Runtime ' + name + ' requires separate reconciliation')
    }
  }
  verifyDatabase(sourceFile)
  const dir = fs.mkdtempSync(path.join(privateRoot, '.cloud-partial-'))
  const snapshot = path.join(dir, 'holang-crm.db')
  const source = new DatabaseSync(sourceFile, {readOnly:true, timeout:5000})
  try { await backup(source, snapshot) } finally { source.close() }
  const portable = new DatabaseSync(snapshot)
  try { assert.equal(portable.prepare('PRAGMA journal_mode=DELETE').get().journal_mode, 'delete') }
  finally { portable.close() }
  verifyDatabase(snapshot)
  archiveRelease(path.join(dir, 'release.tar'), sha)
  fs.writeFileSync(path.join(dir, 'RELEASE'), sha + '\n', {flag:'wx', mode:0o600})
  const entries = []
  for (const name of ['holang-crm.db','release.tar','RELEASE']) {
    entries.push(await sha256(path.join(dir, name)) + '  ' + name)
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), entries.join('\n') + '\n', {flag:'wx', mode:0o600})
  assert.deepEqual(fs.readdirSync(dir).sort(), ['RELEASE','SHA256SUMS','holang-crm.db','release.tar'])
  const ready = path.join(privateRoot, 'cloud-' + sha.slice(0,12) + '-' + path.basename(dir).slice(-6))
  fs.renameSync(dir, ready)
  return { directory:ready, manifestSha256:await sha256(path.join(ready, 'SHA256SUMS')), release:sha }
}

if (require.main === module) {
  const sha = git(project, 'rev-parse', 'HEAD')
  assert.equal(git(project, 'branch', '--show-current'), 'system-build')
  assert.equal(git(project, 'rev-parse', 'origin/system-build'), sha, 'Not the tracked release')
  exportBundle('F:\\HOLANG_OA_RUNTIME', sha).then(result => console.log(JSON.stringify(result)))
    .catch(() => { console.error('Export refused. Check schema, attachment/key custody, paths and disk space. Partial folders are not deployable.'); process.exitCode = 1 })
}
module.exports = { exportBundle, verifyDatabase, sha256 }
