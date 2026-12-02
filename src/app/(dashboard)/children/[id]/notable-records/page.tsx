import { createClient } from '@/lib/supabase/server'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AlertTriangle, ArrowLeft, ChevronRight } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

/**
 * 子どもごとの「特記事項」の一覧（2026-12-02 スタッフから「モニタリングのように項目を作って一覧で見たい」）。
 * 日々の記録で「特記事項あり」にして書いた内容（daily_records の record_type='notable'）を、新しい日から並べる。
 * 見るだけの画面。直すときは各日の支援記録（日々の記録）から。
 */

type Row = {
  date: string
  units: { name: string } | null
  daily_records:
    | { id: string; content: string; record_type: string }
    | { id: string; content: string; record_type: string }[]
}

type Item = { id: string; date: string; unitName: string | null; content: string }

// 1回に読む出席日の上限（PostgREST の既定と同じ）。届いたら古い分を省いたことを出す
const LIMIT = 1000

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

function dateLabel(date: string): string {
  const d = new Date(`${date}T00:00:00`)
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`
}

export default async function NotableRecordsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()

  const [{ data: childRaw }, { data: rowsRaw, error }] = await Promise.all([
    supabase.from('children').select('id, name').eq('id', id).single(),
    supabase
      .from('daily_attendance')
      .select('date, units(name), daily_records!inner(id, content, record_type)')
      .eq('child_id', id)
      .eq('daily_records.record_type', 'notable')
      .order('date', { ascending: false })
      .limit(LIMIT),
  ])
  if (!childRaw) notFound()
  const child = childRaw as { id: string; name: string }

  const items: Item[] = ((rowsRaw ?? []) as unknown as Row[]).flatMap((row) => {
    const records = Array.isArray(row.daily_records) ? row.daily_records : [row.daily_records]
    return records
      .filter((r) => r.record_type === 'notable' && r.content.trim())
      .map((r) => ({
        id: r.id,
        date: row.date,
        unitName: row.units?.name ?? null,
        content: r.content,
      }))
  })

  // 月ごとにまとめる（新しい月から）
  const months: { key: string; label: string; items: Item[] }[] = []
  for (const it of items) {
    const key = it.date.slice(0, 7)
    let m = months.find((x) => x.key === key)
    if (!m) {
      m = { key, label: `${Number(key.slice(0, 4))}年${Number(key.slice(5, 7))}月`, items: [] }
      months.push(m)
    }
    m.items.push(it)
  }

  return (
    <div className="space-y-5 max-w-2xl">
      <div className="flex items-center gap-3">
        <Link href={`/children/${id}`} className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{child.name}</h1>
          <p className="text-sm text-gray-500 mt-0.5">特記事項（日々の記録で「特記事項あり」にした内容）</p>
        </div>
      </div>

      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">特記事項を読みこめませんでした：{error.message}</p>
      )}

      {!error && items.length === 0 && (
        <Card>
          <CardContent className="p-6 text-center text-sm text-gray-500">
            まだ特記事項はありません。日々の記録で「特記事項あり」にすると、ここに並びます。
          </CardContent>
        </Card>
      )}

      {(rowsRaw?.length ?? 0) >= LIMIT && (
        <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-500">新しい {LIMIT} 日分を出しています。それより古い特記事項は省いています。</p>
      )}

      {months.map((m) => (
        <Card key={m.key}>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              {m.label}
              <span className="text-xs font-normal text-gray-400">{m.items.length}件</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {m.items.map((it) => (
              <Link
                key={it.id}
                href={`/attendance/child/${id}/${it.date}`}
                className="block rounded-lg border border-amber-100 bg-amber-50/50 px-3 py-2.5 hover:bg-amber-50"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
                  <span className="font-semibold text-gray-800">{dateLabel(it.date)}</span>
                  <span className="flex items-center gap-1">
                    {it.unitName}
                    <ChevronRight className="h-3.5 w-3.5" />
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-gray-800">{it.content}</p>
              </Link>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
