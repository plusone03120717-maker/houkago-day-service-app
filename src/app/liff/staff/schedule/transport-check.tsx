'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Car, MapPin, User, Home, AlertTriangle, MoreHorizontal, Loader2, X } from 'lucide-react'
import type { LiffTransportTrip, LiffTripChild, LiffNoTransportEntry, LiffTransportData } from '@/lib/liff-transport'
import { CHECK_LABEL, stepAdjustTime, type CheckView, type RecordKind } from '@/lib/liff-check-rules'

/**
 * スタッフ LINE の送迎画面の便カードとボタン（2026-12-09）。「全体の送迎」タブと「自分」タブで共通。
 *  - お迎えの便の子：「乗った」／お送りの便の子：「送った」
 *  - 便に入っていない子：「来た」「帰った」（「帰った」は「来た」のあと）
 *  - 入るのは予定の時刻。押すと緑の「✓ 乗った 14:30」と「取り消す」が出る。緑の印を押すと時刻を直せる
 *  - 「⋯」から、当日の急な欠席・保護者の送り迎えへの変更
 * 今日（日本時間）以外の日は表示だけ。書き込みは /api/liff/staff/transport/check。
 * 管理の担当（staff_members.can_manage_liff_checks）は全部押せる。それ以外のスタッフは、自分が運転する便の子の
 * 「乗った」「送った」だけ押せ、「⋯」（欠席・送り迎えの変更）は出さず、時刻は直せず、取り消せるのは自分が押したものだけ（2026-12-09）。
 */

export const DIRECTION = {
  pickup:  { label: 'お迎え', color: 'bg-blue-100 text-blue-700' },
  dropoff: { label: 'お送り', color: 'bg-orange-100 text-orange-700' },
} as const

type DataResult =
  | { key: string; kind: 'ok'; data: LiffTransportData }
  | { key: string; kind: 'error'; message: string }

/** 送迎のデータ（/api/liff/staff/transport）。changed() を呼ぶと取り直す */
export function useTransportData(accessToken: string, date: string, reloadKey: number) {
  const [result, setResult] = useState<DataResult | null>(null)
  const [localKey, setLocalKey] = useState(0)
  const requestKey = `${date}#${reloadKey}#${localKey}`
  const loading = result?.key !== requestKey

  useEffect(() => {
    let cancelled = false
    fetch('/api/liff/staff/transport', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken, date }),
    })
      .then(async (r) => {
        const json = (await r.json()) as Partial<LiffTransportData> & { error?: string }
        if (cancelled) return
        setResult(
          r.ok
            ? {
                key: requestKey,
                kind: 'ok',
                data: {
                  trips: json.trips ?? [],
                  noTransport: json.noTransport ?? [],
                  uncheckedCount: json.uncheckedCount ?? 0,
                  canManage: json.canManage === true,
                },
              }
            : { key: requestKey, kind: 'error', message: json.error ?? `HTTP ${r.status}` },
        )
      })
      .catch((e) => {
        if (!cancelled) setResult({ key: requestKey, kind: 'error', message: String(e) })
      })
    return () => { cancelled = true }
  }, [accessToken, date, requestKey])

  const changed = useCallback(() => setLocalKey((k) => k + 1), [])
  return { result, loading, changed }
}

/** 「⋯」・確認・時刻の直しで開く下の画面 */
type Sheet =
  | { type: 'adjust'; check: CheckView; name: string; value: string }
  | { type: 'menu'; childId: string; unitId: string; name: string; direction: 'pickup' | 'dropoff' | null }
  | { type: 'absent'; childId: string; unitId: string; name: string; reason: string }
  | { type: 'toParent'; childId: string; unitId: string; name: string; direction: 'pickup' | 'dropoff' }

