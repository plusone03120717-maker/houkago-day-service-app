import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { keepActive, loadRetired, transportIdsIn } from '@/lib/retired'
import { getTodayJST } from '@/lib/utils'
import { RecordsListBoard } from '@/components/records/records-list-board'
import { RecordsDayLayout } from '@/components/records/records-day-layout'
import { getStaffAccess } from '@/lib/require-admin'
import { needsDailyRecord } from '@/lib/unit-course'
import {
  comparePlanPriority,
  resolveScheduleDefaults,
  type OverrideRow,
  type PlanRow,
  type ReservationRow,
} from '@/lib/schedule-defaults'

type AttendedChild = {
  id: string
  child_id: string
  unit_id: string
  status: string
  basic_service: boolean
  service_start_time: string | null
  service_end_time: string | null
  check_in_time: string | null
  check_out_time: string | null
  daytime_support: boolean
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  pickup_departure_time: string | null
  pickup_arrival_time: string | null
  pickup_driver_member_id: string | null
  pickup_vehicle_id: string | null
  dropoff_departure_time: string | null
  dropoff_arrival_time: string | null
  dropoff_driver_member_id: string | null
  dropoff_vehicle_id: string | null
  daytime_pickup_departure_time: string | null
  daytime_pickup_arrival_time: string | null
  daytime_pickup_driver_member_id: string | null
  daytime_pickup_vehicle_id: string | null
  daytime_dropoff_departure_time: string | null
  daytime_dropoff_arrival_time: string | null
  daytime_dropoff_driver_member_id: string | null
  daytime_dropoff_vehicle_id: string | null
  children: { id: string; name: string; name_kana: string | null } | null
  units: { id: string; name: string } | null
}

type DailyRecord = {
  id: string
  attendance_id: string
  has_notable_flag: boolean
}

type PrevAttendanceRow = {
  child_id: string
  date: string
  basic_service: boolean
  service_start_time: string | null
  service_end_time: string | null
  check_in_time: string | null
  check_out_time: string | null
  daytime_support: boolean
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  pickup_departure_time: string | null
  pickup_arrival_time: string | null
  pickup_driver_member_id: string | null
  pickup_vehicle_id: string | null
  dropoff_departure_time: string | null
  dropoff_arrival_time: string | null
  dropoff_driver_member_id: string | null
  dropoff_vehicle_id: string | null
  daytime_pickup_departure_time: string | null
  daytime_pickup_arrival_time: string | null
  daytime_pickup_driver_member_id: string | null
  daytime_pickup_vehicle_id: string | null
  daytime_dropoff_departure_time: string | null
  daytime_dropoff_arrival_time: string | null
  daytime_dropoff_driver_member_id: string | null
  daytime_dropoff_vehicle_id: string | null
}

type UsagePlanRow = {
  id: string
  child_id: string
  unit_id: string
  day_of_week: number[] | null
  start_date: string
  end_date: string | null
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  transport_type: string
  daytime_support: boolean
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
}

type DaySettingRow = {
  plan_id: string
  day_of_week: number
  transport_type: string | null
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
}

type DateOverrideRow = {
  plan_id: string
  date: string
  transport_type: string | null
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  is_cancelled: boolean
}

type ScheduleDefaults = {
  transportType: string
  pickupTime: string | null
  dropoffTime: string | null
  serviceStartTime: string | null
  serviceEndTime: string | null
  daytimeSupport: boolean
  daytimeSupportStartTime: string | null
  daytimeSupportEndTime: string | null
}

const TRANSPORT_COLUMNS = `
  basic_service,
  service_start_time, service_end_time, check_in_time, check_out_time,
  daytime_support, daytime_support_start_time, daytime_support_end_time,
  pickup_departure_time, pickup_arrival_time, pickup_driver_member_id, pickup_vehicle_id,
  dropoff_departure_time, dropoff_arrival_time, dropoff_driver_member_id, dropoff_vehicle_id,
  daytime_pickup_departure_time, daytime_pickup_arrival_time, daytime_pickup_driver_member_id, daytime_pickup_vehicle_id,
  daytime_dropoff_departure_time, daytime_dropoff_arrival_time, daytime_dropoff_driver_member_id, daytime_dropoff_vehicle_id
`

