import type { SupabaseClient } from '@supabase/supabase-js'
import { defaultSwitchTime, loadHolidayChecker, switchTimeFor } from '@/lib/daytime-switch'
import {
  attendanceToAssignment,
  defaultAssignment,
  describeAssignment,
  differsFromRequest,
  fitRequestedTimes,
  isPremadeFromPlan,
  resolveAssignment,
  validateAssignment,
  ENGLISH_UNIT_NAME,
  type AttendanceAssignmentSource,
  type ServiceAssignment,
  type ServiceAssignmentType,
} from '@/lib/parent-contact-service'
import { loadFacilitySchedule } from '@/lib/parent-usage-contact'
import { fetchScheduleDefaults } from '@/lib/schedule-defaults'
import { serviceStartFromPickupArrival } from '@/lib/transport-timing'

/**
 * 利用連絡の承認で「最初に出す割り振り」と「いまの予定との違い」を決める部品。
 * パソコンの承認画面（parent-contacts-board）とスタッフ LINE の承認画面で同じ決め方にする
 * （2026-12-03 スタッフ LINE から承認できるようにしたときに、画面から取り出した）。
 */

export type TransportType = 'none' | 'pickup_only' | 'dropoff_only' | 'both'

/** 判定に使う連絡の欄 */
export type QuickContact = {
  status: 'attending' | 'absent'
  service_start_time: string | null
  service_end_time: string | null
  transport_type: TransportType
}

/** その日にすでに入っている予定の中身 */
export type CurrentPlan = {
  serviceStartTime: string | null
  serviceEndTime: string | null
  transportType: TransportType | null
}

function fmtTime(v: string | null | undefined) {
  return v ? v.slice(0, 5) : null
}

/**
 * 「新しい申し込み」ではなく「入っている予定の変更」かを判定する。
 * 保護者が送ってくる開始時刻は「学校に着く時刻」なので、記録されている利用開始
 * （事業所に着く時刻）と比べるときは10分を足してそろえる。
 */
export function planChange(c: QuickContact, current: CurrentPlan | undefined) {
  if (!current || c.status !== 'attending') return null
  const requestedStart = fmtTime(c.service_start_time)
  const usesPickup = c.transport_type === 'pickup_only' || c.transport_type === 'both'
  const comparableStart =
    requestedStart && usesPickup ? serviceStartFromPickupArrival(requestedStart) : requestedStart
  const same =
    comparableStart === (current.serviceStartTime ?? null) &&
    fmtTime(c.service_end_time) === (current.serviceEndTime ?? null) &&
    c.transport_type === (current.transportType ?? 'none')
  return { current, changed: !same }
}

/** いまの予定の割り振りに、保護者が希望した時刻を当てはめる */
export function withRequestedTimes(
  c: QuickContact,
  a: ServiceAssignment,
  daySwitch?: string | null
): ServiceAssignment {
  return fitRequestedTimes(a, c.service_start_time, c.service_end_time, daySwitch)
}

/** 承認しようとしている時間が、保護者の希望とずれているか */
export function assignmentDiffersFromRequest(c: QuickContact, a: ServiceAssignment): boolean {
  const usesPickup = c.transport_type === 'pickup_only' || c.transport_type === 'both'
  return differsFromRequest(a, c.service_start_time, c.service_end_time, usesPickup, serviceStartFromPickupArrival)
}

/** パソコンの承認画面と同じ順で、最初に出す割り振りを決める（手で選び直す前の値） */
export function initialAssignmentOf(
  c: QuickContact & AssignmentFields,
  opts: {
    planned?: ServiceAssignment
    current?: CurrentPlan
    usual?: ServiceAssignment
    switchTime?: string | null
  }
): ServiceAssignment {
  const initial =
    opts.planned && planChange(c, opts.current)?.changed
      ? withRequestedTimes(c, opts.planned, opts.switchTime)
      : opts.planned
  return initial ?? opts.usual ?? resolveAssignment(c)
}

