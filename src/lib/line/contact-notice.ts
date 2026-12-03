import type { SupabaseClient } from '@supabase/supabase-js'
import { getTodayJST } from '@/lib/utils'
import { isRetiredOn } from '@/lib/retired'

/**
 * 保護者の利用連絡を、選んだスタッフのスタッフ LINE に知らせる（2026-12-03）。
 *
 * 送り先は staff_members.receives_contact_notice（設定 → 利用連絡の LINE お知らせ）。
 * スタッフ用公式アカウント（LINE_CHANNEL_ACCESS_TOKEN）から送るので、
 * 保護者用公式アカウントの月200通は使わない。
 * お知らせのボタンからスタッフ LINE の承認画面（/liff/staff/contacts）を開く。
 */

const LINE_PUSH_API = 'https://api.line.me/v2/bot/message/push'
const DOW = ['日', '月', '火', '水', '木', '金', '土']

type ContactRow = {
  id: string
  notified_at?: string | null
  child_id: string
  date: string
  service_start_time: string | null
  service_end_time: string | null
  transport_type: string
  note: string | null
  children: { name: string } | null
}

// 呼び方は承認画面（/liff/staff/contacts）とそろえる
const TRANSPORT_TEXT: Record<string, string> = {
  none: '送迎なし',
  both: '行き・帰り両方',
  pickup_only: '行きだけ',
  dropoff_only: '帰りだけ',
}

/** 同じ連絡に送り直さない間（出し直しを何度もしても1回にする） */
const RESEND_AFTER_MS = 30 * 60 * 1000

function shortDate(date: string): string {
  const d = new Date(`${date}T00:00:00`)
  return `${d.getMonth() + 1}/${d.getDate()}（${DOW[d.getDay()]}）`
}

function wishText(c: ContactRow): string {
  const s = c.service_start_time?.slice(0, 5)
  const e = c.service_end_time?.slice(0, 5)
  const time = s || e ? `${s ?? '—'}〜${e ?? '—'}` : '時間の指定なし'
  return `${time}・${TRANSPORT_TEXT[c.transport_type] ?? c.transport_type}`
}

/**
 * スタッフ LINE の承認画面の URL（LIFF のエンドポイントは /liff/staff）。
 * 連絡の id を並べると、まとめて申し込んだとき（最大70日）に URL の上限（1000字）を超えるので、
 * 子どもだけを渡し、画面のほうでその子のまだ承認していない連絡を引き直す。
 */
export function contactsLiffUrl(childId: string): string | null {
  const liffId = process.env.NEXT_PUBLIC_LIFF_STAFF_ID
  if (!liffId) return null
  return `https://liff.line.me/${liffId}/contacts?child=${childId}`
}

/** 1人分（同じ子の連絡をまとめて1通）のお知らせ */
export function buildContactNotice(childName: string, contacts: ContactRow[], url: string) {
  const sorted = [...contacts].sort((a, b) => a.date.localeCompare(b.date))
  const shown = sorted.slice(0, 5)
  const rows = shown.map((c) => ({
    type: 'box',
    layout: 'baseline',
    spacing: 'sm',
    contents: [
      { type: 'text', text: shortDate(c.date), size: 'sm', color: '#52606d', flex: 3 },
      { type: 'text', text: wishText(c), size: 'sm', color: '#1f2933', wrap: true, flex: 7 },
    ],
  }))
  if (sorted.length > shown.length) {
    rows.push({
      type: 'box',
      layout: 'baseline',
      spacing: 'sm',
      contents: [{ type: 'text', text: `ほか ${sorted.length - shown.length} 日`, size: 'xs', color: '#7b8794', flex: 1 } as never],
    })
  }
  const note = sorted.find((c) => c.note?.trim())?.note?.trim()
  return {
    type: 'flex',
    altText: `保護者から利用の連絡が届きました（${childName}さん）`,
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1f3a5f',
        paddingAll: '14px',
        contents: [{ type: 'text', text: '保護者から利用の連絡が届きました', color: '#ffffff', weight: 'bold', size: 'sm' }],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          { type: 'text', text: `${childName}さん`, weight: 'bold', size: 'lg' },
          { type: 'text', text: 'ご希望', size: 'xs', color: '#c2410c', margin: 'md' },
          ...rows,
          ...(note ? [{ type: 'text', text: `ひとこと：${note}`, size: 'xs', color: '#52606d', wrap: true, margin: 'md' }] : []),
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#06c755',
            action: { type: 'uri', label: '開いて承認する', uri: url },
          },
        ],
      },
    },
  }
}

