import type { SupabaseClient } from '@supabase/supabase-js'
import { itemCode, parseItemCode } from './store'

/**
 * 開発窓口の件の中身（提案・やり取り）を見る画面のための読み出し。
 *
 * 中身には子どもや職員の名前が入ることがあるので、見られるのは依頼主だけ（2026-12-17 依頼主の決まり）。
 * - 管理アプリ：依頼主の「test」アカウント（DEV_DESK_VIEWER_USER_IDS）だけ。役職 admin では絞らない
 *   （admin はほかの職員にもいるため）
 * - LINE（LIFF）：開発窓口で承認役（is_approver）になっている LINE だけ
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
  messages: { direction: 'in' | 'out'; kind: string; text: string | null; sender: string | null; createdAt: string }[]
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
    .select('direction, kind, text, sender, created_at')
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
    messages: ((msgs ?? []) as { direction: 'in' | 'out'; kind: string; text: string | null; sender: string | null; created_at: string }[]).map((m) => ({
      direction: m.direction,
      kind: m.kind,
      text: m.text,
      sender: m.sender,
      createdAt: m.created_at,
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