export type CheckController = {
  /** 今日の分で、この行のボタンを押せるか（管理の担当でない人は、自分の便の子だけ） */
  canPress: boolean
  /** 管理の担当か（全部の便・送迎なし・時刻の直し・だれの押したものでも取り消せる） */
  canManage: boolean
  /** このチェックの「取り消す」を出すか（いちばん新しいもの。管理の担当でない人は自分が押したものだけ） */
  canUndoCheck: (check: CheckView) => boolean
  busy: string | null
  /** この画面で押したばかりのチェック（たたまずに出す） */
  recent: Set<string>
  record: (c: { childId: string; unitId: string }, kind: RecordKind) => void
  undo: (check: CheckView) => void
  openAdjust: (check: CheckView, name: string) => void
  openMenu: (c: { childId: string; unitId: string; name: string }, direction: 'pickup' | 'dropoff' | null) => void
  sheets: ReactNode
}

const TO_PARENT_LABEL = {
  pickup: '保護者が連れてくる（お迎えなし）',
  dropoff: '保護者が迎えに来る（送りなし）',
} as const

/** ボタンの書き込みと、下の画面（直す・⋯・確認）をまとめる */
export function useCheckController(
  accessToken: string,
  date: string,
  today: string,
  onChanged: () => void,
  canManage: boolean
): CheckController {
  const canPress = date === today
  const canUndoCheck = (check: CheckView) => canPress && check.canUndo && (canManage || check.byMe)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [recent, setRecent] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!error) return
    const t = setTimeout(() => setError(null), 5000)
    return () => clearTimeout(t)
  }, [error])

  // 二重送信を止める（state の busy は次の描画まで変わらないので、すばやい2回押しは ref で止める）
  const inFlight = useRef(false)
  const post = async (busyKey: string, body: Record<string, unknown>): Promise<boolean> => {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(busyKey)
    setError(null)
    try {
      const r = await fetch('/api/liff/staff/transport/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken, date, ...body }),
      })
      const json = (await r.json().catch(() => ({}))) as { error?: string }
      if (!r.ok) {
        setError(json.error ?? `保存できませんでした（${r.status}）`)
        onChanged()
        return false
      }
      onChanged()
      return true
    } catch {
      setError('通信できませんでした。電波のよい所でもう一度押してください')
      return false
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  const record: CheckController['record'] = (c, kind) => {
    const key = `${c.unitId}|${c.childId}|${kind}`
    void post(key, { action: 'record', childId: c.childId, unitId: c.unitId, kind }).then((ok) => {
      if (ok) setRecent((prev) => new Set(prev).add(key))
    })
  }
  const undo: CheckController['undo'] = (check) => {
    void post(check.id, { action: 'undo', checkId: check.id })
  }
  const openAdjust: CheckController['openAdjust'] = (check, name) => {
    // 時刻を直せるのは管理の担当だけ（予定の時刻の前に押してずれたときは、管理の担当が直す）
    if (!canPress || !canManage || !check.shownTime) return
    setSheet({ type: 'adjust', check, name, value: check.shownTime })
  }
  const openMenu: CheckController['openMenu'] = (c, direction) => {
    if (!canPress || !canManage) return
    setSheet({ type: 'menu', childId: c.childId, unitId: c.unitId, name: c.name, direction })
  }

  const close = () => { if (!busy) setSheet(null) }

  let body: ReactNode = null
  if (sheet?.type === 'adjust') {
    const label = CHECK_LABEL[sheet.check.kind]
    const step = (d: -5 | 5) => {
      const next = stepAdjustTime(sheet.value, d)
      if (next) setSheet({ ...sheet, value: next })
    }
    body = (
      <>
        <p className="text-sm font-bold text-gray-900">{sheet.name}さんの「{label}」時刻</p>
        <div className="flex items-center justify-center gap-3.5 mt-3">
          <button type="button" onClick={() => step(-5)} className="text-sm font-bold border-2 border-indigo-200 text-indigo-600 rounded-xl px-3 py-1.5 active:bg-indigo-50">
            − 5分
          </button>
          <span className="text-3xl font-extrabold text-gray-900 tabular-nums w-24 text-center">{sheet.value}</span>
          <button type="button" onClick={() => step(5)} className="text-sm font-bold border-2 border-indigo-200 text-indigo-600 rounded-xl px-3 py-1.5 active:bg-indigo-50">
            ＋ 5分
          </button>
        </div>
        <p className="text-[11px] text-gray-500 mt-2">
          {sheet.check.plannedTime
            ? `予定は ${sheet.check.plannedTime} です。違った日だけ直します`
            : '予定の時刻がなかったので、押した時刻を入れました。違ったら直します'}
        </p>
        {sheet.check.staffName && <p className="text-[10px] text-gray-400 mt-0.5">押した人：{sheet.check.staffName}</p>}
        <button
          type="button"
          disabled={!!busy}
          onClick={() =>
            void post(sheet.check.id, { action: 'adjust', checkId: sheet.check.id, time: sheet.value }).then((ok) => {
              if (ok) setSheet(null)
            })
          }
          className="mt-3 w-full rounded-xl bg-indigo-600 text-white font-bold py-2.5 text-[15px] disabled:opacity-50 flex items-center justify-center gap-1"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          この時刻にする
        </button>
      </>
    )
  } else if (sheet?.type === 'menu') {
    const s = sheet
    body = (
      <>
        <p className="text-sm font-bold text-gray-900">{s.name}さん</p>
        <p className="text-[11px] text-gray-500 mt-0.5">今日の急な変更</p>
        <div className="mt-3 space-y-2">
          <button
            type="button"
            onClick={() => setSheet({ type: 'absent', childId: s.childId, unitId: s.unitId, name: s.name, reason: '' })}
            className="w-full rounded-xl border-2 border-red-200 text-red-600 font-bold py-2.5 text-sm active:bg-red-50"
          >
            欠席にする
          </button>
          {s.direction && (
            <button
              type="button"
              onClick={() => setSheet({ type: 'toParent', childId: s.childId, unitId: s.unitId, name: s.name, direction: s.direction! })}
              className="w-full rounded-xl border-2 border-gray-200 text-gray-700 font-bold py-2.5 text-sm active:bg-gray-50"
            >
              {TO_PARENT_LABEL[s.direction]}
            </button>
          )}
        </div>
        <button type="button" onClick={close} className="mt-2 w-full py-2 text-sm text-gray-500">やめる</button>
      </>
    )
  } else if (sheet?.type === 'absent') {
    const s = sheet
    body = (
      <>
        <p className="text-sm font-bold text-gray-900">{s.name}さんを欠席にします</p>
        <p className="text-[11px] text-gray-500 mt-0.5">出席管理の欠席と同じになります。送迎と利用時間は空になります（取り消すと戻ります）</p>
        <input
          type="text"
          value={s.reason}
          maxLength={200}
          onChange={(e) => setSheet({ ...s, reason: e.target.value })}
          placeholder="理由（なくてもよい）例：発熱"
          className="mt-3 w-full rounded-xl border border-gray-300 px-3 py-2 text-sm"
        />
        <div className="flex gap-2 mt-3">
          <button type="button" onClick={close} className="flex-1 rounded-xl py-2.5 text-sm text-gray-500 border border-gray-200">やめる</button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() =>
              void post(`${s.unitId}|${s.childId}|absent`, {
                action: 'change', childId: s.childId, unitId: s.unitId, kind: 'absent', reason: s.reason,
              }).then((ok) => { if (ok) setSheet(null) })
            }
            className="flex-1 rounded-xl py-2.5 text-sm font-bold text-white bg-red-500 disabled:opacity-50 flex items-center justify-center gap-1"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            欠席にする
          </button>
        </div>
      </>
    )
  } else if (sheet?.type === 'toParent') {
    const s = sheet
    body = (
      <>
        <p className="text-sm font-bold text-gray-900">
          {s.name}さんの{s.direction === 'pickup' ? 'お迎え' : 'お送り'}をなしにします
        </p>
        <p className="text-[11px] text-gray-500 mt-0.5">
          {s.direction === 'pickup'
            ? '保護者が連れてきます。便から外れ、「送迎なし」の欄で「来た」を押せるようになります'
            : '保護者が迎えに来ます。便から外れ、「送迎なし」の欄で「帰った」を押せるようになります'}
        </p>
        <div className="flex gap-2 mt-3">
          <button type="button" onClick={close} className="flex-1 rounded-xl py-2.5 text-sm text-gray-500 border border-gray-200">やめる</button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() =>
              void post(`${s.unitId}|${s.childId}|to_parent`, {
                action: 'change', childId: s.childId, unitId: s.unitId,
                kind: s.direction === 'pickup' ? 'to_parent_pickup' : 'to_parent_dropoff',
              }).then((ok) => { if (ok) setSheet(null) })
            }
            className="flex-1 rounded-xl py-2.5 text-sm font-bold text-white bg-indigo-600 disabled:opacity-50 flex items-center justify-center gap-1"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            変える
          </button>
        </div>
      </>
    )
  }

  const sheets = (
    <>
      {body && (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/30" onClick={close} />
          <div className="absolute left-0 right-0 bottom-0 bg-white rounded-t-3xl shadow-2xl px-5 pt-4 pb-6 text-center">
            <button type="button" onClick={close} aria-label="閉じる" className="absolute right-3 top-3 p-1 text-gray-400">
              <X className="h-4 w-4" />
            </button>
            {body}
          </div>
        </div>
      )}
      {error && (
        <div className="fixed left-3 right-3 bottom-5 z-50 bg-gray-800 text-white rounded-2xl px-4 py-3 text-sm shadow-lg" role="alert">
          {error}
        </div>
      )}
    </>
  )

  return { canPress, canManage, canUndoCheck, busy, recent, record, undo, openAdjust, openMenu, sheets }
}

