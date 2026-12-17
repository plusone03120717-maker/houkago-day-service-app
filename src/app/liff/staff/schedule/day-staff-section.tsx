'use client'

import { useEffect, useState } from 'react'
import { Loader2, Users } from 'lucide-react'
import type { DayStaff } from '@/app/api/liff/staff/schedule/day-staff/route'

/**
 * スタッフ LINE の「自分」の1日の画面に出す、その日の出勤者（シフトから・見るだけ）。
 * 2026-12-17 スタッフの頼み。「休み」「有休」の人は出さない。
 */

const SHIFT_SHORT: Record<string, { label: string; color: string }> = {
  full:      { label: '全日', color: 'bg-indigo-100 text-indigo-700' },
  morning:   { label: '午前', color: 'bg-blue-100 text-blue-700' },
  afternoon: { label: '午後', color: 'bg-teal-100 text-teal-700' },
}

type Result =
  | { key: string; kind: 'ok'; staff: DayStaff[] }
  | { key: string; kind: 'error' }

export function DayStaffSection({ accessToken, date, reloadKey }: { accessToken: string; date: string; reloadKey: number }) {
  const [result, setResult] = useState<Result | null>(null)
  const key = `${date}#${reloadKey}`
  const loading = result?.key !== key

  useEffect(() => {
    let cancelled = false
    fetch('/api/liff/staff/schedule/day-staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken, date }),
    })
      .then(async (r) => {
        const json = await r.json() as { staff?: DayStaff[] }
        if (cancelled) return
        setResult(r.ok ? { key, kind: 'ok', staff: json.staff ?? [] } : { key, kind: 'error' })
      })
      .catch(() => {
        if (!cancelled) setResult({ key, kind: 'error' })
      })
    return () => { cancelled = true }
  }, [accessToken, date, key])

  // 別の日を読みこんでいる間は、前の日の一覧を出さない
  const sameDay = result?.key.split('#')[0] === date

  return (
    <div>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 mb-2 px-1">
        <Users className="h-3.5 w-3.5" />
        この日の出勤者（シフトから）
        {result?.kind === 'ok' && !loading && <span className="text-indigo-600">{result.staff.length}名</span>}
      </p>
      <div className={`bg-white rounded-2xl shadow-sm px-3 py-3 transition-opacity ${loading && sameDay ? 'opacity-60' : ''}`}>
        {!result || !sameDay ? (
          <div className="flex items-center justify-center py-4">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
          </div>
        ) : result.kind === 'error' ? (
          <p className="text-sm text-red-500 text-center py-2">出勤者を取得できませんでした</p>
        ) : result.staff.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-2">シフトが登録されていません</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {result.staff.map((s, i) => {
              const label = SHIFT_SHORT[s.shiftType]
              return (
                <li key={i} className="flex items-center gap-2 py-2">
                  <span className="text-sm font-medium text-gray-800 flex-1 truncate">
                    {s.name}
                    {s.isMe && <span className="ml-1.5 text-[10px] text-indigo-500">（自分）</span>}
                  </span>
                  {label && (
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 ${label.color}`}>{label.label}</span>
                  )}
                  <span className="text-xs text-gray-500 tabular-nums shrink-0 w-[5.5rem] text-right">
                    {s.startTime || s.endTime ? `${s.startTime ?? '?'}〜${s.endTime ?? '?'}` : '時間未定'}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
