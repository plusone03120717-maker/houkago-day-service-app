/**
 * 上限額管理結果票の jFax の送り先（@/lib/fax/result-targets）を確かめる（データベースにさわらない）。
 *
 *   npm run verify:result-fax
 */
import assert from 'node:assert/strict'
import { resultFaxTargets } from '../src/lib/fax/result-targets'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const SELF = '1951200672'
const o = (officeNumber: string, officeName: string) => ({ officeNumber, officeName })
const self = o(SELF, 'プラスワン')
const kokoron = o('1951200649', 'ココロン松山')
const other = o('1951200999', 'べつの事業所')

check('1人なら、自分以外の事業所すべてに送れる', () => {
  const r = resultFaxTargets([{ offices: [self, kokoron, other] }], SELF)
  assert.deepEqual(r.common.map((x) => x.officeName), ['ココロン松山', 'べつの事業所'])
  assert.deepEqual(r.partialNames, [])
})

check('3人とも同じ事業所を使っていれば、その事業所にまとめて送れる', () => {
  const r = resultFaxTargets([{ offices: [self, kokoron] }, { offices: [self, kokoron] }, { offices: [kokoron, self] }], SELF)
  assert.deepEqual(r.common.map((x) => x.officeName), ['ココロン松山'])
  assert.deepEqual(r.partialNames, [])
})

check('一部の子だけが使う事業所には送れない（絞りこみの案内に出す）', () => {
  const r = resultFaxTargets([{ offices: [self, kokoron, other] }, { offices: [self, kokoron] }], SELF)
  assert.deepEqual(r.common.map((x) => x.officeName), ['ココロン松山'])
  assert.deepEqual(r.partialNames, ['べつの事業所'])
})

check('共通の事業所がなければ、どこにも送れない', () => {
  const r = resultFaxTargets([{ offices: [self, kokoron] }, { offices: [self, other] }], SELF)
  assert.deepEqual(r.common, [])
  assert.deepEqual(r.partialNames.sort(), ['ココロン松山', 'べつの事業所'].sort())
})

check('自分の事業所だけの子（自社だけ）は送り先なし', () => {
  assert.deepEqual(resultFaxTargets([{ offices: [self] }], SELF).common, [])
  assert.deepEqual(resultFaxTargets([], SELF).common, [])
})

check('事業所番号が空の行：1人なら送れる。2人以上は名前が同じでも共通にしない（別の店舗かもしれない）', () => {
  const noNum = o('', 'ココロン')
  assert.deepEqual(resultFaxTargets([{ offices: [noNum] }], SELF).common.map((x) => x.officeName), ['ココロン'])
  const r = resultFaxTargets([{ offices: [noNum] }, { offices: [o('', 'ココロン')] }], SELF)
  assert.deepEqual(r.common, [])
  assert.deepEqual(r.partialNames, ['ココロン'])
})

console.log(`\n${passed} 件すべて合格`)
