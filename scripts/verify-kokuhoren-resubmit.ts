// 前の月の訂正分を後の月の国保連CSVに一緒に載せる（2026-12-08）の検証。
// npm run verify:kokuhoren-resubmit
import assert from 'node:assert/strict'
import Encoding from 'encoding-japanese'
import { buildKokuhorenCsv, type ChildBillingInput } from '../src/lib/kokuhoren/build'
import { buildServiceRecordCsv, type ServiceRecordChild } from '../src/lib/kokuhoren/service-record'

let passed = 0
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`✓ ${name}`) }
const decode = (b: Uint8Array) =>
  Encoding.convert(Array.from(b), { to: 'UNICODE', from: 'SJIS', type: 'string' }) as string
const lines = (b: Uint8Array) => decode(b).split('\r\n').filter(Boolean).map((l) => l.split(','))
const unq = (v: string) => v.replace(/^"|"$/g, '')

const facility = { facilityNumber: '1310000001', regionCode: '23', unitPrice: 11.2 }
const child = (name: string, cert: string, units: number): ChildBillingInput => ({
  childId: cert, childName: name, childNameKana: 'ケンショウ', certificateNumber: cert, municipalityCode: '194233',
  copayLimit: 4600, totalDays: 5, totalUnits: units, serviceCode: '631111',
  decisionServiceCode: '631000', contractDays: 23, contractStartDate: '2025-04-01',
  contractEndDate: null, contractLineNumber: 1,
  serviceStartDate: '2025-04-01', firstEverServiceDate: '2025-04-01', copayExempt: false,
  storedCopayAmount: 0, upperLimit: null,
})
const nov = [child('十一月 一郎', '1942330391', 3000), child('十一月 二郎', '1942330392', 2000)]
const octFix = [child('十月 訂正', '1942330393', 2500)]

const mainOnly = buildKokuhorenCsv(facility, '202611', nov)
const combined = buildKokuhorenCsv(facility, '202611', nov, [{ serviceYearMonth: '202610', children: octFix }])

check('印がなければ、今までと同じファイルになる', () => {
  const same = buildKokuhorenCsv(facility, '202611', nov, [])
  assert.deepEqual(same.bytes, mainOnly.bytes)
  assert.equal(same.fileName, 'K1122611.CSV')
})

check('前の月の分が、その月のサービス提供年月のまま先に並び、そのあとに今月の分が続く', () => {
  assert.ok(combined.bytes, combined.errors.join('\n'))
  const data = lines(combined.bytes!).filter((f) => f[0] === '2').map((f) => f.slice(2).map(unq))
  const yms = data.map((f) => f[2])
  const firstNov = yms.indexOf('202611')
  assert.ok(firstNov > 0)
  assert.ok(yms.slice(0, firstNov).every((ym) => ym === '202610'))
  assert.ok(yms.slice(firstNov).every((ym) => ym === '202611'))
  // 10月分の請求書（K112-01）は10月の児童1人だけで集計される
  const octInvoice = data.find((f) => f[0] === 'K112' && f[1] === '01' && f[2] === '202610')!
  assert.equal(octInvoice[6], '1')
  // 11月分の部分は、印がないときのファイルとまったく同じ
  const novOnly = lines(mainOnly.bytes!).filter((f) => f[0] === '2').map((f) => f.slice(2).map(unq))
  assert.deepEqual(data.slice(firstNov), novOnly)
})

check('ファイルの処理対象年月・件数・名前は今月のCSVのもの', () => {
  const all = lines(combined.bytes!)
  const control = all[0].map(unq)
  assert.equal(control[9], '202612')
  assert.equal(Number(control[3]), all.filter((f) => f[0] === '2').length)
  assert.equal(combined.fileName, 'K1122611.CSV')
})

check('今月と同じか後の月は載せない（エラー）', () => {
  const bad = buildKokuhorenCsv(facility, '202611', nov, [{ serviceYearMonth: '202611', children: octFix }])
  assert.equal(bad.bytes, null)
  assert.ok(bad.errors.some((e) => e.includes('2026年11月分の訂正')))
})

check('前の月の分のエラーには、何月分の訂正かが付く', () => {
  const broken = [{ ...octFix[0], certificateNumber: '123' }]
  const bad = buildKokuhorenCsv(facility, '202611', nov, [{ serviceYearMonth: '202610', children: broken }])
  assert.equal(bad.bytes, null)
  assert.ok(bad.errors.every((e) => e.startsWith('（2026年10月分の訂正）')))
})

const day = (date: string) => ({
  date, serviceFormType: 1 as const, startTime: '14:00', endTime: '17:00', hours: 3,
  transportPickup: true, transportDropoff: true, absent: false, extensionLevel: 0 as const, specializedSupport: false,
})
const srChild = (name: string, cert: string, dates: string[]): ServiceRecordChild => ({
  childName: name, certificateNumber: cert, municipalityCode: '194233', formTypeCode: '0501', days: dates.map(day),
})

check('実績記録票も、前の月の分をその月のまま先に載せる', () => {
  const main = [srChild('十一月 一郎', '1942330391', ['2026-11-04', '2026-11-05'])]
  const plain = buildServiceRecordCsv({ facilityNumber: '1310000001' }, '202611', main)
  const sr = buildServiceRecordCsv({ facilityNumber: '1310000001' }, '202611', main, [
    { serviceYearMonth: '202610', children: [srChild('十月 訂正', '1942330393', ['2026-10-07'])] },
  ])
  assert.ok(sr.bytes, sr.errors.join('\n'))
  const all = lines(sr.bytes!)
  assert.equal(unq(all[0][9]), '202612')
  const data = all.filter((f) => f[0] === '2').map((f) => f.slice(2).map(unq))
  assert.deepEqual(data.map((f) => f[2]), ['202610', '202610', '202611', '202611', '202611'])
  const plainData = lines(plain.bytes!).filter((f) => f[0] === '2').map((f) => f.slice(2).map(unq))
  assert.deepEqual(data.slice(2), plainData)
  assert.equal(sr.fileName, plain.fileName)
})

check('訂正分だけを出せる（今月の分をもう送ってあるとき）', () => {
  const only = buildKokuhorenCsv(facility, '202611', [], [{ serviceYearMonth: '202610', children: octFix }])
  assert.ok(only.bytes, only.errors.join('\n'))
  const all = lines(only.bytes!)
  assert.equal(unq(all[0][9]), '202612')
  const yms = all.filter((f) => f[0] === '2').map((f) => unq(f[4]))
  assert.ok(yms.length > 0 && yms.every((ym) => ym === '202610'))
  const sr = buildServiceRecordCsv({ facilityNumber: '1310000001' }, '202611', [], [
    { serviceYearMonth: '202610', children: [srChild('十月 訂正', '1942330393', ['2026-10-07'])] },
  ])
  assert.ok(sr.bytes, sr.errors.join('\n'))
  // 今月の分も訂正分もないときは、今までどおりエラー
  assert.equal(buildKokuhorenCsv(facility, '202611', []).bytes, null)
})

console.log(`\n${passed} 件すべて合格`)
