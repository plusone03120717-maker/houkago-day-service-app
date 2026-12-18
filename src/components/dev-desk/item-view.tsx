import {
  KIND_LABEL,
  MEMBER_STATUS_LABEL,
  STATUS_LABEL,
  senderLabel,
  type ConversationListItem,
  type ViewerItem,
  type ViewerListItem,
  type ViewerMessage,
} from '@/lib/dev-desk/viewer'

/**
 * 開発窓口の件の中身・一覧の表示。LIFF（スマホ）と管理アプリ（パソコン）で同じものを使う。
 * フックを使わないので、サーバーとクライアントのどちらからも呼べる。
 */

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function StatusBadge({ status }: { status: string }) {
  const color =
    status === 'proposed'
      ? 'bg-amber-100 text-amber-800'
      : status === 'done'
        ? 'bg-green-100 text-green-800'
        : status === 'cancelled' || status === 'rejected'
          ? 'bg-gray-100 text-gray-500'
          : 'bg-blue-100 text-blue-800'
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${color}`}>{STATUS_LABEL[status] ?? status}</span>
}

export function DevDeskItemView({ item }: { item: ViewerItem }) {
  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">
          <span className="font-mono font-bold text-gray-900">{item.code}</span>
          <span>{KIND_LABEL[item.kind] ?? item.kind}</span>
          <StatusBadge status={item.status} />
          {item.containsPersonalInfo && (
            <span className="rounded bg-rose-50 px-2 py-0.5 text-xs text-rose-700">個人情報あり</span>
          )}
        </div>
        <h1 className="mt-1 text-lg font-bold text-gray-900">{item.title}</h1>
        <p className="text-xs text-gray-500">
          {item.requester}・受付 {fmt(item.createdAt)}・最終 {fmt(item.updatedAt)}
        </p>
      </div>

      {item.status === 'proposed' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          承認するときは、Muse か T3 Code で「承認 {item.code}」と送ってください。見送るときは「見送り {item.code}」です。
        </div>
      )}

      {item.proposal && (
        <section className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-bold text-gray-700">提案</h2>
          <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-900">{item.proposal}</div>
        </section>
      )}

      {item.decidedNote && (
        <section className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-bold text-gray-700">判断のメモ</h2>
          <div className="whitespace-pre-wrap break-words text-sm text-gray-900">{item.decidedNote}</div>
        </section>
      )}

      {item.result && (
        <section className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-bold text-gray-700">結果</h2>
          <div className="whitespace-pre-wrap break-words text-sm text-gray-900">{item.result}</div>
        </section>
      )}

      <section className="rounded-lg border bg-white p-4">
        <h2 className="mb-2 text-sm font-bold text-gray-700">やり取り</h2>
        <MessageList messages={item.messages} requester={item.requester} />
      </section>
    </div>
  )
}

/**
 * やり取りの吹き出し。左が届いたもの、右がこちらから送ったもの。
 * hrefForItem を渡すと、件のやり取りに番号の札を付けて、その件へ飛べるようにする。
 */
export function MessageList({
  messages,
  requester,
  hrefForItem,
}: {
  messages: ViewerMessage[]
  requester: string
  hrefForItem?: (code: string) => string
}) {
  if (messages.length === 0) return <p className="text-sm text-gray-500">まだやり取りはありません。</p>
  return (
    <ul className="space-y-2">
      {messages.map((m, i) => (
        <li key={i} className={m.direction === 'in' ? 'text-left' : 'text-right'}>
          <div
            className={`inline-block max-w-[90%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-left text-sm ${
              m.direction === 'in'
                ? 'bg-gray-100 text-gray-900'
                : m.sender === 'owner'
                  ? 'bg-sky-100 text-gray-900'
                  : 'bg-green-50 text-gray-900'
            }`}
          >
            {m.quoted && (
              <div className="mb-1 border-l-2 border-gray-300 pl-2 text-xs text-gray-500">↩ {m.quoted}</div>
            )}
            <MessageBody m={m} />
          </div>
          <div className="text-[11px] text-gray-400">
            {m.direction === 'in' ? requester : senderLabel(m.sender)}・{fmt(m.createdAt)}
            {hrefForItem && m.itemCode && (
              <>
                {'・'}
                <a href={hrefForItem(m.itemCode)} className="font-mono text-blue-600 underline">
                  {m.itemCode}
                </a>
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

function MessageBody({ m }: { m: ViewerMessage }) {
  if (m.kind === 'text') return <>{m.text}</>
  if (m.kind === 'image' && m.fileUrl) {
    return (
      <a href={m.fileUrl} target="_blank" rel="noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element -- 署名つきの一時 URL なので next/image を通さない */}
        <img src={m.fileUrl} alt={m.direction === 'in' ? '送られた画像' : '送った画像'} className="max-h-64 rounded" />
      </a>
    )
  }
  if (m.kind === 'file' && m.fileUrl) {
    return (
      <a href={m.fileUrl} target="_blank" rel="noreferrer" className="text-blue-600 underline">
        （ファイルを開く）
      </a>
    )
  }
  return <>{m.kind === 'image' ? '（画像）' : m.kind === 'file' ? '（ファイル）' : '（その他）'}</>
}

/** やり取りの一覧（人ごと） */
export function ConversationList({
  items,
  hrefFor,
}: {
  items: ConversationListItem[]
  hrefFor: (memberId: string) => string
}) {
  if (items.length === 0) return <p className="text-sm text-gray-500">まだだれも友だち追加していません。</p>
  return (
    <ul className="divide-y rounded-lg border bg-white">
      {items.map((it) => (
        <li key={it.memberId}>
          <a href={hrefFor(it.memberId)} className="block px-4 py-3 hover:bg-gray-50">
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span className="text-sm font-bold text-gray-900">{it.name}</span>
              {it.status !== 'active' && (
                <span className="rounded bg-gray-100 px-2 py-0.5">{MEMBER_STATUS_LABEL[it.status] ?? it.status}</span>
              )}
              {it.lastAt && <span>{fmt(it.lastAt)}</span>}
            </div>
            {it.lastText && <div className="mt-0.5 truncate text-sm text-gray-600">{it.lastText}</div>}
          </a>
        </li>
      ))}
    </ul>
  )
}

/** 件の一覧とやり取りの一覧を切りかえる見出し */
export function DevDeskTabs({ current, itemsHref, talksHref }: { current: 'items' | 'talks'; itemsHref: string; talksHref: string }) {
  const tab = (active: boolean) =>
    `rounded-full px-3 py-1 text-sm ${active ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`
  return (
    <nav className="flex gap-2">
      <a href={itemsHref} className={tab(current === 'items')}>
        件の一覧
      </a>
      <a href={talksHref} className={tab(current === 'talks')}>
        やり取り
      </a>
    </nav>
  )
}

export function DevDeskItemList({ items, hrefFor }: { items: ViewerListItem[]; hrefFor: (code: string) => string }) {
  if (items.length === 0) return <p className="text-sm text-gray-500">まだ受け付けた件はありません。</p>
  return (
    <ul className="divide-y rounded-lg border bg-white">
      {items.map((it) => (
        <li key={it.code}>
          <a href={hrefFor(it.code)} className="block px-4 py-3 hover:bg-gray-50">
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span className="font-mono font-bold text-gray-900">{it.code}</span>
              <span>{KIND_LABEL[it.kind] ?? it.kind}</span>
              <StatusBadge status={it.status} />
              <span>{it.requester}・{fmt(it.updatedAt)}</span>
            </div>
            <div className="mt-0.5 text-sm text-gray-900">{it.title}</div>
          </a>
        </li>
      ))}
    </ul>
  )
}
