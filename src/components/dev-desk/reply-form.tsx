'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

/**
 * 大石彰人さんが、開発窓口の LINE で自分で返事を送る欄。
 * 送った文は頭に【大石彰人】が付いて、その人の LINE に届く（月の無料の数に入る）。
 * - 管理アプリ：ログインの Cookie で送る（accessToken なし）。送ったら画面を読み直す
 * - LIFF：LINE のアクセストークンで送る。送ったら onSent で読み直してもらう
 */
export function DevDeskReplyForm({
  memberId,
  name,
  openItems,
  accessToken,
  onSent,
}: {
  memberId: string
  name: string
  openItems: { code: string; title: string }[]
  accessToken?: string
  onSent?: () => void
}) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [itemCode, setItemCode] = useState('')
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  async function send() {
    if (!text.trim() || sending) return
    setSending(true)
    setMessage(null)
    try {
      const res = await fetch('/api/dev-desk/reply', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ memberId, text, itemCode: itemCode || null }),
      })
      const json = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setMessage({ ok: false, text: json.error ?? `送れませんでした（${res.status}）` })
        return
      }
      setText('')
      setMessage({ ok: true, text: `${name}さんに送りました。` })
      if (onSent) onSent()
      else router.refresh()
    } catch (e) {
      setMessage({ ok: false, text: String(e) })
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border bg-white p-4">
      <h2 className="text-sm font-bold text-gray-700">大石彰人として返事を送る</h2>
      <p className="text-xs text-gray-500">
        頭に【大石彰人】が付いて、{name}さんの LINE に届きます。こちらから送る文なので、月200通の無料の数に入ります。
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        maxLength={2000}
        className="w-full rounded border px-3 py-2 text-sm"
        placeholder="返事の文"
      />
      {openItems.length > 0 && (
        <label className="block text-xs text-gray-600">
          件に付ける（付けると、パソコンの Claude がその件を読むときにこの返事も見ます）
          <select
            value={itemCode}
            onChange={(e) => setItemCode(e.target.value)}
            className="mt-1 block w-full rounded border px-2 py-1 text-sm"
          >
            <option value="">付けない</option>
            {openItems.map((i) => (
              <option key={i.code} value={i.code}>
                {i.code} {i.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={send}
          disabled={sending || !text.trim()}
          className="rounded bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-40"
        >
          {sending ? '送っています…' : '送る'}
        </button>
        {message && (
          <span className={`text-sm ${message.ok ? 'text-green-700' : 'text-rose-700'}`}>{message.text}</span>
        )}
      </div>
    </section>
  )
}