// =====================================================
// 部品
// =====================================================

const RECORD_COLOR: Record<RecordKind, string> = {
  pickup: 'bg-indigo-600',
  dropoff: 'bg-orange-600',
  arrive: 'bg-teal-700',
  leave: 'bg-teal-700',
}

/** まだ押していないときのボタン */
function PressButton({ ctl, target, kind, disabled }: {
  ctl: CheckController
  target: { childId: string; unitId: string }
  kind: RecordKind
  disabled?: boolean
}) {
  const key = `${target.unitId}|${target.childId}|${kind}`
  if (disabled) {
    return (
      <span className="text-sm font-extrabold rounded-xl px-3 py-1.5 bg-white text-gray-300 border-2 border-dashed border-gray-300 whitespace-nowrap">
        {CHECK_LABEL[kind]}
      </span>
    )
  }
  return (
    <button
      type="button"
      disabled={ctl.busy !== null}
      onClick={() => ctl.record(target, kind)}
      className={`text-sm font-extrabold rounded-xl px-3.5 py-1.5 text-white whitespace-nowrap shadow-sm active:opacity-80 disabled:opacity-60 ${RECORD_COLOR[kind]}`}
    >
      {ctl.busy === key ? <Loader2 className="h-4 w-4 animate-spin" /> : CHECK_LABEL[kind]}
    </button>
  )
}

