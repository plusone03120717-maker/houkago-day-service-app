/**
 * 利用スケジュールを消す・変える・使わないにするときに、元の予約をまとめてキャンセルにする処理の安全網
 * （2026-12-06 依頼主「直して」）。
 *
 * 前は、保護者が利用連絡で申し込んで承認ずみの日まで一緒にキャンセルにしていた
 * （11/13〜12/4 に5人・20日分。担当がスケジュールを追加・直しただけで、保護者の画面は「承認しました」のまま）。
 * 「その日に人が決めたこと＞いつもの予定」の決まりどおり、承認ずみ（来る）の連絡がある日の予約は残す。
 */

type Client = {
  from: (table: string) => any // eslint-disable-line @typescript-eslint/no-explicit-any
}

export type CancelFilter = {
  childId: string
  /** この単位の予約だけ。省くと子のすべてのユニット */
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
  error: string | null
}

/** 保護者の連絡で「来る」と承認ずみの日か。日付の集合を返す */
async function approvedAttendingDates(supabase: Client, childId: string, dates: string[]): Promise<Set<string>> {
  if (dates.length === 0) return new Set()
  const { data, error } = await supabase
    .from('parent_attendance_contacts')
    .select('date')
    .eq('child_id', childId)
    .eq('approval_status', 'approved')
    .eq('status', 'attending')
    .in('date', dates)
  if (error) throw new Error(error.message)
  return new Set(((data ?? []) as { date: string }[]).map((r) => r.date))
}

/**
 * 条件に合う予約をキャンセルにする。ただし、承認ずみの保護者の連絡がある日の予約は残す。
 * 連絡が読めなかったときは、消しすぎないよう何もキャンセルにしない。
 */
export async function cancelReservationsKeepingApproved(supabase: Client, f: CancelFilter): Promise<CancelResult> {
  let q = supabase
    .from('usage_reservations')
    .select('id, date')
    .eq('child_id', f.childId)
    .in('status', f.statuses)
  if (f.unitId) q = q.eq('unit_id', f.unitId)
  if (f.fromDate) q = q.gte('date', f.fromDate)
  if (f.afterDate) q = q.gt('date', f.afterDate)
  const { data, error } = await q
  if (error) return { cancelled: 0, keptDates: [], error: error.message }

  let rows = (data ?? []) as { id: string; date: string }[]
  if (f.weekdays) {
    const days = f.weekdays
    rows = rows.filter((r) => days.includes(new Date(r.date + 'T00:00:00').getDay()))
  }
  if (rows.length === 0) return { cancelled: 0, keptDates: [], error: null }

  let approved: Set<string>
  try {
    approved = await approvedAttendingDates(supabase, f.childId, [...new Set(rows.map((r) => r.date))])
  } catch (e) {
    return { cancelled: 0, keptDates: [], error: `保護者の連絡を読めなかったので、予約はキャンセルにしていません（${(e as Error).message}）` }
  }

  const toCancel = rows.filter((r) => !approved.has(r.date))
  const keptDates = [...new Set(rows.filter((r) => approved.has(r.date)).map((r) => r.date))].sort()
  if (toCancel.length > 0) {
    const { error: upErr } = await supabase
      .from('usage_reservations')
      .update({ status: 'cancelled' })
      .in('id', toCancel.map((r) => r.id))
    if (upErr) return { cancelled: 0, keptDates, error: upErr.message }
  }
  return { cancelled: toCancel.length, keptDates, error: null }
}

/** 残した日を知らせる文（なければ null） */
export function keptDatesNotice(keptDates: string[]): string | null {
  if (keptDates.length === 0) return null
  const list = keptDates.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`).join('・')
  return `保護者の利用連絡で承認ずみの ${keptDates.length}日（${list}）は、予約をキャンセルにせず残しました。来ない日なら、利用状況でその日を取り消してください。`
}
