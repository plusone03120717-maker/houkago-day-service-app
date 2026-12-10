export const dynamic = 'force-dynamic'

import { createClient } from '@/lib/supabase/server'
import { requireMoneyAccess } from '@/lib/require-admin'
import Link from 'next/link'
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react'
import { BillingChildMonthlyView } from '@/components/billing/billing-child-monthly-view'
import { BillingConfirmToggle } from '@/components/billing/billing-confirm-toggle'
import { BillingResubmitControl } from '@/components/billing/billing-resubmit-control'

type ServiceItem = {
  id: string
  unit_id: string
  name: string
  category: '基本' | '加算' | '保険外'
  trigger_field: 'basic' | 'transport_pickup' | 'transport_dropoff' | 'daytime_support' | 'daytime_pickup' | 'daytime_dropoff' | 'absent' | 'extension' | 'manual'
  billing_code: string | null
  is_active: boolean
  sort_order: number
}

export default async function BillingChildPage({
  params,
  searchParams,
}: {
  params: Promise<{ childId: string }>
  searchParams: Promise<{ month?: string; unit?: string }>
}) {
  await requireMoneyAccess()
  const { childId } = await params
  const sp = await searchParams
  const supabase = await createClient()

  const now = new Date()
  const yearMonth = sp.month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`

  // 一覧へ戻るときは、今見ている月の一覧に戻す（今月に戻ってしまわないように）
  const [backYear, backMonth] = yearMonth.split('-').map(Number)
  const backHref = `/billing?year=${backYear}&month=${backMonth}`

  // 児童情報・所属ユニット・受給者証はいずれも childId だけで引けるので並列取得
  // （以前は3本を直列に await していた）
  const [{ data: childRaw }, { data: unitsRaw }, { data: certRaw }] = await Promise.all([
    supabase
      .from('children')
      .select('id, name, name_kana, birth_date')
      .eq('id', childId)
      .single(),
    supabase
      .from('children_units')
      .select('units(id, name, service_type, facilities(id, name, facility_number))')
      .eq('child_id', childId),
    supabase
      .from('benefit_certificates')
      .select('certificate_number, max_days_per_month, copay_limit, municipality')
      .eq('child_id', childId)
      .order('start_date', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  if (!childRaw) {
    return (
      <div className="text-center py-12 text-gray-400">
        <p>児童が見つかりません</p>
        <Link href={backHref} className="mt-3 inline-block text-indigo-600 hover:underline text-sm">
          国保連請求に戻る
        </Link>
      </div>
    )
  }

  const units = (unitsRaw ?? []).map((r: unknown) => (r as { units: unknown }).units).filter(Boolean) as {
    id: string; name: string; service_type: string
    facilities: { id: string; name: string; facility_number: string } | null
  }[]

  const selectedUnitId = sp.unit ?? units[0]?.id ?? ''
  const facilityId = units.find((u) => u.id === selectedUnitId)?.facilities?.id
    ?? units[0]?.facilities?.id
    ?? null

  // 月次請求の参照とサービス項目マスタは互いに独立しているため並列取得
  const yearMonthCompact = yearMonth.replace('-', '')
  const [monthlyLookup, serviceItemsLookup] = await Promise.all([
    selectedUnitId
      ? supabase
          .from('billing_monthly')
          .select('id, status')
          .eq('unit_id', selectedUnitId)
          .eq('year_month', yearMonthCompact)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    selectedUnitId
      ? supabase
          .from('billing_service_items')
          .select('id, unit_id, name, category, trigger_field, billing_code, is_active, sort_order')
          .eq('unit_id', selectedUnitId)
          .eq('is_active', true)
          .order('sort_order')
      : Promise.resolve({ data: [] }),
  ])

  // billing_monthly を自動作成（なければ insert）
  let billingMonthlyId: string | null = null
  let monthlyStatus: string | null = null
  if (selectedUnitId) {
    const existingMonthly = monthlyLookup.data as { id: string; status: string | null } | null
    if (existingMonthly) {
      billingMonthlyId = existingMonthly.id
      monthlyStatus = existingMonthly.status
    } else {
      const { data: newMonthly } = await supabase
        .from('billing_monthly')
        .insert({ unit_id: selectedUnitId, year_month: yearMonthCompact, status: 'draft' })
        .select('id')
        .maybeSingle()
      billingMonthlyId = newMonthly?.id ?? null
    }
  }

  // billing_details を自動作成（なければ insert、あれば既存を使用）
  let billingDetail: { id: string; is_confirmed: boolean; resubmit_year_month: string | null; resubmit_exported_at: string | null } | null = null
  if (billingMonthlyId) {
    const { data: existingDetail } = await supabase
      .from('billing_details')
      .select('id, is_confirmed, resubmit_year_month, resubmit_exported_at')
      .eq('billing_monthly_id', billingMonthlyId)
      .eq('child_id', childId)
      .maybeSingle()
    if (existingDetail) {
      billingDetail = existingDetail as { id: string; is_confirmed: boolean; resubmit_year_month: string | null; resubmit_exported_at: string | null }
    } else {
      const { data: newDetail } = await supabase
        .from('billing_details')
        .insert({
          billing_monthly_id: billingMonthlyId,
          child_id: childId,
          total_days: 0,
          total_units: 0,
          copay_amount: 0,
          billed_amount: 0,
          // 単位数・サービスコードは「出席実績から再集計」で埋まる
          service_code: null,
          errors: [],
        })
        .select('id, is_confirmed, resubmit_year_month, resubmit_exported_at')
        .maybeSingle()
      billingDetail = newDetail as { id: string; is_confirmed: boolean; resubmit_year_month: string | null; resubmit_exported_at: string | null } | null
    }
  }

  // 前の人・次の人（2026-12-08 スタッフの要望）。
  // 国保連請求「児童別」の一覧と同じ並び（このユニットの児童をふりがな順）・同じ顔ぶれ
  // （この月に記録か請求明細がある児童。たたんだ欄の児童は飛ばす）で前後を決める。
  const siblings = selectedUnitId
    ? await loadSiblingChildren(supabase, selectedUnitId, yearMonth, billingMonthlyId, childId)
    : []
  const myIndex = siblings.findIndex((c) => c.id === childId)
  const prevChild = myIndex > 0 ? siblings[myIndex - 1] : null
  const nextChild = myIndex >= 0 && myIndex < siblings.length - 1 ? siblings[myIndex + 1] : null
  const childHref = (id: string) => `/billing/child/${id}?month=${yearMonth}&unit=${selectedUnitId}`

  // 前の月の訂正を後の月の国保連CSVに一緒に載せる印（2026-12-08 スタッフの要望）。
  // 出せるのは、先月より前の月か、CSV を出し終えた月（先月の分は、ふつうは先月のCSVを出す前に直すので出さない）。
  const shiftMonth = (ym: string, diff: number) => {
    const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(4, 6)) - 1 + diff, 1)
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`
  }
  // 日本時間の今月（サーバーは UTC で動くため、毎月1日の朝に先月と取り違えないように）
  const jstNow = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  const thisMonth = `${jstNow.getUTCFullYear()}${String(jstNow.getUTCMonth() + 1).padStart(2, '0')}`
  const lastMonth = shiftMonth(thisMonth, -1)
  const canResubmit = !!billingDetail && yearMonthCompact < thisMonth
    && (yearMonthCompact < lastMonth || monthlyStatus === 'exported' || !!billingDetail.resubmit_year_month)
  // 載せる先の候補：今月から訂正する月の翌月まで（新しい順）。CSV を出し終えた月には印をつけて知らせる
  const resubmitOptions: string[] = []
  for (let ym = thisMonth; ym > yearMonthCompact; ym = shiftMonth(ym, -1)) resubmitOptions.push(ym)
  const { data: optionMonthlies } = canResubmit && resubmitOptions.length > 0
    ? await supabase
        .from('billing_monthly')
        .select('year_month, status')
        .eq('unit_id', selectedUnitId)
        .in('year_month', resubmitOptions)
    : { data: [] }
  const exportedMonths = ((optionMonthlies ?? []) as { year_month: string; status: string | null }[])
    .filter((m) => m.status === 'exported')
    .map((m) => m.year_month)
  // はじめに選ぶのは、まだCSVを出していない月のうち古いほう（ふつうは先月）
  const defaultResubmit = [...resubmitOptions].reverse().find((ym) => !exportedMonths.includes(ym)) ?? resubmitOptions[0]

  // サービス項目マスタ（上の Promise.all で取得済み）
  let serviceItems = (serviceItemsLookup.data ?? []) as ServiceItem[]

  // 各種加算がなければ自動挿入
  if (selectedUnitId && serviceItems.length > 0) {
    const toInsert: Omit<ServiceItem, 'id'>[] = []
    let maxOrder = Math.max(...serviceItems.map((i) => i.sort_order), 0)
    const hasDaytimeSupportItem = serviceItems.some((i) => i.trigger_field === 'daytime_support')
    if (hasDaytimeSupportItem && !serviceItems.some((i) => i.trigger_field === 'daytime_pickup')) {
      toInsert.push({ unit_id: selectedUnitId, name: '日中一時支援・送迎加算（往）', category: '加算', trigger_field: 'daytime_pickup', billing_code: null, is_active: true, sort_order: ++maxOrder })
    }
    if (hasDaytimeSupportItem && !serviceItems.some((i) => i.trigger_field === 'daytime_dropoff')) {
      toInsert.push({ unit_id: selectedUnitId, name: '日中一時支援・送迎加算（復）', category: '加算', trigger_field: 'daytime_dropoff', billing_code: null, is_active: true, sort_order: ++maxOrder })
    }
    if (!serviceItems.some((i) => i.trigger_field === 'absent')) {
      toInsert.push({ unit_id: selectedUnitId, name: '欠席時対応加算', category: '加算', trigger_field: 'absent', billing_code: null, is_active: true, sort_order: ++maxOrder })
    }
    if (!serviceItems.some((i) => i.trigger_field === 'extension')) {
      toInsert.push({ unit_id: selectedUnitId, name: '延長加算', category: '加算', trigger_field: 'extension', billing_code: null, is_active: true, sort_order: ++maxOrder })
    }
    if (toInsert.length > 0) {
      const { data: inserted } = await supabase
        .from('billing_service_items')
        .insert(toInsert)
        .select('id, unit_id, name, category, trigger_field, billing_code, is_active, sort_order')
      if (inserted) serviceItems = [...serviceItems, ...(inserted as ServiceItem[])]
    }
  }

  return (
    <div className="space-y-4">
      {/* ヘッダー */}
      <div className="flex flex-wrap items-center gap-3">
        <Link href={backHref} className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold text-gray-900">{childRaw.name}</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            {certRaw?.certificate_number ? `受給者番号: ${certRaw.certificate_number}` : '受給者番号未登録'}
            {certRaw?.municipality ? ` ／ ${certRaw.municipality}` : ''}
          </p>
        </div>
        {billingDetail ? (
          <BillingConfirmToggle
            billingDetailId={billingDetail.id}
            initialConfirmed={billingDetail.is_confirmed}
          />
        ) : (
          <span className="text-xs text-gray-400">請求データ未作成</span>
        )}
        {siblings.length > 1 && myIndex >= 0 && (
          <div className="flex items-center justify-end gap-1.5 w-full sm:w-auto">
            {prevChild ? (
              <Link
                href={childHref(prevChild.id)}
                title={`前の人：${prevChild.name}`}
                className="inline-flex items-center gap-1 h-9 px-2.5 rounded-lg border border-gray-200 bg-white text-sm text-gray-700 hover:bg-gray-50"
              >
                <ChevronLeft className="h-4 w-4" />
                前の人
              </Link>
            ) : (
              <span className="inline-flex items-center gap-1 h-9 px-2.5 rounded-lg border border-gray-100 text-sm text-gray-300">
                <ChevronLeft className="h-4 w-4" />
                前の人
              </span>
            )}
            <span className="text-xs text-gray-400 tabular-nums">
              {myIndex + 1}/{siblings.length}
            </span>
            {nextChild ? (
              <Link
                href={childHref(nextChild.id)}
                title={`次の人：${nextChild.name}`}
                className="inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-indigo-200 bg-indigo-50 text-sm font-medium text-indigo-700 hover:bg-indigo-100 whitespace-nowrap"
              >
                <span className="max-w-[10rem] truncate">次：{nextChild.name}</span>
                <ChevronRight className="h-4 w-4" />
              </Link>
            ) : (
              <Link
                href={backHref}
                className="inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-gray-200 bg-white text-sm text-gray-600 hover:bg-gray-50 whitespace-nowrap"
              >
                最後の人です（一覧へ戻る）
              </Link>
            )}
          </div>
        )}
      </div>

      {canResubmit && billingDetail && (
        <BillingResubmitControl
          key={billingDetail.id}
          billingDetailId={billingDetail.id}
          yearMonth={yearMonthCompact}
          options={resubmitOptions}
          exportedMonths={exportedMonths}
          defaultOption={defaultResubmit}
          initialValue={billingDetail.resubmit_year_month}
          exportedAt={billingDetail.resubmit_exported_at}
        />
      )}

      {/* ユニット選択 */}
      {units.length > 1 && (
        <div className="flex gap-2 flex-wrap">
          {units.map((u) => (
            <Link
              key={u.id}
              href={`/billing/child/${childId}?month=${yearMonth}&unit=${u.id}`}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                u.id === selectedUnitId
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              {u.name}
            </Link>
          ))}
        </div>
      )}

      {selectedUnitId ? (
        <BillingChildMonthlyView
          childId={childId}
          childName={childRaw.name}
          unitId={selectedUnitId}
          yearMonth={yearMonth}
          serviceItems={serviceItems}
          certInfo={certRaw ?? null}
          facilityId={facilityId}
        />
      ) : (
        <p className="text-sm text-gray-400 text-center py-8">ユニットが登録されていません</p>
      )}
    </div>
  )
}

