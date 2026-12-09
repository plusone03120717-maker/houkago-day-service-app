import type { SupabaseClient } from '@supabase/supabase-js'
import {
  resolveScheduleDefaults,
  type OverrideRow as ScheduleOverrideRow,
  type PlanRow as SchedulePlanRow,
  type ReservationRow as ScheduleReservationRow,
  type ScheduleDefaults,
} from '@/lib/schedule-defaults'
import { unitChildKey, loadAttendanceBoardData } from '@/lib/attendance-board-data'
import { unitCourseOf, type UnitCourse } from '@/lib/unit-course'
import { buildNoTransport, type LiffNoTransportChild } from '@/lib/liff-no-transport'
import { expectedChildIds, splitByExpected } from '@/lib/transport-expected'
import {
  buildTransportRows,
  TRANSPORT_ATTENDANCE_SELECT,
  TRANSPORT_SCHEDULE_SELECT,
  type RawTransportSchedule,
  type TransportAttendanceRow,
  type TransportReservationRow,
} from '@/lib/transport-rows'
import { getTodayJST } from '@/lib/utils'
import {
  CHECK_SELECT,
  checkProgress,
  isCheckConsistent,
  neededKinds,
  newestCheck,
  nowJstHHMM,
  plannedTimeOf,
  toCheckView,
  type CheckAttendance,
  type CheckRow,
  type CheckView,
} from '@/lib/liff-check-rules'

/**
 * スタッフ LINE の「全体」タブの中身。その日の送迎管理（全ユニットまとめて）を便ごとにまとめ、
 * その日に来るのに便に入っていない子（送迎なし）も一緒に返す。
 * 管理画面の送迎管理と同じ組み立て（@/lib/transport-rows）を使う。
 * 管理画面のように利用計画から送迎の行を補完する書き込みはしない。
 * 子どもごとの「乗った・送った・来た・帰った」のチェック（liff_attendance_checks・2026-12-09）も一緒に返す。
 */

export type { LiffNoTransportChild }

export type LiffTripChild = {
  childId: string
  unitId: string
  direction: 'pickup' | 'dropoff'
  name: string
  /** 絞りこみの区分（デイ・英語・パソコン） */
  course: UnitCourse
  time: string | null
  location: string | null
  isDaytime: boolean
  isAbsent: boolean
  /** その向きのチェック（乗った／送った）。押されていなければ null */
  check: CheckView | null
  /** LINE で欠席にしたときのチェック（取り消し用） */
  absentCheck: CheckView | null
}

/** 送迎なしの子のチェック */
export type LiffNoTransportEntry = LiffNoTransportChild & {
  arrive: CheckView | null
  leave: CheckView | null
  absentCheck: CheckView | null
  /** LINE で「保護者の送り迎え」に変えたとき（取り消し用） */
  toParentPickup: CheckView | null
  toParentDropoff: CheckView | null
  /** 便で来た子（行きは便）で、「乗った」が押してあるか（「帰った」を押せるか） */
  arrivedByTrip: boolean
}

export type LiffTransportData = {
  trips: LiffTransportTrip[]
  noTransport: LiffNoTransportEntry[]
  /** チェックが欠けている子の数（欠席を除く。今日と過去の日だけ意味がある） */
  uncheckedCount: number
  /** 画面を開いている人が管理の担当か（staff_members.can_manage_liff_checks） */
  canManage: boolean
}

export type LiffTransportTrip = {
  key: string
  direction: 'pickup' | 'dropoff'
  /** 便の中で一番早い送迎時間 */
  time: string | null
  /** 便の全員の時刻がその日の記録として確定しているか（false は予定値） */
  isConfirmed: boolean
  driverNames: string[]
  vehicleNames: string[]
  /** 自分がドライバーに入っている便か */
  isMine: boolean
  children: LiffTripChild[]
}

