import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getSessionUserId } from '@/lib/auth'
import { hasEditAccess } from '@/lib/require-admin'
import {
  PARENT_CONTACT_COLUMNS,
  checkUnitChoice,
  type ParentContact,
} from '@/lib/parent-contact-schedule'
import {
  validateAssignment,
  type ServiceAssignment,
} from '@/lib/parent-contact-service'
import { decideParentContact } from '@/lib/parent-contact-approval'

const STATUSES = ['pending', 'approved', 'rejected'] as const
type ApprovalStatus = (typeof STATUSES)[number]

// 利用（予約）連絡の承認/非承認を記録する。
// 承認・非承認したものは確認済み扱いにしてベルバッジから外す。
// pending に戻した場合は未確認へ戻し、再検討できるようにする。
//
// 承認したときは、その連絡を実際の利用予定（usage_reservations）へ反映する。
// 非承認・未承認に戻したときは、その反映を取り消す。
//
// サービス区分（放デイ / 日中一時 / 両方）は保護者ではなく施設が決めるので、
// 承認と同時に assignment として受け取る（@/lib/parent-contact-service）。
export async function POST(req: NextRequest) {
  try {
    const { id, approvalStatus, assignment } = await req.json() as {
      id?: string
      approvalStatus?: ApprovalStatus
      assignment?: ServiceAssignment
    }
    if (!id) return NextResponse.json({ error: 'id が必要です' }, { status: 400 })
    if (!approvalStatus || !STATUSES.includes(approvalStatus)) {
      return NextResponse.json({ error: 'approvalStatus が正しくありません' }, { status: 400 })
    }
    // 区分の不備は承認そのものを止める。中途半端な割り振りのまま予定に入れると
    // 出席管理・請求がどちらのサービスか判断できなくなるため
    if (approvalStatus === 'approved' && assignment) {
      const invalid = validateAssignment(assignment)
      if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })
    }

    const supabase = await createClient()
    const userId = await getSessionUserId()
    if (!userId) return NextResponse.json({ error: '認証が必要です' }, { status: 401 })
    // 施設長・スタッフは利用連絡を閲覧のみ。承認・処理はシステム管理者だけ（2026-11-12 依頼主）
    if (!(await hasEditAccess())) {
      return NextResponse.json({ error: '利用連絡の承認・処理はシステム管理者だけができます' }, { status: 403 })
    }

    const { data: contactRaw, error: fetchError } = await supabase
      .from('parent_attendance_contacts')
      .select(PARENT_CONTACT_COLUMNS)
      .eq('id', id)
      .single()
    if (fetchError || !contactRaw) {
      return NextResponse.json({ error: '連絡が見つかりません' }, { status: 404 })
    }
    const contact = contactRaw as unknown as ParentContact

    // 教室（英会話など）を選んで承認するときは、先にその教室へ入れられるかを確かめる。
    // 別の教室で予定が入っている日だと二重になるため、承認ごと止める
    if (approvalStatus === 'approved' && assignment?.unitId && contact.status === 'attending') {
      const problem = await checkUnitChoice(supabase, contact.child_id, contact.date, assignment.unitId)
      if (problem) return NextResponse.json({ error: problem }, { status: 400 })
    }

    // 承認・非承認の記録と予定への反映（スタッフ LINE の承認画面と同じ処理・@/lib/parent-contact-approval）
    const result = await decideParentContact(supabase, contact, userId, approvalStatus, assignment)
    if (result.error) return NextResponse.json({ error: result.error }, { status: 500 })

    return NextResponse.json({ ok: true, warning: result.warning })
  } catch (err) {
    console.error('[parent-contacts/approval]', err)
    return NextResponse.json({ error: 'サーバーエラー' }, { status: 500 })
  }
}
