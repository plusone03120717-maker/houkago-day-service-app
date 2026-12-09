import type { SupabaseClient } from '@supabase/supabase-js'
import { staffLiffChannelId, verifyLineAccessToken, verifyLineAccessTokenChannel } from '@/lib/line/verify-id-token'
import { findStaffByLineUserId } from '@/lib/line/liff-staff'
import { isRetiredOn } from '@/lib/retired'
import { getTodayJST } from '@/lib/utils'
import { fetchScheduleDefaults, pickPrimaryPlanPerChild, type ScheduleDefaults } from '@/lib/schedule-defaults'
import { isAttendedWithoutTime } from '@/lib/attendance-safeguards'
import { decideDropoffLocation, decidePickupLocation } from '@/lib/pickup-location'
import { loadLiffTransport } from '@/lib/liff-transport'
import {
  ABSENT_COLUMNS,
  CHECK_ATTENDANCE_SELECT,
  CHECK_SELECT,
  beforeOf,
  buildAdjustPatch,
  buildRecordPlan,
  directionColumns,
  hhmm,
  isAdjustableTime,
  isCheckConsistent,
  isRecordKind,
  narrowPickupType,
  newestCheck,
  nowJstHHMM,
  timeColumnsOf,
  type ChangeKind,
  type CheckAttendance,
  type CheckRow,
  type RecordKind,
} from '@/lib/liff-check-rules'

/**
 * スタッフ LINE の送迎画面のチェック（乗った・送った・来た・帰った）と、
 * 当日の変更（欠席・保護者の送り迎え）をデータベースに書く。決まりは @/lib/liff-check-rules。
 * 呼ぶのは /api/liff/staff/transport/check（service role）だけ。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, any, any>

export type CheckStaff = {
  staffMemberId: string
  userId: string | null
  name: string
  /**
   * 管理の担当か（staff_members.can_manage_liff_checks）。管理の担当は全部押せる。
   * それ以外は、自分が運転する便の子の乗った・送った・欠席・保護者送迎への変更だけ。
   * 時刻の直しはできず、取り消せるのは自分が押したものだけ（2026-12-09 管理の担当からの要望）
   */
  canManage: boolean
}

export type CheckResult =
  | { ok: true; check: CheckRow | null }
  | { ok: false; status: number; error: string }

const fail = (status: number, error: string): CheckResult => ({ ok: false, status, error })

/** 今日（日本時間）以外の日は押せない（表示だけ） */
const NOT_TODAY = '今日の分だけ押せます。ほかの日は出席管理で直してください'

/** 押してよいスタッフか。在職中のスタッフなら運転手でなくても押せる（代わりに押す） */
export async function resolveCheckStaff(
  admin: Admin,
  accessToken: string | undefined,
  opts: { checkChannel?: boolean } = {}
): Promise<{ ok: true; staff: CheckStaff } | { ok: false; status: number; error: string }> {
  if (!accessToken) return { ok: false, status: 400, error: 'accessToken が必要です' }
  let lineUserId: string
  try {
    // 書き込みでは、スタッフ用 LIFF のチャネルで発行されたトークンかも確かめる
    // （チャネル ID は LIFF_STAFF_CHANNEL_ID か NEXT_PUBLIC_LIFF_STAFF_ID の前半。どちらも無ければ確かめない）
    const channelId = opts.checkChannel ? staffLiffChannelId() : null
    if (channelId) await verifyLineAccessTokenChannel(accessToken, channelId)
    lineUserId = await verifyLineAccessToken(accessToken)
  } catch {
    return { ok: false, status: 401, error: 'LINE のログインを確かめられませんでした。開き直してください' }
  }
  const staff = await findStaffByLineUserId(admin, lineUserId)
  if (!staff) return { ok: false, status: 404, error: 'スタッフとして登録されていません' }
  const { data: member } = await admin
    .from('staff_members')
    .select('retired_at, can_manage_liff_checks')
    .eq('id', staff.staffMemberId)
    .maybeSingle()
  // 退職した人は使えない（退職日の翌日から外す・@/lib/retired と同じ）
  if (isRetiredOn((member as { retired_at?: string | null } | null)?.retired_at, getTodayJST())) {
    return { ok: false, status: 403, error: '退職したスタッフは押せません' }
  }
  const canManage = (member as { can_manage_liff_checks?: boolean | null } | null)?.can_manage_liff_checks === true
  return { ok: true, staff: { staffMemberId: staff.staffMemberId, userId: staff.userId, name: staff.name, canManage } }
}

