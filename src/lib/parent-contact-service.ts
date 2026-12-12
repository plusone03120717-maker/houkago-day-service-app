/**
 * 保護者の利用連絡のサービス区分（放デイ / 日中一時 / 両方）。
 *
 * 区分は保護者に選ばせない。日中一時支援を使えるかどうかは受給者証と支給量の残りで
 * 決まるもので、保護者はその判断材料を持っていないため、施設が承認するときに割り振る。
 * 保護者が送るのは「利用したい時間」と「送迎の希望」だけ。
 *
 * 同じ日に放デイと日中一時の両方を使う日（学校休業日など）は 'both' として扱い、
 * それぞれの時間を分けて持つ。時間帯が重なると送迎加算・請求が二重に立つため、
 * 重なりは validateAssignment で弾く。
 *
 * サーバー・クライアントの両方から使うので、Supabase などの依存は持たせない。
 */

import { morningSegmentError } from '@/lib/daytime-morning'

export type ServiceAssignmentType = 'regular' | 'daytime_support' | 'both'

export const SERVICE_ASSIGNMENT_TYPES: ServiceAssignmentType[] = [
  'regular',
  'daytime_support',
  'both',
]

export const SERVICE_ASSIGNMENT_LABELS: Record<ServiceAssignmentType, string> = {
  regular: '放デイ',
  daytime_support: '日中一時',
  both: '放デイ＋日中一時',
}

/** バッジの配色。画面をまたいで同じ色で出す */
export const SERVICE_ASSIGNMENT_BADGE: Record<ServiceAssignmentType, string> = {
  regular: 'bg-green-100 text-green-700',
  daytime_support: 'bg-orange-100 text-orange-600',
  both: 'bg-purple-100 text-purple-700',
}

/** 施設が割り振った区分と、それぞれの時間 */
export type ServiceAssignment = {
  serviceType: ServiceAssignmentType
  /** 放デイの時間。日中一時だけの日は null */
  serviceStartTime: string | null
  serviceEndTime: string | null
  /** 日中一時の時間。放デイだけの日は null */
  daytimeStartTime: string | null
  daytimeEndTime: string | null
  /**
   * 朝の日中一時（放デイの前にもう1回使う分・@/lib/daytime-morning）。
   * 放デイ＋日中一時（'both'）で、日中一時が放デイのあとの日だけ。なければ null か省略
   */
  morningStartTime?: string | null
  morningEndTime?: string | null
  /**
   * 予定を入れる教室（ユニット）。承認画面で「英会話」か「放デイ」かを選んだときだけ入る。
   * 未指定なら、その日の予定・利用計画・所属から自動で決める（resolveUnitId）。
   * 英会話も請求上は放デイだが、承認画面で「放デイ」を押すと紛らわしいため分けて選ばせる
   */
  unitId?: string | null
}

/** 承認画面で「英会話」として別に選ばせる教室の名前（units.name） */
export const ENGLISH_UNIT_NAME = '英会話'

/** 割り振りを読み出すのに必要な列。連絡の行をそのまま渡せる */
export type AssignmentSource = {
  service_type: ServiceAssignmentType
  /** 保護者が希望した利用時間（施設の割り振りではない） */
  service_start_time: string | null
  service_end_time: string | null
  assigned_service_start_time: string | null
  assigned_service_end_time: string | null
  assigned_daytime_start_time: string | null
  assigned_daytime_end_time: string | null
  /** 承認で決めた朝の日中一時（migration 194）。読んでいない画面では省略 */
  assigned_daytime_morning_start_time?: string | null
  assigned_daytime_morning_end_time?: string | null
}

/** select に足す列。PARENT_CONTACT_COLUMNS などから使う */
export const SERVICE_ASSIGNMENT_COLUMNS =
  'assigned_service_start_time, assigned_service_end_time, ' +
  'assigned_daytime_start_time, assigned_daytime_end_time, ' +
  'assigned_daytime_morning_start_time, assigned_daytime_morning_end_time'

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** DBの time 型（HH:MM:SS）を HH:MM に切り詰める。未設定・空文字は null */
export function toHhmm(v: string | null | undefined): string | null {
  if (!v) return null
  return v.slice(0, 5)
}

/**
 * 保存されている割り振りを取り出す。
 *
 * まだ割り振られていない連絡（assigned_* が空）は、保護者の希望時間をそのまま
 * その区分の時間として扱う。承認画面を開いたときの初期値もこれで決まる。
 * 'both' だけは切り替え時刻を施設が決めない限り確定しないので、空のまま返す。
 */
