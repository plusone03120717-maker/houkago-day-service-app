import type { SupabaseClient } from '@supabase/supabase-js'
import type { ScheduleDefaults } from '@/lib/schedule-defaults'
import {
  checkProgress,
  isCheckConsistent,
  neededKinds,
  plannedTimeOf,
  CHECK_LABEL,
  type CheckAttendance,
  type CheckKind,
  type CheckProgress,
  type CheckReservation,
} from '@/lib/liff-check-rules'

/**
 * パソコンの出席管理に出す、スタッフ LINE の送迎チェックの印（2026-12-09）。
 *  - LINE で押された子は「LINE ✓」
 *  - 今日と過去の日で、来る予定（または出席）なのに、その日に要るチェック（便の向きは乗った／送った、
 *    便のない向きは来た／帰った）が欠けている子は赤の「未チェック」
 *  - 出席（status='attended'）で該当の時刻が入っていれば、パソコンで入れたものとして「PC で入力」
 *  - 数えるのは LIFF_CHECK_START_DATE から。今日は、その押し方の予定の時刻を過ぎたものだけ
 *  - 今の記録と食い違う古いチェック（パソコンで欠席にした・便に戻した）は有効として扱わない
 * 数え方は LINE の全体タブと同じ（@/lib/liff-check-rules の checkProgress）。
 */

export type BoardCheckData = {
  /** `${unitId}|${childId}` → 有効なチェックの種類 */
  kindsByKey: Map<string, Set<string>>
  /** `${unitId}|${childId}` → 便に入っている向き */
  tripDirsByKey: Map<string, Set<string>>
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadBoardCheckData(supabase: SupabaseClient<any, any, any>, unitIds: string[], date: string): Promise<BoardCheckData> {
  const kindsByKey = new Map<string, Set<string>>()
  const tripDirsByKey = new Map<string, Set<string>>()
  if (unitIds.length === 0) return { kindsByKey, tripDirsByKey }
  const [{ data: checks }, { data: schedules }] = await Promise.all([
    supabase
      .from('liff_attendance_checks')
      .select('child_id, unit_id, kind')
      .in('unit_id', unitIds)
      .eq('date', date)
      .is('undone_at', null),
    supabase
      .from('transport_schedules')
      .select('unit_id, direction, transport_details(child_id)')
      .in('unit_id', unitIds)
      .eq('date', date),
  ])
  for (const c of (checks ?? []) as { child_id: string; unit_id: string; kind: string }[]) {
    const key = `${c.unit_id}|${c.child_id}`
    const set = kindsByKey.get(key) ?? new Set<string>()
    set.add(c.kind)
    kindsByKey.set(key, set)
  }
  for (const s of (schedules ?? []) as unknown as { unit_id: string; direction: string; transport_details: { child_id: string }[] | null }[]) {
    for (const d of s.transport_details ?? []) {
      const key = `${s.unit_id}|${d.child_id}`
      const set = tripDirsByKey.get(key) ?? new Set<string>()
      set.add(s.direction === 'pickup' ? 'pickup' : 'dropoff')
      tripDirsByKey.set(key, set)
    }
  }
  return { kindsByKey, tripDirsByKey }
}

/** 1人（1ユニット）の印。欠席・数えない日は null */
export function boardCheckProgress(
  data: BoardCheckData,
  unitId: string,
  childId: string,
  att: CheckAttendance | null | undefined,
  when: { date: string; today: string; nowHHMM: string; plan: ScheduleDefaults | null | undefined; rsv: CheckReservation }
): CheckProgress | null {
  const key = `${unitId}|${childId}`
  const dirs = data.tripDirsByKey.get(key) ?? new Set<string>()
  const kinds = new Set(
    [...(data.kindsByKey.get(key) ?? [])].filter((k) => isCheckConsistent(k as CheckKind, att, dirs)),
  )
  return checkProgress(neededKinds(dirs.has('pickup'), dirs.has('dropoff')), kinds, att, {
    date: when.date,
    today: when.today,
    nowHHMM: when.nowHHMM,
    plannedTime: (kind) => plannedTimeOf(kind, att, when.plan, when.rsv),
  })
}

/** 欠けているチェックの名前（「乗った・帰った」） */
export function missingLabel(p: CheckProgress): string {
  return p.needs.filter((n) => n.state === 'missing').map((n) => CHECK_LABEL[n.kind]).join('・')
}
