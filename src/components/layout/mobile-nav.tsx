'use client'

import { createContext, useCallback, useContext, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Menu } from 'lucide-react'

/**
 * スマホで左のメニューを開け閉めするための状態。
 *
 * スマホ（md 未満）ではサイドバーを常に出すと本文の幅がほとんど残らないため、
 * ふだんは隠しておき、ヘッダーの「≡」で上に重ねて開く。
 * ヘッダーとサイドバーは別々の部品なので、開いているかどうかをここで共有する。
 */
type MobileNavState = {
  open: boolean
  setOpen: (open: boolean) => void
}

const MobileNavContext = createContext<MobileNavState | null>(null)

export function MobileNavProvider({ children }: { children: React.ReactNode }) {
  // 開いたときの画面（パス）を覚えておき、画面が変わったら閉じた扱いにする。
  // ブラウザの「戻る」やスワイプで画面が変わったときも、メニューが開いたまま残らない
  const pathname = usePathname()
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const open = openedAt !== null && openedAt === pathname
  const setOpen = useCallback(
    (next: boolean) => setOpenedAt(next ? pathname : null),
    [pathname]
  )
  return (
    <MobileNavContext.Provider value={{ open, setOpen }}>
      {children}
    </MobileNavContext.Provider>
  )
}

export function useMobileNav(): MobileNavState {
  const ctx = useContext(MobileNavContext)
  // Provider の外で使われても落ちないようにする（その場合メニューは開かない）
  return ctx ?? { open: false, setOpen: () => {} }
}

/** ヘッダーの左端に置く「≡」ボタン。スマホのときだけ出る */
export function MobileNavButton() {
  const { open, setOpen } = useMobileNav()
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label="メニューを開く"
      aria-expanded={open}
      aria-controls="mobile-nav-drawer"
      className="md:hidden -ml-2 rounded-lg p-2 text-gray-700 hover:bg-gray-100 active:bg-gray-200"
    >
      <Menu className="h-6 w-6" />
    </button>
  )
}
