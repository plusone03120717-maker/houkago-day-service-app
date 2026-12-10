import { createClient } from '@/lib/supabase/server'
import Link from 'next/link'
import { ArrowLeft, AlertCircle } from 'lucide-react'
import { buildMonthInvoices } from '@/lib/billing/copay-invoice'
import { InvoiceMonthView } from '@/components/billing/invoice-month-view'
import { ALL_UNITS } from '@/lib/attendance-board-data'
import { requireMoneyAccess } from '@/lib/require-admin'
import { sortUnits } from '@/lib/unit-order'

export const dynamic = 'force-dynamic'

export default async function InvoicesPage({
  params,
  searchParams,
}: {
  params: Promise<{ yearMonth: string }>
  searchParams: Promise<{ unit?: string }>
}) {
  await requireMoneyAccess()
  const { yearMonth } = await params
  const { unit: unitParam } = await searchParams
  const supabase = await createClient()

  const year = yearMonth.slice(0, 4)
  const month = yearMonth.slice(4, 6)

  const { data: unitsRaw } = await supabase.from('units').select('id, name').order('name')
  // プラスワン1 → プラスワン2 → 児童発達支援 の順（@/lib/unit-order）
  const units = sortUnits((unitsRaw ?? []) as Array<{ id: string; name: string }>)
  // ユニット未指定は「すべて」。まず全ユニットを続けて表示し、
  // そこからユニットボタンで絞り込む。
  const showAllUnits = !unitParam || unitParam === ALL_UNITS
  const targetUnits = showAllUnits ? units : units.filter((u) => u.id === unitParam)

  if (targetUnits.length === 0) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-gray-900">利用者負担額</h1>
        <p className="text-sm text-gray-500">ユニットが登録されていません。</p>
      </div>
    )
  }

  // 単位数単価・日中一時の送迎加算額はユニットごとに違うので、ユニット単位で組み立てる
  const results = await Promise.all(
    targetUnits.map((u) => buildMonthInvoices(supabase, u.id, yearMonth))
  )

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Link href={`/billing?year=${year}&month=${parseInt(month)}`} className="rounded-lg border border-gray-200 p-2 hover:bg-gray-50">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-gray-900">
            {year}年{month}月 利用者負担額
          </h1>
          <p className="mt-0.5 text-sm text-gray-500">
            給付費の1割・日中一時支援・活動プログラム・実費をまとめて請求書／領収書にします
          </p>
        </div>
      </div>

      {units.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {/* 既定は「すべて」。そこからユニットごとに絞り込む */}
          <Link
            href={`/billing/${yearMonth}/invoices?unit=${ALL_UNITS}`}
            className={`rounded-full border px-3 py-1 text-sm transition-colors ${
              showAllUnits
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            すべて
          </Link>
          {units.map((u) => (
            <Link
              key={u.id}
              href={`/billing/${yearMonth}/invoices?unit=${u.id}`}
              className={`rounded-full border px-3 py-1 text-sm transition-colors ${
                !showAllUnits && u.id === unitParam
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              {u.name}
            </Link>
          ))}
        </div>
      )}

      {results.map((result) => (
        <section key={result.unitId} className="space-y-2">
          {/* 「すべて」表示ではユニットごとに区切って並べる */}
          {showAllUnits && (
            <h2 className="text-sm font-semibold text-gray-700">{result.unitName}</h2>
          )}

          {result.fatal ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              {result.fatal}
            </div>
          ) : (
            <InvoiceMonthView
              unitId={result.unitId}
              unitName={result.unitName}
              yearMonth={yearMonth}
              invoices={result.children}
            />
          )}

          <p className="text-xs text-gray-400">
            単位数単価 {result.unitPrice}円 / 日中一時の送迎加算 片道{result.daytimeTransportFee}円（
            <Link href="/settings/daytime-rates" className="text-indigo-600 hover:underline">
              設定を変更
            </Link>
            ）
          </p>
        </section>
      ))}
    </div>
  )
}
