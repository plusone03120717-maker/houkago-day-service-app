'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Trash2, Check, Copy, CalendarClock, Car, ChevronDown, ChevronUp } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import { addMinutes, TRANSPORT_TRAVEL_MINUTES } from '@/lib/transport-timing'
import { morningPickupTimes, morningSegmentError } from '@/lib/daytime-morning'

/** daily_attendance のうち送迎・日中一時に関わるカラム */
export type TransportRow = {
  basic_service: boolean
  /** 利用時間。check_in_time / check_out_time は同じ値を同期保存する（旧データ互換） */
  service_start_time: string | null
  service_end_time: string | null
  check_in_time: string | null
  check_out_time: string | null
  daytime_support: boolean
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  pickup_departure_time: string | null
  pickup_arrival_time: string | null
  pickup_driver_member_id: string | null
  pickup_vehicle_id: string | null
  dropoff_departure_time: string | null
  dropoff_arrival_time: string | null
  dropoff_driver_member_id: string | null
  dropoff_vehicle_id: string | null
  daytime_pickup_departure_time: string | null
  daytime_pickup_arrival_time: string | null
  daytime_pickup_driver_member_id: string | null
  daytime_pickup_vehicle_id: string | null
  daytime_dropoff_departure_time: string | null
  daytime_dropoff_arrival_time: string | null
  daytime_dropoff_driver_member_id: string | null
  daytime_dropoff_vehicle_id: string | null
  /** 朝の日中一時（放デイの前・@/lib/daytime-morning）。読んでいない行では省略 */
  daytime_morning_start_time?: string | null
  daytime_morning_end_time?: string | null
}

/** 利用スケジュール（usage_plans）から解決した当日の初期値。定義は共通ライブラリ側にある */
export type { ScheduleDefaults } from '@/lib/schedule-defaults'
import type { ScheduleDefaults } from '@/lib/schedule-defaults'

export type TransportFields = {
  basicService: boolean
  pickupDepartureTime: string
  pickupArrivalTime: string
  pickupDriverId: string
  pickupVehicleId: string
  dropoffDepartureTime: string
  dropoffArrivalTime: string
  dropoffDriverId: string
  dropoffVehicleId: string
  serviceStartTime: string
  serviceEndTime: string
  daytimeSupport: boolean
  daytimeSupportStartTime: string
  daytimeSupportEndTime: string
  daytimePickupDepartureTime: string
  daytimePickupArrivalTime: string
  daytimePickupDriverId: string
  daytimePickupVehicleId: string
  daytimeDropoffDepartureTime: string
  daytimeDropoffArrivalTime: string
  daytimeDropoffDriverId: string
  daytimeDropoffVehicleId: string
  /** 朝の日中一時（放デイの前にもう1回使う分）。放デイ＋日中一時の日だけ。なければ空文字 */
  daytimeMorningStartTime: string
  daytimeMorningEndTime: string
}

export type StaffMember = { id: string; name: string }
export type Vehicle = { id: string; name: string }

/** "16:30:00" → "16:30"。未設定・00:00 は空文字として扱う */
export function fmtTime(t: string | null | undefined): string {
  if (!t) return ''
  const hhmm = t.slice(0, 5)
  return hhmm === '00:00' ? '' : hhmm
}

// 送迎の時刻の計算は、保護者の利用連絡を承認したときにも同じものを使うので
// 共通ライブラリに置いてある（@/lib/transport-timing）
export { addMinutes } from '@/lib/transport-timing'

export function initFields(a: TransportRow, defaultEnd: string): TransportFields {
  return {
    basicService: a.basic_service ?? true,
    pickupDepartureTime: fmtTime(a.pickup_departure_time),
    pickupArrivalTime: fmtTime(a.pickup_arrival_time),
    pickupDriverId: a.pickup_driver_member_id ?? '',
    pickupVehicleId: a.pickup_vehicle_id ?? '',
    dropoffDepartureTime: fmtTime(a.dropoff_departure_time),
    dropoffArrivalTime: fmtTime(a.dropoff_arrival_time),
    dropoffDriverId: a.dropoff_driver_member_id ?? '',
    dropoffVehicleId: a.dropoff_vehicle_id ?? '',
    // 利用時間。旧データでは check_in_time / check_out_time にしか値がないことがある
    serviceStartTime: fmtTime(a.service_start_time) || fmtTime(a.check_in_time),
    serviceEndTime: fmtTime(a.service_end_time) || fmtTime(a.check_out_time) || defaultEnd,
    daytimeSupport: a.daytime_support ?? false,
    daytimeSupportStartTime: fmtTime(a.daytime_support_start_time),
    daytimeSupportEndTime: fmtTime(a.daytime_support_end_time),
    daytimePickupDepartureTime: fmtTime(a.daytime_pickup_departure_time),
    daytimePickupArrivalTime: fmtTime(a.daytime_pickup_arrival_time),
    daytimePickupDriverId: a.daytime_pickup_driver_member_id ?? '',
    daytimePickupVehicleId: a.daytime_pickup_vehicle_id ?? '',
    daytimeDropoffDepartureTime: fmtTime(a.daytime_dropoff_departure_time),
    daytimeDropoffArrivalTime: fmtTime(a.daytime_dropoff_arrival_time),
    daytimeDropoffDriverId: a.daytime_dropoff_driver_member_id ?? '',
    daytimeDropoffVehicleId: a.daytime_dropoff_vehicle_id ?? '',
    daytimeMorningStartTime: fmtTime(a.daytime_morning_start_time),
    daytimeMorningEndTime: fmtTime(a.daytime_morning_end_time),
  }
}