export async function loadLiffTransport(
  adminClient: SupabaseClient,
  staffMemberId: string,
  date: string,
  /** 確かめのスクリプト用。ふだんは今の日本時間 */
  clock: { today?: string; nowHHMM?: string } = {},
): Promise<LiffTransportData> {
  const { data: unitsRaw } = await adminClient.from('units').select('id, name').order('name')
  const units = (unitsRaw ?? []) as { id: string; name: string }[]
  const unitIds = units.map((u) => u.id)
  if (unitIds.length === 0) return { trips: [], noTransport: [], uncheckedCount: 0, canManage: false }

  // loadAttendanceBoardData はサーバー用クライアントの型で書かれているが、使うのは select と rpc だけ
  const boardClient = adminClient as unknown as Parameters<typeof loadAttendanceBoardData>[0]
  const courseByUnit = new Map(units.map((u) => [u.id, unitCourseOf(u.name)]))

  const [
    { data: schedulesRaw, error: schedulesError },
    { data: attendanceRaw, error: attendanceError },
    { data: reservationsRaw },
    { data: vehiclesRaw },
    { data: staffRaw },
    { data: checksRaw },
    boardDataList,
  ] = await Promise.all([
    adminClient.from('transport_schedules').select(TRANSPORT_SCHEDULE_SELECT).in('unit_id', unitIds).eq('date', date),
    adminClient.from('daily_attendance').select(TRANSPORT_ATTENDANCE_SELECT).in('unit_id', unitIds).eq('date', date),
    adminClient
      .from('usage_reservations')
      .select('child_id, unit_id, pickup_time, dropoff_time')
      .in('unit_id', unitIds)
      .eq('date', date)
      .in('status', ['confirmed', 'reserved']),
    adminClient.from('transport_vehicles').select('id, name'),
    adminClient.from('staff_members').select('id, name, can_manage_liff_checks'),
    adminClient.from('liff_attendance_checks').select(CHECK_SELECT).in('unit_id', unitIds).eq('date', date).is('undone_at', null),
    // その日に来る児童（出席管理と同じ顔ぶれ）と計画・曜日別設定・特定日上書きを一括取得。
    // scheduleDefaults もこの結果から組み立てることで、ユニットごとの重複クエリを省く。
    Promise.all(unitIds.map((id) => loadAttendanceBoardData(boardClient, id, date))),
  ])

  if (schedulesError || attendanceError) {
    throw new Error(`送迎の取得に失敗しました: ${(schedulesError ?? attendanceError)?.message}`)
  }

  const todayDow = new Date(date).getDay()
  type BoardPlan = SchedulePlanRow & {
    start_date: string
    end_date: string | null
    day_of_week: number[] | null
  }
  type BoardReservation = ScheduleReservationRow & { status?: string }
  const scheduleDefaults: Record<string, ScheduleDefaults> = {}
  boardDataList.forEach((boardData, i) => {
    const unitId = unitIds[i]
    const todayPlans = (boardData.plans as unknown as BoardPlan[]).filter((p) => {
      if (p.start_date > date) return false
      if (p.end_date !== null && p.end_date < date) return false
      return (p.day_of_week ?? []).includes(todayDow)
    })
    const activeReservations = (boardData.reservations as unknown as BoardReservation[]).filter(
      (r) => r.status === 'confirmed' || r.status === 'reserved',
    )
    const defaults = resolveScheduleDefaults(
      todayPlans,
      boardData.daySettings as unknown as ScheduleOverrideRow[],
      boardData.overrides as unknown as ScheduleOverrideRow[],
      activeReservations,
    )
    for (const [childId, v] of Object.entries(defaults)) {
      scheduleDefaults[unitChildKey(unitId, childId)] = v
    }
  })

  const { rows: allRows } = buildTransportRows({
    unitIds,
    unitNameById: new Map(units.map((u) => [u.id, u.name])),
    schedules: (schedulesRaw ?? []) as unknown as RawTransportSchedule[],
    attendance: (attendanceRaw ?? []) as unknown as TransportAttendanceRow[],
    reservations: (reservationsRaw ?? []) as unknown as TransportReservationRow[],
    scheduleDefaults,
  })
  // その日に来ない子（出席管理に出ない子）の送迎の行は出さない。前もって作った行が、
  // いつもの予定から曜日が外れたあとも残り、「時間未定」で出ていた（2026-11-19）
  const { coming: rows } = splitByExpected(allRows, expectedChildIds(unitIds, boardDataList, date))

  const vehicleName = new Map(((vehiclesRaw ?? []) as { id: string; name: string }[]).map((v) => [v.id, v.name]))
  const staffName = new Map(((staffRaw ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]))

  const attendanceByKey = new Map(
    ((attendanceRaw ?? []) as unknown as (TransportAttendanceRow & CheckAttendance)[]).map((a) => [
      unitChildKey(a.unit_id, a.child_id),
      a,
    ]),
  )
  // 便に入っている向き。`${unitId}|${childId}` → pickup / dropoff
  const tripDirs = new Map<string, Set<string>>()
  for (const r of rows) {
    const key = unitChildKey(r.unitId, r.childId)
    const set = tripDirs.get(key) ?? new Set<string>()
    set.add(r.direction)
    tripDirs.set(key, set)
  }

  // 有効なチェック（取り消されていないもの）。今の記録と食い違う古いチェックは有効として扱わない
  // （次に押したときにサーバーが閉じる）。取り消せるのは子ごとにいちばん新しいものだけ
  const checkRowsByKey = new Map<string, CheckRow[]>()
  for (const c of (checksRaw ?? []) as unknown as CheckRow[]) {
    const key = unitChildKey(c.unit_id, c.child_id)
    if (!isCheckConsistent(c.kind, attendanceByKey.get(key), tripDirs.get(key) ?? new Set())) continue
    checkRowsByKey.set(key, [...(checkRowsByKey.get(key) ?? []), c])
  }
  const checksByKey = new Map<string, Map<string, CheckView>>()
  for (const [key, list] of checkRowsByKey) {
    const newestId = newestCheck(list)?.id
    const m = new Map<string, CheckView>()
    for (const c of list) m.set(c.kind, toCheckView(
        c,
        (c.staff_member_id ? staffName.get(c.staff_member_id) : null) ?? null,
        c.id === newestId,
        c.staff_member_id === staffMemberId,
      ))
    checksByKey.set(key, m)
  }
  const checkOf = (unitId: string, childId: string, kind: string) =>
    checksByKey.get(unitChildKey(unitId, childId))?.get(kind) ?? null

  // 行は便ごとに連続して並んでいるので、隣り合う同じ便をまとめる
  const trips: LiffTransportTrip[] = []
  for (const r of rows) {
    let trip = trips[trips.length - 1]
    if (!trip || trip.key !== r.groupKey) {
      trip = {
        key: r.groupKey,
        direction: r.direction,
        time: null,
        isConfirmed: true,
        driverNames: [],
        vehicleNames: [],
        isMine: false,
        children: [],
      }
      trips.push(trip)
    }
    trip.children.push({
      childId: r.childId,
      unitId: r.unitId,
      direction: r.direction,
      check: checkOf(r.unitId, r.childId, r.direction),
      absentCheck: r.isAbsent ? checkOf(r.unitId, r.childId, 'absent') : null,
      name: r.name,
      course: courseByUnit.get(r.unitId) ?? 'day',
      time: r.time,
      location: r.location,
      isDaytime: r.isDaytimeSlot,
      isAbsent: r.isAbsent,
    })
    if (r.isAbsent) continue
    if (r.time && (!trip.time || r.time < trip.time)) trip.time = r.time
    if (!r.isConfirmed) trip.isConfirmed = false
    const driver = r.driverMemberId ? staffName.get(r.driverMemberId) : undefined
    if (driver && !trip.driverNames.includes(driver)) trip.driverNames.push(driver)
    const vehicle = r.vehicleId ? vehicleName.get(r.vehicleId) : undefined
    if (vehicle && !trip.vehicleNames.includes(vehicle)) trip.vehicleNames.push(vehicle)
    if (r.driverMemberId === staffMemberId) trip.isMine = true
  }

  const keepAbsent = new Set<string>()
  for (const [key, m] of checksByKey) if (m.has('absent')) keepAbsent.add(key)

  const noTransportBase = buildNoTransport({
    unitIds,
    courseByUnit,
    date,
    boardDataList,
    scheduleDefaults,
    rows,
    builtSlots: new Set(
      ((schedulesRaw ?? []) as unknown as RawTransportSchedule[]).map(
        (sc) => `${sc.unit_id}|${sc.direction === 'pickup' ? 'pickup' : 'dropoff'}`,
      ),
    ),
    keepAbsent,
  })
  const noTransport: LiffNoTransportEntry[] = noTransportBase.map((c) => ({
    ...c,
    arrive: checkOf(c.unitId, c.childId, 'arrive'),
    leave: checkOf(c.unitId, c.childId, 'leave'),
    absentCheck: c.isAbsent ? checkOf(c.unitId, c.childId, 'absent') : null,
    toParentPickup: checkOf(c.unitId, c.childId, 'to_parent_pickup'),
    toParentDropoff: checkOf(c.unitId, c.childId, 'to_parent_dropoff'),
    arrivedByTrip: !!checkOf(c.unitId, c.childId, 'pickup'),
  }))

  // 未チェックの数（パソコンの出席管理と同じ数え方・@/lib/liff-check-rules）。
  // 今日は、その押し方の予定の時刻を過ぎたものだけ数える
  const rsvByKey = new Map(
    ((reservationsRaw ?? []) as { child_id: string; unit_id: string; pickup_time: string | null; dropoff_time: string | null }[]).map(
      (r) => [unitChildKey(r.unit_id, r.child_id), r],
    ),
  )
  const today = clock.today ?? getTodayJST()
  const nowHHMM = clock.nowHHMM ?? nowJstHHMM()
  const expectedKeys = new Set<string>([...tripDirs.keys(), ...noTransport.map((c) => unitChildKey(c.unitId, c.childId))])
  let uncheckedCount = 0
  for (const key of expectedKeys) {
    const dirs = tripDirs.get(key) ?? new Set<string>()
    const att = attendanceByKey.get(key)
    const progress = checkProgress(
      neededKinds(dirs.has('pickup'), dirs.has('dropoff')),
      new Set(checksByKey.get(key)?.keys() ?? []),
      att,
      {
        date,
        today,
        nowHHMM,
        plannedTime: (kind) => plannedTimeOf(kind, att, scheduleDefaults[key], rsvByKey.get(key) ?? null),
      },
    )
    if (progress && progress.missing > 0) uncheckedCount++
  }

  const canManage = ((staffRaw ?? []) as { id: string; can_manage_liff_checks?: boolean | null }[]).some(
    (st) => st.id === staffMemberId && st.can_manage_liff_checks === true,
  )
  return { trips, noTransport, uncheckedCount, canManage }
}
