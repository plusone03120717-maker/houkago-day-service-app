import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { aggregateUnitMonth } from '@/lib/billing/aggregate'
import {
  buildServiceRecordCsv,
  type FormTypeCode,
  type ServiceRecordChild,
  type ServiceRecordSection,
} from '@/lib/kokuhoren/service-record'
import { loadResubmitRows, resubmitNotices } from '@/lib/kokuhoren/resubmit'
import { resolveBillingScope } from '@/lib/kokuhoren/scope'
import { daytimeOnlyWarnings, findDaytimeOnlyChildren } from '@/lib/kokuhoren/daytime-only'
import { findMultiUnitChildren, multiUnitErrors } from '@/lib/kokuhoren/multi-unit'
import { hasMoneyAccess } from '@/lib/require-admin'

// サービス提供実績記録票CSV（インタフェース仕様準拠: K611）を生成する。
// 請求明細（billing_details）ではなく、出席実績から直接組み立てるため、
// 再集計を実行していなくても最新の実績が出力される。
// 同じ事業所番号の請求対象ユニットをまとめ、様式種別番号は児発(0301)/放デイ(0501)で
// ユニットごとに切り替える。
export async function GET(request: NextRequest) {
  if (!(await hasMoneyAccess())) {
    return NextResponse.json({ error: '請求・給与はシステム管理者だけが扱えます' }, { status: 403 })
  }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(request.url)
  const billingMonthlyId = searchParams.get('billingMonthlyId')
  if (!billingMonthlyId) {
    return NextResponse.json({ error: 'billingMonthlyId is required' }, { status: 400 })
  }

  const scope = await resolveBillingScope(supabase, billingMonthlyId)
  if (scope.error) {
    return NextResponse.json({ errors: [scope.error], warnings: [] }, { status: 422 })
  }
  if (!scope.facilityNumber) {
    return NextResponse.json({ errors: ['施設情報が取得できません'], warnings: [] }, { status: 422 })
  }

  const { data: unitRows } = await supabase
    .from('units')
    .select('id, service_type')
    .in('id', scope.unitIds)
  const serviceTypeByUnit = new Map(
    ((unitRows ?? []) as Array<{ id: string; service_type: string }>).map((u) => [u.id, u.service_type]),
  )

  const yearMonth = scope.yearMonth
  // 日中一時支援だけの児童は市町村の事業なので、実績記録票（国保連）に入れない
  const daytimeOnly = await findDaytimeOnlyChildren(supabase, scope)
  const warnings: string[] = daytimeOnlyWarnings(daytimeOnly)
  const children: ServiceRecordChild[] = []

  // 同じ児童が2つ以上の事業に記録されていると、実績記録票の基本情報が2つできる
  const multiUnit = await findMultiUnitChildren(supabase, scope, new Set(daytimeOnly.keys()))
  if (multiUnit.length > 0) {
    return NextResponse.json({ errors: multiUnitErrors(multiUnit), warnings }, { status: 422 })
  }

  for (const unitId of scope.unitIds) {
    const result = await aggregateUnitMonth(supabase, unitId, yearMonth)
    if (result.fatal) {
      return NextResponse.json({ errors: [result.fatal], warnings }, { status: 422 })
    }
    warnings.push(...result.warnings)

    // 様式種別番号（仕様 2.1.3.6（4）様式と様式種別番号の対応）
    const formTypeCode: FormTypeCode =
      serviceTypeByUnit.get(unitId) === 'development_support' ? '0301' : '0501'

    for (const c of result.children) {
      if (daytimeOnly.has(c.childId)) continue
      children.push({
        childName: c.childName,
        certificateNumber: c.certificateNumber ?? '',
        municipalityCode: c.municipalityCode ?? '',
        formTypeCode,
        days: c.days,
      })
    }
  }

  // 前の月の訂正分（国保連取込用CSVと同じ印）。その月の出席実績から作り、前の月のサービス提供年月のまま載せる
  const onlyResubmit = searchParams.get('onlyResubmit') === '1'
  const resubmit = await loadResubmitRows(supabase, scope)
  if (resubmit.error) {
    return NextResponse.json({ errors: [resubmit.error], warnings }, { status: 422 })
  }
  if (onlyResubmit && resubmit.rows.length === 0) {
    return NextResponse.json({ errors: ['一緒に載せる前の月の訂正分がありません'], warnings: [] }, { status: 422 })
  }
  const resubmitErrors: string[] = []
  const extraSections: ServiceRecordSection[] = []
  for (const ym of [...new Set(resubmit.rows.map((r) => r.yearMonth))].sort()) {
    const rowsOfMonth = resubmit.rows.filter((r) => r.yearMonth === ym)
    const label = `（${ym.slice(0, 4)}年${Number(ym.slice(4, 6))}月分の訂正）`
    const pastChildren: ServiceRecordChild[] = []
    for (const unitId of [...new Set(rowsOfMonth.map((r) => r.unitId))]) {
      const marked = rowsOfMonth.filter((r) => r.unitId === unitId)
      const wanted = new Set(marked.map((r) => r.childId))
      const result = await aggregateUnitMonth(supabase, unitId, ym)
      if (result.fatal) {
        return NextResponse.json({ errors: [`${label}${result.fatal}`], warnings }, { status: 422 })
      }
      for (const r of marked) {
        const agg = result.children.find((c) => c.childId === r.childId)
        if (!agg) {
          resubmitErrors.push(`${label}${r.childName}さんのこの月の実績が見つかりません`)
          continue
        }
        // 明細書（保存してある請求明細）と実績記録票（今の出席実績）が食い違うと返戻になる
        const attended = agg.days.filter((d) => !d.absent).length
        if (attended !== r.totalDays) {
          warnings.push(`${label}${r.childName}さん：請求明細の利用日数（${r.totalDays}日）と出席実績（${attended}日）が違います。その月の請求ページで再集計してから出してください`)
        }
      }
      const formTypeCode: FormTypeCode =
        serviceTypeByUnit.get(unitId) === 'development_support' ? '0301' : '0501'
      for (const c of result.children) {
        if (!wanted.has(c.childId)) continue
        pastChildren.push({
          childName: c.childName,
          certificateNumber: c.certificateNumber ?? '',
          municipalityCode: c.municipalityCode ?? '',
          formTypeCode,
          days: c.days,
        })
      }
    }
    extraSections.push({ serviceYearMonth: ym, children: pastChildren })
  }
  if (resubmitErrors.length > 0) {
    return NextResponse.json({ errors: resubmitErrors, warnings }, { status: 422 })
  }
  warnings.unshift(...resubmitNotices(resubmit.rows))

  const csv = buildServiceRecordCsv(
    { facilityNumber: scope.facilityNumber },
    yearMonth,
    onlyResubmit ? [] : children,
    extraSections,
  )

  if (!csv.bytes) {
    return NextResponse.json(
      { errors: csv.errors, warnings: [...warnings, ...csv.warnings] },
      { status: 422 },
    )
  }

  return new NextResponse(Buffer.from(csv.bytes), {
    headers: {
      'Content-Type': 'text/csv; charset=Shift_JIS',
      'Content-Disposition': `attachment; filename="${csv.fileName}"`,
      'X-Kokuhoren-Warnings': encodeURIComponent(JSON.stringify([...warnings, ...csv.warnings])),
    },
  })
}
