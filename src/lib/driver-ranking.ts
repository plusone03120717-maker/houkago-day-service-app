import type { createClient } from '@/lib/supabase/server'

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>

/**
 * ドライバーの選択肢を「よく入る順」に並べるための点数。
 *
 * 過去の送迎記録（daily_attendance）で、その子のその送迎（お迎え／お送り、
 * 日中一時は別枠）によく入っている人ほど高くなる。自動で値を入れることはせず、
 * 選択肢の並び順にだけ使う。
 *
 * 2026-06〜09 の記録で検証した結果、子ども×方向の傾向に
 * 子ども全体・施設全体の傾向を少し足すのが最もよく当たった
 * （1位的中 約53%、上位2人に正解 約75%）。曜日で分けると記録が薄くなり
 * かえって外れる。タイムカードで絞っても改善しなかったため使っていない。
 *
 * 記録は新しいほど重く数える（2週間で半分）。担当が替わっても
 * 数回運転すれば新しい人が上に来る。
 */
export type TransportSlot = 'pickup' | 'dropoff' | 'daytime_pickup' | 'daytime_dropoff'

/** 児童×送迎枠ごとの、ドライバーID → 点数 */
export type DriverScores = Record<string, number>

const HALF_LIFE_DAYS = 14
/** これより古い記録は重みがほぼ0（0.3%未満）なので読まない */
const LOOKBACK_DAYS = 120
const WEIGHT_SAME_SLOT = 1
const WEIGHT_SAME_CHILD = 0.5
const WEIGHT_ALL = 0.3
/** 記録が1〜2回しかない傾向を強く信じすぎないための下駄 */
const SMOOTHING = 0.5

const SLOT_COLUMNS: Record<TransportSlot, string> = {
  pickup: 'pickup_driver_member_id',
  dropoff: 'dropoff_driver_member_id',
  daytime_pickup: 'daytime_pickup_driver_member_id',
  daytime_dropoff: 'daytime_dropoff_driver_member_id',
}

type Tally = Map<string, number>

export type DriverRanking = {
  scoresFor: (childId: string, slot: TransportSlot) => DriverScores
  /**
   * 最近30日に2回以上運転した人（送迎管理で名前のボタンを出す人）。
   * 並びは使わない（ボタンの並びはいつも名前順にするため）
   */
  regularDriverIds: string[]
}

/** キャッシュ保存用に JSON 化できる集計結果（当日の記録は含まない） */
export type DriverRankingSnapshot = {
  bySlot: Record<string, Record<string, number>>
  byChild: Record<string, Record<string, number>>
  all: Record<string, number>
  regularDriverIds: string[]
}

/** 名前のボタンを出す人を決める期間と回数 */
const REGULAR_DAYS = 30
const REGULAR_MIN_TIMES = 2

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
}

function add(map: Map<string, Tally>, key: string, driverId: string, w: number) {
  let t = map.get(key)
  if (!t) map.set(key, (t = new Map()))
  t.set(driverId, (t.get(driverId) ?? 0) + w)
}

function sharesFromRecord(t: Record<string, number> | undefined, weight: number, out: Map<string, number>) {
  if (!t) return
  let total = 0
  for (const v of Object.values(t)) total += v
  for (const [id, v] of Object.entries(t)) out.set(id, (out.get(id) ?? 0) + (weight * v) / (total + SMOOTHING))
}

/** 集計済みスナップショットから DriverRanking を復元する（キャッシュ利用時に使う） */
export function buildDriverRanking(snapshot: DriverRankingSnapshot): DriverRanking {
  return {
    scoresFor(childId, slot) {
      const out = new Map<string, number>()
      sharesFromRecord(snapshot.bySlot[`${childId}|${slot}`], WEIGHT_SAME_SLOT, out)
      sharesFromRecord(snapshot.byChild[childId], WEIGHT_SAME_CHILD, out)
      sharesFromRecord(snapshot.all, WEIGHT_ALL, out)
      return Object.fromEntries(out)
    },
    regularDriverIds: snapshot.regularDriverIds,
  }
}

/**
 * `date` より前の送迎記録を集計し、キャッシュ可能なスナップショットとして返す。
 * `throwOnError: true` のときは取得失敗を throw する（エラー結果をキャッシュしないため）。
 */
