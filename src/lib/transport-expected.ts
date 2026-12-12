import { buildUnitBoard } from '@/lib/attendance-board-rows'
import type { loadAttendanceBoardData } from '@/lib/attendance-board-data'

type BoardData = Awaited<ReturnType<typeof loadAttendanceBoardData>>

/**
 * その日に来る予定の児童（出席管理に出る顔ぶれ）を、児童 ID の集合で返す。
 *
 * 送迎の行は、送迎管理を開いたときに、いつもの予定から前もって作られる。そのあとで
 * いつもの予定から曜日が外れても、作ってあった先の日の行は残る（2026-11-19、みとさんの
 * 問い合わせ：スタッフ LINE の送迎に「時間未定」で来ない子が出る）。
 * 出席管理と同じ決まり（buildUnitBoard）で「その日に来る子」を決め、送迎の一覧から
 * それ以外の子の行を分けるのに使う。お休みの連絡があった子も出席管理には出る
 * （欠席として）ので、ここに入る。
 *
 * ユニットごとではなく児童ごとに見る。2つのユニットに入っている子（デイと英会話など）は、
 * 送迎の行が来るほうとは別のユニットに付いていることがあるため（2026-11-25 の本番の
 * データで1件あった）。どのユニットにも来ない子の行だけを外す。
 */
export function expectedChildIds(unitIds: string[], boardDataList: BoardData[], date: string): Set<string> {
  const ids = new Set<string>()
  boardDataList.forEach((data, i) => {
    const board = buildUnitBoard(data, unitIds[i], date)
    for (const r of board.reservations) ids.add(r.child_id)
    for (const a of board.attendances) ids.add(a.child_id)
  })
  return ids
}

/**
 * 出席管理と同じ判定（buildUnitBoard）で「その日に来る児童IDの集合」を求める純粋関数。
 *
 * 送迎管理（/transport）はすでに利用計画・特定日上書き・予約・当日の出席記録を取得済みのため、
 * 出席管理用の重い RPC（過去45日分の履歴を含む）をユニットごとに叩き直さずに同じ結果を計算できる。
 */
export function expectedChildIdsFromData(input: {
  /** 対象日に該当する有効な利用計画（start_date <= date, end_date >= date, day_of_week に当日曜日を含む） */
  todayPlans: { id: string; child_id: string }[]
  /** 対象日の特定日上書き（plan_id と is_cancelled） */
  overrides: { plan_id: string; is_cancelled?: boolean }[]
  /** 対象日の予約（confirmed / reserved / cancel_waiting） */
  reservations: { child_id: string; requested_by: string | null }[]
  /** 対象日の出席記録（欠席を含む全ステータス） */
  attendances: { child_id: string }[]
}): Set<string> {
  const cancelledPlanIds = new Set(
    input.overrides.filter((o) => o.is_cancelled).map((o) => o.plan_id),
  )
  const ids = new Set<string>()
  for (const p of input.todayPlans) {
    if (!cancelledPlanIds.has(p.id)) ids.add(p.child_id)
  }
  for (const r of input.reservations) {
    // 計画が無くても手動予約（requested_by != null）は出席管理に出る
    if (r.requested_by != null) ids.add(r.child_id)
  }
  for (const a of input.attendances) {
    ids.add(a.child_id)
  }
  return ids
}

/**
 * 送迎の行を「その日に来る子」と「来ない子」に分ける。
 * expected が null（出席管理の顔ぶれを読めなかった）なら分けず、全部を来る子として返す。
 * 読めなかっただけで送迎の一覧から全員が消える事故を防ぐため。
 */
export function splitByExpected<T extends { childId: string }>(
  rows: T[],
  expected: Set<string> | null
): { coming: T[]; notComing: T[] } {
  if (!expected) return { coming: rows, notComing: [] }
  const coming: T[] = []
  const notComing: T[] = []
  for (const r of rows) {
    if (expected.has(r.childId)) coming.push(r)
    else notComing.push(r)
  }
  return { coming, notComing }
}
