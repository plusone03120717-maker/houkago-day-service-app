import type { SupabaseClient } from '@supabase/supabase-js'
import { pushText } from './line'
import { parseItemCode } from './store'
import type { MemberRow } from './viewer'

/** 大石彰人さんが自分で書いた返事の頭に付ける（Bot の返事と見分けられるように） */
export const OWNER_REPLY_PREFIX = '【大石彰人】\n'

/**
 * 大石彰人さんの返事を、その人の LINE に送って残す。
 * 件を選んだときは、その件のやり取りにも付く（PC の Claude Code が desk show で読める）。
 * こちらから送る文なので、月の無料の数（200通）に入る。
 */
export async function sendOwnerReply(
  admin: SupabaseClient,
  input: { memberId: string; text: string; itemCode?: string | null }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const text = input.text.trim()
  if (!text) return { ok: false, error: '返事の文を書いてください' }
  if (text.length > 2000) return { ok: false, error: '返事は2000字までにしてください' }
  if (!/^[0-9a-f-]{36}$/i.test(input.memberId)) return { ok: false, error: '送る相手がわかりません' }

  const { data } = await admin
    .from('dev_desk_members')
    .select('id, label, line_display_name, line_user_id, status')
    .eq('id', input.memberId)
    .maybeSingle()
  const m = data as MemberRow | null
  if (!m) return { ok: false, error: '送る相手が見つかりません' }
  if (m.status !== 'active') return { ok: false, error: 'まだ登録していない人には送れません' }

  let itemId: string | null = null
  if (input.itemCode) {
    const no = parseItemCode(input.itemCode)
    const { data: item } = no === null
      ? { data: null }
      : await admin.from('dev_desk_items').select('id').eq('item_no', no).eq('member_id', m.id).maybeSingle()
    if (!item) return { ok: false, error: `${input.itemCode} はこの人の件ではありません` }
    itemId = (item as { id: string }).id
  }

  const full = OWNER_REPLY_PREFIX + text
  const sent = await pushText(m.line_user_id, full)
  if (sent === false) return { ok: false, error: 'LINE に送れませんでした' }
  const { error } = await admin.from('dev_desk_messages').insert({
    member_id: m.id,
    item_id: itemId,
    direction: 'out',
    kind: 'text',
    text: full,
    sender: 'owner',
    line_message_id: sent,
  })
  if (error) return { ok: false, error: `LINE には送りましたが、記録に失敗しました：${error.message}` }
  if (itemId) {
    await admin.from('dev_desk_items').update({ updated_at: new Date().toISOString() }).eq('id', itemId)
  }
  return { ok: true }
}
