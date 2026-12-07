/**
 * 送迎管理でドライバーだけを決めたときに入れる時刻（plannedTransportTimeFor）を確かめる（DB にさわらない）。
 *
 *   npm run verify:planned-transport-time
 */
import assert from 'node:assert/strict'
import { plannedTransportTimeFor } from '../src/lib/schedule-defaults'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const plan = { transportType: 'both', pickupTime: '15:35:00', dropoffTime: '16:30:00' }

check('お迎えの時刻が空なら、予定の 15:35 を入れる（12/2 の石原さんの形）', () => {
  const att = { pickup_departure_time: null, dropoff_departure_time: '16:30:00' }
  assert.equal(plannedTransportTimeFor('pickup', 'basic', att, plan), '15:35')
})

check('記録がまだない日も、予定の時刻を入れる', () => {
  assert.equal(plannedTransportTimeFor('dropoff', 'basic', null, plan), '16:30')
})

check('その向きの時刻がもう入っていれば、何もしない', () => {
  assert.equal(plannedTransportTimeFor('pickup', 'basic', { pickup_departure_time: '15:00:00' }, plan), undefined)
})

check('反対側の欄に時刻があれば、その時刻を持っていく（欄を移すときに落とさない）', () => {
  const att = { daytime_pickup_departure_time: '09:00:00' }
  assert.equal(plannedTransportTimeFor('pickup', 'basic', att, plan), '09:00')
})

check('予定にその向きの送迎がなければ入れない', () => {
  const p = { transportType: 'dropoff_only', pickupTime: null, dropoffTime: '16:30:00' }
  assert.equal(plannedTransportTimeFor('pickup', 'basic', null, p), undefined)
  assert.equal(plannedTransportTimeFor('dropoff', 'basic', null, p), '16:30')
})

check('到着だけ入っている欄は、時刻があるとみなして何もしない', () => {
  assert.equal(plannedTransportTimeFor('pickup', 'basic', { pickup_arrival_time: '15:45:00' }, plan), undefined)
})

check('予約の時刻（送迎区分なし）も使う', () => {
  assert.equal(plannedTransportTimeFor('pickup', 'basic', null, { pickupTime: '15:30:00', dropoffTime: null }), '15:30')
})

check('予定がない子は入れない', () => {
  assert.equal(plannedTransportTimeFor('pickup', 'basic', null, null), undefined)
})

console.log(`\n${passed} 件すべて通りました`)
