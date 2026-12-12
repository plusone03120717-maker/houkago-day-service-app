import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getTodayJST } from '@/lib/utils'
import { isRecordKind } from '@/lib/liff-check-rules'
import {
  adjustCheck,
  changeCheck,
  recordCheck,
  resolveCheckStaff,
  undoCheck,
  type CheckResult,
} from '@/lib/liff-check-server'

/**
 * スタッフ LINE の送迎画面のボタン（2026-12-09）。
 *  - action 'record'：乗った（pickup）・送った（dropoff）・来た（arrive）・帰った（leave）
 *  - action 'change'：欠席にする（absent）・保護者の送り迎えに変える（to_parent_pickup / to_parent_dropoff）
 *  - action 'adjust'：時刻を直す（checkId, time）
 *  - action 'undo'  ：取り消す（checkId）
 * 押せるのは在職中のスタッフ全員（運転手でなくても代わりに押せる）。今日（日本時間）の分だけ。
 * 決まりは @/lib/liff-check-rules、書き込みは @/lib/liff-check-server。
 */

const adminClient = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
)

const UUID_RE = /^[0-9a-f-]{36}$/i

type Body = {
  accessToken?: string
  action?: 'record' | 'change' | 'adjust' | 'undo'
  childId?: string
  unitId?: string
  date?: string
  kind?: string
  checkId?: string
  time?: string
  reason?: string
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Body
    const auth = await resolveCheckStaff(adminClient, body.accessToken, { checkChannel: true })
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const today = getTodayJST()

    let result: CheckResult
    if (body.action === 'record' || body.action === 'change') {
      if (!body.childId || !UUID_RE.test(body.childId) || !body.unitId || !UUID_RE.test(body.unitId)) {
        return NextResponse.json({ error: 'パラメータが不足しています' }, { status: 400 })
      }
      if (!body.date) return NextResponse.json({ error: 'パラメータが不足しています' }, { status: 400 })
      if (body.action === 'record') {
        if (!body.kind || !isRecordKind(body.kind)) {
          return NextResponse.json({ error: 'kind が正しくありません' }, { status: 400 })
        }
        result = await recordCheck(adminClient, auth.staff, {
          childId: body.childId, unitId: body.unitId, date: body.date, today, kind: body.kind,
        })
      } else {
        if (body.kind !== 'absent' && body.kind !== 'to_parent_pickup' && body.kind !== 'to_parent_dropoff') {
          return NextResponse.json({ error: 'kind が正しくありません' }, { status: 400 })
        }
        result = await changeCheck(adminClient, auth.staff, {
          childId: body.childId, unitId: body.unitId, date: body.date, today, kind: body.kind,
          reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : null,
        })
      }
    } else if (body.action === 'adjust') {
      if (!body.checkId || !UUID_RE.test(body.checkId) || !body.time) {
        return NextResponse.json({ error: 'パラメータが不足しています' }, { status: 400 })
      }
      result = await adjustCheck(adminClient, auth.staff, { checkId: body.checkId, time: body.time, today })
    } else if (body.action === 'undo') {
      if (!body.checkId || !UUID_RE.test(body.checkId)) {
        return NextResponse.json({ error: 'パラメータが不足しています' }, { status: 400 })
      }
      result = await undoCheck(adminClient, auth.staff, { checkId: body.checkId, today })
    } else {
      return NextResponse.json({ error: 'action が正しくありません' }, { status: 400 })
    }

    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[liff/staff/transport/check]', err)
    return NextResponse.json({ error: 'サーバーエラー' }, { status: 500 })
  }
}
