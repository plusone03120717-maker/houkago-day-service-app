// 出席実績（daily_attendance / billing_daily_records）と単位数マスタから
// 児童ごとの請求明細を組み立てる。児童別月次サービス実績の画面表示と同じ
// 判定ロジック（lib/billing/day-computation）を使うため、画面と請求明細が一致する。

import type { createClient } from '@/lib/supabase/server'
import {
  FACILITY_ADDITION_MAP,
  additionLineName,
  type FacilityAdditionDef,
  type UnitServiceType,
} from './facility-additions'
import {
  computeBillingDay,
  getItemQuantity,
  isItemChecked,
  isHolidayDate,
  type AttendanceLike,
  type DailyRecordLike,
  type ServiceItemLike,
} from './day-computation'
import { isDefaultParticipationChild, participatedNamesByAttendance, type ActivityParticipationRow } from './default-activities'
import { loadUpperLimitBillingInfo, UPPER_LIMIT_ADDITION } from '@/lib/kokuhoren/upper-limit-targets'
import { unitsByRate } from './units'
import { sortBreakdownForStatement } from './breakdown-order'
import { ABSENT_ADDITION_MONTHLY_LIMIT } from './absent-limit'

type SupabaseLike = Awaited<ReturnType<typeof createClient>>

export type BreakdownLine = {
  /** 国保連サービスコード（6桁）。未設定は null */
  code: string | null
  name: string
  /** 1回あたり単位数 */
  unitCount: number
  /** 回数 */
  count: number
  /** unitCount × count */
  units: number
}

/** サービス提供実績記録票（K611）の明細情報レコード1行分 */
export type ServiceDayRecord = {
  date: string
  /** 1=授業終了後（平日） 2=休業日 */
  serviceFormType: 1 | 2
  /** 'HH:MM'。欠席日は null */
  startTime: string | null
  endTime: string | null
  /** 算定時間数（時間・30分単位） */
  hours: number
  transportPickup: boolean
  transportDropoff: boolean
  /** 欠席時対応加算を算定する欠席日 */
  absent: boolean
  /** 延長支援加算の区分（0=なし 2=1時間以上2時間未満 3=2時間以上。1は1時間未満のため算定しない） */
  extensionLevel: 0 | 1 | 2 | 3
  /** 専門的支援実施加算を算定する日 */
  specializedSupport: boolean
}

/**
 * 専門的支援実施加算の月あたり回数。日々の記録ではなく実利用日数から決まる。
 * 児発  : 12日未満 → 4回 / 12日以上 → 6回
 * 放デイ: 6日未満 → 2回 / 6〜11日 → 4回 / 12日以上 → 6回
 * いずれも1日1回までなので、実利用日数を超えることはない。
 */
export function specializedSupportCount(
  serviceType: string,
  usedDays: number,
): number {
  if (usedDays <= 0) return 0
  const base = serviceType === 'development_support'
    ? (usedDays < 12 ? 4 : 6)
    : (usedDays < 6 ? 2 : usedDays < 12 ? 4 : 6)
  return Math.min(base, usedDays)
}

/** 日中一時支援の項目。国保連請求（給付費・実績記録票・CSV）には含めない */
const DAYTIME_TRIGGERS = new Set<string>(['daytime_support', 'daytime_pickup', 'daytime_dropoff'])

export type ChildAggregate = {
  childId: string
  childName: string
  certificateId: string | null
  certificateNumber: string | null
  municipalityCode: string | null
  /** サービス提供実績記録票用の日別データ */
  days: ServiceDayRecord[]
  totalDays: number
  totalUnits: number
  breakdown: BreakdownLine[]
  /** 基本報酬の代表サービスコード（単位数が最大のもの） */
  serviceCode: string | null
  unitPrice: number
  totalCost: number
  copayLimit: number
  copayAmount: number
  billedAmount: number
  errors: string[]
}

