import { KIND_LABEL, STATUS_LABEL, type ViewerItem, type ViewerListItem } from '@/lib/dev-desk/viewer'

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
        <ul className="space-y-2">
          {item.messages.map((m, i) => (
            <li key={i} className={m.direction === 'in' ? 'text-left' : 'text-right'}>
              <div
                className={`inline-block max-w-[90%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-left text-sm ${
                  m.direction === 'in' ? 'bg-gray-100 text-gray-900' : 'bg-green-50 text-gray-900'
                }`}
              >
                {m.kind === 'text' ? m.text : m.kind === 'image' ? '（画像）' : m.kind === 'file' ? '（ファイル）' : '（その他）'}
              </div>
              <div className="text-[11px] text-gray-400">
                {m.direction === 'in' ? item.requester : m.sender === 'claude_code' ? 'パソコンの Claude' : 'Bot'}・{fmt(m.createdAt)}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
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
