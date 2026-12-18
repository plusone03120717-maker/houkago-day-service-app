import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireSessionUser } from '@/lib/auth'
import { createAdminClient } from '@/lib/support/bot'
import { DEV_DESK_VIEWER_USER_IDS, MEMBER_STATUS_LABEL, getConversation } from '@/lib/dev-desk/viewer'
import { MessageList } from '@/components/dev-desk/item-view'
import { DevDeskReplyForm } from '@/components/dev-desk/reply-form'

export const dynamic = 'force-dynamic'

/** 開発窓口の、1人とのやり取り（依頼主の「test」アカウントだけ）。下の欄から自分で返事を送れる */
export default async function DevDeskTalkPage({ params }: { params: Promise<{ memberId: string }> }) {
  const user = await requireSessionUser()
  if (!DEV_DESK_VIEWER_USER_IDS.includes(user.id)) notFound()
  const { memberId } = await params
  const c = await getConversation(createAdminClient(), memberId)
  if (!c) notFound()
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/dev-desk/talk" className="text-sm text-blue-600 underline">
        やり取りの一覧へ
      </Link>
      <h1 className="text-lg font-bold text-gray-900">
        {c.name}さんとのやり取り
        {c.status !== 'active' && (
          <span className="ml-2 text-sm font-normal text-gray-500">（{MEMBER_STATUS_LABEL[c.status] ?? c.status}）</span>
        )}
      </h1>
      <section className="rounded-lg border bg-white p-4">
        <MessageList messages={c.messages} requester={c.name} hrefForItem={(code) => `/dev-desk/${code}`} />
      </section>
      {c.status === 'active' && <DevDeskReplyForm memberId={c.memberId} name={c.name} openItems={c.openItems} />}
    </div>
  )
}
