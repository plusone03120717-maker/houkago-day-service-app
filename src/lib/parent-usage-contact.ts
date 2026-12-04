import type { SupabaseClient } from '@supabase/supabase-js'
import { getTodayJST } from '@/lib/utils'
import { SERVICE_ASSIGNMENT_COLUMNS } from '@/lib/parent-contact-service'
import {
  buildPlaces,
  defaultPlaceValue,
  fromPlaceValue,
  isKnownPlace,
  toPlaceValue,
  type ChildTransportPlaces,
  type LocationType,
} from '@/lib/transport-place'
import {
  DEFAULT_RESERVATION_DEADLINE,
  isMonthClosed,
  deadlineDateFor,
  formatMonthDay,
  type ReservationDeadline,
} from '@/lib/parent-reservation-deadline'
import {
  isCancelMarkerOverride,
  pickPrimaryPlanPerChild,
  resolveScheduleDefaults,
  type PlanRow as SchedulePlanRow,
  type OverrideRow as ScheduleOverrideRow,
} from '@/lib/schedule-defaults'
import { decideDropoffLocation, decidePickupLocation } from '@/lib/pickup-location'
import {
  buildUsageRoster,
  eachDate,
  type RosterReservation,
  type RosterPlan,
  type RosterOverride,
  type RosterAttendance,
} from '@/lib/usage-roster'

/**
 * 保護者からの利用連絡（利用する・お休みする）の検証と保存。
 *
 * 保護者の入口は保護者ポータルに一本化しているが、ログインの仕組み（ポータルの
 * セッション / LINEのアクセストークン）とは切り離してあるので、
 * 入口が増えてもこのファイルを共有すれば保存の仕方は1つに保てる。
 */

// Supabase クライアントは型ジェネリクスなしで使う（プロジェクト全体の方針）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = SupabaseClient<any, any, any>

export type TransportType = 'none' | 'pickup_only' | 'dropoff_only' | 'both'

export type UsageContactEntry = {
  childId: string
  status: 'attending' | 'absent'
  serviceStartTime?: string | null
  serviceEndTime?: string | null
  transportType?: TransportType
  /**
   * 迎えに行く場所・送り届ける場所（@/lib/transport-place の値）。
   * 送迎の時刻は聞かない。承認したサービス区分の利用時間から施設側で決まるため。
   */
  pickupPlace?: string
  dropoffPlace?: string
  note: string
}

const TRANSPORT_TYPES: TransportType[] = ['none', 'pickup_only', 'dropoff_only', 'both']

/** 'school' / 'home' / 'addr:<uuid>' */
const PLACE_RE = /^(school|home|addr:[0-9a-f-]{36})$/

/** 連絡の一覧・カレンダー表示に必要な列 */
export const USAGE_CONTACT_COLUMNS =
  'child_id, date, status, service_type, service_start_time, service_end_time, ' +
  SERVICE_ASSIGNMENT_COLUMNS + ', ' +
  'transport_type, pickup_location_type, pickup_address_id, ' +
  'dropoff_location_type, dropoff_address_id, ' +
  'note, approval_status, applied_at'

/**
 * 施設側で決まっているその日の状態。
 * 保護者が「もう予定が入っている日」を見分けられるようにするために返す。
 */
export type FacilityScheduleDay = {
  child_id: string
  date: string
  /** planned=利用予定 / absent=欠席として記録済み / attended=利用済み */
  kind: 'planned' | 'absent' | 'attended'
  /** 利用済みの日の実績。保護者が「その日どうだったか」を見るために返す */
  check_in_time?: string | null
  check_out_time?: string | null
  unit_name?: string | null
  /**
   * いまその日に入っている予定の中身（利用時間・送迎）。
   *
   * 毎週の利用スケジュールから作られた日も、施設が個別に入れた日も、
   * 保護者が「いまの予定」を見たうえで時間を変更できるようにするために返す。
   * 解決の優先順位は施設側の画面と同じで、
   * その日の記録 > 特定日上書き > 曜日別設定 > 利用スケジュール。
   */
  service_start_time?: string | null
  service_end_time?: string | null
  transport_type?: TransportType | null
  /**
   * お迎えの時刻（学校などで子どもと出る時刻）。行きの送迎がある日だけ。
   * その日の記録の送迎の出発 > 保護者の利用連絡 > 特定日 > 曜日別 > 計画。
   * どれにも無ければ null（表示する側で利用開始の10分前にする）。
   */
  pickup_time?: string | null
  /** 送迎の行き先・帰り先（@/lib/transport-place の値） */
  pickup_place?: string | null
  dropoff_place?: string | null
  /** その日（記録 > 予定）に日中一時も使うか。承認画面で「いつもは両方」を初期値にするのに使う */
  daytime_support?: boolean
  /** 日中一時の開始（両方の日の切りかえ） */
  daytime_support_start_time?: string | null
}

/** 受給者証の給付日数上限（児童ごと） */
export type BenefitLimit = {
  child_id: string
  max_days_per_month: number
}

/**
 * その月に有効な受給者証の給付日数上限を取り出す。
 *
 * 上限は児童ごと（受給者証ごと）に決まる。きょうだいをまとめて数えると
 * 実際より消化が進んで見えるので、必ず児童単位で返す。
 * 同じ月に複数の受給者証がかかる場合は多い方を採る。
 */
