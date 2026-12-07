/**
 * 朝の日中一時（放デイの前にもう1回使う日中一時・@/lib/daytime-morning）の決まりを確かめる（データベースにさわらない）。
 *
 *   npm run verify:daytime-morning
 *
 * 例：森田歩くん 2027-01-04「日中一時 9:00〜10:00 → 放デイ 10:00〜16:30 → 日中一時 16:30〜17:45」
 */
import assert from 'node:assert/strict'
import {
  daytimeBillableMinutes,
  daytimeSegmentsOf,
  defaultMorningSegment,
  formatDaytimeSegments,
  morningPickupTimes,
  morningSegmentError,
  morningSegmentOf,
  segmentMinutes,
  TWO_SEGMENT_DAYTIME_BILLING,
} from '../src/lib/daytime-morning'
import {
  assignmentToColumns,
  attendanceToAssignment,
  describeAssignment,
  differsFromRequest,
  fitRequestedTimes,
  isPremadeFromPlan,
  resolveAssignment,
  validateAssignment,
  type ServiceAssignment,
} from '../src/lib/parent-contact-service'
import { resolveTransportSlot } from '../src/lib/schedule-defaults'
import { daytimeTimeCategory } from '../src/lib/billing/copay-invoice'
import { easyError, easyFromFields, fieldsFromEasy } from '../src/components/attendance/easy-attendance-panel'
import { buildTransportUpdate, initFields, morningFieldsError, type TransportRow } from '../src/components/transport/transport-daytime-panel'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const day = {
  basic_service: true,
  daytime_support: true,
  service_start_time: '10:00:00',
  service_end_time: '16:30:00',
  daytime_support_start_time: '16:30:00',
  daytime_support_end_time: '17:45:00',
  daytime_morning_start_time: '09:00:00',
  daytime_morning_end_time: '10:00:00',
}

// ── 記録の読み方 ──
check('朝の分は、放デイ＋日中一時の日で開始・終了が入っているときだけ', () => {
  assert.deepEqual(morningSegmentOf(day), { start: '09:00', end: '10:00' })
  assert.equal(morningSegmentOf({ ...day, basic_service: false }), null)
  assert.equal(morningSegmentOf({ ...day, daytime_support: false }), null)
  assert.equal(morningSegmentOf({ ...day, daytime_morning_end_time: null }), null)
  assert.equal(morningSegmentOf({ ...day, daytime_morning_start_time: null, daytime_morning_end_time: null }), null)
})

check('朝の列が空の日は、今までどおり1つだけ', () => {
  const plain = { ...day, daytime_morning_start_time: null, daytime_morning_end_time: null }
  assert.equal(formatDaytimeSegments(plain), '16:30〜17:45')
  assert.equal(daytimeSegmentsOf(plain).length, 1)
})

check('2回の日は「9:00〜10:00・16:30〜17:45」と早い順に出す', () => {
  assert.equal(formatDaytimeSegments(day), '9:00〜10:00・16:30〜17:45')
  assert.deepEqual(daytimeSegmentsOf(day).map((s) => s.morning), [true, false])
})

// ── 朝の時刻の確かめ ──
check('9:00〜10:00（放デイ 10:00 から）は入れられる', () => {
  assert.equal(morningSegmentError('09:00', '10:00', '10:00', '16:30'), null)
})
check('開始・終了のどちらかが空なら止める', () => {
  assert.match(morningSegmentError('', '10:00', '10:00') ?? '', /開始と終了/)
  assert.match(morningSegmentError('09:00', null, '10:00') ?? '', /開始と終了/)
})
check('終了が開始より前・同じなら止める', () => {
  assert.match(morningSegmentError('10:00', '09:00', '10:00') ?? '', /前/)
  assert.match(morningSegmentError('10:00', '10:00', '10:00') ?? '', /前/)
})
check('30分未満は止める（実績の表から日中一時を足すときと同じ）', () => {
  assert.match(morningSegmentError('09:40', '10:00', '10:00') ?? '', /30分未満/)
  assert.equal(morningSegmentError('09:30', '10:00', '10:00'), null)
})
check('朝の終わりが放デイの開始より後なら止める（重なり）', () => {
  assert.match(morningSegmentError('09:00', '10:30', '10:00') ?? '', /放課後デイの開始/)
})
check('放デイの開始が空なら止める', () => {
  assert.match(morningSegmentError('09:00', '10:00', null) ?? '', /放課後デイの開始が決まって/)
})