/** 朝の日中一時（放デイの前の分）が入っている入力か */
export function hasMorningFields(f: Pick<TransportFields, 'basicService' | 'daytimeSupport' | 'daytimeMorningStartTime' | 'daytimeMorningEndTime'>): boolean {
  return f.basicService && f.daytimeSupport && !!(f.daytimeMorningStartTime || f.daytimeMorningEndTime)
}

/**
 * 朝の日中一時がある入力の間違い（保存を止める）。朝の分がない日は null。
 * open は画面で「朝の日中一時を足す」を押して欄を開いているか（時刻がまだ空でも確かめる）
 */
export function morningFieldsError(f: TransportFields, open: boolean = hasMorningFields(f)): string | null {
  if (!open || !f.basicService || !f.daytimeSupport) return null
  const err = morningSegmentError(f.daytimeMorningStartTime, f.daytimeMorningEndTime, f.serviceStartTime, f.daytimeSupportStartTime)
  if (err) return err
  if (!f.daytimeSupportStartTime || !f.daytimeSupportEndTime) {
    return '朝の日中一時があるときは、あとの日中一時の開始と終了も入れてください'
  }
  if (f.pickupDepartureTime || f.pickupArrivalTime) {
    return '朝の日中一時がある日のお迎えは、日中一時の欄に入れます。放課後デイのお迎えを空にしてください'
  }
  return null
}

export function hasTransportData(f: TransportFields): boolean {
  return !!(
    f.pickupArrivalTime || f.pickupDepartureTime || f.pickupDriverId ||
    f.dropoffArrivalTime || f.dropoffDepartureTime || f.dropoffDriverId
  )
}

/** DB上の入力が実質空か（serviceEndTimeはデフォルト補完されるため除外） */
export function isBlankFields(f: TransportFields): boolean {
  return !(
    f.pickupDepartureTime || f.pickupArrivalTime || f.pickupDriverId || f.pickupVehicleId ||
    f.dropoffDepartureTime || f.dropoffArrivalTime || f.dropoffDriverId || f.dropoffVehicleId ||
    f.serviceStartTime || f.daytimeSupport ||
    f.daytimeSupportStartTime || f.daytimeSupportEndTime
  )
}

/** 利用スケジュールの内容を初期値として反映 */
export function applyScheduleDefaults(f: TransportFields, s: ScheduleDefaults, defaultEnd: string): TransportFields {
  const showPickup = s.transportType === 'pickup_only' || s.transportType === 'both'
  const showDropoff = s.transportType === 'dropoff_only' || s.transportType === 'both'
  // 予定のお迎え時刻＝学校などに着く時刻（出発の欄）、予定のお送り時刻＝事業所を出る時刻。
  // 到着はどちらも10分後（@/lib/schedule-defaults の transportTimeOf）
  const pickupTime = fmtTime(s.pickupTime)
  const dropoffTime = fmtTime(s.dropoffTime)
  const pickupArrival = pickupTime ? addMinutes(pickupTime, TRANSPORT_TRAVEL_MINUTES) : ''
  return {
    ...f,
    pickupDepartureTime: showPickup ? pickupTime : '',
    pickupArrivalTime: showPickup ? pickupArrival : '',
    dropoffDepartureTime: showDropoff ? dropoffTime : '',
    dropoffArrivalTime:
      showDropoff && dropoffTime ? addMinutes(dropoffTime, TRANSPORT_TRAVEL_MINUTES) : '',
    serviceStartTime: fmtTime(s.serviceStartTime) || (showPickup ? pickupArrival : ''),
    serviceEndTime: fmtTime(s.serviceEndTime) || defaultEnd,
    daytimeSupport: s.daytimeSupport,
    daytimeSupportStartTime: s.daytimeSupport ? fmtTime(s.daytimeSupportStartTime) : '',
    daytimeSupportEndTime: s.daytimeSupport ? fmtTime(s.daytimeSupportEndTime) : '',
  }
}

