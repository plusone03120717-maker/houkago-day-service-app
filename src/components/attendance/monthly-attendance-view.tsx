'use client'

import { getTodayJST } from '@/lib/utils'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { buildUsageRoster, eachDate } from '@/lib/usage-roster'
import { ALL_UNITS } from '@/lib/attendance-board-data'
import { morningSegmentOf } from '@/lib/daytime-morning'
import type { Unit } from './attendance-board'
import { compareUnitNames } from '@/lib/unit-order'

const DAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']

/** この人数以上の日は赤く表示して定員オーバーを警告する */
export const CROWDED_THRESHOLD = 16

function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

type MonthReservation = {
  id: string
  child_id: string
  unit_id: string
  date: string
  status: string
  requested_by: string | null
  children: { id: string; name: string; name_kana: string | null } | null
}

type MonthAttendance = {
  child_id: string
  unit_id: string
  date: string
  status: string
  service_start_time: string | null
  service_end_time: string | null
  check_in_time: string | null
  check_out_time: string | null
  basic_service: boolean | null
  daytime_support: boolean | null
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  /** 朝の日中一時（放デイの前にもう1回・@/lib/daytime-morning） */
  daytime_morning_start_time: string | null
  daytime_morning_end_time: string | null
  children: { id: string; name: string; name_kana: string | null } | null
}

type PlanInfo = {
  id: string
  child_id: string
  unit_id: string
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  daytime_support: boolean | null
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
  day_of_week: number[]
  start_date: string
  end_date: string | null
  children: { id: string; name: string; name_kana: string | null } | null
}

type MonthOverride = {
  plan_id: string
  date: string
  is_cancelled: boolean
}

/** "16:30:00" → "16:30"（未入力・00:00 は空扱い） */
function fmtTime(t: string | null | undefined): string | null {
  if (!t) return null
  const hm = t.slice(0, 5)
  return hm === '00:00' ? null : hm
}

