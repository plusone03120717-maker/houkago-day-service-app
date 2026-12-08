import { createClient } from '@/lib/supabase/server'
import { compareUnitNames } from '@/lib/unit-order'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ArrowLeft, AlertCircle, Receipt, Printer } from 'lucide-react'
import { BillingExportButton } from '@/components/billing/billing-export-button'
import { KokuhorenExportButton } from '@/components/billing/kokuhoren-export-button'
import { loadResubmitRows, type ResubmitRow } from '@/lib/kokuhoren/resubmit'
import { AiCheckButton } from '@/components/billing/ai-check-button'
import { RecalcBillingButton } from '@/components/billing/recalc-billing-button'
import { ActualCostForm } from '@/components/billing/actual-cost-form'
import { BillingDetailsTable } from '@/components/billing/billing-details-table'
import { RefreshOnFocus } from '@/components/refresh-on-focus'
import { isDefaultParticipationChild, participatedNamesByAttendance, type ActivityParticipationRow } from '@/lib/billing/default-activities'
import { requireMoneyAccess } from '@/lib/require-admin'

type BillingDetail = {
  id: string
  child_id: string
  total_days: number
  total_units: number
  service_code: string | null
  unit_price: number
  copay_amount: number
  billed_amount: number
  errors: string[]
  service_breakdown: { code: string | null; name: string; unitCount: number; count: number; units: number }[]
  children: { name: string; name_kana: string | null } | null
}

type BillingMonthly = {
  id: string
  unit_id: string
  year_month: string
  status: string
  billing_details: BillingDetail[]
  units: { name: string; service_type: string; facilities: { name: string; facility_number: string } | null } | null
}

type ActualCost = {
  id: string
  child_id: string
  date: string
  item_name: string
  amount: number
  billing_monthly_id: string | null
  children: { name: string } | null
}

type ExtraChargeRow = {
  child_id: string
  child_name: string
  child_kana: string
  program_name: string
  extra_charge: number
  unit_id: string
}

const statusLabel: Record<string, string> = {
  draft: '作成中',
  checked: 'チェック済',
  exported: 'CSV出力済',
  submitted: '提出済',
  finalized: '確定',
}

const statusVariant: Record<string, 'secondary' | 'warning' | 'default' | 'success'> = {
  draft: 'secondary',
  checked: 'warning',
  exported: 'default',
  submitted: 'success',
  finalized: 'success',
}

