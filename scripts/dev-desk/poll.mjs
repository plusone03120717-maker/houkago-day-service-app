#!/usr/bin/env node
/**
 * 開発窓口の見回り（Windows のタスク スケジューラで5分おき）。
 *
 * 仕事があるときだけ、T3 Code の【放デイ】スレッドに「番号と種類」だけを送る。
 * 個人情報は書かない（Muse がこのスレッドを読むため）。中身は、そのスレッドの Claude が
 * 子（delegate_task）に渡して、子が DB から読む。手順は docs/dev-desk/runbook.md。
 *
 *   受付（received）       → 調べ中（investigating）にして送る
 *   承認ずみ（approved）   → 作っている（in_progress）にして送る
 *   調べ中・作っているのまま3時間動きがない件 → 「止まっていないか確かめて」と送る（6時間に1回まで）
 *
 * 送れなかったとき（T3 Code が閉じているなど）は状態を元に戻し、次の回にまた試す。
 *
 *   node poll.mjs            ふつうに見回る
 *   node poll.mjs --dry-run  何を送るかを出すだけ（状態も変えない）
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HOUKAGO_THREAD_ID, KIND_LABEL, db, itemCode, loadEnv } from './lib.mjs'

const DRY = process.argv.includes('--dry-run')
const STATE_DIR = join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'houkago-dev-desk')
const LOCK = join(STATE_DIR, 'poll.lock')
const LOG = join(STATE_DIR, 'poll.log')
const STALE_FILE = join(STATE_DIR, 'stale-notified.json')
const T3 = process.env.T3_CLI || 'C:/Users/kaeru/.t3/bin/t3.cmd'
const RUNBOOK = 'C:/houkago-desk-runner/docs/dev-desk/runbook.md'
const STALE_HOURS = 3
const STALE_RENOTIFY_HOURS = 6

mkdirSync(STATE_DIR, { recursive: true })
const log = (msg) => appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`)

// 前の回がまだ動いていたら何もしない（10分より古い鍵は、落ちた回の残りとして消す）
if (existsSync(LOCK) && Date.now() - statSync(LOCK).mtimeMs < 10 * 60 * 1000) process.exit(0)
writeFileSync(LOCK, String(process.pid))

/**
 * 見回り用の作業用コピーを最新の master にそろえる（ここでは作業しない）。
 * 子が使う desk.mjs・手順書だけでなく、毎朝の点検（daily-obvious-check.mjs）もここから動くので、
 * 件がない回も毎回そろえる（2026-12-18：件が来たときだけそろえていたため、古いままになっていた）。
 */
function refreshRunner() {
  const runner = 'C:/houkago-desk-runner'
  if (DRY || !existsSync(runner)) return
  const fetch = spawnSync('git', ['-C', runner, 'fetch', '-q', 'origin', 'master'], { timeout: 60000 })
  if (fetch.status !== 0) return log(`作業用コピーの fetch に失敗: ${String(fetch.stderr ?? '').trim()}`)
  const co = spawnSync('git', ['-C', runner, 'checkout', '-q', '--detach', 'origin/master'], { timeout: 60000 })
  if (co.status !== 0) log(`作業用コピーの checkout に失敗: ${String(co.stderr ?? '').trim()}`)
}

async function main() {
  refreshRunner()
  const api = db(loadEnv())
  const now = Date.now()

  const fresh = await api.get('dev_desk_items?status=eq.received&select=id,item_no,kind,status&order=item_no.asc')
  const approved = await api.get('dev_desk_items?status=eq.approved&select=id,item_no,kind,status&order=item_no.asc')
  const staleBefore = new Date(now - STALE_HOURS * 3600 * 1000).toISOString()
  const staleRows = await api.get(
    `dev_desk_items?status=in.(investigating,in_progress)&updated_at=lt.${staleBefore}&select=id,item_no,kind,status&order=item_no.asc`
  )
  const notified = existsSync(STALE_FILE) ? JSON.parse(readFileSync(STALE_FILE, 'utf8')) : {}
  const stale = staleRows.filter((r) => !notified[r.id] || now - notified[r.id] > STALE_RENOTIFY_HOURS * 3600 * 1000)

  if (!fresh.length && !approved.length && !stale.length) return

  // 先に状態を変える（同じ件を2回送らないため）。変えられた件だけを送る
  const claim = async (rows, from, to) => {
    if (DRY) return rows
    const got = []
    for (const r of rows) {
      const res = await api.patch(`dev_desk_items?id=eq.${r.id}&status=eq.${from}`, { status: to, updated_at: new Date().toISOString() })
      if (res?.length) got.push(r)
    }
    return got
  }
  const toInvestigate = await claim(fresh, 'received', 'investigating')
  const toBuild = await claim(approved, 'approved', 'in_progress')
  if (!toInvestigate.length && !toBuild.length && !stale.length) return

  const line = (r) => `- ${itemCode(r.item_no)}（${KIND_LABEL[r.kind] ?? r.kind}）`
  const parts = ['【開発窓口】パソコンでの処理が必要な件があります（5分おきの見回りから）。']
  if (toInvestigate.length) parts.push('', '■ 新しく届いた件・付け足しがあった件', ...toInvestigate.map(line))
  if (toBuild.length) parts.push('', '■ 承認ずみ。作って本番に出す件', ...toBuild.map(line))
  if (stale.length) parts.push('', `■ ${STALE_HOURS}時間以上動きがない件（止まっていないか確かめて）`, ...stale.map(line))
  parts.push(
    '',
    `手順は ${RUNBOOK} です。1件ずつ delegate_task で子に渡してください（中身は子が desk.mjs show で読みます）。`,
    'このスレッドには個人情報（子ども・保護者・職員の名前など）を書かないでください。Muse が読みます。'
  )
  const message = parts.join('\n')

  if (DRY) {
    console.log(message)
    return
  }

  const res = spawnSync(T3, ['thread', 'send', HOUKAGO_THREAD_ID, '-'], {
    input: message,
    encoding: 'utf8',
    shell: true,
    timeout: 120000,
  })
  if (res.status !== 0) {
    // 送れなかった：状態を戻して次の回に任せる
    for (const r of toInvestigate) await api.patch(`dev_desk_items?id=eq.${r.id}&status=eq.investigating`, { status: 'received' })
    for (const r of toBuild) await api.patch(`dev_desk_items?id=eq.${r.id}&status=eq.in_progress`, { status: 'approved' })
    log(`送れませんでした（${res.status}）: ${(res.stderr || res.error?.message || '').trim().slice(0, 300)}`)
    process.exitCode = 1
    return
  }
  for (const r of stale) notified[r.id] = now
  writeFileSync(STALE_FILE, JSON.stringify(notified))
  log(`送りました: ${[...toInvestigate, ...toBuild, ...stale].map((r) => itemCode(r.item_no)).join(', ')}`)
}

main()
  .catch((e) => {
    log(`エラー: ${e.message}`)
    process.exitCode = 1
  })
  .finally(() => rmSync(LOCK, { force: true }))