export function resolveAssignment(c: AssignmentSource): ServiceAssignment {
  const wishStart = toHhmm(c.service_start_time)
  const wishEnd = toHhmm(c.service_end_time)

  if (c.service_type === 'both') {
    return {
      serviceType: 'both',
      serviceStartTime: toHhmm(c.assigned_service_start_time),
      serviceEndTime: toHhmm(c.assigned_service_end_time),
      daytimeStartTime: toHhmm(c.assigned_daytime_start_time),
      daytimeEndTime: toHhmm(c.assigned_daytime_end_time),
      morningStartTime: toHhmm(c.assigned_daytime_morning_start_time),
      morningEndTime: toHhmm(c.assigned_daytime_morning_end_time),
    }
  }

  if (c.service_type === 'daytime_support') {
    return {
      serviceType: 'daytime_support',
      serviceStartTime: null,
      serviceEndTime: null,
      daytimeStartTime: toHhmm(c.assigned_daytime_start_time) ?? wishStart,
      daytimeEndTime: toHhmm(c.assigned_daytime_end_time) ?? wishEnd,
    }
  }

  return {
    serviceType: 'regular',
    serviceStartTime: toHhmm(c.assigned_service_start_time) ?? wishStart,
    serviceEndTime: toHhmm(c.assigned_service_end_time) ?? wishEnd,
    daytimeStartTime: null,
    daytimeEndTime: null,
  }
}

/**
 * 承認画面で区分を切り替えたときの初期値。
 *
 * 'both' は「放デイ → 切りかえ → 日中一時」がふつうの形（2026-11-17 依頼主）。
 * 切りかえ（switchTime）は学校のある日 16:30・休みの日 16:00（@/lib/daytime-switch）を
 * 呼ぶ側が渡す。希望の時間の中に切りかえが入るときは、放デイ＝希望の開始〜切りかえ、
 * 日中一時＝切りかえ〜希望の終わりで4つの時刻を入れる。
 * 入らないとき（切りかえを渡さない・希望の時間が短いなど）は、前の決め方のまま
 * 希望の始まりを日中一時の開始、終わりを放デイの終了に当て、切りかえは空にして施設に決めてもらう。
 */
export function defaultAssignment(
  c: AssignmentSource,
  serviceType: ServiceAssignmentType,
  switchTime?: string | null
): ServiceAssignment {
  const wishStart = toHhmm(c.service_start_time)
  const wishEnd = toHhmm(c.service_end_time)
  const stored = resolveAssignment({ ...c, service_type: serviceType })

  if (serviceType === 'both') {
    const nothingStored =
      !stored.serviceStartTime && !stored.serviceEndTime && !stored.daytimeStartTime && !stored.daytimeEndTime
    if (nothingStored && switchTime && wishStart && wishEnd && wishStart < switchTime && switchTime < wishEnd) {
      return {
        serviceType: 'both',
        serviceStartTime: wishStart,
        serviceEndTime: switchTime,
        daytimeStartTime: switchTime,
        daytimeEndTime: wishEnd,
      }
    }
    return {
      serviceType: 'both',
      serviceStartTime: stored.serviceStartTime,
      serviceEndTime: stored.serviceEndTime ?? wishEnd,
      daytimeStartTime: stored.daytimeStartTime ?? wishStart,
      daytimeEndTime: stored.daytimeEndTime,
      morningStartTime: stored.morningStartTime ?? null,
      morningEndTime: stored.morningEndTime ?? null,
    }
  }
  return stored
}

/** 出席記録（daily_attendance）のうち、割り振りに関わる列 */
export type AttendanceAssignmentSource = {
  basic_service: boolean
  service_start_time: string | null
  service_end_time: string | null
  daytime_support: boolean
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  /** 朝の日中一時（migration 194）。読んでいない画面では省略 */
  daytime_morning_start_time?: string | null
  daytime_morning_end_time?: string | null
}

/**
 * その日の出席記録から、いま入っている割り振りを読み取る。
 *
 * 承認画面の初期値に使う。すでにスタッフが出席管理で予定を入れている日を
 * 承認するときに、画面が保護者の希望時間しか映していないと、
 * 承認した拍子にスタッフの入力を書き換えてしまうため。
 * まだ何も入っていない記録では null を返し、連絡側の値を使わせる。
 */
