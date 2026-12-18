import { notFound } from 'next/navigation'
import { requireSessionUser } from '@/lib/auth'
import { createAdminClient } from '@/lib/support/bot'
import { DEV_DESK_VIEWER_USER_IDS, listViewerItems } from '@/lib/dev-desk/viewer'
import { DevDeskItemList, DevDeskTabs } from '@/components/dev-desk/item-view'

export const dynamic = 'force-dynamic'

/**
 * 開発窓口の件の一覧（依頼主の「test」アカウントだけ）。
 * 中身に個人情報が入ることがあるので、ほかのアカウントには「ない画面」として返す。
 * サイドバーには出さない。
 */
export default async function DevDeskListPage() {
  const user = await requireSessionUser()
  if (!DEV_DESK_VIEWER_USER_IDS.includes(user.id)) notFound()
  const items = await listViewerItems(createAdminClient())
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">開発窓口</h1>
        <p className="text-sm text-gray-500">開発窓口の公式 LINE で受け付けた件です。この画面は大石彰人さんだけが見られます。</p>
      </div>
      <DevDeskTabs current="items" itemsHref="/dev-desk" talksHref="/dev-desk/talk" />
      <DevDeskItemList items={items} hrefFor={(c) => `/dev-desk/${c}`} />
    </div>
  )
}
