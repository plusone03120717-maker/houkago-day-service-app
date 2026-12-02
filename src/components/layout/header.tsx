'use client'

import { Bell, LogOut, User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SupportBot } from '@/components/support/support-bot'
import { createClient } from '@/lib/supabase/client'
import { useRouter } from 'next/navigation'
import { MobileNavButton } from '@/components/layout/mobile-nav'

interface HeaderProps {
  userName?: string
  facilityName?: string
  /** お知らせベル（サーバー側でストリーミング描画されるノード） */
  pendingBadge?: React.ReactNode
}

export function Header({ userName, facilityName, pendingBadge }: HeaderProps) {
  const router = useRouter()
  const supabase = createClient()

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    router.push('/login')
  }

  return (
    <header className="flex h-16 flex-shrink-0 items-center justify-between gap-2 border-b border-gray-200 bg-white px-3 md:px-6">
      <div className="flex min-w-0 items-center gap-2">
        {/* スマホではサイドバーを隠すので、ここからメニューを開く */}
        <MobileNavButton />
        <span className="md:hidden truncate font-bold text-sm text-gray-900">放デイ管理</span>
        {facilityName && (
          <span className="hidden md:inline text-sm text-gray-500">{facilityName}</span>
        )}
      </div>
      <div className="flex flex-shrink-0 items-center gap-1 sm:gap-3">
        {/* サポートボットはお知らせベルの左隣。どの画面からでも質問できる */}
        <SupportBot />
        {/* 件数取得中はアイコンだけ先に描画し、取得後にベル本体へ差し替える */}
        {pendingBadge ?? (
          <Button variant="ghost" size="icon" className="relative" disabled>
            <Bell className="h-5 w-5" />
          </Button>
        )}
        {/* スマホでは幅が足りないので名前は出さない（ログアウトのボタンは残す） */}
        <div className="hidden sm:flex items-center gap-2 text-sm text-gray-700">
          <User className="h-4 w-4" />
          <span>{userName || 'ユーザー'}</span>
        </div>
        <Button variant="ghost" size="icon" onClick={handleSignOut} title="ログアウト">
          <LogOut className="h-5 w-5" />
        </Button>
      </div>
    </header>
  )
}
