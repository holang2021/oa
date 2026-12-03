const assert = require('node:assert/strict')
const { test } = require('node:test')
require('tsx/cjs')
const { emptyDoc, getExportDocs, saveExportDoc } = require('../../packages/oa/src/services/exportDocStore.ts')

function isolateStorage(context) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const records = new Map()
  const storage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  return { storage, records }
}

for (const kind of ['CI', 'PL']) {
  for (const fault of ['read denied', 'quota full', 'invalid JSON', 'non-array JSON']) {
    test(kind + ': failed save preserves storage and can be retried after ' + fault, context => {
      const { storage, records } = isolateStorage(context)
      const existing = saveExportDoc({ ...emptyDoc(kind === 'CI' ? 'PL' : 'CI'), id: 'existing' })
      const [[key, healthy]] = records
      const draft = { ...emptyDoc(kind), id: 'pending', buyerName: 'Fixture buyer' }
      const { getItem, setItem } = storage
      if (fault === 'read denied') storage.getItem = () => { throw new Error(fault) }
      if (fault === 'quota full') storage.setItem = () => { throw new Error(fault) }
      if (fault === 'invalid JSON') records.set(key, '{')
      if (fault === 'non-array JSON') records.set(key, '{}')
      const before = [...records]
      assert.throws(() => saveExportDoc(draft))
      assert.deepEqual([...records], before)

      Object.assign(storage, { getItem, setItem })
      records.set(key, healthy)
      const saved = saveExportDoc(draft)
      assert.deepEqual(getExportDocs(), [saved, existing])
      const revised = saveExportDoc({ ...draft, buyerName: 'Revised fixture buyer' })
      assert.deepEqual(getExportDocs(), [revised, existing])
    })
  }
}
