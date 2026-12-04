const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const express = require('express')
const puppeteer = require('puppeteer')

test('CI / PL 已保存草稿：列表和编辑页打印回归', { timeout: 90000 }, async context => {
  const front = path.resolve(__dirname, '../../packages/oa')
  const dir = fs.mkdtempSync(path.join(process.platform === 'win32' ? 'F:/Codex/Temp' : require('node:os').tmpdir(), 'ci-pl-print-'))
  const route = '/export/export-docs'
  const rows = [
    { name: 'QA-ALPHA <A>', spec: 'Spec & A', hsCode: 'QA-HS-1', qty: 2, price: 11.25, amount: 22.5, package: 'CRATE A', nw: 12.5, gw: 15 },
    { name: 'QA-BETA & B', spec: 'Spec B', hsCode: 'QA-HS-2', qty: 5, price: 19.75, amount: 98.75, package: 'CRATE B', nw: 20.5, gw: 25 },
  ]
  const bundle = await require(require.resolve('esbuild', { paths: [front] })).build({
    stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {BrowserRouter,Routes,Route} from 'react-router-dom';
      import List from './src/pages/export/ExportDocs'; import Editor from './src/pages/export/ExportDocForm';
      createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
        <Route path="${route}" element={<List/>}/><Route path="${route}/:kind/:id/edit" element={<Editor/>}/>
      </Routes></BrowserRouter>);`, resolveDir: front, loader: 'tsx' }, jsx: 'automatic', bundle: true,
    write: false, define: { 'process.env.NODE_ENV': '"production"' },
  })
  const app = express()
  const faults = []
  const empty = { list: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } }
  const config = { bank_accounts: [{ currency: 'EUR', accountType: 'FOREIGN', accountNo: 'QA-NOT-AN-ACCOUNT',
    beneficiary: 'QA Seller', beneficiaryBank: 'QA Bank', swiftCode: 'QA-ONLY', bankAddress: 'QA address' }],
    company_profile: [{ addressEn: 'QA address', tel: 'QA-TEL', email: 'qa@example.invalid' }] }
  process.env.TSX_DISABLE_CACHE = '1'
  require('tsx/cjs')
  const { emptyDoc, emptyItem } = require('../../packages/oa/src/services/exportDocStore.ts')
  const docs = ['CI', 'PL'].map(kind => ({ ...emptyDoc(kind), id: kind, code: 'QA-'+kind+'-204',
    buyerName: 'QA Buyer & Co', buyerAddress: 'QA ADDRESS', customerId: 'qa-buyer', docDate: '2026-12-03',
    currency: 'EUR', totalAmount: 121.25, totalPackages: '2 CRATES', transactionMethod: 'FOB', paymentTerm: 'QA TERMS', deliveryDate: 'QA DATE',
    items: rows.map(row => ({ ...emptyItem(), ...row })) }))
  app.get('/api/v1/export-docs/:id', (req, res) => res.json({ code: 0, data: docs.find(doc => doc.id === req.params.id) }))
  const attempts = new Set()
  app.put('/api/v1/export-docs/:id', express.json(), (req, res) => {
    if (!attempts.has(req.params.id)) {
      attempts.add(req.params.id)
      return res.status(503).json({ message: 'fixture unavailable' })
    }
    const index = docs.findIndex(doc => doc.id === req.params.id)
    docs[index] = { ...req.body, revision: 2 }
    res.json({ code: 0, data: docs[index] })
  })
  const responses = { currencies: [{ id: 'EUR', nameEn: 'Euro', symbol: '€', isActive: true, rate: 1000 }],
    'field-configs': config, customers: empty, pi: empty, 'export-docs': docs }
  app.get('/api/v1/:name', (req, res) => {
    if (!Object.hasOwn(responses, req.params.name)) { faults.push(req.params.name); return res.sendStatus(404) }
    res.json({ code: 0, data: responses[req.params.name] })
  })
  app.get('/HOLANG_Logo_Official.png', (_req, res) => res.sendFile(path.join(front,'public/HOLANG_Logo_Official.png')))
  app.get('/fixture.js', (_req, res) => res.type('js').send(bundle.outputFiles[0].text))
  app.get('/favicon.ico', (_req, res) => res.sendStatus(204))
  app.get([route, route + '/:kind/:id/edit'], (_req, res) => res.type('html').send('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/fixture.js"></script>'))
  app.use((req, res) => { faults.push(req.method + ' ' + req.path); res.sendStatus(404) })
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance)).once('error', reject)
  })
  context.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const origin = 'http://127.0.0.1:' + server.address().port
  const profile = path.join(dir, 'profile')
  const child = spawn(process.env.OA_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ['--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile,
      '--disable-background-networking', '--disable-sync', '--no-first-run', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true })
  let launchError
  child.once('error', err => { launchError = err })
  child.unref()
  const portFile = path.join(profile, 'DevToolsActivePort')
  let endpoint
  for (let attempt = 0; attempt < 150 && !endpoint; attempt++) {
    if (launchError) throw launchError
    try {
      const [port, route] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
      if (/^\d+$/.test(port) && /^\/devtools\/browser\/[\w-]+$/.test(route)) endpoint = 'ws://127.0.0.1:' + port + route
    } catch (err) { if (!['ENOENT','EBUSY','EACCES'].includes(err.code)) throw err }
    if (!endpoint) await delay(100)
  }
  assert.ok(endpoint, '测试浏览器未在独立临时目录就绪')
  const browser = await puppeteer.connect({ browserWSEndpoint: endpoint, protocolTimeout: 20000 })
  context.after(() => browser.close())
  const tab = await (await browser.createIncognitoBrowserContext()).newPage()
  tab.setDefaultTimeout(8000)
  tab.on('pageerror', error => faults.push(error.name))
  await tab.setRequestInterception(true)
  tab.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === origin || url.protocol === 'data:') return request.continue()
    faults.push('non-fixture origin')
    return request.abort()
  })
  await tab.evaluateOnNewDocument(() => {
    const originalSet = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'holang.exportDocs.v1') throw Error('禁止写回旧草稿')
      return originalSet.call(this, key, value)
    }
    const open = window.open.bind(window)
    window.open = (...args) => {
      const popup = open(...args)
      if (popup) popup.print = () => { popup.document.documentElement.dataset.printRequested = 'yes' }
      return popup
    }
  })
  async function click(label) {
    const handle = await tab.waitForFunction(text => [...document.querySelectorAll('button')].find(button =>
      button.textContent.trim() === text && !button.disabled), { polling: 100 }, label)
    await handle.asElement().click()
  }
  for (const kind of ['CI', 'PL']) await context.test(kind, async () => {
    const prints = []
    for (const entry of ['list', 'editor']) {
      await tab.goto(origin + route)
      if (kind === 'PL') await click('装箱单 PL')
      if (entry === 'editor') {
        await click('编辑')
        await tab.waitForFunction(expected => location.pathname === expected, {}, route + '/' + kind + '/' + kind + '/edit')
      }
      await tab.waitForFunction(() => localStorage.getItem('holang_bank_accounts_v1')?.includes('QA-NOT-AN-ACCOUNT'))
      await click(entry === 'editor' ? '导出 PDF（预览）' : 'PDF')
      const [target] = await Promise.all([browser.waitForTarget(candidate => candidate.opener() === tab.target(), { timeout: 8000 }), click('打印 / 导出 PDF')])
      const popup = await target.page()
      try {
        await popup.waitForFunction(() => document.documentElement.dataset.printRequested === 'yes' &&
          [...document.images].some(img => img.complete && img.naturalWidth > 0))
        const { body, cells } = await popup.evaluate(() => ({ body: document.body.innerText,
          cells: [...document.querySelectorAll('table tbody tr')].map(row => [...row.cells].map(cell => cell.innerText)) }))
        assert.ok(body.includes('QA Buyer & Co') && body.includes('QA-' + kind + '-204'))
        assert.deepEqual(cells, rows.map((row, index) => kind === 'CI'
          ? [String(index + 1), row.name, row.spec, row.qty + ' pcs', row.price.toFixed(2), row.amount.toFixed(2)]
          : [String(index + 1), row.hsCode, row.name, row.qty + ' pcs', row.package, String(row.nw), String(row.gw)]))
        if (kind === 'CI') {
          for (const fact of ['COMMERCIAL INVOICE','Unit Price (€)','Total (€)','€121.25','SAY TOTAL EUR','QA-NOT-AN-ACCOUNT']) assert.ok(body.includes(fact), fact)
          assert.doesNotMatch(body, /人民币|CNY|USD|121,?250/)
        } else {
          for (const fact of ['PACKING LIST', '2 CRATES']) assert.ok(body.includes(fact), fact)
          assert.match(body, /TOTAL N\.W \(KGS\):\s*33\b/)
          assert.match(body, /TOTAL G\.W \(KGS\):\s*40\b/)
          assert.doesNotMatch(body, /Unit Price|Total Amount|Amount in Words|Bank details|QA-NOT-AN-ACCOUNT|EUR|USD|CNY|[€¥$]|11\.25|19\.75|22\.50|98\.75|121\.25/i)
        }
        const base = path.join(dir, kind + '-' + entry)
        await popup.pdf({ path: base + '.pdf', preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false })
        execFileSync('pdftoppm', ['-r', '96', '-png', base + '.pdf', base])
        prints.push(fs.readdirSync(dir).filter(name => name.startsWith(path.basename(base) + '-') && name.endsWith('.png')).sort()
          .map(name => fs.readFileSync(path.join(dir, name))))
      } finally { await popup.close(); await tab.bringToFront() }
    }
    assert.ok(prints[0].length > 0)
    assert.equal(prints[0].length, prints[1].length)
    for (const [index, page] of prints[0].entries()) assert.ok(page.equals(prints[1][index]), kind + ' 成品第 ' + (index + 1) + ' 页不一致')
    await tab.goto(origin + route + '/' + kind + '/' + kind + '/edit')
    const address = await tab.waitForFunction(() => [...document.querySelectorAll('input')].find(input => input.value === 'QA ADDRESS'))
    await address.asElement().click()
    await tab.keyboard.press('End')
    await tab.keyboard.type(' revised')
    await click('保存')
    await tab.waitForFunction(() => document.body.innerText.includes('fixture unavailable'))
    assert.equal(await address.asElement().evaluate(input => input.value), 'QA ADDRESS revised')
    await click('保存')
    await tab.waitForFunction(expected => location.search === '?kind=' + expected, {}, kind)
    await tab.reload()
    await click('编辑')
    await tab.waitForFunction(() => [...document.querySelectorAll('input')].some(input => input.value === 'QA ADDRESS revised'))
  })
  assert.deepEqual(faults, [])
  context.diagnostic('四份隔离成品：' + dir)
})
