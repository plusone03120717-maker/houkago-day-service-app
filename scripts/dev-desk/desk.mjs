#!/usr/bin/env node
/**
 * 開発窓口の件を、パソコンの Claude Code が扱うための道具。手順は docs/dev-desk/runbook.md。
 *
 *   node desk.mjs list [--all]                         終わっていない件（--all で全部）
 *   node desk.mjs show R-004                           件の中身とやり取り
 *   node desk.mjs attachments R-004 [--out DIR]        画像・ファイルを DIR に保存して、置き場所を出す
 *   node desk.mjs reply R-004 --file F [--status S]    LINE で返事を送る（S: investigating / waiting_requester）
 *   node desk.mjs ask R-004 --file F                   聞き返す（返事待ちにする。返事が来ると自動で受付に戻る）
 *   node desk.mjs image R-004 --image P [--preview Q] [--file F] [--status S] [--days 30]
 *                                                      画像（PNG・JPEG）を送る。--file の文を画像の前に添える（S は reply と同じか done）
 *   node desk.mjs done R-004 --file F                  答え・結果を送って「済み」にする（送った文を結果にも残す）
 *   node desk.mjs propose R-004 --file F --public "…"  提案を置いて「承認待ち」にし、Muse に渡す知らせの文を出す
 *   node desk.mjs decide R-004 approve|reject [--note "…"]  依頼主の判断を記録して、出した人に知らせる
 *   node desk.mjs start R-004                          承認ずみの件を「作っている」にする
 *   node desk.mjs cancel R-004 [--note "…"]            取り消し（出した人には送らない）
 *   node desk.mjs notice R-004                         Muse に渡す知らせの文だけを出す（個人情報なし）
 *   node desk.mjs checks [--date 2026-12-18]           毎朝の出席の点検で知らせた件（番号・中身・ボタンの結果・直す対象の id）
 *
 * 文は --file（UTF-8 のファイル）で渡す。シェルの引用符で日本語や改行が崩れないようにするため。
 * 送る画像は render.mjs（HTML → JPEG）で作れる。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  KIND_LABEL,
  STATUS_LABEL,
  db,
  getItem,
  itemCode,
  liffUrl,
  loadEnv,
  pushImageToRequester,
  pushToRequester,
  setItem,
} from './lib.mjs'

const [cmd, ...rest] = process.argv.slice(2)
const flags = {}
const args = []
for (let i = 0; i < rest.length; i++) {
  const a = rest[i]
  if (a.startsWith('--')) {
    const next = rest[i + 1]
    if (next === undefined || next.startsWith('--')) flags[a.slice(2)] = true
    else flags[a.slice(2)] = rest[++i]
  } else args.push(a)
}

const env = loadEnv()
const api = db(env)

function textArg() {
  if (typeof flags.file === 'string') return readFileSync(flags.file, 'utf8').replace(/\s+$/, '')
  if (typeof flags.text === 'string') return flags.text
  throw new Error('--file（文のファイル）を付けてください')
}

const who = (item) => item.dev_desk_members?.label || item.dev_desk_members?.line_display_name || '（不明）'
const jst = (iso) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })

const MESSAGE_SELECT = 'direction,kind,text,storage_path,sender,created_at,quoted:quoted_message_id(kind,text)'

function printMessage(item, m) {
  const from =
    m.direction === 'in'
      ? who(item)
      : m.sender === 'claude_code'
        ? 'パソコンの Claude'
        : m.sender === 'owner'
          ? '大石彰人'
          : m.sender === 'check'
            ? '毎朝の点検'
            : 'Bot'
  const kindLabel = (k) => (k === 'image' ? '画像' : k === 'file' ? 'ファイル' : 'その他')
  const body =
    m.kind === 'text' ? m.text : `（${kindLabel(m.kind)}${m.storage_path ? `: ${m.storage_path}` : ''}）`
  // LINE のリプライで前の文を引用していたら、何を引用したかも出す（「これを画像にして」の「これ」）
  const q = m.quoted
  const quoted = q ? `\n    ↩ 引用: ${q.kind === 'text' ? String(q.text ?? '').replace(/\s+/g, ' ').slice(0, 200) : `（${kindLabel(q.kind)}）`}` : ''
  console.log(`[${jst(m.created_at)}] ${from}: ${body}${quoted}`)
}

/** Muse に渡す知らせ。個人情報を入れないため、件名・中身は「公開してよい要約」だけを使う */
function noticeText(item) {
  const code = itemCode(item.item_no)
  const lines = [`【開発窓口・承認待ち】${code}（${KIND_LABEL[item.kind] ?? item.kind}）`]
  if (item.contains_personal_info || !item.proposal_public) {
    lines.push('個人情報を含むため、中身は大石彰人さんだけが見られる画面にあります。')
  } else {
    lines.push(item.proposal_public)
  }
  lines.push(`中身：${liffUrl(code)}`)
  lines.push(`承認するときは「承認 ${code}」、見送るときは「見送り ${code}」と返してください。`)
  return lines.join('\n')
}

