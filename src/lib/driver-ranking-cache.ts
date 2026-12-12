import { unstable_cache } from 'next/cache'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import type { createClient } from '@/lib/supabase/server'
import {
  buildDriverRanking,
  fetchDriverRanking,
  fetchDriverRankingSnapshot,
  type DriverRanking,
  type DriverRankingSnapshot,
} from '@/lib/driver-ranking'

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>

/**
 * ドライバー順位（過去120日分の送迎実績から算出）を日付単位でキャッシュする。
 *
 * 当日の記録は使わない仕様（@/lib/driver-ranking）のため、同じ日付のあいだは
 * 画面を開くたびに120日分を全件スキャンし直す必要がない。
 * 過去日の修正が反映されるよう 1 時間ごとに再計算する。
 *
 * unstable_cache 内では cookies() を呼べないため service role クライアントを使う
 * （認証済みの管理画面からのみ呼ぶ）。未設定や取得失敗時は従来の経路へフォールバック。
 */
const getCachedSnapshot = unstable_cache(
  async (date: string): Promise<DriverRankingSnapshot> => {
    const admin = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } },
    )
    return fetchDriverRankingSnapshot(admin as unknown as SupabaseServerClient, date, {
      throwOnError: true,
    })
  },
  ['driver-ranking-v1'],
  { revalidate: 3600, tags: ['driver-ranking'] },
)

export async function fetchCachedDriverRanking(
  supabase: SupabaseServerClient,
  date: string,
): Promise<DriverRanking> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return fetchDriverRanking(supabase, date)
  }
  try {
    const snapshot = await getCachedSnapshot(date)
    return buildDriverRanking(snapshot)
  } catch (e) {
    console.error('[driver-ranking] キャッシュ取得に失敗したため直接取得します', e)
    return fetchDriverRanking(supabase, date)
  }
}
