import type { SupabaseClient } from '@supabase/supabase-js'
import { itemCode, parseItemCode } from './store'

/**
 * 開発窓口の件の中身（提案・やり取り）を見る画面のための読み出し。
 *
 * 中身には子どもや職員の名前が入ることがあるので、見られるのは依頼主だけ（2026-12-17 依頼主の決まり）。
 * - 管理アプリ：依頼主の「test」アカウント（DEV_DESK_VIEWER_USER_IDS）だけ。役職 admin では絞らない
 *   （admin はほかの職員にもいるため）
 * - LINE（LIFF）：開発窓口で承認役（is_approver）になっている LINE だけ
 *
 * 件の中身のほかに、人ごとのやり取り（Bot がその場で答えた質問など、件にならなかったものも含む）を
 * 見る画面と、そこから大石彰人さんが自分で返事を送る欄もある（2026-12-18 依頼主
 * 「Bot で対応しきれない事情があったときのために、やり取りを私も見られるように」）。
 */

/** 管理アプリで中身を見られるアカウント（users.id）。依頼主の「test」 */
export const DEV_DESK_VIEWER_USER_IDS = ['40b57a2a-ddf8-4a20-a9da-721ae10a9bfe']

/**
 * 開発窓口の LIFF アプリ（LINE ログインのチャネル「放課後等デイサービス連絡」の中）。
 * 開発窓口の公式 LINE と同じプロバイダーなので、LINE の ID が同じになる。
 * 公開してよい値なので、組み立ての環境変数にせずここに書く。
 */
export const DEV_DESK_LIFF_ID = '2010543259-pXsEAvkD'
export const DEV_DESK_LIFF_CHANNEL_ID = DEV_DESK_LIFF_ID.split('-')[0]

export function devDeskLiffUrl(code?: string): string {
  return `https://liff.line.me/${DEV_DESK_LIFF_ID}${code ? `?code=${encodeURIComponent(code)}` : ''}`
}

export type ViewerItem = {
  code: string
  kind: string
  status: string
  title: string
  containsPersonalInfo: boolean
  requester: string
  proposal: string | null
  proposalPublic: string | null
  decidedNote: string | null
  result: string | null
  createdAt: string
  updatedAt: string
  messages: ViewerMessage[]
}

/** やり取りの1通。画像・ファイルは、1時間だけ開ける URL を付ける */
export type ViewerMessage = {
  direction: 'in' | 'out'
  kind: string
  text: string | null
  /** out のとき：bot = Bot／claude_code = パソコンの Claude／owner = 大石彰人さん */
  sender: string | null
  createdAt: string
  /** どの件のやり取りか（件にならなかったものは null） */
  itemCode: string | null
  fileUrl: string | null
  /** LINE のリプライで引用した文（の短い抜き出し）。引用していなければ null */
  quoted: string | null
}

/** やり取りの画面の一覧の1行（窓口に友だち追加した人ごと） */
export type ConversationListItem = {
  memberId: string
  name: string
  status: string
  lastAt: string | null
  lastText: string | null
}

export type Conversation = {
  memberId: string
  name: string
  status: string
  messages: ViewerMessage[]
  /** 返事を件に付けるときの選択肢（その人の、終わっていない件） */
  openItems: { code: string; title: string }[]
}

export type ViewerListItem = Pick<ViewerItem, 'code' | 'kind' | 'status' | 'title' | 'requester' | 'updatedAt'>

type ItemRow = {
  id: string
  item_no: number
  kind: string
  status: string
  title: string
  contains_personal_info: boolean
  proposal: string | null
  proposal_public: string | null
  decided_note: string | null
  result: string | null
  created_at: string
  updated_at: string
  dev_desk_members: { label: string | null; line_display_name: string | null } | null
}

function requesterName(m: ItemRow['dev_desk_members']): string {
  return m?.label || m?.line_display_name || '（不明）'
}

/** 件の一覧（新しく動いた順・50件まで） */
export async function listViewerItems(admin: SupabaseClient): Promise<ViewerListItem[]> {
  const { data } = await admin
    .from('dev_desk_items')
    .select('item_no, kind, status, title, updated_at, dev_desk_members(label, line_display_name)')
    .order('updated_at', { ascending: false })
    .limit(50)
  return ((data ?? []) as unknown as (ItemRow)[]).map((r) => ({
    code: itemCode(r.item_no),
    kind: r.kind,
    status: r.status,
    title: r.title,
    requester: requesterName(r.dev_desk_members),
    updatedAt: r.updated_at,
  }))
}

/** 1件の中身。番号の形が違う・ない件なら null */
export async function getViewerItem(admin: SupabaseClient, code: string): Promise<ViewerItem | null> {
  const no = parseItemCode(code)
  if (no === null) return null
  const { data } = await admin
    .from('dev_desk_items')
    .select('id, item_no, kind, status, title, contains_personal_info, proposal, proposal_public, decided_note, result, created_at, updated_at, dev_desk_members(label, line_display_name)')
    .eq('item_no', no)
    .maybeSingle()
  const row = data as unknown as ItemRow | null
  if (!row) return null
  const { data: msgs } = await admin
    .from('dev_desk_messages')
    .select(MESSAGE_COLUMNS)
    .eq('item_id', row.id)
    .order('created_at', { ascending: true })
    .limit(200)
  return {
    code: itemCode(row.item_no),
    kind: row.kind,
    status: row.status,
    title: row.title,
    containsPersonalInfo: row.contains_personal_info,
    requester: requesterName(row.dev_desk_members),
    proposal: row.proposal,
    proposalPublic: row.proposal_public,
    decidedNote: row.decided_note,
    result: row.result,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messages: await toViewerMessages(admin, (msgs ?? []) as unknown as MessageRow[]),
  }
}