export { nowJstHHMM }

async function readAttendance(admin: Admin, childId: string, unitId: string, date: string): Promise<CheckAttendance | null> {
  const { data } = await admin
    .from('daily_attendance')
    .select(CHECK_ATTENDANCE_SELECT)
    .eq('child_id', childId)
    .eq('unit_id', unitId)
    .eq('date', date)
    .maybeSingle()
  return (data ?? null) as CheckAttendance | null
}

async function activeChecks(admin: Admin, childId: string, unitId: string, date: string): Promise<CheckRow[]> {
  const { data } = await admin
    .from('liff_attendance_checks')
    .select(CHECK_SELECT)
    .eq('child_id', childId)
    .eq('unit_id', unitId)
    .eq('date', date)
    .is('undone_at', null)
  return (data ?? []) as unknown as CheckRow[]
}

async function loadPlan(admin: Admin, childId: string, unitId: string, date: string) {
  const defaults = await fetchScheduleDefaults(
    admin as unknown as Parameters<typeof fetchScheduleDefaults>[0],
    unitId,
    date,
    childId
  )
  const plan: ScheduleDefaults | null = defaults[childId] ?? null
  const { data: rsv } = await admin
    .from('usage_reservations')
    .select('id, transport_type, pickup_time, dropoff_time')
    .eq('child_id', childId)
    .eq('unit_id', unitId)
    .eq('date', date)
    .in('status', ['confirmed', 'reserved'])
    .limit(1)
    .maybeSingle()
  return {
    plan,
    rsv: (rsv ?? null) as { id: string; transport_type: string | null; pickup_time: string | null; dropoff_time: string | null } | null,
  }
}

/** その日・そのユニットで、子が便に入っている向き（pickup / dropoff） */
async function tripDirsOf(admin: Admin, childId: string, unitId: string, date: string): Promise<Set<string>> {
  const { data } = await admin
    .from('transport_schedules')
    .select('direction, transport_details!inner(child_id)')
    .eq('unit_id', unitId)
    .eq('date', date)
    .eq('transport_details.child_id', childId)
  const dirs = new Set<string>()
  for (const s of (data ?? []) as { direction: string }[]) dirs.add(s.direction === 'pickup' ? 'pickup' : 'dropoff')
  return dirs
}

/**
 * 有効なチェックのうち、今の記録と食い違う古いもの（パソコンで欠席にした・便に戻したなど）を
 * 取り消しずみ（undone_at）にして閉じ、残った有効なチェックを返す。操作の前に毎回呼ぶ。
 */
async function settleChecks(
  admin: Admin,
  childId: string,
  unitId: string,
  date: string,
  att: CheckAttendance | null
): Promise<CheckRow[]> {
  const active = await activeChecks(admin, childId, unitId, date)
  if (active.length === 0) return active
  const dirs = await tripDirsOf(admin, childId, unitId, date)
  // before がまだ null のチェックは、ほかの人が書いている途中（押した直後）。閉じない（同時押しで相手の ✓ を消さない）
  const stale = active.filter((c) => c.before !== null && !isCheckConsistent(c.kind, att, dirs))
  if (stale.length === 0) return active
  await admin
    .from('liff_attendance_checks')
    .update({ undone_at: new Date().toISOString() })
    .in('id', stale.map((c) => c.id))
    .is('undone_at', null)
  const staleIds = new Set(stale.map((c) => c.id))
  return active.filter((c) => !staleIds.has(c.id))
}

/** その日・そのユニットの予定（計画か予約。キャンセル待ちは除く）か、出席の行がある子だけ押せる */
const NOT_EXPECTED = 'この子はこの日の予定に入っていません。出席管理で確かめてください'

async function insertCheck(admin: Admin, row: Record<string, unknown>): Promise<{ row: CheckRow } | { error: CheckResult }> {
  const { data, error } = await admin.from('liff_attendance_checks').insert(row).select(CHECK_SELECT).single()
  if (error) {
    if (error.code === '23505') return { error: fail(409, 'もう押されています。画面を開き直してください') }
    return { error: fail(500, `記録できませんでした: ${error.message}`) }
  }
  return { row: data as unknown as CheckRow }
}

