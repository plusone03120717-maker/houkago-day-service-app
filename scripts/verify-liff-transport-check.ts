/**
 * スタッフ LINE の送迎チェック（乗った・送った・来た・帰った、欠席・保護者の送り迎え）を確かめる。
 *
 *   npm run verify:liff-transport-check
 *
 * 前半はデータベースにさわらない決まりの確認（@/lib/liff-check-rules）。
 * 後半は試験環境（staging）のデータベースに、テスト用の子・日付を作って実際に押し・直し・取り消し、
 * 最後に作ったものを消す。環境変数は .env.staging（なければ C:/houkago-easy/.env.staging）から読む。
 * 本番のデータベースでは動かない（URL を確かめて止める）。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import {
  buildAdjustPatch,
  buildRecordPlan,
  checkProgress,
  isAdjustableTime,
  neededKinds,
  nowJstHHMM,
  plannedTimeOf,
  stepAdjustTime,
  type CheckAttendance,
  type RecordKind,
} from '../src/lib/liff-check-rules'
import type { ScheduleDefaults } from '../src/lib/schedule-defaults'

let passed = 0
async function check(name: string, fn: () => void | Promise<void>) {
  await fn()
  passed++
  console.log(`✓ ${name}`)
}

const plan = (p: Partial<ScheduleDefaults> = {}): ScheduleDefaults => ({
  transportType: 'both',
  pickupTime: '14:20',
  dropoffTime: '17:00',
  serviceStartTime: '14:30',
  serviceEndTime: '17:00',
  daytimeSupport: false,
  daytimeSupportStartTime: null,
  daytimeSupportEndTime: null,
  ...p,
})

function ok<T extends object>(r: T | { error: string }): T {
  if ('error' in r) throw new Error(r.error)
  return r
}

async function pureChecks() {
  await check('乗った：送迎管理で入れたお迎え出発を使い、到着は出発＋10分・利用開始＝到着', () => {
    const r = ok(buildRecordPlan('pickup', { status: 'scheduled', pickup_departure_time: '14:30:00', pickup_type: 'dropoff_only' }, plan(), null, '15:12'))
    assert.equal(r.slot, 'basic')
    assert.equal(r.patch.pickup_departure_time, '14:30')
    assert.equal(r.patch.pickup_arrival_time, '14:40')
    assert.equal(r.patch.service_start_time, '14:40')
    assert.equal(r.patch.check_in_time, '14:40')
    assert.equal(r.patch.status, 'attended')
    assert.equal(r.patch.absence_reason, null)
    assert.equal(r.patch.pickup_type, 'both')
    assert.equal(r.shownTime, '14:30')
    assert.equal(r.plannedTime, '14:30')
  })

  await check('乗った：記録が空なら予定のお迎え時刻（押した時刻ではない）', () => {
    const r = ok(buildRecordPlan('pickup', null, plan(), null, '15:12'))
    assert.equal(r.patch.pickup_departure_time, '14:20')
    assert.equal(r.patch.pickup_arrival_time, '14:30')
    assert.equal(r.shownTime, '14:20')
    // 行を新しく作るときは予定の利用時間も入れる
    assert.equal(r.insertDefaults.service_end_time, '17:00')
  })

  await check('乗った：計画が無い子は、その日の予約の時刻', () => {
    const r = ok(buildRecordPlan('pickup', null, null, { pickup_time: '13:50:00', dropoff_time: '16:30:00' }, '15:12'))
    assert.equal(r.patch.pickup_departure_time, '13:50')
    assert.equal(r.insertDefaults.service_end_time, '16:30')
  })

  await check('送った：到着だけ入っていれば出発＝到着−10分、利用終了＝出発、印は到着', () => {
    const r = ok(buildRecordPlan('dropoff', { status: 'attended', dropoff_arrival_time: '17:15', service_start_time: '14:30', service_end_time: '17:00' }, plan(), null, '18:00'))
    assert.equal(r.patch.dropoff_departure_time, '17:05')
    assert.equal(r.patch.dropoff_arrival_time, '17:15')
    assert.equal(r.patch.service_end_time, '17:05')
    assert.equal(r.patch.check_out_time, '17:05')
    assert.equal(r.shownTime, '17:15')
  })

  await check('送った：予定だけなら出発＝予定・到着＝出発＋10分', () => {
    const r = ok(buildRecordPlan('dropoff', null, plan(), null, '18:00'))
    assert.equal(r.patch.dropoff_departure_time, '17:00')
    assert.equal(r.patch.dropoff_arrival_time, '17:10')
    assert.equal(r.shownTime, '17:10')
  })

  await check('来た／帰った：予定の利用時間で利用開始／終了', () => {
    const a = ok(buildRecordPlan('arrive', null, plan(), null, '15:00'))
    assert.deepEqual([a.patch.service_start_time, a.patch.check_in_time, a.shownTime], ['14:30', '14:30', '14:30'])
    const l = ok(buildRecordPlan('leave', { status: 'attended', service_start_time: '14:30' }, plan(), null, '18:00'))
    assert.deepEqual([l.patch.service_end_time, l.patch.check_out_time, l.shownTime], ['17:00', '17:00', '17:00'])
    assert.equal(l.patch.pickup_type, undefined)
  })

  await check('日中一時だけの日（basic_service=false）は日中一時の欄', () => {
    const att: CheckAttendance = { status: 'scheduled', basic_service: false, daytime_support: true, daytime_support_start_time: '09:00', daytime_support_end_time: '15:00' }
    const daytimePlan = plan({ daytimeSupport: true, daytimeSupportStartTime: '09:00', daytimeSupportEndTime: '15:00', pickupTime: '08:40', dropoffTime: '15:00' })
    const p = ok(buildRecordPlan('pickup', att, daytimePlan, null, '09:10'))
    assert.equal(p.slot, 'daytime')
    assert.equal(p.patch.daytime_pickup_departure_time, '08:40')
    assert.equal(p.patch.daytime_pickup_arrival_time, '08:50')
    assert.equal(p.patch.daytime_support_start_time, '08:50')
    assert.equal(p.patch.pickup_departure_time, undefined)
    assert.equal(p.patch.service_start_time, undefined)
    const a = ok(buildRecordPlan('arrive', att, daytimePlan, null, '09:10'))
    assert.equal(a.slot, 'daytime')
    assert.equal(a.patch.daytime_support_start_time, '09:00')
    const l = ok(buildRecordPlan('leave', att, daytimePlan, null, '15:10'))
    assert.equal(l.patch.daytime_support_end_time, '15:00')
  })

  await check('放デイのあとに日中一時の日のお送りは日中一時の欄（送迎管理と同じ）', () => {
    const att: CheckAttendance = { status: 'attended', basic_service: true, service_start_time: '14:30', service_end_time: '16:30', daytime_support: true, daytime_support_start_time: '16:30', daytime_support_end_time: '17:45' }
    const r = ok(buildRecordPlan('dropoff', att, plan({ dropoffTime: '17:45' }), null, '18:00'))
    assert.equal(r.slot, 'daytime')
    assert.equal(r.patch.daytime_dropoff_departure_time, '17:45')
    assert.equal(r.patch.daytime_dropoff_arrival_time, '17:55')
    assert.equal(r.patch.daytime_support_end_time, '17:45')
    assert.equal(r.patch.service_end_time, undefined)
  })

  await check('反対の欄に残った送迎の時刻は空にする（送迎加算が二重にならない）', () => {
    const att: CheckAttendance = { status: 'scheduled', daytime_pickup_departure_time: '14:00', daytime_pickup_arrival_time: '14:10' }
    const r = ok(buildRecordPlan('pickup', att, plan(), null, '15:00'))
    assert.equal(r.slot, 'basic')
    assert.equal(r.patch.daytime_pickup_departure_time, null)
    assert.equal(r.patch.daytime_pickup_arrival_time, null)
  })

  await check('予定の時刻がどこにも無いときだけ、押した時刻（5分単位）で入れ、予定は空', () => {
    const r = ok(buildRecordPlan('pickup', null, null, null, '15:12'))
    assert.equal(r.patch.pickup_departure_time, '15:10')
    assert.equal(r.plannedTime, null)
  })

  await check('時刻を直す：その押し方で入れた出発・到着・利用開始をいっしょにずらす', () => {
    const att: CheckAttendance = { pickup_departure_time: '14:30:00', pickup_arrival_time: '14:40:00', service_start_time: '14:40:00', check_in_time: '14:40:00', service_end_time: '17:00:00' }
    const r = buildAdjustPatch('pickup', 'basic', att, '14:30', '14:35')
    assert.ok(!('error' in r))
    assert.deepEqual(r.patch, { pickup_departure_time: '14:35', pickup_arrival_time: '14:45', service_start_time: '14:45', check_in_time: '14:45' })
    const d = buildAdjustPatch('dropoff', 'basic', { dropoff_departure_time: '17:00', dropoff_arrival_time: '17:10', service_end_time: '17:00', check_out_time: '17:00' }, '17:10', '17:00')
    assert.ok(!('error' in d))
    assert.deepEqual(d.patch, { dropoff_departure_time: '16:50', dropoff_arrival_time: '17:00', service_end_time: '16:50', check_out_time: '16:50' })
    const over = buildAdjustPatch('leave', 'basic', { service_end_time: '23:55', check_out_time: '23:55' }, '23:55', '00:05')
    assert.ok(!('error' in over) || /日をまたぐ/.test(over.error))
  })

  await check('未チェックの数え方：便の向きは乗った／送った、便のない向きは来た／帰った', () => {
    assert.deepEqual(neededKinds(true, true), ['pickup', 'dropoff'])
    assert.deepEqual(neededKinds(true, false), ['pickup', 'leave'])
    assert.deepEqual(neededKinds(false, false), ['arrive', 'leave'])
    // 何も押していない
    assert.equal(checkProgress(['pickup', 'dropoff'], new Set(), null)?.missing, 2)
    // 送迎管理が予定として入れた時刻（status='scheduled'）は実績ではないので未チェック
    assert.equal(checkProgress(['pickup', 'dropoff'], new Set(), { status: 'scheduled', pickup_arrival_time: '14:40', dropoff_arrival_time: '17:10' })?.missing, 2)
    // LINE で片方だけ
    const half = checkProgress(['pickup', 'dropoff'], new Set(['pickup']), { status: 'attended', pickup_arrival_time: '14:40' })
    assert.equal(half?.missing, 1)
    assert.equal(half?.anyLine, true)
    // 出席管理で出席にして時刻が入っている＝PC で入力（未チェックにしない）
    const pc = checkProgress(['arrive', 'leave'], new Set(), { status: 'attended', service_start_time: '14:30', service_end_time: '17:00' })
    assert.equal(pc?.missing, 0)
    assert.equal(pc?.anyPc, true)
    // 欠席は数えない
    assert.equal(checkProgress(['pickup', 'dropoff'], new Set(), { status: 'absent' }), null)
  })

  await check('今日の予定の時刻前は未チェックに数えない・使い始めの日より前と先の日は数えない', () => {
    const p = plan()
    const att: CheckAttendance = { status: 'scheduled' }
    const when = (date: string, now: string) => ({
      date,
      today: '2026-12-15',
      nowHHMM: now,
      plannedTime: (kind: RecordKind) => plannedTimeOf(kind, att, p, null),
    })
    // 乗った＝お迎え出発 14:20、送った＝お送り到着 17:10、来た＝利用開始 14:30、帰った＝利用終了 17:00
    assert.equal(plannedTimeOf('pickup', att, p, null), '14:20')
    assert.equal(plannedTimeOf('dropoff', att, p, null), '17:10')
    assert.equal(plannedTimeOf('arrive', att, p, null), '14:30')
    assert.equal(plannedTimeOf('leave', att, p, null), '17:00')
    assert.equal(checkProgress(['pickup', 'dropoff'], new Set(), att, when('2026-12-15', '14:00'))?.missing, 0)
    assert.equal(checkProgress(['pickup', 'dropoff'], new Set(), att, when('2026-12-15', '14:25'))?.missing, 1)
    assert.equal(checkProgress(['arrive', 'leave'], new Set(), att, when('2026-12-15', '17:05'))?.missing, 2)
    // 前の日は時刻に関係なく数える
    assert.equal(checkProgress(['pickup', 'dropoff'], new Set(), att, when('2026-12-14', '08:00'))?.missing, 2)
    // 予定の時刻がなければ数える
    const none = { ...when('2026-12-15', '08:00'), plannedTime: () => null }
    assert.equal(checkProgress(['arrive', 'leave'], new Set(), att, none)?.missing, 2)
    // 使い始めの日（2026-12-10）より前・先の日は数えない
    assert.equal(checkProgress(['arrive', 'leave'], new Set(), att, when('2026-12-09', '23:00')), null)
    assert.equal(checkProgress(['arrive', 'leave'], new Set(), att, when('2026-12-16', '23:00')), null)
  })

  await check('時刻を直す形（時 00〜23・分は5の倍数）と、0時台の日本時間', () => {
    for (const t of ['00:00', '09:05', '23:55']) assert.ok(isAdjustableTime(t), t)
    for (const t of ['24:00', '14:33', '9:05', '14:60', '']) assert.ok(!isAdjustableTime(t), t)
    assert.equal(nowJstHHMM(new Date('2026-12-09T15:05:00Z')), '00:05')
  })

  await check('直す画面の −5分／＋5分：5分きざみでない時刻は最初の1回で5分の目にそろえる', () => {
    assert.equal(stepAdjustTime('16:42', -5), '16:40')
    assert.equal(stepAdjustTime('16:42', 5), '16:45')
    assert.equal(stepAdjustTime('16:40', -5), '16:35')
    assert.equal(stepAdjustTime('16:40', 5), '16:45')
    assert.equal(stepAdjustTime('16:42:00', 5), '16:45')
    assert.equal(stepAdjustTime('00:00', -5), null)
    assert.equal(stepAdjustTime('23:55', 5), null)
    assert.equal(stepAdjustTime('23:57', -5), '23:55')
    for (const t of ['16:40', '16:45']) assert.ok(isAdjustableTime(t))
  })
}

// =====================================================
// 試験環境のデータベース
// =====================================================

function loadEnv(path: string) {
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#') || !line.includes('=')) continue
    const i = line.indexOf('=')
    const key = line.slice(0, i).trim()
    process.env[key] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
}

const STAGING_REF = 'rzspybadxbnjbkyzmsyl'

async function dbChecks() {
  const envPath = existsSync('.env.staging') ? '.env.staging' : 'C:/houkago-easy/.env.staging'
  loadEnv(envPath)
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  if (!url.includes(STAGING_REF)) throw new Error(`試験環境ではありません（${url}）。止めます`)
  const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  // 読み込みは環境変数を入れたあと（@/lib/... はモジュールの読み込み時に何も読まないが、念のため）
  const { recordCheck, changeCheck, adjustCheck, undoCheck } = await import('../src/lib/liff-check-server')
  const { loadLiffTransport } = await import('../src/lib/liff-transport')

  // 遠い先の平日（ほかのデータとぶつからない日）
  const date = '2031-03-12'
  const dow = new Date(date).getDay()
  const today = date

  const { data: unit } = await admin.from('units').select('id, name').order('name').limit(1).single()
  const { data: staffRow } = await admin.from('staff_members').select('id, name, user_id').limit(1).single()
  assert.ok(unit && staffRow, 'ユニットとスタッフが要ります')
  const unitId = unit.id as string
  // staff は管理の担当（全部押せる）。staff2 は管理の担当でないスタッフ（自分の便だけ）
  const staff = { staffMemberId: staffRow.id as string, userId: (staffRow.user_id as string | null) ?? null, name: staffRow.name as string, canManage: true }
  const { data: staffRow2 } = await admin.from('staff_members').select('id, name, user_id').neq('id', staff.staffMemberId).limit(1).single()
  assert.ok(staffRow2, 'スタッフが2人要ります')
  const staff2 = { staffMemberId: staffRow2.id as string, userId: (staffRow2.user_id as string | null) ?? null, name: staffRow2.name as string, canManage: false }
  // 画面に出す「管理の担当か」は staff_members の列から読む。試験のあいだだけ入れ、最後に戻す
  const { data: flagRows } = await admin.from('staff_members').select('id, can_manage_liff_checks').in('id', [staff.staffMemberId, staff2.staffMemberId])
  await admin.from('staff_members').update({ can_manage_liff_checks: true }).eq('id', staff.staffMemberId)
  await admin.from('staff_members').update({ can_manage_liff_checks: false }).eq('id', staff2.staffMemberId)

  const created = { children: [] as string[], schedules: [] as string[] }
  const mkChild = async (name: string, withPlan = true) => {
    const { data, error } = await admin
      .from('children')
      .insert({ name: `【検証】${name}`, birth_date: '2018-04-01', gender: 'male', is_active: true })
      .select('id')
      .single()
    if (error) throw error
    created.children.push(data.id)
    if (withPlan) await admin.from('usage_plans').insert({
      child_id: data.id, unit_id: unitId, day_of_week: [dow], start_date: '2031-01-01', is_active: true,
      transport_type: 'both', pickup_time: '14:20', dropoff_time: '17:00',
      service_start_time: '14:30', service_end_time: '17:00',
    })
    return data.id as string
  }
  const att = async (childId: string) => {
    const { data } = await admin.from('daily_attendance').select('*').eq('child_id', childId).eq('unit_id', unitId).eq('date', date).maybeSingle()
    return data as Record<string, string | null> | null
  }
  const t = (v: string | null | undefined) => (v ? v.slice(0, 5) : null)
  // 「今日」は検証の日・時刻は夜（予定の時刻をすべて過ぎたあと）として数える
  const clock = { today: date, nowHHMM: '23:59' }
  const sameAs = (row: Record<string, string | null> | null, orig: Record<string, string | null> | null) => {
    for (const k of Object.keys(orig ?? {})) {
      if (k === 'updated_at') continue
      assert.equal(row?.[k], orig?.[k], k)
    }
  }

  try {
    const childA = await mkChild('便の子')
    const childB = await mkChild('送迎なしの子')
    const childC = await mkChild('欠席・保護者送迎の子')
    const childD = await mkChild('計画だけの子')
    const childE = await mkChild('行がある便の子')
    const childF = await mkChild('予定にない子', false)
    const childG = await mkChild('staff2 が運転する便の子')

    // 便を作る（お迎え・お送り）。A と C を乗せる
    const mkSchedule = async (direction: 'pickup' | 'dropoff') => {
      const { data, error } = await admin.from('transport_schedules')
        .insert({ unit_id: unitId, date, direction, departure_time: direction === 'pickup' ? '14:00' : '17:00' })
        .select('id').single()
      if (error) throw error
      created.schedules.push(data.id)
      return data.id as string
    }
    const pickupSched = await mkSchedule('pickup')
    const dropoffSched = await mkSchedule('dropoff')
    await admin.from('transport_details').insert([
      { schedule_id: pickupSched, child_id: childA, sort_order: 0, pickup_location: '検証小' },
      { schedule_id: dropoffSched, child_id: childA, sort_order: 0, pickup_location: '自宅' },
      { schedule_id: pickupSched, child_id: childC, sort_order: 1, pickup_location: '検証小' },
      { schedule_id: dropoffSched, child_id: childC, sort_order: 1, pickup_location: '自宅' },
      { schedule_id: pickupSched, child_id: childD, sort_order: 2, pickup_location: '検証小' },
      { schedule_id: pickupSched, child_id: childE, sort_order: 3, pickup_location: '検証小' },
      { schedule_id: dropoffSched, child_id: childE, sort_order: 3, pickup_location: '自宅' },
      // G のお迎えは別の便（場所がちがう）。運転手は staff2。お送りはほかの子と同じ便で、運転手は決まっていない
      { schedule_id: pickupSched, child_id: childG, sort_order: 4, pickup_location: '検証第二小' },
      { schedule_id: dropoffSched, child_id: childG, sort_order: 4, pickup_location: '自宅' },
    ])
    // C は送迎管理で時刻・運転手が入った状態（予定のまま）。B は送迎なし
    await admin.from('daily_attendance').insert({
      child_id: childC, unit_id: unitId, date, status: 'scheduled', pickup_type: 'both',
      pickup_departure_time: '14:30', pickup_arrival_time: '14:40', pickup_driver_member_id: staff.staffMemberId,
      dropoff_departure_time: '17:00', dropoff_arrival_time: '17:10',
      service_start_time: '14:40', check_in_time: '14:40', service_end_time: '17:00', check_out_time: '17:00',
    })
    await admin.from('daily_attendance').insert({ child_id: childB, unit_id: unitId, date, status: 'scheduled', pickup_type: 'none' })
    await admin.from('daily_attendance').insert({
      child_id: childE, unit_id: unitId, date, status: 'scheduled', pickup_type: 'both',
      pickup_departure_time: '14:25', pickup_arrival_time: '14:35',
      dropoff_departure_time: '17:00', dropoff_arrival_time: '17:10',
      service_start_time: '14:35', check_in_time: '14:35', service_end_time: '17:00', check_out_time: '17:00',
    })
    const originalE = await att(childE)
    await admin.from('daily_attendance').insert({
      child_id: childG, unit_id: unitId, date, status: 'scheduled', pickup_type: 'both',
      pickup_departure_time: '15:30', pickup_arrival_time: '15:40', pickup_driver_member_id: staff2.staffMemberId,
      service_start_time: '15:40', check_in_time: '15:40', service_end_time: '17:00', check_out_time: '17:00',
    })
    const originalG = await att(childG)
    const { data: rsvC } = await admin.from('usage_reservations')
      .insert({ child_id: childC, unit_id: unitId, date, status: 'reserved' }).select('id').single()
    const originalC = await att(childC)
    const originalB = await att(childB)

    const before = await loadLiffTransport(admin, staff.staffMemberId, date, clock)

    await check('[DB] 全体タブのデータに子ども・ユニット・向きが入り、送迎なしの子はユニットごと', () => {
      const a = before.trips.flatMap((tr) => tr.children).filter((c) => c.childId === childA)
      assert.deepEqual(a.map((c) => c.direction).sort(), ['dropoff', 'pickup'])
      assert.ok(a.every((c) => c.unitId === unitId && c.check === null))
      const b = before.noTransport.find((c) => c.childId === childB)
      assert.ok(b && b.unitId === unitId && b.pickup === 'none' && b.dropoff === 'none')
    })

    await check('[DB] 今日以外の日は押せない', async () => {
      const r = await recordCheck(admin, staff, { childId: childA, unitId, date, today: '2031-03-11', kind: 'pickup' })
      assert.equal(r.ok, false)
      assert.equal(!r.ok && r.status, 400)
    })

    await check('[DB] 乗った：行が無ければ予定の値で作る（出席・時間が空にならない）', async () => {
      const r = await recordCheck(admin, staff, { childId: childA, unitId, date, today, kind: 'pickup' })
      assert.ok(r.ok, !r.ok ? r.error : '')
      const row = await att(childA)
      assert.equal(row?.status, 'attended')
      assert.equal(t(row?.pickup_departure_time), '14:20')
      assert.equal(t(row?.pickup_arrival_time), '14:30')
      assert.equal(t(row?.service_start_time), '14:30')
      assert.equal(t(row?.service_end_time), '17:00')
      assert.equal(row?.pickup_type, 'pickup_only')
      // 行を作った印（取り消しでは行を消さずに予定へ戻す）
      assert.equal((r.ok && (r.check?.before as { _created?: boolean } | null))?._created, true)
      assert.equal(r.ok && r.check?.staff_member_id, staff.staffMemberId)
    })

    await check('[DB] 二重押しは 409', async () => {
      const r = await recordCheck(admin, staff, { childId: childA, unitId, date, today, kind: 'pickup' })
      assert.equal(!r.ok && r.status, 409)
    })

    const { data: pickupCheckA } = await admin.from('liff_attendance_checks').select('id').eq('child_id', childA).eq('kind', 'pickup').is('undone_at', null).single()

    await check('[DB] 時刻を直すのは 00:00〜23:55 の5分きざみだけ', async () => {
      for (const time of ['14:33', '24:00', 'ab:cd']) {
        const r = await adjustCheck(admin, staff, { checkId: pickupCheckA!.id, time, today })
        assert.equal(!r.ok && r.status, 400, time)
      }
    })

    await check('[DB] 時刻を直す：＋5分で出発・到着・利用開始がずれ、✎（adjusted）が付く', async () => {
      const r = await adjustCheck(admin, staff, { checkId: pickupCheckA!.id, time: '14:25', today })
      assert.ok(r.ok, !r.ok ? r.error : '')
      const row = await att(childA)
      assert.deepEqual([t(row?.pickup_departure_time), t(row?.pickup_arrival_time), t(row?.service_start_time), t(row?.check_in_time)], ['14:25', '14:35', '14:35', '14:35'])
      assert.equal(r.ok && r.check?.adjusted, true)
      assert.equal(r.ok && t(r.check?.shown_time), '14:25')
      // 予定に戻すと ✎ は消える
      const back = await adjustCheck(admin, staff, { checkId: pickupCheckA!.id, time: '14:20', today })
      assert.equal(back.ok && back.check?.adjusted, false)
    })

    await check('[DB] 送った → 送迎区分が広がり、到着が入る（送迎加算は到着の列）', async () => {
      const r = await recordCheck(admin, staff, { childId: childA, unitId, date, today, kind: 'dropoff' })
      assert.ok(r.ok, !r.ok ? r.error : '')
      const row = await att(childA)
      assert.equal(t(row?.dropoff_arrival_time), '17:10')
      assert.equal(row?.pickup_type, 'both')
    })

    await check('[DB] 未チェックの数：A の乗った・送ったがそろうと1人減る', async () => {
      const after = await loadLiffTransport(admin, staff.staffMemberId, date, clock)
      assert.equal(after.uncheckedCount, before.uncheckedCount - 1)
      const a = after.trips.flatMap((tr) => tr.children).filter((c) => c.childId === childA)
      assert.ok(a.every((c) => c.check !== null))
    })

    await check('[DB] 行なし：乗った→送ったを古い順に取り消すと止まる。新しい順なら戻り、行は消さず予定に戻る。日誌は残る', async () => {
      const { data: checks } = await admin.from('liff_attendance_checks').select('id, kind').eq('child_id', childA).is('undone_at', null)
      const drop = checks!.find((c) => c.kind === 'dropoff')!
      const rowA = await att(childA)
      const { data: rec, error: recError } = await admin
        .from('daily_records')
        .insert({ attendance_id: rowA!.id, content: '【検証】日誌' })
        .select('id')
        .single()
      if (recError) throw recError
      const old = await undoCheck(admin, staff, { checkId: pickupCheckA!.id, today })
      assert.equal(!old.ok && old.status, 409)
      const r1 = await undoCheck(admin, staff, { checkId: drop.id, today })
      assert.ok(r1.ok)
      const mid = await att(childA)
      assert.equal(mid?.dropoff_arrival_time, null)
      assert.equal(mid?.pickup_type, 'pickup_only')
      assert.equal(mid?.status, 'attended')
      const again = await undoCheck(admin, staff, { checkId: drop.id, today })
      assert.equal(!again.ok && again.status, 409)
      const r2 = await undoCheck(admin, staff, { checkId: pickupCheckA!.id, today })
      assert.ok(r2.ok, !r2.ok ? r2.error : '')
      const row = await att(childA)
      assert.ok(row, '行は消さない')
      assert.equal(row?.status, 'scheduled')
      for (const k of ['pickup_departure_time', 'pickup_arrival_time', 'service_start_time', 'service_end_time', 'check_in_time', 'check_out_time']) {
        assert.equal(row?.[k], null, k)
      }
      assert.equal(row?.pickup_type, 'none')
      const { data: kept } = await admin.from('daily_records').select('id').eq('id', rec.id)
      assert.equal(kept?.length, 1, '日誌が残る')
    })

    await check('[DB] 行あり：乗った→送ったを古い順に取り消すと止まる。新しい順なら元の値・元の status に戻る', async () => {
      const p = await recordCheck(admin, staff, { childId: childE, unitId, date, today, kind: 'pickup' })
      assert.ok(p.ok, !p.ok ? p.error : '')
      const d = await recordCheck(admin, staff, { childId: childE, unitId, date, today, kind: 'dropoff' })
      assert.ok(d.ok, !d.ok ? d.error : '')
      assert.equal((await att(childE))?.status, 'attended')
      const old = await undoCheck(admin, staff, { checkId: p.ok ? p.check!.id : '', today })
      assert.equal(!old.ok && old.status, 409)
      assert.ok((await undoCheck(admin, staff, { checkId: d.ok ? d.check!.id : '', today })).ok)
      assert.ok((await undoCheck(admin, staff, { checkId: p.ok ? p.check!.id : '', today })).ok)
      const row = await att(childE)
      assert.equal(row?.status, 'scheduled')
      sameAs(row, originalE)
    })

    await check('[DB] 帰ったは来たのあと。来たの取り消しは帰ったのあと。取り消すと元の行に戻る', async () => {
      const early = await recordCheck(admin, staff, { childId: childB, unitId, date, today, kind: 'leave' })
      assert.equal(!early.ok && early.status, 400)
      const arrive = await recordCheck(admin, staff, { childId: childB, unitId, date, today, kind: 'arrive' })
      assert.ok(arrive.ok, !arrive.ok ? arrive.error : '')
      let row = await att(childB)
      assert.equal(row?.status, 'attended')
      assert.equal(t(row?.service_start_time), '14:30')
      assert.equal(t(row?.service_end_time), '17:00') // 時間が空の出席を作らない
      const leave = await recordCheck(admin, staff, { childId: childB, unitId, date, today, kind: 'leave' })
      assert.ok(leave.ok)
      const blocked = await undoCheck(admin, staff, { checkId: arrive.ok ? arrive.check!.id : '', today })
      assert.equal(!blocked.ok && blocked.status, 409)
      assert.ok((await undoCheck(admin, staff, { checkId: leave.ok ? leave.check!.id : '', today })).ok)
      assert.ok((await undoCheck(admin, staff, { checkId: arrive.ok ? arrive.check!.id : '', today })).ok)
      row = await att(childB)
      for (const k of ['status', 'service_start_time', 'service_end_time', 'check_in_time', 'check_out_time', 'pickup_type', 'absence_reason']) {
        assert.equal(row?.[k], originalB?.[k], k)
      }
    })

    await check('[DB] パソコンで欠席にしたあとの「来た」の取り消しは止まり、そのチェックは閉じる', async () => {
      const arrive = await recordCheck(admin, staff, { childId: childB, unitId, date, today, kind: 'arrive' })
      assert.ok(arrive.ok, !arrive.ok ? arrive.error : '')
      await admin.from('daily_attendance').update({ status: 'absent', absence_reason: '体調不良' }).eq('child_id', childB).eq('unit_id', unitId).eq('date', date)
      const u = await undoCheck(admin, staff, { checkId: arrive.ok ? arrive.check!.id : '', today })
      assert.equal(!u.ok && u.status, 409)
      assert.ok(!u.ok && /欠席/.test(u.error))
      assert.equal((await att(childB))?.status, 'absent', '欠席のまま')
      const { data: closed } = await admin.from('liff_attendance_checks').select('undone_at').eq('id', arrive.ok ? arrive.check!.id : '').single()
      assert.ok(closed?.undone_at, '食い違う古いチェックは閉じる')
      // 元に戻す（パソコンで欠席を戻した形）
      const { id: _id, created_at: _c, updated_at: _u, ...orig } = originalB ?? {}
      void _id; void _c; void _u
      await admin.from('daily_attendance').update(orig).eq('child_id', childB).eq('unit_id', unitId).eq('date', date)
      sameAs(await att(childB), originalB)
    })

    await check('[DB] その日の予定（計画・予約）も出席の行もない子は押せない', async () => {
      const r = await recordCheck(admin, staff, { childId: childF, unitId, date, today, kind: 'arrive' })
      assert.equal(!r.ok && r.status, 400)
      const c = await changeCheck(admin, staff, { childId: childF, unitId, date, today, kind: 'absent' })
      assert.equal(!c.ok && c.status, 400)
      assert.equal(await att(childF), null)
    })

    await check('[DB] 急な欠席：出席管理の欠席と同じ形。欠席の子は押せない。取り消すと元に戻る', async () => {
      const r = await changeCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'absent', reason: '発熱' })
      assert.ok(r.ok, !r.ok ? r.error : '')
      const row = await att(childC)
      assert.equal(row?.status, 'absent')
      assert.equal(row?.absence_reason, '発熱')
      assert.equal(row?.pickup_departure_time, null)
      assert.equal(row?.pickup_driver_member_id, null)
      assert.equal(row?.service_start_time, null)
      const press = await recordCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'pickup' })
      assert.equal(!press.ok && press.status, 409)
      const view = await loadLiffTransport(admin, staff.staffMemberId, date, clock)
      const inTrip = view.trips.flatMap((tr) => tr.children).find((c) => c.childId === childC)
      assert.ok(inTrip?.isAbsent && inTrip.absentCheck, '便に「欠席」と取り消しが出る')
      assert.equal(view.uncheckedCount, before.uncheckedCount - 1, '欠席は未チェックに数えない')
      const u = await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today })
      assert.ok(u.ok)
      const restored = await att(childC)
      for (const k of Object.keys(originalC ?? {})) {
        if (k === 'updated_at') continue
        assert.equal(restored?.[k], originalC?.[k], k)
      }
    })

    await check('[DB] 保護者のお迎えに変更：便から外れ、送迎の列が空・区分が狭まり、「送迎なし」で来たを押せる。取り消すと戻る', async () => {
      const r = await changeCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'to_parent_pickup' })
      assert.ok(r.ok, !r.ok ? r.error : '')
      const row = await att(childC)
      assert.equal(row?.pickup_departure_time, null)
      assert.equal(row?.pickup_arrival_time, null)
      assert.equal(row?.pickup_driver_member_id, null)
      assert.equal(row?.pickup_type, 'dropoff_only')
      assert.equal(t(row?.dropoff_arrival_time), '17:10')
      const { data: details } = await admin.from('transport_details').select('id').eq('schedule_id', pickupSched).eq('child_id', childC)
      assert.equal(details?.length, 0)
      const { data: rsv } = await admin.from('usage_reservations').select('transport_type').eq('id', rsvC!.id).single()
      assert.equal(rsv?.transport_type, 'dropoff_only')
      const view = await loadLiffTransport(admin, staff.staffMemberId, date, clock)
      const entry = view.noTransport.find((c) => c.childId === childC)
      assert.ok(entry && entry.pickup === 'none' && entry.dropoff === 'trip' && entry.toParentPickup)
      // 来たを押すと、取り消しは来たのあと
      const arrive = await recordCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'arrive' })
      assert.ok(arrive.ok, !arrive.ok ? arrive.error : '')
      const blocked = await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today })
      assert.equal(!blocked.ok && blocked.status, 409)
      assert.ok((await undoCheck(admin, staff, { checkId: arrive.ok ? arrive.check!.id : '', today })).ok)
      const u = await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today })
      assert.ok(u.ok, !u.ok ? u.error : '')
      const { data: back } = await admin.from('transport_details').select('id').eq('schedule_id', pickupSched).eq('child_id', childC)
      assert.equal(back?.length, 1)
      const { data: rsvBack } = await admin.from('usage_reservations').select('transport_type').eq('id', rsvC!.id).single()
      assert.equal(rsvBack?.transport_type, null)
      const restored = await att(childC)
      for (const k of Object.keys(originalC ?? {})) {
        if (k === 'updated_at') continue
        assert.equal(restored?.[k], originalC?.[k], k)
      }
    })

    await check('[DB] 保護者の迎えに変更（帰り）→ 帰ったで記録 → 取り消し', async () => {
      const r = await changeCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'to_parent_dropoff' })
      assert.ok(r.ok, !r.ok ? r.error : '')
      const row = await att(childC)
      assert.equal(row?.dropoff_arrival_time, null)
      assert.equal(row?.pickup_type, 'pickup_only')
      const pickup = await recordCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'pickup' })
      assert.ok(pickup.ok)
      const leave = await recordCheck(admin, staff, { childId: childC, unitId, date, today, kind: 'leave' })
      assert.ok(leave.ok, !leave.ok ? leave.error : '')
      const mid = await att(childC)
      assert.equal(t(mid?.service_end_time), '17:00')
      for (const c of [leave, pickup, r]) {
        const u = await undoCheck(admin, staff, { checkId: c.ok ? c.check!.id : '', today })
        assert.ok(u.ok, !u.ok ? u.error : '')
      }
      const restored = await att(childC)
      for (const k of Object.keys(originalC ?? {})) {
        if (k === 'updated_at') continue
        assert.equal(restored?.[k], originalC?.[k], k)
      }
    })

    await check('[DB] 計画だけ（予約なし）の子の保護者のお迎えへの変更：その日の上書きで区分を狭め、取り消すと戻る', async () => {
      const { fetchScheduleDefaults } = await import('../src/lib/schedule-defaults')
      type Sd = Parameters<typeof fetchScheduleDefaults>[0]
      const typeOf = async () => (await fetchScheduleDefaults(admin as unknown as Sd, unitId, date, childD))[childD]?.transportType
      const { data: planD } = await admin.from('usage_plans').select('id').eq('child_id', childD).single()
      const overrides = async () =>
        ((await admin.from('usage_plan_date_overrides').select('id, transport_type').eq('plan_id', planD!.id).eq('date', date)).data ?? [])
      const inTrip = async () =>
        ((await admin.from('transport_details').select('id').eq('schedule_id', pickupSched).eq('child_id', childD)).data ?? []).length

      // 上書きがない日：上書きを作り、取り消すと消す
      const r = await changeCheck(admin, staff, { childId: childD, unitId, date, today, kind: 'to_parent_pickup' })
      assert.ok(r.ok, !r.ok ? r.error : '')
      assert.equal(await typeOf(), 'dropoff_only')
      assert.equal(await inTrip(), 0)
      assert.equal((await overrides()).length, 1)
      const u = await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today })
      assert.ok(u.ok, !u.ok ? u.error : '')
      assert.equal(await typeOf(), 'both')
      assert.equal(await inTrip(), 1)
      assert.equal((await overrides()).length, 0)

      // 上書きがある日：区分だけ変え、取り消すと前の値に戻す（行は残す）
      await admin.from('usage_plan_date_overrides').insert({
        plan_id: planD!.id, date, transport_type: 'both', pickup_location_type: 'school', dropoff_location_type: 'home', pickup_time: '14:20',
      })
      const r2 = await changeCheck(admin, staff, { childId: childD, unitId, date, today, kind: 'to_parent_pickup' })
      assert.ok(r2.ok, !r2.ok ? r2.error : '')
      assert.equal(await typeOf(), 'dropoff_only')
      const u2 = await undoCheck(admin, staff, { checkId: r2.ok ? r2.check!.id : '', today })
      assert.ok(u2.ok, !u2.ok ? u2.error : '')
      const ov = await overrides()
      assert.deepEqual(ov.map((o) => o.transport_type), ['both'])
      assert.equal(await inTrip(), 1)
      await admin.from('usage_plan_date_overrides').delete().eq('plan_id', planD!.id)
    })

    await check('[DB] 保護者送迎の取り消しで、作った上書きがほかで変わっていたら（区分の変更・キャンセル）消さずに区分だけ戻す', async () => {
      const { data: planD } = await admin.from('usage_plans').select('id').eq('child_id', childD).single()
      const overrides = async () =>
        ((await admin.from('usage_plan_date_overrides').select('id, transport_type, is_cancelled').eq('plan_id', planD!.id).eq('date', date)).data ?? [])
      for (const edit of [{ transport_type: 'none' }, { is_cancelled: true }]) {
        const r = await changeCheck(admin, staff, { childId: childD, unitId, date, today, kind: 'to_parent_pickup' })
        assert.ok(r.ok, !r.ok ? r.error : '')
        const [ov] = await overrides()
        assert.equal(ov.transport_type, 'dropoff_only')
        await admin.from('usage_plan_date_overrides').update(edit).eq('id', ov.id)
        const u = await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today })
        assert.ok(u.ok, !u.ok ? u.error : '')
        const after = await overrides()
        assert.equal(after.length, 1, `消さない（${JSON.stringify(edit)}）`)
        assert.equal(after[0].transport_type, 'both')
        await admin.from('usage_plan_date_overrides').delete().eq('id', ov.id)
      }
    })

    await check('[DB] 書いている途中（before が null）のチェックは、行がなくても閉じない（同時押し）', async () => {
      assert.equal(await att(childD), null)
      const { data: pending, error } = await admin
        .from('liff_attendance_checks')
        .insert({ child_id: childD, unit_id: unitId, date, kind: 'pickup', slot: 'basic', staff_member_id: staff.staffMemberId, before: null })
        .select('id')
        .single()
      if (error) throw error
      const r = await recordCheck(admin, staff, { childId: childD, unitId, date, today, kind: 'pickup' })
      assert.equal(!r.ok && r.status, 409)
      const { data: still } = await admin.from('liff_attendance_checks').select('undone_at').eq('id', pending.id).single()
      assert.equal(still?.undone_at, null, '相手のチェックを閉じない')
      await admin.from('liff_attendance_checks').delete().eq('id', pending.id)
    })

    await check('[DB] 欠席の控え（before）を書けなかったら、チェックの行を消して 500', async () => {
      // liff_attendance_checks の before だけを書く update を失敗させる
      const failing = new Proxy(admin, {
        get(target, prop, receiver) {
          if (prop !== 'from') {
            const v = Reflect.get(target, prop, receiver)
            return typeof v === 'function' ? v.bind(target) : v
          }
          return (table: string) => {
            const q = target.from(table)
            if (table !== 'liff_attendance_checks') return q
            return new Proxy(q, {
              get(qt, qp) {
                if (qp === 'update') {
                  return (vals: Record<string, unknown>) =>
                    Object.keys(vals).length === 1 && 'before' in vals
                      ? { eq: async () => ({ error: { message: '試験のための失敗' } }) }
                      : qt.update(vals)
                }
                const v = Reflect.get(qt, qp)
                return typeof v === 'function' ? v.bind(qt) : v
              },
            })
          }
        },
      }) as typeof admin
      const r = await changeCheck(failing, staff, { childId: childE, unitId, date, today, kind: 'absent', reason: '発熱' })
      assert.equal(!r.ok && r.status, 500)
      const { data: left } = await admin.from('liff_attendance_checks').select('id').eq('child_id', childE).eq('kind', 'absent')
      assert.equal(left?.length, 0, 'チェックの行は残らない')
      sameAs(await att(childE), originalE)
    })

    await check('[DB] 管理の担当でない人：自分が運転する便の子の乗った・⋯だけ押せ、時刻の直し・ほかの便・送迎なし・他人の取り消しは 403', async () => {
      const view2 = await loadLiffTransport(admin, staff2.staffMemberId, date, clock)
      assert.equal(view2.canManage, false)
      const myTrip = view2.trips.find((tr) => tr.isMine)
      assert.ok(myTrip && myTrip.direction === 'pickup' && myTrip.children.every((c) => c.childId === childG), 'G のお迎えの便だけが自分の便')
      assert.equal((await loadLiffTransport(admin, staff.staffMemberId, date, clock)).canManage, true)

      // ほかの便・自分の便でない向き・送迎なしは止まる
      for (const [childId, kind] of [[childA, 'pickup'], [childG, 'dropoff'], [childB, 'arrive'], [childB, 'leave']] as const) {
        const r = await recordCheck(admin, staff2, { childId, unitId, date, today, kind })
        assert.equal(!r.ok && r.status, 403, `${kind}`)
      }
      for (const [childId, kind] of [[childA, 'absent'], [childB, 'absent'], [childG, 'to_parent_dropoff']] as const) {
        const r = await changeCheck(admin, staff2, { childId, unitId, date, today, kind })
        assert.equal(!r.ok && r.status, 403, `${kind}`)
      }

      // 自分の便の子は押せる。時刻は直せない。自分が押したものは取り消せる
      const p = await recordCheck(admin, staff2, { childId: childG, unitId, date, today, kind: 'pickup' })
      assert.ok(p.ok, !p.ok ? p.error : '')
      assert.equal(t((await att(childG))?.pickup_departure_time), '15:30')
      const adj = await adjustCheck(admin, staff2, { checkId: p.ok ? p.check!.id : '', time: '15:35', today })
      assert.equal(!adj.ok && adj.status, 403)
      const gView = (await loadLiffTransport(admin, staff2.staffMemberId, date, clock)).trips.flatMap((tr) => tr.children).find((c) => c.childId === childG && c.direction === 'pickup')
      assert.ok(gView?.check?.byMe && gView.check.canUndo)
      // 管理の担当は時刻を直せる
      const adjM = await adjustCheck(admin, staff, { checkId: p.ok ? p.check!.id : '', time: '15:35', today })
      assert.ok(adjM.ok, !adjM.ok ? adjM.error : '')
      assert.ok((await adjustCheck(admin, staff, { checkId: p.ok ? p.check!.id : '', time: '15:30', today })).ok)
      assert.ok((await undoCheck(admin, staff2, { checkId: p.ok ? p.check!.id : '', today })).ok)

      // 他人（管理の担当）が押したものは取り消せない。管理の担当は他人の押したものも取り消せる
      const byManager = await recordCheck(admin, staff, { childId: childG, unitId, date, today, kind: 'pickup' })
      assert.ok(byManager.ok, !byManager.ok ? byManager.error : '')
      const u2 = await undoCheck(admin, staff2, { checkId: byManager.ok ? byManager.check!.id : '', today })
      assert.equal(!u2.ok && u2.status, 403)
      const p2 = await recordCheck(admin, staff2, { childId: childG, unitId, date, today, kind: 'pickup' })
      assert.equal(!p2.ok && p2.status, 409)
      assert.ok((await undoCheck(admin, staff, { checkId: byManager.ok ? byManager.check!.id : '', today })).ok)
      const p3 = await recordCheck(admin, staff2, { childId: childG, unitId, date, today, kind: 'pickup' })
      assert.ok(p3.ok)
      assert.ok((await undoCheck(admin, staff, { checkId: p3.ok ? p3.check!.id : '', today })).ok, '管理の担当は他人の押したものも取り消せる')

      // 自分の便の子の「⋯」：欠席・その向きの保護者送迎への変更と、その取り消し
      const ab = await changeCheck(admin, staff2, { childId: childG, unitId, date, today, kind: 'absent', reason: '発熱' })
      assert.ok(ab.ok, !ab.ok ? ab.error : '')
      assert.ok((await undoCheck(admin, staff2, { checkId: ab.ok ? ab.check!.id : '', today })).ok)
      const tp = await changeCheck(admin, staff2, { childId: childG, unitId, date, today, kind: 'to_parent_pickup' })
      assert.ok(tp.ok, !tp.ok ? tp.error : '')
      assert.ok((await undoCheck(admin, staff2, { checkId: tp.ok ? tp.check!.id : '', today })).ok)
      sameAs(await att(childG), originalG)
    })

    await check('[DB] 今日の予定の時刻より前は未チェックに数えない', async () => {
      const early = await loadLiffTransport(admin, staff.staffMemberId, date, { today: date, nowHHMM: '13:00' })
      const late = await loadLiffTransport(admin, staff.staffMemberId, date, clock)
      assert.ok(late.uncheckedCount > 0)
      assert.equal(early.uncheckedCount, 0)
    })

    await check('[DB] 取り消し・直しも今日の分だけ', async () => {
      const r = await recordCheck(admin, staff, { childId: childB, unitId, date, today, kind: 'arrive' })
      assert.ok(r.ok)
      const u = await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today: '2031-03-13' })
      assert.equal(!u.ok && u.status, 400)
      const a = await adjustCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', time: '14:35', today: '2031-03-13' })
      assert.equal(!a.ok && a.status, 400)
      assert.ok((await undoCheck(admin, staff, { checkId: r.ok ? r.check!.id : '', today })).ok)
    })
  } finally {
    // 管理の担当の印を元に戻す
    for (const r of (flagRows ?? []) as { id: string; can_manage_liff_checks: boolean }[]) {
      await admin.from('staff_members').update({ can_manage_liff_checks: r.can_manage_liff_checks }).eq('id', r.id)
    }
    // 作ったものを消す
    for (const id of created.children) {
      await admin.from('liff_attendance_checks').delete().eq('child_id', id)
      await admin.from('daily_attendance').delete().eq('child_id', id)
      await admin.from('usage_reservations').delete().eq('child_id', id)
      await admin.from('transport_details').delete().eq('child_id', id)
      await admin.from('usage_plans').delete().eq('child_id', id)
    }
    if (created.schedules.length) await admin.from('transport_schedules').delete().in('id', created.schedules)
    for (const id of created.children) {
      const { error } = await admin.from('children').delete().eq('id', id)
      if (error) console.warn(`テストの子を消せませんでした（${id}）: ${error.message}`)
    }
  }
}

async function main() {
  await pureChecks()
  await dbChecks()
  console.log(`\n${passed} 件すべて通りました`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
