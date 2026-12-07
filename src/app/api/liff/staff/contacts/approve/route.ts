import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { resolveContactApprover } from '@/lib/line/contact-approver'
import { loadQuickApprovals } from '@/lib/parent-contact-quick'
import { PARENT_CONTACT_COLUMNS, type ParentContact } from '@/lib/parent-contact-schedule'
import { decideParentContact } from '@/lib/parent-contact-approval'

const adminClient = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
)

/**
 * スタッフ LINE の承認画面から、利用連絡を承認・非承認にする（2026-12-03）。
 *
 * 割り振り（区分と時間）は画面から受け取らず、ここでパソコンの承認画面と同じ決め方で
 * 組み立て直す。画面に出ていた内容（expected）と違っていたら承認しない
 * （開いている間にほかの人が直した・予定が変わった、などで違う内容が入るのを防ぐ）。
 */
export async function POST(req: NextRequest) {
  try {
    const { accessToken, id, decision, expected, reportedAt } = (await req.json()) as {
      accessToken?: string
      id?: string
      decision?: 'approved' | 'rejected'
      /** 画面に出ていた「承認すると入る時間」 */
      expected?: string
      /** 画面に出ていた連絡の送信時刻 */
      reportedAt?: string
    }
    if (!id) return NextResponse.json({ error: 'id が必要です' }, { status: 400 })
    if (decision !== 'approved' && decision !== 'rejected') {
      return NextResponse.json({ error: 'decision が正しくありません' }, { status: 400 })
    }

    const approver = await resolveContactApprover(adminClient, accessToken)
    if (!approver.ok) return NextResponse.json({ error: approver.error }, { status: approver.status })
    // 承認の履歴に「だれが」を残すため、ログイン用のアカウントがあるスタッフに限る
    if (!approver.userId) {
      return NextResponse.json(
        { error: 'ログイン用のアカウントがないスタッフは承認できません。システム管理者に頼んでください' },
        { status: 403 }
      )
    }

    const [item] = await loadQuickApprovals(adminClient, [id])
    if (!item) return NextResponse.json({ error: '連絡が見つかりません' }, { status: 404 })
    if (item.approvalStatus !== 'pending') {
      return NextResponse.json(
        { error: item.approvalStatus === 'approved' ? 'この連絡はもう承認されています' : 'この連絡はもう処理されています', status: item.approvalStatus },
        { status: 409 }
      )
    }
    if (item.status !== 'attending') {
      return NextResponse.json({ error: 'お休みの連絡は、パソコンの利用連絡の画面で処理してください' }, { status: 400 })
    }
    // 開いたあとに保護者が出し直していたら、中身が変わっているかもしれないので止める
    if (reportedAt !== undefined && reportedAt !== item.reportedAt) {
      return NextResponse.json({ error: '保護者が連絡を出し直しました。画面を開き直して確かめてください' }, { status: 409 })
    }
    // 予定が入っている日の変更を「受け入れできない」にすると、いまの予定ごと消えることがある。
    // LINE では受け付けず、パソコンの画面で処理してもらう
    if (decision === 'rejected' && item.current) {
      return NextResponse.json(
        { error: '予定が入っている日の変更を断るときは、パソコンの利用連絡の画面で処理してください（いまの予定ごと消えることがあるため）' },
        { status: 400 }
      )
    }
    if (decision === 'approved') {
      if (item.quickBlocked) return NextResponse.json({ error: item.quickBlocked }, { status: 400 })
      if (expected !== undefined && expected !== item.assignmentText) {
        return NextResponse.json(
          { error: `内容が変わりました（いま：${item.assignmentText}）。画面を開き直して確かめてください` },
          { status: 409 }
        )
      }
    }

    const { data: contactRaw, error: fetchError } = await adminClient
      .from('parent_attendance_contacts')
      .select(PARENT_CONTACT_COLUMNS)
      .eq('id', id)
      .single()
    if (fetchError || !contactRaw) return NextResponse.json({ error: '連絡が見つかりません' }, { status: 404 })
    const contact = contactRaw as unknown as ParentContact

    const result = await decideParentContact(
      adminClient,
      contact,
      approver.userId,
      decision,
      decision === 'approved' ? item.assignment : undefined,
      { onlyIfPending: true }
    )
    if (result.error) return NextResponse.json({ error: result.error }, { status: 500 })
    if (result.alreadyDecided) {
      return NextResponse.json({ error: 'ほかの人が先に処理しました。開き直してください' }, { status: 409 })
    }
    return NextResponse.json({ ok: true, warning: result.warning })
  } catch (err) {
    console.error('[liff/staff/contacts/approve]', err)
    return NextResponse.json({ error: 'サーバーエラー' }, { status: 500 })
  }
}
