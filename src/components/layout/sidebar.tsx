'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import {
  LayoutDashboard,
  ClipboardList,
  Users,
  Car,
  FileText,
  Bell,
  Settings,
  BookOpen,
  CreditCard,
  ChevronLeft,
  ChevronRight,
  Building2,
  CalendarDays,
  ClipboardCheck,
  ShieldAlert,
  TriangleAlert,
  BarChart2,
  Clock,
  Umbrella,
  CalendarRange,
  SmartphoneNfc,
  UserPlus,
  Inbox,
  ListChecks,
  LifeBuoy,
  BookMarked,
  NotebookPen,
  Scale,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useMobileNav } from '@/components/layout/mobile-nav'

type NavItem = {
  href: string
  label: string
  icon: typeof LayoutDashboard
  /** href の前方一致では判定できないページを、このナビの選択中として扱う */
  match?: RegExp
  /** お金まわり（請求・給与）。システム管理者にだけ出す（施設長には出さない） */
  money?: boolean
}

// 管理者・全スタッフ向けナビ
const adminNav: Array<{ group: string; items: NavItem[] }> = [
  {
    group: 'メイン',
    items: [
      { href: '/dashboard', label: 'ダッシュボード', icon: LayoutDashboard },
      { href: '/schedule', label: '全体スケジュール', icon: CalendarRange },
      { href: '/attendance', label: '出席管理', icon: ClipboardList },
      { href: '/attendance/monthly', label: '給付量チェック', icon: ShieldAlert },
      { href: '/checks', label: '入力チェック', icon: ListChecks },
      { href: '/incidents', label: 'ヒヤリハット', icon: TriangleAlert },
      { href: '/records', label: '日々の記録', icon: BookOpen },
    ],
  },
  {
    group: '支援・管理',
    items: [
      { href: '/support-plans', label: '個別支援計画', icon: ClipboardCheck },
      { href: '/transport', label: '送迎管理', icon: Car },
      { href: '/shifts', label: 'シフト管理', icon: CalendarDays },
      { href: '/shifts/summary', label: '勤務時間集計', icon: BarChart2, money: true },
      { href: '/shifts/leave', label: '有給管理', icon: Umbrella, money: true },
      { href: '/timecard', label: 'タイムカード', icon: Clock, money: true },
      { href: '/billing', label: '国保連請求', icon: CreditCard, money: true },
      // 月ごとの画面（/billing/202609/upper-limit）も「上限管理」として光らせる
      { href: '/billing/upper-limit', label: '上限管理', icon: Scale, match: /^\/billing\/(\d{6}\/)?upper-limit(\/|$)/, money: true },
      { href: '/staff-requests', label: 'スタッフ申請', icon: Inbox, money: true },
    ],
  },
  {
    group: 'コミュニケーション',
    items: [
      { href: '/contact-notes', label: '連絡帳', icon: FileText },
      { href: '/announcements', label: 'お知らせ', icon: Bell },
      { href: '/usage', label: '利用状況', icon: CalendarDays },
    ],
  },
  {
    group: '保護者ポータル',
    items: [
      { href: '/parent-contacts', label: '利用連絡', icon: SmartphoneNfc },
      { href: '/settings/line-registrations', label: '保護者のLINE登録', icon: UserPlus },
    ],
  },
  {
    group: '設定',
    items: [
      { href: '/children', label: '児童管理', icon: Users },
      { href: '/documents', label: '帳票出力', icon: FileText },
      { href: '/minutes', label: '議事録', icon: NotebookPen },
      { href: '/internal-manual', label: '社内マニュアル', icon: BookMarked },
      { href: '/support', label: 'サポート問い合わせ', icon: LifeBuoy },
      { href: '/settings', label: '設定', icon: Settings },
    ],
  },
]

// staff ロール向け（シフト管理・設定ページを除く）
const staffNav: Array<{ group: string; items: NavItem[] }> = [
  {
    group: 'メイン',
    items: [
      { href: '/dashboard', label: 'ダッシュボード', icon: LayoutDashboard },
      { href: '/schedule', label: '全体スケジュール', icon: CalendarRange },
      { href: '/attendance', label: '出席管理', icon: ClipboardList },
      { href: '/attendance/monthly', label: '給付量チェック', icon: ShieldAlert },
      { href: '/checks', label: '入力チェック', icon: ListChecks },
      { href: '/incidents', label: 'ヒヤリハット', icon: TriangleAlert },
      { href: '/records', label: '日々の記録', icon: BookOpen },
    ],
  },
  {
    group: '支援・管理',
    items: [
      { href: '/support-plans', label: '個別支援計画', icon: ClipboardCheck },
      { href: '/transport', label: '送迎管理', icon: Car },
    ],
  },
  {
    group: 'コミュニケーション',
    items: [
      { href: '/contact-notes', label: '連絡帳', icon: FileText },
      { href: '/announcements', label: 'お知らせ', icon: Bell },
      { href: '/usage', label: '利用状況', icon: CalendarDays },
    ],
  },
  {
    group: '保護者ポータル',
    items: [
      { href: '/parent-contacts', label: '利用連絡', icon: SmartphoneNfc },
    ],
  },
  {
    group: '設定',
    items: [
      { href: '/children', label: '児童管理', icon: Users },
      { href: '/documents', label: '帳票出力', icon: FileText },
      { href: '/minutes', label: '議事録', icon: NotebookPen },
      { href: '/internal-manual', label: '社内マニュアル', icon: BookMarked },
      { href: '/support', label: 'サポート問い合わせ', icon: LifeBuoy },
    ],
  },
]