// 送迎・時間系の入力が一つでも入っている行か
function hasAnyTransportInput(r: PrevAttendanceRow): boolean {
  const t = (v: string | null) => !!v && v.slice(0, 5) !== '00:00'
  return (
    t(r.service_start_time) || t(r.pickup_departure_time) || t(r.pickup_arrival_time) ||
    t(r.dropoff_departure_time) || t(r.dropoff_arrival_time) ||
    !!r.pickup_driver_member_id || !!r.dropoff_driver_member_id ||
    r.daytime_support
  )
}

/**
 * その日に最初に開く子（まだ記録していない最初の子。全員済みなら先頭の子）。
 * 並び・数え方は1画面の左の一覧（records/[childId]）と同じ：出席した子だけ・名前順・
 * 英会話とプログラミングの子は外す・「済」は日常記録のある出席。
 */
async function findFirstChildToWrite(
  supabase: Awaited<ReturnType<typeof createClient>>,
  date: string,
): Promise<{ childId: string; unitId: string } | null> {
  const { data: rosterRaw } = await supabase
    .from('daily_attendance')
    .select('id, child_id, unit_id, children(name, name_kana), units(name)')
    .eq('date', date)
    .eq('status', 'attended')
  type Row = {
    id: string; child_id: string; unit_id: string
    children: { name: string; name_kana: string | null } | null
    units: { name: string } | null
  }
  const sortKey = (r: Row) => r.children?.name_kana ?? r.children?.name ?? '（名前なし）'
  const rows = ((rosterRaw ?? []) as unknown as Row[])
    .filter((r) => needsDailyRecord(r.units?.name))
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b), 'ja'))
  if (rows.length === 0) return null
  const { data: recorded } = await supabase
    .from('daily_records')
    .select('attendance_id')
    .eq('record_type', 'daily_record')
    .in('attendance_id', rows.map((r) => r.id))
  const recordedIds = new Set(((recorded ?? []) as { attendance_id: string }[]).map((r) => r.attendance_id))
  const first = rows.find((r) => !recordedIds.has(r.id)) ?? rows[0]
  return { childId: first.child_id, unitId: first.unit_id }
}