type AssignmentFields = {
  service_type: ServiceAssignmentType
  assigned_service_start_time: string | null
  assigned_service_end_time: string | null
  assigned_daytime_start_time: string | null
  assigned_daytime_end_time: string | null
  assigned_daytime_morning_start_time?: string | null
  assigned_daytime_morning_end_time?: string | null
}

// ---------------------------------------------------------------------------
// スタッフ LINE の承認画面用（サーバーで使う）
// ---------------------------------------------------------------------------

export const QUICK_CONTACT_COLUMNS =
  'id, child_id, date, status, service_type, service_start_time, service_end_time, ' +
  'assigned_service_start_time, assigned_service_end_time, assigned_daytime_start_time, assigned_daytime_end_time, ' +
  'assigned_daytime_morning_start_time, assigned_daytime_morning_end_time, ' +
  'transport_type, note, reported_at, approval_status, reviewed_at, reviewed_by, children (id, name)'

export type QuickContactRow = QuickContact &
  AssignmentFields & {
    id: string
    child_id: string
    date: string
    note: string | null
    reported_at: string
    approval_status: 'pending' | 'approved' | 'rejected'
    reviewed_at: string | null
    reviewed_by: string | null
    children: { id: string; name: string } | null
  }

/** スタッフ LINE の画面に出す1件分 */
export type QuickApproval = {
  id: string
  childName: string
  date: string
  status: 'attending' | 'absent'
  approvalStatus: 'pending' | 'approved' | 'rejected'
  /** 保護者が送った時刻。開いたあとに出し直されていないかを承認のときに確かめる */
  reportedAt: string
  /** 保護者の希望（学校などに着く時刻〜帰りの時刻）と送迎 */
  wishStart: string | null
  wishEnd: string | null
  transportType: TransportType
  note: string | null
  /** その日にいま入っている予定。なければ null（新しい申し込み） */
  current: CurrentPlan | null
  /** 承認すると入る割り振り（パソコンの承認画面の最初の値と同じ） */
  assignment: ServiceAssignment
  assignmentText: string
  /** 承認する時間が保護者の希望とずれているか */
  differs: boolean
  /** スタッフ LINE の画面で承認してよいか。だめなら理由 */
  quickBlocked: string | null
}

/**
 * スタッフ LINE の承認画面に出す内容を、パソコンの承認画面（parent-contacts/page.tsx）と
 * 同じ材料・同じ順で組み立てる。英会話の子・児発だけの子は教室や区分を選ぶ必要があるので、
 * スタッフ LINE では承認させず「パソコンで直す」に回す。
 */
