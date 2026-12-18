/**
 * 放デイの「明らかな入れ間違い」の点検（毎朝の予約 houkago-daily-obvious-check で使う）。
 * 第2版：2026-12-15 に作り直し（第1版は誤検知と見落としが多かった）。
 *
 *   node scripts/daily-obvious-check.mjs                        … 結果を標準出力に出すだけ
 *   node scripts/daily-obvious-check.mjs --out <JSON の場所>     … 秘書が読む JSON も書く（前回の JSON と比べた「変わったこと」つき）
 *   node scripts/daily-obvious-check.mjs --today 2026-12-14     … その日に動かしたつもりで調べる（試し用。今のデータを読む）
 *   node scripts/daily-obvious-check.mjs --prev <前回の JSON>    … --out なしで前回と比べたいとき
 *   node scripts/daily-obvious-check.mjs --out <JSON> --notify-line 成瀬友美
 *                                                              … まだ直っていない「急ぎ」をすべて、その職員へスタッフ用の公式 LINE で知らせる
 *   … --notify-line 成瀬友美 --notify-dry-run                   … 送らずに、送る文面だけを出す（試し用）
 *   node scripts/daily-obvious-check.mjs --out <JSON> --notify-desk 成瀬友美
 *                                                              … 同じ急ぎを、開発窓口の公式 LINE で番号つきで知らせる（2026-12-18 から本番はこちら）。
 *                                                                直し方が1つに決まる件には「変更する／変更しない」のボタンを付ける
 *                                                                （押したら Cloudflare の Webhook が直す・src/lib/dev-desk/check-actions.ts）。
 *                                                                --notify-dry-run で、送らずに文面とボタンだけを出す
 *
 * 本番のデータ（出席・連絡など）は読むだけで書き換えない。AI は使わず、決まった条件に当たるものだけを出す。
 * --notify-desk のときだけ、知らせた件を dev_desk_check_items に、送った文を dev_desk_messages に書く。
 * 外へ送るのは --notify-line／--notify-desk を付けたときの LINE の1通だけ（2026-12-15 依頼主「明確な問題があったら
 * 公式アカウントの LINE で成瀬友美さんに知らせて」「対応していないものはすべて報告するように」）。
 * 直っていない急ぎは直るまで毎回入れる。初めてのものと前から残るものは、JSON の notice.notifiedIds で見分ける。
 *
 * ── 第1版から直したこと（2026-12-15・依頼主「点検について誤りが多いので、仕組みを精査して作り直して」）──
 *  1. 日中一時だけの日（basic_service=false）を「放デイの時間が空」と出していた（12/3・12/11 の2件は誤検知）。
 *     → 放デイの区分がある日だけ放デイの時間を見る。日中一時は日中一時の時間を別に見る。
 *  2. 請求が実際に使う時間を見ていなかった。請求は「請求の手入力の時刻 → 利用時間 → 来所・退所」の順に拾い、
 *     手入力で基本報酬を外した日は数えない（src/lib/billing/day-computation.ts の computeBillingDay）。
 *     → 同じ順で時間を決め、基本報酬を手で外した日は放デイの時間を見ない。
 *  3. 範囲が「14日前から」だったので、直っていない記録が毎日範囲の外へ落ち、件数が減って見えた（12/14→12/15 の 10→8件の1件）。
 *     → 今月の1日から（10日までは、締め前の前月分も）見る。前回の JSON と比べ、消えた件は理由（直った／範囲の外／記録が消えた／条件の見直し）を書く。
 *  4. 16:30〜16:30 を「終了が開始より前」と書いていた。→ 同じ時刻は「終了が開始と同じ」と書く。
 *  5. 同じ間違いを毎回生む元（利用スケジュールの時間の間違い）を見ていなかった（相澤さんの 16:30〜16:30 は3回とも計画から）。
 *     → 有効な利用スケジュールと特定日の上書きの時間も見る。
 *  6. 過ぎた日が「予定」のまま（請求に出ない）を見ていなかった。→ 請求のユニットだけ足した。
 *  7. 保護者の連絡は、同じ日に新しい連絡があれば新しい方で判断する（古い「利用」の承認でキャンセルを出さない）。
 *     承認したのに予定へ反映できなかった連絡（apply_error）も足した。
 *  ※ 欠席の連絡は「承認」ではなく「確認」で処理する。approval_status は欠席の連絡では使われず、いつも pending のまま。
 *
 * 条件を足す・減らすときは RULES の説明と、予約の SKILL.md（C:/Users/kaeru/.claude/t3-routines/houkago-daily-obvious-check/SKILL.md）の一覧の両方を直す。
 * 確かめ：node scripts/verify-daily-obvious-check.mjs（本番を読まない。作り物のデータで条件ごとに確かめる）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const VERSION = 2

// ───────── 小さな道具 ─────────
/** 時刻が入っているか（空・00:00 は入っていないとみなす。アプリの attendance-safeguards と同じ） */
export const has = (t) => typeof t === 'string' && t.length >= 5 && t.slice(0, 5) !== '00:00'
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5)
const hm = (t) => (has(t) ? t.slice(0, 5).replace(/^0/, '') : '空')
const firstTime = (...ts) => ts.find(has) ?? null
export const addDays = (d, n) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400e3).toISOString().slice(0, 10)
const dow = (d) => new Date(`${d}T12:00:00Z`).getUTCDay()
const wd = (d) => '日月火水木金土'[dow(d)]
export const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}（${wd(d)}）`
const ym = (d) => d.slice(0, 7)

/** その日の分の国保連請求の名前と締め（翌月10日） */
export function billingOf(date) {
  const y = +date.slice(0, 4)
  const m = +date.slice(5, 7)
  const nm = m === 12 ? 1 : m + 1
  return `${m}月分の国保連請求（締め ${nm}/10）`
}

/**
 * 出席の記録を見る範囲。
 * 今月の1日から。毎月10日（前月分の請求の締め）までは、前月の1日から。
 * 先は45日（予定の時間の間違い・保護者の連絡・送迎表のため）。
 */
export function windowFor(today) {
  const y = +today.slice(0, 4)
  const m = +today.slice(5, 7)
  const day = +today.slice(8, 10)
  const first = (yy, mm) => `${yy}-${String(mm).padStart(2, '0')}-01`
  const from = day <= 10 ? (m === 1 ? first(y - 1, 12) : first(y, m - 1)) : first(y, m)
  return { from, to: addDays(today, 45) }
}

// ───────── 条件 ─────────
/**
 * データ（本番から読んだもの）と今日の日付から、当たった項目を返す。DB には触らない（確かめのスクリプトからも呼ぶ）。
 *
 * data = {
 *   units: [{ id, name, is_billing_target }],
 *   children: [{ id, name }],
 *   attendance: daily_attendance の行（id・child_id・unit_id・date・status・basic_service・時刻の列・updated_at）,
 *   basicRecords: 基本報酬の billing_daily_records（child_id・unit_id・date・is_checked・billing_start_time・billing_end_time）,
 *   contacts: parent_attendance_contacts の行,
 *   reservations: usage_reservations（child_id・date・status）,
 *   plans: 有効な usage_plans,
 *   dateOverrides: これから先の usage_plan_date_overrides,
 *   schedules: これから先の transport_schedules, details: その transport_details,
 * }
 */
/** 本番にある試し用の子ども（「テスト 花子」「テスト 太郎」）。点検に出さない */
export const isTestChild = (name) => typeof name === 'string' && /^テスト[\s　]/.test(name)

export function findItems(data, today) {
  const { from, to } = windowFor(today)
  const tomorrow = addDays(today, 1)
  const in7 = addDays(today, 7)
  const unit = Object.fromEntries(data.units.map((u) => [u.id, u]))
  const childName = Object.fromEntries(data.children.map((c) => [c.id, c.name]))
  const testChild = new Set(data.children.filter((c) => isTestChild(c.name)).map((c) => c.id))
  data = {
    ...data,
    attendance: data.attendance.filter((a) => !testChild.has(a.child_id)),
    contacts: (data.contacts ?? []).filter((c) => !testChild.has(c.child_id)),
    plans: (data.plans ?? []).filter((p) => !testChild.has(p.child_id)),
    details: (data.details ?? []).filter((d) => !testChild.has(d.child_id)),
  }
  const nameOf = (id) => childName[id] || String(id).slice(0, 8)
  const basicRecord = new Map((data.basicRecords ?? []).map((r) => [`${r.child_id}|${r.unit_id}|${r.date}`, r]))

  const items = []
  const add = (o) =>
    items.push({
      id: `hk-${o.rule}-${o.key}`,
      rule: o.rule,
      level: o.level,
      date: o.date,
      child: o.child_id ? nameOf(o.child_id) : '',
      unit: o.unitName ?? null,
      what: o.what,
      fix: o.fix,
      billing: o.billing ?? null,
      recordId: o.recordId ?? null,
      table: o.table ?? null,
    })

  // ── 利用スケジュール（計画）の時間 ──
  // 計画の時間がおかしいと、その曜日の記録が作られるたびに同じ間違いが入る（相澤さん 12/7・12/9・12/14 の 16:30〜16:30）。
  // 予定を作るときの開始は「利用開始 → お迎え＋10分」、終了は「利用終了」（src/lib/schedule-defaults.ts）。
  // 終了が空の計画は帰りの時刻（dropoff_time）までと見て、開始がそれと同じか後なら間違いとする。
  const planWrongChildren = new Set()
  const planProblem = (src) => {
    const s = src.service_start_time
    const e = has(src.service_end_time) ? src.service_end_time : null
    const out = []
    if (has(s) && e && mins(s) >= mins(e)) {
      out.push(`放デイの利用時間が ${hm(s)}〜${hm(e)} で、終了が開始${mins(s) === mins(e) ? 'と同じ' : 'より前'}`)
    } else if (has(s) && !e && has(src.dropoff_time) && mins(s) >= mins(src.dropoff_time)) {
      out.push(`放デイの利用開始が ${hm(s)} で、帰りの時刻 ${hm(src.dropoff_time)} と${mins(s) === mins(src.dropoff_time) ? '同じ' : 'より後'}（利用終了は空）`)
    }
    if (src.daytime_support && has(src.daytime_support_start_time) && has(src.daytime_support_end_time) &&
        mins(src.daytime_support_start_time) >= mins(src.daytime_support_end_time)) {
      out.push(`日中一時の時間が ${hm(src.daytime_support_start_time)}〜${hm(src.daytime_support_end_time)} で、終了が開始より前`)
    }
    return out
  }
  const nextUseDate = (p) => {
    for (let i = 0; i <= 45; i++) {
      const d = addDays(today, i)
      if (d < p.start_date || (p.end_date && d > p.end_date)) continue
      if ((p.day_of_week ?? []).includes(dow(d))) return d
    }
    return null
  }
  const plansById = Object.fromEntries((data.plans ?? []).map((p) => [p.id, p]))
  for (const p of data.plans ?? []) {
    if (!p.is_active || (p.end_date && p.end_date < today)) continue
    const problems = planProblem(p)
    if (!problems.length) continue
    const next = nextUseDate(p)
    planWrongChildren.add(p.child_id)
    // 同じ子の記録に、同じ時間の間違いが実際に出ているか（裏づけとして添える）
    const seen = data.attendance
      .filter((a) => a.child_id === p.child_id && a.status !== 'absent' && has(a.service_start_time) && has(a.service_end_time) &&
        mins(a.service_start_time) >= mins(a.service_end_time))
      .map((a) => md(a.date))
    add({
      rule: 'plan-time', key: p.id.slice(0, 8), level: next && next <= in7 ? 'urgent' : 'week',
      date: next ?? p.start_date, child_id: p.child_id, unitName: unit[p.unit_id]?.name,
      what: `利用スケジュール「${p.name ?? ''}」（${(p.day_of_week ?? []).map((d) => '日月火水木金土'[d]).join('・')}曜）の${problems.join('。')}` +
        (seen.length ? `。この子の ${seen.join('・')} の記録も同じ形で入っている` : '') +
        (next ? `。次に使う日は ${md(next)}` : ''),
      fix: '利用スケジュールの画面で時間を直す。直すまでは、この曜日の予定が作られるたびに同じ間違いが入る',
      billing: '直さないと、作られる日ごとに出席の時間を手で直す手間が出る（直し忘れると請求に入らない）',
      recordId: p.id, table: 'usage_plans',
    })
  }
  for (const o of data.dateOverrides ?? []) {
    if (o.is_cancelled || o.date < today) continue
    const p = plansById[o.plan_id]
    if (!p) continue
    const merged = {
      service_start_time: o.service_start_time ?? p.service_start_time,
      service_end_time: o.service_end_time ?? p.service_end_time,
      dropoff_time: o.dropoff_time ?? p.dropoff_time,
      daytime_support: p.daytime_support,
      daytime_support_start_time: p.daytime_support_start_time,
      daytime_support_end_time: p.daytime_support_end_time,
    }
    // 計画そのものの間違いは上で1件にまとめるので、上書きで変えた日だけを出す
    if (!o.service_start_time && !o.service_end_time && !o.dropoff_time) continue
    const problems = planProblem(merged)
    if (!problems.length) continue
    add({
      rule: 'plan-time', key: `ov${String(o.id).slice(0, 8)}`, level: o.date <= in7 ? 'urgent' : 'week',
      date: o.date, child_id: p.child_id, unitName: unit[p.unit_id]?.name,
      what: `${md(o.date)} だけの予定の上書きで、${problems.join('。')}`,
      fix: '利用スケジュールのその日の上書きを直す',
      recordId: o.id, table: 'usage_plan_date_overrides',
    })
  }

  // ── 出席の記録 ──
  for (const a of data.attendance) {
    if (a.date < from || a.date > to) continue
    if (a.status === 'absent' || a.status === 'cancelled') continue
    const u = unit[a.unit_id]
    const billingUnit = !!u?.is_billing_target
    const past = a.date < today
    const base = { child_id: a.child_id, unitName: u?.name, date: a.date, recordId: a.id, table: 'daily_attendance' }
    const key = a.id.slice(0, 8)

    // 過ぎた日が「予定」のまま：請求は出席・欠席だけを数えるので、その日は請求に出ない
    if (past && a.status === 'scheduled') {
      if (billingUnit) {
        add({ ...base, rule: 'past-scheduled', key, level: 'urgent',
          what: '過ぎた日なのに、出席も欠席も付いていない（「予定」のまま）',
          fix: '出席管理でその日を開き、出席か欠席を付ける（来ていなければ欠席）',
          billing: `出席・欠席が付くまで ${billingOf(a.date)}に出ない` })
      }
      continue
    }

    // 放デイ（児発）の時間。日中一時だけの日（basic_service=false）は見ない
    const basicDay = a.basic_service !== false
    const rec = basicRecord.get(`${a.child_id}|${a.unit_id}|${a.date}`)
    const basicExcluded = rec && rec.is_checked === false // 請求の画面で基本報酬を手で外した日
    if (basicDay && !basicExcluded) {
      const s = firstTime(rec?.billing_start_time, a.service_start_time, a.check_in_time)
      const e = firstTime(rec?.billing_end_time, a.service_end_time, a.check_out_time)
      if (past && a.status === 'attended') {
        if (!billingUnit) {
          // プログラミング・英会話は請求に関係しないので見ない
        } else if (!s || !e) {
          const daytimeFilled = a.daytime_support && has(a.daytime_support_start_time) && has(a.daytime_support_end_time)
          add({ ...base, rule: 'time-missing', key, level: 'urgent',
            what: `出席なのに放デイの利用時間が入っていない（開始 ${hm(s)}・終了 ${hm(e)}）` +
              (daytimeFilled ? `。日中一時の時間（${hm(a.daytime_support_start_time)}〜${hm(a.daytime_support_end_time)}）は入っている` : ''),
            fix: daytimeFilled
              ? '日中一時だけの日なら、出席管理で放デイの区分を外す。放デイも使ったなら放デイの時間を入れる'
              : '出席管理で利用時間を入れる（来ていなかったなら欠席にする）',
            billing: `このままだと ${billingOf(a.date)}に入らない` })
        } else if (mins(s) >= mins(e)) {
          add({ ...base, rule: 'time-reversed', key, level: 'urgent',
            what: `利用時間が ${hm(s)}〜${hm(e)} で、終了が開始${mins(s) === mins(e) ? 'と同じ' : 'より前'}`,
            fix: '現場に実際の時間を確かめて、出席管理で直す',
            billing: `このままだと ${billingOf(a.date)}に入らない（0分の扱い）` })
        } else if (mins(e) - mins(s) > 600) {
          add({ ...base, rule: 'time-too-long', key, level: 'urgent',
            what: `利用時間が ${hm(s)}〜${hm(e)}（${Math.round((mins(e) - mins(s)) / 6) / 10}時間）で、10時間をこえている`,
            fix: '現場に実際の時間を確かめて、出席管理で直す',
            billing: `このままだと ${billingOf(a.date)}で時間の区分・延長の加算がまちがう` })
        } else if (mins(e) - mins(s) < 30) {
          add({ ...base, rule: 'time-too-short', key, level: 'week',
            what: `出席の利用時間が ${hm(s)}〜${hm(e)}（${mins(e) - mins(s)}分）で、30分に足りない`,
            fix: '実際の時間を確かめる。本当に30分未満なら、そのままでよい',
            billing: `30分未満の日は ${billingOf(a.date)}に入らない` })
        }
      } else if (!past || a.status === 'scheduled') {
        // 今日・これから先の予定：開始・終了がそろっていて、終了が開始と同じか前のものだけ
        const ss = a.service_start_time
        const se = a.service_end_time
        if (has(ss) && has(se) && mins(ss) >= mins(se) && !planWrongChildren.has(a.child_id)) {
          add({ ...base, rule: 'time-reversed', key, level: a.date <= tomorrow ? 'urgent' : 'week',
            what: `${a.date === today ? '今日' : 'これから先'}の予定の利用時間が ${hm(ss)}〜${hm(se)} で、終了が開始${mins(ss) === mins(se) ? 'と同じ' : 'より前'}`,
            fix: '予定の時間を直す（当日に実際の時間を入れるときでもよい）' })
        }
      }
    }

    // 日中一時の時間（料金は時間の長さで決まる・src/lib/billing/daytime-add.ts）
    if (a.daytime_support) {
      const ds = a.daytime_support_start_time
      const de = a.daytime_support_end_time
      if (past && a.status === 'attended') {
        if (!has(ds) || !has(de)) {
          add({ ...base, rule: 'daytime-missing', key, level: 'urgent',
            what: `出席の日中一時の時間が入っていない（開始 ${hm(ds)}・終了 ${hm(de)}）`,
            fix: '出席管理で日中一時の開始と終了を入れる（日中一時を使っていなければ日中一時を外す）',
            billing: '日中一時の料金は時間の長さで決まるので、このままだと料金が決まらない' })
        } else if (mins(ds) >= mins(de)) {
          add({ ...base, rule: 'daytime-reversed', key, level: 'urgent',
            what: `日中一時の時間が ${hm(ds)}〜${hm(de)} で、終了が開始${mins(ds) === mins(de) ? 'と同じ' : 'より前'}`,
            fix: '現場に実際の時間を確かめて、出席管理で直す',
            billing: '日中一時の料金は時間の長さで決まるので、このままだと料金がまちがう' })
        }
      } else if (has(ds) && has(de) && mins(ds) >= mins(de) && !planWrongChildren.has(a.child_id)) {
        add({ ...base, rule: 'daytime-reversed', key, level: a.date <= tomorrow ? 'urgent' : 'week',
          what: `予定の日中一時の時間が ${hm(ds)}〜${hm(de)} で、終了が開始${mins(ds) === mins(de) ? 'と同じ' : 'より前'}`,
          fix: '予定の時間を直す' })
      }
      // 朝の日中一時（放デイ＋日中一時の日だけ・src/lib/daytime-morning.ts）
      const ms = a.daytime_morning_start_time
      const me = a.daytime_morning_end_time
      if (basicDay && (has(ms) || has(me))) {
        if (has(ms) !== has(me)) {
          add({ ...base, rule: 'morning-partial', key, level: past ? 'urgent' : 'week',
            what: `朝の日中一時の時間が片方だけ入っている（開始 ${hm(ms)}・終了 ${hm(me)}）`,
            fix: '出席管理で朝の日中一時の開始と終了を両方入れる（使っていなければ両方消す）' })
        } else if (mins(ms) >= mins(me)) {
          add({ ...base, rule: 'morning-reversed', key, level: past ? 'urgent' : 'week',
            what: `朝の日中一時の時間が ${hm(ms)}〜${hm(me)} で、終了が開始${mins(ms) === mins(me) ? 'と同じ' : 'より前'}`,
            fix: '現場に実際の時間を確かめて、出席管理で直す' })
        }
      }
    }
  }

  // ── 保護者の連絡 ──
  // 欠席の連絡は「確認」で処理する（is_new が false になる）。利用の連絡は「承認」（approval_status）。
  const contacts = (data.contacts ?? []).filter((c) => c.date >= from)
  for (const p of contacts) {
    // 今日・明日の分がまだ処理されていない
    const waiting = p.status === 'absent' ? p.is_new : p.approval_status === 'pending'
    if (waiting && p.date >= today && p.date <= tomorrow) {
      add({ rule: 'contact-waiting', key: p.id.slice(0, 8), level: 'urgent', date: p.date, child_id: p.child_id,
        what: `${p.date === today ? '今日' : '明日'}の分の${p.status === 'absent' ? '欠席' : '利用'}の連絡が、まだ処理されていない`,
        fix: '保護者の連絡の画面で処理する（処理できるのはシステム管理者）',
        recordId: p.id, table: 'parent_attendance_contacts' })
    }
    // 処理したのに予定へ反映できなかった
    const handled = p.status === 'absent' ? !p.is_new : p.approval_status === 'approved'
    if (handled && p.apply_error) {
      add({ rule: 'contact-not-applied', key: p.id.slice(0, 8), level: p.date <= in7 ? 'urgent' : 'week', date: p.date,
        child_id: p.child_id,
        what: `${p.status === 'absent' ? '欠席' : '利用'}の連絡を処理したのに、予定に反映できていない（${p.apply_error}）`,
        fix: '保護者の連絡の画面の「もう一度反映する」か、利用状況・出席管理で直す',
        recordId: p.id, table: 'parent_attendance_contacts' })
    }
  }
  // 承認ずみの利用の連絡なのに、予約がキャンセル（同じ日のいちばん新しい連絡で判断する）
  const latest = new Map()
  for (const p of contacts) {
    const k = `${p.child_id}|${p.date}`
    const cur = latest.get(k)
    if (!cur || (p.reported_at ?? '') > (cur.reported_at ?? '')) latest.set(k, p)
  }
  const resBy = new Map((data.reservations ?? []).map((r) => [`${r.child_id}|${r.date}`, r.status]))
  const cancelledBy = {}
  for (const p of latest.values()) {
    if (p.date < today) continue
    if (p.status === 'attending' && p.approval_status === 'approved' && resBy.get(`${p.child_id}|${p.date}`) === 'cancelled') {
      ;(cancelledBy[p.child_id] ??= []).push(p.date)
    }
  }
  for (const [child_id, dates] of Object.entries(cancelledBy)) {
    dates.sort()
    add({ rule: 'approved-cancelled', key: child_id.slice(0, 8), level: dates[0] <= in7 ? 'urgent' : 'week', date: dates[0], child_id,
      what: `保護者の利用の連絡は承認ずみなのに、予約がキャンセルになっている日が${dates.length}日ある（${dates.map(md).join('・')}）。保護者の画面は「承認しました」のまま`,
      fix: '来るのか来ないのかを確かめて、利用状況で予約を戻すか、保護者に知らせる', table: 'usage_reservations' })
  }

  // ── 送迎表（今日から先）：同じ便に同じ子が2行 ──
  const sched = Object.fromEntries((data.schedules ?? []).map((s) => [s.id, s]))
  const seen = {}
  for (const d of data.details ?? []) (seen[`${d.schedule_id}|${d.child_id}`] ??= []).push(d)
  for (const rows of Object.values(seen)) {
    if (rows.length < 2) continue
    const s = sched[rows[0].schedule_id]
    if (!s) continue
    add({ rule: 'transport-duplicate', key: rows[0].id.slice(0, 8), level: 'week', date: s.date, child_id: rows[0].child_id,
      unitName: unit[s.unit_id]?.name,
      what: `送迎表の${s.direction === 'pickup' ? '迎え' : s.direction === 'dropoff' ? '送り' : ''}の便に、同じ子の行が${rows.length}つある`,
      fix: '送迎管理で余分な行を外す', recordId: rows[0].id, table: 'transport_details' })
  }

  items.sort((a, b) => (a.level === b.level ? a.date.localeCompare(b.date) || a.id.localeCompare(b.id) : a.level === 'urgent' ? -1 : 1))
  return items
}

// ───────── 前回との比べ ─────────
/**
 * 前回の JSON にあって今回ない項目に、消えた理由を付ける。
 * 件数が減ったときに「直った」と決めつけないため（12/15 に、範囲の外に落ちただけの1件を「減った」と報告した）。
 *   fixed        … 記録が前回のあとに書き換えられ、条件に当たらなくなった
 *   deleted      … 記録が消えた（欠席の処理・予定の削除など）
 *   out_of_range … 点検の範囲の外になった（前月分の締めが過ぎた・日付が過ぎた連絡など）。直ったかは見ていない
 *   rule_changed … 記録は変わっていないが、点検の条件を直したので当たらなくなった（前回は誤検知）
 *   other        … 記録は変わっていないが、関係するもの（請求の手入力・連絡の処理・計画など）で当たらなくなった
 */
export function compareWithPrevious(prev, items, data, today) {
  if (!prev || !Array.isArray(prev.items)) return null
  const { from } = windowFor(today)
  const nowIds = new Set(items.map((i) => i.id))
  const prevIds = new Set(prev.items.map((i) => i.id))
  const prevAt = prev.atText ? new Date(`${prev.atText.replace(' ', 'T')}:00+09:00`) : null
  const attById = new Map(data.attendance.map((a) => [a.id, a]))
  const attByPrefix = new Map(data.attendance.map((a) => [a.id.slice(0, 8), a]))
  const sameVersion = prev.version === VERSION
  const gone = []
  for (const p of prev.items) {
    if (nowIds.has(p.id)) continue
    let reason
    const attendanceRule = /^(time-|daytime-|morning-|past-scheduled)/.test(p.rule)
    const rec = attendanceRule
      ? (p.recordId ? attById.get(p.recordId) : attByPrefix.get(p.id.split('-').pop()))
      : null
    if (p.date && p.date < from && attendanceRule) reason = 'out_of_range'
    else if (attendanceRule && !rec) reason = 'deleted'
    else if (rec && prevAt && rec.updated_at && new Date(rec.updated_at) > prevAt) reason = 'fixed'
    else if (!sameVersion) reason = 'rule_changed'
    else if (!attendanceRule && p.date && p.date < today && /contact|cancelled/.test(p.rule)) reason = 'out_of_range'
    else reason = 'other'
    gone.push({ id: p.id, rule: p.rule, date: p.date, child: p.child, unit: p.unit, what: p.what, reason, reasonText: REASON_TEXT[reason] })
  }
  return {
    since: prev.atText ?? null,
    previousCount: prev.count ?? null,
    added: items.filter((i) => !prevIds.has(i.id)).map((i) => i.id),
    gone,
  }
}
export const REASON_TEXT = {
  fixed: '記録が直された',
  deleted: '記録が消えた（欠席の処理・予定の削除など）',
  out_of_range: '点検の範囲の外になった（直ったかは見ていない）',
  rule_changed: '点検の条件を直したので対象外になった（前回は誤検知）',
  other: '記録は変わっていないが、関係する入力（請求の手入力・連絡の処理・計画など）で当たらなくなった',
}

// ───────── LINE のお知らせ ─────────
const LINE_PUSH_API = 'https://api.line.me/v2/bot/message/push'
const APP_URL = 'https://houkago.plus-one-naruse.com' // src/lib/production-url.ts と同じ
const NOTICE_MAX_ITEMS = 15 // LINE の1通は 5000 文字まで。多いときは残りを件数だけにする

/**
 * 今回知らせる項目を分ける。知らせるのは「急ぎ」だけで、まだ直っていないものは毎回すべて入れる
 * （2026-12-15 依頼主「対応していないものはすべて報告するように」）。
 *   fresh … 初めて知らせるもの（前に送った notice.notifiedIds にない）
 *   still … 前に知らせたのに、まだ直っていないもの
 * お知らせを始める前の JSON（notice がない）なら、今の急ぎはすべて fresh（友美さんへはまだ1件も届いていないため）。
 */
export function pickNoticeItems(items, prev) {
  const urgent = items.filter((i) => i.level === 'urgent')
  const known = new Set(Array.isArray(prev?.notice?.notifiedIds) ? prev.notice.notifiedIds : [])
  return { fresh: urgent.filter((i) => !known.has(i.id)), still: urgent.filter((i) => known.has(i.id)) }
}

/** 送る文面。急ぎが1件もなければ null */
export function noticeText(fresh, still, today) {
  const total = fresh.length + still.length
  if (!total) return null
  const lines = [
    `【放デイ 出席の点検】${md(today)}`,
    `まだ直っていない急ぎの入れ間違いが ${total}件 あります` + (fresh.length && still.length ? `（うち初めてのお知らせ ${fresh.length}件）。` : '。'),
  ]
  let shown = 0
  const section = (title, list) => {
    if (!list.length) return
    lines.push('', `■ ${title}（${list.length}件）`)
    for (const i of list) {
      if (shown >= NOTICE_MAX_ITEMS) break
      shown++
      lines.push('')
      lines.push(`・${md(i.date)} ${i.unit ? i.unit + ' ' : ''}${i.child || ''}`.trimEnd())
      lines.push(i.what)
      lines.push(`→ ${i.fix}`)
    }
  }
  section('初めてのお知らせ', fresh)
  section('前にお知らせして、まだ直っていないもの', still)
  if (total > shown) lines.push('', `ほか ${total - shown}件（アプリで確認してください）`)
  lines.push('', '直っていないものは、直るまで毎朝お知らせします。', `${APP_URL}/attendance`)
  return lines.join('\n').slice(0, 4900)
}

/** --notify-line の名前の職員（退職していない・LINE 連携ずみ）を本番から読む */
async function findStaff(env, name, today) {
  const norm = (s) => String(s ?? '').replace(/[\s　]/g, '')
  const KEY = env.SUPABASE_SERVICE_ROLE_KEY
  const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/staff_members?select=id,name,line_user_id,retired_at`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  })
  if (!r.ok) throw new Error(`職員の一覧を読めませんでした（${r.status}）`)
  const hit = (await r.json()).filter((s) => norm(s.name) === norm(name))
  if (hit.length !== 1) throw new Error(`職員「${name}」が${hit.length ? '2人以上' : '見つかりません'}`)
  const s = hit[0]
  if (s.retired_at && s.retired_at <= today) throw new Error(`「${s.name}」さんは退職日を過ぎています`)
  if (!s.line_user_id) throw new Error(`「${s.name}」さんは LINE が連携されていません`)
  return s
}

