/**
 * daily-obvious-check.mjs（第2版）の確かめ。本番は読まない。作り物のデータで条件を1つずつ確かめる。
 *   node scripts/verify-daily-obvious-check.mjs
 * どれかが外れたら終了コード 1。
 */
import { findItems, compareWithPrevious, windowFor, VERSION, pickNoticeItems, noticeText, buildAction, deskNoticeText, deskButtonMessages } from './daily-obvious-check.mjs'

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK ' : 'NG '} ${name}${ok ? '' : `  ${detail}`}`)
  if (!ok) failed++
}

const U1 = 'u-plus1', UJ = 'u-jihatsu', UP = 'u-prog'
const base = () => ({
  units: [
    { id: U1, name: 'プラスワン1', is_billing_target: true },
    { id: UJ, name: '児童発達支援', is_billing_target: true },
    { id: UP, name: 'プログラミング', is_billing_target: false },
  ],
  children: [{ id: 'c1', name: '子1' }, { id: 'c2', name: '子2' }],
  attendance: [], basicRecords: [], contacts: [], reservations: [], plans: [], dateOverrides: [], schedules: [], details: [],
})
const att = (o) => ({
  id: o.id ?? `a${Math.random().toString(16).slice(2, 10)}xxxxxxxx`, child_id: 'c1', unit_id: U1, date: '2026-12-03', status: 'attended',
  basic_service: true, service_start_time: null, service_end_time: null, check_in_time: null, check_out_time: null,
  daytime_support: false, daytime_support_start_time: null, daytime_support_end_time: null,
  daytime_morning_start_time: null, daytime_morning_end_time: null, updated_at: '2026-12-03T00:00:00Z', ...o,
})
const run = (d, today = '2026-12-15') => findItems(d, today)
const rules = (items) => items.map((i) => i.rule).sort().join(',')

// 1. 範囲
check('範囲：12/15 は 12/1 から', windowFor('2026-12-15').from === '2026-12-01')
check('範囲：12/10 は前月 11/1 から（締め前）', windowFor('2026-12-10').from === '2026-11-01')
check('範囲：1/5 は前年 12/1 から', windowFor('2027-01-05').from === '2026-12-01')