// ── 承認画面の初期値と送迎 ──
check('希望の開始が放デイの開始より前なら、希望の開始〜放デイの開始', () => {
  assert.deepEqual(defaultMorningSegment('09:00', '10:00'), { start: '09:00', end: '10:00' })
  assert.equal(defaultMorningSegment('10:00', '10:00'), null)
  assert.equal(defaultMorningSegment('14:00', '10:00'), null)
  assert.equal(defaultMorningSegment(null, '10:00'), null)
})
check('朝のお迎え：到着＝朝の開始、出発＝その10分前', () => {
  assert.deepEqual(morningPickupTimes('09:00'), { departure: '08:50', arrival: '09:00' })
})
check('朝の分がある日は、お迎えも帰りも日中一時の欄（放デイの送迎はない）', () => {
  assert.equal(resolveTransportSlot('pickup', day), 'daytime')
  assert.equal(resolveTransportSlot('dropoff', day), 'daytime')
  // 朝の分がない日は今までどおり：お迎え＝放デイ、帰り＝日中一時
  const plain = { ...day, daytime_morning_start_time: null }
  assert.equal(resolveTransportSlot('pickup', plain), 'basic')
  assert.equal(resolveTransportSlot('dropoff', plain), 'daytime')
})

// ── 承認の割り振り（@/lib/parent-contact-service） ──
const both: ServiceAssignment = {
  serviceType: 'both',
  serviceStartTime: '10:00',
  serviceEndTime: '16:30',
  daytimeStartTime: '16:30',
  daytimeEndTime: '17:45',
  morningStartTime: '09:00',
  morningEndTime: '10:00',
}
check('朝の分つきの両方の日は承認できる', () => {
  assert.equal(validateAssignment(both), null)
})
check('朝の分の間違いは承認を止める', () => {
  assert.match(validateAssignment({ ...both, morningEndTime: '10:30' }) ?? '', /放課後デイの開始/)
  assert.match(validateAssignment({ ...both, morningStartTime: null }) ?? '', /開始と終了/)
  assert.match(validateAssignment({ ...both, morningStartTime: '09:45' }) ?? '', /30分未満/)
  assert.match(validateAssignment({ ...both, morningStartTime: '9:00' }) ?? '', /形式/)
})
check('朝の分は放デイ＋日中一時（日中一時があと）の日だけ', () => {
  assert.match(validateAssignment({ ...both, serviceType: 'daytime_support' }) ?? '', /放デイ＋日中一時/)
  const niFirst: ServiceAssignment = {
    ...both, daytimeStartTime: '08:00', daytimeEndTime: '09:00', serviceStartTime: '10:00', serviceEndTime: '16:30',
  }
  assert.match(validateAssignment(niFirst) ?? '', /あとにある日/)
})
check('列への書き出し・読み戻しで朝の分が残る', () => {
  const cols = assignmentToColumns(both)
  assert.equal(cols.assigned_daytime_morning_start_time, '09:00')
  assert.equal(cols.assigned_daytime_morning_end_time, '10:00')
  const back = resolveAssignment({
    ...cols,
    service_start_time: '09:00:00',
    service_end_time: '17:45:00',
  })
  assert.equal(back.morningStartTime, '09:00')
  assert.equal(back.morningEndTime, '10:00')
})
check('両方以外にしたら、朝の分は列から消える', () => {
  const cols = assignmentToColumns({ ...both, serviceType: 'regular', daytimeStartTime: null, daytimeEndTime: null })
  assert.equal(cols.assigned_daytime_morning_start_time, null)
  assert.equal(cols.assigned_daytime_morning_end_time, null)
})
check('出席記録から読むと朝の分も初期値に入る（スタッフが入れた朝の分を承認で消さない）', () => {
  const a = attendanceToAssignment(day)!
  assert.equal(a.serviceType, 'both')
  assert.equal(a.morningStartTime, '09:00')
  assert.equal(a.morningEndTime, '10:00')
})
check('朝の分が入った記録は、いつもの予定から作っただけの記録とはみなさない', () => {
  const plan = {
    serviceStartTime: '10:00', serviceEndTime: '16:30',
    daytimeSupport: true, daytimeSupportStartTime: '16:30', daytimeSupportEndTime: '17:45',
  }
  assert.equal(isPremadeFromPlan({ ...day, daytime_morning_start_time: null, daytime_morning_end_time: null }, plan), true)
  assert.equal(isPremadeFromPlan(day, plan), false)
})
check('1行の説明は使う順（日中一時 → 放デイ → 日中一時）', () => {
  assert.equal(describeAssignment(both), '日中一時 09:00〜10:00 / 放デイ 10:00〜16:30 / 日中一時 16:30〜17:45')
})
check('希望 9:00〜17:45 は、朝の分つきの割り振りとずれていない', () => {
  assert.equal(differsFromRequest(both, '09:00', '17:45', false, (t) => t), false)
  assert.equal(differsFromRequest(both, '10:00', '17:45', false, (t) => t), true)
})
check('希望の時刻を当てはめると、朝の開始とあとの終わりだけが替わる', () => {
  const fitted = fitRequestedTimes(both, '08:30', '18:00', '16:00')
  assert.equal(fitted.morningStartTime, '08:30')
  assert.equal(fitted.morningEndTime, '10:00')
  assert.equal(fitted.serviceStartTime, '10:00')
  assert.equal(fitted.daytimeEndTime, '18:00')
})
check('希望の開始が放デイの開始より後になったら、朝の分はやめる', () => {
  const fitted = fitRequestedTimes(both, '13:00', '17:45', '16:00')
  assert.ok(!fitted.morningStartTime && !fitted.morningEndTime)
  assert.equal(validateAssignment(fitted), null)
})
check('希望の終わりがあとの日中一時より前（9:00〜15:00）なら、朝の分は日中一時のまま「日中一時 → 放デイ」の日に', () => {
  const fitted = fitRequestedTimes(both, '09:00', '15:00', '16:00')
  assert.ok(!fitted.morningStartTime && !fitted.morningEndTime)
  assert.equal(fitted.serviceType, 'both')
  assert.equal(fitted.daytimeStartTime, '09:00')
  assert.equal(fitted.daytimeEndTime, '10:00')
  assert.equal(fitted.serviceStartTime, '10:00')
  assert.equal(fitted.serviceEndTime, '15:00')
  assert.equal(validateAssignment(fitted), null)
})
check('希望が朝の分の中で終わる（9:00〜9:50）なら、日中一時だけの日に', () => {
  const fitted = fitRequestedTimes(both, '09:00', '09:50', '16:00')
  assert.equal(fitted.serviceType, 'daytime_support')
  assert.equal(fitted.daytimeStartTime, '09:00')
  assert.equal(fitted.daytimeEndTime, '09:50')
  assert.equal(fitted.serviceStartTime, null)
})