export async function loadBenefitLimits(
  supabase: Client,
  childIds: string[],
  year: number,
  month: number
): Promise<BenefitLimit[]> {
  if (childIds.length === 0) return []

  const mm = String(month).padStart(2, '0')
  const monthStart = `${year}-${mm}-01`
  const monthEnd = `${year}-${mm}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`

  const { data } = await supabase
    .from('benefit_certificates')
    .select('child_id, max_days_per_month')
    .in('child_id', childIds)
    .lte('start_date', monthEnd)
    .gte('end_date', monthStart)

  const byChild = new Map<string, number>()
  for (const row of (data ?? []) as { child_id: string; max_days_per_month: number | null }[]) {
    if (row.max_days_per_month == null) continue
    const current = byChild.get(row.child_id)
    if (current == null || row.max_days_per_month > current) {
      byChild.set(row.child_id, row.max_days_per_month)
    }
  }
  return [...byChild.entries()].map(([child_id, max_days_per_month]) => ({
    child_id,
    max_days_per_month,
  }))
}

/** "HH:MM" 形式を検証し、空文字は null に正規化する */
function normalizeTime(v: string | null | undefined): string | null | undefined {
  if (v === null || v === undefined || v === '') return null
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined
}

/**
 * 送信内容を検証する。問題があればその理由を返す。
 * 児童が保護者のものかどうかは呼び出し側で確認すること。
 */
export function validateUsageContact(
  date: string | undefined,
  entries: UsageContactEntry[] | undefined
): string | null {
  if (!date || !entries || entries.length === 0) return 'パラメータが不足しています'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '日付の形式が正しくありません'
  // 過去日への連絡は不可（当日は可）
  if (date < getTodayJST()) return '過去の日付には連絡できません'

  for (const entry of entries) {
    if (entry.status !== 'attending' && entry.status !== 'absent') {
      return '連絡内容が正しくありません'
    }
    // キャンセルは前日まで。当日のお休みは施設が電話で受ける。
    // 当日の欠席は欠席時対応加算の算定や送迎便の組み直しに関わり、
    // 連絡が届いたことをその場で確かめる必要があるため。
    if (entry.status === 'absent') {
      if (date <= getTodayJST()) {
        return '当日のお休みのご連絡は、施設へお電話でお願いします'
      }
      // 利用時間・送迎の指定は保存時にクリアするので、ここでは見なくてよい
      continue
    }
    if (entry.transportType !== undefined && !TRANSPORT_TYPES.includes(entry.transportType)) {
      return '送迎区分が正しくありません'
    }
    // 場所の値そのものが選択肢にあるかは、児童ごとの選択肢と突き合わせないと
    // 判断できない（他人の住所IDを送られても困る）ので API 側で確かめる。
    // ここでは形だけ見る。
    for (const place of [entry.pickupPlace, entry.dropoffPlace]) {
      if (place !== undefined && !PLACE_RE.test(place)) {
        return '送迎の場所が正しくありません'
      }
    }
    for (const t of [entry.serviceStartTime, entry.serviceEndTime]) {
      if (normalizeTime(t) === undefined) return '時刻の形式が正しくありません'
    }
    // 利用時間は開始 < 終了 であること（両方入力されている場合のみ）
    const s = normalizeTime(entry.serviceStartTime)
    const e = normalizeTime(entry.serviceEndTime)
    if (s && e && s >= e) return '利用時間の終了は開始より後にしてください'
  }

  return null
}

/**
 * 連絡を保存する（同じ児童・同じ日なら上書き）。
 *
 * 再送信された連絡はスタッフ未確認・未承認に戻す。内容が変わったことを
 * 見落とさないようにするため。反映の控え（applied_*）は残したままにして、
 * 承認し直したときに前回作った予定を引き継げるようにする。
 */
export async function saveUsageContacts(
  supabase: Client,
  date: string,
  entries: UsageContactEntry[]
): Promise<{ error?: string }> {
  return saveUsageContactsForDates(supabase, [date], entries)
}

/**
 * 同じ内容の連絡を複数の日にまとめて保存する。
 *
 * 毎日のように利用する子は、1日ずつ送ってもらうと20回以上の操作になる。
 * 保護者が選んだ日を1回の送信でまとめて受け取れるようにしてある。
 * 保存は1回の upsert にまとめる（日数分の往復を作らない）。
 */