export async function fetchDriverRankingSnapshot(
  supabase: SupabaseServerClient,
  date: string,
  options?: { throwOnError?: boolean }
): Promise<DriverRankingSnapshot> {
  const cols = Object.values(SLOT_COLUMNS)
  const PAGE = 1000
  const page = (from: number, withCount: boolean) =>
    supabase
      .from('daily_attendance')
      .select(`id, child_id, date, ${cols.join(', ')}`, withCount ? { count: 'exact' } : undefined)
      .gte('date', addDays(date, -LOOKBACK_DAYS))
      .lt('date', date)
      .neq('status', 'absent')
      .or(cols.map((c) => `${c}.not.is.null`).join(','))
      .order('date')
      .order('id')
      .range(from, from + PAGE - 1)

  // 1回の取得は最大1000件まで。1ページ目で全件数を知り、残りのページは
  // 1枚ずつ待たずに同時に読む（120日分で数ページになり、順番に読むと往復が重なるため）
  const rows: Record<string, string | null>[] = []
  const first = await page(0, true)
  if (first.error) {
    if (options?.throwOnError) throw first.error
    // 並び順の補助なので、取れなくても画面は通常の名前順で動かす
    console.error('[driver-ranking] 送迎記録の取得に失敗しました', first.error)
  } else {
    rows.push(...((first.data ?? []) as unknown as Record<string, string | null>[]))
    const total = first.count ?? rows.length
    const rest = await Promise.all(
      Array.from({ length: Math.max(0, Math.ceil(total / PAGE) - 1) }, (_, i) => page((i + 1) * PAGE, false))
    )
    for (const r of rest) {
      if (r.error) {
        if (options?.throwOnError) throw r.error
        console.error('[driver-ranking] 送迎記録の取得に失敗しました', r.error)
        break
      }
      rows.push(...((r.data ?? []) as unknown as Record<string, string | null>[]))
    }
  }

  const bySlot = new Map<string, Tally>()
  const byChild = new Map<string, Tally>()
  const all: Tally = new Map()
  const recent = new Map<string, number>()
  const recentFrom = addDays(date, -REGULAR_DAYS)
  const lambda = Math.LN2 / HALF_LIFE_DAYS
  for (const r of rows) {
    const childId = r.child_id as string
    const w = Math.exp(-lambda * daysBetween(r.date as string, date))
    for (const [slot, col] of Object.entries(SLOT_COLUMNS)) {
      const driverId = r[col]
      if (!driverId) continue
      add(bySlot, `${childId}|${slot}`, driverId, w)
      add(byChild, childId, driverId, w)
      all.set(driverId, (all.get(driverId) ?? 0) + w)
      if ((r.date as string) >= recentFrom) recent.set(driverId, (recent.get(driverId) ?? 0) + 1)
    }
  }

  const mapOfMapsToRecord = (m: Map<string, Tally>): Record<string, Record<string, number>> => {
    const out: Record<string, Record<string, number>> = {}
    for (const [k, v] of m) out[k] = Object.fromEntries(v)
    return out
  }

  return {
    bySlot: mapOfMapsToRecord(bySlot),
    byChild: mapOfMapsToRecord(byChild),
    all: Object.fromEntries(all),
    regularDriverIds: [...recent].filter(([, n]) => n >= REGULAR_MIN_TIMES).map(([id]) => id),
  }
}

/**
 * `date` より前の送迎記録から点数表を作る。当日の記録は使わない
 * （選んだ直後に並びが入れ替わると、続けて選ぶときに迷うため）。
 */
export async function fetchDriverRanking(
  supabase: SupabaseServerClient,
  date: string
): Promise<DriverRanking> {
  return buildDriverRanking(await fetchDriverRankingSnapshot(supabase, date))
}

/**
 * 便に乗る児童の点数を足し合わせ、ドライバーを並べ替える。
 * 記録のある人を点数の高い順に、記録の無い人は元の順（名前順）で後ろに続ける。
 */
export function rankDrivers<T extends { id: string }>(
  drivers: T[],
  scoresList: (DriverScores | undefined)[]
): { frequent: T[]; others: T[] } {
  const total = new Map<string, number>()
  for (const scores of scoresList) {
    if (!scores) continue
    for (const [id, v] of Object.entries(scores)) total.set(id, (total.get(id) ?? 0) + v)
  }
  const frequent = drivers
    .filter((d) => (total.get(d.id) ?? 0) > 0)
    .sort((a, b) => (total.get(b.id) ?? 0) - (total.get(a.id) ?? 0))
  const others = drivers.filter((d) => !((total.get(d.id) ?? 0) > 0))
  return { frequent, others }
}