/** 送迎の欄（お迎え・お送り）がまだ何も入っていないか */
export function hasBlankTransport(f: TransportFields): boolean {
  const pickupBlank =
    !f.pickupDepartureTime && !f.pickupArrivalTime && !f.pickupDriverId && !f.pickupVehicleId
  const dropoffBlank =
    !f.dropoffDepartureTime && !f.dropoffArrivalTime && !f.dropoffDriverId && !f.dropoffVehicleId
  return pickupBlank || dropoffBlank
}

/** 2つの入力内容がすべての欄で同じか */
export function sameTransportFields(a: TransportFields, b: TransportFields): boolean {
  return (Object.keys(a) as (keyof TransportFields)[]).every((k) => a[k] === b[k])
}

/**
 * 画面に出している内容が「予定から埋めたまま、まだ保存していない」状態か。
 * base は記録そのままの欄、shown は予定で空いた欄を埋めて画面に出す欄。
 *
 * 予定で埋めた欄が1つもない（base と shown が同じ）なら、画面は記録のままなので false。
 * 以前は「お迎えか帰りのどちらかが空」だけで true にしていたため、いつも行きだけ・帰りだけの子は、
 * 保存したあとも「予定から自動入力（未保存）」と出つづけ、保存できていないように見えた（2026-11-19 スタッフから）。
 */
export function isSchedulePresetFields(base: TransportFields, shown: TransportFields): boolean {
  if (sameTransportFields(base, shown)) return false
  // 両方の日の帰りは日中一時の欄に入るので、放デイの帰りが空でも「未入力」ではない
  if (base.daytimeSupport && (base.daytimeDropoffDepartureTime || base.daytimeDropoffArrivalTime)) {
    if (isBlankFields(base)) return true
    return !base.pickupDepartureTime && !base.pickupArrivalTime &&
      !base.daytimePickupDepartureTime && !base.daytimePickupArrivalTime
  }
  // 送迎の欄だけを埋めた場合も「予定値を表示中」であることに変わりはない
  return isBlankFields(base) || hasBlankTransport(base)
}

/**
 * 送迎の欄だけを予定値で埋める（空いている方向のみ）。
 *
 * 保護者の利用連絡を承認した日は、利用時間が先に出席記録へ入る。
 * すると isBlankFields が false になり applyScheduleDefaults が働かないため、
 * 送迎の欄だけが空のまま残っていた。利用時間・日中一時には触れず、
 * まだ何も入っていない送迎の欄だけを埋める。
 */
export function applyTransportDefaults(f: TransportFields, s: ScheduleDefaults): TransportFields {
  const showPickup = s.transportType === 'pickup_only' || s.transportType === 'both'
  const showDropoff = s.transportType === 'dropoff_only' || s.transportType === 'both'
  const pickupBlank =
    !f.pickupDepartureTime && !f.pickupArrivalTime && !f.pickupDriverId && !f.pickupVehicleId
  const dropoffBlank =
    !f.dropoffDepartureTime && !f.dropoffArrivalTime && !f.dropoffDriverId && !f.dropoffVehicleId
  const pickupTime = fmtTime(s.pickupTime)
  const dropoffTime = fmtTime(s.dropoffTime)
  const fillPickup = showPickup && pickupBlank && !!pickupTime
  const fillDropoff = showDropoff && dropoffBlank && !!dropoffTime
  return {
    ...f,
    pickupDepartureTime: fillPickup ? pickupTime : f.pickupDepartureTime,
    pickupArrivalTime:
      fillPickup ? addMinutes(pickupTime, TRANSPORT_TRAVEL_MINUTES) : f.pickupArrivalTime,
    dropoffDepartureTime: fillDropoff ? dropoffTime : f.dropoffDepartureTime,
    dropoffArrivalTime:
      fillDropoff ? addMinutes(dropoffTime, TRANSPORT_TRAVEL_MINUTES) : f.dropoffArrivalTime,
  }
}

/**
 * 入力されている方向から送迎区分（pickup_type）を決める。
 * 送迎管理は時刻だけでは送迎の対象にしない（予定の初期値で時刻が入っている行があるため）ので、
 * 出席管理・日々の記録で送迎を入れて保存しても区分が「なし」のままだと送迎管理に出てこなかった。
 */
export function transportTypeOf(f: TransportFields): 'both' | 'pickup_only' | 'dropoff_only' | 'none' {
  const filled = (...vals: string[]) => vals.some((v) => v && v !== '00:00')
  const pickup =
    filled(f.pickupDepartureTime, f.pickupArrivalTime, f.pickupDriverId, f.pickupVehicleId) ||
    (f.daytimeSupport && filled(
      f.daytimePickupDepartureTime, f.daytimePickupArrivalTime,
      f.daytimePickupDriverId, f.daytimePickupVehicleId,
    ))
  const dropoff =
    filled(f.dropoffDepartureTime, f.dropoffArrivalTime, f.dropoffDriverId, f.dropoffVehicleId) ||
    (f.daytimeSupport && filled(
      f.daytimeDropoffDepartureTime, f.daytimeDropoffArrivalTime,
      f.daytimeDropoffDriverId, f.daytimeDropoffVehicleId,
    ))
  return pickup && dropoff ? 'both' : pickup ? 'pickup_only' : dropoff ? 'dropoff_only' : 'none'
}