export async function loadQuickApprovals(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  ids: string[]
): Promise<QuickApproval[]> {
  if (ids.length === 0) return []
  const { data: raw, error } = await supabase
    .from('parent_attendance_contacts')
    .select(QUICK_CONTACT_COLUMNS)
    .in('id', ids)
  if (error) throw error
  const contacts = ((raw ?? []) as unknown as QuickContactRow[]).sort(
    (a, b) => a.date.localeCompare(b.date)
  )
  if (contacts.length === 0) return []

  const days = [...new Set(contacts.map((c) => c.date))]
  const childIds = [...new Set(contacts.map((c) => c.child_id))]

  // その日の出席記録（前もって作られた記録の時間を最初の割り振りに使う）
  const { data: attendanceRaw } = await supabase
    .from('daily_attendance')
    .select(
      'child_id, unit_id, date, basic_service, service_start_time, service_end_time, daytime_support, daytime_support_start_time, daytime_support_end_time, daytime_morning_start_time, daytime_morning_end_time'
    )
    .in('child_id', childIds)
    .in('date', days)
  type AttendanceRow = AttendanceAssignmentSource & { child_id: string; unit_id: string; date: string }
  const byChildDate = new Map<string, AttendanceRow>()
  for (const row of (attendanceRaw ?? []) as unknown as AttendanceRow[]) {
    byChildDate.set(`${row.child_id}|${row.date}`, row)
  }
  const unitDays = [...new Set([...byChildDate.values()].map((r) => `${r.unit_id}|${r.date}`))]
  const plannedByUnitDay = new Map(
    await Promise.all(
      unitDays.map(async (key) => {
        const [unitId, date] = key.split('|')
        return [key, await fetchScheduleDefaults(supabase, unitId, date)] as const
      })
    )
  )

  // いまの予定（保護者の画面と同じ解決）
  const months = [...new Set(contacts.map((c) => c.date.slice(0, 7)))]
  const scheduleDays = (
    await Promise.all(
      months.map((m) => {
        const [y, mm] = m.split('-').map(Number)
        return loadFacilitySchedule(supabase, childIds, y, mm)
      })
    )
  ).flat()

  const isHoliday = await loadHolidayChecker(supabase, childIds, days)

  // 英会話の子・児発だけの子
  const { data: childUnitsRaw } = await supabase
    .from('children_units')
    .select('child_id, unit_id, units (name, service_type)')
    .in('child_id', childIds)
  const childUnits = (childUnitsRaw ?? []) as unknown as {
    child_id: string
    units: { name: string; service_type: string } | null
  }[]
  const englishChildIds = new Set(
    childUnits.filter((r) => r.units?.name === ENGLISH_UNIT_NAME).map((r) => r.child_id)
  )
  const jihatsuOnly = (childId: string) => {
    const types = childUnits.filter((r) => r.child_id === childId).map((r) => r.units?.service_type)
    return types.includes('development_support') && !types.includes('afterschool')
  }

  return contacts.map((c) => {
    const att = byChildDate.get(`${c.child_id}|${c.date}`)
    const plannedDefaults = att ? plannedByUnitDay.get(`${att.unit_id}|${att.date}`)?.[c.child_id] : undefined
    const planned =
      att && !isPremadeFromPlan(att, plannedDefaults) ? attendanceToAssignment(att) ?? undefined : undefined

    const day = scheduleDays.find((d) => d.child_id === c.child_id && d.date === c.date && d.kind === 'planned')
    const current: CurrentPlan | null = day
      ? {
          serviceStartTime: day.service_start_time ?? null,
          serviceEndTime: day.service_end_time ?? null,
          transportType: (day.transport_type as TransportType | undefined) ?? null,
        }
      : null

    const switchTime = defaultSwitchTime(isHoliday(c.child_id, c.date))
    let usual: ServiceAssignment | undefined
    const storedSomething =
      c.assigned_service_start_time || c.assigned_service_end_time ||
      c.assigned_daytime_start_time || c.assigned_daytime_end_time
    if (c.status === 'attending' && !planned && !storedSomething && day?.daytime_support) {
      const usualSwitch = switchTimeFor(isHoliday(c.child_id, c.date), day.daytime_support_start_time)
      const a = defaultAssignment(c, 'both', usualSwitch)
      if (a.serviceEndTime === usualSwitch) usual = a
    }

    const assignment = initialAssignmentOf(c, { planned, current: current ?? undefined, usual, switchTime })
    const invalid = c.status === 'attending' ? validateAssignment(assignment) : null
    const quickBlocked =
      c.status !== 'attending'
        ? 'お休みの連絡は、パソコンの利用連絡の画面で処理します'
        : englishChildIds.has(c.child_id)
          ? '英会話の子は教室を選ぶので、パソコンの利用連絡の画面で承認します'
          : jihatsuOnly(c.child_id)
            ? '児発の子は区分を選ぶので、パソコンの利用連絡の画面で承認します'
            : invalid
              ? `${invalid}。パソコンの利用連絡の画面で直します`
              : null

    return {
      id: c.id,
      childName: c.children?.name ?? '（名前なし）',
      date: c.date,
      status: c.status,
      approvalStatus: c.approval_status,
      reportedAt: c.reported_at,
      wishStart: fmtTime(c.service_start_time),
      wishEnd: fmtTime(c.service_end_time),
      transportType: c.transport_type,
      note: c.note,
      current,
      assignment,
      assignmentText: describeAssignment(assignment),
      differs: c.status === 'attending' && assignmentDiffersFromRequest(c, assignment),
      quickBlocked,
    }
  })
}
