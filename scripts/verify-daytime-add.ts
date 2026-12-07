/**
 * 実績の表から日中一時を足すときの決まり（@/lib/billing/daytime-add）を確かめる（データベースにさわらない）。
 *
 *   npm run verify:daytime-add
 */
import assert from 'node:assert/strict'
import { daytimeAddError, daytimeOrder, defaultDaytimeEnd, movedTransportTimes, transportToMove } from '../src/lib/billing/daytime-add'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

check('放デイ 16:00〜16:30 のあとに 16:30〜17:30 は足せる（11/6 と同じ形）', () => {
  assert.equal(daytimeAddError('16:30', '17:30', '16:00', '16:30'), null)
})

check('開始か終了が空なら止める（料金が時間で決まるため）', () => {
  assert.match(daytimeAddError('16:30', '', '16:00', '16:30') ?? '', /開始と終了/)
  assert.match(daytimeAddError('', '17:30', '16:00', '16:30') ?? '', /開始と終了/)
})

check('終了が開始より前・同じなら止める', () => {
  assert.match(daytimeAddError('17:30', '16:30', '16:00', '16:30') ?? '', /前/)
  assert.match(daytimeAddError('16:30', '16:30', '16:00', '16:30') ?? '', /前/)
})

check('30分未満は止める', () => {
  assert.match(daytimeAddError('16:30', '16:50', '16:00', '16:30') ?? '', /30分未満/)
})

check('放デイの時間と重なれば止める', () => {
  assert.match(daytimeAddError('16:00', '17:30', '15:00', '16:30') ?? '', /重なって/)
  assert.match(daytimeAddError('09:00', '15:30', '15:00', '16:30') ?? '', /重なって/)
})

check('休みの日の午前に、放デイの前の日中一時も足せる', () => {
  assert.equal(daytimeAddError('09:00', '13:00', '13:00', '16:00'), null)
  assert.equal(daytimeOrder('09:00', '16:00'), 'before')
})

check('あとなら帰りの送迎を、前ならお迎えを日中一時へ移す', () => {
  assert.equal(transportToMove('16:30', '16:30'), 'dropoff')
  assert.equal(transportToMove('09:00', '16:00'), 'pickup')
  assert.equal(transportToMove('16:30', null), 'dropoff')
})

check('帰りを移すと、出発は日中一時の終了・着くのは10分後（本番の記録と同じ形）', () => {
  assert.deepEqual(movedTransportTimes('dropoff', '17:30', '18:30'), { departure: '18:30', arrival: '18:40' })
})

check('お迎えを移すと、着くのは日中一時の開始・出発は10分前', () => {
  assert.deepEqual(movedTransportTimes('pickup', '09:00', '13:00'), { departure: '08:50', arrival: '09:00' })
})

check('終了の初期値：帰りが放デイの終了よりあとならその時刻、同じなら空', () => {
  assert.equal(defaultDaytimeEnd('16:30', '17:40:00'), '17:30')
  assert.equal(defaultDaytimeEnd('17:30', '17:40:00'), '')
  assert.equal(defaultDaytimeEnd('16:30', null), '')
  assert.equal(defaultDaytimeEnd('', '17:40:00'), '')
})

check('放デイの時刻が空の出席の日は止める（前かあとか決まらないため）', () => {
  assert.match(daytimeAddError('09:00', '13:00', '', '') ?? '', /放課後デイの開始・終了/)
  assert.match(daytimeAddError('09:00', '13:00', null, '16:00') ?? '', /放課後デイの開始・終了/)
})

console.log(`\n${passed} 件すべて合格`)