export type UnitMonthAggregate = {
  unitId: string
  yearMonth: string
  unitPrice: number
  children: ChildAggregate[]
  /** 集計そのものは成立するが確認してほしい事項 */
  warnings: string[]
  /** 集計を実行できなかった理由 */
  fatal: string | null
}

type ServiceItemRow = ServiceItemLike & {
  billing_code: string | null
  unit_count: number
}

type BasicRateRow = {
  service_form_type: number
  billing_category: number
  unit_count: number
  billing_code: string | null
}

type ExtensionRateRow = {
  extension_level: number
  unit_count: number
  billing_code: string | null
}

type UnitAdditionSettingRow = {
  addition_key: string
  option_value: string | null
  unit_count: number
  rate: number | string | null
  billing_code: string | null
}

/** 事業所単位で算定する加算・減算（設定済みのものだけ） */
type FacilityAddition = {
  def: FacilityAdditionDef
  name: string
  unitCount: number
  rate: number | null
  code: string | null
}

type CertRow = {
  id: string
  child_id: string
  certificate_number: string
  municipality: string | null
  start_date: string
  end_date: string
  copay_limit: number
  max_days_per_month: number
  contract_amount: number | null
  copay_exempt: boolean | null
}

const CATEGORY_LABEL: Record<number, string> = {
  0: '30分未満',
  1: '算定1',
  2: '算定2',
  3: '算定3',
  4: '算定4',
}
const EXTENSION_LABEL: Record<number, string> = {
  1: '30分以上1時間未満',
  2: '1時間以上2時間未満',
  3: '2時間以上',
}
const FORM_LABEL: Record<number, string> = {
  1: '平日',
  2: '休日',
}

function monthRange(yearMonth: string): { start: string; end: string; days: string[] } {
  const year = parseInt(yearMonth.slice(0, 4))
  const month = parseInt(yearMonth.slice(4, 6))
  const lastDay = new Date(year, month, 0).getDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const days = Array.from({ length: lastDay }, (_, i) => `${year}-${pad(month)}-${pad(i + 1)}`)
  return { start: days[0], end: days[days.length - 1], days }
}

/** 日付を「7/3, 7/5 ほか2日」の形にまとめる（エラー文が長くなりすぎないように） */
function summarizeDates(dates: string[]): string {
  const shown = dates.slice(0, 2).map((d) => `${parseInt(d.slice(5, 7))}/${parseInt(d.slice(8, 10))}`)
  const rest = dates.length - shown.length
  return rest > 0 ? `${shown.join(', ')} ほか${rest}日` : shown.join(', ')
}

