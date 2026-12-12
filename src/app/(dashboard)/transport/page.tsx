export const dynamic = 'force-dynamic'

import { createClient } from '@/lib/supabase/server'
import { keepActive, loadRetired } from '@/lib/retired'
import { getTodayJST } from '@/lib/utils'
import { TransportManageBoard } from '@/components/transport/transport-board'
import type { UnitChild } from '@/components/transport/transport-board'
import { autoCreateTransportSchedules } from '@/app/actions/transport'
import { getStaffAccess } from '@/lib/require-admin'
import { canEditTransport } from '@/lib/roles'
import {
  resolveScheduleDefaults,
  type OverrideRow as ScheduleOverrideRow,
  type PlanRow as SchedulePlanRow,
  type ReservationRow as ScheduleReservationRow,
  type ScheduleDefaults,
} from '@/lib/schedule-defaults'
import {
  buildTransportRows,
  TRANSPORT_ATTENDANCE_SELECT,
  TRANSPORT_SCHEDULE_SELECT,
  type RawTransportSchedule,
  type TransportAttendanceRow,
  type TransportReservationRow,
} from '@/lib/transport-rows'
import { ALL_UNITS, unitChildKey } from '@/lib/attendance-board-data'
import { expectedChildIdsFromData, splitByExpected } from '@/lib/transport-expected'
import { fetchCachedDriverRanking } from '@/lib/driver-ranking-cache'

type Unit = { id: string; name: string; service_type: string }
type Vehicle = { id: string; name: string; capacity: number }
type Driver = { id: string; name: string }

type PlanQueryRow = SchedulePlanRow & {
  unit_id: string
  start_date: string
  end_date: string | null
  day_of_week: number[] | null
  pickup_location_type: string | null
  dropoff_location_type: string | null
  children: unknown
}

type ReservationQueryRow = TransportReservationRow & {
  status: string
  requested_by: string | null
  transport_type: string | null
  children: unknown
}

type AttendanceQueryRow = TransportAttendanceRow & {
  pickup_type: string | null
  children: unknown
}

type ScheduleQueryRow = RawTransportSchedule & {
  departure_time: string | null
}

type DaySettingQueryRow = ScheduleOverrideRow & {
  day_of_week: number
  pickup_location_type: string | null
  dropoff_location_type: string | null
}

type DateOverrideQueryRow = ScheduleOverrideRow & {
  date: string
  pickup_location_type: string | null
  dropoff_location_type: string | null
  is_cancelled: boolean
}

