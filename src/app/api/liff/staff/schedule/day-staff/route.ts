import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { verifyLineAccessToken } from '@/lib/line/verify-id-token'
import { findStaffByLineUserId } from '@/lib/line/liff-staff'

/**
 * スタッフ LINE の「自分」の1日の画面に出す、その日の出勤者（見るだけ）。
 * 出どころは管理画面のシフト（staff_shifts）。「休み」「有休」の人は出さない。
 * 2026-12-17 スタッフの頼み「職員の今日の出勤者（シフトから）を LINE で見たい」。
 */

const adminClient = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
)

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export type DayStaff = {
  name: string
  shiftType: string
  startTime: string | null
  endTime: string | null
  isMe: boolean
}

type ShiftRow = { staff_id: string; shift_type: string; start_time: string | null; end_time: string | null }

export async function POST(req: NextRequest) {
  try {
    const { accessToken, date } = await req.json() as { accessToken?: string; date?: string }
    if (!accessToken || !date || !DATE_RE.test(date)) {
      return NextResponse.json({ error: 'パラメータが不足しています' }, { status: 400 })
    }

    const lineUserId = await verifyLineAccessToken(accessToken)
    const staff = await findStaffByLineUserId(adminClient, lineUserId)
    if (!staff) {
      return NextResponse.json({ error: 'スタッフが見つかりません' }, { status: 404 })
    }

    const { data: shiftData, error } = await adminClient
      .from('staff_shifts')
      .select('staff_id, shift_type, start_time, end_time')
      .eq('date', date)
      .not('shift_type', 'in', '(off,holiday)')
    if (error) throw error
    const shifts = (shiftData ?? []) as ShiftRow[]

    // 名前は staff_members（スタッフ LINE と同じ呼び名）。なければ users.name
    const ids = [...new Set(shifts.map((s) => s.staff_id))]
    const nameMap = new Map<string, string>()
    if (ids.length > 0) {
      const [memberRes, userRes] = await Promise.all([
        adminClient.from('staff_members').select('user_id, name').in('user_id', ids),
        adminClient.from('users').select('id, name').in('id', ids),
      ])
      for (const u of (userRes.data ?? []) as { id: string; name: string | null }[]) {
        if (u.name) nameMap.set(u.id, u.name)
      }
      for (const m of (memberRes.data ?? []) as { user_id: string; name: string | null }[]) {
        if (m.name) nameMap.set(m.user_id, m.name)
      }
    }

    const list: DayStaff[] = shifts
      .map((s) => ({
        name: nameMap.get(s.staff_id) ?? '（名前なし）',
        shiftType: s.shift_type,
        startTime: s.start_time ? s.start_time.slice(0, 5) : null,
        endTime: s.end_time ? s.end_time.slice(0, 5) : null,
        isMe: staff.userId === s.staff_id,
      }))
      .sort((a, b) => (a.startTime ?? '99:99').localeCompare(b.startTime ?? '99:99') || a.name.localeCompare(b.name, 'ja'))

    return NextResponse.json({ date, staff: list })
  } catch (err) {
    console.error('[liff/staff/schedule/day-staff]', err)
    return NextResponse.json({ error: 'サーバーエラー' }, { status: 500 })
  }
}
