/**
 * 朝の日中一時（放デイの前にもう1回使う日中一時）の決まり（2026-12-04 スタッフの要望）。
 *
 * 冬休みなどに「日中一時 9:00〜10:00 → 放デイ 10:00〜16:30 → 日中一時 16:30〜17:45」と使う子がいる
 * （森田歩くん 2027-01-04・05）。日中一時の時間は1日1つ（daytime_support_start_time / end_time）しか
 * 持てなかったので、朝の分だけを daytime_morning_start_time / end_time に足した（migration 194）。
 *
 *  - 朝の分があるのは、放デイ＋日中一時の日（basic_service・daytime_support とも true）だけ
 *  - 夕方（放デイのあと）の日中一時は今までどおりの列。朝の終わりは放デイの開始まで
 *  - お迎えは日中一時の欄（daytime_pickup_*）：到着＝朝の開始、出発＝その10分前
 *    帰りも日中一時の欄（daytime_dropoff_*）：出発＝夕方の終わり、到着＝その10分後。放デイの送迎はない
 *  - 朝の列が空の日は、今までとまったく同じに動く
 *
 * 画面（クライアント）とサーバーの両方から使うので、依存の無い関数だけを置く。
 */

import { movedTransportTimes } from '@/lib/billing/daytime-add'

/** select に足す列 */
export const MORNING_COLUMNS = 'daytime_morning_start_time, daytime_morning_end_time'

/** 朝の日中一時を消すときの値（日中一時・放デイのどちらかを外した日、欠席にした日） */
export const MORNING_CLEARED = {
  daytime_morning_start_time: null,
  daytime_morning_end_time: null,
} as const

/** 朝の日中一時を読むのに使う、その日の記録の列 */
export type MorningSource = {
  basic_service?: boolean | null
  daytime_support?: boolean | null
  service_start_time?: string | null
  daytime_support_start_time?: string | null
  daytime_support_end_time?: string | null
  daytime_morning_start_time?: string | null
  daytime_morning_end_time?: string | null
}

export type TimeRange = { start: string; end: string }

/** 'HH:MM:SS' / 'HH:MM' を 'HH:MM' に。空・00:00 は null */
function hhmm(v: string | null | undefined): string | null {
  if (!v) return null
  const s = v.slice(0, 5)
  return s === '00:00' ? null : s
}

function minutesOf(t: string): number {
  return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
}

/** その日の朝の日中一時。放デイ＋日中一時の日で、開始・終了とも入っているときだけ返す */
export function morningSegmentOf(row: MorningSource | null | undefined): TimeRange | null {
  if (!row || !row.daytime_support || row.basic_service === false) return null
  const start = hhmm(row.daytime_morning_start_time)
  const end = hhmm(row.daytime_morning_end_time)
  return start && end ? { start, end } : null
}

/** 朝の日中一時がある日か */
export function hasMorningDaytime(row: MorningSource | null | undefined): boolean {
  return morningSegmentOf(row) !== null
}

/**
 * その日の日中一時の時間帯を、早い順に並べる（朝の分 → いつもの分）。
 * いつもの分は開始・終了のどちらかが入っていれば載せる（空の方は null）
 */
export function daytimeSegmentsOf(
  row: MorningSource | null | undefined,
): { start: string | null; end: string | null; morning: boolean }[] {
  if (!row || !row.daytime_support) return []
  const out: { start: string | null; end: string | null; morning: boolean }[] = []
  const morning = morningSegmentOf(row)
  if (morning) out.push({ ...morning, morning: true })
  const s = hhmm(row.daytime_support_start_time)
  const e = hhmm(row.daytime_support_end_time)
  if (s || e) out.push({ start: s, end: e, morning: false })
  return out
}

/** "09:00" → "9:00" */
function short(t: string | null): string {
  if (!t) return '—'
  return t.startsWith('0') ? t.slice(1) : t
}

/** 日中一時の時間帯を1行に（「9:00〜10:00・16:30〜17:45」）。日中一時がなければ空文字 */
export function formatDaytimeSegments(row: MorningSource | null | undefined): string {
  return daytimeSegmentsOf(row)
    .map((s) => `${short(s.start)}〜${short(s.end)}`)
    .join('・')
}

