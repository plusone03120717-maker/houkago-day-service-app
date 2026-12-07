import { createClient } from '@/lib/supabase/server'
import { keepActive, loadRetired, transportIdsIn } from '@/lib/retired'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, CalendarDays } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ChildSchedulePlanner } from '@/components/children/child-schedule-planner'
import { ChildAttendanceCalendar, type AttendanceRecord, type ParentContact } from '@/components/children/child-attendance-calendar'
import { getStaffAccess } from '@/lib/require-admin'
import { canEditUsagePlans } from '@/lib/roles'
import { loadTransportPlaces } from '@/lib/parent-usage-contact'
import { ChildParentRequests, type ParentRequest } from '@/components/children/child-parent-requests'
import { explainDay, type DayExplain, type ExplainReservation } from '@/lib/day-explain'

// 保護者ポータル・LINE からの利用連絡（予約申請）の列。出席カレンダーと上の一覧の両方で使う
const PARENT_REQUEST_COLUMNS =
  'id, is_new, date, status, service_type, service_start_time, service_end_time, assigned_service_start_time, assigned_service_end_time, assigned_daytime_start_time, assigned_daytime_end_time, transport_type, pickup_location_type, pickup_address_id, dropoff_location_type, dropoff_address_id, note, reported_at, approval_status'

