'use client'

import { Car, Loader2 } from 'lucide-react'
import { getTodayJST } from '@/lib/utils'
import { TripCard, useCheckController, useTransportData } from './transport-check'

/**
 * 「自分」タブの送迎担当（2026-12-09）。全体の送迎と同じ便カード・同じボタンで、
 * 自分が運転する便だけを出す。運転する人はここだけ見れば足りる。
 */
export function MyTransportSection({
  accessToken,
  date,
  reloadKey,
}: {
  accessToken: string
  date: string
  reloadKey: number
}) {
  const { result, loading, changed } = useTransportData(accessToken, date, reloadKey)
  const ctl = useCheckController(accessToken, date, getTodayJST(), changed, result?.kind === 'ok' && result.data.canManage)
  const mine = result?.kind === 'ok' ? result.data.trips.filter((t) => t.isMine) : []

  return (
    <>
    <div className={`transition-opacity ${loading && result ? 'opacity-50' : ''}`}>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 mb-2 px-1">
        <Car className="h-3.5 w-3.5" />
        送迎担当{mine.length > 0 && `（${mine.length}便）`}
      </p>
      {!result ? (
        <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 flex justify-center">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
        </div>
      ) : result.kind === 'error' ? (
        <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 text-sm text-red-500">送迎を取得できませんでした</div>
      ) : mine.length === 0 ? (
        <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 text-sm text-gray-400">この日の送迎担当はありません</div>
      ) : (
        <div className="space-y-2">
          {mine.map((trip) => <TripCard key={trip.key} ctl={ctl} trip={trip} variant="mine" />)}
          {ctl.canPress && (
            <p className="text-[10px] text-gray-400 px-1">
              入るのは予定の時刻です。事業所に着いてから押してもかまいません。
              {ctl.canManage ? '違った日は緑の印を押して直します' : '欠席・送り迎えの変更や時刻の直しは管理の担当へ'}
            </p>
          )}
        </div>
      )}
    </div>
    {ctl.sheets}
    </>
  )
}