export function attendanceToAssignment(
  att: AttendanceAssignmentSource | null | undefined
): ServiceAssignment | null {
  if (!att) return null
  const hasAny =
    att.daytime_support ||
    att.service_start_time ||
    att.service_end_time ||
    att.daytime_support_start_time ||
    att.daytime_support_end_time
  if (!hasAny) return null

  const both = att.daytime_support && att.basic_service
  return {
    serviceType: att.daytime_support
      ? att.basic_service ? 'both' : 'daytime_support'
      : 'regular',
    serviceStartTime: toHhmm(att.service_start_time),
    serviceEndTime: toHhmm(att.service_end_time),
    daytimeStartTime: toHhmm(att.daytime_support_start_time),
    daytimeEndTime: toHhmm(att.daytime_support_end_time),
    morningStartTime: both ? toHhmm(att.daytime_morning_start_time) : null,
    morningEndTime: both ? toHhmm(att.daytime_morning_end_time) : null,
  }
}

/**
 * いまの割り振り（区分は施設が決めたもの）に、保護者が希望した時刻を当てはめる。
 *
 * 予定の変更の連絡で、いまの予定の時刻を初期値にしたままだと、
 * そのまま承認したとき希望が反映されず元の時刻が残る（2026-10 に実際に起きた）。
 * 区分は施設が決めたものを引き継ぎ、時刻だけ希望に替える。
 *
 * 'both' は、いまの切りかえ時刻がご希望の時間の中にあれば、それを残して
 * 先のサービスの開始と後のサービスの終了だけを希望に替える
 * （11/5 森田歩くん：希望 14:30〜17:30 → 15:10〜17:45 のまま承認された）。
 *
 * いまの切りかえ時刻がご希望の時間の外にあるときは、その日の切りかえの既定
 * （daySwitch：学校のある日 16:30・休みの日 16:00）で分け直す。
 * それでも分けられない（希望がまるごと切りかえの前・後にある）ときは、
 * 切りかえの前なら放デイだけ、後なら日中一時だけにする。
 * 以前はここで何もせず元の時刻を残していたため、いつもは平日の形（15:10〜・16:30 切りかえ）の子の
 * 祝日の 10:00〜16:00 の連絡が、元の時刻のまま承認された（2026-11-22 幡野奏向くん 11/23）。
 */
export function fitRequestedTimes(
  a: ServiceAssignment,
  requestedStart: string | null,
  requestedEnd: string | null,
  daySwitch?: string | null
): ServiceAssignment {
  const start = toHhmm(requestedStart)
  const end = toHhmm(requestedEnd)
  if (a.serviceType === 'daytime_support') {
    return { ...a, daytimeStartTime: start ?? a.daytimeStartTime, daytimeEndTime: end ?? a.daytimeEndTime }
  }
  if (a.serviceType === 'regular') {
    return { ...a, serviceStartTime: start ?? a.serviceStartTime, serviceEndTime: end ?? a.serviceEndTime }
  }
  if (!a.serviceStartTime || !a.serviceEndTime || !a.daytimeStartTime || !a.daytimeEndTime) return a
  if (hasMorning(a)) return fitMorningDay(a, start, end, daySwitch)
  const basicFirst = a.serviceStartTime <= a.daytimeStartTime
  const currentSwitch = basicFirst ? a.serviceEndTime : a.daytimeEndTime
  const newStart = start ?? (basicFirst ? a.serviceStartTime : a.daytimeStartTime)
  const newEnd = end ?? (basicFirst ? a.daytimeEndTime : a.serviceEndTime)
  if (!(newStart < newEnd)) return a

  const splitAt = (sw: string): ServiceAssignment =>
    basicFirst
      ? { ...a, serviceStartTime: newStart, serviceEndTime: sw, daytimeStartTime: sw, daytimeEndTime: newEnd }
      : { ...a, daytimeStartTime: newStart, daytimeEndTime: sw, serviceStartTime: sw, serviceEndTime: newEnd }
  const inside = (sw: string): boolean => newStart < sw && sw < newEnd
  if (inside(currentSwitch)) return splitAt(currentSwitch)
  const sw = toHhmm(daySwitch) ?? currentSwitch
  if (inside(sw)) return splitAt(sw)

  // 希望の時間がまるごと切りかえの前か後ろにある。前にあるのは先のサービスだけ
  const onFirstSide = newEnd <= sw
  const basicOnly = onFirstSide === basicFirst
  return basicOnly
    ? { ...a, serviceType: 'regular', serviceStartTime: newStart, serviceEndTime: newEnd, daytimeStartTime: null, daytimeEndTime: null }
    : { ...a, serviceType: 'daytime_support', serviceStartTime: null, serviceEndTime: null, daytimeStartTime: newStart, daytimeEndTime: newEnd }
}

/** 割り振りに朝の日中一時が入っているか */
export function hasMorning(a: ServiceAssignment): boolean {
  return a.serviceType === 'both' && !!a.morningStartTime && !!a.morningEndTime
}

