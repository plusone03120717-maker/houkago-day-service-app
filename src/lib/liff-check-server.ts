import type { SupabaseClient } from '@supabase/supabase-js'
import { verifyLineAccessToken } from '@/lib/line/verify-id-token'
import { findStaffByLineUserId } from '@/lib/line/liff-staff'
import { isRetiredOn } from '@/lib/retired'
import { getTodayJST } from '@/lib/utils'
import { fetchScheduleDefaults, type ScheduleDefaults } from '@/lib/schedule-defaults'
import { isAttendedWithoutTime } from '@/lib/attendance-safeguards'
import {
  ABSENT_COLUMNS,
  CHECK_ATTENDANCE_SELECT,
  CHECK_SELECT,
  beforeOf,
  buildAdjustPatch,
  buildRecordPlan,
  directionColumns,
  hhmm,
  isRecordKind,
  narrowPickupType,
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

export type CheckStaff = { staffMemberId: string; userId: string | null; name: string }

export type CheckResult =
  | { ok: true; check: CheckRow | null }
  | { ok: false; status: number; error: string }

const fail = (status: number, error: string): CheckResult => ({ ok: false, status, error })

/** 今日（日本時間）以外の日は押せない（表示だけ） */
const NOT_TODAY = '今日の分だけ押せます。ほかの日は出席管理で直してください'

/** 押してよいスタッフか。在職中のスタッフなら運転手でなくても押せる（代わりに押す） */
export async function resolveCheckStaff(
  admin: Admin,
  accessToken: string | undefined
): Promise<{ ok: true; staff: CheckStaff } | { ok: false; status: number; error: string }> {
  if (!accessToken) return { ok: false, status: 400, error: 'accessToken が必要です' }
  let lineUserId: string
  try {
    lineUserId = await verifyLineAccessToken(accessToken)
  } catch {
    return { ok: false, status: 401, error: 'LINE のログインを確かめられませんでした。開き直してください' }
  }
  const staff = await findStaffByLineUserId(admin, lineUserId)
  if (!staff) return { ok: false, status: 404, error: 'スタッフとして登録されていません' }
  const { data: member } = await admin
    .from('staff_members')
    .select('retired_at')
    .eq('id', staff.staffMemberId)
    .maybeSingle()
  // 退職した人は使えない（退職日の翌日から外す・@/lib/retired と同じ）
  if (isRetiredOn((member as { retired_at?: string | null } | null)?.retired_at, getTodayJST())) {
    return { ok: false, status: 403, error: '退職したスタッフは押せません' }
  }
  return { ok: true, staff: { staffMemberId: staff.staffMemberId, userId: staff.userId, name: staff.name } }
}

/** 今の日本時間（'HH:MM'） */
export function nowJstHHMM(): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date())
    .slice(0, 5)
}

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
): Promise<string | null> {
  if (att?.id) {
    const { error } = await admin.from('daily_attendance').update(values).eq('id', att.id)
    return error?.message ?? null
  }
  const { error } = await admin.from('daily_attendance').insert({
    child_id: key.childId,
    unit_id: key.unitId,
    date: key.date,
    pickup_type: 'none',
    ...insertBase,
    ...values,
  })
  return error?.message ?? null
}

const PAIR: Record<RecordKind, 'pickup' | 'dropoff'> = { pickup: 'pickup', arrive: 'pickup', dropoff: 'dropoff', leave: 'dropoff' }

