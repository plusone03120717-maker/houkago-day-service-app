import type { SupabaseClient } from '@supabase/supabase-js'
import type { DevDeskKind, HistoryLine, OpenItem } from './triage'

/**
 * 開発窓口の記録（dev_desk_*）の読み書き。サーバー（service role）からだけ呼ぶ。
 */

export type DevDeskMember = {
  id: string
  line_user_id: string
  line_display_name: string | null
  label: string | null
  status: 'pending' | 'active' | 'blocked'
  is_approver: boolean
}

type ItemRow = {
  id: string
  item_no: number
  kind: DevDeskKind
  status: string
  title: string
  updated_at: string
}

/** 新しいメッセージが来たら「受付」に戻す状態 */
const REOPEN_ON_NEW_MESSAGE = ['waiting_requester', 'proposed']

/** 終わっていない件として扱う状態 */
const CLOSED_STATUSES = ['done', 'cancelled', 'rejected']

/** 画像だけ先に送られたとき、何分以内の文・件にまとめるか */
export const ATTACH_WINDOW_MINUTES = 30

export function itemCode(itemNo: number): string {
  return `R-${String(itemNo).padStart(3, '0')}`
}

export function parseItemCode(code: string): number | null {
  const m = /^R-(\d+)$/i.exec(code.trim())
  return m ? Number(m[1]) : null
}

/** LINE の ID から窓口の人を探す。いなければ「未登録」で作る */
export async function findOrCreateMember(
  admin: SupabaseClient,
  lineUserId: string,
  displayName: () => Promise<string | null>
): Promise<DevDeskMember | null> {
  const { data: found } = await admin
    .from('dev_desk_members')
    .select('id, line_user_id, line_display_name, label, status, is_approver')
    .eq('line_user_id', lineUserId)
    .maybeSingle()
  if (found) return found as DevDeskMember

  const { data: created, error } = await admin
    .from('dev_desk_members')
    .insert({ line_user_id: lineUserId, line_display_name: await displayName() })
    .select('id, line_user_id, line_display_name, label, status, is_approver')
    .single()
  if (error) {
    // 同時に2通届いて、もう一方が先に作ったとき
    const { data: again } = await admin
      .from('dev_desk_members')
      .select('id, line_user_id, line_display_name, label, status, is_approver')
      .eq('line_user_id', lineUserId)
      .maybeSingle()
    return (again as DevDeskMember | null) ?? null
  }
  return created as DevDeskMember
}

export async function touchMember(admin: SupabaseClient, memberId: string) {
  await admin
    .from('dev_desk_members')
    .update({ last_message_at: new Date().toISOString() })
    .eq('id', memberId)
}

/** この人の、終わっていない件（新しい順・10件まで） */
export async function listOpenItems(admin: SupabaseClient, memberId: string): Promise<OpenItem[]> {
  const rows = await openItemRows(admin, memberId)
  return rows.map((r) => ({ code: itemCode(r.item_no), kind: r.kind, status: r.status, title: r.title }))
}

async function openItemRows(admin: SupabaseClient, memberId: string): Promise<ItemRow[]> {
  const { data } = await admin
    .from('dev_desk_items')
    .select('id, item_no, kind, status, title, updated_at')
    .eq('member_id', memberId)
    .not('status', 'in', `(${CLOSED_STATUSES.join(',')})`)
    .order('updated_at', { ascending: false })
    .limit(10)
  return (data ?? []) as ItemRow[]
}

/** 画像の付け先：この人の、直近 ATTACH_WINDOW_MINUTES 分以内に動いた終わっていない件 */
export async function recentOpenItem(
  admin: SupabaseClient,
  memberId: string
): Promise<{ id: string; code: string } | null> {
  const rows = await openItemRows(admin, memberId)
  const since = Date.now() - ATTACH_WINDOW_MINUTES * 60 * 1000
  const hit = rows.find((r) => new Date(r.updated_at).getTime() >= since)
  return hit ? { id: hit.id, code: itemCode(hit.item_no) } : null
}

/** 直近のやり取り（古い順）。仕分けの手がかりとして Claude に渡す */
export async function recentHistory(
  admin: SupabaseClient,
  memberId: string,
  excludeMessageId: string
): Promise<HistoryLine[]> {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { data } = await admin
    .from('dev_desk_messages')
    .select('id, direction, kind, text')
    .eq('member_id', memberId)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(11)
  return ((data ?? []) as { id: string; direction: 'in' | 'out'; kind: string; text: string | null }[])
    .filter((m) => m.id !== excludeMessageId)
    .slice(0, 10)
    .reverse()
    .map((m) => ({
      direction: m.direction,
      text: m.kind === 'text' ? (m.text ?? '') : `（${m.kind === 'image' ? '画像' : 'ファイル'}）`,
    }))
}

/**
 * 届いたものを残す。同じ LINE のメッセージ ID がもう入っていれば null
 * （LINE が同じものを送り直してきたとき、2回受け付けないため）。
 */
