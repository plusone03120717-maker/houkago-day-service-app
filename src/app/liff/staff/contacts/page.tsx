'use client'

import { useEffect, useState } from 'react'
import { useLiff } from '@/hooks/use-liff'
import type { QuickApproval } from '@/lib/parent-contact-quick'

/**
 * スタッフ LINE の承認画面（2026-12-03 スタッフの要望・依頼主の決定）。
 *
 * 保護者が利用・時間の変更を送ると、選んだスタッフのスタッフ LINE にお知らせが届き、
 * そのボタンからここを開く。いまの予定とご希望を並べて見せ、パソコンの承認画面と同じ割り振りで承認する。
 * 区分や送迎を細かく直すとき、英会話・児発の子、お休みの連絡は「パソコンで直す」に回す。
 */

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ok'; staffName: string; isSystemAdmin: boolean; items: QuickApproval[] }

type Done = { decision: 'approved' | 'rejected'; warning?: string }

const DOW = ['日', '月', '火', '水', '木', '金', '土']
const TRANSPORT: Record<string, string> = {
  none: '送迎なし',
  both: '行き・帰り両方',
  pickup_only: '行きだけ',
  dropoff_only: '帰りだけ',
}

function dateLabel(date: string) {
  const d = new Date(`${date}T00:00:00`)
  return `${d.getMonth() + 1}/${d.getDate()}（${DOW[d.getDay()]}）`
}

function range(s: string | null, e: string | null) {
  return s || e ? `${s ?? '—'}〜${e ?? '—'}` : '時間の指定なし'
}

