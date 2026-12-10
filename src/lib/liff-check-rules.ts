import {
  resolveSlotFor,
  scheduleDefaultsToAttendanceFields,
  shiftTime,
  type ScheduleDefaults,
  type TransportSlot,
} from '@/lib/schedule-defaults'
import { isAttendedWithoutTime } from '@/lib/attendance-safeguards'

/**
 * スタッフ LINE の送迎画面の「乗った・送った・来た・帰った」の決まり（2026-12-09 依頼主・スタッフ了承）。
 * 画面（クライアント）とサーバーの両方から使うので、データベースにさわらない関数だけを置く。
 *
 * 時刻は押した時刻ではなく「予定の時刻」を入れる（スタッフは事業所に着いてから押すことが多いため）。
 * 予定の時刻は、その子のその日の記録（送迎管理で入れた時刻）を先に見て、空なら利用の予定から取る。
 *  - 乗った：お迎えの出発・到着（到着が空なら出発＋10分）。利用開始＝お迎えの到着
 *  - 送った：お送りの出発・到着（出発が空なら到着−10分、到着が空なら出発＋10分）。利用終了＝お送りの出発
 *  - 来た／帰った：利用開始／利用終了を予定の利用時間で
 * 日中一時の子は日中一時の欄（daytime_*）。どちらの欄かは送迎管理と同じ resolveSlotFor で決める。
 */

/** 実績を入れる押し方 */
export type RecordKind = 'pickup' | 'dropoff' | 'arrive' | 'leave'
/** 当日の変更（欠席・保護者の送り迎え） */
export type ChangeKind = 'absent' | 'to_parent_pickup' | 'to_parent_dropoff'
export type CheckKind = RecordKind | ChangeKind

export const RECORD_KINDS: RecordKind[] = ['pickup', 'dropoff', 'arrive', 'leave']
export const isRecordKind = (k: string): k is RecordKind => (RECORD_KINDS as string[]).includes(k)

export const CHECK_LABEL: Record<CheckKind, string> = {
  pickup: '乗った',
  dropoff: '送った',
  arrive: '来た',
  leave: '帰った',
  absent: '欠席',
  to_parent_pickup: '保護者が連れてくる',
  to_parent_dropoff: '保護者が迎えに来る',
}

/** 画面に出すチェックの状態 */
export type CheckView = {
  id: string
  kind: CheckKind
  /** 緑の印に出す時刻（'HH:MM'）。欠席などは null */
  shownTime: string | null
  /** 押したときの予定の時刻。予定がなく押した時刻を入れたときは null */
  plannedTime: string | null
  adjusted: boolean
  staffName: string | null
  note: string | null
  /** 取り消せるか。子・ユニット・日ごとに、いちばん新しい有効なチェックだけ取り消せる */
  canUndo: boolean
  /** 画面を開いている本人が押したものか（管理の担当でない人は、自分が押したものだけ取り消せる） */
  byMe: boolean
}

/** 未チェックを数え始める日（スタッフ LINE のボタンを使い始めた日） */
export const LIFF_CHECK_START_DATE = '2026-12-10'

/** liff_attendance_checks の行 */
export type CheckRow = {
  id: string
  child_id: string
  unit_id: string
  date: string
  kind: CheckKind
  slot: TransportSlot | null
  shown_time: string | null
  planned_time: string | null
  adjusted: boolean
  note: string | null
  staff_member_id: string | null
  user_id: string | null
  before: Record<string, unknown> | null
  created_at: string
  undone_at: string | null
  undone_by: string | null
}

export const CHECK_SELECT =
  'id, child_id, unit_id, date, kind, slot, shown_time, planned_time, adjusted, note, ' +
  'staff_member_id, user_id, before, created_at, undone_at, undone_by'

export function toCheckView(row: CheckRow, staffName?: string | null, canUndo = false, byMe = false): CheckView {
  return {
    canUndo,
    byMe,
    id: row.id,
    kind: row.kind,
    shownTime: hhmm(row.shown_time),
    plannedTime: hhmm(row.planned_time),
    adjusted: row.adjusted,
    staffName: staffName ?? null,
    note: row.note,
  }
}

