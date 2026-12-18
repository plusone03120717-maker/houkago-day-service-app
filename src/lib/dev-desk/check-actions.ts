import type { SupabaseClient } from '@supabase/supabase-js'
import { ABSENT_COLUMNS } from '@/lib/liff-check-rules'
import { decideParentContact } from '@/lib/parent-contact-approval'
import { loadQuickApprovals } from '@/lib/parent-contact-quick'
import { PARENT_CONTACT_COLUMNS, applyParentContact, type ParentContact } from '@/lib/parent-contact-schedule'
import { withParentChangeAck } from '@/lib/schedule-week-confirm-db'

/**
 * 毎朝の点検（scripts/daily-obvious-check.mjs --notify-desk）が開発窓口の LINE に付けたボタンの処理。
 *
 * ボタンの postback には「chk|<dev_desk_check_items.id>|y（変更する）／n（変更しない）」だけを入れ、
 * 直す中身は DB の action に置く（LINE の画面からは中身を変えられない）。
 *
 * 押したら：
 *  1. 押した人が知らせた相手か、承認役（大石彰人さん）かを確かめる
 *  2. 1回しか効かない（status = open のときだけ）。次の日のお知らせに置きかわった件も効かない
 *  3. 知らせたときの値と今の値を比べ、変わっていたら書き換えずに「アプリで確かめて」と返す
 *  4. 書き換える前の行を backup に残してから、アプリの画面と同じ処理で書き換える
 * 押すこと自体を承認とみなす（2026-12-18 依頼主「そのまま承認で大丈夫です」）。
 */

export type CheckAction =
  | {
      type: 'mark_absent'
      label: string
      attendanceId: string
      expected: { status: string; updated_at: string | null }
    }
  | {
      type: 'set_service_time'
      label: string
      attendanceId: string
      start: string
      end: string
      expected: { status: string; updated_at: string | null }
      /** 請求の手入力の時刻があると、出席の時間を直しても請求に効かないので、押したときにも確かめる */
      basicRecord: { childId: string; unitId: string; date: string }
    }
  | {
      type: 'approve_contact'
      label: string
      contactId: string
      expected: { reported_at: string | null }
    }
  | {
      type: 'confirm_absent_contact'
      label: string
      contactId: string
      expected: { reported_at: string | null }
    }
  | {
      type: 'reapply_contact'
      label: string
      contactId: string
      expected: { reported_at: string | null; apply_error: string | null }
    }

type CheckRow = {
  id: string
  notice_date: string
  no: number
  member_id: string
  summary: string
  action: CheckAction | null
  status: string
}

type Outcome = { status: 'applied' | 'stale' | 'failed'; text: string; backup?: unknown }

const POSTBACK = /^chk\|([0-9a-f-]{36})\|([yn])$/i

export function parseCheckPostback(data: string): { id: string; yes: boolean } | null {
  const m = POSTBACK.exec(data)
  return m ? { id: m[1], yes: m[2].toLowerCase() === 'y' } : null
}

/**
 * ボタンが押されたときの本体。返り値は LINE に返す文。
 * memberId は押した人、isApprover はその人が承認役か。
 */
export async function handleCheckPostback(
  admin: SupabaseClient,
  input: { id: string; yes: boolean; memberId: string; isApprover: boolean; memberLabel: string | null }
): Promise<string> {
  const { data } = await admin
    .from('dev_desk_check_items')
    .select('id, notice_date, no, member_id, summary, action, status')
    .eq('id', input.id)
    .maybeSingle()
  const row = data as CheckRow | null
  if (!row) return 'このボタンの件が見つかりませんでした。'
  const head = `${row.no}番`
  if (row.member_id !== input.memberId && !input.isApprover) return 'このボタンは、お知らせを受け取った方だけが押せます。'
  if (row.status === 'superseded') return `${head}は、新しいお知らせに置きかわりました。いちばん新しいお知らせのボタンを押してください。`
  if (row.status !== 'open') return `${head}は、もう処理してあります（${STATUS_TEXT[row.status] ?? row.status}）。`

  if (!input.yes) {
    const ok = await claim(admin, row.id, { status: 'declined', decided_by: input.memberId, result: '変更しない' })
    if (!ok) return `${head}は、もう処理してあります。`
    return `${head}は変更しません。この件は、次の朝からはお知らせしません。`
  }
  if (!row.action) return `${head}には、ボタンで直せる中身がありません。`

  // 先に「処理中」として押さえる代わりに、open のときだけ結果を書く（2回押しても1回しか書き換えない）
  let outcome: Outcome
  try {
    outcome = await apply(admin, row.action, await reviewerUserId(admin, input.memberLabel))
  } catch (e) {
    outcome = { status: 'failed', text: `直せませんでした（${e instanceof Error ? e.message : String(e)}）。アプリで直してください。` }
  }
  await claim(admin, row.id, {
    status: outcome.status,
    decided_by: input.memberId,
    backup: outcome.backup ?? null,
    result: outcome.text,
  })
  return `${head}：${outcome.text}`
}