// ── 日中一時の請求（2回の日の数え方） ──
check('いまの数え方は「合計の時間で1日分」', () => {
  assert.equal(TWO_SEGMENT_DAYTIME_BILLING, 'combined')
})
check('9:00〜10:00（60分）＋16:30〜17:45（75分）＝135分で1日分（2〜4時間の区分）', () => {
  const parts = daytimeBillableMinutes([segmentMinutes('09:00', '10:00'), segmentMinutes('16:30', '17:45')])
  assert.deepEqual(parts, [135])
  assert.equal(daytimeTimeCategory(parts[0]), 2)
})
check('「別々に数える」に切りかえると、朝とあとを別の区分で数える', () => {
  const parts = daytimeBillableMinutes([60, 75], 'separate')
  assert.deepEqual(parts, [60, 75])
  assert.deepEqual(parts.map(daytimeTimeCategory), [1, 1])
})
check('1回だけの日は今までどおり', () => {
  assert.deepEqual(daytimeBillableMinutes([75]), [75])
  assert.deepEqual(daytimeBillableMinutes([0]), [0])
})

// ── 出席管理の入力（かんたん入力・くわしく直す） ──
const row: TransportRow = {
  ...({} as TransportRow),
  basic_service: true,
  daytime_support: true,
  service_start_time: '10:00:00',
  service_end_time: '16:30:00',
  daytime_support_start_time: '16:30:00',
  daytime_support_end_time: '17:45:00',
  daytime_morning_start_time: '09:00:00',
  daytime_morning_end_time: '10:00:00',
  daytime_pickup_departure_time: '08:50:00',
  daytime_pickup_arrival_time: '09:00:00',
  daytime_dropoff_departure_time: '17:45:00',
  daytime_dropoff_arrival_time: '17:55:00',
}
check('かんたん入力で開いて保存しても、朝の分と送迎の欄がそのまま', () => {
  const f = initFields(row, '17:30')
  const s = easyFromFields(f, '16:00')
  assert.equal(s.kind, 'both')
  assert.equal(s.pickupTime, '08:50')
  assert.equal(s.dropoffTime, '17:45')
  const out = fieldsFromEasy(s, f, '17:30')
  assert.equal(out.daytimeMorningStartTime, '09:00')
  assert.equal(out.daytimeMorningEndTime, '10:00')
  assert.equal(out.serviceStartTime, '10:00')
  assert.equal(out.serviceEndTime, '16:30')
  assert.equal(out.daytimeSupportStartTime, '16:30')
  assert.equal(out.daytimeSupportEndTime, '17:45')
  assert.equal(out.daytimePickupDepartureTime, '08:50')
  assert.equal(out.pickupDepartureTime, '')
  assert.equal(out.daytimeDropoffDepartureTime, '17:45')
  assert.equal(easyError(s, out), null)
})
check('かんたん入力でお迎えを 8:20 にすると、朝の開始が 8:30 になる', () => {
  const f = initFields(row, '17:30')
  const s = { ...easyFromFields(f, '16:00'), pickupTime: '08:20' }
  const out = fieldsFromEasy(s, f, '17:30')
  assert.equal(out.daytimeMorningStartTime, '08:30')
  assert.equal(out.daytimePickupArrivalTime, '08:30')
  assert.equal(out.serviceStartTime, '10:00')
})
check('かんたん入力で「放課後デイ」だけにすると、朝の分は消える', () => {
  const f = initFields(row, '17:30')
  const s = { ...easyFromFields(f, '16:00'), kind: 'hd' as const }
  const out = fieldsFromEasy(s, f, '17:30')
  assert.equal(out.daytimeMorningStartTime, '')
  const update = buildTransportUpdate(out)
  assert.equal(update.daytime_morning_start_time, null)
  assert.equal(update.daytime_morning_end_time, null)
})
check('保存する形：朝の分は両方の日だけ書く', () => {
  const f = initFields(row, '17:30')
  assert.equal(buildTransportUpdate(f).daytime_morning_start_time, '09:00')
  assert.equal(buildTransportUpdate({ ...f, daytimeSupport: false }).daytime_morning_start_time, null)
  assert.equal(buildTransportUpdate({ ...f, basicService: false }).daytime_morning_end_time, null)
})
check('朝の分がない日のかんたん入力は今までどおり（お迎え＝放デイの欄）', () => {
  const f = initFields({ ...row, daytime_morning_start_time: null, daytime_morning_end_time: null,
    daytime_pickup_departure_time: null, daytime_pickup_arrival_time: null,
    pickup_departure_time: '09:50:00', pickup_arrival_time: '10:00:00' }, '17:30')
  const out = fieldsFromEasy(easyFromFields(f, '16:00'), f, '17:30')
  assert.equal(out.pickupDepartureTime, '09:50')
  assert.equal(out.daytimePickupDepartureTime, '')
  assert.equal(out.daytimeMorningStartTime, '')
  assert.equal(out.serviceStartTime, '10:00')
})

