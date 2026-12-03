import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { resolveContactApprover } from '@/lib/line/contact-approver'
import { loadQuickApprovals } from '@/lib/parent-contact-quick'
import { getTodayJST } from '@/lib/utils'

const adminClient = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
)

/**
 * スタッフ LINE の承認画面に出す利用連絡（2026-12-03）。
 * child を渡せばその子の、渡さなければ全員の、今日から先のまだ承認していない利用の連絡（最大70件）。
 * ids を渡したときはその連絡（処理ずみでも出す）。
 */
export async function POST(req: NextRequest) {
  try {
    const { accessToken, ids, child } = (await req.json()) as { accessToken?: string; ids?: string[]; child?: string }
    const approver = await resolveContactApprover(adminClient, accessToken)
    if (!approver.ok) return NextResponse.json({ error: approver.error }, { status: approver.status })

    const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v)
    let targetIds = (ids ?? []).filter(isUuid).slice(0, 70)
    if (targetIds.length === 0) {
      let q = adminClient
        .from('parent_attendance_contacts')
        .select('id')
        .eq('status', 'attending')
        .eq('approval_status', 'pending')
        .gte('date', getTodayJST())
        .order('date', { ascending: true })
        .limit(70)
      if (child && isUuid(child)) q = q.eq('child_id', child)
      const { data } = await q
      targetIds = ((data ?? []) as { id: string }[]).map((r) => r.id)
    }

    const items = await loadQuickApprovals(adminClient, targetIds)
    return NextResponse.json({ staffName: approver.name, isSystemAdmin: approver.isSystemAdmin, items })
  } catch (err) {
    console.error('[liff/staff/contacts]', err)
    return NextResponse.json({ error: 'サーバーエラー' }, { status: 500 })
  }
}
