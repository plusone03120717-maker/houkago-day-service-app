export async function verifyLineIdToken(idToken: string, channelId?: string): Promise<string> {
  const effectiveChannelId = channelId ?? process.env.LINE_CHANNEL_ID
  if (!effectiveChannelId) throw new Error('LINE_CHANNEL_ID が設定されていません')

  const params = new URLSearchParams({ id_token: idToken, client_id: effectiveChannelId })
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`LINE token verification failed: ${text}`)
  }

  const json = await res.json() as { sub?: string; error?: string }
  if (!json.sub) throw new Error('LINE token に sub が含まれていません')

  return json.sub
}

// アクセストークンをLINE Profile APIで検証し、lineUserIdを返す。
// openid スコープ不要で profile スコープのみで動作する。
export async function verifyLineAccessToken(accessToken: string): Promise<string> {
  const res = await fetch('https://api.line.me/v2/profile', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`LINE access token verification failed: ${text}`)
  }

  const json = await res.json() as { userId?: string }
  if (!json.userId) throw new Error('LINE profile に userId が含まれていません')

  return json.userId
}

/**
 * アクセストークンが、指定した LINE ログインのチャネル（LIFF アプリのチャネル）で発行されたものかを確かめる。
 * 書き込みの API で、ほかのチャネルのトークンを使い回されないようにする（2026-12-09）。
 */
export async function verifyLineAccessTokenChannel(accessToken: string, channelId: string): Promise<void> {
  const res = await fetch(`https://api.line.me/oauth2/v2.1/verify?access_token=${encodeURIComponent(accessToken)}`)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`LINE access token verification failed: ${text}`)
  }
  const json = await res.json() as { client_id?: string; expires_in?: number }
  if (json.client_id !== channelId) throw new Error('LINE access token のチャネルが違います')
  if (typeof json.expires_in === 'number' && json.expires_in <= 0) throw new Error('LINE access token の期限が切れています')
}

/** スタッフ用 LIFF のチャネル ID。LIFF ID は「チャネル ID-英数字」の形なので、その前半を使う */
export function staffLiffChannelId(): string | null {
  const explicit = process.env.LIFF_STAFF_CHANNEL_ID
  if (explicit) return explicit
  const liffId = process.env.NEXT_PUBLIC_LIFF_STAFF_ID
  const head = liffId?.split('-')[0]
  return head && /^\d+$/.test(head) ? head : null
}