/** daily_attendance のうち、チェックが読み書きする列 */
export type CheckAttendance = {
  id?: string
  status?: string | null
  pickup_type?: string | null
  absence_reason?: string | null
  basic_service?: boolean | null
  pickup_departure_time?: string | null
  pickup_arrival_time?: string | null
  dropoff_departure_time?: string | null
  dropoff_arrival_time?: string | null
  daytime_pickup_departure_time?: string | null
  daytime_pickup_arrival_time?: string | null
  daytime_dropoff_departure_time?: string | null
  daytime_dropoff_arrival_time?: string | null
  pickup_driver_member_id?: string | null
  pickup_vehicle_id?: string | null
  dropoff_driver_member_id?: string | null
  dropoff_vehicle_id?: string | null
  daytime_pickup_driver_member_id?: string | null
  daytime_pickup_vehicle_id?: string | null
  daytime_dropoff_driver_member_id?: string | null
  daytime_dropoff_vehicle_id?: string | null
  service_start_time?: string | null
  service_end_time?: string | null
  check_in_time?: string | null
  check_out_time?: string | null
  daytime_support?: boolean | null
  daytime_support_start_time?: string | null
  daytime_support_end_time?: string | null
  daytime_morning_start_time?: string | null
  daytime_morning_end_time?: string | null
}

export const CHECK_ATTENDANCE_SELECT =
  'id, status, pickup_type, absence_reason, basic_service, ' +
  'pickup_departure_time, pickup_arrival_time, dropoff_departure_time, dropoff_arrival_time, ' +
  'daytime_pickup_departure_time, daytime_pickup_arrival_time, daytime_dropoff_departure_time, daytime_dropoff_arrival_time, ' +
  'pickup_driver_member_id, pickup_vehicle_id, dropoff_driver_member_id, dropoff_vehicle_id, ' +
  'daytime_pickup_driver_member_id, daytime_pickup_vehicle_id, daytime_dropoff_driver_member_id, daytime_dropoff_vehicle_id, ' +
  'service_start_time, service_end_time, check_in_time, check_out_time, ' +
  'daytime_support, daytime_support_start_time, daytime_support_end_time, ' +
  'daytime_morning_start_time, daytime_morning_end_time'

/** その日の予約の送迎時刻（利用計画が無い子の予定） */
export type CheckReservation = { pickup_time?: string | null; dropoff_time?: string | null } | null

/** 'HH:MM:SS' / 'HH:MM' を 'HH:MM' に。空・00:00 は null */
export function hhmm(v: string | null | undefined): string | null {
  if (!v) return null
  const s = String(v).slice(0, 5)
  return s === '00:00' ? null : s
}

const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

/** 'HH:MM' の差（分） */
export function minutesBetween(from: string, to: string): number {
  return minutesOf(to) - minutesOf(from)
}