export async function aggregateUnitMonth(
  supabase: SupabaseLike,
  unitId: string,
  yearMonth: string,
): Promise<UnitMonthAggregate> {
  const { start, end, days } = monthRange(yearMonth)
  const warnings: string[] = []
  const empty = (fatal: string): UnitMonthAggregate => ({
    unitId, yearMonth, unitPrice: 10, children: [], warnings, fatal,
  })

  // ── 施設（単位数単価） ────────────────────────────────────
  const { data: unitRow } = await supabase
    .from('units')
    .select('id, facility_id, service_type, facilities (id, unit_price, facility_number)')
    .eq('id', unitId)
    .maybeSingle()
  if (!unitRow) return empty('ユニットが見つかりません')

  const unitInfo = unitRow as unknown as {
    service_type: string
    facilities: { id: string; unit_price: number; facility_number: string | null } | null
  }
  const serviceType = unitInfo.service_type
  const facility = unitInfo.facilities
  const facilityId = facility?.id ?? null
  const unitPrice = Number(facility?.unit_price ?? 10)
  if (!facility) {
    warnings.push('施設情報が取得できないため、単位数単価を10.000円として計算しました')
  }

  // ── 単位数マスタ ──────────────────────────────────────────
  const [{ data: itemsRaw }, { data: ratesRaw }, { data: extRatesRaw }, { data: addSettingsRaw }] = await Promise.all([
    supabase
      .from('billing_service_items')
      .select('id, name, category, trigger_field, billing_code, unit_count')
      .eq('unit_id', unitId)
      .eq('is_active', true)
      .order('sort_order'),
    supabase
      .from('billing_basic_rates')
      .select('service_form_type, billing_category, unit_count, billing_code')
      .eq('unit_id', unitId),
    supabase
      .from('billing_extension_rates')
      .select('extension_level, unit_count, billing_code')
      .eq('unit_id', unitId),
    supabase
      .from('unit_addition_settings')
      .select('addition_key, option_value, unit_count, rate, billing_code')
      .eq('unit_id', unitId),
  ])
  const serviceItems = (itemsRaw ?? []) as ServiceItemRow[]
  const basicRates = (ratesRaw ?? []) as BasicRateRow[]
  const extensionRateMap = new Map(
    ((extRatesRaw ?? []) as ExtensionRateRow[]).map((r) => [r.extension_level, r]),
  )
  // 事業所につく加算・減算。区分が選ばれているものだけを対象にする
  const facilityAdditions: FacilityAddition[] = ((addSettingsRaw ?? []) as UnitAdditionSettingRow[])
    .flatMap((row) => {
      const def = FACILITY_ADDITION_MAP.get(row.addition_key)
      if (!def || !row.option_value) return []
      if (!def.serviceTypes.includes(serviceType as UnitServiceType)) return []
      return [{
        def,
        name: additionLineName(def, row.option_value),
        unitCount: row.unit_count,
        rate: row.rate == null ? null : Number(row.rate),
        code: row.billing_code,
      }]
    })
  if (serviceItems.length === 0) {
    return empty('サービス項目が登録されていません（児童別の月次サービス実績で「標準項目を追加」を実行してください）')
  }
  const rateMap = new Map(basicRates.map((r) => [`${r.service_form_type}-${r.billing_category}`, r]))
  if (basicRates.length === 0) {
    warnings.push('基本報酬の単位数が未登録です（設定 → 国保連サービスコード・単位数設定）')
  }

  const basicItemIds = new Set(
    serviceItems.filter((i) => i.trigger_field === 'basic').map((i) => i.id),
  )

  // ── 出席実績 ──────────────────────────────────────────────
  const { data: attRaw } = await supabase
    .from('daily_attendance')
    .select(
      'id, child_id, date, status, check_in_time, check_out_time, service_start_time, service_end_time,' +
      ' pickup_arrival_time, dropoff_arrival_time, daytime_support,' +
      ' daytime_pickup_arrival_time, daytime_dropoff_arrival_time, service_form_override,' +
      ' children (id, name, service_type)',
    )
    .eq('unit_id', unitId)
    .gte('date', start)
    .lte('date', end)
    .in('status', ['attended', 'absent'])
  const attendances = (attRaw ?? []) as unknown as Array<
    AttendanceLike & { child_id: string; children: { id: string; name: string; service_type: string | null } | null }
  >

  if (attendances.length === 0) {
    return { unitId, yearMonth, unitPrice, children: [], warnings, fatal: null }
  }

  const childIds = Array.from(new Set(attendances.map((a) => a.child_id)))
  const attendedIds = attendances.filter((a) => a.status === 'attended').map((a) => a.id)

  // ── 手動上書き・休日・活動・受給者証 ──────────────────────
  const [
    { data: recordsRaw },
    { data: schoolHolidaysRaw },
    { data: facilityHolidaysRaw },
    { data: activitiesRaw },
    { data: certsRaw },
  ] = await Promise.all([
    supabase
      .from('billing_daily_records')
      .select('child_id, date, service_item_id, is_checked, billing_start_time, billing_end_time')
      .eq('unit_id', unitId)
      .gte('date', start)
      .lte('date', end),
    supabase
      .from('child_school_holidays')
      .select('child_id, start_date, end_date')
      .in('child_id', childIds)
      .lte('start_date', end)
      .gte('end_date', start),
    facilityId
      ? supabase
          .from('facility_events')
          .select('event_date')
          .eq('facility_id', facilityId)
          .eq('event_type', 'holiday')
          .gte('event_date', start)
          .lte('event_date', end)
      : Promise.resolve({ data: [] }),
    attendedIds.length > 0
      ? supabase
          .from('daily_activities')
          .select('attendance_id, participated, activity_programs(name)')
          .in('attendance_id', attendedIds)
      : Promise.resolve({ data: [] }),
    supabase
      .from('benefit_certificates')
      .select('id, child_id, certificate_number, municipality, start_date, end_date, copay_limit, max_days_per_month, contract_amount, copay_exempt')
      .in('child_id', childIds)
      .lte('start_date', end)
      .gte('end_date', start),
  ])

  const recordsByChild = new Map<string, DailyRecordLike[]>()
  for (const r of (recordsRaw ?? []) as Array<DailyRecordLike & { child_id: string }>) {
    const list = recordsByChild.get(r.child_id) ?? []
    list.push(r)
    recordsByChild.set(r.child_id, list)
  }

  const schoolHolidaysByChild = new Map<string, Array<{ start_date: string; end_date: string }>>()
  for (const h of (schoolHolidaysRaw ?? []) as Array<{ child_id: string; start_date: string; end_date: string }>) {
    const list = schoolHolidaysByChild.get(h.child_id) ?? []
    list.push(h)
    schoolHolidaysByChild.set(h.child_id, list)
  }

  const facilityHolidays = ((facilityHolidaysRaw ?? []) as Array<{ event_date: string }>).map((e) => e.event_date)

  const attIdToDate = new Map(attendances.map((a) => [a.id, a.date]))
  const attIdToChild = new Map(attendances.map((a) => [a.id, a.child_id]))
  const activityMap = new Map<string, Set<string>>() // `${childId}|${date}` → 活動名
  // おやつ・学習教材の既定の参加は放デイの児童のみ（児発の児童はチェックした日だけ）
  const participatedByAtt = participatedNamesByAttendance(
    attendances
      .filter((a) => a.status === 'attended' && isDefaultParticipationChild(a.children?.service_type))
      .map((a) => a.id),
    (activitiesRaw ?? []) as unknown as ActivityParticipationRow[],
  )
  for (const [attendanceId, names] of participatedByAtt) {
    const date = attIdToDate.get(attendanceId)
    const childId = attIdToChild.get(attendanceId)
    if (!date || !childId) continue
    activityMap.set(`${childId}|${date}`, names)
  }

  // 月内に有効な受給者証（複数ある場合は開始日が新しいものを採用）
  const certByChild = new Map<string, CertRow>()
  for (const c of ((certsRaw ?? []) as CertRow[]).sort((a, b) => a.start_date.localeCompare(b.start_date))) {
    certByChild.set(c.child_id, c)
  }

  const upperLimits = await loadUpperLimitBillingInfo(supabase, yearMonth, childIds, facility?.facility_number ?? '')

  // ── 児童ごとに集計 ────────────────────────────────────────
  const attByChild = new Map<string, typeof attendances>()
  for (const a of attendances) {
    const list = attByChild.get(a.child_id) ?? []
    list.push(a)
    attByChild.set(a.child_id, list)
  }

  const children: ChildAggregate[] = []

  for (const childId of childIds) {
    const childAtts = attByChild.get(childId) ?? []
    const childName = childAtts.find((a) => a.children)?.children?.name ?? '(不明)'
    const dailyRecords = recordsByChild.get(childId) ?? []
    const schoolHolidays = schoolHolidaysByChild.get(childId) ?? []
    const attByDate = new Map(childAtts.map((a) => [a.date, a]))

    const errors: string[] = []
    const lines = new Map<string, BreakdownLine>()
    const missingTimeDates: string[] = []
    const tooShortDates: string[] = []
    const missingRates = new Set<string>()
    const missingItemUnits = new Set<string>()
    const missingAdditionValues = new Set<string>()
    const dayRecords: ServiceDayRecord[] = []
    let totalDays = 0
    // 欠席時対応加算は月4回まで（./absent-limit）。日付の順に数え、5回目以降は付けない
    const absentAdditionDates = new Set<string>()
    // 事業所加算・減算の計算に使う、基本報酬を算定できた日数と単位数
    let billableDays = 0
    let basicUnits = 0

    const addLine = (code: string | null, name: string, unitCount: number, count: number) => {
      if (unitCount <= 0 || count <= 0) return
      const key = `${code ?? '-'}|${unitCount}|${name}`
      const prev = lines.get(key)
      if (prev) {
        prev.count += count
        prev.units += unitCount * count
      } else {
        lines.set(key, { code, name, unitCount, count, units: unitCount * count })
      }
    }

    // 減算・処遇改善加算のように、算出した単位数をそのまま1行として計上する（マイナス可）
    const addRawLine = (code: string | null, name: string, units: number) => {
      if (units === 0) return
      const key = `${code ?? '-'}|${units}|${name}`
      const prev = lines.get(key)
      if (prev) {
        prev.count += 1
        prev.units += units
      } else {
        lines.set(key, { code, name, unitCount: units, count: 1, units })
      }
    }

    for (const date of days) {
      const att = attByDate.get(date) ?? null
      if (!att) continue

      const day = computeBillingDay({
        date,
        attendance: att,
        dailyRecords,
        basicItemIds,
        isHoliday: isHolidayDate(date, schoolHolidays, facilityHolidays),
        participatedActivities: activityMap.get(`${childId}|${date}`) ?? new Set(),
        serviceType,
      })

      // 実績記録票に出力する当日のチェック状態
      const checked = { basic: false, absent: false, pickup: false, dropoff: false, extension: false }

      for (const item of serviceItems) {
        // 保険外は給付費の対象外（実費管理で扱う）
        if (item.category === '保険外') continue
        // 日中一時支援（送迎加算を含む）は市町村事業で国保連請求の対象外（保護者請求側で扱う）
        if (DAYTIME_TRIGGERS.has(item.trigger_field)) continue
        // 専門的支援実施加算は月の実利用日数から回数が決まるので日ごとには扱わない
        if (item.trigger_field === 'specialized_support') continue

        const manual = dailyRecords.find((r) => r.date === date && r.service_item_id === item.id)
        if (!isItemChecked(item, day, manual)) continue
        if (item.trigger_field === 'absent') {
          // 1日1回まで（欠席加算の項目が重複していても二重に数えない）・月4回まで
          if (absentAdditionDates.has(date) || absentAdditionDates.size >= ABSENT_ADDITION_MONTHLY_LIMIT) continue
          absentAdditionDates.add(date)
        }

        if (item.trigger_field === 'basic') checked.basic = true
        else if (item.trigger_field === 'absent') checked.absent = true
        else if (item.trigger_field === 'transport_pickup') checked.pickup = true
        else if (item.trigger_field === 'transport_dropoff') checked.dropoff = true
        else if (item.trigger_field === 'extension') checked.extension = true

        if (item.trigger_field === 'basic') {
          totalDays++
          if (day.billingCategory === null) {
            missingTimeDates.push(date)
            continue
          }
          if (day.billingCategory === 0) {
            tooShortDates.push(date)
            continue
          }
          const rate = rateMap.get(`${day.serviceFormType}-${day.billingCategory}`)
          if (!rate || rate.unit_count <= 0) {
            missingRates.add(`${FORM_LABEL[day.serviceFormType]}・${CATEGORY_LABEL[day.billingCategory]}`)
            continue
          }
          addLine(
            rate.billing_code ?? item.billing_code,
            `${item.name}（${FORM_LABEL[day.serviceFormType]}・${CATEGORY_LABEL[day.billingCategory]}）`,
            rate.unit_count,
            1,
          )
          billableDays++
          basicUnits += rate.unit_count
          continue
        }

        // 延長支援加算は延長時間の区分ごとに単位数・サービスコードが異なる
        if (item.trigger_field === 'extension') {
          if (day.extensionLevel === 0) continue
          const extRate = extensionRateMap.get(day.extensionLevel)
          const extUnits = extRate && extRate.unit_count > 0 ? extRate.unit_count : item.unit_count
          if (extUnits <= 0) {
            missingItemUnits.add(`${item.name}（${EXTENSION_LABEL[day.extensionLevel]}）`)
            continue
          }
          addLine(
            extRate?.billing_code ?? item.billing_code,
            `${item.name}（${EXTENSION_LABEL[day.extensionLevel]}）`,
            extUnits,
            1,
          )
          continue
        }

        const quantity = getItemQuantity(item, day)
        if (quantity <= 0) continue
        if (item.unit_count <= 0) {
          missingItemUnits.add(item.name)
          continue
        }
        addLine(item.billing_code, item.name, item.unit_count, quantity)
      }

      // 実績記録票の明細行（記録すべきことが何もない日は作らない）
      if (checked.basic || checked.absent || checked.pickup || checked.dropoff) {
        // 延長支援加算の区分は基準時間の超過分から決める（仕様 2.1.3.6 明細情報 項番111）
        const extensionLevel = checked.extension ? day.extensionLevel : 0
        dayRecords.push({
          date,
          serviceFormType: day.serviceFormType,
          startTime: checked.basic ? day.startTime : null,
          endTime: checked.basic ? day.endTime : null,
          hours: checked.basic ? day.hoursCalculated : 0,
          transportPickup: checked.pickup,
          transportDropoff: checked.dropoff,
          absent: !checked.basic && checked.absent,
          extensionLevel,
          specializedSupport: false,
        })
      }
    }

    // 専門的支援実施加算: 実利用日数から回数を決め、利用日の早い順に割り当てる
    const specializedItem = serviceItems.find(
      (i) => i.trigger_field === 'specialized_support' && i.category !== '保険外',
    )
    if (specializedItem) {
      const count = specializedSupportCount(serviceType, totalDays)
      if (count > 0) {
        if (specializedItem.unit_count <= 0) {
          missingItemUnits.add(specializedItem.name)
        } else {
          addLine(specializedItem.billing_code, specializedItem.name, specializedItem.unit_count, count)
        }
        const targets = dayRecords
          .filter((d) => !d.absent)
          .sort((a, b) => a.date.localeCompare(b.date))
          .slice(0, count)
        for (const d of targets) d.specializedSupport = true
      }
    }

    // ── 事業所につく加算・減算 ────────────────────────────
    // 体制届の区分を設定画面で登録しておき、全児童の明細へ自動で積む。
    //   日額加算: 基本報酬を算定できた日数分
    //   月額加算: 月1回
    //   減算    : 基本報酬（所定単位数）に対する割合をマイナス計上
    //   処遇改善: 基本報酬＋加算−減算の合計に対する割合
    if (billableDays > 0) {
      for (const add of facilityAdditions) {
        if (add.def.calc !== 'per_day' && add.def.calc !== 'per_month') continue
        if (add.unitCount <= 0) {
          missingAdditionValues.add(add.name)
          continue
        }
        addLine(add.code, add.name, add.unitCount, add.def.calc === 'per_day' ? billableDays : 1)
      }

      for (const add of facilityAdditions) {
        if (add.def.calc !== 'deduction') continue
        if (!add.rate || add.rate <= 0) {
          missingAdditionValues.add(add.name)
          continue
        }
        addRawLine(add.code, add.name, -unitsByRate(basicUnits, add.rate))
      }

      // 当事業所が上限額管理事業所で、他事業所の利用もあった月（上限管理の画面で入力した内容から判定）
      if (upperLimits.get(childId)?.managementAddition) {
        addLine(UPPER_LIMIT_ADDITION.code(serviceType), UPPER_LIMIT_ADDITION.name, UPPER_LIMIT_ADDITION.unitCount, 1)
      }

      const subtotal = Array.from(lines.values()).reduce((s, l) => s + l.units, 0)
      for (const add of facilityAdditions) {
        if (add.def.calc !== 'treatment') continue
        if (!add.rate || add.rate <= 0) {
          missingAdditionValues.add(add.name)
          continue
        }
        addRawLine(add.code, add.name, unitsByRate(subtotal, add.rate))
      }
    }

    // 基本報酬を先頭に、あとはサービスコードの順（@/lib/billing/breakdown-order）
    const basicNames = serviceItems.filter((i) => i.trigger_field === 'basic').map((i) => i.name)
    const breakdown = sortBreakdownForStatement(
      Array.from(lines.values()),
      (l) => basicNames.some((n) => l.name.startsWith(n)),
    )
    const totalUnits = breakdown.reduce((s, l) => s + l.units, 0)

    // 基本報酬の代表コード（明細書の日数情報・集計情報レコードで使うサービス種類の判定に使う）
    // 並びをコード順にしても、代表は今までどおり単位数が最大の行から選ぶ（算定1と算定2がある子で代表が変わらないように）
    const byUnits = [...breakdown].sort((a, b) => b.units - a.units)
    const basicLine = byUnits.find((l) => basicNames.some((n) => l.name.startsWith(n)))
    const serviceCode = basicLine?.code ?? byUnits[0]?.code ?? null

    const cert = certByChild.get(childId) ?? null
    const copayLimit = cert?.copay_limit ?? 0
    const totalCost = Math.floor(totalUnits * unitPrice)
    const tenPercent = Math.floor(totalCost / 10)
    // 上限額管理の結果が入力されていれば、その額（管理結果後利用者負担額）を負担額にする
    const managedCopay = upperLimits.get(childId)?.managedCopay ?? null
    // 無償化・軽減対象（受給者証の「利用者負担が生じない」）は、上限額管理の結果にかかわらず0円
    const copayAmount = cert?.copay_exempt ? 0 : (managedCopay ?? Math.min(copayLimit, tenPercent))
    const billedAmount = totalCost - copayAmount

    if (!cert) {
      errors.push('この月に有効な受給者証がありません（児童詳細 → 受給者証）')
    } else {
      const limitDays = cert.contract_amount ?? cert.max_days_per_month ?? 0
      if (limitDays > 0 && totalDays > limitDays) {
        errors.push(`月の給付量（${limitDays}日）を超過しています: ${totalDays}日`)
      }
    }
    if (missingTimeDates.length > 0) {
      errors.push(`提供時間が未入力のため単位数を算定できない日があります: ${summarizeDates(missingTimeDates)}`)
    }
    if (tooShortDates.length > 0) {
      errors.push(`提供時間が30分未満のため算定対象外の日があります: ${summarizeDates(tooShortDates)}`)
    }
    for (const label of missingRates) {
      errors.push(`基本報酬の単位数が未設定です（${label}）: 設定 → 国保連サービスコード・単位数設定`)
    }
    for (const name of missingItemUnits) {
      errors.push(`「${name}」の単位数が未設定です: 設定 → 国保連サービスコード・単位数設定`)
    }
    for (const name of missingAdditionValues) {
      errors.push(`「${name}」の単位数（または率）が未設定です: 設定 → 事業所の加算・減算設定`)
    }
    if (breakdown.some((l) => !l.code)) {
      const names = breakdown.filter((l) => !l.code).map((l) => l.name)
      errors.push(`サービスコード（6桁）が未設定です: ${names.join('、')}`)
    }

    children.push({
      childId,
      childName,
      certificateId: cert?.id ?? null,
      certificateNumber: cert?.certificate_number ?? null,
      municipalityCode: cert?.municipality ?? null,
      days: dayRecords,
      totalDays,
      totalUnits,
      breakdown,
      serviceCode,
      unitPrice,
      totalCost,
      copayLimit,
      copayAmount,
      billedAmount,
      errors,
    })
  }

  children.sort((a, b) => a.childName.localeCompare(b.childName, 'ja'))

  return { unitId, yearMonth, unitPrice, children, warnings, fatal: null }
}