export default async function RecordsPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; view?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()

  const targetDate = params.date ?? getTodayJST()

  // 「日々の記録」を開いたら、はじめから1画面の入力（左に一覧・右に入力）を出す。
  // 前の一覧（出欠・送迎の入力つき）は ?view=list のときだけ出す（2026-11-17 依頼主）
  if (params.view !== 'list') {
    const entry = await findFirstChildToWrite(supabase, targetDate)
    if (entry) redirect(`/records/${entry.childId}?date=${targetDate}&unit=${entry.unitId}`)
    return (
      <RecordsDayLayout roster={[]} date={targetDate} current={{ childId: '', unitId: '' }} dirty={false}>
        <div className="rounded-lg border border-gray-200 bg-white px-4 py-10 text-center text-sm text-gray-600">
          <p>この日に出席した子はいません。</p>
          <p className="mt-1 text-xs text-gray-500">
            <Link href={`/attendance?date=${targetDate}`} className="text-indigo-600 hover:underline">出席管理</Link>
            で出席をつけると、ここに名前が出ます。
          </p>
        </div>
      </RecordsDayLayout>
    )
  }

  const [
    { data: attendedRaw },
    { data: staffMembersRaw },
    { data: vehiclesRaw },
    { data: facilityRaw },
  ] = await Promise.all([
    supabase
      .from('daily_attendance')
      .select(`
        id, child_id, unit_id, status, basic_service,
        service_start_time, service_end_time, check_in_time, check_out_time,
        daytime_support, daytime_support_start_time, daytime_support_end_time,
        daytime_morning_start_time, daytime_morning_end_time,
        pickup_departure_time, pickup_arrival_time, pickup_driver_member_id, pickup_vehicle_id,
        dropoff_departure_time, dropoff_arrival_time, dropoff_driver_member_id, dropoff_vehicle_id,
        daytime_pickup_departure_time, daytime_pickup_arrival_time, daytime_pickup_driver_member_id, daytime_pickup_vehicle_id,
        daytime_dropoff_departure_time, daytime_dropoff_arrival_time, daytime_dropoff_driver_member_id, daytime_dropoff_vehicle_id,
        children(id, name, name_kana), units(id, name)
      `)
      .eq('date', targetDate)
      .in('status', ['attended', 'absent'])
      .order('created_at'),
    supabase.from('staff_members').select('id, name').order('name'),
    supabase.from('transport_vehicles').select('id, name').order('name'),
    supabase.from('facilities').select('id').limit(1).single(),
  ])

  const attended = (attendedRaw ?? []) as unknown as AttendedChild[]
  // 辞めた人・使わない車は選ぶ欄から外す。その日の記録に入っている人・車は残す（2026-11-17）
  const retired = await loadRetired(supabase)
  const usedTransport = transportIdsIn(attended as unknown[])

  // 既存の記録とデフォルト終了時間は独立しているため並列取得
  const attendanceIds = attended.map((a) => a.id)
  const childIds = [...new Set(attended.map((a) => a.child_id))]

  // 前回コピー用: 過去45日以内の直近の出席データ
  const rangeStart = new Date(targetDate)
  rangeStart.setDate(rangeStart.getDate() - 45)
  const prevRangeStart = rangeStart.toISOString().slice(0, 10)

  const [{ data: recordsRaw }, { data: notifSettings }, { data: prevRaw }, { data: plansRaw }] = await Promise.all([
    attendanceIds.length > 0
      ? supabase
          .from('daily_records')
          .select('id, attendance_id, has_notable_flag')
          .in('attendance_id', attendanceIds)
      : Promise.resolve({ data: [] }),
    facilityRaw
      ? supabase
          .from('notification_settings')
          .select('default_service_end_time')
          .eq('facility_id', facilityRaw.id)
          .limit(1)
          .single()
      : Promise.resolve({ data: null }),
    childIds.length > 0
      ? supabase
          .from('daily_attendance')
          .select(`child_id, date, ${TRANSPORT_COLUMNS}`)
          .in('child_id', childIds)
          .eq('status', 'attended')
          .gte('date', prevRangeStart)
          .lt('date', targetDate)
          .order('date', { ascending: false })
      : Promise.resolve({ data: [] }),
    childIds.length > 0
      ? supabase
          .from('usage_plans')
          .select('id, child_id, unit_id, day_of_week, start_date, end_date, pickup_time, dropoff_time, service_start_time, service_end_time, transport_type, daytime_support, daytime_support_start_time, daytime_support_end_time')
          .in('child_id', childIds)
          .eq('is_active', true)
          .lte('start_date', targetDate)
          .or(`end_date.is.null,end_date.gte.${targetDate}`)
      : Promise.resolve({ data: [] }),
  ])
  const records = (recordsRaw ?? []) as unknown as DailyRecord[]
  const recordByAttendanceId = Object.fromEntries(records.map((r) => [r.attendance_id, r]))
  const defaultServiceEndTime = (notifSettings?.default_service_end_time as string | null)?.slice(0, 5) ?? '16:30'

  // ── 前回コピー用: 児童ごとに入力のある直近の行を採用（date降順で取得済み） ──
  const prevRows = (prevRaw ?? []) as unknown as PrevAttendanceRow[]
  const prevByChildId: Record<string, PrevAttendanceRow> = {}
  for (const row of prevRows) {
    if (!prevByChildId[row.child_id] && hasAnyTransportInput(row)) {
      prevByChildId[row.child_id] = row
    }
  }

  // ── スケジュール初期値: 特定日上書き > 曜日別設定 > プランのデフォルト ──
  const dow = new Date(targetDate).getDay()
  const allPlans = (plansRaw ?? []) as unknown as UsagePlanRow[]
  // 対象日の曜日を含むプラン（start=endの一回限りプランは日付フィルタ済みなので常に対象）。
  // 期間・曜日の重なる計画が2本ある児童でも、出席管理・送迎管理と同じ計画が
  // 選ばれるように並べておく（下の find が先頭から拾うため）。
  const plansForDate = allPlans
    .filter((p) => (p.day_of_week ?? []).includes(dow) || (!!p.end_date && p.start_date === p.end_date))
    .sort(comparePlanPriority)
  const planIds = plansForDate.map((p) => p.id)

  const [{ data: daySettingsRaw }, { data: overridesRaw }, { data: reservationsRaw }] = await Promise.all([
    planIds.length > 0
      ? supabase
          .from('usage_plan_day_settings')
          .select('plan_id, day_of_week, transport_type, pickup_time, dropoff_time, service_start_time, service_end_time')
          .in('plan_id', planIds)
          .eq('day_of_week', dow)
      : Promise.resolve({ data: [] }),
    planIds.length > 0
      ? supabase
          .from('usage_plan_date_overrides')
          .select('plan_id, date, transport_type, pickup_time, dropoff_time, service_start_time, service_end_time, is_cancelled')
          .in('plan_id', planIds)
          .eq('date', targetDate)
      : Promise.resolve({ data: [] }),
    // その日の予約（保護者の利用連絡で決まった区分・時刻）。出席管理・送迎管理と同じ優先順位にする
    supabase
      .from('usage_reservations')
      .select('child_id, unit_id, transport_type, pickup_time, dropoff_time')
      .eq('date', targetDate)
      .in('status', ['confirmed', 'reserved']),
  ])

  const daySettings = (daySettingsRaw ?? []) as unknown as DaySettingRow[]
  const overrides = (overridesRaw ?? []) as unknown as DateOverrideRow[]
  const reservations = (reservationsRaw ?? []) as unknown as (ReservationRow & { unit_id: string })[]

  // 優先順位は送迎管理・出席管理と同じ関数で決める（@/lib/schedule-defaults）：
  // 予約（保護者の利用連絡） > 特定日の変更 > 曜日別設定 > 計画。キャンセルの印も見分ける
  const resolveDefaults = (plan: UsagePlanRow): ScheduleDefaults | undefined => {
    const reservation = reservations.find((r) => r.child_id === plan.child_id && r.unit_id === plan.unit_id)
    return resolveScheduleDefaults(
      [plan as unknown as PlanRow],
      daySettings.filter((d) => d.plan_id === plan.id) as unknown as OverrideRow[],
      overrides.filter((o) => o.plan_id === plan.id) as unknown as OverrideRow[],
      reservation ? [reservation] : []
    )[plan.child_id]
  }

  // 出席行ごとにプランを解決（ユニット一致を優先）
  const scheduleDefaultsByAttendanceId: Record<string, ScheduleDefaults> = {}
  for (const a of attended) {
    const plan =
      plansForDate.find((p) => p.child_id === a.child_id && p.unit_id === a.unit_id) ??
      plansForDate.find((p) => p.child_id === a.child_id)
    const defaults = plan ? resolveDefaults(plan) : undefined
    if (defaults) scheduleDefaultsByAttendanceId[a.id] = defaults
  }

  // ユニット（放デイ・児発など）で分けず、全員を1つの一覧にして名前順に並べる
  const byUnit: Record<string, { unitName: string; items: AttendedChild[] }> = {
    all: {
      unitName: '',
      items: [...attended].sort((a, b) =>
        (a.children?.name_kana ?? a.children?.name ?? '').localeCompare(b.children?.name_kana ?? b.children?.name ?? '', 'ja'),
      ),
    },
  }

  // 前後日
  const d = new Date(targetDate)
  const prevDate = new Date(d)
  prevDate.setDate(d.getDate() - 1)
  const nextDate = new Date(d)
  nextDate.setDate(d.getDate() + 1)

  // 日常記録のある出席の数で数える（特記の行や、二重に保存された行を数えない）
  // 英会話・プログラミングの子は日々の記録を書かないので、記録済の数（分母・分子とも）に入れない
  const attendedIds = new Set(
    attended.filter((a) => a.status === 'attended' && needsDailyRecord(a.units?.name)).map((a) => a.id)
  )
  const writtenCount = new Set(
    records.filter((r) => !r.has_notable_flag && attendedIds.has(r.attendance_id)).map((r) => r.attendance_id)
  ).size
  const totalCount = attendedIds.size

  return (
    <RecordsListBoard
      targetDate={targetDate}
      prevDate={prevDate.toISOString().slice(0, 10)}
      nextDate={nextDate.toISOString().slice(0, 10)}
      byUnit={byUnit}
      staffMembers={keepActive((staffMembersRaw ?? []) as { id: string; name: string }[], retired.staff, targetDate, usedTransport.drivers)}
      vehicles={keepActive((vehiclesRaw ?? []) as { id: string; name: string }[], retired.vehicles, targetDate, usedTransport.vehicles)}
      recordByAttendanceId={recordByAttendanceId}
      writtenCount={writtenCount}
      totalCount={totalCount}
      defaultServiceEndTime={defaultServiceEndTime}
      prevByChildId={prevByChildId}
      scheduleDefaultsByAttendanceId={scheduleDefaultsByAttendanceId}
      canAssignDrivers={(await getStaffAccess())?.canEditOperations ?? false}
    />
  )
}