/** daily_attendance に書く。行が無ければ作る */
async function writeAttendance(
  admin: Admin,
  att: CheckAttendance | null,
  key: { childId: string; unitId: string; date: string },
  values: Record<string, unknown>,
  insertBase: Record<string, unknown> = {}
): Promise<{ message: string; code?: string } | null> {
  if (att?.id) {
    const { error } = await admin.from('daily_attendance').update(values).eq('id', att.id)
    return error ? { message: error.message, code: error.code } : null
  }
  const { error } = await admin.from('daily_attendance').insert({
    child_id: key.childId,
    unit_id: key.unitId,
    date: key.date,
    pickup_type: 'none',
    ...insertBase,
    ...values,
  })
  return error ? { message: error.message, code: error.code } : null
}

/** 押したときに行を作った印。取り消しでは行を消さず、予定（scheduled）に戻して書いた列を空にする */
function createdBefore(columns: string[]): Record<string, unknown> {
  return { _created: true, _columns: [...new Set(columns)] }
}

/** 行を作ったチェックの取り消しで、書いた列を戻す値（NOT NULL の列は既定値に） */
function resetCreated(columns: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { status: 'scheduled', absence_reason: null }
  for (const c of columns) {
    if (c === 'status' || c === 'absence_reason') continue
    out[c] = c === 'pickup_type' ? 'none' : c === 'daytime_support' ? false : c === 'basic_service' ? true : null
  }
  return out
}

const PAIR: Record<RecordKind, 'pickup' | 'dropoff'> = { pickup: 'pickup', arrive: 'pickup', dropoff: 'dropoff', leave: 'dropoff' }

const ONLY_MY_TRIP = '押せるのは自分が運転する便の子だけです'

/**
 * その日、本人が運転する便（「自分」の便）にその子が入っている向き。
 * 決め方は LINE の画面と同じ（@/lib/liff-transport の isMine：便の子の出席記録の運転手の列が本人）
 */
async function myTripDirsOf(admin: Admin, staffMemberId: string, childId: string, unitId: string, date: string): Promise<Set<string>> {
  const data = await loadLiffTransport(admin as unknown as Parameters<typeof loadLiffTransport>[0], staffMemberId, date)
  const dirs = new Set<string>()
  for (const trip of data.trips) {
    if (!trip.isMine) continue
    if (trip.children.some((c) => c.childId === childId && c.unitId === unitId)) dirs.add(trip.direction)
  }
  return dirs
}

/** 乗った・送った・来た・帰った */
export async function recordCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { childId: string; unitId: string; date: string; today: string; kind: RecordKind; nowHHMM?: string }
): Promise<CheckResult> {
  const { childId, unitId, date, kind } = input
  if (date !== input.today) return fail(400, NOT_TODAY)
  if (!staff.canManage) {
    if (kind !== 'pickup' && kind !== 'dropoff') return fail(403, '「来た」「帰った」を押せるのは管理の担当だけです')
    if (!(await myTripDirsOf(admin, staff.staffMemberId, childId, unitId, date)).has(kind)) return fail(403, ONLY_MY_TRIP)
  }
  const att = await readAttendance(admin, childId, unitId, date)
  if (att?.status === 'absent') return fail(409, 'この日は欠席になっています')
  const { plan, rsv } = await loadPlan(admin, childId, unitId, date)
  if (!att && !plan && !rsv) return fail(400, NOT_EXPECTED)
  const active = await settleChecks(admin, childId, unitId, date, att)
  const kinds = new Set(active.map((c) => c.kind))
  if (kinds.has(kind)) return fail(409, 'もう押されています。画面を開き直してください')
  if (kind === 'leave' && !kinds.has('arrive') && !kinds.has('pickup')) {
    return fail(400, '先に「来た」（便で来た子は「乗った」）を押してください')
  }
  const nowHHMM = input.nowHHMM ?? nowJstHHMM()
  const first = buildRecordPlan(kind, att, plan, rsv, nowHHMM)
  if ('error' in first) return fail(400, first.error)

  // 先にチェックの行を入れる（同じ押し方の二重押しは一意の索引で止まる）
  const inserted = await insertCheck(admin, {
    child_id: childId,
    unit_id: unitId,
    date,
    kind,
    slot: first.slot,
    shown_time: first.shownTime,
    planned_time: first.plannedTime,
    adjusted: false,
    staff_member_id: staff.staffMemberId,
    user_id: staff.userId,
    before: null,
  })
  if ('error' in inserted) return inserted.error
  const rollback = async (result: CheckResult) => {
    await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
    return result
  }

  // 書く直前に行を読み直して、送迎区分などを今の値から決める（ほかの人が同時に直したとき）
  let fresh = await readAttendance(admin, childId, unitId, date)
  for (let attempt = 0; attempt < 2; attempt++) {
    if (fresh?.status === 'absent') return rollback(fail(409, 'この日は欠席になっています'))
    const built = buildRecordPlan(kind, fresh, plan, rsv, nowHHMM)
    if ('error' in built) return rollback(fail(400, built.error))
    // 「出席なのに時間が空」を新しく作らない（@/lib/attendance-safeguards）
    const nextRow = { ...(fresh ?? { ...built.insertDefaults }), ...built.patch } as CheckAttendance
    if (isAttendedWithoutTime(nextRow) && !(fresh && isAttendedWithoutTime(fresh))) {
      return rollback(fail(422, '予定の利用時間がないため、出席にすると時間が空になります。パソコンの出席管理で時間を入れてください'))
    }
    const before = fresh
      ? beforeOf(fresh, built.patch)
      : createdBefore([...Object.keys(built.insertDefaults), ...Object.keys(built.patch), 'pickup_type'])
    const { data: updated, error: updError } = await admin
      .from('liff_attendance_checks')
      .update({ slot: built.slot, shown_time: built.shownTime, planned_time: built.plannedTime, before })
      .eq('id', inserted.row.id)
      .select(CHECK_SELECT)
      .single()
    if (updError) return rollback(fail(500, `記録できませんでした: ${updError.message}`))
    const writeError = await writeAttendance(admin, fresh, { childId, unitId, date }, built.patch, built.insertDefaults)
    if (!writeError) return { ok: true, check: updated as unknown as CheckRow }
    // 行を作ろうとしたら、ほかの人が先に作っていた：読み直してもう一度だけ
    if (writeError.code === '23505' && !fresh && attempt === 0) {
      fresh = await readAttendance(admin, childId, unitId, date)
      continue
    }
    return rollback(fail(500, `出席の記録に書けませんでした: ${writeError.message}`))
  }
  return rollback(fail(409, '出席の記録が同時に変わりました。画面を開き直してください'))
}

