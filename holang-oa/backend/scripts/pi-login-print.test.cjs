const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const express = require('express')
const puppeteer = require('puppeteer')
const { createPiPrintFixture } = require('./pi-print-fixture.cjs')

test('默认外销销售：密码登录 → 实际菜单 → 本人 PI → 打印窗口', { timeout: 120000 }, async context => {
  const { front, dir, file, prisma, actor, id } = await createPiPrintFixture(context, 'pi-login-print-')
  const password = randomBytes(24).toString('hex')
  for (const name of ['JWT_SECRET', 'WECOM_CORPID', 'WECOM_CORPSECRET', 'WECOM_OAUTH_SECRET']) process.env[name] = randomBytes(32).toString('hex')
  const user = await prisma.user.update({ where: { id: actor.id }, data: { password: await require('bcrypt').hash(password, 10) }, select: { name: true } })
  const peer = await prisma.customer.create({ data: { companyName: 'QA peer buyer', salesType: 'EXTERNAL', salesOwnerId: 'qa-peer' } })
  await prisma.pi.create({ data: { piNo: 'QA-PEER-ONLY', customerId: peer.id, salesType: 'EXTERNAL' } })
  const seed = new DatabaseSync(file)
  try {
    seed.exec(fs.readFileSync(path.resolve(__dirname, '../sql/setup_config_tables.sql'), 'utf8'))
    seed.prepare('INSERT OR REPLACE INTO currencies (id,name,name_en,symbol,rate,is_active) VALUES (?,?,?,?,?,1)').run('EUR','欧元','Euro','€',1000)
    const put = seed.prepare('INSERT INTO field_configs (module,config_json) VALUES (?,?)')
    put.run('bank_accounts', JSON.stringify([{ currency: 'EUR', accountType: 'FOREIGN', accountNo: 'QA-NOT-AN-ACCOUNT',
      beneficiary: 'QA seller', swiftCode: 'QA-ONLY', beneficiaryBank: 'QA bank', bankAddress: 'QA address' }]))
    put.run('company_profile', JSON.stringify([{ addressEn: 'QA address', tel: 'QA-TEL', email: 'qa@example.invalid' }]))
  } finally { seed.close() }

  const dist = path.join(dir, 'dist')
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import {build} from 'vite'; import react from '@vitejs/plugin-react';
    await build({configFile:false,publicDir:false,envDir:process.argv[2],cacheDir:process.argv[2]+'/cache',plugins:[react()],
      build:{outDir:process.argv[1],emptyOutDir:false},logLevel:'error'});
  `, dist, dir], { cwd: front, stdio: 'ignore', timeout: 60000 })
  const app = express()
  const traffic = []
  const allowed = new Set(['POST /auth/login', 'GET /pi', 'GET /pi/' + id, 'GET /field-configs', 'GET /currencies',
    'GET /dashboard/stats', 'GET /dashboard/pipeline-summary', 'GET /dashboard/recent-activities', 'GET /targets/my/current'])
  app.use('/api/v1', (req, res, next) => {
    const action = req.method + ' ' + req.path
    res.on('finish', () => traffic.push([action, res.statusCode]))
    if (!allowed.has(action)) return res.sendStatus(404)
    next()
  }, express.json())
  for (const [prefix, moduleName] of Object.entries({ auth: 'auth', pi: 'pi', dashboard: 'dashboard', targets: 'target',
    'field-configs': 'fieldConfig', currencies: 'currency' })) {
    app.use('/api/v1/' + prefix, require('../src/routes/' + moduleName + '.routes').default)
  }
  app.use('/api/v1', (_req, res) => res.sendStatus(404))
  app.get('/HOLANG_Logo_Official.png', (_req, res) => res.sendFile(path.join(front, 'public/HOLANG_Logo_Official.png')))
  app.use(express.static(dist))
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')))
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ code: error.statusCode || 500, data: null }))
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance)).once('error', reject)
  })
  context.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await puppeteer.launch({ executablePath: process.env.OA_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: 'new', userDataDir: path.join(dir, 'profile'), timeout: 15000, protocolTimeout: 20000,
    args: ['--no-first-run', '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
  context.after(() => browser.close())
  const isolated = await browser.createIncognitoBrowserContext()
  const tab = await isolated.newPage()
  await tab.setViewport({ width: 1440, height: 1000 })
  tab.setDefaultTimeout(10000)
  await tab.setRequestInterception(true)
  tab.on('request', request => {
    const url = new URL(request.url())
    return url.origin === origin || url.protocol === 'data:' ? request.continue() : request.abort()
  })
  let stage = '账号登录'
  context.after(() => context.diagnostic('检查点：' + stage + '；接口状态：' + traffic.map(row => row.join(':')).join(', ')))
  async function clickButton(text) {
    const button = await tab.waitForFunction(label => [...document.querySelectorAll('button')]
      .find(button => button.textContent.trim() === label && !button.disabled), { polling: 100 }, text)
    await button.asElement().click()
  }
  await tab.goto(origin)
  await tab.waitForSelector('input[autocomplete=username]', { visible: true })
  assert.equal(await tab.$('a[href="/export/proforma-invoices"]'), null)
  await tab.type('input[autocomplete=username]', user.name)
  await tab.type('input[autocomplete=current-password]', password)
  await tab.click('button[type=submit]')
  await tab.waitForFunction(() => location.pathname === '/dashboard')
  stage = '工作台进入外销菜单'
  const link = 'nav a[href="/export/proforma-invoices"]'
  if (!await tab.$(link)) await clickButton('CRM · 外销')
  await tab.waitForSelector(link, { visible: true })
  await tab.click(link)
  await tab.waitForFunction(() => location.pathname === '/export/proforma-invoices' && document.body.innerText.includes('PI-QA-204'))
  const ownList = await tab.evaluate(() => document.querySelector('tbody')?.innerText || '')
  assert.match(ownList, /PI-QA-204/)
  assert.doesNotMatch(ownList, /QA-PEER-ONLY/)
  assert.ok(await tab.evaluate(() => document.body.innerText.includes('符合条件：1 张 PI')))
  stage = '详情预览与打印'
  await clickButton('预览 PDF')
  await tab.waitForFunction(() => document.body.innerText.includes('QA-ALPHA <A>'))
  await tab.evaluate(() => {
    const open = window.open.bind(window)
    window.open = (...args) => {
      const popup = open(...args)
      if (popup) popup.print = () => { popup.document.documentElement.dataset.qaPrintRequested = 'yes' }
      return popup
    }
  })
  const [target] = await Promise.all([browser.waitForTarget(candidate => candidate.opener() === tab.target(), { timeout: 10000 }),
    clickButton('打印 / 导出 PDF')])
  const popup = await target.page()
  await popup.waitForFunction(() => document.documentElement.dataset.qaPrintRequested === 'yes' &&
    [...document.images].some(image => image.complete && image.naturalWidth > 0))
  const body = await popup.evaluate(() => document.body.innerText)
  for (const fact of ['QA Buyer & Co', 'PI-QA-204', 'QA-ALPHA <A>', '2 pcs', '11.25', '22.50',
    'QA-BETA', '5 pcs', '19.75', '98.75', '€121.25', 'QA-NOT-AN-ACCOUNT']) assert.ok(body.includes(fact), fact)
  assert.doesNotMatch(body, /QA-PEER-ONLY|121,250|人民币/)
  const pdf = path.join(dir, 'login-menu-pi.pdf')
  await popup.pdf({ path: pdf, preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false })
  execFileSync('pdftoppm', ['-r','96','-png',pdf,path.join(dir, 'page')])
  assert.deepEqual(fs.readdirSync(dir).filter(name => /^page-\d+\.png$/.test(name)), ['page-1.png'])
  for (const action of ['POST /auth/login','GET /pi','GET /pi/' + id,'GET /field-configs','GET /currencies']) {
    assert.ok(traffic.some(([seen, status]) => seen === action && status === 200), action)
  }
  const completed = new Set()
  for (const [action, status] of traffic) {
    assert.ok(allowed.has(action), '隔离站点出现未允许的请求')
    if (status === 200) completed.add(action)
    else assert.ok(status === 304 && action.startsWith('GET ') && completed.has(action), action + ': ' + status)
  }
  stage = '隔离链路通过'
  context.diagnostic('合成账号、默认菜单、正式鉴权及单页 PDF 均已核对；证据：' + dir)
})