export async function saveUsageContactsForDates(
  supabase: Client,
  dates: string[],
  entries: UsageContactEntry[]
): Promise<{ error?: string }> {
  if (dates.length === 0 || entries.length === 0) return {}
  // お休みの場合は利用時間・送迎の指定を無視してクリアする。
  //
  // service_type（施設が割り振ったサービス区分）は書き換えない。保護者は区分を
  // 選ばないので、ここで送られてくる値は存在しない。upsert の payload に載せなければ
  // ON CONFLICT でも触られないため、施設の決めた区分はそのまま残る。
  // ただし割り振った時間（assigned_*）は消す。希望時間が変わっているかもしれず、
  // 古い割り振りのまま承認されると実際の利用と食い違うため、施設に決め直してもらう。
  const reportedAt = new Date().toISOString()
  const records = dates.flatMap((date) => entries.map((e) => {
    const attending = e.status === 'attending'
    const transport: TransportType = attending ? (e.transportType ?? 'none') : 'none'
    const usesPickup = transport === 'pickup_only' || transport === 'both'
    const usesDropoff = transport === 'dropoff_only' || transport === 'both'
    const pickup = fromPlaceValue(usesPickup ? e.pickupPlace ?? 'home' : 'home')
    const dropoff = fromPlaceValue(usesDropoff ? e.dropoffPlace ?? 'home' : 'home')
    return {
      child_id: e.childId,
      date,
      status: e.status,
      service_start_time: attending ? normalizeTime(e.serviceStartTime) ?? null : null,
      service_end_time: attending ? normalizeTime(e.serviceEndTime) ?? null : null,
      transport_type: transport,
      // 送迎の時刻は保護者に聞かない。承認時の利用時間から施設側で決まる
      pickup_time: null,
      dropoff_time: null,
      pickup_location_type: pickup.locationType,
      pickup_address_id: pickup.addressId,
      dropoff_location_type: dropoff.locationType,
      dropoff_address_id: dropoff.addressId,
      assigned_service_start_time: null,
      assigned_service_end_time: null,
      assigned_daytime_start_time: null,
      assigned_daytime_end_time: null,
      assigned_daytime_morning_start_time: null,
      assigned_daytime_morning_end_time: null,
      note: e.note ?? null,
      reported_via: 'portal',
      reported_at: reportedAt,
      is_new: true,
      approval_status: 'pending',
      // 出し直した連絡は、前の承認の「だれが・いつ」を引き継がない
      reviewed_at: null,
      reviewed_by: null,
      // キャンセルの連絡は、前に承認した内容の控えを引き継がない。
      // 引き継ぐと利用連絡ページで「反映済み」に見えてしまい、
      // 欠席にするか削除するかをスタッフが選べなくなる。
      // その日に作った利用予定は、スタッフがどちらかを選んだ時点で
      // （児童・ユニット・日付から引き直して）処理される。
      ...(attending
        ? {}
        : {
            applied_at: null,
            applied_unit_id: null,
            applied_reservation_id: null,
            absent_handling: null,
          }),
    }
  }))

  // 承認ずみと同じ中身の出し直しは、承認待ちに戻さない（カード6・2026-11-17）。
  // まとめて申しこむと承認ずみの日も混ざり、同じ承認をやり直すことになっていた。
  // 時間・送迎・場所・メモのどれかが違えば、今までどおり承認待ちに戻す
  const childIds = [...new Set(records.map((r) => r.child_id))]
  const { data: existingRaw } = await supabase
    .from('parent_attendance_contacts')
    .select(
      'child_id, date, status, approval_status, service_start_time, service_end_time, transport_type, ' +
      'pickup_location_type, pickup_address_id, dropoff_location_type, dropoff_address_id, note'
    )
    .in('child_id', childIds)
    .in('date', dates)
    .eq('approval_status', 'approved')
    .eq('status', 'attending')
  type Existing = {
    child_id: string; date: string; service_start_time: string | null; service_end_time: string | null
    transport_type: string | null; pickup_location_type: string | null; pickup_address_id: string | null
    dropoff_location_type: string | null; dropoff_address_id: string | null; note: string | null
  }
  const approvedByKey = new Map(
    ((existingRaw ?? []) as unknown as Existing[]).map((e) => [`${e.child_id}|${e.date}`, e])
  )
  const t5 = (v: string | null | undefined) => (v ? v.slice(0, 5) : null)
  const sameAsApproved = (r: (typeof records)[number]) => {
    const e = approvedByKey.get(`${r.child_id}|${r.date}`)
    if (!e || r.status !== 'attending') return false
    return (
      t5(e.service_start_time) === t5(r.service_start_time) &&
      t5(e.service_end_time) === t5(r.service_end_time) &&
      e.transport_type === r.transport_type &&
      e.pickup_location_type === r.pickup_location_type &&
      (e.pickup_address_id ?? null) === (r.pickup_address_id ?? null) &&
      e.dropoff_location_type === r.dropoff_location_type &&
      (e.dropoff_address_id ?? null) === (r.dropoff_address_id ?? null) &&
      (e.note ?? '') === (r.note ?? '')
    )
  }
  const changed = records.filter((r) => !sameAsApproved(r))
  if (changed.length === 0) return {}

  const { error } = await supabase
    .from('parent_attendance_contacts')
    .upsert(changed, { onConflict: 'child_id,date' })

  if (error) {
    console.error('[parent-usage-contact] upsert error:', error)
    return { error: '保存に失敗しました' }
  }
  return {}
}

/**
 * 児童ごとの送迎の場所の選択肢を組み立てる。
 *
 * 学校・児童の登録住所（child_addresses）から作る。登録住所が1件も無い児童は
 * 児童の基本住所（children.address）を「自宅」として1件だけ出す。
 * 既定値は利用スケジュール（いま効いている計画）の場所に合わせる。
 * 2026-11-14 から、いつもの送迎は利用スケジュール1か所で決める（児童の送迎設定は表示だけ）。
 * 計画がない児童は、前に保存された送迎設定を使う。
 */
export async function loadTransportPlaces(
  supabase: Client,
  childIds: string[]
): Promise<ChildTransportPlaces[]> {
  if (childIds.length === 0) return []

  const today = getTodayJST()
  const [{ data: childRows }, { data: addressRows }, { data: settingRows }, { data: planRows }] = await Promise.all([
    supabase.from('children').select('id, address, schools (name)').in('id', childIds),
    supabase
      .from('child_addresses')
      .select('id, child_id, label, address, is_default, sort_order')
      .in('child_id', childIds)
      .order('sort_order'),
    supabase
      .from('child_transport_settings')
      .select('child_id, pickup_location_type, dropoff_location_type')
      .in('child_id', childIds),
    supabase
      .from('usage_plans')
      .select('id, child_id, start_date, pickup_location_type, dropoff_location_type')
      .in('child_id', childIds)
      .eq('is_active', true)
      // 今日効いている計画（これから始まる冬休みの計画などは、今の初期値にしない）
      .lte('start_date', today)
      .or(`end_date.is.null,end_date.gte.${today}`),
  ])

  type AddressRow = { id: string; child_id: string; label: string; address: string; is_default: boolean }
  const addressesByChild = new Map<string, AddressRow[]>()
  for (const row of (addressRows ?? []) as unknown as AddressRow[]) {
    const list = addressesByChild.get(row.child_id) ?? []
    list.push(row)
    addressesByChild.set(row.child_id, list)
  }

  type SettingRow = {
    child_id: string
    pickup_location_type: LocationType | null
    dropoff_location_type: LocationType | null
  }
  const settingByChild = new Map<string, SettingRow>()
  for (const row of (settingRows ?? []) as unknown as SettingRow[]) {
    settingByChild.set(row.child_id, row)
  }
  // 利用スケジュールが先。期間の重なる計画は開始日の新しい方
  type PlanLoc = SettingRow & { id: string; start_date: string }
  for (const plan of pickPrimaryPlanPerChild((planRows ?? []) as unknown as PlanLoc[])) {
    settingByChild.set(plan.child_id, plan)
  }

  type ChildRow = { id: string; address: string | null; schools: { name: string } | null }
  return ((childRows ?? []) as unknown as ChildRow[]).map((child) => {
    const addresses = addressesByChild.get(child.id) ?? []
    const places = buildPlaces({
      schoolName: child.schools?.name ?? null,
      baseAddress: child.address,
      addresses,
    })
    const setting = settingByChild.get(child.id)
    return {
      childId: child.id,
      places,
      defaultPickup: defaultPlaceValue(places, setting?.pickup_location_type, addresses),
      defaultDropoff: defaultPlaceValue(places, setting?.dropoff_location_type, addresses),
    }
  })
}