/** 欠席にする・保護者の送り迎えに変える */
export async function changeCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { childId: string; unitId: string; date: string; today: string; kind: ChangeKind; reason?: string | null }
): Promise<CheckResult> {
  const { childId, unitId, date, kind } = input
  if (date !== input.today) return fail(400, NOT_TODAY)
  if (!staff.canManage) {
    // 欠席は自分の便の子なら。保護者の送り迎えは、その向きが自分の便のときだけ
    const dirs = await myTripDirsOf(admin, staff.staffMemberId, childId, unitId, date)
    const ok = kind === 'absent' ? dirs.size > 0 : dirs.has(kind === 'to_parent_pickup' ? 'pickup' : 'dropoff')
    if (!ok) return fail(403, ONLY_MY_TRIP)
  }
  const att = await readAttendance(admin, childId, unitId, date)
  if (att?.status === 'absent') return fail(409, 'もう欠席になっています')
  const { plan, rsv } = await loadPlan(admin, childId, unitId, date)
  if (!att && !plan && !rsv) return fail(400, NOT_EXPECTED)
  const active = await settleChecks(admin, childId, unitId, date, att)
  const kinds = new Set<string>(active.map((c) => c.kind))
  if (kinds.has(kind)) return fail(409, 'もう変えてあります。画面を開き直してください')

  if (kind === 'absent') {
    if (active.some((c) => isRecordKind(c.kind))) {
      return fail(409, 'チェックずみの子です。先に「取り消す」を押してから欠席にしてください')
    }
    const reason = input.reason?.trim() || null
    // 出席管理の欠席と同じ形（@/lib/usage-day の ABSENT_CLEARED_FIELDS）。送迎の便からは外さない
    // （LINE の便に「欠席」と出し、取り消しで戻せるようにするため）
    const patch: Record<string, unknown> = { status: 'absent', absence_reason: reason }
    for (const c of ABSENT_COLUMNS) patch[c] = c === 'daytime_support' ? false : null
    const inserted = await insertCheck(admin, {
      child_id: childId,
      unit_id: unitId,
      date,
      kind,
      note: reason,
      staff_member_id: staff.staffMemberId,
      user_id: staff.userId,
      before: null,
    })
    if ('error' in inserted) return inserted.error
    // 書く直前に読み直す
    const fresh = await readAttendance(admin, childId, unitId, date)
    const before = fresh ? beforeOf(fresh, patch) : createdBefore(Object.keys(patch))
    const { error: beforeError } = await admin.from('liff_attendance_checks').update({ before }).eq('id', inserted.row.id)
    if (beforeError) {
      await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
      return fail(500, `欠席にできませんでした: ${beforeError.message}`)
    }
    const writeError = await writeAttendance(admin, fresh, { childId, unitId, date }, patch)
    if (writeError) {
      await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
      return fail(500, `欠席にできませんでした: ${writeError.message}`)
    }
    return { ok: true, check: { ...inserted.row, before } }
  }

  // 保護者の送り迎えに変える：その向きの送迎の列を空にし、送迎区分を狭め、便から外す
  const direction = kind === 'to_parent_pickup' ? 'pickup' : 'dropoff'
  if (kinds.has(direction)) {
    return fail(409, `先に「${direction === 'pickup' ? '乗った' : '送った'}」を取り消してください`)
  }
  const { data: schedules } = await admin
    .from('transport_schedules')
    .select('id')
    .eq('unit_id', unitId)
    .eq('date', date)
    .eq('direction', direction)
  const scheduleIds = ((schedules ?? []) as { id: string }[]).map((s) => s.id)
  const { data: detailsRaw } = scheduleIds.length
    ? await admin.from('transport_details').select('*').eq('child_id', childId).in('schedule_id', scheduleIds)
    : { data: [] }
  const details = (detailsRaw ?? []) as Record<string, unknown>[]
  if (details.length === 0) return fail(400, 'この子はこの向きの便に入っていません')

  // 予定の送迎区分も狭める。送迎管理の画面を開いたときの自動の組み立て
  // （autoCreateTransportSchedules）が、予定の区分を見て便に戻さないように。
  // 予約があれば予約を、なければ利用計画のその日の上書き（usage_plan_date_overrides）を直す
  const rsvNext = rsv ? narrowPickupType(rsv.transport_type ?? plan?.transportType ?? 'both', direction) : null
  const ov: { before: Record<string, unknown> | null } = { before: null }
  let overrideWrite: (() => Promise<string | null>) | null = null
  if (!rsv && plan) {
    const found = await findPlanOverride(admin, childId, unitId, date)
    if (!found) return fail(409, '利用計画が見つからないため変えられません。パソコンの送迎管理で直してください')
    const next = narrowPickupType(plan.transportType, direction)
    if (found.override) {
      ov.before = { id: found.override.id, transport_type: found.override.transport_type }
      overrideWrite = async () => {
        const { error } = await admin.from('usage_plan_date_overrides').update({ transport_type: next }).eq('id', found.override!.id)
        return error?.message ?? null
      }
    } else {
      // 新しく作る上書きは、その日の予定（時刻・場所）を写して区分だけ変える。
      // 時刻のない 'none' はキャンセルの印として読み飛ばされる（isCancelMarkerOverride）ため、時刻も入れる。
      // 場所は、送迎管理と同じ決め方（@/lib/pickup-location）でその日（曜日別設定・土日祝）に決まるもの
      const loc = {
        date,
        dayPlanType: found.plan.pickup_location_type,
        cancelled: false,
        overrideType: null,
        daySettingType: found.daySetting?.pickup_location_type ?? null,
        reservation: null,
        fallbackPlanType: undefined,
      }
      const row = {
        plan_id: found.plan.id,
        date,
        transport_type: next,
        pickup_location_type: decidePickupLocation(loc).type,
        dropoff_location_type: decideDropoffLocation({
          ...loc,
          dayPlanType: found.plan.dropoff_location_type,
          daySettingType: found.daySetting?.dropoff_location_type ?? null,
        }).type,
        pickup_time: plan.pickupTime,
        dropoff_time: plan.dropoffTime,
        service_start_time: plan.serviceStartTime,
        service_end_time: plan.serviceEndTime,
      }
      overrideWrite = async () => {
        const { data, error } = await admin.from('usage_plan_date_overrides').insert(row).select('id').single()
        if (error) return error.message
        // 取り消しで消すのは、書いたときのままのときだけ。ほかで変わっていたら区分だけ前の値に戻す
        ov.before = { id: (data as { id: string }).id, created: true, written: next, transport_type: plan.transportType }
        return null
      }
    }
  }

  const inserted = await insertCheck(admin, {
    child_id: childId,
    unit_id: unitId,
    date,
    kind,
    note: input.reason?.trim() || null,
    staff_member_id: staff.staffMemberId,
    user_id: staff.userId,
    before: null,
  })
  if ('error' in inserted) return inserted.error
  const rollback = async (msg: string) => {
    await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
    return fail(500, msg)
  }

  if (overrideWrite) {
    const err = await overrideWrite()
    if (err) return rollback(`予定を変えられませんでした: ${err}`)
  }
  const { error: delError } = await admin
    .from('transport_details')
    .delete()
    .in('id', details.map((d) => d.id as string))
  if (delError) {
    await restoreOverride(admin, ov.before)
    return rollback(`便から外せませんでした: ${delError.message}`)
  }

  // 書く直前に読み直して、送迎区分を今の値から狭める
  const fresh = await readAttendance(admin, childId, unitId, date)
  const attPatch: Record<string, unknown> = {}
  if (fresh) {
    for (const c of directionColumns(direction)) attPatch[c] = null
    attPatch.pickup_type = narrowPickupType(fresh.pickup_type, direction)
  }
  const before: Record<string, unknown> = {
    ...(fresh ? beforeOf(fresh, attPatch) : {}),
    _transport_details: details,
    ...(rsv ? { _reservation: { id: rsv.id, transport_type: rsv.transport_type } } : {}),
    ...(ov.before ? { _override: ov.before } : {}),
  }
  const { data: updated } = await admin
    .from('liff_attendance_checks')
    .update({ before })
    .eq('id', inserted.row.id)
    .select(CHECK_SELECT)
    .single()
  if (fresh?.id) await admin.from('daily_attendance').update(attPatch).eq('id', fresh.id)
  if (rsv && rsvNext) await admin.from('usage_reservations').update({ transport_type: rsvNext }).eq('id', rsv.id)
  return { ok: true, check: (updated ?? inserted.row) as unknown as CheckRow }
}