/**
 * まだ直っていない急ぎをすべて LINE で知らせ、JSON に残す notice を返す。失敗しても点検そのものは止めない。
 * notifiedIds は「友美さんへ届いたことがあり、今も残っている急ぎ」（次の回の「初めて／前から」の見分けに使う）。
 * 送れなかったときは増やさない。
 */
async function notify({ env, name, dryRun, items, prev, today, atText }) {
  const { fresh, still } = pickNoticeItems(items, prev)
  const text = noticeText(fresh, still, today)
  const kept = still.map((i) => i.id)
  const base = { to: name, atText, freshIds: fresh.map((i) => i.id), stillIds: kept }
  if (!text) return { ...base, status: 'nothing', notifiedIds: [] }
  if (dryRun) return { ...base, status: 'dry_run', text, notifiedIds: kept }
  try {
    if (!env.LINE_CHANNEL_ACCESS_TOKEN) throw new Error('LINE_CHANNEL_ACCESS_TOKEN が .env.local にありません')
    const staff = await findStaff(env, name, today)
    const res = await fetch(LINE_PUSH_API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: staff.line_user_id, messages: [{ type: 'text', text }] }),
    })
    if (!res.ok) throw new Error(`LINE の送信に失敗（${res.status} ${(await res.text()).slice(0, 200)}）`)
    return { ...base, status: 'sent', text, notifiedIds: [...kept, ...fresh.map((i) => i.id)] }
  } catch (e) {
    return { ...base, status: 'failed', error: e instanceof Error ? e.message : String(e), text, notifiedIds: kept }
  }
}

