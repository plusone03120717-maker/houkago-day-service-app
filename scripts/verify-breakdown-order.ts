/**
 * 請求明細の内訳の並び順（@/lib/billing/breakdown-order）を確かめる（データベースにさわらない）。
 *
 *   npm run verify:breakdown-order
 */
import assert from 'node:assert/strict'
import { sortBreakdownForStatement, sortStoredBreakdown, statementLines } from '../src/lib/billing/breakdown-order'
import { statementDetailLines } from '../src/lib/kokuhoren/build'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const line = (code: string | null, name: string, units: number) => ({ code, name, unitCount: 0, count: 0, units })
const isBasic = (l: { name: string }) => l.name.startsWith('放デイ基本報酬')

check('12/4 の問い合わせの子（渡邊さん）の並び：基本報酬が先頭、あとはコードの順', () => {
  const lines = [
    line('63H592', '放デイ基本報酬（平日・算定2）', 6090),
    line('635639', '福祉・介護職員等処遇改善加算（Ⅰ）', 1703),
    line('634417', '児童指導員等加配加算（常勤専従・経験5年未満）', 1520),
    line('634551', '専門的支援体制加算', 1230),
    line('635702', '専門的支援実施加算', 600),
    line('636240', '送迎加算（迎え）', 540),
    line('636240', '送迎加算（送り）', 540),
    line('635491', '福祉専門職員配置等加算（Ⅲ）', 60),
  ]
  assert.deepEqual(sortBreakdownForStatement(lines, isBasic).map((l) => l.code), [
    '63H592', '634417', '634551', '635491', '635639', '635702', '636240', '636240',
  ])
})

check('単位数が少なくても基本報酬は先頭。基本報酬が2つあればコードの順', () => {
  const lines = [
    line('634417', '児童指導員等加配加算', 9999),
    line('63H592', '放デイ基本報酬（平日・算定2）', 10),
    line('63H574', '放デイ基本報酬（平日・算定1）', 5),
  ]
  assert.deepEqual(sortBreakdownForStatement(lines, isBasic).map((l) => l.code), ['63H574', '63H592', '634417'])
})

check('コードのない行は最後', () => {
  const lines = [line(null, '設定もれの加算', 100), line('636240', '送迎加算（迎え）', 54)]
  assert.deepEqual(sortBreakdownForStatement(lines, isBasic).map((l) => l.name), ['送迎加算（迎え）', '設定もれの加算'])
})

check('元の配列は変えない', () => {
  const lines = [line('636240', 'b', 1), line('634417', 'a', 2)]
  sortBreakdownForStatement(lines, isBasic)
  assert.equal(lines[0].code, '636240')
})

check('保存済みの明細（単位数の多い順）も、代表コードを基本報酬として並べ直す', () => {
  const stored = [
    line('635639', '福祉・介護職員等処遇改善加算（Ⅰ）', 487),
    line('63H574', '放デイ基本報酬（平日・算定1）', 1722),
    line('634417', '児童指導員等加配加算', 456),
  ]
  assert.deepEqual(sortStoredBreakdown(stored, '63H574').map((l) => l.code), ['63H574', '634417', '635639'])
})

check('保存済みの明細で、名前のない行や代表コードがない月も落ちない', () => {
  const stored = [{ code: '636240', unitCount: 54, count: 1, units: 54 }, { code: '63H574', unitCount: 574, count: 1, units: 574 }]
  assert.deepEqual(sortStoredBreakdown(stored, '63H574').map((l) => l.code), ['63H574', '636240'])
  assert.deepEqual(sortStoredBreakdown(stored, null).map((l) => l.code), ['636240', '63H574'])
})

check('CSV・明細書に出す行：減算（マイナス）は残し、コードなし・0単位だけ外す', () => {
  const lines = [
    line('638111', '身体拘束廃止未実施減算', -59),
    line('63H592', '放デイ基本報酬（平日・算定2）', 6090),
    line(null, '設定もれの加算', 100),
    line('636240', '送迎加算（迎え）', 0),
  ]
  const out = statementLines(lines, '63H592')
  assert.deepEqual(out.map((l) => [l.code, l.units]), [['63H592', 6090], ['638111', -59]])
})

const full = (code: string, name: string, unitCount: number, count: number) =>
  ({ code, name, unitCount, count, units: unitCount * count })

check('明細欄の行：送迎の迎え・送り（同じコード・同じ単位数）は「送迎加算」の1行にまとめる', () => {
  const out = statementDetailLines({
    serviceCode: '63H592', totalDays: 10, totalUnits: 0,
    breakdown: [
      full('63H592', '放デイ基本報酬（平日・算定2）', 609, 10),
      full('636240', '送迎加算（迎え）', 54, 10),
      full('636240', '送迎加算（送り）', 54, 8),
      full('638111', '身体拘束廃止未実施減算', -59, 1),
    ],
  })
  assert.deepEqual(out, [
    { code: '63H592', name: '放デイ基本報酬（平日・算定2）', unitCount: 609, count: 10, units: 6090 },
    { code: '636240', name: '送迎加算', unitCount: 54, count: 18, units: 972 },
    { code: '638111', name: '身体拘束廃止未実施減算', unitCount: -59, count: 1, units: -59 },
  ])
})

check('明細欄の行：コードが同じでも単位数がちがえばまとめない。名前がそろわないときは「・」でつなぐ', () => {
  const out = statementDetailLines({
    serviceCode: '63H592', totalDays: 1, totalUnits: 0,
    breakdown: [
      full('636240', '送迎加算（迎え）', 54, 1),
      full('636240', '送迎加算（同一敷地）', 38, 1),
      full('639999', '加算A', 10, 1),
      full('639999', '加算B', 10, 2),
    ],
  })
  assert.deepEqual(out.map((l) => [l.code, l.name, l.count]), [
    ['636240', '送迎加算（迎え）', 1], ['636240', '送迎加算（同一敷地）', 1], ['639999', '加算A・加算B', 3],
  ])
})

check('明細欄の行：内訳がないときは 1日あたり単位数×日数 の1行（印刷も CSV と同じ単位数を出す）', () => {
  const out = statementDetailLines({ serviceCode: '631111', totalDays: 8, totalUnits: 4696, breakdown: [] })
  assert.deepEqual(out, [{ code: '631111', unitCount: 587, count: 8, units: 4696 }])
})

console.log(`\n${passed} 件すべて合格`)