type PlanForOverride = { id: string; child_id: string; start_date: string | null; pickup_location_type: string | null; dropoff_location_type: string | null }

/** その日に使う利用計画（1本）と、その日の上書き（キャンセルでないもの） */
async function findPlanOverride(admin: Admin, childId: string, unitId: string, date: string) {
  const dow = new Date(date).getDay()
  const { data: plansRaw } = await admin
    .from('usage_plans')
    .select('id, child_id, start_date, pickup_location_type, dropoff_location_type')
    .eq('unit_id', unitId)
    .eq('child_id', childId)
    .eq('is_active', true)
    .lte('start_date', date)
    .or(`end_date.is.null,end_date.gte.${date}`)
    .contains('day_of_week', [dow])
  const plans = (plansRaw ?? []) as PlanForOverride[]
  if (plans.length === 0) return null
  const { data: ovRaw } = await admin
    .from('usage_plan_date_overrides')
    .select('id, plan_id, transport_type, is_cancelled')
    .in('plan_id', plans.map((p) => p.id))
    .eq('date', date)
  const overrides = (ovRaw ?? []) as { id: string; plan_id: string; transport_type: string | null; is_cancelled: boolean }[]
  const cancelled = new Set(overrides.filter((o) => o.is_cancelled).map((o) => o.plan_id))
  const plan = pickPrimaryPlanPerChild(plans.filter((p) => !cancelled.has(p.id)))[0]
  if (!plan) return null
  const override = overrides.find((o) => o.plan_id === plan.id && !o.is_cancelled) ?? null
  const { data: ds } = await admin
    .from('usage_plan_day_settings')
    .select('pickup_location_type, dropoff_location_type')
    .eq('plan_id', plan.id)
    .eq('day_of_week', dow)
    .maybeSingle()
  const daySetting = (ds ?? null) as { pickup_location_type: string | null; dropoff_location_type: string | null } | null
  return { plan, override, daySetting }
}