export async function saveIncoming(
  admin: SupabaseClient,
  row: {
    member_id: string
    kind: 'text' | 'image' | 'file' | 'other'
    text?: string | null
    storage_path?: string | null
    line_message_id: string
    /** LINE の「リプライ」で引用した文（こちらの記録にあるもの） */
    quoted_message_id?: string | null
  }
): Promise<string | null> {
  const { data, error } = await admin
    .from('dev_desk_messages')
    .insert({ ...row, direction: 'in' })
    .select('id')
    .single()
  if (error) {
    if (error.code === '23505') return null
    throw error
  }
  return (data as { id: string }).id
}

export async function saveOutgoing(
  admin: SupabaseClient,
  row: {
    member_id: string
    item_id?: string | null
    text: string
    sender: 'bot' | 'claude_code'
    /** LINE が返した送った文の ID（リプライで引用されたとき、どの文かを探すため） */
    line_message_id?: string | null
  }
) {
  await admin.from('dev_desk_messages').insert({ ...row, direction: 'out', kind: 'text' })
}

export async function createItem(
  admin: SupabaseClient,
  row: { member_id: string; kind: DevDeskKind; title: string; contains_personal_info: boolean }
): Promise<{ id: string; code: string }> {
  const { data, error } = await admin
    .from('dev_desk_items')
    .insert(row)
    .select('id, item_no')
    .single()
  if (error) throw error
  const item = data as { id: string; item_no: number }
  return { id: item.id, code: itemCode(item.item_no) }
}

/**
 * 件に新しい動きがあったことを記録する。
 * 聞き返しへの返事を待っていた件・承認待ちの提案に付け足しがあった件は「受付」に戻し、
 * PC の Claude Code がもう一度拾うようにする（提案は付け足しを入れて作り直す）。
 */
export async function bumpItem(
  admin: SupabaseClient,
  itemId: string,
  opts: { containsPersonalInfo?: boolean } = {}
) {
  const { data } = await admin
    .from('dev_desk_items')
    .select('status, contains_personal_info')
    .eq('id', itemId)
    .maybeSingle()
  const current = data as { status: string; contains_personal_info: boolean } | null
  if (!current) return
  await admin
    .from('dev_desk_items')
    .update({
      updated_at: new Date().toISOString(),
      ...(REOPEN_ON_NEW_MESSAGE.includes(current.status) ? { status: 'received' } : {}),
      ...(opts.containsPersonalInfo && !current.contains_personal_info
        ? { contains_personal_info: true }
        : {}),
    })
    .eq('id', itemId)
}

export async function linkMessages(admin: SupabaseClient, messageIds: string[], itemId: string) {
  if (messageIds.length === 0) return
  await admin.from('dev_desk_messages').update({ item_id: itemId }).in('id', messageIds)
}

/** まだどの件にも付いていない、直近の画像・ファイル（文より先に送られたもの） */
export async function unassignedAttachments(
  admin: SupabaseClient,
  memberId: string
): Promise<string[]> {
  const since = new Date(Date.now() - ATTACH_WINDOW_MINUTES * 60 * 1000).toISOString()
  const { data } = await admin
    .from('dev_desk_messages')
    .select('id')
    .eq('member_id', memberId)
    .eq('direction', 'in')
    .in('kind', ['image', 'file'])
    .is('item_id', null)
    .gte('created_at', since)
  return ((data ?? []) as { id: string }[]).map((m) => m.id)
}

export type QuotedMessage = {
  id: string
  direction: 'in' | 'out'
  kind: string
  text: string | null
  itemCode: string | null
  itemStatus: string | null
}

/**
 * LINE の「リプライ」で引用された文を、この人のやり取りの記録から探す。
 * こちらが送った文は、送ったときに LINE が返した ID を line_message_id に（複数なら空白でつないで）残している。
 * 記録より前の文（ID を残していなかった頃の文）は見つからない。
 */
export async function findQuotedMessage(
  admin: SupabaseClient,
  memberId: string,
  quotedLineId: string | undefined
): Promise<QuotedMessage | null> {
  if (!quotedLineId || !/^\d{1,40}$/.test(quotedLineId)) return null
  const { data } = await admin
    .from('dev_desk_messages')
    .select('id, direction, kind, text, line_message_id, dev_desk_items(item_no, status)')
    .eq('member_id', memberId)
    .or(`line_message_id.eq.${quotedLineId},line_message_id.like.*${quotedLineId}*`)
    .order('created_at', { ascending: false })
    .limit(5)
  const rows = (data ?? []) as unknown as {
    id: string
    direction: 'in' | 'out'
    kind: string
    text: string | null
    line_message_id: string | null
    dev_desk_items: { item_no: number; status: string } | null
  }[]
  const row = rows.find((r) => (r.line_message_id ?? '').split(' ').includes(quotedLineId))
  if (!row) return null
  return {
    id: row.id,
    direction: row.direction,
    kind: row.kind,
    text: row.text,
    itemCode: row.dev_desk_items ? itemCode(row.dev_desk_items.item_no) : null,
    itemStatus: row.dev_desk_items?.status ?? null,
  }
}
