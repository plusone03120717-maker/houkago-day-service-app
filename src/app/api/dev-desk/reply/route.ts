import { NextRequest, NextResponse } from 'next/server'
import { getSessionUserId } from '@/lib/auth'
import { createAdminClient } from '@/lib/support/bot'
import { verifyLineAccessToken, verifyLineAccessTokenChannel } from '@/lib/line/verify-id-token'
import { DEV_DESK_LIFF_CHANNEL_ID, DEV_DESK_VIEWER_USER_IDS, isDevDeskApprover } from '@/lib/dev-desk/viewer'
import { sendOwnerReply } from '@/lib/dev-desk/reply'

/**
 * 大石彰人さんが、やり取りの画面から開発窓口の LINE で返事を送る。
 * 送れるのは、見る画面と同じ人だけ：
 * - LIFF：開発窓口の LIFF のアクセストークンで、承認役（依頼主）の LINE
 * - 管理アプリ：ログインしている「test」アカウント
 * ほかのサイトから Cookie つきで送らせないよう、JSON で送られたものだけを受ける。
 */
export async function POST(req: NextRequest) {
  if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) {
    return NextResponse.json({ error: '送り方が違います' }, { status: 415 })
  }

  const admin = createAdminClient()
  const auth = req.headers.get('authorization') ?? ''
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7)
    let lineUserId: string
    try {
      await verifyLineAccessTokenChannel(token, DEV_DESK_LIFF_CHANNEL_ID)
      lineUserId = await verifyLineAccessToken(token)
    } catch {
      return NextResponse.json({ error: 'LINE のログインを確かめられませんでした' }, { status: 401 })
    }
    if (!(await isDevDeskApprover(admin, lineUserId))) {
      return NextResponse.json({ error: '返事を送れるのは大石彰人さんだけです' }, { status: 403 })
    }
  } else {
    const userId = await getSessionUserId()
    if (!userId) return NextResponse.json({ error: 'ログインしてください' }, { status: 401 })
    if (!DEV_DESK_VIEWER_USER_IDS.includes(userId)) {
      return NextResponse.json({ error: '返事を送れるのは大石彰人さんだけです' }, { status: 403 })
    }
  }

  const body = (await req.json().catch(() => null)) as { memberId?: unknown; text?: unknown; itemCode?: unknown } | null
  if (!body || typeof body.memberId !== 'string' || typeof body.text !== 'string') {
    return NextResponse.json({ error: '送る相手と文を入れてください' }, { status: 400 })
  }
  const result = await sendOwnerReply(admin, {
    memberId: body.memberId,
    text: body.text,
    itemCode: typeof body.itemCode === 'string' && body.itemCode ? body.itemCode : null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
  return NextResponse.json({ ok: true })
}