/**
 * 送られてきた場所が、その児童の選択肢に含まれているかを確かめる。
 * 他人の住所IDや、削除済みの住所を指定されても通さないため。
 */
export function validateTransportPlaces(
  placesByChild: ChildTransportPlaces[],
  entries: UsageContactEntry[]
): string | null {
  const byChild = new Map(placesByChild.map((p) => [p.childId, p.places]))
  for (const entry of entries) {
    const places = byChild.get(entry.childId) ?? []
    const transport = entry.transportType ?? 'none'
    const usesPickup = transport === 'pickup_only' || transport === 'both'
    const usesDropoff = transport === 'dropoff_only' || transport === 'both'
    if (usesPickup && entry.pickupPlace && !isKnownPlace(places, entry.pickupPlace)) {
      return '迎えに行く場所が正しくありません'
    }
    if (usesDropoff && entry.dropoffPlace && !isKnownPlace(places, entry.dropoffPlace)) {
      return '送り届ける場所が正しくありません'
    }
  }
  return null
}

/**
 * その児童たちが所属するユニットの施設を返す。
 *
 * 保護者ポータルの「施設ごとの決まりごと」（休業日・申込締切）を引くのに使う。
 * 所属ユニットが無い児童はどの施設か決められないため、空で返る。
 */
async function facilityIdsForChildren(supabase: Client, childIds: string[]): Promise<string[]> {
  if (childIds.length === 0) return []
  const { data } = await supabase
    .from('children_units')
    .select('units (facility_id)')
    .in('child_id', childIds)
  return [
    ...new Set(
      ((data ?? []) as unknown as { units: { facility_id: string } | null }[])
        .map((r) => r.units?.facility_id)
        .filter((id): id is string => !!id)
    ),
  ]
}

/** 施設がお休みの日（保護者は利用連絡を送れない） */
export type FacilityClosure = {
  date: string
  /** 「年末年始休業」など。保護者にそのまま見せる */
  title: string
}

/**
 * その月の休業日を取り出す。
 *
 * 施設カレンダー（設定 → 施設カレンダー）の予定のうち、
 * 「保護者予約を停止する」が立っているものを休業日として扱う。
 * 休業日（event_type='closed'）はこのフラグが自動で立つが、
 * 研修日などにスタッフが手で立てることもできる。
 *
 * 児童が所属するユニットの施設だけを見る。所属ユニットが無い児童は
 * どの施設の休業日か決められないため、何も返さない。
 */
export async function loadFacilityClosures(
  supabase: Client,
  childIds: string[],
  year: number,
  month: number
): Promise<FacilityClosure[]> {
  if (childIds.length === 0) return []

  const facilityIds = await facilityIdsForChildren(supabase, childIds)
  if (facilityIds.length === 0) return []

  const mm = String(month).padStart(2, '0')
  const lastDay = new Date(year, month, 0).getDate()
  const { data } = await supabase
    .from('facility_events')
    .select('event_date, title')
    .in('facility_id', facilityIds)
    .eq('affects_reservation', true)
    .gte('event_date', `${year}-${mm}-01`)
    .lte('event_date', `${year}-${mm}-${String(lastDay).padStart(2, '0')}`)
    .order('event_date')

  // 同じ日に複数の施設・予定があっても、保護者には1日1件だけ見せる
  const byDate = new Map<string, string>()
  for (const row of (data ?? []) as { event_date: string; title: string }[]) {
    if (!byDate.has(row.event_date)) byDate.set(row.event_date, row.title)
  }
  return [...byDate.entries()].map(([date, title]) => ({ date, title }))
}

/**
 * 施設側で決まっているその月の利用日を取り出す。
 *
 * 「その日、誰が利用するのか」は予約・毎週の利用計画・出欠記録の3つに散らばっているので、
 * スタッフ画面と同じ共通ロジック（src/lib/usage-roster.ts）を通して数え方を揃える。
 * ここがズレると、保護者とスタッフで見えている予定が食い違ってしまう。
 *
 * ただし「利用済み」として保護者に見せるのは**前日まで**にする。
 * スタッフは児童が来る前にまとめて出席を付けることがあり、その日のうちは
 * 出席記録が実績とは限らない。そのまま見せると、まだ来ていない子が
 * 「利用済み」と表示され、給付日数の残りも実際より少なく見えてしまう。
 * 当日・先の日付の出席は「利用予定」として扱う。
 */