/**
 * 朝の日中一時がある日（日中一時 → 放デイ → 日中一時）に、ご希望の時刻を当てはめる。
 * 朝の開始と夕方の終わりだけを希望に替え、朝の終わり・放デイ・切りかえは残す。
 * 希望の開始が朝の分の中に入らない（放デイの開始より後）ときは朝の分をやめて、
 * 朝の分が無い日として当てはめ直す。
 * 希望の終わりがあとの日中一時の開始より前（例：9:00〜15:00）なら、あとの日中一時をやめて、
 * 朝の分を今までの日中一時の欄に移した「日中一時 → 放デイ」の日にする（朝の分を放デイに数えない）
 */
function fitMorningDay(
  a: ServiceAssignment,
  start: string | null,
  end: string | null,
  daySwitch?: string | null
): ServiceAssignment {
  const newStart = start ?? a.morningStartTime!
  const newEnd = end ?? a.daytimeEndTime!
  const withoutMorning: ServiceAssignment = { ...a, morningStartTime: null, morningEndTime: null }
  if (newStart >= a.morningEndTime!) {
    return fitRequestedTimes(withoutMorning, start, end, daySwitch)
  }
  if (newEnd <= a.daytimeStartTime!) {
    const hdStart = a.serviceStartTime ?? a.morningEndTime!
    if (newEnd > hdStart) {
      return { ...withoutMorning, daytimeStartTime: newStart, daytimeEndTime: a.morningEndTime!, serviceStartTime: hdStart, serviceEndTime: newEnd }
    }
    // 希望が朝の分の中で終わる：その日は日中一時だけ
    return { ...withoutMorning, serviceType: 'daytime_support', serviceStartTime: null, serviceEndTime: null, daytimeStartTime: newStart, daytimeEndTime: newEnd }
  }
  return { ...a, morningStartTime: newStart, daytimeEndTime: newEnd }
}

/**
 * 承認しようとしている割り振りが、保護者の希望の時間とずれているか。
 *
 * お迎えがある日は、記録の利用開始が希望（学校に着く時刻）の10分後になるので、
 * 希望どおり・10分後のどちらでも「ずれていない」とする。
 * 希望の時間が無い連絡は比べられないので false。
 */
export function differsFromRequest(
  a: ServiceAssignment,
  requestedStart: string | null,
  requestedEnd: string | null,
  usesPickup: boolean,
  shiftStart: (t: string) => string
): boolean {
  const start = toHhmm(requestedStart)
  const end = toHhmm(requestedEnd)
  if (!start && !end) return false
  const starts = [a.serviceStartTime, a.daytimeStartTime, hasMorning(a) ? a.morningStartTime : null]
    .filter((t): t is string => !!t).sort()
  const ends = [a.serviceEndTime, a.daytimeEndTime].filter((t): t is string => !!t).sort()
  if (start) {
    const ok = starts[0] === start || (usesPickup && starts[0] === shiftStart(start))
    if (!ok) return true
  }
  if (end && ends[ends.length - 1] !== end) return true
  return false
}

/** いつもの予定（利用計画・曜日ごとの設定・特定日の変更）から決まる、その日の時間 */
export type PlannedTimes = {
  serviceStartTime: string | null
  serviceEndTime: string | null
  daytimeSupport: boolean
  daytimeSupportStartTime: string | null
  daytimeSupportEndTime: string | null
}

/**
 * その日の出席記録が、いつもの予定から前もって作られただけのものか。
 *
 * 記録の時間がいつもの予定と同じなら、スタッフが手で入れた時刻ではない。
 * そうした記録を承認画面の初期値にすると、保護者が希望した時間が初期値に出ず、
 * そのまま承認すると希望が反映されない（2026-11-20、時間変更を承認したのに
 * 反映されないという問い合わせ）。この場合は初期値に記録を使わず、保護者の希望を使う。
 * いつもの予定と違う時間が入っていれば、スタッフの入力として今までどおり守る。
 */
export function isPremadeFromPlan(
  att: AttendanceAssignmentSource | null | undefined,
  plan: PlannedTimes | null | undefined
): boolean {
  if (!att || !plan) return false
  // 朝の日中一時はいつもの予定には無い。入っていればスタッフ（承認）が決めたもの
  if (att.daytime_morning_start_time || att.daytime_morning_end_time) return false
  const same = (a: string | null | undefined, b: string | null | undefined) => toHhmm(a) === toHhmm(b)
  if (!!att.daytime_support !== !!plan.daytimeSupport) return false
  if (!same(att.service_start_time, plan.serviceStartTime)) return false
  if (!same(att.service_end_time, plan.serviceEndTime)) return false
  if (att.daytime_support) {
    if (!same(att.daytime_support_start_time, plan.daytimeSupportStartTime)) return false
    if (!same(att.daytime_support_end_time, plan.daytimeSupportEndTime)) return false
  }
  return true
}

