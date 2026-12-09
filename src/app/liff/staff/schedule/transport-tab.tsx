'use client'

import { useState } from 'react'
import { Loader2, Car, AlertTriangle } from 'lucide-react'
import { UNIT_COURSES, type UnitCourse } from '@/lib/unit-course'
import { getTodayJST } from '@/lib/utils'
import { NoTransportCard, TripCard, useCheckController, useTransportData } from './transport-check'

/**
 * スタッフ LINE の「全体」タブ。その日の送迎管理を、ユニットを分けずに便ごとに並べて見せる。
 * 子どもごとに「乗った」「送った」（便に入っていない子は「来た」「帰った」）を押すと、
 * 予定の時刻で出席の実績に入る（./transport-check・2026-12-09）。ほかの人の便も代わりに押せる。
 * 自分がドライバーの便は色を変えて目立たせる。
 * 上のボタンで「デイ・英語・パソコン」に絞りこめる。いちばん下に、その日に来るのに
 * 送迎がない子（保護者の送り迎え）を「送迎なし」として並べる。
 */
type CourseFilter = 'all' | UnitCourse

const FILTERS: { key: CourseFilter; label: string }[] = [
  { key: 'all', label: '全体' },
  ...UNIT_COURSES,
]

const FILTER_STORAGE_KEY = 'liff-staff-transport-course'

function loadFilter(): CourseFilter {
  try {
    const v = window.localStorage.getItem(FILTER_STORAGE_KEY)
    if (v === 'all' || UNIT_COURSES.some((c) => c.key === v)) return v as CourseFilter
  } catch {
    // 保存できない環境では毎回「全体」から
  }
  return 'all'
}

export function TransportTab({
  accessToken,
  date,
  reloadKey,
}: {
  accessToken: string
  date: string
  reloadKey: number
}) {
  // 前に選んだ区分を覚えておく（この端末だけ。全体タブを開いたときに読む）
  const [filter, setFilter] = useState<CourseFilter>(loadFilter)
  const chooseFilter = (next: CourseFilter) => {
    setFilter(next)
    try {
      window.localStorage.setItem(FILTER_STORAGE_KEY, next)
    } catch {
      // 保存できなくても絞りこみはそのまま使える
    }
  }
  const { result, loading, changed } = useTransportData(accessToken, date, reloadKey)
  const today = getTodayJST()
  const ctl = useCheckController(accessToken, date, today, changed, result?.kind === 'ok' && result.data.canManage)

  if (!result) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
      </div>
    )
  }

  if (result.kind === 'error') {
    return (
      <div className="px-3 pt-4">
        <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 text-sm text-red-500 text-center">
          送迎を取得できませんでした
        </div>
      </div>
    )
  }

  // 絞りこみ：便の中から区分の合う子だけを残し、子が残らない便は出さない。
  // 便の時刻は残った子の中で一番早い時刻にする（ほかの区分の子の時刻で並ばないように）
  const { data } = result
  const trips = data.trips
    .map((trip) => {
      if (filter === 'all') return trip
      const children = trip.children.filter((c) => c.course === filter)
      const times = children.filter((c) => !c.isAbsent && c.time).map((c) => c.time as string).sort()
      return { ...trip, children, time: times[0] ?? (children.length > 0 ? trip.time : null) }
    })
    .filter((trip) => trip.children.length > 0)
  const noTransport = data.noTransport.filter((c) => filter === 'all' || c.courses.includes(filter))
  const mineCount = trips.filter((t) => t.isMine).length
  const filterLabel = FILTERS.find((f) => f.key === filter)?.label ?? '全体'

  return (
    <>
    <div className={`px-3 pt-4 space-y-2 transition-opacity ${loading ? 'opacity-50' : ''}`}>
      <div className="flex gap-1.5" role="tablist" aria-label="送迎の絞りこみ">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => chooseFilter(f.key)}
            className={`flex-1 rounded-full py-1.5 text-xs font-bold transition-colors ${
              filter === f.key ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-gray-500 border border-gray-200'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 px-1 pt-1">
        <Car className="h-3.5 w-3.5" />
        {filter !== 'all' && <span className="text-indigo-600">{filterLabel}の</span>}
        送迎 {trips.length}便
        {mineCount > 0 && <span className="text-indigo-600">（うち自分 {mineCount}便）</span>}
      </p>

      {date === today && !data.canManage && (
        <p className="text-[11px] text-gray-500 px-1">押せるのは自分の便の「乗った」「送った」だけです。欠席・送り迎えの変更や時刻の直しは管理の担当へ</p>
      )}

      {date === today && data.uncheckedCount > 0 && (
        <p className="flex items-center gap-1 text-[11px] font-bold text-red-600 px-1">
          <AlertTriangle className="h-3.5 w-3.5" />
          今日の未チェック {data.uncheckedCount}人（全体）
        </p>
      )}

      {trips.length === 0 ? (
        <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 text-sm text-gray-400">
          {filter === 'all' ? 'この日の送迎はありません' : `この日の${filterLabel}の送迎はありません`}
        </div>
      ) : (
        trips.map((trip) => <TripCard key={trip.key} ctl={ctl} trip={trip} variant="all" />)
      )}

      <NoTransportCard
        ctl={ctl}
        list={noTransport}
        courseLabel={(c) => UNIT_COURSES.find((u) => u.key === c.courses[0])?.label ?? ''}
      />

      <p className="text-center text-[10px] text-gray-400 pt-1">
        {ctl.canPress
          ? 'ボタンを押すと、予定の時刻で出席の記録に入ります。便・運転手の変更は管理画面から'
          : '今日以外の日は表示だけです。直すときは出席管理から'}
      </p>
    </div>
    {/* 下から出る画面・エラーの知らせは、読み込み中に薄くならないよう外に置く */}
    {ctl.sheets}
    </>
  )
}