/** 乗った・送った・来た・帰った */
export async function recordCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { childId: string; unitId: string; date: string; today: string; kind: RecordKind; nowHHMM?: string }
): Promise<CheckResult> {
  const { childId, unitId, date, kind } = input
  if (date !== input.today) return fail(400, NOT_TODAY)
  const att = await readAttendance(admin, childId, unitId, date)
  if (att?.status === 'absent') return fail(409, 'この日は欠席になっています')
  const active = await activeChecks(admin, childId, unitId, date)
  const kinds = new Set(active.map((c) => c.kind))
  if (kinds.has(kind)) return fail(409, 'もう押されています。画面を開き直してください')
  if (kind === 'leave' && !kinds.has('arrive') && !kinds.has('pickup')) {
    return fail(400, '先に「来た」（便で来た子は「乗った」）を押してください')
  }

  const { plan, rsv } = await loadPlan(admin, childId, unitId, date)
  const built = buildRecordPlan(kind, att, plan, rsv, input.nowHHMM ?? nowJstHHMM())
  if ('error' in built) return fail(400, built.error)

  // 「出席なのに時間が空」を新しく作らない（@/lib/attendance-safeguards）
  const nextRow = { ...(att ?? { ...built.insertDefaults }), ...built.patch } as CheckAttendance
  if (isAttendedWithoutTime(nextRow) && !(att && isAttendedWithoutTime(att))) {
    return fail(422, '予定の利用時間がないため、出席にすると時間が空になります。パソコンの出席管理で時間を入れてください')
  }

  const inserted = await insertCheck(admin, {
    child_id: childId,
    unit_id: unitId,
    date,
    kind,
    slot: built.slot,
    shown_time: built.shownTime,
    planned_time: built.plannedTime,
    adjusted: false,
    staff_member_id: staff.staffMemberId,
    user_id: staff.userId,
    before: att ? beforeOf(att, built.patch) : null,
  })
  if ('error' in inserted) return inserted.error

  const writeError = await writeAttendance(admin, att, { childId, unitId, date }, built.patch, built.insertDefaults)
  if (writeError) {
    await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
    return fail(500, `出席の記録に書けませんでした: ${writeError}`)
  }
  return { ok: true, check: inserted.row }
}

/** 欠席にする・保護者の送り迎えに変える */
export async function changeCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { childId: string; unitId: string; date: string; today: string; kind: ChangeKind; reason?: string | null }
): Promise<CheckResult> {
  const { childId, unitId, date, kind } = input
  if (date !== input.today) return fail(400, NOT_TODAY)
  const att = await readAttendance(admin, childId, unitId, date)
  if (att?.status === 'absent') return fail(409, 'もう欠席になっています')
  const active = await activeChecks(admin, childId, unitId, date)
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
      before: att ? beforeOf(att, patch) : null,
    })
    if ('error' in inserted) return inserted.error
    const writeError = await writeAttendance(admin, att, { childId, unitId, date }, patch)
    if (writeError) {
      await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
      return fail(500, `欠席にできませんでした: ${writeError}`)
    }
    return { ok: true, check: inserted.row }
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

  const attPatch: Record<string, unknown> = {}
  if (att) {
    for (const c of directionColumns(direction)) attPatch[c] = null
    attPatch.pickup_type = narrowPickupType(att.pickup_type, direction)
  }
  // その日の予約の送迎区分も狭める。送迎管理の画面を開いたときの自動の組み立て
  // （autoCreateTransportSchedules）が、予定の区分を見て便に戻さないように
  const { plan, rsv } = await loadPlan(admin, childId, unitId, date)
  const rsvNext = rsv ? narrowPickupType(rsv.transport_type ?? plan?.transportType ?? 'both', direction) : null

  const before: Record<string, unknown> = {
    ...(att ? beforeOf(att, attPatch) : {}),
    _transport_details: details,
    ...(rsv ? { _reservation: { id: rsv.id, transport_type: rsv.transport_type } } : {}),
  }
  const inserted = await insertCheck(admin, {
    child_id: childId,
    unit_id: unitId,
    date,
    kind,
    note: input.reason?.trim() || null,
    staff_member_id: staff.staffMemberId,
    user_id: staff.userId,
    before,
  })
  if ('error' in inserted) return inserted.error

  const { error: delError } = await admin
    .from('transport_details')
    .delete()
    .in('id', details.map((d) => d.id as string))
  if (delError) {
    await admin.from('liff_attendance_checks').delete().eq('id', inserted.row.id)
    return fail(500, `便から外せませんでした: ${delError.message}`)
  }
  if (att?.id) await admin.from('daily_attendance').update(attPatch).eq('id', att.id)
  if (rsv && rsvNext) await admin.from('usage_reservations').update({ transport_type: rsvNext }).eq('id', rsv.id)
  return { ok: true, check: inserted.row }
}

async function loadCheck(admin: Admin, checkId: string): Promise<CheckRow | null> {
  const { data } = await admin.from('liff_attendance_checks').select(CHECK_SELECT).eq('id', checkId).maybeSingle()
  return (data ?? null) as unknown as CheckRow | null
}