// ───────── 開発窓口のボタン（--notify-desk） ─────────
/**
 * 直し方が1つに決まる件に付けるボタンの中身。決まらない件は null（文だけで知らせる）。
 * 押したときは src/lib/dev-desk/check-actions.ts が、知らせたときの値（expected）と今の値を比べてから直す。
 *   past-scheduled                 … 欠席にする
 *   time-missing・time-reversed     … 過ぎた日の出席で、その日に使う利用スケジュールの時間が1つに決まり、
 *                                    請求の手入力の時刻がないとき：その時間にする
 *   contact-waiting（利用）         … 承認する（スタッフ LINE の承認と同じ割り振り）
 *   contact-waiting（欠席）         … 欠席として記録する（利用連絡の画面の既定と同じ）
 *   contact-not-applied（利用）     … もう一度反映する
 */
export function buildAction(item, data, today) {
  if (['past-scheduled', 'time-missing', 'time-reversed'].includes(item.rule)) {
    const a = data.attendance.find((x) => x.id === item.recordId)
    if (!a) return null
    const expected = { status: a.status, updated_at: a.updated_at ?? null }
    if (item.rule === 'past-scheduled') {
      return { type: 'mark_absent', label: '欠席にする', desc: '欠席にします', attendanceId: a.id, expected }
    }
    if (a.status !== 'attended' || a.date >= today) return null
    const rec = (data.basicRecords ?? []).find((r) => r.child_id === a.child_id && r.unit_id === a.unit_id && r.date === a.date)
    if (rec && (has(rec.billing_start_time) || has(rec.billing_end_time))) return null
    const times = new Set()
    for (const p of data.plans ?? []) {
      if (p.child_id !== a.child_id || p.unit_id !== a.unit_id || !p.is_active) continue
      if (a.date < p.start_date || (p.end_date && a.date > p.end_date)) continue
      if (!(p.day_of_week ?? []).includes(dow(a.date))) continue
      if (has(p.service_start_time) && has(p.service_end_time) && mins(p.service_start_time) < mins(p.service_end_time)) {
        times.add(`${p.service_start_time.slice(0, 5)}|${p.service_end_time.slice(0, 5)}`)
      }
    }
    if (times.size !== 1) return null
    const [start, end] = [...times][0].split('|')
    return {
      type: 'set_service_time', label: `${hm(start)}〜${hm(end)}にする`,
      desc: `利用スケジュールの時間（${hm(start)}〜${hm(end)}）を入れます`,
      attendanceId: a.id, start: `${start}:00`, end: `${end}:00`, expected,
      basicRecord: { childId: a.child_id, unitId: a.unit_id, date: a.date },
    }
  }
  if (item.rule === 'contact-waiting' || item.rule === 'contact-not-applied') {
    const c = (data.contacts ?? []).find((x) => x.id === item.recordId)
    if (!c) return null
    const expected = { reported_at: c.reported_at ?? null }
    if (item.rule === 'contact-waiting') {
      return c.status === 'absent'
        ? { type: 'confirm_absent_contact', label: '欠席として記録する', desc: '欠席の連絡を確認して、欠席として記録します', contactId: c.id, expected }
        : { type: 'approve_contact', label: '承認する', desc: '利用の連絡を承認します（パソコンの承認画面と同じ割り振り）', contactId: c.id, expected }
    }
    if (c.status !== 'attending') return null
    return {
      type: 'reapply_contact', label: 'もう一度反映する', desc: '承認したときの割り振りで、予定にもう一度反映します',
      contactId: c.id, expected: { ...expected, apply_error: c.apply_error ?? null },
    }
  }
  return null
}