export function MonthlyAttendanceView({
  baseDate,
  selectedUnitId,
  units,
}: {
  baseDate: string
  selectedUnitId: string
  units: Unit[]
}) {
  const supabase = createClient()
  const router = useRouter()
  const today = getTodayJST()

  const [monthOffset, setMonthOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [reservations, setReservations] = useState<MonthReservation[]>([])
  const [attendances, setAttendances] = useState<MonthAttendance[]>([])
  const [plans, setPlans] = useState<PlanInfo[]>([])
  const [overrides, setOverrides] = useState<MonthOverride[]>([])

  const base = new Date(baseDate + 'T00:00:00')
  const firstDay = new Date(base.getFullYear(), base.getMonth() + monthOffset, 1)
  const lastDay = new Date(firstDay.getFullYear(), firstDay.getMonth() + 1, 0)
  const monthStart = toDateStr(firstDay)
  const monthEnd = toDateStr(lastDay)
  const monthLabel = `${firstDay.getFullYear()}年${firstDay.getMonth() + 1}月`

  const isAllUnits = selectedUnitId === ALL_UNITS

  useEffect(() => {
    if (!selectedUnitId) return
    setLoading(true)

    // 予約・出欠記録・利用計画・特定日キャンセルの4本。
    // 依存関係が無いので同時に投げる（以前は計画だけ後追いで取っていた）。
    // 「すべて」表示のときは unit_id で絞らない。
    const resQuery = supabase
      .from('usage_reservations')
      .select('id, child_id, unit_id, date, status, requested_by, children(id, name, name_kana)')
      .gte('date', monthStart)
      .lte('date', monthEnd)
      .in('status', ['confirmed', 'reserved', 'cancel_waiting'])
    const attQuery = supabase
      .from('daily_attendance')
      .select('child_id, unit_id, date, status, service_start_time, service_end_time, check_in_time, check_out_time, basic_service, daytime_support, daytime_support_start_time, daytime_support_end_time, daytime_morning_start_time, daytime_morning_end_time, children(id, name, name_kana)')
      .gte('date', monthStart)
      .lte('date', monthEnd)
    const planQuery = supabase
      .from('usage_plans')
      .select('id, child_id, unit_id, pickup_time, dropoff_time, service_start_time, service_end_time, daytime_support, daytime_support_start_time, daytime_support_end_time, day_of_week, start_date, end_date, children(id, name, name_kana)')
      .eq('is_active', true)
      .lte('start_date', monthEnd)
      .or(`end_date.is.null,end_date.gte.${monthStart}`)

    Promise.all([
      isAllUnits ? resQuery : resQuery.eq('unit_id', selectedUnitId),
      isAllUnits ? attQuery : attQuery.eq('unit_id', selectedUnitId),
      isAllUnits ? planQuery : planQuery.eq('unit_id', selectedUnitId),
      supabase
        .from('usage_plan_date_overrides')
        .select('plan_id, date, is_cancelled')
        .gte('date', monthStart)
        .lte('date', monthEnd),
    ]).then(([{ data: resData }, { data: attData }, { data: planData }, { data: overrideData }]) => {
      setReservations((resData ?? []) as unknown as MonthReservation[])
      setAttendances((attData ?? []) as unknown as MonthAttendance[])
      setPlans((planData ?? []) as unknown as PlanInfo[])
      setOverrides((overrideData ?? []) as unknown as MonthOverride[])
      setLoading(false)
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedUnitId, isAllUnits, monthStart])

  const attMap = new Map(attendances.map((a) => [`${a.child_id}|${a.date}`, a]))

  // どのユニットの利用かを引けるようにする（「すべて」表示の放/児バッジ用）。
  // 出席記録 > 予約 > 利用計画 の順に確かな情報を採用する。
  const unitIdByChildDate = new Map<string, string>()
  for (const r of reservations) unitIdByChildDate.set(`${r.child_id}|${r.date}`, r.unit_id)
  for (const a of attendances) unitIdByChildDate.set(`${a.child_id}|${a.date}`, a.unit_id)
  const unitIdByChild = new Map<string, string>()
  for (const p of plans) unitIdByChild.set(p.child_id, p.unit_id)

  // 児童名は予約・利用計画・出席記録のどの経路で来た行でも引けるようにしておく
  const childNameById = new Map<string, string>()
  for (const r of reservations) if (r.children) childNameById.set(r.child_id, r.children.name)
  for (const p of plans) if (p.children) childNameById.set(p.child_id, p.children.name)
  for (const a of attendances) if (a.children) childNameById.set(a.child_id, a.children.name)

  // 予定の利用時間（記録がない日のフォールバック）
  const getPlannedTime = (childId: string, dateStr: string) => {
    const dow = new Date(dateStr + 'T00:00:00').getDay()
    const plan = plans.find(
      (p) =>
        p.child_id === childId &&
        (p.day_of_week ?? []).includes(dow) &&
        p.start_date <= dateStr &&
        (p.end_date === null || p.end_date >= dateStr)
    )
    if (!plan) {
      return { start: null, end: null, daytime: false, daytimeStart: null, daytimeEnd: null }
    }
    return {
      start: fmtTime(plan.service_start_time ?? plan.pickup_time),
      end: fmtTime(plan.service_end_time ?? plan.dropoff_time),
      daytime: plan.daytime_support ?? false,
      daytimeStart: fmtTime(plan.daytime_support_start_time),
      daytimeEnd: fmtTime(plan.daytime_support_end_time),
    }
  }

  // 日付ごとの利用児童（キャンセル待ち・欠席記録を除いた実利用）
  type DayEntry = {
    id: string
    childId: string
    unitId: string | null
    name: string
    absent: boolean
    /** 放デイ（児発）を使うか。日中一時だけの日は false */
    basic: boolean
    start: string | null
    end: string | null
    /** 日中一時を使うか（時間は未入力のこともある） */
    daytime: boolean
    daytimeStart: string | null
    daytimeEnd: string | null
    /** 朝の日中一時（放デイの前の分）。ない日は null */
    morning: { start: string; end: string } | null
    /** 並べ替え用：その日いちばん早い開始時刻 */
    sortKey: string
  }
  const dayMap = new Map<string, { entries: DayEntry[]; count: number; absentCount: number }>()

  // 誰がその日の利用者かは共通ロジック（@/lib/usage-roster）で決める。
  // 予約・利用計画・出欠記録の3つを児童×日付で1行にまとめるので、
  // 日別ビュー・利用状況・ダッシュボードと必ず同じ顔ぶれ・同じ人数になる。
  const roster = buildUsageRoster({
    dates: eachDate(monthStart, monthEnd),
    reservations,
    plans,
    overrides,
    attendances,
  })

  for (const [date, entries] of roster) {
    for (const e of entries) {
      if (!e.planned) continue
      let day = dayMap.get(date)
      if (!day) {
        day = { entries: [], count: 0, absentCount: 0 }
        dayMap.set(date, day)
      }
      if (e.absent) day.absentCount += 1
      else day.count += 1

      // 利用時間は service_* を正とし、旧データは check_*_time、記録がなければ予定にフォールバック
      const att = attMap.get(`${e.childId}|${date}`)
      const planned = getPlannedTime(e.childId, date)
      const start = fmtTime(att?.service_start_time) ?? fmtTime(att?.check_in_time) ?? planned.start
      const end = fmtTime(att?.service_end_time) ?? fmtTime(att?.check_out_time) ?? planned.end
      // 日中一時は出席記録を正とし、記録がなければ利用計画の設定を使う（送迎の振り分けと同じ考え方）
      const basic = att?.basic_service ?? true
      const daytime = att?.daytime_support ?? planned.daytime
      const daytimeStart = daytime
        ? fmtTime(att?.daytime_support_start_time) ?? planned.daytimeStart
        : null
      const daytimeEnd = daytime
        ? fmtTime(att?.daytime_support_end_time) ?? planned.daytimeEnd
        : null
      const morning = morningSegmentOf(att)
      const starts = [basic ? start : null, daytime ? daytimeStart : null, morning?.start ?? null].filter(
        (t): t is string => !!t
      )
      day.entries.push({
        id: e.reservation?.id ?? `roster-${e.childId}-${date}`,
        childId: e.childId,
        unitId:
          unitIdByChildDate.get(`${e.childId}|${date}`) ??
          unitIdByChild.get(e.childId) ??
          null,
        name: childNameById.get(e.childId) ?? '',
        absent: e.absent,
        basic,
        start,
        end,
        daytime,
        daytimeStart,
        daytimeEnd,
        morning,
        sortKey: starts.sort()[0] ?? '99:99',
      })
    }
  }
  // 「すべて」表示は、ユニットの順（プラスワン1 → プラスワン2 → 児童発達支援・@/lib/unit-order）で分けてから、
  // その中を開始時刻 → 名前の順に並べる（2026-12-08 スタッフの要望）
  const unitNameById = new Map(units.map((u) => [u.id, u.name]))
  const unitNameOf = (unitId: string | null) => (unitId ? unitNameById.get(unitId) : undefined)
  for (const day of dayMap.values()) {
    day.entries.sort(
      (a, b) =>
        (isAllUnits ? compareUnitNames(unitNameOf(a.unitId), unitNameOf(b.unitId)) : 0) ||
        a.sortKey.localeCompare(b.sortKey) ||
        a.name.localeCompare(b.name, 'ja')
    )
  }

  // 「すべて」表示は全ユニットの合計人数になるため、しきい値もユニット数ぶん引き上げる
  const crowdedThreshold = isAllUnits
    ? CROWDED_THRESHOLD * Math.max(units.length, 1)
    : CROWDED_THRESHOLD

  // 月間サマリー
  const dayCounts = [...dayMap.values()].map((d) => d.count)
  const totalUsage = dayCounts.reduce((sum, c) => sum + c, 0)
  const activeDays = dayCounts.filter((c) => c > 0).length
  const averageUsage = activeDays > 0 ? totalUsage / activeDays : 0
  const maxUsage = dayCounts.length > 0 ? Math.max(...dayCounts) : 0
  const crowdedDays = dayCounts.filter((c) => c >= crowdedThreshold).length

  // カレンダーのマス（月初の曜日ぶん先頭を空ける）
  const leadingBlanks = firstDay.getDay()
  const cells: (string | null)[] = [
    ...Array.from({ length: leadingBlanks }, () => null),
    ...Array.from({ length: lastDay.getDate() }, (_, i) =>
      toDateStr(new Date(firstDay.getFullYear(), firstDay.getMonth(), i + 1))
    ),
  ]
  while (cells.length % 7 !== 0) cells.push(null)

  // 行ごとのユニットでサービス種別（放課後等デイ/児童発達支援）を出し分ける
  const unitById = new Map(units.map((u) => [u.id, u]))
  const selectedUnit = units.find((u) => u.id === selectedUnitId)
  const serviceBadge = (unitId: string | null) => {
    const unit = (unitId ? unitById.get(unitId) : undefined) ?? selectedUnit
    const isAfterSchool = unit?.service_type !== 'child_development'
    return {
      label: isAfterSchool ? '放' : '児',
      className: isAfterSchool ? 'bg-indigo-100 text-indigo-700' : 'bg-teal-100 text-teal-700',
    }
  }

  return (
    <div className="space-y-3">
      {/* 月ナビゲーション */}
      <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 py-2 w-fit">
        <button onClick={() => setMonthOffset((o) => o - 1)} className="p-1 hover:bg-gray-100 rounded">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="text-sm font-medium min-w-[120px] text-center">{monthLabel}</span>
        <button onClick={() => setMonthOffset((o) => o + 1)} className="p-1 hover:bg-gray-100 rounded">
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* 月間サマリー */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-gray-200 rounded-lg p-4 text-center">
          <div className="text-2xl font-bold text-indigo-600">{totalUsage}</div>
          <div className="text-xs text-gray-500 mt-1">月間延べ利用数</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-lg p-4 text-center">
          <div className="text-2xl font-bold text-gray-900">{averageUsage.toFixed(1)}</div>
          <div className="text-xs text-gray-500 mt-1">1日平均（{activeDays}日稼働）</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-lg p-4 text-center">
          <div className={`text-2xl font-bold ${maxUsage >= crowdedThreshold ? 'text-red-600' : 'text-gray-900'}`}>
            {maxUsage}
          </div>
          <div className="text-xs text-gray-500 mt-1">最大人数/日</div>
        </div>
        <div className="bg-white border border-gray-200 rounded-lg p-4 text-center">
          <div className={`text-2xl font-bold ${crowdedDays > 0 ? 'text-red-600' : 'text-gray-900'}`}>
            {crowdedDays}
          </div>
          <div className="text-xs text-gray-500 mt-1">{crowdedThreshold}名以上の日</div>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
        </div>
      ) : (
        <div className="overflow-x-auto pb-2">
          <div className="min-w-[1000px]">
            {/* 曜日ヘッダー */}
            <div className="grid grid-cols-7 gap-1.5 mb-1.5">
              {DAY_LABELS.map((label, i) => (
                <div
                  key={label}
                  className={`text-center text-xs font-medium py-1 rounded ${
                    i === 0
                      ? 'bg-red-50 text-red-600'
                      : i === 6
                      ? 'bg-blue-50 text-blue-600'
                      : 'bg-gray-100 text-gray-700'
                  }`}
                >
                  {label}
                </div>
              ))}
            </div>

            {/* 日付マス */}
            <div className="grid grid-cols-7 gap-1.5">
              {cells.map((dateStr, i) => {
                if (!dateStr) return <div key={`blank-${i}`} />

                const d = new Date(dateStr + 'T00:00:00')
                const dow = d.getDay()
                const isToday = dateStr === today
                const day = dayMap.get(dateStr)
                const count = day?.count ?? 0
                const absentCount = day?.absentCount ?? 0
                const isCrowded = count >= crowdedThreshold

                return (
                  <div
                    key={dateStr}
                    className={`flex flex-col rounded-lg border ${
                      isCrowded ? 'border-red-300' : 'border-gray-200'
                    }`}
                  >
                    {/* 日付ヘッダー */}
                    <button
                      onClick={() => router.push(`/attendance?date=${dateStr}&unit=${selectedUnitId}`)}
                      className={`text-center py-1.5 px-1 rounded-t-lg font-medium transition-colors ${
                        isCrowded
                          ? 'bg-red-100 text-red-700 hover:bg-red-200'
                          : isToday
                          ? 'bg-indigo-600 text-white'
                          : dow === 0
                          ? 'bg-red-50 text-red-600 hover:bg-red-100'
                          : dow === 6
                          ? 'bg-blue-50 text-blue-600 hover:bg-blue-100'
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      <div className="text-base font-bold leading-none">{d.getDate()}</div>
                      <div className={`text-[10px] mt-0.5 ${isCrowded ? 'font-bold' : 'opacity-75'}`}>
                        {count}名
                        {absentCount > 0 && ` / ${absentCount}欠`}
                      </div>
                    </button>

                    {/* 児童リスト */}
                    <div
                      className={`border-t rounded-b-lg flex-1 min-h-[90px] max-h-[150px] overflow-y-auto p-1 ${
                        isCrowded ? 'border-red-200 bg-red-50/40' : 'border-gray-200 bg-white'
                      }`}
                    >
                      {(day?.entries ?? []).map((entry, entryIdx, entries) => {
                        // 「すべて」では、ユニットが変わる所に点線の区切りを入れる（プラスワン1 と 2 はどちらも「放」で見分けにくいため）
                        const unitBreak = isAllUnits && entryIdx > 0 && entries[entryIdx - 1].unitId !== entry.unitId
                        const badge = serviceBadge(entry.unitId)
                        // 放デイと日中一時を時間の早い順に1行ずつ。名前は1行目だけに付ける
                        const segments = [
                          ...(entry.basic || !entry.daytime
                            ? [{ key: 'basic', ...badge, start: entry.start, end: entry.end }]
                            : []),
                          ...(entry.daytime
                            ? [{
                                key: 'daytime',
                                label: '日',
                                className: 'bg-purple-100 text-purple-700',
                                start: entry.daytimeStart,
                                end: entry.daytimeEnd,
                              }]
                            : []),
                          // 朝の日中一時（放デイの前の分）。時刻の順に並ぶので、日中一時 → 放デイ → 日中一時 になる
                          ...(entry.morning
                            ? [{
                                key: 'daytime-morning',
                                label: '日',
                                className: 'bg-purple-100 text-purple-700',
                                start: entry.morning.start,
                                end: entry.morning.end,
                              }]
                            : []),
                        ].sort((a, b) => (a.start ?? '99:99').localeCompare(b.start ?? '99:99'))
                        return (
                        <div
                          key={entry.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            router.push(`/attendance/child/${entry.childId}?date=${dateStr}`)
                          }}
                          className={`text-[10px] leading-tight mb-1 rounded px-0.5 cursor-pointer hover:bg-gray-100 transition-colors ${
                            entry.absent ? 'opacity-40' : ''
                          } ${unitBreak ? 'border-t border-dashed border-gray-300 rounded-t-none pt-1' : ''}`}
                        >
                          {segments.map((seg, idx) => (
                            <div key={seg.key} className={idx > 0 ? 'pl-2' : ''}>
                              <span className={`inline-block px-0.5 rounded text-[9px] mr-0.5 font-medium ${seg.className}`}>
                                {seg.label}
                              </span>
                              {seg.start || seg.end ? (
                                <span className="text-gray-500">
                                  {seg.start ?? '—'}-{seg.end ?? '—'}{' '}
                                </span>
                              ) : seg.key === 'daytime' ? (
                                <span className="text-gray-400">時間未入力 </span>
                              ) : null}
                              {idx === 0 && (
                                <span className={entry.absent ? 'text-gray-400 line-through' : 'text-gray-700'}>
                                  {entry.name}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                        )
                      })}

                      {count === 0 && absentCount === 0 && (
                        <div className="text-[11px] text-gray-300 text-center mt-6">-</div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
