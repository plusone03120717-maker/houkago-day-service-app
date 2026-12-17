/**
 * 開発窓口（3人専用の公式 LINE）の、パソコン側の道具の共通部分。
 * 依存パッケージを使わない（node_modules のない作業用コピーからも動かすため）。
 *
 * 値は DEV_DESK_ENV のファイル（既定は F: のアプリの .env.local）から読む：
 *   NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN
 */
import { readFileSync } from 'node:fs'

export const DEFAULT_ENV_FILE = 'F:/放課後デイサービス管理アプリ/.env.local'

/** 【放デイ】管理アプリの常設スレッド（Muse が見に来る所） */
export const HOUKAGO_THREAD_ID = 'mcp:launch:3c6295d3f06029d3d613881b7a31bcde35d62a2a299a16fe0eda6ed2a636eeb3'

/** 開発窓口の LIFF（依頼主だけが中身を見られる画面）。src/lib/dev-desk/viewer.ts と同じ */
export const DEV_DESK_LIFF_ID = '2010543259-pXsEAvkD'
export const liffUrl = (code) => `https://liff.line.me/${DEV_DESK_LIFF_ID}?code=${encodeURIComponent(code)}`

export const KIND_LABEL = {
  question: '使い方の質問',
  data_question: 'データの質問',
  data_change: 'データの変更',
  app_change: 'アプリの変更',
  other: 'その他',
}

export const STATUS_LABEL = {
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

export function loadEnv() {
  const file = process.env.DEV_DESK_ENV || DEFAULT_ENV_FILE
  const env = {}
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (!m) continue
    let v = m[2]
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    env[m[1]] = v
  }
  for (const k of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!env[k]) throw new Error(`${file} に ${k} がありません`)
  }
  return env
}

export const itemCode = (no) => `R-${String(no).padStart(3, '0')}`

export function parseItemCode(code) {
  const m = /^R-?(\d+)$/i.exec(String(code ?? '').trim())
  if (!m) throw new Error(`番号の形が違います: ${code}（例: R-004）`)
  return Number(m[1])
}

/** Supabase の REST（service role）。path は /rest/v1/ のあと */
export function db(env) {
  const base = `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/`
  const headers = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
  }
  async function call(method, path, body, extra = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...headers, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${text}`)
    return text ? JSON.parse(text) : null
  }
  return {
    get: (path) => call('GET', path),
    patch: (path, body) => call('PATCH', path, body, { Prefer: 'return=representation' }),
    post: (path, body) => call('POST', path, body, { Prefer: 'return=representation' }),
    storage: async (objectPath) => {
      const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/dev-desk/${objectPath}`, {
        headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
      })
      if (!res.ok) throw new Error(`添付を読めませんでした: ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    },
  }
}

const ITEM_COLUMNS =
  'id,item_no,kind,status,title,contains_personal_info,proposal,proposal_public,decided_at,decided_note,result,created_at,updated_at,member_id,dev_desk_members(label,line_display_name,line_user_id,is_approver)'

export async function getItem(api, code) {
  const no = parseItemCode(code)
  const rows = await api.get(`dev_desk_items?item_no=eq.${no}&select=${ITEM_COLUMNS}`)
  if (!rows?.length) throw new Error(`${itemCode(no)} は見つかりません`)
  return rows[0]
}

/** 状態を変える。from を渡すと、その状態のときだけ変える（ほかの処理と取り合わないため） */
export async function setItem(api, item, patch, from) {
  const cond = from ? `&status=in.(${[].concat(from).join(',')})` : ''
  const rows = await api.patch(`dev_desk_items?id=eq.${item.id}${cond}`, {
    ...patch,
    updated_at: new Date().toISOString(),
  })
  if (!rows?.length) {
    throw new Error(`${itemCode(item.item_no)} は今「${STATUS_LABEL[item.status] ?? item.status}」なので変えられません`)
  }
  return rows[0]
}

const MAX_TEXT = 4900

function splitForLine(text) {
  const parts = []
  let rest = text
  while (rest.length > MAX_TEXT && parts.length < 4) {
    let cut = rest.lastIndexOf('\n', MAX_TEXT)
    if (cut < MAX_TEXT / 2) cut = MAX_TEXT
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n/, '')
  }
  parts.push(rest.slice(0, MAX_TEXT))
  return parts
}

/** 開発窓口の LINE で、件を出した人に送る（push）。送った文は記録に残す */
export async function pushToRequester(env, api, item, text) {
  const token = env.LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN
  if (!token) throw new Error('LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN がありません（.env.local に入れてください）')
  const to = item.dev_desk_members?.line_user_id
  if (!to) throw new Error('送り先の LINE がわかりません')
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to, messages: splitForLine(text).map((t) => ({ type: 'text', text: t })) }),
  })
  if (!res.ok) throw new Error(`LINE に送れませんでした: ${res.status} ${await res.text()}`)
  await api.post('dev_desk_messages', {
    member_id: item.member_id,
    item_id: item.id,
    direction: 'out',
    kind: 'text',
    text,
    sender: 'claude_code',
  })
}
