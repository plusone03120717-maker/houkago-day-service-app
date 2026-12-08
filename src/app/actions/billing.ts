'use server'

import { createClient } from '@/lib/supabase/server'
import { hasMoneyAccess } from '@/lib/require-admin'
import { revalidatePath } from 'next/cache'
import { recalcUnitMonth, type RecalcResult } from '@/lib/billing/recalc'

export async function updateBillingDetail(
  id: string,
  values: {
    total_days: number
    total_units: number
    unit_price: number
    billed_amount: number
    copay_amount: number
    service_code: string
  }
): Promise<{ error?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'ログインが必要です' }
  if (!(await hasMoneyAccess())) return { error: '請求はシステム管理者だけが扱えます' }

  // 手入力した時点で、再集計で作られたサービスコード別内訳は実態と合わなくなる。
  // 古い内訳のままCSVに出力されないよう、あわせて破棄する。
  const { error } = await supabase
    .from('billing_details')
    .update({ ...values, service_breakdown: [], recalculated_at: null })
    .eq('id', id)

  if (error) return { error: error.message }
  return {}
}

export type { RecalcResult } from '@/lib/billing/recalc'

/**
 * 出席実績から請求明細を作り直す。
 * 児童別の月次サービス実績と同じ判定で単位数を積み上げるため、画面の〇と請求額が一致する。
 * 確定チェックは引き継ぐ。手入力した値は上書きされる。
 */
export async function recalcBillingFromRecords(
  unitId: string,
  yearMonth: string,
): Promise<RecalcResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return {
      childCount: 0, totalDays: 0, totalUnits: 0, billedAmount: 0, childErrors: [], warnings: [],
      error: 'ログインが必要です',
    }
  }
  if (!(await hasMoneyAccess())) {
    return {
      childCount: 0, totalDays: 0, totalUnits: 0, billedAmount: 0, childErrors: [], warnings: [],
      error: '請求はシステム管理者だけが扱えます',
    }
  }

  const result = await recalcUnitMonth(supabase, unitId, yearMonth)

  revalidatePath('/billing')
  revalidatePath(`/billing/${yearMonth}`)
  return result
}

/**
 * 児童別の実績画面で変更したあと、その児童の請求明細だけを自動で作り直す。
 * 請求データがまだない月と、明細を手入力で直した児童は触らない（skipped で理由を返す）。
 * yearMonth は YYYYMM。
 */
export async function recalcChildBilling(
  unitId: string,
  yearMonth: string,
  childId: string,
): Promise<RecalcResult> {
  const empty = { childCount: 0, totalDays: 0, totalUnits: 0, billedAmount: 0, childErrors: [], warnings: [] }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ...empty, error: 'ログインが必要です' }
  if (!(await hasMoneyAccess())) return { ...empty, skipped: 'no_access' }

  const result = await recalcUnitMonth(supabase, unitId, yearMonth, { childId })

  // うちが上限管理の児童は、結果票の当事業所の総費用額も作り直した明細にそろえる
  // （上限管理の画面で保存したときと同じ。そろえないと結果票と国保連の明細書がずれる）
  if (!result.error && !result.skipped) {
    await syncSelfUpperLimitTotal(supabase, unitId, yearMonth, childId)
  }

  revalidatePath('/billing')
  revalidatePath(`/billing/${yearMonth}`)
  revalidatePath(`/billing/${yearMonth}/upper-limit`)
  return result
}

async function syncSelfUpperLimitTotal(
  supabase: Awaited<ReturnType<typeof createClient>>,
  unitId: string,
  yearMonth: string,
  childId: string,
) {
  const { data: record } = await supabase
    .from('upper_limit_managements')
    .select('id')
    .eq('child_id', childId)
    .eq('year_month', yearMonth)
    .eq('is_self_managed', true)
    .maybeSingle()
  if (!record) return

  const { data: detail } = await supabase
    .from('billing_details')
    .select('total_units, unit_price, billing_monthly!inner (unit_id, year_month, units (facilities (facility_number)))')
    .eq('child_id', childId)
    .eq('billing_monthly.unit_id', unitId)
    .eq('billing_monthly.year_month', yearMonth)
    .maybeSingle()
  const d = detail as unknown as {
    total_units: number
    unit_price: number
    billing_monthly: { units: { facilities: { facility_number: string | null } | null } | null } | null
  } | null
  const facilityNumber = d?.billing_monthly?.units?.facilities?.facility_number ?? ''
  if (!d || !facilityNumber) return

  await supabase
    .from('upper_limit_management_offices')
    .update({ total_cost: Math.floor(d.total_units * Number(d.unit_price)) })
    .eq('management_id', (record as { id: string }).id)
    .eq('office_number', facilityNumber)
}

/**
 * 前の月の請求の訂正を、後の月の国保連取込CSVに一緒に載せる印をつける／外す（2026-12-08 スタッフの要望）。
 * resubmitYearMonth は一緒に載せるCSVのサービス提供年月（YYYYMM）。null で外す。
 */
export async function setBillingResubmit(
  billingDetailId: string,
  resubmitYearMonth: string | null,
): Promise<{ error?: string }> {
  if (!(await hasMoneyAccess())) return { error: '請求・給与はシステム管理者だけが扱えます' }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'ログインが切れています' }
  if (resubmitYearMonth !== null) {
    const mm = Number(resubmitYearMonth.slice(4, 6))
    if (!/^\d{6}$/.test(resubmitYearMonth) || mm < 1 || mm > 12) return { error: '月の形が正しくありません' }
    // 載せる先は今月まで（日本時間）
    const jst = new Date(Date.now() + 9 * 60 * 60 * 1000)
    const thisMonth = `${jst.getUTCFullYear()}${String(jst.getUTCMonth() + 1).padStart(2, '0')}`
    if (resubmitYearMonth > thisMonth) return { error: '載せる先は今月までの月を選んでください' }
  }
  if (resubmitYearMonth !== null) {
    // 載せる先は、訂正する月より後の月だけ
    const { data: detail } = await supabase
      .from('billing_details')
      .select('billing_monthly(year_month, units(is_billing_target))')
      .eq('id', billingDetailId)
      .maybeSingle()
    const monthly = detail?.billing_monthly as unknown as
      { year_month: string; units: { is_billing_target: boolean } | null } | null
    const ym = monthly?.year_month
    if (!ym) return { error: '請求明細が見つかりません' }
    if (!monthly?.units?.is_billing_target) return { error: 'このユニットは国保連請求の対象外です' }
    if (!(resubmitYearMonth > ym)) return { error: '載せる先は、訂正する月より後の月を選んでください' }
  }
  const { error } = await supabase
    .from('billing_details')
    .update({ resubmit_year_month: resubmitYearMonth, resubmit_exported_at: null })
    .eq('id', billingDetailId)
  if (error) return { error: error.message }
  revalidatePath('/billing', 'layout')
  return {}
}
