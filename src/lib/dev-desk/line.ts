import crypto from 'crypto'

/**
 * 開発窓口（3人専用の公式 LINE）の LINE とのやり取り。
 *
 * 打刻などに使っているスタッフ用の公式 LINE（LINE_CHANNEL_*）とは別のチャネルなので、
 * 鍵も別の名前（LINE_DEV_DESK_CHANNEL_*）で持つ。
 */

const REPLY_API = 'https://api.line.me/v2/bot/message/reply'
const PUSH_API = 'https://api.line.me/v2/bot/message/push'
const PROFILE_API = 'https://api.line.me/v2/bot/profile'
const CONTENT_API = 'https://api-data.line.me/v2/bot/message'

/** LINE の1通の文字数の上限（5000字）。少し余裕を持って切る */
const MAX_TEXT_LENGTH = 4900

export function devDeskSecret(): string | null {
  return process.env.LINE_DEV_DESK_CHANNEL_SECRET || null
}

function devDeskToken(): string | null {
  return process.env.LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN || null
}

/**
 * LINE から届いたものかを署名で確かめる。
 * 長さが違うと timingSafeEqual が例外を出すので、先に長さを比べる。
 */
export function verifyLineSignature(body: string, signature: string, secret: string): boolean {
  if (!signature) return false
  const expected = Buffer.from(
    crypto.createHmac('sha256', secret).update(body).digest('base64')
  )
  const given = Buffer.from(signature)
  if (expected.length !== given.length) return false
  return crypto.timingSafeEqual(expected, given)
}

/** 長い文を LINE の1通に収まる長さに分ける（最大5通） */
export function splitForLine(text: string): string[] {
  const parts: string[] = []
  let rest = text.trim()
  while (rest.length > 0 && parts.length < 5) {
    if (rest.length <= MAX_TEXT_LENGTH) {
      parts.push(rest)
      break
    }
    // なるべく改行で切る
    let cut = rest.lastIndexOf('\n', MAX_TEXT_LENGTH)
    if (cut < MAX_TEXT_LENGTH / 2) cut = MAX_TEXT_LENGTH
    parts.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  return parts
}

/**
 * 送った文の LINE のメッセージ ID（複数に分けたときは空白でつなぐ）。
 * 相手が LINE の「リプライ」でこの文を引用すると、Webhook に同じ ID が届くので、どの文への返事かがわかる。
 */
export type SentIds = string | null

async function sentIds(res: Response): Promise<SentIds> {
  const json = (await res.json().catch(() => null)) as { sentMessages?: { id?: string }[] } | null
  const ids = (json?.sentMessages ?? []).map((m) => m.id).filter((id): id is string => !!id)
  return ids.length ? ids.join(' ') : null
}

/** 届いたメッセージに返事をする（返信は無料。プッシュの数に入らない）。送れなければ false */
export async function replyText(replyToken: string, text: string): Promise<SentIds | false> {
  const token = devDeskToken()
  if (!token) return false
  const res = await fetch(REPLY_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      replyToken,
      messages: splitForLine(text).map((t) => ({ type: 'text', text: t })),
    }),
  })
  if (!res.ok) {
    console.error('dev-desk: 返信に失敗', res.status, await res.text())
    return false
  }
  return sentIds(res)
}

/** こちらから送る（月の無料の数に入る。PC の Claude Code の答え・完了の報告に使う） */
export async function pushText(lineUserId: string, text: string): Promise<SentIds | false> {
  const token = devDeskToken()
  if (!token) return false
  const res = await fetch(PUSH_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      to: lineUserId,
      messages: splitForLine(text).map((t) => ({ type: 'text', text: t })),
    }),
  })
  if (!res.ok) {
    console.error('dev-desk: プッシュに失敗', res.status, await res.text())
    return false
  }
  return sentIds(res)
}

/** LINE のプロフィールの名前（登録のときに、だれかを見分ける手がかり） */
export async function getDisplayName(lineUserId: string): Promise<string | null> {
  const token = devDeskToken()
  if (!token) return null
  const res = await fetch(`${PROFILE_API}/${encodeURIComponent(lineUserId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) return null
  const profile = (await res.json()) as { displayName?: string }
  return profile.displayName ?? null
}

/** 送られた画像・ファイルの中身を取ってくる */
export async function getMessageContent(
  messageId: string
): Promise<{ data: ArrayBuffer; contentType: string } | null> {
  const token = devDeskToken()
  if (!token) return null
  const res = await fetch(`${CONTENT_API}/${encodeURIComponent(messageId)}/content`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) {
    console.error('dev-desk: 画像・ファイルの取得に失敗', res.status)
    return null
  }
  return {
    data: await res.arrayBuffer(),
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
  }
}
