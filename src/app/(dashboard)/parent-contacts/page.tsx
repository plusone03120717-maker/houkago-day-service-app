import { getTodayJST } from '@/lib/utils'
import { createClient } from '@/lib/supabase/server'
import {
  ParentContactsBoard,
  type CurrentPlan,
  type EnglishUnitChoice,
} from '@/components/parent-contacts/parent-contacts-board'
import { defaultSwitchTime, loadHolidayChecker, switchTimeFor } from '@/lib/daytime-switch'
import {
  attendanceToAssignment,
  defaultAssignment,
  isPremadeFromPlan,
  ENGLISH_UNIT_NAME,
  type AttendanceAssignmentSource,
  type ServiceAssignment,
  type ServiceAssignmentType,
} from '@/lib/parent-contact-service'
import { loadTransportPlaces, loadFacilitySchedule } from '@/lib/parent-usage-contact'
import { resolveUnitIds, type AbsentHandling } from '@/lib/parent-contact-schedule'
import type { LocationType } from '@/lib/transport-place'
import { getStaffAccess } from '@/lib/require-admin'
import { fetchScheduleDefaults } from '@/lib/schedule-defaults'

export default async function ParentContactsPage() {
  const supabase = await createClient()

  // 未確認の連絡のみを日付順に取得する
  const { data: unconfirmedRaw } = await supabase
    .from('parent_attendance_contacts')
    .select(
      'id, child_id, date, status, service_type, service_start_time, service_end_time, assigned_service_start_time, assigned_service_end_time, assigned_daytime_start_time, assigned_daytime_end_time, assigned_daytime_morning_start_time, assigned_daytime_morning_end_time, transport_type, pickup_location_type, pickup_address_id, dropoff_location_type, dropoff_address_id, note, reported_at, is_new, approval_status, applied_at, absent_handling, children (id, name)'
    )
    .eq('is_new', true)
    .order('date', { ascending: true })
    .order('reported_at', { ascending: false })

  type ContactRow = {
    id: string
    child_id: string
    date: string
    status: 'attending' | 'absent'
    service_type: ServiceAssignmentType
    service_start_time: string | null
    service_end_time: string | null
    assigned_service_start_time: string | null
    assigned_service_end_time: string | null
    assigned_daytime_start_time: string | null
    assigned_daytime_end_time: string | null
    assigned_daytime_morning_start_time: string | null
    assigned_daytime_morning_end_time: string | null
    transport_type: 'none' | 'pickup_only' | 'dropoff_only' | 'both'
    pickup_location_type: LocationType
    pickup_address_id: string | null
    dropoff_location_type: LocationType
    dropoff_address_id: string | null
    note: string | null
    reported_at: string
    is_new: boolean
    approval_status: 'pending' | 'approved' | 'rejected'
    applied_at: string | null
    /** キャンセル連絡をどう処理したか（欠席として記録 / 予定から削除）。null＝未処理 */
    absent_handling: AbsentHandling | null
    children: { id: string; name: string } | null
  }
  const unconfirmedContacts = (unconfirmedRaw ?? []) as unknown as ContactRow[]

  // その日の出席記録にすでに入っている予定を、承認画面の初期値にする。
  // これが無いと、スタッフが出席管理で入れた時刻を承認の拍子に
  // 保護者の希望で上書きしてしまう（@/lib/parent-contact-schedule）
  const days = [...new Set(unconfirmedContacts.map((c) => c.date))]
  const childIds = [...new Set(unconfirmedContacts.map((c) => c.child_id))]
  const { data: attendanceRaw } = days.length > 0
    ? await supabase
        .from('daily_attendance')
        .select(
          'child_id, unit_id, date, basic_service, service_start_time, service_end_time, daytime_support, daytime_support_start_time, daytime_support_end_time, daytime_morning_start_time, daytime_morning_end_time'
        )
        .in('child_id', childIds)
        .in('date', days)
    : { data: [] }

  type AttendanceRow = AttendanceAssignmentSource & { child_id: string; unit_id: string; date: string }
  const byChildDate = new Map<string, AttendanceRow>()
  for (const row of (attendanceRaw ?? []) as unknown as AttendanceRow[]) {
    byChildDate.set(`${row.child_id}|${row.date}`, row)
  }

  // いつもの予定から決まる時間（ユニット×日ごと）。記録がいつもの予定と同じ＝前もって
  // 作られただけの記録なら、初期値に使わず保護者の希望を出す（isPremadeFromPlan）
  const unitDays = [...new Set([...byChildDate.values()].map((r) => `${r.unit_id}|${r.date}`))]
  const plannedByUnitDay = new Map(
    await Promise.all(
      unitDays.map(async (key) => {
        const [unitId, date] = key.split('|')
        return [key, await fetchScheduleDefaults(supabase, unitId, date)] as const
      })
    )
  )

  const initialAssignments: Record<string, ServiceAssignment> = {}
  for (const c of unconfirmedContacts) {
    const att = byChildDate.get(`${c.child_id}|${c.date}`)
    const planned = att ? plannedByUnitDay.get(`${att.unit_id}|${att.date}`)?.[c.child_id] : undefined
    if (isPremadeFromPlan(att, planned)) continue
    const fromRecord = attendanceToAssignment(att)
    if (fromRecord) initialAssignments[c.id] = fromRecord
  }

  // 保護者が指定した行き先・帰り先を名前で出すための選択肢
  const transportPlaces = await loadTransportPlaces(supabase, childIds)

  // その日にすでに入っている予定の中身。
  // 毎週の利用スケジュールから作られた日は予約も出欠記録も無いことがあるため、
  // 保護者側と同じ解決（記録 > 特定日上書き > 曜日別設定 > 利用スケジュール）を通す。
  // これが無いと「新しい申し込み」と「入っている予定の時間変更」を見分けられない。
  const contactMonths = [...new Set(unconfirmedContacts.map((c) => c.date.slice(0, 7)))]
  const scheduleDays = (
    await Promise.all(
      contactMonths.map((m) => {
        const [y, mm] = m.split('-').map(Number)
        return loadFacilitySchedule(supabase, childIds, y, mm)
      })
    )
  ).flat()

  const currentPlans: Record<string, CurrentPlan> = {}
  for (const c of unconfirmedContacts) {
    const day = scheduleDays.find(
      (d) => d.child_id === c.child_id && d.date === c.date && d.kind === 'planned'
    )
    if (!day) continue
    currentPlans[c.id] = {
      serviceStartTime: day.service_start_time ?? null,
      serviceEndTime: day.service_end_time ?? null,
      transportType: day.transport_type ?? null,
    }
  }

  // 両方の日の切りかえの既定（学校のある日 16:30・休みの日 16:00）と、
  // いつもの予定が「両方」の子の初期値（カード2・2026-11-17）。
  // 出席記録に割り振りが入っていない連絡だけ、いつもの予定から「両方」を先に選んでおく。
  // 承認するときに区分を選び直す手間と、両方の子を放デイだけで承認するまちがいを減らす
  const isHoliday = await loadHolidayChecker(supabase, childIds, days)
  const switchTimes: Record<string, string> = {}
  const usualAssignments: Record<string, ServiceAssignment> = {}
  const usualHints: Record<string, string> = {}
  for (const c of unconfirmedContacts) {
    const sw = defaultSwitchTime(isHoliday(c.child_id, c.date))
    switchTimes[c.id] = sw
    if (c.status !== 'attending' || initialAssignments[c.id]) continue
    const storedSomething = c.assigned_service_start_time || c.assigned_service_end_time ||
      c.assigned_daytime_start_time || c.assigned_daytime_end_time
    if (storedSomething) continue
    const day = scheduleDays.find(
      (d) => d.child_id === c.child_id && d.date === c.date && d.kind === 'planned'
    )
    if (!day?.daytime_support) continue
    const usualSwitch = switchTimeFor(isHoliday(c.child_id, c.date), day.daytime_support_start_time)
    const a = defaultAssignment(c, 'both', usualSwitch)
    if (a.serviceEndTime !== usualSwitch) continue // 希望の時間の中に切りかえが入らない日は選ばない
    usualAssignments[c.id] = a
    usualHints[c.id] = `いつもは両方（${usualSwitch} 切りかえ）なので、いつもの予定から「両方」を入れました`
  }

  // 英会話に所属する児童は、承認画面で「英会話」を区分として選べるようにする。
  // 何もしなければ自動で決まる教室（resolveUnitIds）を初期値にする
  const { data: childUnitsRaw } = childIds.length > 0
    ? await supabase
        .from('children_units')
        .select('child_id, unit_id, units (name, service_type)')
        .in('child_id', childIds)
    : { data: [] }
  const childUnits = (childUnitsRaw ?? []) as unknown as {
    child_id: string
    unit_id: string
    units: { name: string; service_type: string } | null
  }[]

  // 児発の教室だけに所属する児童は、区分のボタンを「放デイ」ではなく「児発」と出す。
  // 予定は児発の教室に入り、請求も児発で立つので、名前だけを合わせる
  const jihatsuChildIds = [...new Set(childUnits.map((r) => r.child_id))].filter((id) => {
    const types = childUnits.filter((r) => r.child_id === id).map((r) => r.units?.service_type)
    return types.includes('development_support') && !types.includes('afterschool')
  })
  const englishChoices: Record<string, EnglishUnitChoice> = {}
  for (const row of childUnits) {
    if (row.units?.name !== ENGLISH_UNIT_NAME) continue
    const other = childUnits.find((r) => r.child_id === row.child_id && r.unit_id !== row.unit_id)
    englishChoices[row.child_id] = {
      englishUnitId: row.unit_id,
      otherUnitId: other?.unit_id ?? null,
      defaultUnitIds: {},
    }
  }
  const englishContacts = unconfirmedContacts.filter((c) => englishChoices[c.child_id])
  const resolvedUnits = await resolveUnitIds(
    supabase,
    englishContacts.map((c) => ({ childId: c.child_id, date: c.date }))
  )
  for (const c of englishContacts) {
    const unitId = resolvedUnits.get(`${c.child_id}|${c.date}`)
    if (!unitId) continue
    const choice = englishChoices[c.child_id]
    choice.defaultUnitIds[c.id] = unitId
    // 所属は英会話だけでも、利用計画で別の教室に通う曜日がある児童がいる。
    // その教室も「放デイ」として選べるようにする
    if (!choice.otherUnitId && unitId !== choice.englishUnitId) choice.otherUnitId = unitId
  }

  // 承認・処理はシステム管理者だけ（施設長・スタッフは閲覧のみ）
  const canEdit = (await getStaffAccess())?.canEditOperations ?? false

  // 承認したのに予定へ反映できなかった連絡（migration 189）。
  // 画面を閉じると消えていた失敗の理由を、直すまでここに出し続ける。
  // 過ぎた日は前の月の頭まで（締めの前に気づけるように）
  const [ty, tm] = getTodayJST().split('-').map(Number)
  const unappliedFrom = new Date(Date.UTC(ty, tm - 2, 1)).toISOString().slice(0, 10)
  const { data: unappliedRaw } = await supabase
    .from('parent_attendance_contacts')
    .select('id, date, apply_error, children (name)')
    .eq('approval_status', 'approved')
    .eq('status', 'attending')
    .not('apply_error', 'is', null)
    .gte('date', unappliedFrom)
    .order('date', { ascending: true })
  const unappliedContacts = (
    (unappliedRaw ?? []) as unknown as {
      id: string
      date: string
      apply_error: string
      children: { name: string } | null
    }[]
  ).map((c) => ({ id: c.id, date: c.date, error: c.apply_error, childName: c.children?.name ?? '不明' }))

  return (
    <ParentContactsBoard
      unconfirmedContacts={unconfirmedContacts}
      initialAssignments={initialAssignments}
      transportPlaces={transportPlaces}
      currentPlans={currentPlans}
      englishChoices={englishChoices}
      jihatsuChildIds={jihatsuChildIds}
      canEdit={canEdit}
      unappliedContacts={unappliedContacts}
      switchTimes={switchTimes}
      usualAssignments={usualAssignments}
      usualHints={usualHints}
    />
  )
}