export default async function ChildSchedulePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ year?: string; month?: string }>
}) {
  const { id: childId } = await params
  const sp = await searchParams
  const now = new Date()
  const year = parseInt(sp.year ?? String(now.getFullYear()))
  const month = parseInt(sp.month ?? String(now.getMonth() + 1))
  const supabase = await createClient()

  // 利用スケジュールを編集できるのはシステム管理者と、
  // サービス管理者の役職を持つスタッフのみ（施設長・それ以外のスタッフは閲覧のみ）。
  // 役職は JWT ではなく users テーブルの値で判定する（施設長は JWT に載らず、user_metadata は本人が書き換えられるため）。
  const accessPromise = getStaffAccess()

  // 児童・ユニット一覧・利用計画・送迎設定は互いに独立しているため並列取得
  const [
    { data: childRaw },
    { data: unitsRaw },
    { data: plansRaw },
    { data: transportSettingRaw },
    { data: childUnitsRaw },
  ] = await Promise.all([
    supabase
      .from('children')
      .select('id, name, address, school_id, schools(id, name)')
      .eq('id', childId)
      .single(),
    // 全ユニット（施設内）
    supabase
      .from('units')
      .select('id, name, service_type')
      .order('name'),
    // 既存の利用計画
    supabase
      .from('usage_plans')
      .select('id, name, child_id, unit_id, day_of_week, start_date, end_date, is_active, pickup_time, dropoff_time, service_start_time, service_end_time, transport_type, pickup_location_type, dropoff_location_type, daytime_support, daytime_support_start_time, daytime_support_end_time, units(name)')
      .eq('child_id', childId)
      .order('start_date', { ascending: false }),
    // 既存の送迎設定（新規追加時のデフォルト用）
    supabase
      .from('child_transport_settings')
      .select('transport_type, pickup_location_type, dropoff_location_type')
      .eq('child_id', childId)
      .maybeSingle(),
    // 児童の所属ユニット（新規計画のユニット初期値用）
    supabase
      .from('children_units')
      .select('unit_id')
      .eq('child_id', childId),
  ])

  const access = await accessPromise
  const canEditPlans = access ? canEditUsagePlans(access.role, access.jobTitles) : false
  // 出席カレンダーの「この日の予定を削除」「キャンセルの解除」も、利用スケジュールを編集できる人だけ
  // （施設長・スタッフは止める。出席の記録は誰でもできる）
  const canCancelPlans = canEditPlans

  if (!childRaw) notFound()
  const child = childRaw as unknown as {
    id: string
    name: string
    address: string | null
    school_id: string | null
    schools: { id: string; name: string } | null
  }

  type UnitRow = { id: string; name: string; service_type: string }
  const units = (unitsRaw ?? []) as unknown as UnitRow[]

  type Plan = {
    id: string
    name: string | null
    child_id: string
    unit_id: string
    day_of_week: number[]
    start_date: string
    end_date: string | null
    is_active: boolean
    pickup_time: string | null
    dropoff_time: string | null
    service_start_time: string | null
    service_end_time: string | null
    transport_type: string
    pickup_location_type: string
    dropoff_location_type: string
    daytime_support: boolean
    daytime_support_start_time: string | null
    daytime_support_end_time: string | null
    units: { name: string } | null
  }
  const plans = (plansRaw ?? []) as unknown as Plan[]

  // 新しいスケジュールの初期値は、今の利用スケジュール（いちばん新しい計画）に合わせる。
  // 計画がまだない児童だけ、前に保存された送迎設定を使う（2026-11-14 送迎設定は表示だけにした）
  const defaultTransportType = plans[0]?.transport_type
    ?? (transportSettingRaw?.transport_type as string | null)
    ?? 'both'
  const defaultPickupLocationType = plans[0]?.pickup_location_type
    ?? (transportSettingRaw?.pickup_location_type as string | null)
    ?? 'home'
  const defaultDropoffLocationType = plans[0]?.dropoff_location_type
    ?? (transportSettingRaw?.dropoff_location_type as string | null)
    ?? 'home'

  // 曜日別設定・特定日上書き設定を並列取得
  const planIds = plans.map((p) => p.id)
  const [{ data: daySettingsRaw }, { data: dateOverridesRaw }] = planIds.length > 0
    ? await Promise.all([
        supabase
          .from('usage_plan_day_settings')
          .select('id, plan_id, day_of_week, transport_type, pickup_location_type, dropoff_location_type, pickup_time, dropoff_time, service_start_time, service_end_time')
          .in('plan_id', planIds),
        supabase
          .from('usage_plan_date_overrides')
          .select('id, plan_id, date, transport_type, pickup_location_type, dropoff_location_type, pickup_time, dropoff_time, service_start_time, service_end_time, is_cancelled')
          .in('plan_id', planIds)
          .order('date', { ascending: true }),
      ])
    : [{ data: [] }, { data: [] }]

  type DaySetting = {
    id: string
    plan_id: string
    day_of_week: number
    transport_type: string
    pickup_location_type: string
    dropoff_location_type: string
    pickup_time: string | null
    dropoff_time: string | null
    service_start_time: string | null
    service_end_time: string | null
  }
  const daySettings = (daySettingsRaw ?? []) as unknown as DaySetting[]


  type DateOverride = {
    id: string
    plan_id: string
    date: string
    transport_type: string
    pickup_location_type: string
    dropoff_location_type: string
    pickup_time: string | null
    dropoff_time: string | null
    service_start_time: string | null
    service_end_time: string | null
    is_cancelled: boolean
  }
  const dateOverrides = (dateOverridesRaw ?? []) as unknown as DateOverride[]

  // 当月の計画日を計算（利用スケジュールの曜日設定から展開）
  const startDate = `${year}-${String(month).padStart(2, '0')}-01`
  const endDate = `${year}-${String(month).padStart(2, '0')}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`
  const lastDayNum = new Date(year, month, 0).getDate()
  const plannedDates = new Set<string>()
  // 計画日ごとのユニットID・プランID・送迎時間（新規記録の初期値に使用）
  const plannedDateUnitId: Record<string, string> = {}
  const plannedDatePlanId: Record<string, string> = {}
  const plannedDatePickupTime: Record<string, string | null> = {}
  const plannedDateDropoffTime: Record<string, string | null> = {}
  const plannedDateServiceStartTime: Record<string, string | null> = {}
  const plannedDateServiceEndTime: Record<string, string | null> = {}
  for (const plan of plans) {
    if (!plan.is_active) continue
    const planStart = plan.start_date
    const planEnd = plan.end_date ?? '9999-12-31'
    for (let d = 1; d <= lastDayNum; d++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      if (dateStr < planStart || dateStr > planEnd) continue
      const dow = new Date(dateStr + 'T00:00:00').getDay()
      if ((plan.day_of_week ?? []).includes(dow)) {
        plannedDates.add(dateStr)
        if (!plannedDateUnitId[dateStr]) {
          plannedDateUnitId[dateStr] = plan.unit_id
          plannedDatePlanId[dateStr] = plan.id
          // 優先順位: 特定日上書き > 曜日別設定 > プランのデフォルト
          const dateOv = dateOverrides.find((o) => o.plan_id === plan.id && o.date === dateStr && !o.is_cancelled)
          const daySetting = !dateOv ? daySettings.find((ds) => ds.plan_id === plan.id && ds.day_of_week === dow) : null
          const eff = dateOv ?? daySetting
          plannedDatePickupTime[dateStr] = eff?.pickup_time ?? plan.pickup_time ?? null
          plannedDateDropoffTime[dateStr] = eff?.dropoff_time ?? plan.dropoff_time ?? null
          plannedDateServiceStartTime[dateStr] = eff?.service_start_time ?? plan.service_start_time ?? null
          plannedDateServiceEndTime[dateStr] = eff?.service_end_time ?? plan.service_end_time ?? null
        }
      }
    }
  }
  // 特定日オーバーライド: is_cancelled=trueなら除外、それ以外は追加
  for (const ov of dateOverrides) {
    if (ov.date >= startDate && ov.date <= endDate) {
      if (ov.is_cancelled) {
        plannedDates.delete(ov.date)
      } else {
        plannedDates.add(ov.date)
        if (!plannedDateUnitId[ov.date]) {
          const plan = plans.find((p) => p.id === ov.plan_id)
          if (plan) {
            plannedDateUnitId[ov.date] = plan.unit_id
            plannedDatePlanId[ov.date] = plan.id
            plannedDatePickupTime[ov.date] = ov.pickup_time ?? plan.pickup_time ?? null
            plannedDateDropoffTime[ov.date] = ov.dropoff_time ?? plan.dropoff_time ?? null
            plannedDateServiceStartTime[ov.date] = ov.service_start_time ?? plan.service_start_time ?? null
            plannedDateServiceEndTime[ov.date] = ov.service_end_time ?? plan.service_end_time ?? null
          }
        }
      }
    }
  }
  // キャンセル済み予定日（override で is_cancelled=true の日）を計算
  const cancelledPlanDates: Record<string, { planId: string; overrideId: string; unitId: string }> = {}
  for (const ov of dateOverrides) {
    if (!ov.is_cancelled) continue
    if (ov.date < startDate || ov.date > endDate) continue
    const plan = plans.find((p) => p.id === ov.plan_id)
    if (!plan || !plan.is_active) continue
    const dow = new Date(ov.date + 'T00:00:00').getDay()
    if (!(plan.day_of_week ?? []).includes(dow)) continue
    if (ov.date < plan.start_date || (plan.end_date && ov.date > plan.end_date)) continue
    cancelledPlanDates[ov.date] = { planId: ov.plan_id, overrideId: ov.id, unitId: plan.unit_id }
  }

  const [{ data: attendancesRaw }, { data: staffMembersRaw }, { data: vehiclesRaw }, { data: parentContactsRaw }, { data: openRequestsRaw }] = await Promise.all([
    supabase
      .from('daily_attendance')
      .select(`
        id, unit_id, date, status,
        check_in_time, check_out_time,
        pickup_departure_time, pickup_arrival_time,
        dropoff_departure_time, dropoff_arrival_time,
        service_start_time, service_end_time,
        daytime_support, daytime_support_start_time, daytime_support_end_time,
        daytime_pickup_departure_time, daytime_pickup_arrival_time,
        daytime_dropoff_departure_time, daytime_dropoff_arrival_time,
        daytime_pickup_driver_member_id, daytime_pickup_vehicle_id,
        daytime_dropoff_driver_member_id, daytime_dropoff_vehicle_id,
        daytime_morning_start_time, daytime_morning_end_time,
        units(name)
      `)
      .eq('child_id', childId)
      .gte('date', startDate)
      .lte('date', endDate)
      .order('date'),
    // staff_members に is_active の列はない（前はこれで読みこみが失敗し、ドライバーの一覧が空だった）。
    // 辞めた人は下で外す（2026-11-17）
    supabase
      .from('staff_members')
      .select('id, name')
      .order('name'),
    supabase
      .from('transport_vehicles')
      .select('id, name')
      .order('name'),
    // 保護者ポータルからの利用連絡（保護者の申告）
    supabase
      .from('parent_attendance_contacts')
      .select(PARENT_REQUEST_COLUMNS)
      .eq('child_id', childId)
      .gte('date', startDate)
      .lte('date', endDate)
      .order('date'),
    // まだ承認・確認していない予約申請は、表示中の月の外のものも上の一覧に出す
    // （来月分の申請に気づけるように）
    supabase
      .from('parent_attendance_contacts')
      .select(PARENT_REQUEST_COLUMNS)
      .eq('child_id', childId)
      .eq('is_new', true)
      .order('date'),
  ])
  const attendances = (attendancesRaw ?? []) as unknown as AttendanceRecord[]
  // 辞めた人・使わない車は、その月の初めより前に外れたものを外す。その月の記録に入っている人・車は残す
  const retired = await loadRetired(supabase)
  const usedTransport = transportIdsIn(attendances as unknown[])
  const staffMembers = keepActive((staffMembersRaw ?? []) as { id: string; name: string }[], retired.staff, startDate, usedTransport.drivers)
  const vehicles = keepActive((vehiclesRaw ?? []) as { id: string; name: string }[], retired.vehicles, startDate, usedTransport.vehicles)
  const parentContacts = (parentContactsRaw ?? []) as unknown as ParentContact[]
  // 上の「保護者からの予約申請」：承認待ち（どの月でも）＋表示中の月のもの。日付順
  const requestMap = new Map<string, ParentRequest>()
  for (const r of [
    ...((openRequestsRaw ?? []) as unknown as ParentRequest[]),
    ...((parentContactsRaw ?? []) as unknown as ParentRequest[]),
  ]) requestMap.set(r.id, r)
  const parentRequests = [...requestMap.values()].sort((a, b) =>
    a.date === b.date ? b.reported_at.localeCompare(a.reported_at) : a.date.localeCompare(b.date)
  )
  // 保護者が指定した行き先・帰り先を名前で出すための選択肢
  const transportPlaces = (await loadTransportPlaces(supabase, [childId]))[0]?.places ?? []

  // 日ごとの「この日はなぜこうなっているか」（どの予定が効いているか）。
  // 決め方は送迎管理・出席管理と同じ関数を使う（@/lib/day-explain）
  const { data: monthReservationsRaw } = await supabase
    .from('usage_reservations')
    .select('unit_id, date, status, child_id, transport_type, pickup_location_type, dropoff_location_type, pickup_address_id, dropoff_address_id, pickup_time, dropoff_time')
    .eq('child_id', childId)
    .gte('date', startDate)
    .lte('date', endDate)
  const monthReservations = (monthReservationsRaw ?? []) as unknown as ExplainReservation[]
  const attendanceByDate = new Map(attendances.map((a) => [a.date, a]))
  const dayExplain: Record<string, DayExplain> = {}
  for (let d = 1; d <= lastDayNum; d++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const explained = explainDay({
      date: dateStr,
      plans: plans.map((p) => ({ ...p, child_id: childId })),
      daySettings,
      overrides: dateOverrides,
      reservations: monthReservations,
      attendance: attendanceByDate.get(dateStr),
      places: transportPlaces,
    })
    if (explained) dayExplain[dateStr] = explained
  }

  return (
    <div className="space-y-5 max-w-2xl">
      <div className="flex items-center gap-3">
        <Link href={`/children/${childId}`} className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <CalendarDays className="h-6 w-6 text-indigo-500" />
            利用スケジュール
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">{child.name}</p>
        </div>
      </div>

      <ChildParentRequests requests={parentRequests} month={month} transportPlaces={transportPlaces} />

      <ChildSchedulePlanner
        childId={childId}
        childName={child.name}
        childAddress={child.address}
        schoolName={child.schools?.name ?? null}
        units={units}
        childUnitIds={((childUnitsRaw ?? []) as { unit_id: string }[]).map((cu) => cu.unit_id)}
        initialPlans={plans}
        initialDaySettings={daySettings}
        initialDateOverrides={dateOverrides.filter((o) => !o.is_cancelled)}
        defaultTransportType={defaultTransportType}
        defaultPickupLocationType={defaultPickupLocationType}
        defaultDropoffLocationType={defaultDropoffLocationType}
        canEdit={canEditPlans}
      />

      {/* 出席カレンダー */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-indigo-500" />
            出席カレンダー
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ChildAttendanceCalendar
            year={year}
            month={month}
            childId={childId}
            attendances={attendances}
            parentContacts={parentContacts}
            transportPlaces={transportPlaces}
            units={units.map((u) => ({ id: u.id, name: u.name }))}
            plannedDates={Array.from(plannedDates)}
            plannedDateUnitId={plannedDateUnitId}
            plannedDatePlanId={plannedDatePlanId}
            plannedDatePickupTime={plannedDatePickupTime}
            plannedDateDropoffTime={plannedDateDropoffTime}
            plannedDateServiceStartTime={plannedDateServiceStartTime}
            plannedDateServiceEndTime={plannedDateServiceEndTime}
            cancelledPlanDates={cancelledPlanDates}
            dayExplain={dayExplain}
            staffMembers={staffMembers}
            vehicles={vehicles}
            canCancelPlans={canCancelPlans}
            canAssignDrivers={access?.canEditOperations ?? false}
            canEditAttendance={access?.canEditOperations ?? false}
          />
        </CardContent>
      </Card>
    </div>
  )
}