/** 時間帯の分（どちらかが空なら 0） */
export function segmentMinutes(start: string | null | undefined, end: string | null | undefined): number {
  const s = hhmm(start)
  const e = hhmm(end)
  if (!s || !e) return 0
  return Math.max(0, minutesOf(e) - minutesOf(s))
}

/**
 * 朝の日中一時の時刻の間違い。なければ null。
 * 開始＜終了・30分以上（実績の表から日中一時を足すときと同じ・@/lib/billing/daytime-add）、
 * 終わりは放デイの開始まで、夕方の日中一時とも重ならないこと。
 */
export function morningSegmentError(
  start: string | null | undefined,
  end: string | null | undefined,
  hdStart: string | null | undefined,
  eveningStart?: string | null,
): string | null {
  const s = hhmm(start)
  const e = hhmm(end)
  if (!s || !e) return '朝の日中一時の開始と終了を入れてください'
  if (minutesOf(e) <= minutesOf(s)) return '朝の日中一時の終了が開始より前になっています'
  if (minutesOf(e) - minutesOf(s) < 30) return '朝の日中一時の利用時間が30分未満です。時刻を確かめてください'
  const hs = hhmm(hdStart)
  if (!hs) return '朝の日中一時は、放課後デイの開始が決まってから入れてください'
  if (minutesOf(e) > minutesOf(hs)) return `朝の日中一時は放課後デイの開始（${hs}）までにしてください`
  const es = hhmm(eveningStart)
  if (es && minutesOf(e) > minutesOf(es)) return '朝の日中一時が、あとの日中一時と重なっています'
  return null
}

/**
 * 承認画面で「朝の日中一時」を足したときの初期値。
 * 希望の開始が放デイの開始より前なら、希望の開始〜放デイの開始。そうでなければ null（自分で入れてもらう）
 */
export function defaultMorningSegment(
  wishStart: string | null | undefined,
  hdStart: string | null | undefined,
): TimeRange | null {
  const w = hhmm(wishStart)
  const h = hhmm(hdStart)
  if (!w || !h || minutesOf(w) >= minutesOf(h)) return null
  return { start: w, end: h }
}

/** 朝の日中一時の日のお迎え（日中一時の欄）：到着＝朝の開始、出発＝その10分前 */
export function morningPickupTimes(morningStart: string): { departure: string; arrival: string } {
  return movedTransportTimes('pickup', morningStart, morningStart)
}

// ─────────────────────────────────────────────────────────────
// 日中一時の請求（利用者負担）で、1日に2回使った日をどう数えるか
// ─────────────────────────────────────────────────────────────

/**
 * 1日に日中一時を2回（朝と夕方）使った日の数え方。町に確かめ、1日のトータルの時間で1日分と決まった（2026-12-05）。
 *
 *  - 'combined' … 1日として数え、2回の合計の時間で時間区分を決める（単位は1日分）。いまはこちら
 *  - 'separate' … 朝・夕方をそれぞれ別に時間区分を決めて、単位を足す
 *
 * 町の決まりが変わったときは、ここを書きかえるだけでよい（@/lib/billing/copay-invoice が使う）。
 */
export type TwoSegmentDaytimeBilling = 'combined' | 'separate'
export const TWO_SEGMENT_DAYTIME_BILLING: TwoSegmentDaytimeBilling = 'combined'

/**
 * 日中一時の請求で、時間区分を決める単位ごとの分を返す。
 * 1回だけの日は [その分]。2回の日は 'combined' なら [合計]、'separate' なら [朝, 夕方]。
 */
export function daytimeBillableMinutes(
  segmentMinutesList: number[],
  rule: TwoSegmentDaytimeBilling = TWO_SEGMENT_DAYTIME_BILLING,
): number[] {
  if (segmentMinutesList.length <= 1) return segmentMinutesList.length === 1 ? segmentMinutesList : [0]
  if (rule === 'separate') return segmentMinutesList
  return [segmentMinutesList.reduce((a, b) => a + b, 0)]
}