export default async function BillingDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ yearMonth: string }>
  searchParams: Promise<{ unit?: string }>
}) {
  await requireMoneyAccess()
  const { yearMonth } = await params
  const { unit: unitId } = await searchParams
  const supabase = await createClient()
  const year = yearMonth.slice(0, 4)
  const month = yearMonth.slice(4, 6)

  let query = supabase
    .from('billing_monthly')
    .select(`
      id, unit_id, year_month, status,
      units (name, service_type, facilities (name, facility_number)),
      billing_details (id, child_id, total_days, total_units, service_code, unit_price, copay_amount, billed_amount, errors, service_breakdown, children (name, name_kana))
    `)
    .eq('year_month', yearMonth)

  if (unitId) {
    query = query.eq('unit_id', unitId)
  }

  const { data: billingRaw } = await query
  // ユニットの順（プラスワン1 → プラスワン2 → 児童発達支援・@/lib/unit-order）に並べる
  const billings = ((billingRaw ?? []) as unknown as BillingMonthly[]).sort((a, b) =>
    compareUnitNames(a.units?.name, b.units?.name)
  )

  const billingIds = billings.map((b) => b.id)

  // 前の月の訂正で、この月のCSVに一緒に載せる分（ユニットごと）
  const resubmitByUnit = new Map<string, ResubmitRow[]>()
  const { rows: resubmitRows } = await loadResubmitRows(supabase, {
    yearMonth,
    unitIds: [...new Set(billings.map((b) => b.unit_id))],
  })
  for (const r of resubmitRows) resubmitByUnit.set(r.unitId, [...(resubmitByUnit.get(r.unitId) ?? []), r])
  const { data: actualCostsRaw } = billingIds.length > 0
    ? await supabase
        .from('billing_actual_costs')
        .select('id, child_id, date, item_name, amount, billing_monthly_id, children(name)')
        .in('billing_monthly_id', billingIds)
        .order('date')
    : { data: [] }
  const actualCosts = (actualCostsRaw ?? []) as unknown as ActualCost[]

  // 保険適用外料金の集計
  const unitIds = billings.map((b) => b.unit_id)
  const nextMonthYear = month === '12' ? String(parseInt(year) + 1) : year
  const nextMonthNum = month === '12' ? '01' : String(parseInt(month) + 1).padStart(2, '0')
  const dateStart = `${year}-${month}-01`
  const dateEnd = `${nextMonthYear}-${nextMonthNum}-01`

  const extraChargeRows: ExtraChargeRow[] = []
  if (unitIds.length > 0) {
    const { data: attendancesRaw } = await supabase
      .from('daily_attendance')
      .select('id, child_id, unit_id, status, children(name, name_kana, service_type)')
      .in('unit_id', unitIds)
      .gte('date', dateStart)
      .lt('date', dateEnd)
    const attendances = (attendancesRaw ?? []) as unknown as { id: string; child_id: string; unit_id: string; status: string; children: { name: string; name_kana: string | null; service_type: string | null } | null }[]

    if (attendances.length > 0) {
      const attendanceIds = attendances.map((a) => a.id)
      const attendanceMap = Object.fromEntries(attendances.map((a) => [a.id, a]))

      const [{ data: activitiesRaw }, { data: chargedProgramsRaw }] = await Promise.all([
        supabase
          .from('daily_activities')
          .select('attendance_id, participated, activity_programs(name)')
          .in('attendance_id', attendanceIds)
          .not('program_id', 'is', null),
        supabase.from('activity_programs').select('name, extra_charge').gt('extra_charge', 0),
      ])
      const priceByProgram = new Map(
        ((chargedProgramsRaw ?? []) as { name: string; extra_charge: number }[]).map((p) => [p.name, p.extra_charge]),
      )
      // 放デイの児童の出席日は おやつ・学習教材 を既定で参加として数える（日々の記録で外した日を除く）
      const participatedByAtt = participatedNamesByAttendance(
        attendances
          .filter((a) => a.status === 'attended' && isDefaultParticipationChild(a.children?.service_type))
          .map((a) => a.id),
        (activitiesRaw ?? []) as unknown as ActivityParticipationRow[],
      )

      for (const [attendanceId, names] of participatedByAtt) {
        const att = attendanceMap[attendanceId]
        if (!att) continue
        for (const name of names) {
          const price = priceByProgram.get(name)
          if (price == null) continue
          extraChargeRows.push({
            child_id: att.child_id,
            child_name: att.children?.name ?? '—',
            child_kana: att.children?.name_kana ?? att.children?.name ?? '',
            program_name: name,
            extra_charge: price,
            unit_id: att.unit_id,
          })
        }
      }
    }
  }

  return (
    <div className="space-y-5">
      <RefreshOnFocus />
      <div className="flex items-center gap-3">
        <Link href={`/billing?year=${year}&month=${parseInt(month)}`} className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{year}年{month}月 請求明細</h1>
          <p className="text-sm text-gray-500 mt-0.5">ユニット別・児童別の請求詳細</p>
        </div>
      </div>

      {billings.map((billing) => {
        const unit = billing.units
        // 利用者は50音順（よみがな未登録は氏名で代用）
        const details = [...(billing.billing_details ?? [])].sort((a, b) =>
          (a.children?.name_kana ?? a.children?.name ?? '').localeCompare(b.children?.name_kana ?? b.children?.name ?? '', 'ja'),
        )
        const totalBilled = details.reduce((s, d) => s + d.billed_amount, 0)
        const totalCopay = details.reduce((s, d) => s + d.copay_amount, 0)
        const errorDetails = details.filter((d) => Array.isArray(d.errors) && d.errors.length > 0)

        const billCosts = actualCosts.filter((c) => c.billing_monthly_id === billing.id)
        const unitExtraCharges = extraChargeRows
          .filter((r) => r.unit_id === billing.unit_id)
          .sort((a, b) => a.child_kana.localeCompare(b.child_kana, 'ja'))
        // 児童ごとに集計
        const extraByChild = unitExtraCharges.reduce<Record<string, { name: string; items: { program: string; amount: number }[]; total: number }>>((acc, r) => {
          if (!acc[r.child_id]) acc[r.child_id] = { name: r.child_name, items: [], total: 0 }
          acc[r.child_id].items.push({ program: r.program_name, amount: r.extra_charge })
          acc[r.child_id].total += r.extra_charge
          return acc
        }, {})
        const extraTotal = unitExtraCharges.reduce((s, r) => s + r.extra_charge, 0)

        const childOptions = details.map((d) => ({
          child_id: d.child_id,
          name: d.children?.name ?? '—',
        }))

        return (
          <Card key={billing.id}>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base">{unit?.name ?? 'ユニット不明'}</CardTitle>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {unit?.facilities?.name} | 事業所番号: {unit?.facilities?.facility_number}
                  </p>
                </div>
                <Badge variant={statusVariant[billing.status] ?? 'secondary'}>
                  {statusLabel[billing.status] ?? billing.status}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* サマリ */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-gray-50 rounded text-center">
                  <p className="text-xl font-bold text-gray-900">{details.length}</p>
                  <p className="text-xs text-gray-500">児童数</p>
                </div>
                <div className="p-3 bg-gray-50 rounded text-center">
                  <p className="text-xl font-bold text-gray-900">{details.reduce((s, d) => s + d.total_days, 0)}</p>
                  <p className="text-xs text-gray-500">総利用日数</p>
                </div>
                <div className="p-3 bg-indigo-50 rounded text-center">
                  <p className="text-xl font-bold text-indigo-600">{totalBilled.toLocaleString()}円</p>
                  <p className="text-xs text-gray-500">給付費請求額</p>
                </div>
                <div className="p-3 bg-orange-50 rounded text-center">
                  <p className="text-xl font-bold text-orange-600">{totalCopay.toLocaleString()}円</p>
                  <p className="text-xs text-gray-500">利用者負担合計</p>
                </div>
              </div>

              {/* エラー表示 */}
              {errorDetails.length > 0 && (
                <div className="border border-red-200 rounded p-3 bg-red-50 space-y-1">
                  <div className="flex items-center gap-2 text-red-700 font-medium text-sm">
                    <AlertCircle className="h-4 w-4" />
                    {errorDetails.length}件のエラーがあります
                  </div>
                  {errorDetails.map((d) => (
                    <div key={d.id} className="text-xs text-red-600 ml-6">
                      {d.children?.name}: {(d.errors as string[]).join(', ')}
                    </div>
                  ))}
                </div>
              )}

              {/* 出席実績からの再集計 */}
              <RecalcBillingButton unitId={billing.unit_id} yearMonth={yearMonth} />

              {/* 利用者負担額（請求書・領収書） */}
              <Link
                href={`/billing/${yearMonth}/invoices?unit=${billing.unit_id}`}
                className="flex items-center justify-between rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 transition-colors hover:bg-orange-100"
              >
                <div>
                  <p className="text-sm font-medium text-orange-900">利用者負担額の請求書・領収書</p>
                  <p className="text-xs text-orange-700 mt-0.5">
                    給付費の1割・日中一時支援・おやつ代などの加算・実費をまとめて発行します
                  </p>
                </div>
                <Receipt className="h-5 w-5 text-orange-500" />
              </Link>

              {/* 児童別明細（編集可） */}
              <BillingDetailsTable initial={details} />

              {/* 保険適用外料金集計 */}
              {Object.keys(extraByChild).length > 0 && (
                <div className="border border-amber-200 rounded-lg overflow-hidden">
                  <div className="bg-amber-50 px-3 py-2 flex items-center justify-between">
                    <p className="text-sm font-semibold text-amber-800">保険適用外料金</p>
                    <p className="text-sm font-bold text-amber-700">合計: {extraTotal.toLocaleString()}円</p>
                  </div>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-xs text-gray-500 border-b border-amber-100">
                        <th className="px-3 py-1.5 text-left font-medium">氏名</th>
                        <th className="px-3 py-1.5 text-left font-medium">プログラム</th>
                        <th className="px-3 py-1.5 text-right font-medium">料金</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-50">
                      {Object.values(extraByChild).map((child) =>
                        child.items.map((item, idx) => (
                          <tr key={`${child.name}-${idx}`} className="bg-white">
                            <td className="px-3 py-1.5 text-gray-900">{idx === 0 ? child.name : ''}</td>
                            <td className="px-3 py-1.5 text-gray-700">{item.program}</td>
                            <td className="px-3 py-1.5 text-right text-gray-900">{item.amount.toLocaleString()}円</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="bg-amber-50 border-t border-amber-200">
                        <td colSpan={2} className="px-3 py-1.5 text-xs font-medium text-amber-700">児童数: {Object.keys(extraByChild).length}名</td>
                        <td className="px-3 py-1.5 text-right text-sm font-bold text-amber-700">{extraTotal.toLocaleString()}円</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              {/* AIチェック */}
              <AiCheckButton billingMonthlyId={billing.id} />

              {/* 実費管理 */}
              <ActualCostForm
                billingMonthlyId={billing.id}
                unitId={billing.unit_id}
                yearMonth={yearMonth}
                children={childOptions}
                costs={billCosts}
              />

              {/* 上限額管理 */}
              <div className="pt-2 border-t border-gray-100">
                <Link
                  href={`/billing/${yearMonth}/upper-limit?billing=${billing.id}`}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-gray-200 text-sm text-gray-700 hover:bg-gray-50"
                >
                  <Receipt className="h-4 w-4" />
                  上限管理（一覧表・結果票・結果の入力）
                </Link>
                <p className="text-xs text-gray-400 mt-1.5">
                  サイドバーの「上限管理」からも開けます。戻ってきた結果を入力すると、保護者への請求額と明細書の利用者負担額に反映されます。
                </p>
              </div>

              {/* CSV出力 */}
              <div className="space-y-3 pt-2 border-t border-gray-100">
                {(resubmitByUnit.get(billing.unit_id) ?? []).length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-900 space-y-1">
                    <p className="font-semibold">前の月の訂正分も、下の2つのCSVに一緒に載ります</p>
                    <ul className="list-disc list-inside">
                      {(resubmitByUnit.get(billing.unit_id) ?? [])
                        .sort((a, b) => a.yearMonth.localeCompare(b.yearMonth))
                        .map((r) => (
                          <li key={r.detailId}>
                            {r.yearMonth.slice(0, 4)}年{Number(r.yearMonth.slice(4, 6))}月分：{r.childName}
                          </li>
                        ))}
                    </ul>
                    <p className="text-amber-800/80">
                      やめるときは、その児童のその月の請求ページで「載せるのをやめる」を押してください。
                      この月の分をもう送ってあるときは、下の「訂正分だけ」のCSVを出してください（全部を出し直して送ると二重の請求になります）。
                    </p>
                    <div className="space-y-2 pt-1">
                      <KokuhorenExportButton billingMonthlyId={billing.id} onlyResubmit />
                      <KokuhorenExportButton billingMonthlyId={billing.id} kind="service_record" onlyResubmit />
                    </div>
                  </div>
                )}
                <KokuhorenExportButton billingMonthlyId={billing.id} />
                <KokuhorenExportButton billingMonthlyId={billing.id} kind="service_record" />
                <div className="flex gap-2 flex-wrap">
                  <BillingExportButton
                    billingMonthlyId={billing.id}
                    exportType="service_record"
                    label="サービス提供実績CSV（参考）"
                  />
                  <BillingExportButton
                    billingMonthlyId={billing.id}
                    exportType="billing"
                    label="請求情報CSV（参考）"
                  />
                </div>
                <p className="text-xs text-gray-400">
                  国保連取込用CSVはインタフェース仕様書（K112請求書・K122明細書）、サービス提供実績記録票CSVは同仕様書（K611）に準拠。
                  2つとも取込送信ソフトへ取り込んで伝送してください。参考CSVは事業所内確認用です。
                </p>
              </div>

              {/* 帳票の印刷（PDF保存） */}
              <div className="space-y-3 pt-2 border-t border-gray-100">
                <div className="flex gap-2 flex-wrap">
                  <Link
                    href={`/print/kokuhoren/${yearMonth}?billing=${billing.id}`}
                    target="_blank"
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-gray-200 text-sm text-gray-700 hover:bg-gray-50"
                  >
                    <Printer className="h-4 w-4" />
                    請求書・明細書を印刷
                  </Link>
                  <Link
                    href={`/print/service-record/${yearMonth}?billing=${billing.id}`}
                    target="_blank"
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-gray-200 text-sm text-gray-700 hover:bg-gray-50"
                  >
                    <Printer className="h-4 w-4" />
                    実績記録票を印刷
                  </Link>
                </div>
                <p className="text-xs text-gray-400">
                  様式第一（請求書・市町村ごと）・様式第二（明細書・児童ごと）・様式5（実績記録票・児童ごと）を
                  A4縦で印刷できます。ブラウザの印刷画面から「PDFに保存」を選べばPDFになります。
                </p>
              </div>
            </CardContent>
          </Card>
        )
      })}

      {billings.length === 0 && (
        <div className="text-center py-12 text-gray-400">
          <p className="text-sm">この月の請求データがありません</p>
          <Link href="/billing" className="mt-3 inline-block">
            <Button variant="outline" size="sm">請求管理に戻る</Button>
          </Link>
        </div>
      )}
    </div>
  )
}
