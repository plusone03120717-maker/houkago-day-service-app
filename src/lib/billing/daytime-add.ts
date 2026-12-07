/**
 * 「サービス提供実績（日別）」の表から、日中一時の利用を足すときの決まり（2026-12-04 スタッフの要望）。
 *
 * 足すのは、放課後デイの出席がある日だけ。日中一時の料金は時間の長さで決まるので、
 * 開始と終了の両方を入れてもらう。送迎は、出席管理のかんたん入力と同じく
 * 「お迎えは最初に使うサービスの欄、帰りは最後に使うサービスの欄」に置く
 * （@/components/attendance/easy-attendance-panel の fieldsFromEasy）。
 */

import { addMinutes, TRANSPORT_TRAVEL_MINUTES } from '@/lib/transport-timing'

function minutesOf(t: string): number {
  return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
}

/** 日中一時が放デイのあとか前か。開始が放デイの終了より前なら、前（休みの日の午前など） */
export function daytimeOrder(start: string, hdEnd: string | null | undefined): 'after' | 'before' {
  if (!hdEnd) return 'after'
  return minutesOf(start) >= minutesOf(hdEnd) ? 'after' : 'before'
}

/**
 * 日中一時を足すとき、放デイの欄から日中一時の欄へ移す送迎の向き。
 * 日中一時があとなら帰り、前ならお迎え。
 */
export function transportToMove(start: string, hdEnd: string | null | undefined): 'dropoff' | 'pickup' {
  return daytimeOrder(start, hdEnd) === 'after' ? 'dropoff' : 'pickup'
}

/** 足す前に止める間違い。なければ null（出席管理のかんたん入力の easyError と同じ考え方） */
export function daytimeAddError(
  start: string,
  end: string,
  hdStart: string | null | undefined,
  hdEnd: string | null | undefined,
): string | null {
  // 放デイの時刻が空だと、日中一時が前かあとか決まらず、送迎をどちらへ移すかも決まらない
  if (!hdStart || !hdEnd) return '先に放課後デイの開始・終了を入れてください'
  if (!start || !end) return '日中一時の開始と終了を入れてください'
  const s = minutesOf(start)
  const e = minutesOf(end)
  if (e <= s) return '終了が開始より前になっています'
  if (e - s < 30) return '日中一時の利用時間が30分未満です。時刻を確かめてください'
  if (hdStart && hdEnd) {
    const hs = minutesOf(hdStart)
    const he = minutesOf(hdEnd)
    if (s < he && e > hs) return `放課後デイの時間（${hdStart}〜${hdEnd}）と重なっています`
  }
  return null
}

/**
 * 日中一時の欄へ移した送迎の時刻（外して放デイの欄へ戻すときは、start・end に放デイの開始・終了を渡す）。かんたん入力と同じく「利用終了＝帰りの出発」「利用開始＝お迎えの到着」、
 * 着くのは出る10分後（TRANSPORT_TRAVEL_MINUTES）。本番の記録も帰りの出発＝日中一時の終了になっている
 * （2026-10〜12 の両方の日 151 件中 149 件）。放デイの欄の時刻をそのまま移すと、日中一時の途中で帰ったことになる
 */
export function movedTransportTimes(
  direction: 'dropoff' | 'pickup',
  start: string,
  end: string,
): { departure: string; arrival: string } {
  return direction === 'dropoff'
    ? { departure: end, arrival: addMinutes(end, TRANSPORT_TRAVEL_MINUTES) }
    : { departure: addMinutes(start, -TRANSPORT_TRAVEL_MINUTES), arrival: start }
}

/**
 * 小窓を開いたときの終了の初期値。放デイの帰りの出発（到着の10分前）が放デイの終了よりあとなら、
 * その時刻まで日中一時を使ったと見て入れておく。そうでなければ空にして入れてもらう
 */
export function defaultDaytimeEnd(hdEnd: string, dropoffArrival: string | null | undefined): string {
  if (!hdEnd || !dropoffArrival || dropoffArrival <= '00:00:00') return ''
  const departure = addMinutes(dropoffArrival.slice(0, 5), -TRANSPORT_TRAVEL_MINUTES)
  return minutesOf(departure) > minutesOf(hdEnd) ? departure : ''
}
