const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createPiPrintFixture } = require('./pi-print-fixture.cjs')
const { test } = require('node:test')
const puppeteer = require('puppeteer')

test('合成 PI：两处实际打印输出相同，读取失败不能出单', async context => {
  const { front, dir, prisma, actor, buyer, id } = await createPiPrintFixture(context, 'pi-print-check-')

  const controllers = require('../src/controllers/pi.controller')
  const bundle = await require(require.resolve('esbuild', { paths: [front] })).build({
    stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {BrowserRouter,Routes,Route} from 'react-router-dom';
      import List from './src/pages/export/ProformaInvoices'; import Editor from './src/pages/export/ProformaInvoiceForm';
      createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
        <Route path="/export/proforma-invoices" element={<List/>}/>
        <Route path="/export/proforma-invoices/:id/edit" element={<Editor/>}/></Routes></BrowserRouter>);`,
      resolveDir: front, loader: 'tsx' }, jsx: 'automatic', bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
  })
  const browser = await puppeteer.launch({ executablePath: process.env.OA_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: 'new', userDataDir: path.join(dir, 'profile'), timeout: 15000, protocolTimeout: 20000,
    args: ['--disable-background-networking', '--no-first-run', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'] })
  context.after(() => browser.close())
  const origin = 'http://pi-fixture.test'
  const route = '/export/proforma-invoices'
  const detailCodes = []
  let bankReadable = true
  const emptyPage = { list: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } }
  const requests = []
  const faults = []
  let stage = '准备浏览器'
  context.after(() => context.diagnostic('最后检查点：' + stage + '；页面异常：' + faults.join(', ')))
  async function serve(request) {
    const url = new URL(request.url())
    if (url.protocol === 'data:' && url.pathname.startsWith('image/') && request.resourceType() === 'image') return request.continue()
    if (url.origin !== origin || request.method() !== 'GET') { faults.push([request.method(), url.origin, request.resourceType()].join(' ')); return request.abort() }
    const send = (status, data) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) })
    if (url.pathname === '/HOLANG_Logo_Official.png') return request.respond({ status: 200, contentType: 'image/png',
      body: fs.readFileSync(path.join(front, 'public/HOLANG_Logo_Official.png')) })
    if (url.pathname.startsWith('/api/v1/')) {
      const endpoint = url.pathname.slice('/api/v1'.length)
      requests.push(endpoint)
      if (endpoint === '/pi' || endpoint === '/pi/' + id) {
        const detail = endpoint !== '/pi'
        let result, status = 200
        await controllers[detail ? 'getPiById' : 'getPis']({ user: actor, query: Object.fromEntries(url.searchParams), params: { id } },
          { json(value) { result = value } }, error => { status = error.statusCode || 500; result = { code: status, data: null, message: '不可读取' } })
        if (detail) detailCodes.push(status)
        return send(status, result)
      }
      if (endpoint === '/field-configs' && !bankReadable) return send(503, { code: 503, message: '测试配置不可读' })
      const config = { bank_accounts: [{ currency: 'EUR', accountType: 'FOREIGN', accountNo: 'QA-NOT-AN-ACCOUNT',
        beneficiary: 'QA seller', swiftCode: 'QA-ONLY', beneficiaryBank: 'QA bank', bankAddress: 'QA address' }],
        company_profile: [{ addressEn: 'QA address', tel: 'QA-TEL', email: 'qa@example.invalid' }] }
      const data = { '/customers': emptyPage, '/quotes': emptyPage, '/field-configs': config,
        '/currencies': [{ id: 'EUR', nameEn: 'Euro', symbol: '€', isActive: true, rate: 1000 }] }
      if (!(endpoint in data)) { faults.push(endpoint); return request.abort() }
      return send(200, { code: 0, data: data[endpoint] })
    }
    if (request.resourceType() === 'document') return request.respond({ status: 200, contentType: 'text/html', body: '<html><meta charset="utf-8"><div id="root"></div></html>' })
    return request.respond({ status: 204, body: '' })
  }
  async function page() {
    const tab = await browser.newPage()
    tab.setDefaultTimeout(8000)
    await tab.setRequestInterception(true)
    tab.on('request', request => serve(request).catch(() => { faults.push('fixture response failed') }))
    tab.on('pageerror', failure => faults.push(failure.name))
    tab.on('dialog', dialog => { faults.push('unexpected dialog'); return dialog.dismiss() })
    return tab
  }
  const tab = await page()
  const pdf = await page()
  await pdf.goto(origin + '/sheet')
  async function open(url) {
    stage = '加载 ' + url
    await tab.bringToFront()
    await tab.goto(origin + url)
    await tab.evaluate(() => {
      window.printJobs = []
      window.open = () => ({ document: { write(html) { window.printJobs.push(html) }, close() {} }, print() {} })
    })
    await tab.addScriptTag({ content: bundle.outputFiles[0].text })
  }
  async function click(label) {
    stage = '点击 ' + label
    const button = await tab.waitForFunction(text => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === text && !item.disabled), { polling: 100 }, label)
    await button.evaluate(element => element.click())
  }
  async function output(source, button) {
    await click(button)
    await click('打印 / 导出 PDF')
    const html = await tab.evaluate(() => window.printJobs[0])
    stage = '核对 ' + source + ' PDF'
    await pdf.bringToFront()
    await pdf.setContent(html, { waitUntil: 'load' })
    const body = await pdf.evaluate(() => document.body.innerText)
    for (const fact of ['QA Buyer & Co', 'PI-QA-204', 'QA-ALPHA <A>', 'QA-BETA', '2 pcs', '5 pcs', '11.25', '22.50', '19.75', '98.75', '€121.25', 'QA-NOT-AN-ACCOUNT']) assert.ok(body.includes(fact), fact)
    assert.doesNotMatch(body, /121,250|人民币|待维护/)
    assert.ok(await pdf.evaluate(() => [...document.images].some(img => img.naturalWidth > 0)))
    const target = path.join(dir, source + '.pdf')
    await pdf.pdf({ path: target, preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false })
    execFileSync('pdftoppm', ['-r', '96', '-png', target, path.join(dir, source)])
    return html
  }
  await open(route)
  const list = await output('list', '预览 PDF')
  await open(route + '/' + id + '/edit')
  const editor = await output('editor', '预览已保存 PDF')
  assert.equal(list === editor, true, '两个入口的打印内容不同')
  const pages = fs.readdirSync(dir).filter(name => /^list-\d+\.png$/.test(name))
  assert.ok(pages.length > 0)
  assert.equal(fs.readdirSync(dir).filter(name => /^editor-\d+\.png$/.test(name)).length, pages.length)
  for (const file of pages) assert.ok(fs.readFileSync(path.join(dir, file)).equals(fs.readFileSync(path.join(dir, file.replace('list-', 'editor-')))))

  async function denied(change, message) {
    await open(route)
    await tab.waitForFunction(() => document.body.innerText.includes('PI-QA-204'))
    await change()
    await click('预览 PDF')
    await tab.waitForFunction(text => document.querySelector('[role="alert"]')?.textContent.includes(text), {}, message)
    assert.equal(await tab.evaluate(() => window.printJobs.length || Number(document.body.innerText.includes('打印 / 导出 PDF'))), 0)
  }
  await denied(() => { bankReadable = false }, '收款账户')
  bankReadable = true
  await denied(() => prisma.pi.update({ where: { id }, data: { amount: 999 } }), '不能打印')
  await prisma.pi.update({ where: { id }, data: { amount: 121.25 } })
  await denied(() => prisma.$executeRaw`UPDATE pis SET items_json='[]' WHERE id=${id}`, '不能打印')
  await denied(() => prisma.customer.update({ where: { id: buyer.id }, data: { salesOwnerId: 'qa-peer' } }), '无法读取')
  assert.equal(detailCodes.at(-1), 404)
  await open(route)
  await tab.waitForFunction(() => document.body.innerText.includes('没有符合条件的 PI'))
  assert.equal(await tab.evaluate(() => document.body.innerText.includes('符合条件：0 张 PI')), true)
  assert.ok(requests.includes('/pi') && requests.includes('/pi/' + id))
  assert.deepEqual(faults, [])
  context.diagnostic('通过：两处 PDF 共 ' + pages.length + ' 页逐页一致；失败不出单。隔离证据：' + dir)
})