const MESSAGE_COLUMNS =
  'direction, kind, text, sender, storage_path, created_at, dev_desk_items(item_no), quoted:quoted_message_id(kind, text)'

type MessageRow = {
  direction: 'in' | 'out'
  kind: string
  text: string | null
  sender: string | null
  storage_path: string | null
  created_at: string
  dev_desk_items: { item_no: number } | null
  quoted: { kind: string; text: string | null } | null
}

function quotedSnippet(q: MessageRow['quoted']): string | null {
  if (!q) return null
  if (q.kind !== 'text') return q.kind === 'image' ? '（画像）' : '（ファイル）'
  const t = (q.text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > 60 ? `${t.slice(0, 60)}…` : t
}

/** 画像・ファイルの URL は1時間だけ開ける（バケットは非公開のまま） */
async function toViewerMessages(admin: SupabaseClient, rows: MessageRow[]): Promise<ViewerMessage[]> {
  const paths = rows.map((r) => r.storage_path).filter((p): p is string => !!p)
  const urls = new Map<string, string>()
  if (paths.length > 0) {
    const { data } = await admin.storage.from('dev-desk').createSignedUrls(paths, 60 * 60)
    for (const d of data ?? []) if (d.path && d.signedUrl) urls.set(d.path, d.signedUrl)
  }
  return rows.map((m) => ({
    direction: m.direction,
    kind: m.kind,
    text: m.text,
    sender: m.sender,
    createdAt: m.created_at,
    itemCode: m.dev_desk_items ? itemCode(m.dev_desk_items.item_no) : null,
    fileUrl: m.storage_path ? (urls.get(m.storage_path) ?? null) : null,
    quoted: quotedSnippet(m.quoted),
  }))
}

export type MemberRow = {
  id: string
  label: string | null
  line_display_name: string | null
  line_user_id: string
  status: string
}

/** やり取りの一覧（窓口に友だち追加した人ごと。最後に動いた順） */
export async function listConversations(admin: SupabaseClient): Promise<ConversationListItem[]> {
  const { data } = await admin
    .from('dev_desk_members')
    .select('id, label, line_display_name, line_user_id, status')
    .neq('status', 'blocked')
  const members = (data ?? []) as MemberRow[]
  const rows = await Promise.all(
    members.map(async (m) => {
      const { data: last } = await admin
        .from('dev_desk_messages')
        .select('kind, text, created_at')
        .eq('member_id', m.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      const l = last as { kind: string; text: string | null; created_at: string } | null
      return {
        memberId: m.id,
        name: m.label || m.line_display_name || '（名前なし）',
        status: m.status,
        lastAt: l?.created_at ?? null,
        lastText: l ? (l.kind === 'text' ? l.text : l.kind === 'image' ? '（画像）' : '（ファイル）') : null,
      }
    })
  )
  return rows.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''))
}

/** 1人とのやり取り（新しい方から300通を、古い順に並べる）。いない人なら null */
export async function getConversation(admin: SupabaseClient, memberId: string): Promise<Conversation | null> {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return null
  const { data } = await admin
    .from('dev_desk_members')
    .select('id, label, line_display_name, line_user_id, status')
    .eq('id', memberId)
    .maybeSingle()
  const m = data as MemberRow | null
  if (!m) return null
  const [{ data: msgs }, { data: items }] = await Promise.all([
    admin
      .from('dev_desk_messages')
      .select(MESSAGE_COLUMNS)
      .eq('member_id', m.id)
      .order('created_at', { ascending: false })
      .limit(300),
    admin
      .from('dev_desk_items')
      .select('item_no, title')
      .eq('member_id', m.id)
      .not('status', 'in', '(done,cancelled,rejected)')
      .order('updated_at', { ascending: false })
      .limit(20),
  ])
  return {
    memberId: m.id,
    name: m.label || m.line_display_name || '（名前なし）',
    status: m.status,
    messages: await toViewerMessages(admin, ((msgs ?? []) as unknown as MessageRow[]).reverse()),
    openItems: ((items ?? []) as { item_no: number; title: string }[]).map((i) => ({
      code: itemCode(i.item_no),
      title: i.title,
    })),
  }
}

/** LINE の ID が、開発窓口の承認役（依頼主）か */
export async function isDevDeskApprover(admin: SupabaseClient, lineUserId: string): Promise<boolean> {
  const { data } = await admin
    .from('dev_desk_members')
    .select('id')
    .eq('line_user_id', lineUserId)
    .eq('status', 'active')
    .eq('is_approver', true)
    .maybeSingle()
  return !!data
}

export const KIND_LABEL: Record<string, string> = {
  question: '使い方の質問',
  data_question: 'データの質問',
  data_change: 'データの変更',
  app_change: 'アプリの変更',
  other: 'その他',
}

/** だれが書いたか（out のとき） */
export function senderLabel(sender: string | null): string {
  return sender === 'claude_code' ? 'パソコンの Claude' : sender === 'owner' ? '大石彰人' : sender === 'check' ? '毎朝の点検' : 'Bot'
}

export const MEMBER_STATUS_LABEL: Record<string, string> = {
  pending: '未登録',
  active: '登録ずみ',
  blocked: '止めた',
}

export const STATUS_LABEL: Record<string, string> = {
  received: '受付',
  investigating: '調べ中',
  waiting_requester: '返事待ち',
  proposed: '承認待ち',
  approved: '承認ずみ',
  rejected: '見送り',
  in_progress: '作っている',
  done: '済み',
  cancelled: '取り消し',
}