export async function loadFacilitySchedule(
  supabase: Client,
  childIds: string[],
  year: number,
  month: number
): Promise<FacilityScheduleDay[]> {
  if (childIds.length === 0) return []

  const mm = String(month).padStart(2, '0')
  const startDate = `${year}-${mm}-01`
  const endDate = `${year}-${mm}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`

  const [{ data: reservations }, { data: plans }, { data: attendances }] = await Promise.all([
    supabase
      .from('usage_reservations')
      .select(
        'id, child_id, date, status, requested_by, transport_type, pickup_time, dropoff_time, ' +
        'pickup_location_type, pickup_address_id, dropoff_location_type, dropoff_address_id'
      )
      .in('child_id', childIds)
      .gte('date', startDate)
      .lte('date', endDate),
    supabase
      .from('usage_plans')
      .select(
        'id, child_id, start_date, end_date, day_of_week, transport_type, ' +
        'pickup_time, dropoff_time, service_start_time, service_end_time, ' +
        'pickup_location_type, dropoff_location_type, ' +
        'daytime_support, daytime_support_start_time, daytime_support_end_time'
      )
      .in('child_id', childIds)
      .eq('is_active', true)
      .lte('start_date', endDate)
      .or(`end_date.is.null,end_date.gte.${startDate}`),
    supabase
      .from('daily_attendance')
      .select(
        'child_id, date, status, check_in_time, check_out_time, ' +
        'basic_service, service_start_time, service_end_time, ' +
        'daytime_support, daytime_support_start_time, daytime_support_end_time, ' +
        'daytime_morning_start_time, daytime_morning_end_time, ' +
        'pickup_type, pickup_departure_time, units (name)'
      )
      .in('child_id', childIds)
      .gte('date', startDate)
      .lte('date', endDate),
  ])

  const planIds = ((plans ?? []) as unknown as { id: string }[]).map((p) => p.id)
  // 曜日別設定・特定日上書きは「いまの予定の中身」を組み立てるのにも使うので、
  // キャンセルの有無だけでなく時間・送迎もそろえて取る
  const [{ data: overrides }, { data: daySettings }] = planIds.length > 0
    ? await Promise.all([
        supabase
          .from('usage_plan_date_overrides')
          .select(
            'plan_id, date, is_cancelled, transport_type, pickup_location_type, dropoff_location_type, pickup_time, dropoff_time, ' +
            'service_start_time, service_end_time'
          )
          .in('plan_id', planIds)
          .gte('date', startDate)
          .lte('date', endDate),
        supabase
          .from('usage_plan_day_settings')
          .select(
            'plan_id, day_of_week, transport_type, pickup_location_type, dropoff_location_type, pickup_time, dropoff_time, ' +
            'service_start_time, service_end_time'
          )
          .in('plan_id', planIds),
      ])
    : [{ data: [] }, { data: [] }]

  const roster = buildUsageRoster({
    dates: eachDate(startDate, endDate),
    reservations: (reservations ?? []) as unknown as RosterReservation[],
    plans: (plans ?? []) as unknown as RosterPlan[],
    overrides: (overrides ?? []) as unknown as RosterOverride[],
    attendances: (attendances ?? []) as unknown as RosterAttendance[],
  })

  // 利用済みの日は、その日の実績（登園・降園と教室）も一緒に返す。
  // 以前は出席確認の別ページで見せていたが、利用連絡の画面にまとめた
  type AttendanceDetail = {
    child_id: string
    date: string
    check_in_time: string | null
    check_out_time: string | null
    units: { name: string } | null
  }
  const detailByKey = new Map<string, AttendanceDetail>()
  for (const row of (attendances ?? []) as unknown as AttendanceDetail[]) {
    detailByKey.set(`${row.child_id}|${row.date}`, row)
  }

  // ── その日の予定の中身（利用時間・送迎）を組み立てる ──
  //
  // 施設側の画面（出席管理・送迎管理）と同じ解決順で出す。ここがズレると、
  // 保護者に見せている「いまの予定」と施設が見ている予定が食い違う。
  type PlanFull = SchedulePlanRow & {
    start_date: string
    end_date: string | null
    day_of_week: number[] | null
    pickup_location_type: LocationType | null
    dropoff_location_type: LocationType | null
  }
  type DaySettingRow = ScheduleOverrideRow & {
    day_of_week: number
    pickup_location_type: LocationType | null
    dropoff_location_type: LocationType | null
  }
  type DateOverrideRow = ScheduleOverrideRow & {
    date: string
    pickup_location_type: LocationType | null
    dropoff_location_type: LocationType | null
  }
  type ReservationDetail = {
    child_id: string
    date: string
    status: string
    transport_type: TransportType | null
    pickup_time: string | null
    dropoff_time: string | null
    pickup_location_type: LocationType | null
    pickup_address_id: string | null
    dropoff_location_type: LocationType | null
    dropoff_address_id: string | null
  }
  type AttendanceTimes = {
    child_id: string
    date: string
    basic_service: boolean | null
    service_start_time: string | null
    service_end_time: string | null
    daytime_support: boolean | null
    daytime_support_start_time: string | null
    daytime_support_end_time: string | null
    /** 朝の日中一時（放デイの前にもう1回・@/lib/daytime-morning） */
    daytime_morning_start_time: string | null
    daytime_morning_end_time: string | null
    pickup_type: TransportType | null
    /** お迎えの出発＝学校などで子どもと出る時刻（@/lib/transport-timing） */
    pickup_departure_time: string | null
  }

  const planRows = (plans ?? []) as unknown as PlanFull[]
  const daySettingRows = (daySettings ?? []) as unknown as DaySettingRow[]
  const overrideRows = (overrides ?? []) as unknown as DateOverrideRow[]
  const reservationByKey = new Map<string, ReservationDetail>()
  for (const r of (reservations ?? []) as unknown as ReservationDetail[]) {
    reservationByKey.set(`${r.child_id}|${r.date}`, r)
  }
  const attendanceByKey = new Map<string, AttendanceTimes>()
  for (const a of (attendances ?? []) as unknown as AttendanceTimes[]) {
    attendanceByKey.set(`${a.child_id}|${a.date}`, a)
  }

  /** その日に効いている利用スケジュールの値（児童ごと） */
  const defaultsCache = new Map<string, Record<string, ReturnType<typeof resolveScheduleDefaults>[string]>>()
  function scheduleDefaultsOn(date: string) {
    const cached = defaultsCache.get(date)
    if (cached) return cached
    const dow = new Date(date + 'T00:00:00').getDay()
    const active = planRows.filter(
      (p) =>
        (p.day_of_week ?? []).includes(dow) &&
        date >= p.start_date &&
        (!p.end_date || date <= p.end_date)
    )
    // 予約（保護者の利用連絡で決まった区分・時刻）も渡す：施設側の画面と同じ優先順位
    const liveReservations = [...reservationByKey.values()].filter(
      (r) => r.date === date && (r.status === 'confirmed' || r.status === 'reserved')
    )
    const resolved = resolveScheduleDefaults(
      active,
      daySettingRows.filter((d) => d.day_of_week === dow),
      overrideRows.filter((o) => o.date === date),
      liveReservations
    )
    defaultsCache.set(date, resolved)
    return resolved
  }

  /**
   * お迎えの場所。送迎管理（送迎を作るとき・お迎え場所をそろえるとき）と同じ
   * decidePickupLocation（@/lib/pickup-location）で決める：
   * 保護者の利用連絡の予約 ＞ 特定日の上書き ＞ 曜日別設定 ＞ 計画。土日・祝日は計画が学校でも自宅。
   * 以前は「予約 → 計画」だけで決めていて、曜日別設定・特定日の上書き・土日祝が
   * 送迎管理と食い違っていた（2026-11-14 プログラマー担当の再点検）。
   * 決める材料がない日（計画も予約もない）は null にして、画面の既定（送迎設定）に任せる。
   */
  function placeOn(childId: string, date: string, direction: 'pickup' | 'dropoff'): string | null {
    const res = reservationByKey.get(`${childId}|${date}`)
    // 送迎管理と同じく、生きている予約だけを見る（キャンセル・キャンセル待ちは除く）
    const liveRes = res && (res.status === 'confirmed' || res.status === 'reserved') ? res : null
    const dow = new Date(date + 'T00:00:00').getDay()
    const childPlans = planRows.filter((p) => p.child_id === childId)
    const dayPlan = pickPrimaryPlanPerChild(childPlans.filter(
      (p) =>
        (p.day_of_week ?? []).includes(dow) &&
        date >= p.start_date &&
        (!p.end_date || date <= p.end_date)
    ))[0]
    const override = dayPlan ? overrideRows.find((o) => o.plan_id === dayPlan.id && o.date === date) : undefined
    const cancelled = !!override?.is_cancelled
    const liveOverride = override && !cancelled && !isCancelMarkerOverride(override) ? override : undefined
    const daySetting = dayPlan ? daySettingRows.find((d) => d.plan_id === dayPlan.id && d.day_of_week === dow) : undefined
    const loc = (x: { pickup_location_type: LocationType | null; dropoff_location_type: LocationType | null } | undefined) =>
      x ? (direction === 'pickup' ? x.pickup_location_type : x.dropoff_location_type) : undefined
    const common = {
      date,
      dayPlanType: dayPlan && !cancelled ? loc(dayPlan) ?? null : undefined,
      cancelled,
      overrideType: loc(liveOverride),
      daySettingType: dayPlan ? loc(daySetting) : null,
      fallbackPlanType: loc(pickPrimaryPlanPerChild(childPlans)[0]),
    }
    const decision = direction === 'pickup'
      ? decidePickupLocation({ ...common, reservation: liveRes })
      : decideDropoffLocation({ ...common, reservation: liveRes })
    if (decision.source === 'none' && !liveRes) return null
    // 祖父母宅など、保護者がその日だけ指定した住所（自宅のときだけ）
    const addressId = direction === 'pickup' ? liveRes?.pickup_address_id : liveRes?.dropoff_address_id
    return toPlaceValue(decision.type, decision.type === 'home' ? addressId ?? null : null)
  }

  /** 送迎の場所。お迎え・送りとも送迎管理と同じ決め方（@/lib/pickup-location） */
  function placesOn(childId: string, date: string) {
    return {
      pickup: placeOn(childId, date, 'pickup'),
      dropoff: placeOn(childId, date, 'dropoff'),
    }
  }

  // 実績として確定したとみなすのは前日まで（関数の説明を参照）
  const today = getTodayJST()

  const out: FacilityScheduleDay[] = []
  for (const entries of roster.values()) {
    for (const e of entries) {
      if (!e.planned) continue
      const kind =
        e.attendanceStatus === 'attended' && e.date < today ? 'attended'
        : e.absent ? 'absent'
        : 'planned'
      const detail = kind === 'attended' ? detailByKey.get(`${e.childId}|${e.date}`) : undefined

      const att = attendanceByKey.get(`${e.childId}|${e.date}`)
      const planned = scheduleDefaultsOn(e.date)[e.childId]
      const res = reservationByKey.get(`${e.childId}|${e.date}`)
      const places = placesOn(e.childId, e.date)
      const attSpan = att
        ? usageSpan([
            att.basic_service !== false ? [att.service_start_time, att.service_end_time] : null,
            att.daytime_support ? [att.daytime_support_start_time, att.daytime_support_end_time] : null,
            // 朝の日中一時がある日は、その開始がその日の始まり
            att.daytime_support && att.basic_service !== false
              ? [att.daytime_morning_start_time, att.daytime_morning_end_time]
              : null,
          ])
        : undefined
      const plannedSpan = planned
        ? usageSpan([
            [planned.serviceStartTime, planned.serviceEndTime],
            planned.daytimeSupport ? [planned.daytimeSupportStartTime, planned.daytimeSupportEndTime] : null,
          ])
        : undefined

      const transportType = (res?.transport_type ?? att?.pickup_type ?? planned?.transportType ?? null) as
        | TransportType
        | null
      const usesPickup = transportType === 'pickup_only' || transportType === 'both'

      out.push({
        child_id: e.childId,
        date: e.date,
        kind,
        check_in_time: detail?.check_in_time ?? null,
        check_out_time: detail?.check_out_time ?? null,
        unit_name: detail?.units?.name ?? null,
        // その日の記録があればそれが最新。無ければ利用スケジュールから引く
        service_start_time: attSpan?.start ?? plannedSpan?.start ?? null,
        service_end_time: attSpan?.end ?? plannedSpan?.end ?? null,
        transport_type: transportType,
        // お迎えの時刻。記録がある日は記録だけを見る（記録の利用開始と予定のお迎えが
        // 食い違うと、古い予定の時刻を見せてしまうため）。記録に無ければ表示側で
        // 利用開始の10分前にする
        pickup_time: usesPickup
          ? (att ? att.pickup_departure_time : planned?.pickupTime) ?? null
          : null,
        pickup_place: places.pickup,
        dropoff_place: places.dropoff,
        daytime_support: att ? !!att.daytime_support : !!planned?.daytimeSupport,
        daytime_support_start_time:
          (att ? (att.daytime_support ? att.daytime_support_start_time : null) : planned?.daytimeSupportStartTime) ?? null,
      })
    }
  }
  return out
}

