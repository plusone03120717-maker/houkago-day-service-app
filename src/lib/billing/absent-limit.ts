/**
 * 欠席時対応加算の月の上限（2026-12-04 スタッフの要望）。
 * 欠席時対応加算は、児童ごとに月4回まで算定できる。5回目以降の欠席には付けない。
 * 月の早い日から4回を算定する。
 */
export const ABSENT_ADDITION_MONTHLY_LIMIT = 4

/** 欠席時対応加算を付けた日（'YYYY-MM-DD'）を、算定する日と上限を超えた日に分ける */
export function splitAbsentAdditionDates(dates: string[]): { billable: string[]; over: string[] } {
  const sorted = [...dates].sort()
  return {
    billable: sorted.slice(0, ABSENT_ADDITION_MONTHLY_LIMIT),
    over: sorted.slice(ABSENT_ADDITION_MONTHLY_LIMIT),
  }
}
