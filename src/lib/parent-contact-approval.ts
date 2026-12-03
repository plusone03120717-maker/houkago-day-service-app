import type { SupabaseClient } from '@supabase/supabase-js'
import {
  applyParentContact,
  revertParentContact,
  type ParentContact,
} from '@/lib/parent-contact-schedule'
import type { ServiceAssignment } from '@/lib/parent-contact-service'
import { withParentChangeAck } from '@/lib/schedule-week-confirm-db'

export type ApprovalStatus = 'pending' | 'approved' | 'rejected'

/**
 * 利用連絡の承認・非承認・未承認に戻す、の本体。
 * パソコンの承認画面（/api/parent-contacts/approval）とスタッフ LINE の承認画面
 * （/api/liff/staff/contacts/approve）の両方から使う。権限の確認は呼ぶ側で済ませておく。
 *
 * 承認したときは、その連絡を実際の利用予定（usage_reservations）へ反映する。
 * 非承認・未承認に戻したときは、その反映を取り消す。
 * 反映に失敗しても承認の記録そのものは残し、理由を warning として返す
 * （スタッフが利用状況画面で手当てできるように）。
 */
export async function decideParentContact(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  contact: ParentContact,
  userId: string,
  approvalStatus: ApprovalStatus,
  assignment?: ServiceAssignment,
  opts: { onlyIfPending?: boolean } = {}
): Promise<{ error?: string; warning?: string; alreadyDecided?: boolean }> {
  let query = supabase
    .from('parent_attendance_contacts')
    .update({
      approval_status: approvalStatus,
      is_new: approvalStatus === 'pending',
      // 承認の履歴に「だれが・いつ」を出す。未承認に戻したときは消す
      reviewed_at: approvalStatus === 'pending' ? null : new Date().toISOString(),
      reviewed_by: approvalStatus === 'pending' ? null : userId,
    } as never)
    .eq('id', contact.id)
  // スタッフ LINE から呼ぶときは「まだ承認前のときだけ」書く。2人がほぼ同時に押しても、
  // 先に押した1人だけが反映まで進む（後の人は予定を二重に作ろうとして失敗しない）
  if (opts.onlyIfPending) query = query.eq('approval_status', 'pending')
  const { data: updated, error } = await query.select('id')
  if (error) return { error: error.message }
  if (opts.onlyIfPending && (updated ?? []).length === 0) return { alreadyDecided: true }

  // 承認は保護者が自分で頼んだ変更なので、週の予定の「確認ずみ」は崩さない
  // （@/lib/schedule-week-confirm-db）。非承認・未承認に戻して予定が元に戻るのは
  // 保護者の知らない変更なので包まず、「変更後まだ」にする
  const result =
    approvalStatus === 'approved'
      ? await withParentChangeAck(contact.child_id, contact.date, () =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          applyParentContact(supabase as any, contact, userId, assignment)
        )
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await revertParentContact(supabase as any, contact)

  // 反映できなかった理由を連絡に残す（承認の履歴と毎朝の入力チェックに出す）。
  // 利用の連絡を承認したときだけ。反映できた・非承認にした・未承認に戻したときは消す
  const applyError =
    approvalStatus === 'approved' && contact.status === 'attending' ? result.error ?? null : null
  const { error: markError } = await supabase
    .from('parent_attendance_contacts')
    .update({
      apply_error: applyError,
      apply_error_at: applyError ? new Date().toISOString() : null,
    } as never)
    .eq('id', contact.id)
  if (markError) console.error('[parent-contact-approval] apply_error', markError.message)

  return { warning: result.error }
}