/** 予定がまったく無いときに使う、押した時刻（5分単位に切り捨て） */
export function nowRounded(nowHHMM: string): string {
  const m = Math.floor(minutesOf(nowHHMM) / 5) * 5
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

function widenPickupType(current: string | null | undefined, direction: 'pickup' | 'dropoff'): string {
  const own = direction === 'pickup' ? 'pickup_only' : 'dropoff_only'
  const other = direction === 'pickup' ? 'dropoff_only' : 'pickup_only'
  return current === 'both' || current === other ? 'both' : own
}

/** 送迎区分から1つの向きを外す（送迎管理で向きを外したときと同じ・clearTransportDirection） */
export function narrowPickupType(current: string | null | undefined, direction: 'pickup' | 'dropoff'): string {
  const c = current ?? 'none'
  if (direction === 'pickup') return c === 'both' ? 'dropoff_only' : c === 'pickup_only' ? 'none' : c
  return c === 'both' ? 'pickup_only' : c === 'dropoff_only' ? 'none' : c
}

/** 朝の日中一時がある日か（お迎えの到着＝朝の開始・@/lib/daytime-morning） */
function hasMorning(att: CheckAttendance | null | undefined): boolean {
  return !!att?.daytime_support && att?.basic_service !== false && !!hhmm(att?.daytime_morning_start_time)
}

/** その押し方で時刻を入れる列（出発・到着・利用開始または終了）。直すときはこれをいっしょにずらす */
export function timeColumnsOf(kind: RecordKind, slot: TransportSlot, att: CheckAttendance | null | undefined): string[] {
  const daytime = slot === 'daytime'
  switch (kind) {
    case 'pickup':
      return daytime
        ? ['daytime_pickup_departure_time', 'daytime_pickup_arrival_time', hasMorning(att) ? 'daytime_morning_start_time' : 'daytime_support_start_time']
        : ['pickup_departure_time', 'pickup_arrival_time', 'service_start_time', 'check_in_time']
    case 'dropoff':
      return daytime
        ? ['daytime_dropoff_departure_time', 'daytime_dropoff_arrival_time', 'daytime_support_end_time']
        : ['dropoff_departure_time', 'dropoff_arrival_time', 'service_end_time', 'check_out_time']
    case 'arrive':
      return daytime
        ? [hasMorning(att) ? 'daytime_morning_start_time' : 'daytime_support_start_time']
        : ['service_start_time', 'check_in_time']
    case 'leave':
      return daytime ? ['daytime_support_end_time'] : ['service_end_time', 'check_out_time']
  }
}

/** 緑の印に出す時刻の列（乗った＝お迎え出発、送った＝お送り到着、来た／帰った＝利用開始／終了） */
export function shownColumnOf(kind: RecordKind, slot: TransportSlot, att: CheckAttendance | null | undefined): string {
  const cols = timeColumnsOf(kind, slot, att)
  return kind === 'dropoff' ? cols[1] : cols[0]
}

export type RecordPlan = {
  slot: TransportSlot
  /** daily_attendance に書く値 */
  patch: Record<string, unknown>
  /** 行を新しく作るときに足す予定の値（利用時間・日中一時） */
  insertDefaults: Record<string, unknown>
  shownTime: string
  /** 予定の時刻（予定がなく押した時刻を入れたときは null） */
  plannedTime: string | null
}

/**
 * 「乗った・送った・来た・帰った」で daily_attendance に入れる値を決める。
 * att はその日の記録（無ければ null）、plan は利用の予定、rsv はその日の予約（計画が無い子の予定）。
 * nowHHMM は予定の時刻がどこにも無いときだけ使う（5分単位に切り捨て）。
 */
export function buildRecordPlan(
  kind: RecordKind,
  att: CheckAttendance | null,
  plan: ScheduleDefaults | null,
  rsv: CheckReservation,
  nowHHMM: string
): RecordPlan | { error: string } {
  const direction = kind === 'pickup' || kind === 'arrive' ? 'pickup' : 'dropoff'
  const slot = resolveSlotFor(direction, att, plan)
  const plannedPickup = hhmm(plan?.pickupTime) ?? hhmm(rsv?.pickup_time)
  const plannedDropoff = hhmm(plan?.dropoffTime) ?? hhmm(rsv?.dropoff_time)
  const plannedStart = hhmm(plan?.serviceStartTime) ?? (plannedPickup ? shiftTime(plannedPickup, 10) : null)
  const plannedEnd = hhmm(plan?.serviceEndTime) ?? plannedDropoff
  const now = nowRounded(nowHHMM)
  const cols = timeColumnsOf(kind, slot, att)
  const get = (col: string) => hhmm((att as Record<string, string | null | undefined> | null)?.[col])

  const patch: Record<string, unknown> = { status: 'attended', absence_reason: null }
  let shownTime: string
  let plannedTime: string | null

  if (kind === 'pickup' || kind === 'dropoff') {
    const [depCol, arrCol] = cols
    let dep = get(depCol)
    let arr = get(arrCol)
    let usedNow = false
    if (!dep && !arr) dep = kind === 'pickup' ? plannedPickup : plannedDropoff
    if (!dep && arr) dep = shiftTime(arr, -10)
    if (!dep) {
      dep = now
      usedNow = true
    }
    if (!arr) arr = shiftTime(dep, 10)
    if (!arr) return { error: '時刻が日をまたぐため入れられません。出席管理で入れてください' }
    patch[depCol] = dep
    patch[arrCol] = arr
    // 利用開始＝お迎えの到着 / 利用終了＝お送りの出発
    for (const c of cols.slice(2)) patch[c] = kind === 'pickup' ? arr : dep
    if (slot === 'daytime' && !att?.daytime_support) patch.daytime_support = true
    // お迎え・お送りは1日1回。反対の欄（放デイ／日中一時）に時刻が残っていると送迎加算が二重に立つので空にする
    // （送迎管理の saveTransportRecord と同じ。運転手・車の列はさわらない）
    const otherPrefix =
      kind === 'pickup'
        ? slot === 'daytime' ? 'pickup' : 'daytime_pickup'
        : slot === 'daytime' ? 'dropoff' : 'daytime_dropoff'
    for (const c of [`${otherPrefix}_departure_time`, `${otherPrefix}_arrival_time`]) {
      if (get(c)) patch[c] = null
    }
    patch.pickup_type = widenPickupType(att?.pickup_type, direction)
    shownTime = kind === 'pickup' ? dep : arr
    plannedTime = usedNow ? null : shownTime
  } else {
    const col = cols[0]
    let t = get(col)
    if (!t && kind === 'arrive' && slot === 'basic') t = get('check_in_time')
    if (!t && kind === 'leave' && slot === 'basic') t = get('check_out_time')
    if (!t) {
      t = slot === 'daytime'
        ? kind === 'arrive' ? hhmm(plan?.daytimeSupportStartTime) : hhmm(plan?.daytimeSupportEndTime)
        : kind === 'arrive' ? plannedStart : plannedEnd
    }
    let usedNow = false
    if (!t) {
      t = now
      usedNow = true
    }
    for (const c of cols) patch[c] = t
    if (slot === 'daytime' && !att?.daytime_support) patch.daytime_support = true
    shownTime = t
    plannedTime = usedNow ? null : t
  }

  // 行を新しく作るときは、予定の利用時間・日中一時も入れる（「出席なのに時間が空」を作らない）
  // 計画があっても開始・終わりが空なら、お迎え・お送りの予定から補う
  const insertDefaults: Record<string, unknown> = plan ? scheduleDefaultsToAttendanceFields(plan) : {}
  if (!insertDefaults.service_start_time && plannedStart) {
    Object.assign(insertDefaults, { service_start_time: plannedStart, check_in_time: plannedStart })
  }
  if (!insertDefaults.service_end_time && plannedEnd) {
    Object.assign(insertDefaults, { service_end_time: plannedEnd, check_out_time: plannedEnd })
  }
  for (const k of Object.keys(insertDefaults)) if (insertDefaults[k] == null) delete insertDefaults[k]

  // 今ある行に書くときも、出席にして時間が空になる場合は予定の利用時間で補う
  if (att) {
    const next = { ...att, ...patch } as CheckAttendance
    if (isAttendedWithoutTime(next)) {
      const fill: Record<string, unknown> = {}
      if (next.basic_service !== false) {
        if (!hhmm(next.service_start_time ?? next.check_in_time) && plannedStart) {
          fill.service_start_time = plannedStart
          fill.check_in_time = plannedStart
        }
        if (!hhmm(next.service_end_time ?? next.check_out_time) && plannedEnd) {
          fill.service_end_time = plannedEnd
          fill.check_out_time = plannedEnd
        }
      } else {
        if (!hhmm(next.daytime_support_start_time) && plan?.daytimeSupportStartTime) {
          fill.daytime_support_start_time = hhmm(plan.daytimeSupportStartTime)
        }
        if (!hhmm(next.daytime_support_end_time) && plan?.daytimeSupportEndTime) {
          fill.daytime_support_end_time = hhmm(plan.daytimeSupportEndTime)
        }
      }
      Object.assign(patch, fill)
    }
  }

  return { slot, patch, insertDefaults, shownTime, plannedTime }
}

/** 押す前の値（patch の列だけ）。取り消しで戻す */
export function beforeOf(att: CheckAttendance, patch: Record<string, unknown>): Record<string, unknown> {
  const before: Record<string, unknown> = {}
  for (const k of Object.keys(patch)) before[k] = (att as Record<string, unknown>)[k] ?? null
  return before
}

/**
 * 時刻を直す：その押し方で入れた列を、直した分だけいっしょにずらす。
 * 戻り値は daily_attendance に書く値。日をまたぐときは error。
 */
export function buildAdjustPatch(
  kind: RecordKind,
  slot: TransportSlot,
  att: CheckAttendance,
  currentShown: string,
  nextShown: string
): { patch: Record<string, string> } | { error: string } {
  const delta = minutesBetween(currentShown, nextShown)
  const patch: Record<string, string> = {}
  for (const col of timeColumnsOf(kind, slot, att)) {
    const v = hhmm((att as Record<string, string | null | undefined>)[col])
    if (!v) continue
    const moved = shiftTime(v, delta)
    if (!moved) return { error: '時刻が日をまたぐため直せません' }
    patch[col] = moved
  }
  return { patch }
}

/** 欠席にしたときに空にする列（出席管理の欠席・@/lib/usage-day の ABSENT_CLEARED_FIELDS と同じ） */
export const ABSENT_COLUMNS = [
  'pickup_departure_time', 'pickup_arrival_time', 'dropoff_departure_time', 'dropoff_arrival_time',
  'service_start_time', 'service_end_time', 'check_in_time', 'check_out_time',
  'daytime_support', 'daytime_support_start_time', 'daytime_support_end_time',
  'daytime_morning_start_time', 'daytime_morning_end_time',
  'daytime_pickup_departure_time', 'daytime_pickup_arrival_time',
  'daytime_dropoff_departure_time', 'daytime_dropoff_arrival_time',
  'daytime_pickup_driver_member_id', 'daytime_pickup_vehicle_id',
  'daytime_dropoff_driver_member_id', 'daytime_dropoff_vehicle_id',
  'pickup_driver_member_id', 'pickup_vehicle_id', 'dropoff_driver_member_id', 'dropoff_vehicle_id',
] as const

/** 保護者の送り迎えに変えるときに空にする、その向きの送迎の列（放デイ・日中一時の両方。clearTransportDirection と同じ） */
export function directionColumns(direction: 'pickup' | 'dropoff'): string[] {
  return ['', 'daytime_'].flatMap((p) => [
    `${p}${direction}_departure_time`,
    `${p}${direction}_arrival_time`,
    `${p}${direction}_driver_member_id`,
    `${p}${direction}_vehicle_id`,
  ])
}

// =====================================================
// 未チェックの数え方（パソコンの出席管理と LINE の全体タブで同じ）
// =====================================================

/** その日に要るチェック。便に入っている向きは乗った／送った、入っていない向きは来た／帰った */
export function neededKinds(inPickupTrip: boolean, inDropoffTrip: boolean): RecordKind[] {
  return [inPickupTrip ? 'pickup' : 'arrive', inDropoffTrip ? 'dropoff' : 'leave']
}

/** その押し方の時刻が記録に入っているか（パソコンで入れた・直した分を「PC で入力」とみなす） */
function hasRecordedTime(kind: RecordKind, att: CheckAttendance): boolean {
  switch (kind) {
    case 'pickup':
      return !!(hhmm(att.pickup_arrival_time) || hhmm(att.daytime_pickup_arrival_time))
    case 'dropoff':
      return !!(hhmm(att.dropoff_arrival_time) || hhmm(att.daytime_dropoff_arrival_time))
    case 'arrive':
      return !!(hhmm(att.service_start_time ?? att.check_in_time) || hhmm(att.daytime_support_start_time) || hhmm(att.daytime_morning_start_time))
    case 'leave':
      return !!(hhmm(att.service_end_time ?? att.check_out_time) || hhmm(att.daytime_support_end_time))
  }
}

/**
 * チェックが今の記録と合っているか（合わない古いチェックは有効として扱わない）。
 *  - 欠席：記録が欠席のときだけ
 *  - 保護者の送り迎え：その向きの便にもう戻っていなければ
 *  - 乗った・送った・来た・帰った：記録の行があり、欠席でないとき
 * tripDirs はその子・ユニットが便に入っている向き。
 */
export function isCheckConsistent(
  kind: CheckKind,
  att: CheckAttendance | null | undefined,
  tripDirs: Set<string>
): boolean {
  if (kind === 'absent') return att?.status === 'absent'
  if (kind === 'to_parent_pickup') return !tripDirs.has('pickup')
  if (kind === 'to_parent_dropoff') return !tripDirs.has('dropoff')
  return !!att && att.status !== 'absent'
}

/** 有効なチェックのうち、取り消せる（いちばん新しい）もの */
export function newestCheck<T extends { created_at: string }>(checks: T[]): T | null {
  let best: T | null = null
  for (const c of checks) if (!best || c.created_at > best.created_at) best = c
  return best
}

/**
 * その押し方の予定の時刻（乗った＝お迎え出発、送った＝お送り到着、来た＝利用開始、帰った＝利用終了）。
 * 予定がなければ null。今日の未チェックは、この時刻を過ぎたものだけ数える。
 */
export function plannedTimeOf(
  kind: RecordKind,
  att: CheckAttendance | null | undefined,
  plan: ScheduleDefaults | null | undefined,
  rsv: CheckReservation
): string | null {
  const r = buildRecordPlan(kind, att ?? null, plan ?? null, rsv, '00:00')
  return 'error' in r ? null : r.plannedTime
}

/** 'line'＝LINE で押した / 'pc'＝パソコンで入力 / 'upcoming'＝今日でまだ予定の時刻前 / 'missing'＝未チェック */
export type NeedState = 'line' | 'pc' | 'upcoming' | 'missing'

export type CheckProgress = {
  needs: { kind: RecordKind; state: NeedState }[]
  /** 欠けているチェックの数 */
  missing: number
  /** LINE で押されたものがあるか */
  anyLine: boolean
  /** パソコンで入力されたもの（LINE を使わずに確定）があるか */
  anyPc: boolean
}

export type ProgressWhen = {
  /** その記録の日 */
  date: string
  /** 今日（日本時間） */
  today: string
  /** 今の時刻（日本時間 'HH:MM'） */
  nowHHMM: string
  /** 押し方ごとの予定の時刻（plannedTimeOf） */
  plannedTime: (kind: RecordKind) => string | null
}

/**
 * 1人（1ユニット）のチェックの進み具合。欠席の子と、数えない日（使い始めの日より前・先の日）は null。
 * LINE で押されていなくても、出席（status='attended'）で該当の時刻が入っていれば
 * パソコンで入力したものとして未チェックにしない（二重に責めない）。
 * 予定（status='scheduled'）の行に送迎管理が入れた時刻は、実績ではないので数えない。
 * 今日は、その押し方の予定の時刻を過ぎたものだけ未チェックにする（予定の時刻がなければ数える）。
 * パソコンの出席管理と LINE の全体タブで同じ関数を使う。
 */
export function checkProgress(
  needs: RecordKind[],
  activeKinds: Set<string>,
  att: CheckAttendance | null | undefined,
  when?: ProgressWhen
): CheckProgress | null {
  if (att?.status === 'absent') return null
  if (when && (when.date < LIFF_CHECK_START_DATE || when.date > when.today)) return null
  const list = needs.map((kind) => {
    let state: NeedState = activeKinds.has(kind)
      ? 'line'
      : att?.status === 'attended' && hasRecordedTime(kind, att)
      ? 'pc'
      : 'missing'
    if (state === 'missing' && when && when.date === when.today) {
      const planned = when.plannedTime(kind)
      if (planned && planned > when.nowHHMM) state = 'upcoming'
    }
    return { kind, state }
  })
  return {
    needs: list,
    missing: list.filter((n) => n.state === 'missing').length,
    anyLine: list.some((n) => n.state === 'line'),
    anyPc: list.some((n) => n.state === 'pc'),
  }
}

/** 今の日本時間（'HH:MM'。0時台は '00'） */
export function nowJstHHMM(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(now)
    .slice(0, 5)
}

/** 時刻を直すときに受け付ける形（時 00〜23・分は5の倍数） */
export function isAdjustableTime(t: string): boolean {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t)
  return !!m && Number(m[2]) % 5 === 0
}

/**
 * 時刻を直す画面の −5分／＋5分。5分きざみでない時刻（16:42）は、最初の1回で5分の目にそろえる
 * （−なら切り下げて 16:40、＋なら切り上げて 16:45）。00:00〜23:55 の外へは動かさない（null）。
 */
export function stepAdjustTime(value: string, delta: -5 | 5): string | null {
  const m = /^(\d{2}):(\d{2})/.exec(value)
  if (!m) return null
  const mins = Number(m[1]) * 60 + Number(m[2])
  const rem = mins % 5
  const next = rem === 0 ? mins + delta : delta < 0 ? mins - rem : mins + (5 - rem)
  if (next < 0 || next > 23 * 60 + 55) return null
  return `${String(Math.floor(next / 60)).padStart(2, '0')}:${String(next % 60).padStart(2, '0')}`
}
