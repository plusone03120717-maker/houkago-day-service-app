import type { createClient } from '@/lib/supabase/server'

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>

/**
 * 利用スケジュールから解決した「その日の予定値」。
 *
 * 送迎管理・日々の記録・出席管理はいずれも
 * 「その日の記録（daily_attendance）が空なら、この値を未確定として表示する」
 * という同じ規則で動く。値の解決をここ1か所に集約している。
 *
 * 優先順位（2026-11-14 依頼主：全項目・全画面で1つの決まりにそろえる）:
 *   その日の予約（保護者の利用連絡を承認した日だけ値が入る） > 特定日の上書き > 曜日別設定 > プランのデフォルト
 * 出席の記録（daily_attendance）が入った項目は、記録が正（各画面で記録を先に見る）。
 */
/** その日の値がどこで決まったか */
export type ScheduleSource = 'request' | 'override' | 'day' | 'plan'

export type ScheduleDefaults = {
  transportType: string
  pickupTime: string | null
  dropoffTime: string | null
  serviceStartTime: string | null
  serviceEndTime: string | null
  daytimeSupport: boolean
  daytimeSupportStartTime: string | null
  daytimeSupportEndTime: string | null
  /** 項目ごとの決まった元。予約・上書き・曜日別設定を見ずに作った値には無い */
  sources?: {
    transportType: ScheduleSource
    pickupTime: ScheduleSource
    dropoffTime: ScheduleSource
    serviceTime: ScheduleSource
  }
}

/**
 * その日の予約のうち、予定の決め方に使う項目。
 * 自動で作った予約は値が空（migration 184・185 で既定値をやめた）なので、
 * 値が入っているのは保護者の利用連絡を承認した日だけ。
 */
export type ReservationRow = {
  child_id: string
  transport_type?: string | null
  pickup_time?: string | null
  dropoff_time?: string | null
}

export type PlanRow = {
  id: string
  child_id: string
  /** 重複した計画から1本を選ぶのに使う。取得していない画面もあるため任意 */
  start_date?: string | null
  transport_type: string | null
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  daytime_support: boolean | null
  daytime_support_start_time: string | null
  daytime_support_end_time: string | null
}

export type OverrideRow = {
  plan_id: string
  transport_type: string | null
  pickup_time: string | null
  dropoff_time: string | null
  service_start_time: string | null
  service_end_time: string | null
  is_cancelled?: boolean
}

/**
 * 「キャンセルのためだけに作られた特定日上書き」か。
 *
 * 出席カレンダーで1日をキャンセルすると usage_plan_date_overrides に
 * transport_type='none' の行が作られる。キャンセルを取り消しても
 * この 'none' が残ることがあり、特定日上書きは最優先のため
 * 利用スケジュールに送迎を入れてあっても「送迎なし」と判定されてしまう。
 * （出席管理には出るのに送迎管理に出てこない、という形で現れる）
 *
 * 送迎時刻も利用時間も持たない 'none' は設定としての中身が無いので、
 * 送迎区分の決定では無かったものとして扱い、曜日別設定・プランの値に任せる。
 */
export function isCancelMarkerOverride(o: {
  transport_type?: string | null
  pickup_time?: string | null
  dropoff_time?: string | null
  service_start_time?: string | null
  service_end_time?: string | null
} | null | undefined): boolean {
  if (!o || o.transport_type !== 'none') return false
  return !o.pickup_time && !o.dropoff_time && !o.service_start_time && !o.service_end_time
}

/**
 * キャンセルを取り消すとき、消してよい「キャンセルのためだけの上書き」か。
 *
 * キャンセルで作る上書きは、送迎区分 'none'・時刻なしの印にする（isCancelMarkerOverride）。
 * 以前は利用状況・出席管理・利用連絡の承認から、計画の値を写した上書きを作っていたため、
 * キャンセルを取り消すと「特定日の上書き」として計画の古い値が残り、計画を変えても
 * その日だけ戻らなかった（2026-11-14 プログラマー担当の点検）。
 * 時刻を持たず、区分・場所が計画と同じ写しも、キャンセルのためだけの行として扱う。
 */
