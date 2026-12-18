import { notFound } from 'next/navigation'
import { requireSessionUser } from '@/lib/auth'
import { createAdminClient } from '@/lib/support/bot'
import { DEV_DESK_VIEWER_USER_IDS, listConversations } from '@/lib/dev-desk/viewer'
import { ConversationList, DevDeskTabs } from '@/components/dev-desk/item-view'

export const dynamic = 'force-dynamic'

/** 開発窓口のやり取りの一覧（人ごと・依頼主の「test」アカウントだけ） */
export default async function DevDeskTalksPage() {
  const user = await requireSessionUser()
  if (!DEV_DESK_VIEWER_USER_IDS.includes(user.id)) notFound()
  const talks = await listConversations(createAdminClient())
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">開発窓口</h1>
        <p className="text-sm text-gray-500">
          開発窓口の公式 LINE とのやり取りを、人ごとに全部並べます。Bot がその場で答えたものも入ります。この画面は大石彰人さんだけが見られます。
        </p>
      </div>
      <DevDeskTabs current="talks" itemsHref="/dev-desk" talksHref="/dev-desk/talk" />
      <ConversationList items={talks} hrefFor={(id) => `/dev-desk/talk/${id}`} />
    </div>
  )
}
