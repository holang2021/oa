const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const backendDir = path.resolve(__dirname, '..');
const runtimeDir = path.resolve(process.env.HOLANG_OA_RUNTIME_DIR || 'F:\\HOLANG_OA_RUNTIME');
const envPath = path.join(runtimeDir, '.env');
const entryPath = path.join(backendDir, 'dist', 'index.js');

function runtimeEnvironment(content, inherited = process.env) {
  const childEnv = { ...inherited, WECOM_OAUTH_SECRET: '', WECOM_CORPSECRET: '' };
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    childEnv[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return childEnv;
}

function start() {
  if (!fs.existsSync(envPath)) {
    console.error('Missing runtime .env: ' + envPath);
    process.exit(1);
  }
  if (!fs.existsSync(entryPath)) {
    console.error('Missing backend build entry: ' + entryPath + ' (run npm run build in backend first)');
    process.exit(1);
  }

  const childEnv = runtimeEnvironment(fs.readFileSync(envPath, 'utf8'));

  const child = spawn(process.execPath, [entryPath], {
    cwd: runtimeDir,
    env: childEnv,
    stdio: 'inherit',
    windowsHide: true,
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      if (!child.killed) child.kill(sig);
    });
  }

  child.on('exit', (code) => {
    process.exit(code ?? 0);
  });
}

if (require.main === module) start();
module.exports = { runtimeEnvironment };