export function isCancelOnlyOverride(
  o: {
    transport_type?: string | null
    pickup_location_type?: string | null
    dropoff_location_type?: string | null
    pickup_time?: string | null
    dropoff_time?: string | null
    service_start_time?: string | null
    service_end_time?: string | null
  } | null | undefined,
  plan?: { transport_type?: string | null; pickup_location_type?: string | null; dropoff_location_type?: string | null } | null
): boolean {
  if (!o) return false
  if (o.pickup_time || o.dropoff_time || o.service_start_time || o.service_end_time) return false
  if (o.transport_type === 'none') return true
  return !!plan &&
    o.transport_type === plan.transport_type &&
    o.pickup_location_type === plan.pickup_location_type &&
    o.dropoff_location_type === plan.dropoff_location_type
}

/** キャンセルの印として作る上書きの中身（送迎・時刻を持たない） */
export const CANCEL_MARKER_FIELDS = {
  is_cancelled: true,
  transport_type: 'none',
  pickup_location_type: 'home',
  dropoff_location_type: 'home',
} as const

const PLAN_SELECT =
  'id, child_id, start_date, transport_type, pickup_time, dropoff_time, service_start_time, service_end_time, ' +
  'daytime_support, daytime_support_start_time, daytime_support_end_time'

const OVERRIDE_SELECT =
  'plan_id, transport_type, pickup_time, dropoff_time, service_start_time, service_end_time'

/**
 * 同じ児童に該当する利用計画が複数あるときの優先順位。
 *
 * 本来1人1本のはずだが、古い計画に終了日を入れずに新しい計画を足すと
 * 期間・曜日が重なった計画が2本並ぶ。そのままだと出席管理に同じ児童が
 * 2行出たり、どちらの時刻が採用されるかが取得順まかせになるため、
 * 「開始日が新しい方＝あとから決めた取り決め」を採用する。
 * 開始日が同じときは id 順にして、画面をまたいでも結果がぶれないようにする。
 *
 * 重複そのものはデータの誤りなので、入力チェックの overlapping_plans が
 * 別途知らせる（ここは表示を壊さないための受け止めであって、解決ではない）。
 */
export function comparePlanPriority(
  a: { id: string; start_date?: string | null },
  b: { id: string; start_date?: string | null }
): number {
  const as = a.start_date ?? ''
  const bs = b.start_date ?? ''
  if (as !== bs) return as < bs ? 1 : -1
  return a.id.localeCompare(b.id)
}

/** 児童ごとに計画を1本へ絞る（同一ユニット・同一日で絞り込み済みの配列を渡すこと） */
export function pickPrimaryPlanPerChild<T extends { id: string; child_id: string; start_date?: string | null }>(
  plans: T[]
): T[] {
  const byChild = new Map<string, T>()
  for (const p of [...plans].sort(comparePlanPriority)) {
    if (!byChild.has(p.child_id)) byChild.set(p.child_id, p)
  }
  return [...byChild.values()]
}

/**
 * そのユニット・その日に有効な利用計画から、児童ごとの予定値を解決する。
 * `childId` を渡すとその児童だけに絞る。
 * その日がキャンセルされている計画は結果に含めない。
 */
export async function fetchScheduleDefaults(
  supabase: SupabaseServerClient,
  unitId: string,
  date: string,
  childId?: string
): Promise<Record<string, ScheduleDefaults>> {
  if (!unitId) return {}

  const dow = new Date(date).getDay()

  let query = supabase
    .from('usage_plans')
    .select(PLAN_SELECT)
    .eq('unit_id', unitId)
    .eq('is_active', true)
    .lte('start_date', date)
    .or(`end_date.is.null,end_date.gte.${date}`)
    .contains('day_of_week', [dow])
  if (childId) query = query.eq('child_id', childId)

  const { data: plansRaw } = await query
  const plans = (plansRaw ?? []) as unknown as PlanRow[]
  if (plans.length === 0) return {}

  const planIds = plans.map((p) => p.id)
  let reservationQuery = supabase
    .from('usage_reservations')
    .select('child_id, transport_type, pickup_time, dropoff_time')
    .eq('unit_id', unitId)
    .eq('date', date)
    .in('status', ['confirmed', 'reserved'])
  if (childId) reservationQuery = reservationQuery.eq('child_id', childId)
  const [{ data: daySettingsRaw }, { data: overridesRaw }, { data: reservationsRaw }] = await Promise.all([
    supabase
      .from('usage_plan_day_settings')
      .select(OVERRIDE_SELECT)
      .in('plan_id', planIds)
      .eq('day_of_week', dow),
    supabase
      .from('usage_plan_date_overrides')
      .select(`${OVERRIDE_SELECT}, is_cancelled`)
      .in('plan_id', planIds)
      .eq('date', date),
    reservationQuery,
  ])

  return resolveScheduleDefaults(
    plans,
    (daySettingsRaw ?? []) as unknown as OverrideRow[],
    (overridesRaw ?? []) as unknown as OverrideRow[],
    (reservationsRaw ?? []) as unknown as ReservationRow[]
  )
}

