'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useLiff } from '@/hooks/use-liff'
import {
  DEV_DESK_LIFF_ID,
  type Conversation,
  type ConversationListItem,
  type ViewerItem,
  type ViewerListItem,
} from '@/lib/dev-desk/viewer'
import {
  ConversationList,
  DevDeskItemList,
  DevDeskItemView,
  DevDeskTabs,
  MessageList,
} from '@/components/dev-desk/item-view'
import { DevDeskReplyForm } from '@/components/dev-desk/reply-form'

/**
 * 開発窓口の件の中身を LINE の中で見る画面（依頼主だけ）。
 * Muse の知らせには個人情報を書かず、この画面の URL（https://liff.line.me/…?code=R-004）だけを載せる。
 * ?code= があればその件、?talk=list ならやり取りの一覧（人ごと）、?talk=<人の id> ならその人とのやり取り
 * （下の欄から大石彰人として返事を送れる）、なければ件の一覧。
 */

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'item'; item: ViewerItem }
  | { kind: 'list'; items: ViewerListItem[] }
  | { kind: 'talks'; talks: ConversationListItem[] }
  | { kind: 'talk'; conversation: Conversation }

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
  const params = useSearchParams()
  const code = params.get('code')
  const talk = params.get('talk')
  // 返事を送ったあとに読み直すための番号
  const [reload, setReload] = useState(0)
  const requestKey = `${accessToken ?? ''}|${code ?? ''}|${talk ?? ''}|${reload}`
  // 読みこんだ結果は、どの依頼（トークンと番号）のものかと一緒に持つ。依頼が変われば「読みこみ中」になる
  const [loaded, setLoaded] = useState<{ key: string; state: State } | null>(null)
  const state: State = loaded?.key === requestKey ? loaded.state : { kind: 'loading' }

  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    const setState = (s: State) => setLoaded({ key: requestKey, state: s })
    const query = code ? `?code=${encodeURIComponent(code)}` : talk ? `?talk=${encodeURIComponent(talk)}` : ''
    fetch(`/api/dev-desk/view${query}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    })
      .then(async (r) => {
        const json = (await r.json().catch(() => ({}))) as {
          item?: ViewerItem
          items?: ViewerListItem[]
          talks?: ConversationListItem[]
          conversation?: Conversation
          error?: string
        }
        if (cancelled) return
        if (!r.ok) setState({ kind: 'error', message: json.error ?? `読みこめませんでした（${r.status}）` })
        else if (json.item) setState({ kind: 'item', item: json.item })
        else if (json.talks) setState({ kind: 'talks', talks: json.talks })
        else if (json.conversation) setState({ kind: 'talk', conversation: json.conversation })
        else setState({ kind: 'list', items: json.items ?? [] })
      })
      .catch((e) => !cancelled && setState({ kind: 'error', message: String(e) }))
    return () => {
      cancelled = true
    }
  }, [accessToken, code, talk, requestKey])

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
        {talk && talk !== 'list' && (
          <a href="/liff/dev-desk?talk=list" className="text-sm text-blue-600 underline">
            やり取りの一覧へ
          </a>
        )}
      </div>
      {!code && (!talk || talk === 'list') && (
        <DevDeskTabs current={talk ? 'talks' : 'items'} itemsHref="/liff/dev-desk" talksHref="/liff/dev-desk?talk=list" />
      )}
      {shown.kind === 'loading' && <p className="text-sm text-gray-500">読みこみ中…</p>}
      {shown.kind === 'error' && <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{shown.message}</p>}
      {shown.kind === 'item' && <DevDeskItemView item={shown.item} />}
      {shown.kind === 'list' && (
        <DevDeskItemList items={shown.items} hrefFor={(c) => `/liff/dev-desk?code=${encodeURIComponent(c)}`} />
      )}
      {shown.kind === 'talks' && (
        <ConversationList items={shown.talks} hrefFor={(id) => `/liff/dev-desk?talk=${encodeURIComponent(id)}`} />
      )}
      {shown.kind === 'talk' && (
        <>
          <h1 className="text-lg font-bold text-gray-900">{shown.conversation.name}さんとのやり取り</h1>
          <section className="rounded-lg border bg-white p-4">
            <MessageList
              messages={shown.conversation.messages}
              requester={shown.conversation.name}
              hrefForItem={(c) => `/liff/dev-desk?code=${encodeURIComponent(c)}`}
            />
          </section>
          {shown.conversation.status === 'active' && accessToken && (
            <DevDeskReplyForm
              memberId={shown.conversation.memberId}
              name={shown.conversation.name}
              openItems={shown.conversation.openItems}
              accessToken={accessToken}
              onSent={() => setReload((n) => n + 1)}
            />
          )}
        </>
      )}
    </main>
  )
}
