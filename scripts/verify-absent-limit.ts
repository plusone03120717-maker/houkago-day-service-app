/**
 * 欠席時対応加算の月の上限（@/lib/billing/absent-limit）を確かめる（データベースにさわらない）。
 *
 *   npm run verify:absent-limit
 */
import assert from 'node:assert/strict'
import { splitAbsentAdditionDates, ABSENT_ADDITION_MONTHLY_LIMIT } from '../src/lib/billing/absent-limit'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

check('上限は月4回', () => {
  assert.equal(ABSENT_ADDITION_MONTHLY_LIMIT, 4)
})

check('4回までは全部算定する', () => {
  const r = splitAbsentAdditionDates(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22'])
  assert.deepEqual(r.billable.length, 4)
  assert.deepEqual(r.over, [])
})

check('5回目以降は算定しない（月の早い日から4回）', () => {
  const r = splitAbsentAdditionDates(['2026-12-22', '2026-12-01', '2026-12-29', '2026-12-08', '2026-12-15', '2026-12-03'])
  assert.deepEqual(r.billable, ['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-15'])
  assert.deepEqual(r.over, ['2026-12-22', '2026-12-29'])
})

check('欠席がない月は空', () => {
  assert.deepEqual(splitAbsentAdditionDates([]), { billable: [], over: [] })
})

console.log(`\n${passed} 件すべて合格`)
