import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireSessionUser } from '@/lib/auth'
import { createAdminClient } from '@/lib/support/bot'
import { DEV_DESK_VIEWER_USER_IDS, getViewerItem } from '@/lib/dev-desk/viewer'
import { DevDeskItemView } from '@/components/dev-desk/item-view'

export const dynamic = 'force-dynamic'

/** 開発窓口の1件の中身（依頼主の「test」アカウントだけ） */
export default async function DevDeskItemPage({ params }: { params: Promise<{ code: string }> }) {
  const user = await requireSessionUser()
  if (!DEV_DESK_VIEWER_USER_IDS.includes(user.id)) notFound()
  const { code } = await params
  const item = await getViewerItem(createAdminClient(), decodeURIComponent(code))
  if (!item) notFound()
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/dev-desk" className="text-sm text-blue-600 underline">
        一覧へ
      </Link>
      <DevDeskItemView item={item} />
    </div>
  )
}
