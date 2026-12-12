// スタッフ LINE の送迎チェックの便カード・送迎なしの欄を、LINE のログインなしで HTML に描いて目で確かめる。
//
//   npx tsx scripts/preview-liff-transport-check.tsx <ビルドの CSS> out.html
//
// CSS は npm run build のあとの build/static/chunks/*.css（Tailwind の出力）を渡す。データは仮のもの。

import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, writeFileSync } from 'node:fs'
import { TripCard, NoTransportCard, type CheckController } from '../src/app/liff/staff/schedule/transport-check'
import type { LiffTransportTrip, LiffNoTransportEntry } from '../src/lib/liff-transport'
import type { CheckView } from '../src/lib/liff-check-rules'

const css = readFileSync(process.argv[2], 'utf8')
const out = process.argv[3]

const ctl = (canPress: boolean): CheckController => ({
  canPress, canManage: true, canUndoCheck: (c) => canPress && c.canUndo, busy: null, recent: new Set(['u|a2|pickup']),
  record: () => {}, undo: () => {}, openAdjust: () => {}, openMenu: () => {}, sheets: null,
})
const cv = (kind: CheckView['kind'], t: string | null, adjusted = false): CheckView => ({ id: kind + t, kind, shownTime: t, plannedTime: t, adjusted, staffName: '佐藤', note: null, canUndo: true, byMe: true })
const kid = (id: string, name: string, dir: 'pickup' | 'dropoff', loc: string, extra: Partial<LiffTransportTrip['children'][0]> = {}) => ({
  childId: id, unitId: 'u', direction: dir, name, course: 'day' as const, time: '14:30', location: loc, isDaytime: false, isAbsent: false, check: null, absentCheck: null, ...extra,
})
const trips: LiffTransportTrip[] = [
  { key: '1', direction: 'pickup', time: '14:30', isConfirmed: true, driverNames: ['佐藤'], vehicleNames: ['ハイエース'], isMine: true, children: [
    kid('a1', '山田 さくら', 'pickup', '河口湖南小', { check: cv('pickup', '14:30') }),
    kid('a2', '鈴木 はると', 'pickup', '河口湖南小', { check: cv('pickup', '14:35', true) }),
    kid('a3', '田中 ゆい', 'pickup', '船津小', { isDaytime: true }),
    kid('a4', '高橋 そうた', 'pickup', '船津小', { isAbsent: true, absentCheck: cv('absent', null) }),
  ] },
  { key: '2', direction: 'dropoff', time: '17:00', isConfirmed: false, driverNames: ['中村'], vehicleNames: ['セレナ'], isMine: false, children: [
    kid('b1', '伊藤 みお', 'dropoff', '自宅（勝山）'),
  ] },
]
const nt = (id: string, name: string, extra: Partial<LiffNoTransportEntry>): LiffNoTransportEntry => ({
  childId: id, unitId: 'u', name, courses: ['day'], isAbsent: false, pickup: 'none', dropoff: 'none',
  arrive: null, leave: null, absentCheck: null, toParentPickup: null, toParentDropoff: null, arrivedByTrip: false, ...extra,
})
const noTransport = [
  nt('c1', '小林 れん', { arrive: cv('arrive', '15:10') }),
  nt('c2', '加藤 ひなた', {}),
  nt('c3', '吉田 こうき', { dropoff: 'trip', arrive: cv('arrive', '14:50') }),
  nt('c4', '松本 あおい', { arrive: cv('arrive', '13:30'), leave: cv('leave', '16:00') }),
  nt('c5', '井上 そら', { toParentPickup: cv('to_parent_pickup', null), dropoff: 'trip' }),
  nt('c6', '木村 りく', { pickup: 'unassigned' }),
]

const col = (title: string, body: string) => `<div style="width:400px"><h2 style="font:bold 16px sans-serif;margin:8px">${title}</h2><div class="bg-gray-100 p-3 space-y-2" style="min-height:600px">${body}</div></div>`
const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><style>${css}</style></head><body style="display:flex;gap:24px;padding:16px;background:#e5e7eb">
${col('全体の送迎（今日）', trips.map((t) => renderToStaticMarkup(<TripCard ctl={ctl(true)} trip={t} variant="all" />)).join('') + renderToStaticMarkup(<NoTransportCard ctl={ctl(true)} list={noTransport} courseLabel={() => 'デイ'} />))}
${col('自分（今日）', renderToStaticMarkup(<TripCard ctl={ctl(true)} trip={trips[0]} variant="mine" />))}
${col('全体（今日以外・表示だけ）', trips.map((t) => renderToStaticMarkup(<TripCard ctl={ctl(false)} trip={t} variant="all" />)).join('') + renderToStaticMarkup(<NoTransportCard ctl={ctl(false)} list={noTransport} courseLabel={() => 'デイ'} />))}
</body></html>`
writeFileSync(out, html)
console.log('wrote', out)