export default function StaffContactsPage() {
  const liffState = useLiff(process.env.NEXT_PUBLIC_LIFF_STAFF_ID)
  const accessToken = liffState.status === 'ready' ? liffState.liff.getAccessToken() : null
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [done, setDone] = useState<Record<string, Done>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    const params = new URLSearchParams(window.location.search)
    const ids = (params.get('ids') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const child = params.get('child') ?? undefined
    fetch('/api/liff/staff/contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken, ids, child }),
    })
      .then(async (r) => {
        const json = (await r.json().catch(() => ({}))) as {
          staffName?: string
          isSystemAdmin?: boolean
          items?: QuickApproval[]
          error?: string
        }
        if (cancelled) return
        if (!r.ok) setState({ kind: 'error', message: json.error ?? `HTTP ${r.status}` })
        else setState({ kind: 'ok', staffName: json.staffName ?? '', isSystemAdmin: !!json.isSystemAdmin, items: json.items ?? [] })
      })
      .catch((e) => !cancelled && setState({ kind: 'error', message: String(e) }))
    return () => {
      cancelled = true
    }
  }, [accessToken, reloadKey])

  const openPc = () => {
    const url = `${window.location.origin}/parent-contacts`
    if (liffState.status === 'ready') liffState.liff.openWindow({ url, external: true })
    else window.open(url, '_blank')
  }

  const decide = async (item: QuickApproval, decision: 'approved' | 'rejected') => {
    if (!accessToken) return
    if (decision === 'approved') {
      const lines = [`${item.childName}さん ${dateLabel(item.date)}`, '', `「${item.assignmentText}」で承認します。`]
      if (item.differs) lines.push('', `※ ご希望（${range(item.wishStart, item.wishEnd)}）と違う時間です。`)
      if (!window.confirm(lines.join('\n'))) return
    } else if (!window.confirm(`${item.childName}さん ${dateLabel(item.date)}\n\n受け入れできない（非承認）にしますか？\n保護者の画面には「この日は受け入れができませんでした」と出ます。`)) {
      return
    }
    setBusy(item.id)
    setErrors((p) => ({ ...p, [item.id]: '' }))
    const r = await fetch('/api/liff/staff/contacts/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken, id: item.id, decision, expected: item.assignmentText, reportedAt: item.reportedAt }),
    })
    const json = (await r.json().catch(() => ({}))) as { ok?: boolean; warning?: string; error?: string }
    setBusy(null)
    if (r.ok && json.ok) setDone((p) => ({ ...p, [item.id]: { decision, warning: json.warning } }))
    else setErrors((p) => ({ ...p, [item.id]: json.error ?? `HTTP ${r.status}` }))
  }

  if (liffState.status === 'error') return <Message text={`LINE の画面を開けませんでした：${liffState.message}`} />
  if (liffState.status === 'loading' || state.kind === 'loading') return <Message text="読みこんでいます…" />
  if (state.kind === 'error') return <Message text={state.message} />

  return (
    <div className="min-h-screen bg-gray-50 pb-10">
      <div className="sticky top-0 z-10 bg-white border-b border-gray-200 px-4 py-3 text-center">
        <p className="font-bold text-gray-900">保護者からの利用連絡</p>
        <p className="text-xs text-gray-500">{state.staffName}さん</p>
      </div>

      {state.items.length === 0 && (
        <p className="m-4 rounded-xl bg-white p-6 text-center text-sm text-gray-500">承認を待っている利用連絡はありません。</p>
      )}

      <div className="space-y-4 p-3">
        {state.items.map((it) => {
          const d = done[it.id]
          const processed = d || it.approvalStatus !== 'pending'
          return (
            <div key={it.id} className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-lg font-black text-gray-900">{it.childName}さん</p>
              <p className="text-xs text-gray-500">{dateLabel(it.date)}・{TRANSPORT[it.transportType] ?? it.transportType}</p>

              <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-xl bg-gray-100 p-2.5 text-gray-600">
                  <p className="text-[11px] font-bold">いまの予定</p>
                  {it.current ? (
                    <>
                      <p>{range(it.current.serviceStartTime, it.current.serviceEndTime)}</p>
                      <p className="text-xs">{TRANSPORT[it.current.transportType ?? 'none']}</p>
                    </>
                  ) : (
                    <p>予定なし（新しい申し込み）</p>
                  )}
                </div>
                <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-2.5">
                  <p className="text-[11px] font-bold text-orange-700">ご希望</p>
                  <p className="font-bold">{range(it.wishStart, it.wishEnd)}</p>
                  <p className="text-xs">{TRANSPORT[it.transportType] ?? it.transportType}</p>
                </div>
              </div>

              {it.note && <p className="mt-2 text-xs text-gray-600">保護者のひとこと：{it.note}</p>}

              {it.status === 'attending' && (
                <div className={`mt-3 rounded-xl px-3 py-2 text-sm ${it.differs ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-900'}`}>
                  <p className="text-[11px] font-bold">承認すると入る時間</p>
                  <p className="font-bold">{it.assignmentText}</p>
                  {it.differs && <p className="mt-1 text-xs">ご希望と違う時間です。合っていなければ「パソコンで直す」から直してください。</p>}
                </div>
              )}

              {processed ? (
                <div className="mt-3 rounded-xl bg-gray-100 px-3 py-3 text-center text-sm font-bold text-gray-700">
                  {(d?.decision ?? it.approvalStatus) === 'approved' ? '承認しました' : '受け入れできないにしました'}
                  {d?.warning && <p className="mt-1 text-xs font-normal text-red-700">予定に反映できませんでした：{d.warning}（パソコンで直してください）</p>}
                  {!d && <p className="mt-1 text-xs font-normal text-gray-500">処理ずみです</p>}
                </div>
              ) : it.quickBlocked ? (
                <div className="mt-3 space-y-2">
                  <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    {it.quickBlocked}
                    {!state.isSystemAdmin && '（パソコンの承認はシステム管理者が行います）'}
                  </p>
                  <button onClick={openPc} className="w-full rounded-xl border-2 border-gray-300 py-2.5 text-sm font-bold text-gray-700">パソコンの画面で開く</button>
                </div>
              ) : (
                <div className="mt-3 space-y-2">
                  <button
                    onClick={() => decide(it, 'approved')}
                    disabled={busy === it.id}
                    className="w-full rounded-xl bg-[#06c755] py-3.5 text-base font-black text-white disabled:opacity-60"
                  >
                    {busy === it.id ? '承認しています…' : 'この内容で承認する'}
                  </button>
                  {/* 予定が入っている日の変更を断ると、いまの予定ごと消えることがあるのでパソコンで処理する */}
                  <div className={`grid gap-2 ${it.current ? 'grid-cols-1' : 'grid-cols-2'}`}>
                    {!it.current && (
                      <button onClick={() => decide(it, 'rejected')} disabled={busy === it.id} className="rounded-xl border-2 border-gray-300 py-2 text-sm text-gray-700">受け入れできない</button>
                    )}
                    <button onClick={openPc} className="rounded-xl border-2 border-gray-300 py-2 text-sm text-gray-700">
                      {state.isSystemAdmin ? 'パソコンで直す' : 'パソコンの画面で開く'}
                    </button>
                  </div>
                </div>
              )}
              {errors[it.id] && (
                <div className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                  {errors[it.id]}
                  <button onClick={() => { setState({ kind: 'loading' }); setReloadKey((k) => k + 1) }} className="ml-2 underline">開き直す</button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Message({ text }: { text: string }) {
  return <div className="flex min-h-screen items-center justify-center p-6 text-center text-sm text-gray-600">{text}</div>
}