/**
 * 取得済みの行から児童ごとの予定値を組み立てる純粋関数。
 * 出席管理は一括 RPC で計画・曜日別設定・上書きをまとめて取得しているため、
 * 取得の仕方は各画面に任せ、優先順位の判断だけをここで共有する。
 */
export function resolveScheduleDefaults(
  plans: PlanRow[],
  daySettings: OverrideRow[],
  overrides: OverrideRow[],
  /** その日の予約。渡すと、保護者の利用連絡で決まった値が上書き・計画より優先される */
  reservations: ReservationRow[] = []
): Record<string, ScheduleDefaults> {
  const reservationByChild = new Map(reservations.map((r) => [r.child_id, r]))
  const cancelledPlanIds = new Set(overrides.filter((o) => o.is_cancelled).map((o) => o.plan_id))
  const daySettingByPlan = new Map(daySettings.map((d) => [d.plan_id, d]))
  const overrideByPlan = new Map(overrides.filter((o) => !o.is_cancelled).map((o) => [o.plan_id, o]))

  // キャンセル済みを外してから1本に絞る。順序を逆にすると、優先された計画が
  // その日だけキャンセルされていた児童の予定値がまるごと消えてしまう。
  const livePlans = pickPrimaryPlanPerChild(plans.filter((p) => !cancelledPlanIds.has(p.id)))

  const result: Record<string, ScheduleDefaults> = {}
  for (const plan of livePlans) {
    // 中身の無いキャンセル跡（transport_type='none' だけ）は上書きとして使わない
    const ov = isCancelMarkerOverride(overrideByPlan.get(plan.id)) ? undefined : overrideByPlan.get(plan.id)
    const ds = daySettingByPlan.get(plan.id)
    const res = reservationByChild.get(plan.child_id)

    // 予約 > 特定日の上書き > 曜日別設定 > 計画 の順に、最初に値がある所を採る
    const pick = <T,>(
      r: T | null | undefined,
      o: T | null | undefined,
      d: T | null | undefined,
      p: T | null | undefined
    ): [T | null, ScheduleSource] =>
      r != null ? [r, 'request'] : o != null ? [o, 'override'] : d != null ? [d, 'day'] : [p ?? null, 'plan']

    const [transportType, transportSource] = pick(res?.transport_type, ov?.transport_type, ds?.transport_type, plan.transport_type)
    const [pickupTime, pickupSource] = pick(res?.pickup_time, ov?.pickup_time, ds?.pickup_time, plan.pickup_time)
    const [dropoffTime, dropoffSource] = pick(res?.dropoff_time, ov?.dropoff_time, ds?.dropoff_time, plan.dropoff_time)
    const [serviceStartTime, serviceSource] = pick(null, ov?.service_start_time, ds?.service_start_time, plan.service_start_time)
    const [serviceEndTime] = pick(null, ov?.service_end_time, ds?.service_end_time, plan.service_end_time)

    result[plan.child_id] = {
      transportType: transportType ?? 'both',
      pickupTime,
      dropoffTime,
      serviceStartTime,
      serviceEndTime,
      daytimeSupport: plan.daytime_support ?? false,
      daytimeSupportStartTime: plan.daytime_support_start_time,
      daytimeSupportEndTime: plan.daytime_support_end_time,
      sources: {
        transportType: transportSource,
        pickupTime: pickupSource,
        dropoffTime: dropoffSource,
        serviceTime: serviceSource,
      },
    }
  }
  return result
}

/**
 * daily_attendance に「その日の記録」として確定させる利用時間。
 * 送迎・日中一時パネルと同じく、利用開始が未設定ならお迎え時刻（学校などに着く時刻）の
 * 10分後（事業所に着く時刻）を充てる。
 */
export function scheduleDefaultsToAttendanceFields(s: ScheduleDefaults): Record<string, unknown> {
  const start = s.serviceStartTime ?? (s.pickupTime ? shiftTime(s.pickupTime, 10) : null)
  const end = s.serviceEndTime
  return {
    service_start_time: start,
    check_in_time: start,
    service_end_time: end,
    check_out_time: end,
    daytime_support: s.daytimeSupport,
    daytime_support_start_time: s.daytimeSupport ? s.daytimeSupportStartTime : null,
    daytime_support_end_time: s.daytimeSupport ? s.daytimeSupportEndTime : null,
  }
}

