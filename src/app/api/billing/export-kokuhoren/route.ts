import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buildKokuhorenCsv, sectionLabel, type ChildBillingInput } from '@/lib/kokuhoren/build'
import {
  findMarkedInMainMonth, groupByMonthly, loadResubmitRows, markResubmitExported, resubmitNotices,
} from '@/lib/kokuhoren/resubmit'
import { loadBillingChildren } from '@/lib/kokuhoren/load'
import { daytimeOnlyWarnings, findDaytimeOnlyChildren } from '@/lib/kokuhoren/daytime-only'
import { findMultiUnitChildren, multiUnitErrors } from '@/lib/kokuhoren/multi-unit'
import { resolveBillingScope } from '@/lib/kokuhoren/scope'
import { hasMoneyAccess } from '@/lib/require-admin'

// 国保連取込用CSV（インタフェース仕様準拠: K112請求書 + K122明細書）を生成する。
// 請求書は事業所番号ごとに1枚なので、同じ施設の請求対象ユニットをまとめて出力する。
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

  // 日中一時支援だけの児童は loadBillingChildren の中で外している。警告で知らせる
  const [childrenInput, daytimeOnly] = await Promise.all([
    loadBillingChildren(supabase, scope),
    findDaytimeOnlyChildren(supabase, scope),
  ])

  // 同じ児童が2つ以上の事業に記録されていると明細書が2つでき、取込送信ソフトで TS049 になる
  const multiUnit = await findMultiUnitChildren(supabase, scope, new Set(daytimeOnly.keys()))
  if (multiUnit.length > 0) {
    return NextResponse.json(
      { errors: multiUnitErrors(multiUnit), warnings: daytimeOnlyWarnings(daytimeOnly) },
      { status: 422 },
    )
  }

  // 前の月の訂正分（児童の請求ページで「このCSVに一緒に載せる」を選んだもの）。前の月のサービス提供年月のまま載せる。
  // onlyResubmit=1 のときは訂正分だけを出す（今月の分をもう送ってあるとき。今月の分ごと出し直すと二重の請求になる）
  const onlyResubmit = searchParams.get('onlyResubmit') === '1'
  const resubmit = await loadResubmitRows(supabase, scope)
  if (resubmit.error) {
    return NextResponse.json({ errors: [resubmit.error], warnings: daytimeOnlyWarnings(daytimeOnly) }, { status: 422 })
  }
  if (onlyResubmit && resubmit.rows.length === 0) {
    return NextResponse.json({ errors: ['一緒に載せる前の月の訂正分がありません'], warnings: [] }, { status: 422 })
  }
  const pastByMonth = new Map<string, ChildBillingInput[]>()
  const resubmitErrors: string[] = []
  const resubmitWarnings: string[] = []
  for (const g of groupByMonthly(resubmit.rows)) {
    // 印のついた請求明細の月の請求（ユニット）だけを読み、その中の印のついた児童だけに絞る
    const pastScope = { ...scope, yearMonth: g.yearMonth, billingMonthlyIds: [g.billingMonthlyId] }
    const wanted = new Set(g.rows.map((r) => r.childId))
    const [pastInput, pastDaytimeOnly] = await Promise.all([
      loadBillingChildren(supabase, pastScope),
      findDaytimeOnlyChildren(supabase, pastScope),
    ])
    const label = sectionLabel(g.yearMonth)
    const pastMulti = (await findMultiUnitChildren(supabase, pastScope, new Set(pastDaytimeOnly.keys())))
      .filter((mu) => wanted.has(mu.childId))
    resubmitErrors.push(...multiUnitErrors(pastMulti).map((e) => `${label}${e}`))
    const picked = pastInput.filter((c) => c.childId && wanted.has(c.childId))
    for (const r of g.rows) {
      if (pastDaytimeOnly.has(r.childId)) {
        resubmitErrors.push(`${label}${r.childName}さんはこの月が日中一時支援だけなので、国保連のCSVには載せられません（印を外してください）`)
      } else if (!picked.some((c) => c.childId === r.childId)) {
        resubmitErrors.push(`${label}${r.childName}さんの請求明細が見つかりません`)
      }
    }
    // 当事業所が上限額管理をしている児童は、上限額管理結果票も直して出し直す必要がある
    for (const c of picked) {
      if (c.upperLimit && c.upperLimit.officeNumber === scope.facilityNumber) {
        resubmitWarnings.push(`${label}${c.childName}さんは当事業所が上限額管理をしています。上限額管理結果票もこの月の分を直して出し直してください`)
      }
    }
    pastByMonth.set(g.yearMonth, [...(pastByMonth.get(g.yearMonth) ?? []), ...picked])
  }
  if (resubmitErrors.length > 0) {
    return NextResponse.json({ errors: resubmitErrors, warnings: daytimeOnlyWarnings(daytimeOnly) }, { status: 422 })
  }
  const extraSections = [...pastByMonth].map(([serviceYearMonth, children]) => ({ serviceYearMonth, children }))
  const mainMarked = onlyResubmit ? [] : await findMarkedInMainMonth(supabase, scope.billingMonthlyIds)

  const built = buildKokuhorenCsv(
    {
      facilityNumber: scope.facilityNumber,
      regionCode: scope.regionCode,
      unitPrice: scope.unitPrice,
    },
    scope.yearMonth,
    onlyResubmit ? [] : childrenInput,
    extraSections,
  )
  const result = {
    ...built,
    warnings: [
      ...resubmitNotices(resubmit.rows), ...resubmitWarnings, ...mainMarked,
      ...(onlyResubmit ? [] : daytimeOnlyWarnings(daytimeOnly)), ...built.warnings,
    ],
  }

  if (!result.bytes) {
    return NextResponse.json({ errors: result.errors, warnings: result.warnings }, { status: 422 })
  }

  if (!onlyResubmit) {
    await supabase
      .from('billing_monthly')
      .update({ status: 'exported' })
      .in('id', scope.billingMonthlyIds)
  }
  await markResubmitExported(supabase, resubmit.rows)

  return new NextResponse(Buffer.from(result.bytes), {
    headers: {
      'Content-Type': 'text/csv; charset=Shift_JIS',
      'Content-Disposition': `attachment; filename="${result.fileName}"`,
      'X-Kokuhoren-Warnings': encodeURIComponent(JSON.stringify(result.warnings)),
    },
  })
}