/** 割り振りを DB の列に落とす */
export function assignmentToColumns(a: ServiceAssignment) {
  return {
    service_type: a.serviceType,
    assigned_service_start_time: a.serviceStartTime,
    assigned_service_end_time: a.serviceEndTime,
    assigned_daytime_start_time: a.daytimeStartTime,
    assigned_daytime_end_time: a.daytimeEndTime,
    // 朝の日中一時は「両方」の日だけ。ほかの区分にしたら消す
    assigned_daytime_morning_start_time: hasMorning(a) ? a.morningStartTime : null,
    assigned_daytime_morning_end_time: hasMorning(a) ? a.morningEndTime : null,
  }
}

/** 割り振りの内容を確かめる。問題があればその理由を返す */
export function validateAssignment(a: ServiceAssignment): string | null {
  if (!SERVICE_ASSIGNMENT_TYPES.includes(a.serviceType)) {
    return 'サービス区分が正しくありません'
  }

  const times = [
    a.serviceStartTime, a.serviceEndTime, a.daytimeStartTime, a.daytimeEndTime,
    a.morningStartTime ?? null, a.morningEndTime ?? null,
  ]
  if (a.unitId != null && typeof a.unitId !== 'string') {
    return '教室の指定が正しくありません'
  }
  if (times.some((t) => t !== null && !TIME_RE.test(t))) {
    return '時刻の形式が正しくありません'
  }

  const basic = a.serviceStartTime && a.serviceEndTime
  const daytime = a.daytimeStartTime && a.daytimeEndTime
  if (basic && a.serviceStartTime! >= a.serviceEndTime!) {
    return '放デイの時間は終了を開始より後にしてください'
  }
  if (daytime && a.daytimeStartTime! >= a.daytimeEndTime!) {
    return '日中一時の時間は終了を開始より後にしてください'
  }

  if (a.serviceType === 'both') {
    // 両方の日は切り替え時刻が決まって初めて予定にできる。
    // 片方だけだと出席管理も請求もどちらの時間か判断できない。
    if (!basic || !daytime) {
      return '放デイと日中一時の時間をどちらも入力してください'
    }
    // 同じ時間帯に2つのサービスは立てられない。
    // 重なったまま反映すると送迎加算・利用者負担が二重に立つ。
    if (a.serviceStartTime! < a.daytimeEndTime! && a.daytimeStartTime! < a.serviceEndTime!) {
      return '放デイと日中一時の時間が重なっています'
    }
  }

  // 朝の日中一時（@/lib/daytime-morning）。片方だけ入っていても止める
  if (a.morningStartTime || a.morningEndTime) {
    if (a.serviceType !== 'both') return '朝の日中一時は「放デイ＋日中一時」の日にだけ入れられます'
    if (a.daytimeStartTime! < a.serviceEndTime!) {
      return '朝の日中一時は、あとの日中一時が放デイのあとにある日にだけ入れられます'
    }
    const morningError = morningSegmentError(
      a.morningStartTime, a.morningEndTime, a.serviceStartTime, a.daytimeStartTime
    )
    if (morningError) return morningError
  }

  return null
}

/** 割り振りの内容を1行で表す（「日中一時 9:00〜14:00 / 放デイ 14:00〜18:00」） */
export function describeAssignment(a: ServiceAssignment): string {
  const range = (s: string | null, e: string | null) =>
    s || e ? `${s ?? '—'}〜${e ?? '—'}` : '時間指定なし'

  if (a.serviceType === 'both') {
    // 朝の日中一時がある日は、使う順（日中一時 → 放デイ → 日中一時）に並べる
    if (hasMorning(a)) {
      return `日中一時 ${range(a.morningStartTime!, a.morningEndTime!)} / 放デイ ${range(a.serviceStartTime, a.serviceEndTime)} / 日中一時 ${range(a.daytimeStartTime, a.daytimeEndTime)}`
    }
    return `日中一時 ${range(a.daytimeStartTime, a.daytimeEndTime)} / 放デイ ${range(a.serviceStartTime, a.serviceEndTime)}`
  }
  if (a.serviceType === 'daytime_support') {
    return `日中一時 ${range(a.daytimeStartTime, a.daytimeEndTime)}`
  }
  return `放デイ ${range(a.serviceStartTime, a.serviceEndTime)}`
}