/**
 * その日の利用時間を「いちばん早い開始〜いちばん遅い終了」の1つにまとめる。
 *
 * 放デイと日中一時を続けて使う日は、時間を2つの欄に分けて記録している
 * （例：放デイ 14:40〜16:30 ＋ 日中一時 16:30〜17:30）。保護者は区分を選ばず
 * 「14:30〜17:30」のように1つの時間で連絡してくるので、見せるときも1つにする。
 * 放デイの欄だけを見ていると、17:30 までの日が 16:30 までに見えてしまう
 * （11/5 の連絡で保護者から「希望と違う」と言われた）。
 * 使わない区分は null を渡す。
 */
function usageSpan(
  parts: ([string | null | undefined, string | null | undefined] | null)[]
): { start: string | null; end: string | null } {
  const starts: string[] = []
  const ends: string[] = []
  for (const part of parts) {
    if (!part) continue
    if (part[0]) starts.push(part[0].slice(0, 5))
    if (part[1]) ends.push(part[1].slice(0, 5))
  }
  starts.sort()
  ends.sort()
  return { start: starts[0] ?? null, end: ends[ends.length - 1] ?? null }
}

/**
 * 利用連絡の申込締切の設定を取り出す（施設ごと）。
 *
 * きょうだいが別の施設に通っている場合など、設定が複数当たることがある。
 * そのときは**一番ゆるい方**に合わせる（1つでも締切なしの施設があれば締切なし、
 * 揃って有効なら締切日が遅い方）。厳しい方に寄せると、締切を設けていない施設の
 * 保護者まで連絡できなくなってしまうため。
 *
 * 所属ユニットが無い児童しかいない場合は、施設が1つだけならその設定を使う。
 */