/** 押したあとの緑の印（押すと時刻を直せる）と「取り消す」 */
function DoneMark({ ctl, check, name }: { ctl: CheckController; check: CheckView; name: string }) {
  return (
    <span className="flex flex-col items-end leading-tight">
      <button
        type="button"
        onClick={() => ctl.openAdjust(check, name)}
        disabled={!ctl.canPress || !ctl.canManage}
        className="text-[13px] font-extrabold text-emerald-700 bg-emerald-100 rounded-lg px-2.5 py-1 whitespace-nowrap"
      >
        ✓ {CHECK_LABEL[check.kind]} {check.shownTime}{check.adjusted && ' ✎'}
      </button>
      {/* 取り消せるのは、その子のいちばん新しいチェックだけ（古い順に戻すと記録が食い違う） */}
      {ctl.canUndoCheck(check) && (
        <button
          type="button"
          disabled={ctl.busy !== null}
          onClick={() => ctl.undo(check)}
          className="text-[10px] text-gray-500 underline mt-0.5"
        >
          {ctl.busy === check.id ? '取り消し中…' : '取り消す'}
        </button>
      )}
    </span>
  )
}

function MenuButton({ ctl, onClick }: { ctl: CheckController; onClick: () => void }) {
  // 欠席・送り迎えの変更は管理の担当だけ（サーバーでも止める）
  if (!ctl.canPress || !ctl.canManage) return null
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="欠席・保護者の送り迎え"
      className="p-1.5 -mr-1 rounded-lg text-gray-400 active:bg-gray-100"
    >
      <MoreHorizontal className="h-4 w-4" />
    </button>
  )
}

