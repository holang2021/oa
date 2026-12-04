const assert = require('node:assert/strict')
const { test } = require('node:test')
process.env.TSX_DISABLE_CACHE = '1'
require('tsx/cjs')
const { legacyDraftNotice } = require('../../packages/oa/src/services/exportDocStore.ts')

for (const raw of [null, '{', '{}', JSON.stringify([{ id: 'private', buyerName: 'SECRET_FIXTURE' }])]) {
  test('legacy storage left untouched: ' + (raw === null ? 'missing' : raw.length), () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem(key) { assert.equal(key, 'holang.exportDocs.v1'); return raw },
      setItem() { assert.fail('unexpected legacy write') },
    } })
    try {
      const notice = legacyDraftNotice()
      assert.equal(Boolean(notice), raw !== null)
      assert.doesNotMatch(notice, /SECRET_FIXTURE|private/)
    } finally { Reflect.deleteProperty(globalThis, 'localStorage') }
  })
}
test('unavailable legacy storage does not prevent server use', () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('denied') } })
  try { assert.match(legacyDraftNotice(), /无法检查/) } finally { Reflect.deleteProperty(globalThis, 'localStorage') }
})
