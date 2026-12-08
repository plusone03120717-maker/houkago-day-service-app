'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { setBillingResubmit } from '@/app/actions/billing'

/** YYYYMM → 「2026年11月分」 */
function monthLabel(ym: string): string {
  return `${ym.slice(0, 4)}年${Number(ym.slice(4, 6))}月分`
}

/**
 * 前の月の請求の訂正を、後の月の国保連取込CSV（請求書・明細書と実績記録票）に一緒に載せる印（2026-12-08 スタッフの要望）。
 * 訂正した児童の、訂正した月の請求ページに出す。選んだ月のCSVを出すと、この月の分がこの月のサービス提供年月のまま一緒に載る。
 */
export function BillingResubmitControl({
  billingDetailId,
  yearMonth,
  options,
  initialValue,
}: {
  billingDetailId: string
  /** 訂正する月（YYYYMM） */
  yearMonth: string
  /** 載せる先に選べる月（YYYYMM・新しい順） */
  options: string[]
  initialValue: string | null
}) {
  const router = useRouter()
  const [value, setValue] = useState<string | null>(initialValue)
  const [choice, setChoice] = useState<string>(initialValue ?? options[0] ?? '')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const save = (next: string | null) => {
    setError(null)
    startTransition(async () => {
      const res = await setBillingResubmit(billingDetailId, next)
      if (res.error) {
        setError(res.error)
        return
      }
      setValue(next)
      router.refresh()
    })
  }

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-sm space-y-1.5">
      {value ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-amber-900">
            この{monthLabel(yearMonth)}の請求を、{monthLabel(value)}の国保連CSVに訂正分として一緒に載せます
          </span>
          <button
            type="button"
            disabled={pending}
            onClick={() => save(null)}
            className="h-8 px-3 rounded-lg border border-gray-300 bg-white text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {pending ? '保存中…' : '載せるのをやめる'}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-amber-900">訂正した分を</span>
          <select
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            className="h-8 rounded-lg border border-gray-300 bg-white px-2 text-sm"
            aria-label="一緒に載せる国保連CSVの月"
          >
            {options.map((ym) => (
              <option key={ym} value={ym}>{monthLabel(ym)}</option>
            ))}
          </select>
          <span className="text-amber-900">の国保連CSVに一緒に載せる</span>
          <button
            type="button"
            disabled={pending || !choice}
            onClick={() => save(choice)}
            className="h-8 px-3 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-50"
          >
            {pending ? '保存中…' : '載せる'}
          </button>
        </div>
      )}
      <p className="text-xs text-amber-800/80">
        国保連取込用CSVと実績記録票CSVの両方に、{monthLabel(yearMonth)}のまま載ります。
        支払いが決まった請求を直すときは、先に市町村へ過誤申立をしてください（済む前に送ると返戻になります）。
      </p>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}
