/**
 * 利用スケジュールを消す・変える・使わないにするときに、元の予約をまとめてキャンセルにする処理の安全網
 * （2026-12-06 依頼主「直して」）。
 *
 * 前は、保護者が利用連絡で申し込んで承認ずみの日まで一緒にキャンセルにしていた
 * （11/13〜12/4 に5人・20日分。担当がスケジュールを追加・直しただけで、保護者の画面は「承認しました」のまま）。
 * 「その日に人が決めたこと＞いつもの予定」の決まりどおり、承認ずみ（来る）の連絡がある日の予約は残す。
 *
 * 残すのは、連絡が反映されたユニット（applied_unit_id）の予約だけ。反映先がまだ空の連絡は、
 * 消しすぎを避けるため、その日のどのユニットの予約も残す。
 */

type Client = {
  from: (table: string) => any // eslint-disable-line @typescript-eslint/no-explicit-any
}

export type CancelFilter = {
  childId: string
  /** このユニットの予約だけ。省くと子のすべてのユニット */
  unitId?: string
  /** この日から（含む） */
  fromDate?: string
  /** この日より後（含まない） */
  afterDate?: string
  /** キャンセルにする元の状態 */
  statuses: string[]
  /** この曜日（0=日〜6=土）の日だけ。省くと全部 */
  weekdays?: number[]
}

export type CancelResult = {
  cancelled: number
  /** 承認ずみの保護者の連絡があるので残した日（YYYY-MM-DD） */
  keptDates: string[]
  /** 失敗したときの、スタッフ向けの説明（成功なら null） */
  error: string | null
}

type Row = { id: string; date: string; unit_id: string | null }

/** 承認ずみ（来る）の連絡を、日付 → 反映先のユニットの集まり（null は反映先がまだ空）で返す */
async function approvedAttendingByDate(supabase: Client, childId: string, dates: string[]): Promise<Map<string, Set<string | null>>> {
  const map = new Map<string, Set<string | null>>()
  if (dates.length === 0) return map
  const sorted = [...dates].sort()
  const { data, error } = await supabase
    .from('parent_attendance_contacts')
    .select('date, applied_unit_id')
    .eq('child_id', childId)
    .eq('approval_status', 'approved')
    .eq('status', 'attending')
    .gte('date', sorted[0])
    .lte('date', sorted[sorted.length - 1])
  if (error) throw new Error(error.message)
  for (const c of (data ?? []) as { date: string; applied_unit_id: string | null }[]) {
    const set = map.get(c.date) ?? new Set<string | null>()
    set.add(c.applied_unit_id ?? null)
    map.set(c.date, set)
  }
  return map
}

/** この予約を、承認ずみの連絡があるので残すか */
function isProtected(r: Row, approved: Map<string, Set<string | null>>): boolean {
  const units = approved.get(r.date)
  if (!units) return false
  return units.has(null) || (r.unit_id != null && units.has(r.unit_id))
}

const CHUNK = 100

/**
 * 条件に合う予約をキャンセルにする。ただし、承認ずみの保護者の連絡がある日の予約は残す。
 * 予約や連絡を読めなかったときは、消しすぎないよう何もキャンセルにせず error を返す。
 */
export async function cancelReservationsKeepingApproved(supabase: Client, f: CancelFilter): Promise<CancelResult> {
  let q = supabase
    .from('usage_reservations')
    .select('id, date, unit_id')
    .eq('child_id', f.childId)
    .in('status', f.statuses)
  if (f.unitId) q = q.eq('unit_id', f.unitId)
  if (f.fromDate) q = q.gte('date', f.fromDate)
  if (f.afterDate) q = q.gt('date', f.afterDate)
  const { data, error } = await q
  if (error) return { cancelled: 0, keptDates: [], error: `予約を読めなかったので、予約はキャンセルにしていません（${error.message}）` }

  let rows = (data ?? []) as Row[]
  if (f.weekdays) {
    const days = f.weekdays
    rows = rows.filter((r) => days.includes(new Date(r.date + 'T00:00:00').getDay()))
  }
  if (rows.length === 0) return { cancelled: 0, keptDates: [], error: null }

  let approved: Map<string, Set<string | null>>
  try {
    approved = await approvedAttendingByDate(supabase, f.childId, [...new Set(rows.map((r) => r.date))])
  } catch (e) {
    return { cancelled: 0, keptDates: [], error: `保護者の連絡を読めなかったので、予約はキャンセルにしていません（${(e as Error).message}）` }
  }

  const toCancel = rows.filter((r) => !isProtected(r, approved))
  const keptDates = [...new Set(rows.filter((r) => isProtected(r, approved)).map((r) => r.date))].sort()
  let cancelled = 0
  for (let i = 0; i < toCancel.length; i += CHUNK) {
    const ids = toCancel.slice(i, i + CHUNK).map((r) => r.id)
    // 読んでから書くまでの間に状態が変わった行（承認で戻った行など）は触らない
    const { error: upErr } = await supabase
      .from('usage_reservations')
      .update({ status: 'cancelled' })
      .in('id', ids)
      .in('status', f.statuses)
    if (upErr) {
      return {
        cancelled,
        keptDates,
        error: `予約のキャンセルの途中で失敗しました。${toCancel.length - cancelled}件の予約はキャンセルにしていません（${upErr.message}）`,
      }
    }
    cancelled += ids.length
  }
  return { cancelled, keptDates, error: null }
}

/** 残した日を知らせる文（なければ null） */
export function keptDatesNotice(keptDates: string[]): string | null {
  if (keptDates.length === 0) return null
  const list = keptDates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join('・')
  return `保護者の利用連絡で承認ずみの ${keptDates.length}日（${list}）は、予約をキャンセルにせず残しました。来ない日なら、利用状況でその日を取り消してください。`
}

/** 結果をスタッフに知らせる文（失敗と、残した日の両方。なければ null） */
export function cancelResultNotice(res: CancelResult | null): string | null {
  if (!res) return null
  const parts = [res.error, keptDatesNotice(res.keptDates)].filter((s): s is string => !!s)
  return parts.length > 0 ? parts.join('\n\n') : null
}
