/**
 * 利用連絡の承認の「最初の割り振り」と、スタッフ LINE のお知らせを確かめる（DB にさわらない）。
 *
 *   npm run verify:contact-quick
 */
import assert from 'node:assert/strict'
import { initialAssignmentOf, planChange } from '../src/lib/parent-contact-quick'
import { buildContactNotice } from '../src/lib/line/contact-notice'
import type { ServiceAssignment } from '../src/lib/parent-contact-service'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const contact = (extra: Record<string, unknown> = {}) => ({
  status: 'attending' as const,
  service_type: 'regular' as const,
  service_start_time: '15:00:00',
  service_end_time: '17:30:00',
  transport_type: 'both' as const,
  assigned_service_start_time: null,
  assigned_service_end_time: null,
  assigned_daytime_start_time: null,
  assigned_daytime_end_time: null,
  ...extra,
})

check('予定と同じ連絡は「変更」ではない（お迎えの10分を足してそろえる）', () => {
  const r = planChange(contact(), { serviceStartTime: '15:10', serviceEndTime: '17:30', transportType: 'both' })
  assert.equal(r?.changed, false)
})

check('帰りの時間が違えば「変更」', () => {
  const r = planChange(contact(), { serviceStartTime: '15:10', serviceEndTime: '16:30', transportType: 'both' })
  assert.equal(r?.changed, true)
})

check('前もって作られた記録の割り振りがあり、予定の変更なら、時刻だけご希望にする', () => {
  const planned: ServiceAssignment = {
    serviceType: 'regular', serviceStartTime: '15:10', serviceEndTime: '16:30', daytimeStartTime: null, daytimeEndTime: null,
  }
  const a = initialAssignmentOf(contact(), {
    planned,
    current: { serviceStartTime: '15:10', serviceEndTime: '16:30', transportType: 'both' },
    switchTime: '16:30',
  })
  assert.equal(a.serviceType, 'regular')
  assert.equal(a.serviceEndTime, '17:30')
})

check('両方の日：切りかえがご希望の中にあれば、その切りかえで分ける', () => {
  const planned: ServiceAssignment = {
    serviceType: 'both', serviceStartTime: '15:10', serviceEndTime: '16:30', daytimeStartTime: '16:30', daytimeEndTime: '17:30',
  }
  const a = initialAssignmentOf(contact({ service_end_time: '18:00:00' }), {
    planned,
    current: { serviceStartTime: '15:10', serviceEndTime: '17:30', transportType: 'both' },
    switchTime: '16:30',
  })
  assert.equal(a.serviceType, 'both')
  assert.equal(a.serviceEndTime, '16:30')
  assert.equal(a.daytimeStartTime, '16:30')
  assert.equal(a.daytimeEndTime, '18:00')
})

check('記録も保存ずみの割り振りもなければ、ご希望をそのまま放デイにする', () => {
  const a = initialAssignmentOf(contact(), {})
  assert.equal(a.serviceType, 'regular')
})

check('お知らせは子どもごとに1通・5日をこえた分は「ほか N 日」', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    id: `id${i}`, child_id: 'c', date: `2026-12-${String(10 + i).padStart(2, '0')}`,
    service_start_time: '15:00:00', service_end_time: '17:30:00', transport_type: 'both', note: i === 2 ? '習い事' : null,
    children: { name: '山田 そうた' },
  }))
  const m = buildContactNotice('山田 そうた', rows, 'https://liff.line.me/x/contacts?ids=a') as {
    altText: string
    contents: { body: { contents: { text?: string; contents?: { text: string }[] }[] }; footer: { contents: { action: { uri: string } }[] } }
  }
  assert.ok(m.altText.includes('山田 そうた'))
  const texts = JSON.stringify(m.contents.body)
  assert.ok(texts.includes('ほか 2 日'))
  assert.ok(texts.includes('ひとこと：習い事'))
  assert.equal(m.contents.footer.contents[0].action.uri, 'https://liff.line.me/x/contacts?ids=a')
})

console.log(`\n${passed} 件すべて通りました`)