const STATUS_TEXT: Record<string, string> = {
  applied: '直しました',
  declined: '変更しない',
  stale: 'データが変わっていた',
  failed: '直せなかった',
}

async function claim(admin: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<boolean> {
  const { data } = await admin
    .from('dev_desk_check_items')
    .update({ ...patch, decided_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'open')
    .select('id')
  return (data ?? []).length > 0
}

/** 承認の履歴（reviewed_by）に残す、押した人の管理アプリのアカウント。窓口の名札と同じ名前の職員から引く */
async function reviewerUserId(admin: SupabaseClient, label: string | null): Promise<string | null> {
  if (!label) return null
  const { data } = await admin
    .from('staff_members')
    .select('user_id, name')
    .is('retired_at', null)
  const norm = (s: string) => s.replace(/[\s　]/g, '')
  const hit = ((data ?? []) as { user_id: string | null; name: string }[]).filter((s) => norm(s.name) === norm(label))
  return hit.length === 1 ? hit[0].user_id : null
}

const STALE = 'お知らせのあとにデータが変わっていたので、書き換えていません。アプリで確かめてください。'

async function apply(admin: SupabaseClient, action: CheckAction, userId: string | null): Promise<Outcome> {
  switch (action.type) {
    case 'mark_absent':
      return markAbsent(admin, action)
    case 'set_service_time':
      return setServiceTime(admin, action)
    case 'approve_contact':
    case 'confirm_absent_contact':
    case 'reapply_contact':
      if (!userId) return { status: 'failed', text: '押した方の管理アプリのアカウントがわからないので、直せませんでした。アプリで処理してください。' }
      return contactAction(admin, action, userId)
  }
}

async function readAttendance(admin: SupabaseClient, id: string) {
  const { data } = await admin.from('daily_attendance').select('*').eq('id', id).maybeSingle()
  return data as (Record<string, unknown> & { status: string; updated_at: string | null }) | null
}

/** 過ぎた日の「予定」のままを欠席にする（出席管理の欠席と同じ列を空にする・送迎の便には触らない） */
async function markAbsent(admin: SupabaseClient, action: Extract<CheckAction, { type: 'mark_absent' }>): Promise<Outcome> {
  const before = await readAttendance(admin, action.attendanceId)
  if (!before) return { status: 'stale', text: 'その日の記録がもうありません。アプリで確かめてください。' }
  if (before.status !== action.expected.status || before.updated_at !== action.expected.updated_at) {
    return { status: 'stale', text: STALE }
  }
  const patch: Record<string, unknown> = { status: 'absent' }
  for (const c of ABSENT_COLUMNS) patch[c] = c === 'daytime_support' ? false : null
  const { data, error } = await admin
    .from('daily_attendance')
    .update(patch)
    .eq('id', action.attendanceId)
    .eq('status', action.expected.status)
    .select('id')
  if (error) return { status: 'failed', text: `直せませんでした（${error.message}）。アプリで直してください。`, backup: before }
  if ((data ?? []).length === 0) return { status: 'stale', text: STALE }
  return { status: 'applied', text: '欠席にしました。', backup: before }
}

/** 出席の放デイの利用時間を、利用スケジュールの時間にする */
async function setServiceTime(
  admin: SupabaseClient,
  action: Extract<CheckAction, { type: 'set_service_time' }>
): Promise<Outcome> {
  const before = await readAttendance(admin, action.attendanceId)
  if (!before) return { status: 'stale', text: 'その日の記録がもうありません。アプリで確かめてください。' }
  if (before.status !== action.expected.status || before.updated_at !== action.expected.updated_at) {
    return { status: 'stale', text: STALE }
  }
  // 請求の手入力の時刻があると、そちらが請求に使われる（src/lib/billing/day-computation.ts）
  const { data: recs } = await admin
    .from('billing_daily_records')
    .select('billing_start_time, billing_end_time, billing_service_items!inner(trigger_field)')
    .eq('child_id', action.basicRecord.childId)
    .eq('unit_id', action.basicRecord.unitId)
    .eq('date', action.basicRecord.date)
    .eq('billing_service_items.trigger_field', 'basic')
  const manual = ((recs ?? []) as { billing_start_time: string | null; billing_end_time: string | null }[]).some(
    (r) => !!r.billing_start_time || !!r.billing_end_time
  )
  if (manual) return { status: 'stale', text: '請求の画面で時刻が手入力されているので、書き換えていません。請求の画面で確かめてください。' }

  const { data, error } = await admin
    .from('daily_attendance')
    .update({ service_start_time: action.start, service_end_time: action.end })
    .eq('id', action.attendanceId)
    .eq('status', action.expected.status)
    .select('id')
  if (error) return { status: 'failed', text: `直せませんでした（${error.message}）。アプリで直してください。`, backup: before }
  if ((data ?? []).length === 0) return { status: 'stale', text: STALE }
  return {
    status: 'applied',
    text: `放デイの利用時間を ${action.start.slice(0, 5)}〜${action.end.slice(0, 5)} にしました。`,
    backup: before,
  }
}

/** 保護者の連絡の承認・欠席の確認・反映のやり直し（パソコンの利用連絡の画面と同じ処理） */
async function contactAction(
  admin: SupabaseClient,
  action: Extract<CheckAction, { type: 'approve_contact' | 'confirm_absent_contact' | 'reapply_contact' }>,
  userId: string
): Promise<Outcome> {
  const { data: raw } = await admin
    .from('parent_attendance_contacts')
    .select(`${PARENT_CONTACT_COLUMNS}, reported_at, apply_error, is_new, approval_status`)
    .eq('id', action.contactId)
    .maybeSingle()
  const before = raw as (ParentContact & { reported_at?: string | null; apply_error?: string | null; is_new?: boolean; approval_status?: string }) | null
  if (!before) return { status: 'stale', text: 'その連絡がもうありません。アプリで確かめてください。' }
  // 保護者が出し直していたら中身が変わっているかもしれないので止める
  if ((before.reported_at ?? null) !== action.expected.reported_at) {
    return { status: 'stale', text: '保護者が連絡を出し直したので、書き換えていません。利用連絡の画面で確かめてください。' }
  }

  if (action.type === 'approve_contact') {
    const [item] = await loadQuickApprovals(admin, [action.contactId])
    if (!item || item.approvalStatus !== 'pending') return { status: 'stale', text: 'この連絡はもう処理されています。' }
    if (item.status !== 'attending') return { status: 'stale', text: STALE }
    if (item.quickBlocked) return { status: 'failed', text: `ボタンでは承認できませんでした（${item.quickBlocked}）。利用連絡の画面で処理してください。` }
    const result = await decideParentContact(admin, before, userId, 'approved', item.assignment, { onlyIfPending: true })
    if (result.error) return { status: 'failed', text: `承認できませんでした（${result.error}）。`, backup: before }
    if (result.alreadyDecided) return { status: 'stale', text: 'ほかの人が先に処理しました。' }
    return {
      status: 'applied',
      text: `承認しました（${item.assignmentText}）。` + (result.warning ? `ただし予定への反映でつまずきました：${result.warning}` : ''),
      backup: before,
    }
  }

  if (action.type === 'confirm_absent_contact') {
    if (before.status !== 'absent' || before.is_new !== true) return { status: 'stale', text: 'この連絡はもう処理されています。' }
    const { data: marked, error } = await admin
      .from('parent_attendance_contacts')
      .update({ is_new: false, reviewed_at: new Date().toISOString(), reviewed_by: userId })
      .eq('id', action.contactId)
      .eq('is_new', true)
      .select('id')
    if (error) return { status: 'failed', text: `処理できませんでした（${error.message}）。`, backup: before }
    if ((marked ?? []).length === 0) return { status: 'stale', text: 'ほかの人が先に処理しました。' }
    // 利用連絡の画面で「欠席として記録」を選んだときと同じ（予約・計画は残し、欠席時対応加算も算定できる）
    const result = await withParentChangeAck(before.child_id, before.date, () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      applyParentContact(admin as any, before, userId, undefined, 'absent')
    )
    return {
      status: 'applied',
      text: '欠席の連絡を確認して、欠席として記録しました。' + (result.error ? `ただし予定への反映でつまずきました：${result.error}` : ''),
      backup: before,
    }
  }

  // reapply_contact：承認ずみの利用の連絡を、承認したときの割り振りでもう一度反映する
  if (before.status !== 'attending' || before.approval_status !== 'approved') return { status: 'stale', text: STALE }
  if ((before.apply_error ?? null) !== action.expected.apply_error) return { status: 'stale', text: STALE }
  const result = await decideParentContact(admin, before, userId, 'approved')
  if (result.error) return { status: 'failed', text: `反映できませんでした（${result.error}）。`, backup: before }
  if (result.warning) return { status: 'failed', text: `もう一度反映しましたが、まだつまずいています：${result.warning}。利用状況・出席管理で直してください。`, backup: before }
  return { status: 'applied', text: 'もう一度反映しました。', backup: before }
}