/** daily_attendance へ保存する形に変換 */
export function buildTransportUpdate(f: TransportFields) {
  const n = (v: string) => (v && v !== '00:00' ? v : null)
  return {
    basic_service: f.basicService,
    // 送迎管理・サービス提供実績記録票はこの区分で送迎の有無を見る
    pickup_type: transportTypeOf(f),
    pickup_departure_time: n(f.pickupDepartureTime),
    pickup_arrival_time: n(f.pickupArrivalTime),
    pickup_driver_member_id: f.pickupDriverId || null,
    pickup_vehicle_id: f.pickupVehicleId || null,
    dropoff_departure_time: n(f.dropoffDepartureTime),
    dropoff_arrival_time: n(f.dropoffArrivalTime),
    dropoff_driver_member_id: f.dropoffDriverId || null,
    dropoff_vehicle_id: f.dropoffVehicleId || null,
    // 利用時間は service_* を正とし、check_in/out_time にも同じ値を同期
    service_start_time: n(f.serviceStartTime),
    service_end_time: n(f.serviceEndTime),
    check_in_time: n(f.serviceStartTime),
    check_out_time: n(f.serviceEndTime),
    daytime_support: f.daytimeSupport,
    daytime_support_start_time: f.daytimeSupport ? n(f.daytimeSupportStartTime) : null,
    daytime_support_end_time: f.daytimeSupport ? n(f.daytimeSupportEndTime) : null,
    daytime_pickup_departure_time: f.daytimeSupport ? n(f.daytimePickupDepartureTime) : null,
    daytime_pickup_arrival_time: f.daytimeSupport ? n(f.daytimePickupArrivalTime) : null,
    daytime_pickup_driver_member_id: f.daytimeSupport ? (f.daytimePickupDriverId || null) : null,
    daytime_pickup_vehicle_id: f.daytimeSupport ? (f.daytimePickupVehicleId || null) : null,
    daytime_dropoff_departure_time: f.daytimeSupport ? n(f.daytimeDropoffDepartureTime) : null,
    daytime_dropoff_arrival_time: f.daytimeSupport ? n(f.daytimeDropoffArrivalTime) : null,
    daytime_dropoff_driver_member_id: f.daytimeSupport ? (f.daytimeDropoffDriverId || null) : null,
    daytime_dropoff_vehicle_id: f.daytimeSupport ? (f.daytimeDropoffVehicleId || null) : null,
    // 朝の日中一時は放デイ＋日中一時の日だけ。どちらかを外したら消す
    daytime_morning_start_time: hasMorningFields(f) ? n(f.daytimeMorningStartTime) : null,
    daytime_morning_end_time: hasMorningFields(f) ? n(f.daytimeMorningEndTime) : null,
  }
}

/** 送迎の担当者（ドライバー）と車種の欄。施設長・スタッフは変えられない（2026-11-12 依頼主） */
const ASSIGNMENT_KEYS = [
  'pickup_driver_member_id', 'pickup_vehicle_id',
  'dropoff_driver_member_id', 'dropoff_vehicle_id',
  'daytime_pickup_driver_member_id', 'daytime_pickup_vehicle_id',
  'daytime_dropoff_driver_member_id', 'daytime_dropoff_vehicle_id',
] as const

/**
 * 担当者・車種を変えられない人が保存するとき、保存内容の担当者・車種を元の値に戻す。
 * 送迎そのものを消した（クリア・日中一時をやめた）ときに外れる null だけはそのまま通す。
 */
export function keepAssignment<T extends Record<string, unknown>>(next: T, original: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...next }
  for (const k of ASSIGNMENT_KEYS) {
    if (!(k in out)) continue
    if (out[k] !== null && out[k] !== (original[k] ?? null)) out[k] = original[k] ?? null
  }
  return out as T
}

const inputCls = 'w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-teal-500'
const inputClsPurple = 'w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-purple-500'
const selectCls = 'w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-teal-500'
const selectClsPurple = 'w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-purple-500'