/** 便の子の1行 */
function TripChildRow({ ctl, c }: { ctl: CheckController; c: LiffTripChild }) {
  const kind: RecordKind = c.direction === 'pickup' ? 'pickup' : 'dropoff'
  return (
    <li className="flex items-center gap-2 py-2 min-h-[48px]">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-[15px] font-bold ${c.isAbsent ? 'text-gray-400 line-through' : 'text-gray-900'}`}>{c.name}</span>
          {c.isDaytime && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700">日中一時</span>}
        </div>
        {c.location && (
          <span className="flex items-center gap-0.5 text-[11px] text-gray-500 truncate">
            <MapPin className="h-3 w-3 shrink-0 text-gray-400" />
            <span className="truncate">{c.location}</span>
          </span>
        )}
      </div>
      <div className="ml-auto flex items-center gap-1.5 shrink-0">
        {c.isAbsent ? (
          <>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-50 text-red-500">欠席</span>
            {c.absentCheck && ctl.canUndoCheck(c.absentCheck) && (
              <button type="button" disabled={ctl.busy !== null} onClick={() => ctl.undo(c.absentCheck!)} className="text-[10px] text-gray-500 underline">
                取り消す
              </button>
            )}
          </>
        ) : c.check ? (
          <DoneMark ctl={ctl} check={c.check} name={c.name} />
        ) : ctl.canPress ? (
          <>
            <PressButton ctl={ctl} target={c} kind={kind} />
            <MenuButton ctl={ctl} onClick={() => ctl.openMenu(c, c.direction)} />
          </>
        ) : null}
      </div>
    </li>
  )
}

/**
 * 便のカード。variant 'all'＝全体の送迎（運転手・車・「自分」の札、押しずみの子はたたむ）、
 * 'mine'＝自分タブ（自分が運転する便だけ。車だけ出し、子は全員出す）
 */
export function TripCard({ ctl, trip, variant }: { ctl: CheckController; trip: LiffTransportTrip; variant: 'all' | 'mine' }) {
  const [open, setOpen] = useState(false)
  const dir = DIRECTION[trip.direction]
  const allAbsent = trip.children.every((c) => c.isAbsent)
  const present = trip.children.filter((c) => !c.isAbsent)
  const done = present.filter((c) => c.check)
  // 押しずみの子は「N人」としてたたむ（この画面で押したばかりの子は、取り消せるよう出したまま）
  const folded = variant === 'all'
    ? done.filter((c) => !ctl.recent.has(`${c.unitId}|${c.childId}|${c.direction}`) && !c.check?.adjusted)
    : []
  const shown = open ? trip.children : trip.children.filter((c) => !folded.includes(c))
  const label = trip.direction === 'pickup' ? '乗った' : '送った'
  // 管理の担当でない人は、自分が運転する便だけ押せる（ほかの便は表示だけ）
  const rowCtl = ctl.canManage || trip.isMine ? ctl : { ...ctl, canPress: false }

  return (
    <div
      className={`rounded-2xl shadow-sm px-4 py-3 border-2 ${
        trip.isMine ? 'bg-indigo-50 border-indigo-400' : 'bg-white border-transparent'
      } ${allAbsent ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center gap-2">
        <span className={`text-xs px-2 py-0.5 rounded font-semibold ${dir.color}`}>{dir.label}</span>
        <span className={`text-base font-bold ${trip.isConfirmed ? 'text-gray-900' : 'text-indigo-500'}`}>
          {trip.time ?? '時間未定'}
        </span>
        {!trip.isConfirmed && trip.time && <span className="text-[10px] text-indigo-400">予定</span>}
        {variant === 'mine' ? (
          trip.vehicleNames.length > 0 && (
            <span className="ml-auto flex items-center gap-1 text-xs text-gray-600">
              <Car className="h-3 w-3 text-gray-400" />
              {trip.vehicleNames.join('・')}
            </span>
          )
        ) : (
          trip.isMine && (
            <span className="ml-auto text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-600 text-white">自分</span>
          )
        )}
      </div>

      {variant === 'all' && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1.5 text-xs text-gray-600">
          <span className="flex items-center gap-1">
            <User className="h-3 w-3 text-gray-400" />
            {trip.driverNames.length > 0 ? trip.driverNames.join('・') : <span className="text-gray-400">ドライバー未定</span>}
          </span>
          {trip.vehicleNames.length > 0 && (
            <span className="flex items-center gap-1">
              <Car className="h-3 w-3 text-gray-400" />
              {trip.vehicleNames.join('・')}
            </span>
          )}
          {done.length > 0 && present.length > 0 && (
            <span className="font-bold text-emerald-700">{label} {done.length}/{present.length}人</span>
          )}
        </div>
      )}

      <ul className="mt-2 divide-y divide-gray-100 border-t border-gray-100">
        {shown.map((c) => (
          <TripChildRow key={`${c.unitId}|${c.childId}`} ctl={rowCtl} c={c} />
        ))}
      </ul>
      {folded.length > 0 && (
        <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-[11px] text-gray-500 underline">
          {open ? '押しずみの子をたたむ' : `押しずみ ${folded.length}人を見る`}
        </button>
      )}
    </div>
  )
}

