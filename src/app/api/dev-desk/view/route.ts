import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/support/bot'
import { verifyLineAccessToken, verifyLineAccessTokenChannel } from '@/lib/line/verify-id-token'
import {
  DEV_DESK_LIFF_CHANNEL_ID,
  getConversation,
  getViewerItem,
  isDevDeskApprover,
  listConversations,
  listViewerItems,
} from '@/lib/dev-desk/viewer'

/**
 * 開発窓口の LIFF 画面から、件の中身・やり取りを読む。
 * - ?code=R-004 … その件／?talk=list … やり取りの一覧（人ごと）／?talk=<人の id> … その人とのやり取り／なし … 件の一覧
 * 見られるのは、開発窓口の承認役（依頼主）の LINE だけ。
 * LIFF のアクセストークンが開発窓口の LIFF のチャネルで発行されたものかも確かめる
 * （ほかのチャネルのトークンを使い回されないため）。
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!token) return NextResponse.json({ error: 'ログインしてください' }, { status: 401 })

  let lineUserId: string
  try {
    await verifyLineAccessTokenChannel(token, DEV_DESK_LIFF_CHANNEL_ID)
    lineUserId = await verifyLineAccessToken(token)
  } catch {
    return NextResponse.json({ error: 'LINE のログインを確かめられませんでした' }, { status: 401 })
  }

  const admin = createAdminClient()
  if (!(await isDevDeskApprover(admin, lineUserId))) {
    return NextResponse.json({ error: 'この画面は大石彰人さんだけが見られます' }, { status: 403 })
  }

  const noStore = { headers: { 'Cache-Control': 'no-store' } }
  const talk = req.nextUrl.searchParams.get('talk')
  if (talk === 'list') return NextResponse.json({ talks: await listConversations(admin) }, noStore)
  if (talk) {
    const conversation = await getConversation(admin, talk)
    if (!conversation) return NextResponse.json({ error: 'この人とのやり取りは見つかりませんでした' }, { status: 404 })
    return NextResponse.json({ conversation }, noStore)
  }

  const code = req.nextUrl.searchParams.get('code')
  if (code) {
    const item = await getViewerItem(admin, code)
    if (!item) return NextResponse.json({ error: `${code} は見つかりませんでした` }, { status: 404 })
    return NextResponse.json({ item }, { headers: { 'Cache-Control': 'no-store' } })
  }
  return NextResponse.json({ items: await listViewerItems(admin) }, { headers: { 'Cache-Control': 'no-store' } })
}