/** 番号つきの文面。rows は { no, item, action } */
export function deskNoticeText(rows, total, freshCount, today) {
  const lines = [
    `【放デイ 出席の点検】${md(today)}`,
    `まだ直っていない急ぎの入れ間違いが ${total}件 あります` + (freshCount && freshCount < total ? `（うち初めてのお知らせ ${freshCount}件）。` : '。'),
  ]
  for (const { no, item, action } of rows) {
    lines.push('', `${no}. ${md(item.date)} ${item.unit ? item.unit + ' ' : ''}${item.child || ''}`.trimEnd())
    lines.push(item.what)
    lines.push(`→ ${item.fix}`)
    if (action) lines.push(`［ボタン：${action.label}］`)
  }
  if (total > rows.length) lines.push('', `ほか ${total - rows.length}件（アプリで確認してください）`)
  lines.push(
    '',
    'ボタンの付いた件は、下のボタンで直せます。',
    'ボタンのない件も、「3番は14:30〜16:30にしてください」のように返事をすると、パソコンの Claude が直します。',
    '直っていないものは、直るまで毎朝お知らせします。',
    `${APP_URL}/attendance`
  )
  return lines.join('\n').slice(0, 4900)
}

/** ボタンの吹き出し（Flex のカルーセル。1つに12件まで） */
export function deskButtonMessages(rows) {
  const bubbles = rows
    .filter((r) => r.action && r.id)
    .map(({ no, item, action, id }) => ({
      type: 'bubble',
      size: 'kilo',
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          { type: 'text', text: `${no}番 ${md(item.date)} ${item.child || ''}`.trim(), weight: 'bold', size: 'sm', wrap: true },
          { type: 'text', text: item.what.slice(0, 160), size: 'xs', color: '#555555', wrap: true },
          { type: 'text', text: `「変更する」で${action.desc}`, size: 'xs', color: '#0b7a3e', wrap: true },
        ],
      },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          { type: 'button', style: 'primary', height: 'sm',
            action: { type: 'postback', label: action.label.slice(0, 20), data: `chk|${id}|y`, displayText: `${no}番：${action.label}` } },
          { type: 'button', style: 'secondary', height: 'sm',
            action: { type: 'postback', label: '変更しない', data: `chk|${id}|n`, displayText: `${no}番：変更しない` } },
        ],
      },
    }))
  const out = []
  for (let i = 0; i < bubbles.length && out.length < 4; i += 12) {
    const part = bubbles.slice(i, i + 12)
    out.push({ type: 'flex', altText: `出席の点検：ボタンで直せる件が${part.length}件あります`, contents: { type: 'carousel', contents: part } })
  }
  return out
}

