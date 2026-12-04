const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const express = require('express')
const puppeteer = require('puppeteer')
const { runtimeEnvironment } = require('./local-runtime-start.cjs')

test('独立运行版只接受本机明确配置的企微能力', () => {
  const inherited = { WECOM_OAUTH_SECRET:'synthetic-inherited', WECOM_CORPSECRET:'synthetic-other' }
  const disabled = runtimeEnvironment('PORT=3001', inherited)
  assert.equal(disabled.WECOM_OAUTH_SECRET, '')
  assert.equal(disabled.WECOM_CORPSECRET, '')
  assert.equal(runtimeEnvironment('WECOM_OAUTH_SECRET=synthetic-runtime', inherited).WECOM_OAUTH_SECRET, 'synthetic-runtime')
})

test('登录页按公开能力显示企微，401 不刷新；回调遵守同源脚本策略', async context => {
  const front = path.resolve(__dirname, '../../packages/oa')
  const dir = fs.mkdtempSync(path.join(process.platform === 'win32' ? 'F:/Codex/Temp' : os.tmpdir(), 'login-capabilities-'))
  const bundle = await require(require.resolve('esbuild', { paths: [front] })).build({
    stdin: { contents: "import React from 'react';import {createRoot} from 'react-dom/client';import Login from './src/pages/Login';createRoot(document.body.appendChild(document.createElement('main'))).render(<Login onLogin={()=>{throw Error('unexpected login')}}/>);", resolveDir: front, loader: 'tsx' },
    jsx: 'automatic', bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  })
  const app = express()
  let capabilities = false
  app.use((_req, res, next) => { res.set('Content-Security-Policy', "script-src 'self'; script-src-attr 'none'"); next() })
  app.get('/login', (_req, res) => res.send('<!doctype html><body><script src="/app.js"></script></body>'))
  app.get('/app.js', (_req, res) => res.type('js').send(bundle.outputFiles[0].text))
  app.get('/api/v1/auth/capabilities', (_req, res) => res.json({ wecomEnabled: capabilities }))
  app.post('/api/v1/auth/login', (_req, res) => res.status(401).json({ message: '账号或密码错误' }))
  app.use(express.static(path.join(front, 'public')))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const child = spawn(process.env.OA_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ['--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + dir, '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'],
    { stdio: 'ignore', windowsHide: true })
  const portFile = path.join(dir, 'DevToolsActivePort')
  for (let attempt = 0; attempt < 150 && !fs.existsSync(portFile); attempt++) await delay(100)
  const [port, endpoint] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
  const browser = await puppeteer.connect({ browserWSEndpoint: 'ws://127.0.0.1:' + port + endpoint, protocolTimeout: 15000 })
  child.unref()
  context.after(() => browser.close())
  const page = await browser.newPage()
  const origin = 'http://127.0.0.1:' + server.address().port
  await page.goto(origin + '/login', { waitUntil: 'networkidle0' })
  assert.equal(await page.evaluate(() => document.body.textContent.includes('使用企业微信登录')), false)
  await page.evaluate(() => { window.qaMarker = true })
  await page.type('[autocomplete="username"]', 'fixture')
  await page.type('[autocomplete="current-password"]', 'synthetic-invalid')
  await page.click('button[type="submit"]')
  await page.waitForFunction(() => document.body.textContent.includes('账号或密码错误'))
  assert.ok(await page.evaluate(() => window.qaMarker))
  capabilities = true
  await page.reload()
  await page.waitForFunction(() => document.body.textContent.includes('使用企业微信登录'))
  await page.goto(origin + '/auth-callback.html?state=invalid', {waitUntil:'networkidle0'})
  assert.equal(await page.$eval('#title', element => element.textContent), '登录失败')
  assert.equal(new URL(page.url()).search, '')
  await page.close()
})