/** 「送迎・日中一時入力」の開閉トグル行 */
export function TransportDaytimeToggle({
  expanded,
  onToggle,
  fields,
  isSchedulePreset = false,
  className = '',
}: {
  expanded: boolean
  onToggle: () => void
  fields: TransportFields
  isSchedulePreset?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`w-full border-t border-gray-100 px-4 py-2 flex items-center justify-between hover:bg-gray-50 transition-colors ${className}`}
    >
      <span className="flex items-center gap-1.5 text-xs text-gray-600">
        <Car className="h-3.5 w-3.5 text-teal-500" />
        送迎・日中一時入力
        {(hasTransportData(fields) || fields.daytimeSupport) && (
          isSchedulePreset ? (
            <span className="text-indigo-600 font-medium">・予定から自動入力（未保存）</span>
          ) : (
            <span className="text-teal-600 font-medium">・入力済</span>
          )
        )}
      </span>
      {expanded
        ? <ChevronUp className="h-4 w-4 text-gray-400" />
        : <ChevronDown className="h-4 w-4 text-gray-400" />}
    </button>
  )
}

interface PanelProps {
  fields: TransportFields
  onChange: (patch: Partial<TransportFields>) => void
  staffMembers: StaffMember[]
  vehicles: Vehicle[]
  defaultServiceEndTime: string
  /** 利用スケジュールから初期値を自動入力した状態か */
  isSchedulePreset?: boolean
  /** 前回コピー元の日付（yyyy-MM-dd）。null なら前回コピーを出さない */
  previousDate?: string | null
  onCopyPrevious?: () => void
  onSave: () => void
  saving: boolean
  saved: boolean
  /** 担当者（ドライバー）・車種を変えられないようにする。施設長・スタッフのとき true（既定は false） */
  lockAssignment?: boolean
}

