'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useLiff } from '@/hooks/use-liff'
import { DEV_DESK_LIFF_ID, type ViewerItem, type ViewerListItem } from '@/lib/dev-desk/viewer'
import { DevDeskItemList, DevDeskItemView } from '@/components/dev-desk/item-view'

/**
 * 開発窓口の件の中身を LINE の中で見る画面（依頼主だけ）。
 * Muse の知らせには個人情報を書かず、この画面の URL（https://liff.line.me/…?code=R-004）だけを載せる。
 * ?code= があればその件、なければ一覧。
 */

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'item'; item: ViewerItem }
  | { kind: 'list'; items: ViewerListItem[] }

export default function DevDeskLiffPage() {
  return (
    <Suspense fallback={<p className="p-4 text-sm text-gray-500">読みこみ中…</p>}>
      <DevDeskLiffView />
    </Suspense>
  )
}

function DevDeskLiffView() {
  const liffState = useLiff(DEV_DESK_LIFF_ID)
  const accessToken = liffState.status === 'ready' ? liffState.liff.getAccessToken() : null
  const code = useSearchParams().get('code')
  const requestKey = `${accessToken ?? ''}|${code ?? ''}`
  // 読みこんだ結果は、どの依頼（トークンと番号）のものかと一緒に持つ。依頼が変われば「読みこみ中」になる
  const [loaded, setLoaded] = useState<{ key: string; state: State } | null>(null)
  const state: State = loaded?.key === requestKey ? loaded.state : { kind: 'loading' }

  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    const setState = (s: State) => setLoaded({ key: requestKey, state: s })
    fetch(`/api/dev-desk/view${code ? `?code=${encodeURIComponent(code)}` : ''}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    })
      .then(async (r) => {
        const json = (await r.json().catch(() => ({}))) as { item?: ViewerItem; items?: ViewerListItem[]; error?: string }
        if (cancelled) return
        if (!r.ok) setState({ kind: 'error', message: json.error ?? `読みこめませんでした（${r.status}）` })
        else if (json.item) setState({ kind: 'item', item: json.item })
        else setState({ kind: 'list', items: json.items ?? [] })
      })
      .catch((e) => !cancelled && setState({ kind: 'error', message: String(e) }))
    return () => {
      cancelled = true
    }
  }, [accessToken, code, requestKey])

  const shown: State =
    liffState.status === 'error' ? { kind: 'error', message: liffState.message } : state

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-bold text-gray-700">開発窓口</p>
        {code && (
          <a href="/liff/dev-desk" className="text-sm text-blue-600 underline">
            一覧へ
          </a>
        )}
      </div>
      {shown.kind === 'loading' && <p className="text-sm text-gray-500">読みこみ中…</p>}
      {shown.kind === 'error' && <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{shown.message}</p>}
      {shown.kind === 'item' && <DevDeskItemView item={shown.item} />}
      {shown.kind === 'list' && (
        <DevDeskItemList items={shown.items} hrefFor={(c) => `/liff/dev-desk?code=${encodeURIComponent(c)}`} />
      )}
    </main>
  )
}
