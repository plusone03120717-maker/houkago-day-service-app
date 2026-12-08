/**
 * ユニットの並び順（@/lib/unit-order）を確かめる（データベースにさわらない）。
 *
 *   npm run verify:unit-order
 */
import assert from 'node:assert/strict'
import { compareUnitNames, sortUnits, unitRank } from '../src/lib/unit-order'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const names = (xs: { name: string }[]) => xs.map((x) => x.name)

check('本番の5つのユニットは、プラスワン1 → プラスワン2 → 児童発達支援 → そのほか名前順', () => {
  const units = ['プラスワン1', 'プログラミング', '英会話', 'プラスワン2', '児童発達支援'].map((name) => ({ name }))
  assert.deepEqual(names(sortUnits(units)), ['プラスワン1', 'プラスワン2', '児童発達支援', 'プログラミング', '英会話'])
})
check('元の配列は変えない', () => {
  const units = [{ name: '児童発達支援' }, { name: 'プラスワン1' }]
  sortUnits(units)
  assert.equal(units[0].name, '児童発達支援')
})
check('全角の数字・空白が入っていても同じに扱う', () => {
  assert.equal(unitRank('プラスワン１'), 0)
  assert.equal(unitRank('プラスワン 2'), 1)
})
check('名前が無いユニットは後ろ', () => {
  assert.ok(compareUnitNames(undefined, '児童発達支援') > 0)
  assert.ok(compareUnitNames('プラスワン2', null) < 0)
  assert.equal(compareUnitNames(undefined, undefined), 0)
  // 請求しないユニット（英会話など）よりも後ろ
  assert.ok(compareUnitNames(undefined, '英会話') > 0)
  assert.ok(compareUnitNames('プログラミング', null) < 0)
})

console.log(`\n${passed} 件すべて合格`)