export function Sidebar({ role, canManageMoney }: { role: string; canManageMoney: boolean }) {
  const pathname = usePathname()
  const [collapsed, setCollapsed] = useState(false)
  const { open: mobileOpen, setOpen: setMobileOpen } = useMobileNav()
  const nav = role === 'staff'
    ? staffNav
    : canManageMoney
      ? adminNav
      : adminNav.map((g) => ({ ...g, items: g.items.filter((item) => !item.money) }))

  // スマホのメニューは Esc でも閉じる。開いているあいだは後ろの画面を動かさない
  useEffect(() => {
    if (!mobileOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', onKey)
    // タブレットを横にするなどで PC の幅になったら閉じる（縦に戻したとき開いたまま出てこないように）
    const wide = window.matchMedia('(min-width: 768px)')
    const onWide = (e: MediaQueryListEvent) => {
      if (e.matches) setMobileOpen(false)
    }
    wide.addEventListener('change', onWide)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      wide.removeEventListener('change', onWide)
      document.body.style.overflow = prevOverflow
    }
  }, [mobileOpen, setMobileOpen])

  return (
    <>
      {/* PC・タブレット：これまでどおり左に常に出す（折りたたみつき） */}
      <div
        className={cn(
          'hidden md:flex flex-col flex-shrink-0 bg-gray-900 text-white transition-all duration-300',
          collapsed ? 'w-16' : 'w-64'
        )}
      >
        {/* Logo */}
        <div className="flex h-16 items-center justify-between px-4 border-b border-gray-700">
          {!collapsed && <Logo />}
          <button
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? 'メニューを広げる' : 'メニューを折りたたむ'}
            className="p-1 rounded hover:bg-gray-700 transition-colors ml-auto"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>

        <NavList nav={nav} pathname={pathname} collapsed={collapsed} />
      </div>

      {/* スマホ：ふだんは隠し、ヘッダーの「≡」で画面に重ねて開く */}
      {mobileOpen && (
        // サポートのパネルや「予定変更のお知らせ」（どちらも z-50）より上に重ねる
        <div className="md:hidden fixed inset-0 z-[60] flex">
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <div
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="メニュー"
            className="relative flex h-full w-72 max-w-[85vw] flex-col bg-gray-900 text-white shadow-2xl"
          >
            <div className="flex h-16 items-center justify-between px-4 border-b border-gray-700">
              <Logo />
              <button
                onClick={() => setMobileOpen(false)}
                aria-label="メニューを閉じる"
                className="-mr-2 rounded-lg p-2 hover:bg-gray-700 active:bg-gray-600"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
            {/* 項目を押したら閉じる（同じ画面を押したときも閉じたいので、画面の切り替わりを待たない） */}
            <NavList
              nav={nav}
              pathname={pathname}
              collapsed={false}
              onNavigate={() => setMobileOpen(false)}
              touch
            />
          </div>
        </div>
      )}
    </>
  )
}

function Logo() {
  return (
    <div className="flex items-center gap-2">
      <Building2 className="h-6 w-6 text-indigo-400" />
      <span className="font-bold text-sm">放デイ管理</span>
    </div>
  )
}

function NavList({
  nav,
  pathname,
  collapsed,
  onNavigate,
  touch = false,
}: {
  nav: Array<{ group: string; items: NavItem[] }>
  pathname: string
  collapsed: boolean
  onNavigate?: () => void
  /** スマホ用。指で押しやすいよう、1行を高くする */
  touch?: boolean
}) {
  return (
    <nav className="flex-1 overflow-y-auto overscroll-contain py-4">
      {nav.map((group) => (
        <div key={group.group} className="mb-4">
          {!collapsed && (
            <div className="px-4 py-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">
              {group.group}
            </div>
          )}
          {group.items.map((item) => {
            const Icon = item.icon
            const active = item.match
              ? item.match.test(pathname)
              : (pathname === item.href || pathname.startsWith(item.href + '/')) &&
                !nav.some((g) => g.items.some((other) => other.match?.test(pathname)))
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-3 px-4 text-sm transition-colors hover:bg-gray-700',
                  touch ? 'py-3 active:bg-gray-700' : 'py-2',
                  active ? 'bg-indigo-700 text-white' : 'text-gray-300',
                  collapsed && 'justify-center px-2'
                )}
                title={collapsed ? item.label : undefined}
              >
                <Icon className="h-5 w-5 flex-shrink-0" />
                {!collapsed && <span>{item.label}</span>}
              </Link>
            )
          })}
        </div>
      ))}
    </nav>
  )
}