export async function loadReservationDeadline(
  supabase: Client,
  childIds: string[]
): Promise<ReservationDeadline> {
  const facilityIds = await facilityIdsForChildren(supabase, childIds)

  const query = supabase
    .from('parent_portal_settings')
    .select('reservation_deadline_enabled, reservation_deadline_day')
  const { data } = facilityIds.length > 0
    ? await query.in('facility_id', facilityIds)
    : await query.limit(2)

  type Row = { reservation_deadline_enabled: boolean; reservation_deadline_day: number }
  const rows = (data ?? []) as Row[]
  // 施設が特定できないまま設定が複数あるときは、どれを当てるか決められないので締切なし
  if (rows.length === 0) return DEFAULT_RESERVATION_DEADLINE
  if (facilityIds.length === 0 && rows.length > 1) return DEFAULT_RESERVATION_DEADLINE
  if (rows.some((r) => !r.reservation_deadline_enabled)) return DEFAULT_RESERVATION_DEADLINE

  return {
    enabled: true,
    day: Math.max(...rows.map((r) => r.reservation_deadline_day)),
  }
}

/**
 * 日ごとに「すでに利用することになっている」お子さまを返す。
 *
 * 施設側の利用予定が入っている日か、以前に「利用します」と送った日かを見る。
 * 締切後に増やせるのはこの範囲の日だけで、キャンセルできるのもこの範囲の日だけ。
 * お休みの連絡しか無い日は含めない（一度キャンセルした日を締切後に
 * 入れ直せてしまうと、締切の意味が無くなるため）。
 *
 * まとめて申し込む日は数十日になることがあるので、問い合わせは
 * 「連絡は1回」「施設の予定は月ごとに1回」にまとめる。
 */