/** 保護者の送り迎えへの変更で直した上書きを戻す（作ったものは消す） */
async function restoreOverride(admin: Admin, ov: Record<string, unknown> | null | undefined): Promise<string | null> {
  if (!ov?.id) return null
  if (ov.created) {
    // 作った上書きを消すのは、キャンセルされておらず区分が書いたときのままのときだけ
    const { data: cur } = await admin
      .from('usage_plan_date_overrides')
      .select('transport_type, is_cancelled')
      .eq('id', ov.id as string)
      .maybeSingle()
    if (!cur) return null
    const row = cur as { transport_type: string | null; is_cancelled: boolean }
    if (!row.is_cancelled && row.transport_type === ov.written) {
      const { error } = await admin.from('usage_plan_date_overrides').delete().eq('id', ov.id as string)
      return error?.message ?? null
    }
  }
  const { error } = await admin.from('usage_plan_date_overrides').update({ transport_type: ov.transport_type }).eq('id', ov.id as string)
  return error?.message ?? null
}

async function loadCheck(admin: Admin, checkId: string): Promise<CheckRow | null> {
  const { data } = await admin.from('liff_attendance_checks').select(CHECK_SELECT).eq('id', checkId).maybeSingle()
  return (data ?? null) as unknown as CheckRow | null
}