// 2. 日中一時だけの日（和光さん 12/3 の形）は放デイの時間を見ない
{
  const d = base()
  d.attendance = [att({ basic_service: false, daytime_support: true, daytime_support_start_time: '09:00:00', daytime_support_end_time: '16:00:00' })]
  check('日中一時だけの日・日中一時の時間あり → 何も出ない', run(d).length === 0, rules(run(d)))
}
// 3. 日中一時だけの日で日中一時の時間が空 → daytime-missing
{
  const d = base()
  d.attendance = [att({ basic_service: false, daytime_support: true })]
  check('日中一時だけの日・日中一時の時間が空 → daytime-missing', rules(run(d)) === 'daytime-missing', rules(run(d)))
}
// 4. 放デイの日で時間が空 → time-missing（請求に入らない）
{
  const d = base()
  d.attendance = [att({ service_start_time: '15:25:00' })]
  const it = run(d)
  check('放デイ・終了が空 → time-missing', rules(it) === 'time-missing' && it[0].billing.includes('12月分'), rules(it))
}
// 5. 利用時間は空でも来所・退所があれば請求は通る（computeBillingDay と同じ順）
{
  const d = base()
  d.attendance = [att({ check_in_time: '15:25:00', check_out_time: '16:30:00' })]
  check('利用時間が空・来所退所あり → 出ない', run(d).length === 0, rules(run(d)))
}
// 6. 請求の手入力の時刻があれば通る／基本報酬を手で外した日は見ない
{
  const d = base()
  const a = att({})
  d.attendance = [a]
  d.basicRecords = [{ child_id: 'c1', unit_id: U1, date: a.date, is_checked: true, billing_start_time: '15:00:00', billing_end_time: '16:30:00' }]
  check('請求の手入力の時刻あり → 出ない', run(d).length === 0, rules(run(d)))
  d.basicRecords = [{ child_id: 'c1', unit_id: U1, date: a.date, is_checked: false, billing_start_time: null, billing_end_time: null }]
  check('基本報酬を手で外した日 → 出ない', run(d).length === 0, rules(run(d)))
}
// 7. 16:30〜16:30 は「と同じ」と書く
{
  const d = base()
  d.attendance = [att({ service_start_time: '16:30:00', service_end_time: '16:30:00', check_in_time: '16:30:00', check_out_time: '16:30:00' })]
  const it = run(d)
  check('16:30〜16:30 → time-reversed・「と同じ」', rules(it) === 'time-reversed' && it[0].what.includes('と同じ'), it[0]?.what)
}
// 8. 放デイ区分のまま放デイの時間が空・日中一時は入っている（11/23 の形）→ 直し方が区分の話になる
{
  const d = base()
  d.attendance = [att({ daytime_support: true, daytime_support_start_time: '09:00:00', daytime_support_end_time: '16:00:00' })]
  const it = run(d)
  check('両方の日で放デイが空 → time-missing（区分を外す案内）', rules(it) === 'time-missing' && it[0].fix.includes('区分'), it[0]?.fix)
}
// 9. 請求に関係しないユニットは見ない
{
  const d = base()
  d.attendance = [att({ unit_id: UP })]
  check('プログラミングのユニット → 出ない', run(d).length === 0, rules(run(d)))
}
// 10. 過ぎた日が予定のまま（請求のユニットだけ）
{
  const d = base()
  d.attendance = [att({ status: 'scheduled' }), att({ status: 'scheduled', unit_id: UP })]
  check('過ぎた日が予定のまま → past-scheduled 1件', rules(run(d)) === 'past-scheduled', rules(run(d)))
}
// 11. 欠席は見ない
{
  const d = base()
  d.attendance = [att({ status: 'absent' })]
  check('欠席 → 出ない', run(d).length === 0)
}
// 12. 利用スケジュール：開始が帰りの時刻と同じ（相澤さんの形）→ plan-time。これから先の同じ形の予定は計画の1件にまとめる
{
  const d = base()
  d.plans = [{ id: 'p1aaaaaaaa', child_id: 'c1', unit_id: U1, name: 'スケジュール1', is_active: true, start_date: '2026-12-01', end_date: null,
    day_of_week: [1, 3], pickup_time: '15:15:00', dropoff_time: '16:30:00', service_start_time: '16:30:00', service_end_time: null }]
  d.attendance = [
    att({ date: '2026-12-07', service_start_time: '16:30:00', service_end_time: '16:30:00' }),
    att({ date: '2026-12-16', status: 'scheduled', service_start_time: '16:30:00', service_end_time: '16:30:00' }),
  ]
  const it = run(d)
  check('計画の開始＝帰りの時刻 → plan-time（急ぎ・次は 12/16）＋過去の time-reversed',
    rules(it) === 'plan-time,time-reversed' && it.find((i) => i.rule === 'plan-time').level === 'urgent' &&
    it.find((i) => i.rule === 'plan-time').what.includes('12/7'), JSON.stringify(it.map((i) => [i.rule, i.level, i.what])))
}
// 13. 利用スケジュール：終了が開始より前（鈴木さんの形）
{
  const d = base()
  d.plans = [{ id: 'p2bbbbbbbb', child_id: 'c2', unit_id: U1, name: 'スケジュール1', is_active: true, start_date: '2026-12-01', end_date: null,
    day_of_week: [1, 3, 4], pickup_time: '14:30:00', dropoff_time: '16:30:00', service_start_time: '14:40:00', service_end_time: '11:30:00' }]
  const it = run(d)
  check('計画 14:40〜11:30 → plan-time', rules(it) === 'plan-time' && it[0].what.includes('より前'), it[0]?.what)
}
// 14. ふつうの計画は出ない
{
  const d = base()
  d.plans = [{ id: 'p3cccccccc', child_id: 'c1', unit_id: U1, name: 'S', is_active: true, start_date: '2026-12-01', end_date: null,
    day_of_week: [1], pickup_time: '15:15:00', dropoff_time: '16:30:00', service_start_time: null, service_end_time: '16:30:00' }]
  check('ふつうの計画 → 出ない', run(d).length === 0, rules(run(d)))
}
// 15. 保護者の連絡：同じ日に新しい欠席の連絡があれば、古い利用の承認でキャンセルを出さない
{
  const d = base()
  d.contacts = [
    { id: 'k1aaaaaaaa', child_id: 'c1', date: '2026-12-18', status: 'attending', approval_status: 'approved', is_new: false, reported_at: '2026-12-01T00:00:00Z', apply_error: null },
    { id: 'k2bbbbbbbb', child_id: 'c1', date: '2026-12-18', status: 'absent', approval_status: 'pending', is_new: false, reported_at: '2026-12-05T00:00:00Z', apply_error: null },
  ]
  d.reservations = [{ child_id: 'c1', date: '2026-12-18', status: 'cancelled' }]
  check('新しい欠席の連絡がある日 → 承認ずみキャンセルを出さない', run(d).length === 0, rules(run(d)))
  d.contacts = [d.contacts[0]]
  check('承認ずみの利用だけでキャンセル → approved-cancelled', rules(run(d)) === 'approved-cancelled', rules(run(d)))
}
// 16. 欠席の連絡の approval_status=pending は「未処理」ではない（is_new で見る）
{
  const d = base()
  d.contacts = [{ id: 'k3cccccccc', child_id: 'c1', date: '2026-12-15', status: 'absent', approval_status: 'pending', is_new: false, reported_at: '2026-12-10T00:00:00Z', apply_error: null }]
  check('確認ずみの欠席の連絡（pending のまま）→ 出ない', run(d).length === 0, rules(run(d)))
  d.contacts[0].is_new = true
  check('今日の欠席の連絡が未確認 → contact-waiting', rules(run(d)) === 'contact-waiting', rules(run(d)))
}
// 17. 処理したのに反映できなかった連絡
{
  const d = base()
  d.contacts = [{ id: 'k4dddddddd', child_id: 'c1', date: '2026-12-20', status: 'attending', approval_status: 'approved', is_new: false, reported_at: '2026-12-10T00:00:00Z', apply_error: 'ユニットが設定されていない' }]
  check('承認したのに反映できない → contact-not-applied', rules(run(d)) === 'contact-not-applied', rules(run(d)))
}
// 18. 朝の日中一時
{
  const d = base()
  d.attendance = [att({ service_start_time: '10:00:00', service_end_time: '16:30:00', daytime_support: true,
    daytime_support_start_time: '16:30:00', daytime_support_end_time: '17:45:00', daytime_morning_start_time: '09:00:00' })]
  check('朝の日中一時が片方だけ → morning-partial', rules(run(d)) === 'morning-partial', rules(run(d)))
}
// 19. 前回との比べ：範囲の外・直った・条件の見直し・消えた を見分ける
{
  const d = base()
  const fixedRec = att({ id: 'fixed000-0000', date: '2026-12-04', service_start_time: '15:00:00', service_end_time: '16:30:00', updated_at: '2026-12-15T00:30:00Z' })
  const ruleRec = att({ id: 'rulechg0-0000', date: '2026-12-03', basic_service: false, daytime_support: true, daytime_support_start_time: '09:00:00', daytime_support_end_time: '16:00:00', updated_at: '2026-12-02T14:18:41Z' })
  d.attendance = [fixedRec, ruleRec]
  const prev = {
    version: 1, atText: '2026-12-15 08:30', count: { urgent: 4, week: 0 },
    items: [
      { id: 'hk-time-missing-oldrange', rule: 'time-missing', date: '2026-11-30', child: '子1', unit: 'プラスワン1' },
      { id: 'hk-time-missing-fixed000', rule: 'time-missing', date: '2026-12-04', child: '子1', unit: 'プラスワン1' },
      { id: 'hk-time-missing-rulechg0', rule: 'time-missing', date: '2026-12-03', child: '子1', unit: 'プラスワン1' },
      { id: 'hk-time-missing-gone0000', rule: 'time-missing', date: '2026-12-05', child: '子1', unit: 'プラスワン1' },
    ],
  }
  const it = run(d, '2026-12-16')
  const ch = compareWithPrevious(prev, it, d, '2026-12-16')
  const r = Object.fromEntries(ch.gone.map((g) => [g.id.split('-').pop(), g.reason]))
  check('比べ：範囲の外', r.oldrange === 'out_of_range', JSON.stringify(r))
  check('比べ：直った', r.fixed000 === 'fixed', JSON.stringify(r))
  check('比べ：条件の見直し（前回は誤検知）', r.rulechg0 === 'rule_changed', JSON.stringify(r))
  check('比べ：記録が消えた', r.gone0000 === 'deleted', JSON.stringify(r))
}
// 20. 試し用の子ども（テスト 花子）は出さない
{
  const d = base()
  d.children.push({ id: 'ct', name: 'テスト 花子' })
  d.attendance = [att({ child_id: 'ct', status: 'scheduled' })]
  check('試し用の子ども → 出ない', run(d).length === 0, rules(run(d)))
}
// 21. LINE のお知らせ：直っていない急ぎを毎回すべて・初めてと前からを分ける
{
  const it = (id, level = 'urgent') => ({ id, level, date: '2026-12-14', child: '子1', unit: 'プラスワン1', what: '何か', fix: '直す' })
  const items = [it('a'), it('b'), it('w', 'week')]
  const ids = (l) => l.map((i) => i.id).join()
  let r = pickNoticeItems(items, null)
  check('お知らせ：前回なし → 急ぎはすべて初めて', ids(r.fresh) === 'a,b' && r.still.length === 0, JSON.stringify(r))
  r = pickNoticeItems(items, { items: [it('a'), it('b')] })
  check('お知らせ：始める前の JSON（notice なし）→ 前からの急ぎも初めてとして入る', ids(r.fresh) === 'a,b', JSON.stringify(r))
  r = pickNoticeItems(items, { items: [], notice: { notifiedIds: ['a', 'b'] } })
  check('お知らせ：知らせたが直っていない → 前からとして毎回入る', r.fresh.length === 0 && ids(r.still) === 'a,b', JSON.stringify(r))
  check('お知らせ：前からだけでも送る', noticeText(r.fresh, r.still, '2026-12-15') !== null)
  r = pickNoticeItems(items, { items: [], notice: { notifiedIds: ['a', 'gone'] } })
  check('お知らせ：届いていない b は初めて・a は前から', ids(r.fresh) === 'b' && ids(r.still) === 'a', JSON.stringify(r))
  r = pickNoticeItems([it('w', 'week')], null)
  check('お知らせ：今週中だけ → 送らない', noticeText(r.fresh, r.still, '2026-12-15') === null)
  const t = noticeText([it('a')], [it('b')], '2026-12-15')
  check('お知らせ：文面に件数・2つの見出し・日付・子・直し方・リンク', t.includes('2件 あります（うち初めてのお知らせ 1件）') &&
    t.includes('■ 初めてのお知らせ（1件）') && t.includes('■ 前にお知らせして、まだ直っていないもの（1件）') &&
    /12\/14（月）/.test(t) && t.includes('子1') && t.includes('→ 直す') && t.includes('/attendance'), t)
  const many = Array.from({ length: 40 }, (_, k) => it(`m${k}`))
  const tm = noticeText(many.slice(0, 10), many.slice(10), '2026-12-15')
  check('お知らせ：多いときは15件まで・5000文字未満', tm.includes('ほか 25件') && tm.length < 5000, String(tm.length))
}
// 開発窓口のボタン（--notify-desk・2026-12-18）
{
  const plan = { id: 'p1', child_id: 'c1', unit_id: U1, is_active: true, start_date: '2026-04-01', end_date: null,
    day_of_week: [4], service_start_time: '14:30:00', service_end_time: '16:30:00' } // 12/3 は木曜
  const d = base()
  d.attendance.push(att({ id: 'aaaaaaaa-time', service_start_time: '14:30:00' }))
  d.plans.push(plan)
  const [i] = run(d).filter((x) => x.rule === 'time-missing')
  const a = buildAction(i, d, '2026-12-15')
  check('ボタン：時間が空で計画が1つ → 計画の時間にする', a?.type === 'set_service_time' && a.start === '14:30:00' && a.end === '16:30:00', JSON.stringify(a))
  check('ボタン：知らせたときの値を持つ', a?.expected?.updated_at === '2026-12-03T00:00:00Z')

  const d2 = base()
  d2.attendance.push(att({ id: 'aaaaaaaa-man', service_start_time: '14:30:00' }))
  d2.plans.push(plan)
  d2.basicRecords.push({ child_id: 'c1', unit_id: U1, date: '2026-12-03', is_checked: true, billing_start_time: '14:30:00', billing_end_time: null })
  const items2 = run(d2).filter((x) => x.rule === 'time-missing')
  check('ボタン：請求の手入力の時刻があればボタンなし', items2.every((x) => buildAction(x, d2, '2026-12-15') === null))

  const d3 = base()
  d3.attendance.push(att({ id: 'aaaaaaaa-two', service_start_time: '14:30:00' }))
  d3.plans.push(plan, { ...plan, id: 'p2', service_start_time: '15:00:00' })
  const [i3] = run(d3).filter((x) => x.rule === 'time-missing')
  check('ボタン：計画の時間が2つに分かれたらボタンなし', buildAction(i3, d3, '2026-12-15') === null)

  const d4 = base()
  d4.attendance.push(att({ id: 'aaaaaaaa-sch', status: 'scheduled' }))
  const [i4] = run(d4).filter((x) => x.rule === 'past-scheduled')
  check('ボタン：過ぎた日の予定 → 欠席にする', buildAction(i4, d4, '2026-12-15')?.type === 'mark_absent')

  const d5 = base()
  d5.contacts.push({ id: 'cccccccc-1', child_id: 'c1', date: '2026-12-15', status: 'absent', approval_status: 'pending', is_new: true, reported_at: '2026-12-14T22:00:00Z', apply_error: null })
  d5.contacts.push({ id: 'cccccccc-2', child_id: 'c2', date: '2026-12-16', status: 'attending', approval_status: 'pending', is_new: true, reported_at: '2026-12-14T23:00:00Z', apply_error: null })
  const acts = run(d5).filter((x) => x.rule === 'contact-waiting').map((x) => buildAction(x, d5, '2026-12-15')?.type).sort().join(',')
  check('ボタン：欠席の連絡は欠席として記録・利用の連絡は承認', acts === 'approve_contact,confirm_absent_contact', acts)

  const rows = [{ no: 1, item: i, action: a, id: '11111111-1111-1111-1111-111111111111' }, { no: 2, item: i4, action: null }]
  const text = deskNoticeText(rows, 2, 2, '2026-12-15')
  check('文面：番号と返事のしかたが入る', text.includes('1. ') && text.includes('2. ') && text.includes('3番は14:30〜16:30にしてください'))
  const flex = deskButtonMessages(rows)
  const btn = flex[0]?.contents?.contents?.[0]?.footer?.contents?.[0]?.action
  check('ボタン：ボタンのある件だけ吹き出しにする', flex.length === 1 && flex[0].contents.contents.length === 1)
  check('ボタン：postback は chk|id|y', btn?.data === 'chk|11111111-1111-1111-1111-111111111111|y' && btn.label.length <= 20, JSON.stringify(btn))
}

check(`版 ${VERSION}`, VERSION === 2)

console.log(failed ? `\n${failed}件 NG` : '\nすべて OK')
process.exit(failed ? 1 : 0)