/** 時刻を直す（緑の印から）。その押し方で入れた時刻を、直した分だけいっしょにずらす */
export async function adjustCheck(
  admin: Admin,
  _staff: CheckStaff,
  input: { checkId: string; time: string; today: string }
): Promise<CheckResult> {
  const check = await loadCheck(admin, input.checkId)
  if (!check) return fail(404, 'チェックが見つかりません')
  if (check.undone_at) return fail(409, 'このチェックは取り消されています。画面を開き直してください')
  if (check.date !== input.today) return fail(400, NOT_TODAY)
  if (!isRecordKind(check.kind) || !check.slot) return fail(400, 'このチェックは時刻を直せません')
  const next = hhmm(input.time)
  const current = hhmm(check.shown_time)
  if (!next || !/^\d{2}:\d{2}$/.test(next) || !current) return fail(400, '時刻が正しくありません')
  if (next === current) return { ok: true, check }

  const att = await readAttendance(admin, check.child_id, check.unit_id, check.date)
  if (!att?.id) return fail(409, '出席の記録が見つかりません。画面を開き直してください')
  if (att.status === 'absent') return fail(409, 'この日は欠席になっています')
  const built = buildAdjustPatch(check.kind, check.slot, att, current, next)
  if ('error' in built) return fail(400, built.error)

  const { error } = await admin.from('daily_attendance').update(built.patch).eq('id', att.id)
  if (error) return fail(500, `直せませんでした: ${error.message}`)
  const { data: updated } = await admin
    .from('liff_attendance_checks')
    .update({ shown_time: next, adjusted: next !== hhmm(check.planned_time) })
    .eq('id', check.id)
    .select(CHECK_SELECT)
    .single()
  return { ok: true, check: (updated ?? check) as unknown as CheckRow }
}

/** 取り消す：押す前の値に戻す */
export async function undoCheck(
  admin: Admin,
  staff: CheckStaff,
  input: { checkId: string; today: string }
): Promise<CheckResult> {
  const check = await loadCheck(admin, input.checkId)
  if (!check) return fail(404, 'チェックが見つかりません')
  if (check.undone_at) return fail(409, 'もう取り消されています')
  if (check.date !== input.today) return fail(400, NOT_TODAY)

  const others = (await activeChecks(admin, check.child_id, check.unit_id, check.date)).filter((c) => c.id !== check.id)
  const otherKinds = new Set<string>(others.map((c) => c.kind))
  if ((check.kind === 'pickup' || check.kind === 'arrive') && otherKinds.has('leave')) {
    return fail(409, '先に「帰った」を取り消してください')
  }
  if (check.kind === 'to_parent_pickup' && otherKinds.has('arrive')) return fail(409, '先に「来た」を取り消してください')
  if (check.kind === 'to_parent_dropoff' && otherKinds.has('leave')) return fail(409, '先に「帰った」を取り消してください')

  // 先に取り消しの印を付ける（二重の取り消しを止める）
  const { data: marked } = await admin
    .from('liff_attendance_checks')
    .update({ undone_at: new Date().toISOString(), undone_by: staff.staffMemberId })
    .eq('id', check.id)
    .is('undone_at', null)
    .select('id')
  if (!marked || marked.length === 0) return fail(409, 'もう取り消されています')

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
      const { error } = await admin.from('transport_details').upsert(details, { onConflict: 'id', ignoreDuplicates: true })
      if (error) return error.message
    }
    const rsv = before?._reservation as { id: string; transport_type: string | null } | undefined
    if (rsv) await admin.from('usage_reservations').update({ transport_type: rsv.transport_type }).eq('id', rsv.id)
    const values = attValues(before)
    if (att?.id && Object.keys(values).length > 0) {
      const { error } = await admin.from('daily_attendance').update(values).eq('id', att.id)
      if (error) return error.message
    }
    return null
  }

  if (!att?.id) return null

  if (!before) {
    // 押したときに行を作った。ほかに有効なチェックがなければ行ごと消す
    if (others.length === 0) {
      const { error } = await admin.from('daily_attendance').delete().eq('id', att.id)
      return error?.message ?? null
    }
    const cleared: Record<string, unknown> = {}
    if (isRecordKind(check.kind) && check.slot) {
      for (const c of timeColumnsOf(check.kind, check.slot, att)) cleared[c] = null
    } else if (check.kind === 'absent') {
      Object.assign(cleared, { status: 'scheduled', absence_reason: null })
    }
    const { error } = await admin.from('daily_attendance').update(cleared).eq('id', att.id)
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
