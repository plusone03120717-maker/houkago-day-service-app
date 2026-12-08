// 前の月の請求の訂正を、後の月の国保連取込CSV（請求書・明細書 K112／実績記録票 K611）に一緒に載せる
// （2026-12-08 スタッフの要望）。
//
// 前の月の児童の請求ページで「〇月分のCSVに一緒に載せる」を選ぶと、billing_details.resubmit_year_month に
// その月（YYYYMM）が入る。その月のCSVを出すとき、ここで印のついた分を読み、前の月のサービス提供年月のまま載せる。
// 過誤のあとの再請求は、市町村への過誤申立が済んでから載せる（済む前に送ると「支払確定済み」で返戻になる）。

import type { createClient } from '@/lib/supabase/server'
import type { BillingScope } from './scope'

type SupabaseLike = Awaited<ReturnType<typeof createClient>>

export type ResubmitTarget = {
  /** 訂正する前の月（サービス提供年月 YYYYMM） */
  yearMonth: string
  /** その月の、印のついた請求明細がある billing_monthly.id */
  billingMonthlyIds: string[]
  /** 載せる児童 */
  childIds: Set<string>
}

export type ResubmitRow = {
  detailId: string
  childId: string
  childName: string
  yearMonth: string
  unitId: string
  billingMonthlyId: string
}

/** この CSV（scope の事業所・月）に一緒に載せる、前の月の訂正分を読む */
export async function loadResubmitRows(
  supabase: SupabaseLike,
  scope: Pick<BillingScope, 'yearMonth' | 'unitIds'>,
): Promise<{ rows: ResubmitRow[]; error: string | null }> {
  if (scope.unitIds.length === 0) return { rows: [], error: null }
  const { data, error } = await supabase
    .from('billing_details')
    .select('id, child_id, billing_monthly_id, billing_monthly!inner(year_month, unit_id), children(name)')
    .eq('resubmit_year_month', scope.yearMonth)
    .in('billing_monthly.unit_id', scope.unitIds)
  if (error) return { rows: [], error: `前の月の訂正分が読めませんでした: ${error.message}` }
  const rows = ((data ?? []) as unknown as Array<{
    id: string
    child_id: string
    billing_monthly_id: string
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
    }))
  return { rows, error: null }
}

/** 印のついた分を月ごとにまとめる（古い月から） */
export async function loadResubmitTargets(
  supabase: SupabaseLike,
  scope: Pick<BillingScope, 'yearMonth' | 'unitIds'>,
): Promise<{ targets: ResubmitTarget[]; rows: ResubmitRow[]; error: string | null }> {
  const { rows, error } = await loadResubmitRows(supabase, scope)
  if (error) return { targets: [], rows, error }
  const byMonth = new Map<string, ResubmitTarget>()
  for (const r of rows) {
    const t = byMonth.get(r.yearMonth) ?? { yearMonth: r.yearMonth, billingMonthlyIds: [], childIds: new Set<string>() }
    t.childIds.add(r.childId)
    // 印のついた請求明細の月の請求だけを読む（同じ児童の別のユニットの明細までは載せない）
    if (!t.billingMonthlyIds.includes(r.billingMonthlyId)) t.billingMonthlyIds.push(r.billingMonthlyId)
    byMonth.set(r.yearMonth, t)
  }
  const targets = [...byMonth.values()].sort((a, b) => a.yearMonth.localeCompare(b.yearMonth))
  return { targets, rows, error: null }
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
