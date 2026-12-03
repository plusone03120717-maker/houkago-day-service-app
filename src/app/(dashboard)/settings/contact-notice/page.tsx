import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { requireMoneyAccess } from '@/lib/require-admin'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ArrowLeft } from 'lucide-react'
import { getTodayJST } from '@/lib/utils'
import { isRetiredOn } from '@/lib/retired'
import {
  ContactNoticeRecipientsForm,
  type ContactNoticeStaff,
} from '@/components/settings/contact-notice-recipients-form'

/**
 * 保護者の利用連絡を、スタッフ LINE で受け取るスタッフを選ぶ（2026-12-03）。
 * 選んだスタッフには、保護者が利用・時間の変更を送るたびにスタッフ LINE でお知らせが届き、
 * スマホのまま中身を見て承認できる。選べるのはシステム管理者だけ。
 */
export default async function ContactNoticeSettingsPage() {
  await requireMoneyAccess()
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('staff_members')
    .select('id, name, line_user_id, receives_contact_notice, retired_at')
    .order('name')
  // データベースに欄（migration 193）がまだないとき
  if (error) {
    return (
      <div className="max-w-2xl space-y-3">
        <h1 className="text-2xl font-bold text-gray-900">利用連絡の LINE お知らせ</h1>
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          まだ使う準備ができていません（データベースの更新 193 が必要です）。システム管理者に知らせてください。
        </p>
      </div>
    )
  }

  const today = getTodayJST()
  const staff: ContactNoticeStaff[] = (
    (data ?? []) as Array<{ id: string; name: string; line_user_id: string | null; receives_contact_notice: boolean; retired_at: string | null }>
  )
    // 退職した人は選ばせない（チェックが付いたままの人は外せるよう残す）
    .filter((s) => !isRetiredOn(s.retired_at, today) || s.receives_contact_notice)
    .map((s) => ({
    id: s.id,
    name: s.name,
    hasLine: !!s.line_user_id,
    receives: s.receives_contact_notice,
  }))

  return (
    <div className="space-y-5 max-w-2xl">
      <div className="flex items-center gap-3">
        <Link href="/settings" className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">利用連絡の LINE お知らせ</h1>
          <p className="text-sm text-gray-500 mt-0.5">保護者の利用連絡をスタッフ LINE で受け取り、そこから承認できるスタッフを選びます</p>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">お知らせの内容</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-gray-600 space-y-1.5">
          <p>保護者が利用・時間の変更を送るたびに、選んだスタッフのスタッフ LINE にお知らせを送ります。</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>お知らせから開く画面で、いまの予定とご希望を見比べて「承認する」を押せます</li>
            <li>ここで選んだスタッフは、システム管理者でなくても、この画面から承認できます（パソコンの承認画面は今までどおりシステム管理者だけ）</li>
            <li>英会話・児発の子と、お休みの連絡は、パソコンの利用連絡の画面で処理します</li>
            <li>保護者には LINE を送りません。保護者は利用連絡の画面で「施設が承認しました」を確かめられます</li>
          </ul>
          <p>スタッフ LINE の無料の送信は月200通までです。受け取る人を増やすと、その分だけ通数が増えます。</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">受け取るスタッフ</CardTitle>
        </CardHeader>
        <CardContent>
          <ContactNoticeRecipientsForm initial={staff} />
        </CardContent>
      </Card>
    </div>
  )
}