async function main() {
  switch (cmd) {
    case 'list': {
      const filter = flags.all ? '' : '&status=not.in.(done,cancelled,rejected)'
      const rows = await api.get(
        `dev_desk_items?select=item_no,kind,status,title,updated_at,dev_desk_members(label,line_display_name)${filter}&order=updated_at.desc&limit=50`
      )
      if (!rows.length) return console.log('件はありません')
      for (const r of rows) {
        console.log(
          `${itemCode(r.item_no)}  ${STATUS_LABEL[r.status] ?? r.status}  ${KIND_LABEL[r.kind] ?? r.kind}  ${who(r)}  ${jst(r.updated_at)}  ${r.title}`
        )
      }
      return
    }
    case 'show': {
      const item = await getItem(api, args[0])
      const msgs = await api.get(`dev_desk_messages?item_id=eq.${item.id}&select=${MESSAGE_SELECT}&order=created_at.asc`)
      // 「画像にして」のように、件になる前の Bot の答えを受けた頼みがあるので、件の前のやり取りも出す
      const before = await api.get(
        `dev_desk_messages?member_id=eq.${item.member_id}&created_at=lt.${encodeURIComponent(item.created_at)}&or=(item_id.is.null,item_id.neq.${item.id})&select=${MESSAGE_SELECT}&order=created_at.desc&limit=6`
      )
      console.log(`${itemCode(item.item_no)}  ${KIND_LABEL[item.kind] ?? item.kind}  状態: ${STATUS_LABEL[item.status] ?? item.status}`)
      console.log(`件名: ${item.title}`)
      console.log(`出した人: ${who(item)}${item.dev_desk_members?.is_approver ? '（承認役）' : ''}`)
      console.log(`個人情報: ${item.contains_personal_info ? 'あり' : 'なし'}`)
      console.log(`受付: ${jst(item.created_at)}  最終: ${jst(item.updated_at)}`)
      if (item.proposal) console.log(`\n--- 提案 ---\n${item.proposal}`)
      if (item.proposal_public) console.log(`\n--- 公開してよい要約 ---\n${item.proposal_public}`)
      if (item.decided_note) console.log(`\n--- 判断のメモ ---\n${item.decided_note}`)
      if (item.result) console.log(`\n--- 結果 ---\n${item.result}`)
      if (before.length) {
        console.log('\n--- この件の前のやり取り（直近6通・古い順） ---')
        for (const m of before.reverse()) printMessage(item, m)
      }
      console.log('\n--- やり取り（古い順） ---')
      for (const m of msgs) printMessage(item, m)
      return
    }
    case 'image': {
      const item = await getItem(api, args[0])
      if (['done', 'cancelled', 'rejected'].includes(item.status)) {
        throw new Error(`${itemCode(item.item_no)} はもう「${STATUS_LABEL[item.status]}」です`)
      }
      if (typeof flags.image !== 'string') throw new Error('--image（送る画像のファイル）を付けてください')
      const text = typeof flags.file === 'string' || typeof flags.text === 'string' ? textArg() : ''
      const status = typeof flags.status === 'string' ? flags.status : null
      if (status && !['investigating', 'waiting_requester', 'done', 'in_progress'].includes(status)) {
        throw new Error(`--status に使えない値です: ${status}`)
      }
      const { imagePath } = await pushImageToRequester(env, api, item, {
        image: readFileSync(flags.image),
        preview: typeof flags.preview === 'string' ? readFileSync(flags.preview) : null,
        text,
        days: typeof flags.days === 'string' ? Number(flags.days) : undefined,
      })
      if (status) {
        await setItem(api, item, { status, ...(status === 'done' ? { result: text || '（画像を送りました）' } : {}) })
      }
      console.log(`${itemCode(item.item_no)} に画像を送りました（${imagePath}）${status ? `（状態: ${STATUS_LABEL[status]}）` : ''}`)
      return
    }
    case 'attachments': {
      const item = await getItem(api, args[0])
      // 送られてきたものだけ（こちらが desk image で送った画像は入れない）
      const msgs = await api.get(
        `dev_desk_messages?item_id=eq.${item.id}&direction=eq.in&storage_path=not.is.null&select=storage_path`
      )
      if (!msgs.length) return console.log('添付はありません')
      const out = typeof flags.out === 'string' ? flags.out : join(tmpdir(), 'dev-desk', itemCode(item.item_no))
      mkdirSync(out, { recursive: true })
      for (const m of msgs) {
        const file = join(out, m.storage_path.split('/').pop())
        writeFileSync(file, await api.storage(m.storage_path))
        console.log(file)
      }
      return
    }
    case 'reply':
    case 'ask':
    case 'done': {
      const item = await getItem(api, args[0])
      if (['done', 'cancelled', 'rejected'].includes(item.status)) {
        throw new Error(`${itemCode(item.item_no)} はもう「${STATUS_LABEL[item.status]}」です`)
      }
      const text = textArg()
      const status =
        cmd === 'ask' ? 'waiting_requester' : cmd === 'done' ? 'done' : typeof flags.status === 'string' ? flags.status : null
      if (status && !['investigating', 'waiting_requester', 'done', 'in_progress'].includes(status)) {
        throw new Error(`--status に使えない値です: ${status}`)
      }
      await pushToRequester(env, api, item, text)
      if (status) await setItem(api, item, { status, ...(cmd === 'done' ? { result: text } : {}) })
      console.log(`${itemCode(item.item_no)} に返事を送りました${status ? `（状態: ${STATUS_LABEL[status]}）` : ''}`)
      return
    }
    case 'propose': {
      const item = await getItem(api, args[0])
      const proposal = textArg()
      const pub = typeof flags.public === 'string' ? flags.public.trim() : ''
      if (!pub) throw new Error('--public に、個人情報を入れない1〜3行の要約を付けてください（Muse に渡すため）')
      const updated = await setItem(
        api,
        item,
        { status: 'proposed', proposal, proposal_public: pub },
        ['received', 'investigating', 'waiting_requester', 'proposed']
      )
      await pushToRequester(
        env,
        api,
        item,
        `${itemCode(item.item_no)} の直し方の案を作りました。大石彰人さんの承認を待っています。承認されたら作り始めて、できたらお知らせします。`
      )
      console.log('提案を置きました。次の知らせを【放デイ】スレッドの返事にそのまま書いてください（Muse が読みます）:\n')
      console.log(noticeText({ ...item, ...updated }))
      return
    }
    case 'notice': {
      console.log(noticeText(await getItem(api, args[0])))
      return
    }
    case 'decide': {
      const item = await getItem(api, args[0])
      const decision = args[1]
      if (!['approve', 'reject'].includes(decision)) throw new Error('approve か reject を付けてください')
      const note = typeof flags.note === 'string' ? flags.note : null
      await setItem(
        api,
        item,
        { status: decision === 'approve' ? 'approved' : 'rejected', decided_at: new Date().toISOString(), decided_note: note },
        'proposed'
      )
      const code = itemCode(item.item_no)
      await pushToRequester(
        env,
        api,
        item,
        decision === 'approve'
          ? `${code} は大石彰人さんの承認が出ました。これから作ります。できたら本番に出して、お知らせします。`
          : `${code} は、今回は見送りになりました。${note ? `\n${note}` : ''}`
      )
      console.log(`${code} を「${decision === 'approve' ? '承認ずみ' : '見送り'}」にして、出した人に知らせました`)
      return
    }
    case 'start': {
      const item = await getItem(api, args[0])
      await setItem(api, item, { status: 'in_progress' }, ['approved', 'in_progress'])
      console.log(`${itemCode(item.item_no)} を「作っている」にしました`)
      return
    }
    case 'cancel': {
      const item = await getItem(api, args[0])
      await setItem(api, item, {
        status: 'cancelled',
        decided_at: new Date().toISOString(),
        decided_note: typeof flags.note === 'string' ? flags.note : null,
      })
      console.log(`${itemCode(item.item_no)} を取り消しにしました`)
      return
    }
    case 'checks': {
      // 「3番は14:30〜16:30にして」のような返事が来たとき、何番がどの記録かを調べる
      let date = typeof flags.date === 'string' ? flags.date : null
      if (!date) {
        const last = await api.get('dev_desk_check_items?select=notice_date&order=notice_date.desc&limit=1')
        if (!last.length) return console.log('まだ点検のお知らせはありません')
        date = last[0].notice_date
      }
      const rows = await api.get(
        `dev_desk_check_items?notice_date=eq.${date}&select=no,check_id,rule,record_table,record_id,summary,action,status,result,decided_at,dev_desk_members!dev_desk_check_items_member_id_fkey(label)&order=no.asc`
      )
      console.log(`# ${date} の出席の点検のお知らせ（${rows.length}件）`)
      for (const r of rows) {
        console.log(`
${r.no}番  [${r.status}]  ${r.rule}  （${r.dev_desk_members?.label ?? ''}さんへ）`)
        console.log(r.summary)
        console.log(`記録の id：${r.check_id}` + (r.action ? `  ボタン：${r.action.label}（${r.action.type}）` : ''))
        if (r.record_table) console.log(`${r.record_table}.id = ${r.record_id}`)
        if (r.result) console.log(`結果：${r.result}（${jst(r.decided_at)}）`)
      }
      return
    }
    default:
      console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 22).join('\n'))
      process.exit(cmd ? 1 : 0)
  }
}

main().catch((e) => {
  console.error(`エラー: ${e.message}`)
  process.exit(1)
})