export default async function TransportPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; unit?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const today = params.date ?? getTodayJST()
  const todayDow = new Date(today).getDay()

  // ユニット選択やスケジュール生成に依存しないマスタ・権限・キャッシュ済み傾向は
  // 冒頭で一斉に並列起動する（以前は loadRetired が末尾で直列待ちになっていた）
  const vehiclesPromise = supabase.from('transport_vehicles').select('id, name, capacity').order('name').then((r) => r)
  const driversPromise = supabase.from('staff_members').select('id, name').order('name').then((r) => r)
  const retiredPromise = loadRetired(supabase)
  // ドライバーの選択肢を「よく入る順」に並べるための過去の傾向（日付単位キャッシュ）
  const driverRankingPromise = fetchCachedDriverRanking(supabase, today)
  // 送迎を編集できるのはシステム管理者だけ。施設長・スタッフは閲覧のみ（役職は users テーブルの値で判定）
  const accessPromise = getStaffAccess()

  const { data: unitsRaw } = await supabase
    .from('units')
    .select('id, name, service_type')
    .order('name')
  const units = (unitsRaw ?? []) as Unit[]

  // ユニット未指定は「すべて」。まず全ユニットの送迎をまとめて見せ、
  // そこからユニットボタンで絞り込む。
  const showAllUnits = !params.unit || params.unit === ALL_UNITS
  const selectedUnitId = showAllUnits ? ALL_UNITS : params.unit ?? ''
  const targetUnitIds = showAllUnits
    ? units.map((u) => u.id)
    : units.filter((u) => u.id === selectedUnitId).map((u) => u.id)

  const hasTargets = targetUnitIds.length > 0

  // 対象ユニットの計画・予約・出席・既存スケジュールを「全ユニットまとめて1回ずつ」取得する。
  // 以前は autoCreate・予定値解決・出席顔ぶれ取得・本体表示の4か所で同じテーブルを
  // ユニットごとに3〜4重に読んでいた。ここで1回だけ読み、すべてメモリ上で共有する。
  const [
    { data: plansRaw, error: plansError },
    { data: reservationsAllRaw, error: reservationsError },
    { data: attendanceRaw, error: attendanceError },
    { data: initialSchedulesRaw, error: initialSchedulesError },
  ] = hasTargets
    ? await Promise.all([
        supabase
          .from('usage_plans')
          .select(
            'id, child_id, unit_id, start_date, end_date, day_of_week, ' +
            'transport_type, pickup_location_type, dropoff_location_type, ' +
            'pickup_time, dropoff_time, service_start_time, service_end_time, ' +
            'daytime_support, daytime_support_start_time, daytime_support_end_time, ' +
            'children(id, name, name_kana, postal_code, address, school_id, schools(id, name, latitude, longitude))'
          )
          .in('unit_id', targetUnitIds)
          .eq('is_active', true),
        supabase
          .from('usage_reservations')
          .select(
            'child_id, unit_id, status, requested_by, transport_type, ' +
            'pickup_time, dropoff_time, pickup_location_type, dropoff_location_type, ' +
            'pickup_address_id, dropoff_address_id, ' +
            'children(id, name, postal_code, address, school_id, schools(id, name, latitude, longitude))'
          )
          .in('unit_id', targetUnitIds)
          .eq('date', today)
          .in('status', ['confirmed', 'reserved', 'cancel_waiting']),
        supabase
          .from('daily_attendance')
          .select(
            `${TRANSPORT_ATTENDANCE_SELECT}, pickup_type, ` +
            'children(id, name, postal_code, address, school_id, schools(id, name, latitude, longitude))'
          )
          .in('unit_id', targetUnitIds)
          .eq('date', today),
        supabase
          .from('transport_schedules')
          .select(`departure_time, ${TRANSPORT_SCHEDULE_SELECT}`)
          .in('unit_id', targetUnitIds)
          .eq('date', today),
      ])
    : [
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
      ]

  const allPlans = (plansRaw ?? []) as unknown as PlanQueryRow[]
  const allReservations = (reservationsAllRaw ?? []) as unknown as ReservationQueryRow[]
  const confirmedOrReservedReservations = allReservations.filter(
    (r) => r.status === 'confirmed' || r.status === 'reserved',
  )
  const allAttendances = (attendanceRaw ?? []) as unknown as AttendanceQueryRow[]
  const initialSchedules = (initialSchedulesRaw ?? []) as unknown as ScheduleQueryRow[]

  // 当日（期間・曜日が一致する）利用計画を抽出し、曜日別設定・特定日上書きをまとめて1回で取得
  const todayPlans = allPlans.filter((p) => {
    if (p.start_date > today) return false
    if (p.end_date !== null && p.end_date < today) return false
    return (p.day_of_week ?? []).includes(todayDow)
  })
  const todayPlanIds = todayPlans.map((p) => p.id)

  const [
    { data: daySettingsRaw, error: daySettingsError },
    { data: dateOverridesRaw, error: dateOverridesError },
  ] = todayPlanIds.length > 0
    ? await Promise.all([
        supabase
          .from('usage_plan_day_settings')
          .select(
            'plan_id, day_of_week, transport_type, pickup_location_type, dropoff_location_type, ' +
            'pickup_time, dropoff_time, service_start_time, service_end_time'
          )
          .in('plan_id', todayPlanIds)
          .eq('day_of_week', todayDow),
        supabase
          .from('usage_plan_date_overrides')
          .select(
            'plan_id, date, transport_type, pickup_location_type, dropoff_location_type, ' +
            'pickup_time, dropoff_time, service_start_time, service_end_time, is_cancelled'
          )
          .in('plan_id', todayPlanIds)
          .eq('date', today),
      ])
    : [
        { data: [], error: null },
        { data: [], error: null },
      ]

  const daySettings = (daySettingsRaw ?? []) as unknown as DaySettingQueryRow[]
  const dateOverrides = (dateOverridesRaw ?? []) as unknown as DateOverrideQueryRow[]

  // ユニットごとに振り分け、未登録児童があれば補完する（既取得データを渡して重複読込をゼロに）
  const daySettingsByPlanId = new Map<string, DaySettingQueryRow[]>()
  for (const ds of daySettings) {
    const arr = daySettingsByPlanId.get(ds.plan_id) ?? []
    arr.push(ds)
    daySettingsByPlanId.set(ds.plan_id, arr)
  }
  const overridesByPlanId = new Map<string, DateOverrideQueryRow[]>()
  for (const ov of dateOverrides) {
    const arr = overridesByPlanId.get(ov.plan_id) ?? []
    arr.push(ov)
    overridesByPlanId.set(ov.plan_id, arr)
  }

  const scheduleDefaults: Record<string, ScheduleDefaults> = {}
  const autoCreateResults = await Promise.all(
    targetUnitIds.map((unitId) => {
      const unitTodayPlans = todayPlans.filter((p) => p.unit_id === unitId)
      const unitDaySettings = unitTodayPlans.flatMap((p) => daySettingsByPlanId.get(p.id) ?? [])
      const unitDateOverrides = unitTodayPlans.flatMap((p) => overridesByPlanId.get(p.id) ?? [])
      const unitReservations = confirmedOrReservedReservations.filter((r) => r.unit_id === unitId)
      const unitPresentAttendances = allAttendances.filter(
        (a) => a.unit_id === unitId && a.status !== 'absent',
      )
      const unitExistingSchedules = initialSchedules.filter((s) => s.unit_id === unitId)

      // 予定値も取得済みの行からメモリ上でそのまま解決する（ユニットごとの DB 往復を削減）
      const resolved = resolveScheduleDefaults(
        unitTodayPlans,
        unitDaySettings,
        unitDateOverrides,
        unitReservations as unknown as ScheduleReservationRow[],
      )
      for (const [childId, v] of Object.entries(resolved)) {
        scheduleDefaults[unitChildKey(unitId, childId)] = v
      }

      return autoCreateTransportSchedules(unitId, today, {
        plans: unitTodayPlans,
        reservations: unitReservations,
        attendances: unitPresentAttendances,
        existingSchedules: unitExistingSchedules,
        daySettings: unitDaySettings,
        dateOverrides: unitDateOverrides,
      })
    }),
  )

  // 実際に新規追加が発生したユニットだけ transport_schedules を再取得する。
  // すでに全員配置済みの日（大半の表示）では再取得せず、そのまま初回取得結果を使う。
  const mutatedUnitIds = targetUnitIds.filter((_, i) => autoCreateResults[i])
  let schedules: RawTransportSchedule[] = initialSchedules
  let schedulesError = initialSchedulesError
  if (mutatedUnitIds.length > 0) {
    const { data: refetchedRaw, error: refetchedError } = await supabase
      .from('transport_schedules')
      .select(TRANSPORT_SCHEDULE_SELECT)
      .in('unit_id', mutatedUnitIds)
      .eq('date', today)
    if (refetchedError) {
      schedulesError = refetchedError
    } else {
      const mutatedSet = new Set(mutatedUnitIds)
      schedules = [
        ...initialSchedules.filter((s) => !mutatedSet.has(s.unit_id)),
        ...((refetchedRaw ?? []) as unknown as RawTransportSchedule[]),
      ]
    }
  }

  // その日に来る子（出席管理と同じ顔ぶれ）。既取得データからメモリ上で算出する。
  // 関連テーブルの取得に失敗したときは null にして、分けずに今までどおり全部を出す。
  const expectedFailed = Boolean(plansError || reservationsError || attendanceError || daySettingsError || dateOverridesError)
  const expected = hasTargets && !expectedFailed
    ? expectedChildIdsFromData({
        todayPlans,
        overrides: dateOverrides,
        reservations: allReservations,
        attendances: allAttendances,
      })
    : null

  const [
    { data: vehiclesRaw },
    { data: driversRaw },
    retired,
    driverRanking,
    access,
  ] = await Promise.all([
    vehiclesPromise,
    driversPromise,
    retiredPromise,
    driverRankingPromise,
    accessPromise,
  ])

  // 取得に失敗したときは「0件」として黙って空表示にせず、原因をそのまま画面に出す。
  // 未適用のマイグレーションで列が無い、といった不具合が「予定なし」に化けるのを防ぐ。
  const loadError = schedulesError?.message ?? attendanceError?.message ?? null
  if (loadError) {
    console.error('[transport] 送迎一覧の取得に失敗しました', schedulesError ?? attendanceError)
  }

  const vehiclesAll = (vehiclesRaw ?? []) as Vehicle[]
  const driversAll = (driversRaw ?? []) as Driver[]
  const unitNameById = new Map(units.map((u) => [u.id, u.name]))

  const { rows: builtRows, scheduleIdsByUnit } = buildTransportRows({
    unitIds: targetUnitIds,
    unitNameById,
    schedules,
    attendance: allAttendances,
    reservations: confirmedOrReservedReservations,
    scheduleDefaults,
    driverScoresFor: (childId, slot) => driverRanking.scoresFor(childId, slot),
  })
  // その日に来ない子の行は便の一覧・人数に入れず、下にまとめて見せる
  const { coming: orderedRows, notComing: notComingRows } = splitByExpected(builtRows, expected)

  // 辞めた人・使わない車は外す。この日の便に入っている人・車は名前が消えないように残す（2026-11-17）
  const drivers = keepActive(driversAll, retired.staff, today, orderedRows.map((r) => r.driverMemberId))
  const vehicles = keepActive(vehiclesAll, retired.vehicles, today, orderedRows.map((r) => r.vehicleId))

  // ユニット×児童で重複除去（どのユニットの子かも持たせる）
  const allChildrenMap = new Map<string, UnitChild>()
  for (const row of allPlans) {
    const key = unitChildKey(row.unit_id, row.child_id)
    if (row.child_id && row.children && !allChildrenMap.has(key)) {
      allChildrenMap.set(key, {
        ...(row.children as unknown as UnitChild),
        unitId: row.unit_id,
        unitName: unitNameById.get(row.unit_id) ?? '',
      })
    }
  }
  const allChildren = [...allChildrenMap.values()].sort(
    (a, b) =>
      a.unitName.localeCompare(b.unitName, 'ja') ||
      (a.name_kana ?? a.name).localeCompare(b.name_kana ?? b.name, 'ja')
  )

  const canEdit = access ? canEditTransport(access.role, access.jobTitles) : false

  return (
    <TransportManageBoard
      date={today}
      units={units}
      selectedUnitId={selectedUnitId}
      rows={orderedRows}
      notComingRows={notComingRows}
      scheduleIdsByUnit={scheduleIdsByUnit}
      vehicles={vehicles}
      drivers={drivers}
      regularDriverIds={driverRanking.regularDriverIds}
      allChildren={allChildren}
      loadError={loadError}
      canEdit={canEdit}
    />
  )
}