/** 時刻を直す（緑の印から）。その押し方で入れた時刻を、直した分だけいっしょにずらす */
export async function adjustCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { checkId: string; time: string; today: string }
): Promise<CheckResult> {
  // 予定の時刻の前に押してずれたときなどは、管理の担当が直す
  if (!staff.canManage) return fail(403, '時刻を直せるのは管理の担当だけです')
  const check = await loadCheck(admin, input.checkId)
  if (!check) return fail(404, 'チェックが見つかりません')
  if (check.undone_at) return fail(409, 'このチェックは取り消されています。画面を開き直してください')
  if (check.date !== input.today) return fail(400, NOT_TODAY)
  if (!isRecordKind(check.kind) || !check.slot) return fail(400, 'このチェックは時刻を直せません')
  const next = typeof input.time === 'string' ? input.time.slice(0, 5) : ''
  const current = hhmm(check.shown_time)
  if (!isAdjustableTime(next) || !current) return fail(400, '時刻は 00:00〜23:55 の5分きざみで入れてください')
  if (next === current) return { ok: true, check }

  const att = await readAttendance(admin, check.child_id, check.unit_id, check.date)
  if (!att?.id) return fail(409, '出席の記録が見つかりません。画面を開き直してください')
  if (att.status === 'absent') {
    await settleChecks(admin, check.child_id, check.unit_id, check.date, att)
    return fail(409, '出席管理で欠席になっています')
  }
  const built = buildAdjustPatch(check.kind, check.slot, att, current, next)
  if ('error' in built) return fail(400, built.error)

  const { error } = await admin.from('daily_attendance').update(built.patch).eq('id', att.id)
  if (error) return fail(500, `直せませんでした: ${error.message}`)
  const { data: updated, error: checkError } = await admin
    .from('liff_attendance_checks')
    .update({ shown_time: next, adjusted: next !== hhmm(check.planned_time) })
    .eq('id', check.id)
    .is('undone_at', null)
    .select(CHECK_SELECT)
    .maybeSingle()
  if (checkError || !updated) {
    // チェックの行を直せなかったら、出席の記録も元の時刻に戻す
    const back = buildAdjustPatch(check.kind, check.slot, { ...att, ...built.patch } as CheckAttendance, next, current)
    if (!('error' in back)) await admin.from('daily_attendance').update(back.patch).eq('id', att.id)
    return fail(checkError ? 500 : 409, checkError ? `直せませんでした: ${checkError.message}` : 'このチェックは取り消されています。画面を開き直してください')
  }
  return { ok: true, check: updated as unknown as CheckRow }
}

/** 取り消す：押す前の値に戻す。子・ユニット・日ごとに、いちばん新しい有効なチェックだけ */
export async function undoCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { checkId: string; today: string }
): Promise<CheckResult> {
  const check = await loadCheck(admin, input.checkId)
  if (!check) return fail(404, 'チェックが見つかりません')
  if (check.undone_at) return fail(409, 'もう取り消されています')
  if (check.date !== input.today) return fail(400, NOT_TODAY)
  if (!staff.canManage && check.staff_member_id !== staff.staffMemberId) {
    return fail(403, '取り消せるのは自分が押したものだけです')
  }

  const att0 = await readAttendance(admin, check.child_id, check.unit_id, check.date)
  // パソコンで欠席にしたあとは、乗った・送った・来た・帰ったを取り消さない（欠席を出席に戻してしまう）
  if (isRecordKind(check.kind) && att0?.status === 'absent') {
    await settleChecks(admin, check.child_id, check.unit_id, check.date, att0)
    return fail(409, '出席管理で欠席になっています')
  }
  const active = await settleChecks(admin, check.child_id, check.unit_id, check.date, att0)
  if (!active.some((c) => c.id === check.id)) {
    return fail(409, '出席の記録が変わったため、このチェックは取り消せません。画面を開き直してください')
  }
  if (newestCheck(active)?.id !== check.id) {
    return fail(409, '新しいチェックから順に取り消してください。画面を開き直してください')
  }
  const others = active.filter((c) => c.id !== check.id)

  // 先に取り消しの印を付ける（二重の取り消しを止める）
  const { data: marked } = await admin
    .from('liff_attendance_checks')
    .update({ undone_at: new Date().toISOString(), undone_by: staff.staffMemberId })
    .eq('id', check.id)
    .is('undone_at', null)
    .select('id')
  if (!marked || marked.length === 0) return fail(409, 'もう取り消されています')

  // 書く直前に読み直す
  const att = await readAttendance(admin, check.child_id, check.unit_id, check.date)
  const error = await restoreFor(admin, check, att, others)
  if (error) {
    await admin.from('liff_attendance_checks').update({ undone_at: null, undone_by: null }).eq('id', check.id)
    return fail(500, `取り消せませんでした: ${error}`)
  }
  return { ok: true, check: null }
}

