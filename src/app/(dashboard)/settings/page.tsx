import Link from 'next/link'
import { Card, CardContent } from '@/components/ui/card'
import { Building2, Users, Bell, PlusCircle, ClipboardCheck, CalendarDays, Car, BookOpen, Hash, Clock, Smartphone, Calculator, Send, Printer } from 'lucide-react'
import { requireAdmin, getStaffAccess } from '@/lib/require-admin'

// money: お金まわり（請求）の設定。システム管理者にだけ出す（施設長には出さない）
const sections: Array<{ href: string; icon: typeof Building2; label: string; description: string; money?: boolean }> = [
  {
    href: '/settings/facilities',
    icon: Building2,
    label: '施設・ユニット管理',
    description: '施設情報、ユニット設定、定員管理',
  },
  {
    href: '/settings/staff',
    icon: Users,
    label: 'スタッフ管理',
    description: 'スタッフ招待、役割設定、勤務情報',
  },
  {
    href: '/settings/facility-additions',
    money: true,
    icon: Calculator,
    label: '事業所の加算・減算設定',
    description: '体制届の区分（加配加算・処遇改善加算・各種減算）を登録。再集計で全児童の明細に自動反映',
  },
  {
    href: '/settings/additions',
    money: true,
    icon: PlusCircle,
    label: '処遇改善加算の要件メモ',
    description: '加算区分と算定率の控え（請求の計算には使いません）',
  },
  {
    href: '/settings/billing-notice',
    money: true,
    icon: Send,
    label: '国保連請求の月初お知らせ',
    description: '毎月1日の朝に前月分を集計し、要確認を LINE で受け取る請求担当を選ぶ',
  },
  {
    href: '/settings/contact-notice',
    money: true,
    icon: Send,
    label: '利用連絡の LINE お知らせ',
    description: '保護者の利用連絡をスタッフ LINE で受け取り、そこから承認できるスタッフを選ぶ',
  },
  {
    href: '/settings/partner-offices',
    money: true,
    icon: Printer,
    label: '他事業所の FAX 番号',
    description: '上限管理の一覧表・結果票を jFax で送るときの宛先（事業所番号・FAX 番号・別名）',
  },
  {
    href: '/settings/service-codes',
    money: true,
    icon: Hash,
    label: '国保連サービスコード・単位数設定',
    description: 'サービス項目ごとの6桁コードと単位数（請求の自動計算に必須）',
  },
  {
    href: '/settings/daytime-rates',
    money: true,
    icon: Clock,
    label: '日中一時支援の単位数・送迎加算',
    description: '利用時間区分×児区分の単位数と送迎加算額（利用者負担額の計算に使用）',
  },
  {
    href: '/settings/addition-requirements',
    icon: ClipboardCheck,
    label: '加算要件チェック',
    description: '人員配置基準・加算算定要件の充足状況確認',
  },
  {
    href: '/settings/calendar',
    icon: CalendarDays,
    label: '施設カレンダー管理',
    description: '休業日・行事・研修日の登録・保護者予約の停止',
  },
  {
    href: '/settings/parent-portal',
    icon: Smartphone,
    label: '保護者ポータル設定',
    description: '利用予定の申込締切（翌月分は前月◯日まで）の設定',
  },
  {
    href: '/settings/notifications',
    icon: Bell,
    label: '通知設定',
    description: '保護者への通知タイミング設定',
  },
  {
    href: '/settings/vehicles',
    icon: Car,
    label: '車両管理',
    description: '送迎車両の登録・定員・ドライバー設定',
  },
  {
    href: '/settings/programs',
    icon: BookOpen,
    label: '活動プログラム管理',
    description: '日々の記録で使用する活動プログラムの登録・管理',
  },
]

export default async function SettingsPage() {
  await requireAdmin()
  const canManageMoney = (await getStaffAccess())?.canManageMoney ?? false
  const visible = canManageMoney ? sections : sections.filter((s) => !s.money)
  return (
    <div className="space-y-5 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">設定</h1>
        <p className="text-sm text-gray-500 mt-0.5">施設・スタッフ・システム設定</p>
      </div>
      <div className="space-y-3">
        {visible.map((s) => {
          const Icon = s.icon
          return (
            <Link key={s.href} href={s.href}>
              <Card className="hover:bg-gray-50 transition-colors cursor-pointer">
                <CardContent className="p-4 flex items-center gap-4">
                  <div className="w-10 h-10 rounded-xl bg-indigo-100 flex items-center justify-center flex-shrink-0">
                    <Icon className="h-5 w-5 text-indigo-600" />
                  </div>
                  <div>
                    <p className="font-medium text-gray-900">{s.label}</p>
                    <p className="text-sm text-gray-500">{s.description}</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
          )
        })}
      </div>
    </div>
  )
}