/**
 * 国保連請求「児童別」の一覧（billing/page.tsx・BillingChildrenUnitList）と同じ顔ぶれ・同じ順の児童を返す。
 * - このユニットに所属する児童を、ふりがな（なければ名前）の順に並べる
 * - この月にこのユニットの出席・欠席・予定の記録があるか、請求明細がある児童だけ（一覧でたたむ児童は飛ばす）
 * - 今見ている児童は、たたむ側でも入れる（自分の前後が分かるように）
 * 記録が読めなかったときは、だれも外さない（一覧と同じ）。
 */
async function loadSiblingChildren(
  supabase: Awaited<ReturnType<typeof createClient>>,
  unitId: string,
  yearMonth: string,
  billingMonthlyId: string | null,
  currentChildId: string
): Promise<{ id: string; name: string }[]> {
  const [y, m] = yearMonth.split('-').map(Number)
  const monthStart = `${y}-${String(m).padStart(2, '0')}-01`
  const monthEnd = `${y}-${String(m).padStart(2, '0')}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`

  const [{ data: cuRaw }, { data: detailRaw }] = await Promise.all([
    supabase.from('children_units').select('children(id, name, name_kana)').eq('unit_id', unitId),
    billingMonthlyId
      ? supabase.from('billing_details').select('child_id').eq('billing_monthly_id', billingMonthlyId)
      : Promise.resolve({ data: [] as { child_id: string }[] }),
  ])
  const children = ((cuRaw ?? []) as unknown as { children: { id: string; name: string; name_kana: string | null } | null }[])
    .map((r) => r.children)
    .filter((c): c is { id: string; name: string; name_kana: string | null } => !!c)
    .sort((a, b) => (a.name_kana ?? a.name).localeCompare(b.name_kana ?? b.name, 'ja') || a.id.localeCompare(b.id))

  const keep = new Set<string>([currentChildId])
  for (const d of (detailRaw ?? []) as { child_id: string }[]) keep.add(d.child_id)
  // 1回で返る件数に上限があるので、空のページが返るまで読む
  for (let from = 0; ; ) {
    const { data: attRaw, error } = await supabase
      .from('daily_attendance')
      .select('child_id')
      .eq('unit_id', unitId)
      .gte('date', monthStart)
      .lte('date', monthEnd)
      .order('id')
      .range(from, from + 999)
    if (error) return children.map(({ id, name }) => ({ id, name }))
    const att = (attRaw ?? []) as { child_id: string }[]
    if (att.length === 0) break
    for (const a of att) keep.add(a.child_id)
    from += att.length
  }
  return children.filter((c) => keep.has(c.id)).map(({ id, name }) => ({ id, name }))
}