check('くわしく直す：朝の分があるのに、あとの日中一時が空・お迎えが放デイの欄なら保存させない', () => {
  const row = {
    basic_service: true, daytime_support: true,
    service_start_time: '10:00', service_end_time: '16:30',
    daytime_support_start_time: '16:30', daytime_support_end_time: '17:45',
    daytime_morning_start_time: '09:10', daytime_morning_end_time: '10:00',
    daytime_pickup_departure_time: '09:00', daytime_pickup_arrival_time: '09:10',
  } as unknown as TransportRow
  const f = initFields(row, '17:00')
  assert.equal(morningFieldsError(f), null)
  assert.ok(morningFieldsError({ ...f, daytimeSupportStartTime: '', daytimeSupportEndTime: '' }))
  assert.ok(morningFieldsError({ ...f, pickupDepartureTime: '09:00', pickupArrivalTime: '09:10' }))
  assert.ok(morningFieldsError({ ...f, daytimeMorningStartTime: '' }))
  // 「朝の日中一時を足す」を押しただけ（時刻が空）でも止める
  assert.ok(morningFieldsError({ ...f, daytimeMorningStartTime: '', daytimeMorningEndTime: '' }, true))
  // 朝の分がない日は確かめない
  assert.equal(morningFieldsError({ ...f, daytimeMorningStartTime: '', daytimeMorningEndTime: '' }), null)
})

console.log(`\n${passed} 件すべて合格`)