async function plannedChildIdsByDate(
  supabase: Client,
  dates: string[],
  childIds: string[]
): Promise<Map<string, Set<string>>> {
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))]

  const [{ data: sentRows }, ...schedules] = await Promise.all([
    supabase
      .from('parent_attendance_contacts')
      .select('child_id, date')
      .in('date', dates)
      .eq('status', 'attending')
      .in('child_id', childIds),
    ...months.map((m) => {
      const [y, mm] = m.split('-').map(Number)
      return loadFacilitySchedule(supabase, childIds, y, mm)
    }),
  ])

  const byDate = new Map<string, Set<string>>()
  const add = (date: string, childId: string) => {
    const set = byDate.get(date) ?? new Set<string>()
    set.add(childId)
    byDate.set(date, set)
  }
  for (const row of (sentRows ?? []) as { child_id: string; date: string }[]) {
    add(row.date, row.child_id)
  }
  for (const entry of schedules.flat()) {
    if (entry.kind === 'planned') add(entry.date, entry.child_id)
  }
  return byDate
}

/**
 * 送られてきた連絡が、その日に送れるものかを日ごとに確かめる。
 *
 * - 利用します … 締め切った月に**新しい日**を足すことはできない。
 *   すでに予定がある日（時間や送迎の変更）は締切後も通す。
 * - キャンセル … もともと予定が無い日はキャンセルできない。
 *
 * 画面でも同じ判定でボタンを出し分けているが、締切をまたいで画面を開いたままに
 * していた場合や、直接APIを叩かれた場合に備えて保存の直前にも確かめる。
 * 送れない日だけを日付をキーにして返す（返らなかった日は送れる）。
 */
export async function validateContactTargets(
  supabase: Client,
  dates: string[],
  entries: UsageContactEntry[],
  deadline: ReservationDeadline
): Promise<Map<string, string>> {
  const errors = new Map<string, string>()
  if (dates.length === 0) return errors

  const today = getTodayJST()
  const hasCancel = entries.some((e) => e.status === 'absent')
  const closedMonths = new Set(
    dates.filter((d) => {
      const [y, m] = d.split('-').map(Number)
      return isMonthClosed(y, m, deadline, today)
    })
  )
  // 締切前の月ばかりで、キャンセルも含まない連絡は確かめることが無い
  if (closedMonths.size === 0 && !hasCancel) return errors

  const known = await plannedChildIdsByDate(supabase, dates, entries.map((e) => e.childId))

  for (const date of dates) {
    const on = known.get(date) ?? new Set<string>()
    if (entries.some((e) => e.status === 'absent' && !on.has(e.childId))) {
      errors.set(date, 'ご利用の予定が入っていないため、キャンセルできません')
      continue
    }
    if (!closedMonths.has(date)) continue
    if (entries.some((e) => e.status === 'attending' && !on.has(e.childId))) {
      const [y, m] = date.split('-').map(Number)
      const limit = formatMonthDay(deadlineDateFor(y, m, deadline.day))
      errors.set(
        date,
        `${m}月分の新しいご利用日のお申し込みは締め切りました（${limit}まで）`
      )
    }
  }
  return errors
}

/**
 * お子さまごとの「いつもの内容」。
 *
 * 前に送った利用時間・送迎をそのまま初期値にするためのもの。
 * 毎回同じ内容を入れ直すのは、日数が多いほど負担になるため。
 */
export type UsageContactDefault = {
  childId: string
  serviceStartTime: string | null
  serviceEndTime: string | null
  transportType: TransportType
  pickupPlace: string
  dropoffPlace: string
}

/**
 * 直近に送った「利用します」の連絡から、お子さまごとの初期値を作る。
 * 一度も送っていないお子さまは返らない（画面側で施設の送迎設定に従う）。
 */
export async function loadUsageContactDefaults(
  supabase: Client,
  childIds: string[]
): Promise<UsageContactDefault[]> {
  if (childIds.length === 0) return []

  const { data } = await supabase
    .from('parent_attendance_contacts')
    .select(
      'child_id, service_start_time, service_end_time, transport_type, ' +
      'pickup_location_type, pickup_address_id, dropoff_location_type, dropoff_address_id'
    )
    .in('child_id', childIds)
    .eq('status', 'attending')
    .order('reported_at', { ascending: false })
    .limit(100)

  type Row = {
    child_id: string
    service_start_time: string | null
    service_end_time: string | null
    transport_type: TransportType
    pickup_location_type: LocationType
    pickup_address_id: string | null
    dropoff_location_type: LocationType
    dropoff_address_id: string | null
  }

  const seen = new Map<string, UsageContactDefault>()
  for (const row of (data ?? []) as unknown as Row[]) {
    if (seen.has(row.child_id)) continue
    seen.set(row.child_id, {
      childId: row.child_id,
      serviceStartTime: row.service_start_time?.slice(0, 5) ?? null,
      serviceEndTime: row.service_end_time?.slice(0, 5) ?? null,
      transportType: row.transport_type,
      pickupPlace: toPlaceValue(row.pickup_location_type, row.pickup_address_id),
      dropoffPlace: toPlaceValue(row.dropoff_location_type, row.dropoff_address_id),
    })
  }
  return [...seen.values()]
}

/** その月の連絡を取り出す */
export async function loadUsageContacts(
  supabase: Client,
  childIds: string[],
  year: number,
  month: number
) {
  if (childIds.length === 0) return []
  const mm = String(month).padStart(2, '0')
  const lastDay = new Date(year, month, 0).getDate()
  const { data } = await supabase
    .from('parent_attendance_contacts')
    .select(USAGE_CONTACT_COLUMNS)
    .in('child_id', childIds)
    .gte('date', `${year}-${mm}-01`)
    .lte('date', `${year}-${mm}-${String(lastDay).padStart(2, '0')}`)
  return data ?? []
}