/** 送迎なしの子の札。便に未登録の向きは見落とさないよう黄色で出す */
function noTransportLabel(c: LiffNoTransportEntry): { text: string; warn: boolean }[] {
  const tags: { text: string; warn: boolean }[] = []
  if (c.toParentPickup) tags.push({ text: '保護者が連れてくる（LINEで変更）', warn: false })
  if (c.toParentDropoff) tags.push({ text: '保護者が迎えに来る（LINEで変更）', warn: false })
  if (c.pickup === 'none' && c.dropoff === 'none') {
    if (!c.toParentPickup && !c.toParentDropoff) tags.push({ text: '行き・帰りとも送迎なし', warn: false })
  } else {
    if (c.pickup === 'none' && !c.toParentPickup) tags.push({ text: '行きは送迎なし', warn: false })
    if (c.dropoff === 'none' && !c.toParentDropoff) tags.push({ text: '帰りは送迎なし', warn: false })
  }
  if (c.pickup === 'unassigned') tags.push({ text: 'お迎えの予定あり・便に未登録', warn: true })
  if (c.dropoff === 'unassigned') tags.push({ text: 'お送りの予定あり・便に未登録', warn: true })
  return tags
}

/** 便に入っていない子の1行（来た・帰った） */
function NoTransportRow({ ctl, c, showCourse }: { ctl: CheckController; c: LiffNoTransportEntry; showCourse?: string }) {
  const needArrive = c.pickup !== 'trip'
  const needLeave = c.dropoff !== 'trip'
  const arrived = needArrive ? !!c.arrive : c.arrivedByTrip
  const undoChange = [c.toParentPickup, c.toParentDropoff].find((x) => x && ctl.canUndoCheck(x)) ?? null
  return (
    <li className="flex items-center gap-2 py-2 min-h-[48px]">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-[15px] font-bold ${c.isAbsent ? 'text-gray-400 line-through' : 'text-gray-900'}`}>{c.name}</span>
          {showCourse && <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">{showCourse}</span>}
        </div>
        <div className="flex flex-wrap gap-1 mt-0.5">
          {noTransportLabel(c).map((t) => (
            <span
              key={t.text}
              className={`flex items-center gap-0.5 text-[10px] ${t.warn ? 'px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold' : 'text-gray-500'}`}
            >
              {t.warn && <AlertTriangle className="h-3 w-3" />}
              {t.text}
            </span>
          ))}
          {undoChange && !c.isAbsent && (
            <button type="button" disabled={ctl.busy !== null} onClick={() => ctl.undo(undoChange)} className="text-[10px] text-gray-500 underline">
              変更を取り消す
            </button>
          )}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-1.5 shrink-0">
        {c.isAbsent ? (
          <>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-50 text-red-500">欠席</span>
            {c.absentCheck && ctl.canUndoCheck(c.absentCheck) && (
              <button type="button" disabled={ctl.busy !== null} onClick={() => ctl.undo(c.absentCheck!)} className="text-[10px] text-gray-500 underline">
                取り消す
              </button>
            )}
          </>
        ) : (
          <>
            {needArrive && (c.arrive
              ? <DoneMark ctl={ctl} check={c.arrive} name={c.name} />
              : ctl.canPress && <PressButton ctl={ctl} target={c} kind="arrive" />)}
            {needLeave && (c.leave
              ? <DoneMark ctl={ctl} check={c.leave} name={c.name} />
              : ctl.canPress && <PressButton ctl={ctl} target={c} kind="leave" disabled={!arrived} />)}
            {!c.arrive && !c.leave && <MenuButton ctl={ctl} onClick={() => ctl.openMenu(c, null)} />}
          </>
        )}
      </div>
    </li>
  )
}

/** 送迎なしの欄 */
export function NoTransportCard({ ctl, list, courseLabel }: {
  ctl: CheckController
  list: LiffNoTransportEntry[]
  /** 同じ子が2つのユニットに出るとき、区分の札を出すための名前 */
  courseLabel: (c: LiffNoTransportEntry) => string
}) {
  if (list.length === 0) return null
  // 管理の担当でない人には、送迎なしの欄は表示だけ（自分が押した変更の取り消しは出す）
  const rowCtl = ctl.canManage ? ctl : { ...ctl, canPress: false }
  const count = new Map<string, number>()
  for (const c of list) count.set(c.childId, (count.get(c.childId) ?? 0) + 1)
  return (
    <div className="rounded-2xl shadow-sm px-4 py-3 bg-white border-2 border-transparent">
      <div className="flex items-center gap-2">
        <span className="flex items-center gap-1 text-xs px-2 py-0.5 rounded font-semibold bg-gray-100 text-gray-600">
          <Home className="h-3 w-3" />
          送迎なし
        </span>
        <span className="text-xs text-gray-500">{list.length}人</span>
      </div>
      <p className="mt-1 text-[10px] text-gray-400">その日に来るけれど、送迎の便に入っていない子です</p>
      <ul className="mt-2 divide-y divide-gray-100 border-t border-gray-100">
        {list.map((c) => (
          <NoTransportRow
            key={`${c.unitId}|${c.childId}`}
            ctl={rowCtl}
            c={c}
            showCourse={(count.get(c.childId) ?? 0) > 1 ? courseLabel(c) : undefined}
          />
        ))}
      </ul>
      <p className="mt-1.5 text-[10px] text-gray-400">帰りに送迎がある子は、「帰った」の代わりにお送りの便で押します</p>
      {list.some((c) => c.pickup === 'unassigned' || c.dropoff === 'unassigned') && (
        <p className="mt-1 text-[10px] text-amber-700">
          「便に未登録」の子は、予定では送迎があります。管理画面の送迎管理で確かめてください
        </p>
      )}
    </div>
  )
}