async function restoreFor(admin: Admin, check: CheckRow, att: CheckAttendance | null, others: CheckRow[]): Promise<string | null> {
  const before = check.before
  const othersRecord = others.filter((c) => isRecordKind(c.kind))

  if (check.kind === 'to_parent_pickup' || check.kind === 'to_parent_dropoff') {
    const details = (before?._transport_details ?? []) as Record<string, unknown>[]
    if (details.length > 0) {
      // 便がまだ残っている行だけ戻す。同じ便にもう入っていれば足さない
      const scheduleIds = [...new Set(details.map((d) => d.schedule_id as string))]
      const [{ data: liveSchedules }, { data: present }] = await Promise.all([
        admin.from('transport_schedules').select('id').in('id', scheduleIds),
        admin.from('transport_details').select('schedule_id').eq('child_id', check.child_id).in('schedule_id', scheduleIds),
      ])
      const live = new Set(((liveSchedules ?? []) as { id: string }[]).map((r) => r.id))
      const already = new Set(((present ?? []) as { schedule_id: string }[]).map((r) => r.schedule_id))
      const rows = details.filter((d) => live.has(d.schedule_id as string) && !already.has(d.schedule_id as string))
      if (rows.length > 0) {
        const { error } = await admin.from('transport_details').upsert(rows, { onConflict: 'id', ignoreDuplicates: true })
        if (error) return error.message
      }
    }
    const rsv = before?._reservation as { id: string; transport_type: string | null } | undefined
    if (rsv) await admin.from('usage_reservations').update({ transport_type: rsv.transport_type }).eq('id', rsv.id)
    const ovError = await restoreOverride(admin, before?._override as Record<string, unknown> | undefined)
    if (ovError) return ovError
    const values = attValues(before)
    if (att?.id && Object.keys(values).length > 0) {
      const { error } = await admin.from('daily_attendance').update(values).eq('id', att.id)
      if (error) return error.message
    }
    return null
  }

  if (!att?.id) return null

  // 押したときに行を作った（または古いチェックで控えがない）。行は消さない
  // （日誌・活動の記録が行につながっていることがある）。予定に戻し、書いた列を空にする
  if (!before || before._created) {
    const columns = Array.isArray(before?._columns)
      ? (before!._columns as string[])
      : isRecordKind(check.kind) && check.slot
      ? timeColumnsOf(check.kind, check.slot, att)
      : []
    let values: Record<string, unknown>
    if (othersRecord.length === 0) {
      values = resetCreated(columns)
    } else {
      // ほかのチェックで出席になっているので、このチェックの時刻だけ空にする
      values = {}
      if (isRecordKind(check.kind) && check.slot) {
        for (const c of timeColumnsOf(check.kind, check.slot, att)) values[c] = null
      }
    }
    if (Object.keys(values).length === 0) return null
    const { error } = await admin.from('daily_attendance').update(values).eq('id', att.id)
    return error?.message ?? null
  }

  const values = attValues(before)
  if (isRecordKind(check.kind) && othersRecord.length > 0) {
    // ほかのチェックで出席になっているので、出席のまま残す
    delete values.status
    delete values.absence_reason
  }
  if ('pickup_type' in values) {
    let t = (values.pickup_type as string | null) ?? 'none'
    for (const c of othersRecord) {
      if (c.kind === 'pickup' || c.kind === 'dropoff') {
        const dir = PAIR[c.kind]
        const own = dir === 'pickup' ? 'pickup_only' : 'dropoff_only'
        const other = dir === 'pickup' ? 'dropoff_only' : 'pickup_only'
        t = t === 'both' || t === other ? 'both' : t === 'none' ? own : t
      }
    }
    values.pickup_type = t
  }
  if (Object.keys(values).length === 0) return null
  const { error } = await admin.from('daily_attendance').update(values).eq('id', att.id)
  return error?.message ?? null
}

/** before から daily_attendance の列だけを取り出す（_ で始まる控えは除く） */
function attValues(before: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(before ?? {})) if (!k.startsWith('_')) out[k] = v
  return out
}