/**
 * 保存したばかりの連絡のうち、承認が要る利用の連絡（お休みでなく、まだ承認前）を知らせる。
 * 失敗しても保護者の送信は止めない（呼ぶ側で after() の中から呼ぶ）。
 */
export async function notifyContactRecipients(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  childIds: string[],
  dates: string[]
): Promise<{ sent: number; skipped?: string }> {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!token) return { sent: 0, skipped: 'LINE_CHANNEL_ACCESS_TOKEN が未設定' }
  if (childIds.length === 0 || dates.length === 0) return { sent: 0 }

  const { data: recipients, error: rErr } = await admin
    .from('staff_members')
    .select('id, line_user_id, retired_at')
    .eq('receives_contact_notice', true)
    .not('line_user_id', 'is', null)
  // migration 193 を当てる前は列がない。そのときは何もしない
  if (rErr) return { sent: 0, skipped: rErr.message }
  const today = getTodayJST()
  const to = [
    ...new Set(
      ((recipients ?? []) as { line_user_id: string; retired_at: string | null }[])
        // 退職した人には送らない（退職日の翌日から外す・@/lib/retired と同じ）
        .filter((r) => !isRetiredOn(r.retired_at, today))
        .map((r) => r.line_user_id)
    ),
  ]
  if (to.length === 0) return { sent: 0, skipped: '受け取るスタッフがいない' }

  const { data: rows, error } = await admin
    .from('parent_attendance_contacts')
    .select('id, child_id, date, service_start_time, service_end_time, transport_type, note, notified_at, children (name)')
    .in('child_id', childIds)
    .in('date', dates)
    .eq('status', 'attending')
    .eq('approval_status', 'pending')
  if (error) return { sent: 0, skipped: error.message }
  const now = Date.now()
  const contacts = ((rows ?? []) as unknown as ContactRow[]).filter(
    (c) => !c.notified_at || now - new Date(c.notified_at).getTime() > RESEND_AFTER_MS
  )
  if (contacts.length === 0) return { sent: 0, skipped: '30分以内に送ったばかり' }

  // 子どもごとに1通にまとめる（月200通の枠を使いすぎないように）
  const byChild = new Map<string, ContactRow[]>()
  for (const c of contacts) byChild.set(c.child_id, [...(byChild.get(c.child_id) ?? []), c])

  let sent = 0
  for (const [childId, list] of byChild) {
    const url = contactsLiffUrl(childId)
    if (!url) return { sent, skipped: 'NEXT_PUBLIC_LIFF_STAFF_ID が未設定' }
    const message = buildContactNotice(list[0].children?.name ?? 'お子さま', list, url)
    let delivered = false
    for (const userId of to) {
      const res = await fetch(LINE_PUSH_API, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: userId, messages: [message] }),
      })
      if (res.ok) {
        sent++
        delivered = true
      } else {
        console.error('[contact-notice] push', res.status, await res.text().catch(() => ''))
        // 月の送信枠を使い切った（429）ら、それ以上は送らない（打刻のお知らせの分を残す）
        if (res.status === 429) return { sent, skipped: 'LINE の月の送信枠を使い切りました' }
      }
    }
    if (delivered) {
      await admin
        .from('parent_attendance_contacts')
        .update({ notified_at: new Date().toISOString() } as never)
        .in('id', list.map((c) => c.id))
    }
  }
  return { sent }
}
