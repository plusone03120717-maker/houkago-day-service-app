import type { SupabaseClient } from '@supabase/supabase-js'
import { verifyLineAccessToken } from '@/lib/line/verify-id-token'
import { findStaffByLineUserId } from '@/lib/line/liff-staff'
import { canEditOperations } from '@/lib/roles'
import { isRetiredOn } from '@/lib/retired'
import { getTodayJST } from '@/lib/utils'

/**
 * スタッフ LINE の承認画面を使ってよいスタッフか（2026-12-03 依頼主の決定）。
 *
 * 利用連絡の承認はふだんシステム管理者だけだが、「設定 → 利用連絡の LINE お知らせ」で
 * 受け取る人に選んだスタッフは、スタッフ LINE の画面からに限って承認できる。
 * システム管理者は選ばれていなくても使える。
 */
export type ContactApprover =
  | { ok: true; staffMemberId: string; userId: string | null; name: string; isSystemAdmin: boolean }
  | { ok: false; status: number; error: string }

export async function resolveContactApprover(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  accessToken: string | undefined
): Promise<ContactApprover> {
  if (!accessToken) return { ok: false, status: 400, error: 'accessToken が必要です' }
  let lineUserId: string
  try {
    lineUserId = await verifyLineAccessToken(accessToken)
  } catch {
    return { ok: false, status: 401, error: 'LINE のログインを確かめられませんでした。開き直してください' }
  }
  const staff = await findStaffByLineUserId(admin, lineUserId)
  if (!staff) return { ok: false, status: 404, error: 'スタッフとして登録されていません' }

  const { data: member } = await admin
    .from('staff_members')
    .select('receives_contact_notice, retired_at')
    .eq('id', staff.staffMemberId)
    .maybeSingle()
  const m = member as { receives_contact_notice?: boolean; retired_at?: string | null } | null
  // 退職した人は使えない（退職日の翌日から外す・@/lib/retired と同じ）
  if (isRetiredOn(m?.retired_at, getTodayJST())) {
    return { ok: false, status: 403, error: '退職したスタッフはこの画面を使えません' }
  }
  const chosen = !!m?.receives_contact_notice

  let isSystemAdmin = false
  if (staff.userId) {
    const { data: user } = await admin
      .from('users')
      .select('role, job_titles')
      .eq('id', staff.userId)
      .maybeSingle()
    const u = user as { role: string | null; job_titles: string[] | null } | null
    isSystemAdmin = canEditOperations(u?.role ?? null, u?.job_titles ?? null)
  }

  if (!chosen && !isSystemAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'この画面は「利用連絡の LINE お知らせ」を受け取るスタッフだけが使えます',
    }
  }
  return { ok: true, staffMemberId: staff.staffMemberId, userId: staff.userId, name: staff.name, isSystemAdmin }
}