/** 'HH:MM' を分単位でずらす。日をまたぐ場合は null */
export function shiftTime(hhmm: string, minutes: number): string | null {
  const [h, m] = hhmm.split(':').map(Number)
  if (Number.isNaN(h) || Number.isNaN(m)) return null
  const total = h * 60 + m + minutes
  if (total < 0 || total >= 24 * 60) return null
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/**
 * 送迎管理・出席管理のカードに出す「送迎時間」。お迎え・お送りとも**出発時間の欄**を使う。
 *
 * 現場の記録は次の形で入っている（2026-10 時点で9〜10月の記録の大半がこの形）:
 *   お迎え … 出発＝送迎場所（学校など）に着いて子どもと出る時刻 / 到着＝事業所に着く時刻＝利用開始
 *   お送り … 出発＝事業所を出る時刻＝利用終了               / 到着＝自宅などに着く時刻
 * スタッフが配車で見るのは「学校に何時」「事業所を何時に出る」なので、どちらも出発の欄になる。
 * 出発が未入力で到着だけある日は、到着の10分前とみなす。
 */
export function transportTimeOf(
  departure: string | null | undefined,
  arrival: string | null | undefined
): string | null {
  const d = hhmm(departure)
  if (d) return d
  const a = hhmm(arrival)
  return a ? shiftTime(a, -10) : null
}

// =====================================================
// 送迎の記録先（放デイの送迎欄／日中一時の送迎欄）
// =====================================================

/** 'HH:MM:SS' / 'HH:MM' を比較用の 'HH:MM' にそろえる。未入力・00:00 は null */
function hhmm(v: string | null | undefined): string | null {
  if (!v) return null
  const s = v.slice(0, 5)
  return s === '00:00' ? null : s
}

/** 送迎の記録先。'basic' は放デイの送迎欄、'daytime' は日中一時の送迎欄 */
export type TransportSlot = 'basic' | 'daytime'

/** 記録先を決めるのに使う、その日の利用のかたち */
export type TransportSlotSource = {
  basic_service?: boolean | null
  service_start_time?: string | null
  service_end_time?: string | null
  daytime_support?: boolean | null
  daytime_support_start_time?: string | null
  daytime_support_end_time?: string | null
  /** 朝の日中一時（放デイの前・@/lib/daytime-morning）。あればお迎えは日中一時の欄 */
  daytime_morning_start_time?: string | null
}

/**
 * その日の「最初のお迎え」「最後のお送り」が、放デイ側・日中一時側のどちらの欄に入るか。
 *
 * daily_attendance は放デイ（pickup_* / dropoff_*）と日中一時（daytime_pickup_* /
 * daytime_dropoff_*）で欄が分かれている。送迎管理は児童1人につき「お迎え」「お送り」の
 * 1行ずつしか持たないため、その1行をどちらの欄に読み書きするかをここで決める。
 * 出席管理・日々の記録の表示も、国保連請求の送迎加算もこの欄の区別で動いているので、
 * 判定を1か所に集約して画面間でずれないようにする。
 *
 * 判定の考え方:
 *  - 日中一時を使わない日は放デイ側。
 *  - 放デイを使わない日（日中一時のみ）は日中一時側。
 *  - 両方使う日は時刻で前後を決める。日中一時は放デイのあとに付くのが通常のため、
 *    時刻が入力されておらず前後が分からないときは、お送りは日中一時側・お迎えは放デイ側とみなす。
 */
export function resolveTransportSlot(
  direction: 'pickup' | 'dropoff',
  s: TransportSlotSource
): TransportSlot {
  if (!s.daytime_support) return 'basic'
  // 放デイを使わない日は、送迎はすべて日中一時のもの
  if (s.basic_service === false) return 'daytime'

  if (direction === 'dropoff') {
    // 最後に施設を出るのはどちらの終わりか。終了が無ければ開始で代用する
    const daytimeEnd = hhmm(s.daytime_support_end_time) ?? hhmm(s.daytime_support_start_time)
    const serviceEnd = hhmm(s.service_end_time)
    // 放デイの方があとに終わる＝日中一時は午前などの先行利用。それ以外は日中一時が最後
    if (serviceEnd && daytimeEnd && serviceEnd > daytimeEnd) return 'basic'
    return 'daytime'
  }

  // 最初に施設へ入るのはどちらの始まりか。開始が無ければ終了で代用する。
  // 朝の日中一時（放デイの前・@/lib/daytime-morning）がある日は、その開始が最初
  const daytimeStart =
    hhmm(s.daytime_morning_start_time) ?? hhmm(s.daytime_support_start_time) ?? hhmm(s.daytime_support_end_time)
  const serviceStart = hhmm(s.service_start_time)
  // 日中一時の方が先に始まるときだけ日中一時側。分からないときは放デイ側
  if (serviceStart && daytimeStart && daytimeStart < serviceStart) return 'daytime'
  return 'basic'
}

/**
 * その日の記録と利用スケジュールの予定値から、送迎の記録先を決める。
 * 記録が無い項目は予定値で補うことで、まだ何も入力していない日でも
 * 送迎管理の表示と書き込み先が食い違わないようにする。
 */
export function resolveSlotFor(
  direction: 'pickup' | 'dropoff',
  att: TransportSlotSource | null | undefined,
  plan: ScheduleDefaults | null | undefined
): TransportSlot {
  return resolveTransportSlot(direction, {
    // 放デイの提供有無は利用計画には無いため、記録が無ければ「使う」とみなす
    basic_service: att?.basic_service ?? true,
    service_start_time: att?.service_start_time ?? plan?.serviceStartTime ?? plan?.pickupTime ?? null,
    service_end_time: att?.service_end_time ?? plan?.serviceEndTime ?? plan?.dropoffTime ?? null,
    daytime_support: att?.daytime_support ?? plan?.daytimeSupport ?? false,
    daytime_support_start_time: att?.daytime_support_start_time ?? plan?.daytimeSupportStartTime ?? null,
    daytime_support_end_time: att?.daytime_support_end_time ?? plan?.daytimeSupportEndTime ?? null,
    // 朝の日中一時は記録にだけある（いつもの予定には無い）
    daytime_morning_start_time: att?.daytime_morning_start_time ?? null,
  })
}

/**
 * 送迎管理でドライバー・車種だけを決めたとき（時刻は送らないとき）に、その向きの記録に入れる時刻。
 *
 * 送迎管理の画面は、記録に時刻がない向きは予定の時刻を出している。ドライバーだけ決めると
 * 時刻が保存されず、出席管理では「—〜16:30」のようにお迎えの時刻が空のまま残っていた
 * （2026-12-02 スタッフから・石原さん）。
 *  - その向きの時刻（出発、なければ到着の10分前）がもう記録にあれば、何もしない（undefined）
 *  - 反対側の欄（放デイ／日中一時）に時刻があれば、それを使う（欄を移すときに時刻を落とさない）
 *  - どちらにもなければ、予定（利用計画、なければその日の予約）にその向きの送迎がある場合だけ、その時刻を使う
 *    送迎区分がわからない予定（予約など）は、時刻があれば使う（画面と同じ）
 */
export function plannedTransportTimeFor(
  direction: 'pickup' | 'dropoff',
  slot: TransportSlot,
  att: {
    pickup_departure_time?: string | null
    pickup_arrival_time?: string | null
    dropoff_departure_time?: string | null
    dropoff_arrival_time?: string | null
    daytime_pickup_departure_time?: string | null
    daytime_pickup_arrival_time?: string | null
    daytime_dropoff_departure_time?: string | null
    daytime_dropoff_arrival_time?: string | null
  } | null | undefined,
  plan: { transportType?: string | null; pickupTime: string | null; dropoffTime: string | null } | null | undefined
): string | undefined {
  const basic = direction === 'pickup'
    ? transportTimeOf(att?.pickup_departure_time, att?.pickup_arrival_time)
    : transportTimeOf(att?.dropoff_departure_time, att?.dropoff_arrival_time)
  const day = direction === 'pickup'
    ? transportTimeOf(att?.daytime_pickup_departure_time, att?.daytime_pickup_arrival_time)
    : transportTimeOf(att?.daytime_dropoff_departure_time, att?.daytime_dropoff_arrival_time)
  const [own, other] = slot === 'daytime' ? [day, basic] : [basic, day]
  if (own) return undefined
  if (other) return other
  if (!plan) return undefined
  if (plan.transportType) {
    const hasDirection = plan.transportType === 'both' ||
      plan.transportType === (direction === 'pickup' ? 'pickup_only' : 'dropoff_only')
    if (!hasDirection) return undefined
  }
  return hhmm(direction === 'pickup' ? plan.pickupTime : plan.dropoffTime) ?? undefined
}