/**
 * まだ直っていない急ぎを、開発窓口の LINE で番号つきで知らせる。失敗しても点検そのものは止めない。
 * 「変更しない」を押した件（dev_desk_check_items.status = declined）は、もう知らせない。
 * 前に知らせた件のボタンは、新しいお知らせを出すときに効かなくする（superseded）。
 */
async function notifyDesk({ env, name, dryRun, items, prev, today, atText, data }) {
  const URL_ = env.NEXT_PUBLIC_SUPABASE_URL
  const KEY = env.SUPABASE_SERVICE_ROLE_KEY
  const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }
  const rest = async (method, path, body, prefer) => {
    const r = await fetch(`${URL_}/rest/v1/${path}`, {
      method, headers: { ...H, ...(prefer ? { Prefer: prefer } : {}) }, body: body ? JSON.stringify(body) : undefined,
    })
    if (!r.ok) throw new Error(`${method} ${path.split('?')[0]}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const t = await r.text()
    return t ? JSON.parse(t) : null
  }
  const base = { to: name, via: 'dev-desk', atText, freshIds: [], stillIds: [] }
  try {
    const declined = new Set((await rest('GET', 'dev_desk_check_items?status=eq.declined&select=check_id')).map((r) => r.check_id))
    const picked = pickNoticeItems(items.filter((i) => !declined.has(i.id)), prev)
    const fresh = picked.fresh
    const still = picked.still
    const all = [...fresh, ...still]
    const kept = still.map((i) => i.id)
    Object.assign(base, { freshIds: fresh.map((i) => i.id), stillIds: kept, declinedIds: [...declined] })

    const norm = (s) => String(s ?? '').replace(/[\s　]/g, '')
    const members = (await rest('GET', 'dev_desk_members?status=eq.active&select=id,label,line_user_id')).filter((m) => norm(m.label) === norm(name))
    if (members.length !== 1) throw new Error(`開発窓口に「${name}」さんが${members.length ? '2人以上' : '登録されていません'}`)
    const member = members[0]

    const shown = all.slice(0, NOTICE_MAX_ITEMS)
    const todays = dryRun ? [] : await rest('GET', `dev_desk_check_items?notice_date=eq.${today}&select=no`)
    const startNo = todays.reduce((m, r) => Math.max(m, r.no), 0) + 1
    let rows = shown.map((item, i) => ({ no: startNo + i, item, action: buildAction(item, data, today) }))
    if (!all.length) {
      if (!dryRun) await rest('PATCH', 'dev_desk_check_items?status=eq.open', { status: 'superseded' })
      return { ...base, status: 'nothing', notifiedIds: [] }
    }
    const text = deskNoticeText(rows, all.length, fresh.length, today)
    if (dryRun) {
      return { ...base, status: 'dry_run', text, buttons: rows.filter((r) => r.action).map((r) => `${r.no}番：${r.action.label}`), notifiedIds: kept }
    }

    // 前のお知らせのボタンを効かなくしてから、今回の件を残す
    await rest('PATCH', 'dev_desk_check_items?status=eq.open', { status: 'superseded' })
    const inserted = await rest('POST', 'dev_desk_check_items', rows.map((r) => ({
      notice_date: today, no: r.no, member_id: member.id, check_id: r.item.id, rule: r.item.rule,
      record_table: r.item.table ?? null, record_id: r.item.recordId ?? null,
      summary: `${md(r.item.date)} ${r.item.unit ?? ''} ${r.item.child ?? ''}：${r.item.what} → ${r.item.fix}`.replace(/\s+/g, ' '),
      action: r.action,
    })), 'return=representation')
    const idByNo = new Map(inserted.map((r) => [r.no, r.id]))
    rows = rows.map((r) => ({ ...r, id: idByNo.get(r.no) }))

    const token = env.LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN
    if (!token) throw new Error('LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN が .env.local にありません')
    const messages = [{ type: 'text', text }, ...deskButtonMessages(rows)]
    const res = await fetch(LINE_PUSH_API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: member.line_user_id, messages }),
    })
    if (!res.ok) {
      const why = `LINE の送信に失敗（${res.status} ${(await res.text()).slice(0, 200)}）`
      await rest('PATCH', `dev_desk_check_items?notice_date=eq.${today}&status=eq.open`, { status: 'superseded', result: why })
      throw new Error(why)
    }
    // 送った文とボタンの LINE の ID を残す（友美さんが LINE のリプライで引用したとき、このお知らせへの返事とわかるように）
    const sent = await res.json().catch(() => null)
    const sentIds = (sent?.sentMessages ?? []).map((m) => m.id).filter(Boolean)
    await rest('POST', 'dev_desk_messages', {
      member_id: member.id, direction: 'out', kind: 'text', sender: 'check',
      text: text + (messages.length > 1 ? `\n（ボタン ${rows.filter((r) => r.action).length}件）` : ''),
      line_message_id: sentIds.length ? sentIds.join(' ') : null,
    })
    return {
      ...base, status: 'sent', text, buttons: rows.filter((r) => r.action).map((r) => `${r.no}番：${r.action.label}`),
      notifiedIds: [...kept, ...fresh.map((i) => i.id)],
    }
  } catch (e) {
    return { ...base, status: 'failed', error: e instanceof Error ? e.message : String(e), notifiedIds: base.stillIds ?? [] }
  }
}

// ───────── 本番から読む ─────────
/**
 * 鍵は .env.local から読む。見回り用の作業用コピー（C:/houkago-desk-runner）には .env.local がないので、
 * 環境変数 HOUKAGO_ENV → このスクリプトの1つ上 → F: の作業フォルダの順に探す。
 */
function envPath() {
  const candidates = [
    process.env.HOUKAGO_ENV,
    new URL('../.env.local', import.meta.url),
    'F:/放課後デイサービス管理アプリ/.env.local',
  ].filter(Boolean)
  const hit = candidates.find((c) => existsSync(c))
  if (!hit) throw new Error('.env.local が見つかりません')
  return hit
}

function readEnv() {
  return Object.fromEntries(
    readFileSync(envPath(), 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.includes('=') && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=')
        return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
      })
  )
}

async function loadData(today) {
  const env = readEnv()
  const URL_ = env.NEXT_PUBLIC_SUPABASE_URL
  const KEY = env.SUPABASE_SERVICE_ROLE_KEY
  const H = { apikey: KEY, Authorization: `Bearer ${KEY}` }
  // 読むだけ（GET）。1000件ずつ全部読む
  async function all(table, query) {
    let out = []
    for (let start = 0; ; start += 1000) {
      const r = await fetch(`${URL_}/rest/v1/${table}?${query}`, { headers: { ...H, Range: `${start}-${start + 999}` } })
      if (!r.ok) throw new Error(`${table}: ${r.status} ${await r.text()}`)
      const j = await r.json()
      out = out.concat(j)
      if (j.length < 1000) return out
    }
  }
  const { from, to } = windowFor(today)
  const [units, children, attendance, items, records, contacts, reservations, plans, dateOverrides, schedules] = await Promise.all([
    all('units', 'select=id,name,is_billing_target'),
    all('children', 'select=id,name'),
    all('daily_attendance',
      'select=id,child_id,unit_id,date,status,basic_service,service_start_time,service_end_time,check_in_time,check_out_time,' +
      'daytime_support,daytime_support_start_time,daytime_support_end_time,daytime_morning_start_time,daytime_morning_end_time,updated_at' +
      `&date=gte.${from}&date=lte.${to}`),
    all('billing_service_items', 'select=id,trigger_field'),
    all('billing_daily_records', `select=child_id,unit_id,date,service_item_id,is_checked,billing_start_time,billing_end_time&date=gte.${from}&date=lte.${today}`),
    all('parent_attendance_contacts', `select=id,child_id,date,status,approval_status,is_new,reported_at,apply_error&date=gte.${from}`),
    all('usage_reservations', `select=child_id,date,status&date=gte.${today}`),
    all('usage_plans', 'select=id,child_id,unit_id,name,is_active,start_date,end_date,day_of_week,pickup_time,dropoff_time,service_start_time,service_end_time,daytime_support,daytime_support_start_time,daytime_support_end_time&is_active=eq.true'),
    all('usage_plan_date_overrides', `select=id,plan_id,date,is_cancelled,pickup_time,dropoff_time,service_start_time,service_end_time&date=gte.${today}`),
    all('transport_schedules', `select=id,unit_id,date,direction&date=gte.${today}`),
  ])
  const basicIds = new Set(items.filter((i) => i.trigger_field === 'basic').map((i) => i.id))
  const basicRecords = records.filter((r) => basicIds.has(r.service_item_id))
  let details = []
  const ids = schedules.map((s) => s.id)
  for (let i = 0; i < ids.length; i += 80) {
    details = details.concat(await all('transport_details', `select=id,schedule_id,child_id&schedule_id=in.(${ids.slice(i, i + 80).join(',')})`))
  }
  return { units, children, attendance, basicRecords, contacts, reservations, plans, dateOverrides, schedules, details }
}

// ───────── 動かす ─────────
async function main() {
  const arg = (name) => {
    const i = process.argv.indexOf(name)
    return i > 0 ? process.argv[i + 1] : null
  }
  const jstNow = new Date(Date.now() + 9 * 3600e3)
  const today = arg('--today') ?? jstNow.toISOString().slice(0, 10)
  const atText = jstNow.toISOString().slice(0, 16).replace('T', ' ')
  const outPath = arg('--out')
  const prevPath = arg('--prev') ?? outPath

  const data = await loadData(today)
  const items = findItems(data, today)
  let prev = null
  if (prevPath && existsSync(prevPath)) {
    try { prev = JSON.parse(readFileSync(prevPath, 'utf8')) } catch { prev = null }
  }
  const changes = compareWithPrevious(prev, items, data, today)
  const { from, to } = windowFor(today)

  const result = {
    ok: true,
    version: VERSION,
    atText,
    today,
    range: {
      attendance: `${from}〜${to}`,
      note: '出席の記録は今月の1日から（毎月10日までは前月の1日から）。前の版の「14日前から」はやめた',
      contacts: `${from}〜`,
    },
    count: { urgent: items.filter((i) => i.level === 'urgent').length, week: items.filter((i) => i.level === 'week').length },
    items,
    changes,
  }
  const notifyName = arg('--notify-line')
  const deskName = arg('--notify-desk')
  if (deskName) {
    result.notice = await notifyDesk({
      env: readEnv(), name: deskName, dryRun: process.argv.includes('--notify-dry-run'), items, prev, today, atText, data,
    })
  } else if (notifyName) {
    result.notice = await notify({
      env: readEnv(), name: notifyName, dryRun: process.argv.includes('--notify-dry-run'), items, prev, today, atText,
    })
  }
  if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 1), 'utf8')

  console.log(`# 放デイ 明らかな間違いの点検（第${VERSION}版） ${atText}${arg('--today') ? `（${today} として）` : ''}`)
  console.log(`急ぎ ${result.count.urgent}件・今週中 ${result.count.week}件（出席の記録 ${from}〜${to}）`)
  for (const i of items) {
    console.log(`- [${i.level === 'urgent' ? '急ぎ' : '今週中'}] ${md(i.date)} ${i.unit ? i.unit + ' ' : ''}${i.child}：${i.what} → ${i.fix}`)
  }
  if (!items.length) console.log('- 見つかりませんでした')
  if (changes) {
    console.log(`## 前回（${changes.since}）から：新しく ${changes.added.length}件・消えた ${changes.gone.length}件`)
    for (const g of changes.gone) console.log(`- 消えた：${g.date ? md(g.date) : ''} ${g.unit ?? ''} ${g.child}（${g.rule}）→ ${g.reasonText}`)
  }
  const n = result.notice
  if (n) {
    const via = n.via === 'dev-desk' ? '開発窓口の LINE' : 'LINE'
    const label = {
      sent: `${n.to}さんへ${via}で急ぎ ${n.freshIds.length + n.stillIds.length}件を知らせた（初めて ${n.freshIds.length}件・前から ${n.stillIds.length}件）` +
        (n.buttons?.length ? `。ボタン ${n.buttons.length}件（${n.buttons.join('・')}）` : '') +
        (n.declinedIds?.length ? `。「変更しない」が押された ${n.declinedIds.length}件は知らせていない` : ''),
      nothing: `直っていない急ぎがないので、${n.to}さんへの LINE は送っていない`,
      dry_run: `試し（送っていない）。${n.to}さんへ送る文面：`,
      failed: `${n.to}さんへの LINE が送れなかった（${n.error}）。次の回にもう一度知らせる`,
    }[n.status]
    console.log(`## LINE のお知らせ：${label}`)
    if (n.status === 'dry_run') {
      console.log(n.text)
      if (n.buttons?.length) console.log(`（ボタン：${n.buttons.join('・')}）`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
