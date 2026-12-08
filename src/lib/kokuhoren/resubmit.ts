// 前の月の請求の訂正を、後の月の国保連取込CSV（請求書・明細書 K112／実績記録票 K611）に一緒に載せる
// （2026-12-08 スタッフの要望）。
//
// 前の月の児童の請求ページで「〇月分のCSVに一緒に載せる」を選ぶと、billing_details.resubmit_year_month に
// その月（YYYYMM）が入る。その月のCSVを出すとき、ここで印のついた分を読み、前の月のサービス提供年月のまま載せる。
// 過誤のあとの再請求は、市町村への過誤申立が済んでから載せる（済む前に送ると「支払確定済み」で返戻になる）。

import type { createClient } from '@/lib/supabase/server'
import type { BillingScope } from './scope'

type SupabaseLike = Awaited<ReturnType<typeof createClient>>

export type ResubmitRow = {
  detailId: string
  childId: string
  childName: string
  yearMonth: string
  unitId: string
  billingMonthlyId: string
  /** 請求明細の利用日数（実績記録票と食い違っていないかの確認用） */
  totalDays: number
}

/** この CSV（scope の事業所・月）に一緒に載せる、前の月の訂正分を読む */
export async function loadResubmitRows(
  supabase: SupabaseLike,
  scope: Pick<BillingScope, 'yearMonth' | 'unitIds'>,
): Promise<{ rows: ResubmitRow[]; error: string | null }> {
  if (scope.unitIds.length === 0) return { rows: [], error: null }
  const { data, error } = await supabase
    .from('billing_details')
    .select('id, child_id, total_days, billing_monthly_id, billing_monthly!inner(year_month, unit_id), children(name)')
    .eq('resubmit_year_month', scope.yearMonth)
    .in('billing_monthly.unit_id', scope.unitIds)
  if (error) return { rows: [], error: `前の月の訂正分が読めませんでした: ${error.message}` }
  const rows = ((data ?? []) as unknown as Array<{
    id: string
    child_id: string
    billing_monthly_id: string
    total_days: number | null
    billing_monthly: { year_month: string; unit_id: string } | null
    children: { name: string } | null
  }>)
    .filter((r) => r.billing_monthly)
    .map((r) => ({
      detailId: r.id,
      childId: r.child_id,
      childName: r.children?.name ?? '',
      yearMonth: r.billing_monthly!.year_month,
      unitId: r.billing_monthly!.unit_id,
      billingMonthlyId: r.billing_monthly_id,
      totalDays: r.total_days ?? 0,
    }))
  return { rows, error: null }
}

/** 訂正分を載せたCSVを出した日時を残す（児童のページに「出力済み」と出す） */
export async function markResubmitExported(supabase: SupabaseLike, rows: ResubmitRow[]): Promise<void> {
  if (rows.length === 0) return
  await supabase
    .from('billing_details')
    .update({ resubmit_exported_at: new Date().toISOString() })
    .in('id', rows.map((r) => r.detailId))
}

/** 印のついた分を、請求明細のある月の請求（billing_monthly）ごとにまとめる */
export function groupByMonthly(rows: ResubmitRow[]): Array<{ yearMonth: string; billingMonthlyId: string; rows: ResubmitRow[] }> {
  const map = new Map<string, { yearMonth: string; billingMonthlyId: string; rows: ResubmitRow[] }>()
  for (const r of rows) {
    const g = map.get(r.billingMonthlyId) ?? { yearMonth: r.yearMonth, billingMonthlyId: r.billingMonthlyId, rows: [] }
    g.rows.push(r)
    map.set(r.billingMonthlyId, g)
  }
  return [...map.values()].sort((a, b) => a.yearMonth.localeCompare(b.yearMonth))
}

/** 今月の分に、後の月のCSVに載せる印がついた児童（両方送ると二重請求になる） */
export async function findMarkedInMainMonth(
  supabase: SupabaseLike,
  billingMonthlyIds: string[],
): Promise<string[]> {
  if (billingMonthlyIds.length === 0) return []
  const { data } = await supabase
    .from('billing_details')
    .select('resubmit_year_month, children(name)')
    .in('billing_monthly_id', billingMonthlyIds)
    .not('resubmit_year_month', 'is', null)
  return ((data ?? []) as unknown as Array<{ resubmit_year_month: string; children: { name: string } | null }>).map(
    (r) =>
      `${r.children?.name ?? ''}さんのこの月の分には「${r.resubmit_year_month.slice(0, 4)}年${Number(r.resubmit_year_month.slice(4, 6))}月分のCSVに一緒に載せる」印がついています。両方を送ると二重の請求になります`,
  )
}

/** 「10月分の訂正：山田さん・佐藤さん」のような知らせ */
export function resubmitNotices(rows: ResubmitRow[]): string[] {
  const byMonth = new Map<string, string[]>()
  for (const r of rows) {
    const list = byMonth.get(r.yearMonth) ?? []
    if (!list.includes(r.childName)) list.push(r.childName)
    byMonth.set(r.yearMonth, list)
  }
  return [...byMonth]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ym, names]) =>
      `${ym.slice(0, 4)}年${Number(ym.slice(4, 6))}月分の訂正（${names.length}名：${names.join('・')}）を一緒に載せました。過誤のあとの再請求なら、市町村への過誤申立が済んでいるか確かめてください`,
    )
}