/** 送迎・日中一時の入力フォーム本体（出席管理・日々の記録で共通） */
export function TransportDaytimePanel({
  fields: f,
  onChange,
  staffMembers,
  vehicles,
  defaultServiceEndTime,
  isSchedulePreset = false,
  previousDate = null,
  onCopyPrevious,
  onSave,
  saving,
  saved,
  lockAssignment = false,
}: PanelProps) {
  // お迎えの出発＝学校などに着いて子どもと出る時刻（送迎管理の時刻）、
  // 到着＝事業所に着いた時刻＝利用開始。お送りの出発＝事業所を出る時刻（送迎管理の時刻）、
  // 到着＝自宅などに着いた時刻。移動は TRANSPORT_TRAVEL_MINUTES（10分）とみて自動で埋める。
  // 保護者の利用連絡を承認したときも同じ形にしている（@/lib/transport-timing）

  // 朝の日中一時（放デイの前の分）。足しただけで時刻が空のときも欄を出しておく
  const [morningAdded, setMorningAdded] = useState(false)
  const morningOpen = f.basicService && f.daytimeSupport && (morningAdded || hasMorningFields(f))
  // 間違いがあるあいだは保存させない（朝の分が片方だけ・お迎えが放デイの欄に残る記録を作らない）
  const morningError = morningFieldsError(f, morningOpen)

  /**
   * 朝の分を足す。放デイのお迎えが入っていて日中一時のお迎えが空なら、日中一時のお迎えへ移す
   * （その日最初に来るのは朝の日中一時。放デイのお迎えが残ると送迎加算が二重になる）。
   * 朝の開始は空（入れてもらう）、終了は放デイの開始にしておく。開始を入れるとお迎えの時刻もそろう
   */
  const addMorning = () => {
    setMorningAdded(true)
    const patch: Partial<TransportFields> = {
      daytimeMorningStartTime: f.daytimeMorningStartTime,
      daytimeMorningEndTime: f.daytimeMorningEndTime || f.serviceStartTime || '',
    }
    const basicPickup = !!(f.pickupDepartureTime || f.pickupArrivalTime || f.pickupDriverId || f.pickupVehicleId)
    const daytimePickup = !!(f.daytimePickupDepartureTime || f.daytimePickupArrivalTime || f.daytimePickupDriverId || f.daytimePickupVehicleId)
    if (basicPickup && !daytimePickup) {
      Object.assign(patch, {
        daytimePickupDepartureTime: f.pickupDepartureTime,
        daytimePickupArrivalTime: f.pickupArrivalTime,
        daytimePickupDriverId: f.pickupDriverId,
        daytimePickupVehicleId: f.pickupVehicleId,
        pickupDepartureTime: '',
        pickupArrivalTime: '',
        pickupDriverId: '',
        pickupVehicleId: '',
      })
    }
    onChange(patch)
  }

  /** 朝の分を外す。日中一時のお迎えは放デイのお迎えへ戻す（放デイのお迎えが空のとき） */
  const removeMorning = () => {
    setMorningAdded(false)
    const patch: Partial<TransportFields> = { daytimeMorningStartTime: '', daytimeMorningEndTime: '' }
    const basicPickup = !!(f.pickupDepartureTime || f.pickupArrivalTime || f.pickupDriverId || f.pickupVehicleId)
    const daytimePickup = !!(f.daytimePickupDepartureTime || f.daytimePickupArrivalTime || f.daytimePickupDriverId || f.daytimePickupVehicleId)
    if (daytimePickup && !basicPickup) {
      // 時刻は放デイの開始に着く形に（実績の表から日中一時を外すときと同じ・@/lib/billing/daytime-add）
      const back = f.serviceStartTime ? morningPickupTimes(f.serviceStartTime) : null
      Object.assign(patch, {
        pickupDepartureTime: back?.departure ?? f.daytimePickupDepartureTime,
        pickupArrivalTime: back?.arrival ?? f.daytimePickupArrivalTime,
        pickupDriverId: f.daytimePickupDriverId,
        pickupVehicleId: f.daytimePickupVehicleId,
        daytimePickupDepartureTime: '',
        daytimePickupArrivalTime: '',
        daytimePickupDriverId: '',
        daytimePickupVehicleId: '',
      })
    }
    onChange(patch)
  }

  /** 朝の開始を変えたら、日中一時のお迎え（＝朝のお迎え）の時刻もそろえる。お迎えがない日は作らない */
  const handleMorningStartChange = (val: string) => {
    const patch: Partial<TransportFields> = { daytimeMorningStartTime: val }
    if (val && (f.daytimePickupDepartureTime || f.daytimePickupArrivalTime)) {
      const t = morningPickupTimes(val)
      patch.daytimePickupDepartureTime = t.departure
      patch.daytimePickupArrivalTime = t.arrival
    }
    onChange(patch)
  }

  /** 到着が空か、前の出発から自動で入れた値（出発＋10分）のままなら、出発に合わせて動かしてよい */
  const isAutoArrival = (arrival: string, departure: string) =>
    !arrival || (!!departure && arrival === addMinutes(departure, TRANSPORT_TRAVEL_MINUTES))

  const handlePickupDepartureChange = (val: string) => {
    const patch: Partial<TransportFields> = { pickupDepartureTime: val }
    if (val && isAutoArrival(f.pickupArrivalTime, f.pickupDepartureTime)) {
      const arrival = addMinutes(val, TRANSPORT_TRAVEL_MINUTES)
      patch.pickupArrivalTime = arrival
      patch.serviceStartTime = arrival
      if (!f.serviceEndTime) patch.serviceEndTime = defaultServiceEndTime
    }
    onChange(patch)
  }

  const handlePickupArrivalChange = (val: string) => {
    const patch: Partial<TransportFields> = { pickupArrivalTime: val }
    if (val) {
      patch.serviceStartTime = val
      if (!f.serviceEndTime) patch.serviceEndTime = defaultServiceEndTime
    }
    onChange(patch)
  }

  /** 出発を入れたら、到着（空か自動で入れた値のままなら）を10分後にそろえる */
  const withAutoArrival = (
    val: string,
    departure: string,
    arrival: string,
    depKey: keyof TransportFields,
    arrKey: keyof TransportFields,
  ): Partial<TransportFields> => ({
    [depKey]: val,
    ...(val && isAutoArrival(arrival, departure)
      ? { [arrKey]: addMinutes(val, TRANSPORT_TRAVEL_MINUTES) }
      : {}),
  })

  const renderTransportDirection = (
    label: string,
    kind: 'pickup' | 'dropoff',
    deptVal: string, onDept: (v: string) => void,
    arrivVal: string, onArriv: (v: string) => void,
    driverId: string, onDriver: (v: string) => void,
    vehicleId: string, onVehicle: (v: string) => void,
    onClear: () => void,
    onArrivBlur: ((v: string) => void) | undefined = undefined,
    purple = false,
  ) => {
    const hasSomething = !!(deptVal || arrivVal || driverId || vehicleId)
    return (
      <div>
        <div className="flex items-center justify-between mb-2">
          <p className={`text-xs font-semibold ${purple ? 'text-purple-700' : 'text-teal-700'}`}>{label}</p>
          {hasSomething && (
            <button type="button" onClick={onClear} className="flex items-center gap-1 text-xs text-red-500 hover:text-red-700">
              <Trash2 className="h-3 w-3" />クリア
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-xs text-gray-500 mb-1 block">
              {kind === 'pickup' ? '学校など到着' : '事業所出発'}
              <span className="text-gray-400">（送迎時間）</span>
            </label>
            <input type="time" value={deptVal}
              onChange={(e) => onDept(e.target.value)}
              className={purple ? inputClsPurple : inputCls} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">
              {kind === 'pickup' ? '事業所到着' : '自宅など到着'}
            </label>
            <input type="time" value={arrivVal}
              onChange={(e) => onArriv(e.target.value)}
              onBlur={onArrivBlur ? (e) => onArrivBlur(e.target.value) : undefined}
              className={purple ? inputClsPurple : inputCls} />
          </div>
          {staffMembers.length > 0 && (
            <div>
              <label className="text-xs text-gray-500 mb-1 block">ドライバー</label>
              <select value={driverId} onChange={(e) => onDriver(e.target.value)} disabled={lockAssignment}
                title={lockAssignment ? 'ドライバーはシステム管理者だけが変えられます' : undefined}
                className={`${purple ? selectClsPurple : selectCls} disabled:bg-gray-50 disabled:text-gray-500`}>
                <option value="">未選択</option>
                {staffMembers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}
          {vehicles.length > 0 && (
            <div>
              <label className="text-xs text-gray-500 mb-1 block">車種</label>
              <select value={vehicleId} onChange={(e) => onVehicle(e.target.value)} disabled={lockAssignment}
                title={lockAssignment ? '車種はシステム管理者だけが変えられます' : undefined}
                className={`${purple ? selectClsPurple : selectCls} disabled:bg-gray-50 disabled:text-gray-500`}>
                <option value="">未選択</option>
                {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* ── スケジュール自動入力の表示・前回コピー ── */}
      {(isSchedulePreset || previousDate) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {isSchedulePreset ? (
            <p className="flex items-center gap-1 text-xs text-indigo-600">
              <CalendarClock className="h-3.5 w-3.5" />
              利用スケジュールから初期値を自動入力
            </p>
          ) : (
            <span />
          )}
          {previousDate && onCopyPrevious && (
            <button
              type="button"
              onClick={onCopyPrevious}
              className="flex items-center gap-1.5 text-xs font-medium text-teal-700 border border-teal-300 rounded-full px-3 py-1.5 hover:bg-teal-50 transition-colors ml-auto"
            >
              <Copy className="h-3.5 w-3.5" />
              前回（{formatDate(previousDate, 'MM月dd日')}）の内容をコピー
            </button>
          )}
        </div>
      )}

      {/* ── 放課後等デイサービス ── */}
      <div className="space-y-4">
        <label className="flex items-center gap-2 cursor-pointer text-sm font-semibold text-teal-700">
          <input
            type="checkbox"
            checked={f.basicService}
            onChange={(e) => onChange({ basicService: e.target.checked })}
            className="w-4 h-4 accent-teal-600"
          />
          放課後等デイサービス
        </label>

        {f.basicService && (
          <div className="space-y-4 pl-1">
            {renderTransportDirection(
              'お迎え', 'pickup',
              f.pickupDepartureTime, handlePickupDepartureChange,
              f.pickupArrivalTime, handlePickupArrivalChange,
              f.pickupDriverId, (v) => onChange({ pickupDriverId: v }),
              f.pickupVehicleId, (v) => onChange({ pickupVehicleId: v }),
              () => onChange({ pickupDepartureTime: '', pickupArrivalTime: '', pickupDriverId: '', pickupVehicleId: '' }),
            )}

            {renderTransportDirection(
              '送り', 'dropoff',
              f.dropoffDepartureTime,
              (v) => onChange(withAutoArrival(v, f.dropoffDepartureTime, f.dropoffArrivalTime, 'dropoffDepartureTime', 'dropoffArrivalTime')),
              f.dropoffArrivalTime, (v) => onChange({ dropoffArrivalTime: v }),
              f.dropoffDriverId, (v) => onChange({ dropoffDriverId: v }),
              f.dropoffVehicleId, (v) => onChange({ dropoffVehicleId: v }),
              () => onChange({ dropoffDepartureTime: '', dropoffArrivalTime: '', dropoffDriverId: '', dropoffVehicleId: '' }),
              // 到着だけ入れたときは出発（送迎時間）を10分前で埋める。入っている出発は上書きしない
              (v) => { if (v && !f.dropoffDepartureTime) onChange({ dropoffDepartureTime: addMinutes(v, -TRANSPORT_TRAVEL_MINUTES) }) },
            )}

            {/* 利用時間 */}
            <div className="border-t border-gray-100 pt-3">
              <p className="text-xs font-semibold text-teal-700 mb-2">利用時間</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">開始</label>
                  <input type="time" value={f.serviceStartTime}
                    onChange={(e) => onChange({ serviceStartTime: e.target.value })}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">終了</label>
                  <input type="time" value={f.serviceEndTime}
                    onChange={(e) => onChange({ serviceEndTime: e.target.value })}
                    className={inputCls} />
                </div>
              </div>
              <p className="text-xs text-gray-400 mt-1">
                ※ お迎えの学校など到着を入力すると、その10分後（事業所到着）が開始時間に自動反映
              </p>
            </div>
          </div>
        )}
      </div>

      {/* ── 日中一時利用 ── */}
      <div className="border-t border-gray-100 pt-4 space-y-4">
        <label className="flex items-center gap-2 cursor-pointer text-sm font-semibold text-purple-700">
          <input
            type="checkbox"
            checked={f.daytimeSupport}
            onChange={(e) => onChange({ daytimeSupport: e.target.checked })}
            className="w-4 h-4 accent-purple-600"
          />
          日中一時利用
        </label>

        {f.daytimeSupport && (
          <div className="space-y-4 pl-1">
            {/* 利用時間 */}
            <div>
              <p className="text-xs font-semibold text-purple-700 mb-2">利用時間</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">開始</label>
                  <input type="time" value={f.daytimeSupportStartTime}
                    onChange={(e) => onChange({ daytimeSupportStartTime: e.target.value })}
                    className={inputClsPurple} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">終了</label>
                  <input type="time" value={f.daytimeSupportEndTime}
                    onChange={(e) => onChange({ daytimeSupportEndTime: e.target.value })}
                    className={inputClsPurple} />
                </div>
              </div>
            </div>

            {/* 朝の日中一時（放デイの前にもう1回使う日・@/lib/daytime-morning）。放デイも使う日だけ */}
            {f.basicService && (
              morningOpen ? (
                <div className="rounded-lg border border-purple-100 bg-purple-50/40 p-2">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-purple-700">朝の日中一時（放デイの前）</p>
                    <button type="button" onClick={removeMorning} className="flex items-center gap-1 text-xs text-red-500 hover:text-red-700">
                      <Trash2 className="h-3 w-3" />外す
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs text-gray-500 mb-1 block">開始</label>
                      <input type="time" value={f.daytimeMorningStartTime}
                        onChange={(e) => handleMorningStartChange(e.target.value)}
                        className={inputClsPurple} />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 mb-1 block">終了</label>
                      <input type="time" value={f.daytimeMorningEndTime}
                        onChange={(e) => onChange({ daytimeMorningEndTime: e.target.value })}
                        className={inputClsPurple} />
                    </div>
                  </div>
                  {morningError ? (
                    <p className="text-xs text-red-600 mt-1">{morningError}</p>
                  ) : (
                    <p className="text-xs text-gray-400 mt-1">
                      ※ 上の利用時間は放デイのあとの分。お迎えは下の「お迎え（日中一時）」に入れます（放デイのお迎えは付けません）
                    </p>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={addMorning}
                  className="text-xs font-medium text-purple-700 hover:underline"
                  title="冬休みなど、放デイの前にも日中一時を使う日に朝の分を足します"
                >
                  ＋ 朝の日中一時を足す（放デイの前にも使う日）
                </button>
              )
            )}

            {/* 日中一時 お迎え */}
            {renderTransportDirection(
              'お迎え（日中一時）', 'pickup',
              f.daytimePickupDepartureTime,
              (v) => onChange(withAutoArrival(v, f.daytimePickupDepartureTime, f.daytimePickupArrivalTime, 'daytimePickupDepartureTime', 'daytimePickupArrivalTime')),
              f.daytimePickupArrivalTime, (v) => onChange({ daytimePickupArrivalTime: v }),
              f.daytimePickupDriverId, (v) => onChange({ daytimePickupDriverId: v }),
              f.daytimePickupVehicleId, (v) => onChange({ daytimePickupVehicleId: v }),
              () => onChange({ daytimePickupDepartureTime: '', daytimePickupArrivalTime: '', daytimePickupDriverId: '', daytimePickupVehicleId: '' }),
              undefined,
              true,
            )}

            {/* 日中一時 送り */}
            {renderTransportDirection(
              '送り（日中一時）', 'dropoff',
              f.daytimeDropoffDepartureTime,
              (v) => onChange(withAutoArrival(v, f.daytimeDropoffDepartureTime, f.daytimeDropoffArrivalTime, 'daytimeDropoffDepartureTime', 'daytimeDropoffArrivalTime')),
              f.daytimeDropoffArrivalTime, (v) => onChange({ daytimeDropoffArrivalTime: v }),
              f.daytimeDropoffDriverId, (v) => onChange({ daytimeDropoffDriverId: v }),
              f.daytimeDropoffVehicleId, (v) => onChange({ daytimeDropoffVehicleId: v }),
              () => onChange({ daytimeDropoffDepartureTime: '', daytimeDropoffArrivalTime: '', daytimeDropoffDriverId: '', daytimeDropoffVehicleId: '' }),
              undefined,
              true,
            )}
          </div>
        )}
      </div>

      {/* 保存ボタン */}
      <div className="flex justify-end pt-1">
        <Button size="sm" onClick={onSave} disabled={saving || !!morningError} className="px-6">
          {saved ? (
            <><Check className="h-3.5 w-3.5" />保存しました</>
          ) : saving ? '保存中...' : '保存'}
        </Button>
      </div>
    </div>
  )
}
