/**
 * Cloudflare（OpenNext）向けの命令をまとめて呼ぶ。
 *
 *   node scripts/cf.mjs build                 組み立てだけ
 *   node scripts/cf.mjs preview               組み立てて、手元で Workers と同じ仕組みで動かす（試験の設定）
 *   node scripts/cf.mjs deploy-staging        組み立てて、試験環境（houkago-app-staging）に出す
 *   node scripts/cf.mjs secrets-production    .env.cloudflare-production の秘密の値を本番の Worker（houkago-app）に入れる
 *   node scripts/cf.mjs deploy-production --cutover
 *                                             組み立てて、本番（houkago-app）に出す。
 *                                             出した時点で決まった時刻の処理が動き始めるので、
 *                                             押しまちがえないよう --cutover を付けたときだけ動く。
 *                                             保存していない変更があるとき・GitHub の同じブランチと
 *                                             食い違うとき・master 以外のブランチ（切り替えの日の
 *                                             feat/cloudflare-migration だけは許す）のときは止まる
 *
 * Windows でも同じように動くよう、環境変数の CF_BUILD=1（next.config.ts が出力先を
 * .next にする合図）をこのスクリプトで付ける。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const mode = process.argv[2] ?? 'build'
const PRODUCTION_REF = 'hodlnaszbtlcfkhutbdv'
const PRODUCTION_APP_URL = 'https://houkago.plus-one-naruse.com' // src/lib/production-url.ts と同じ

// 本番の Worker に入れる秘密の値（.env.cloudflare-production から抜き出す。公開用の NEXT_PUBLIC_ も、
// 実行中にサーバーが読むものがあるので入れる）。DB のパスワードなどアプリが使わない値は入れない
const PRODUCTION_SECRET_KEYS = [
  'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_APP_URL', 'CRON_SECRET', 'ANTHROPIC_API_KEY',
  'NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY',
  'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ID', 'LINE_PARENT_CHANNEL_ACCESS_TOKEN',
  'NEXT_PUBLIC_LIFF_ID', 'NEXT_PUBLIC_LIFF_STAFF_ID', 'LINE_LIFF_STAFF_URL', 'LIFF_STAFF_CHANNEL_ID',
  'JFAX_GMAIL_USER', 'JFAX_GMAIL_APP_PASSWORD', 'SUPPORT_BOT_MODEL',
  'LINE_DEV_DESK_CHANNEL_SECRET', 'LINE_DEV_DESK_CHANNEL_ACCESS_TOKEN',
]
// これが空だと本番が動かない（ほかは空なら、その機能だけ止まる）。
// Turnstile は今の本番（Vercel）でも入れていない（12/12 確認）ので、空でよい
const PRODUCTION_REQUIRED = [
  'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_APP_URL', 'CRON_SECRET',
  'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'LINE_PARENT_CHANNEL_ACCESS_TOKEN',
  'NEXT_PUBLIC_LIFF_ID', 'NEXT_PUBLIC_LIFF_STAFF_ID',
]

function readEnvFile(path) {
  return Object.fromEntries(
    readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')])
  )
}

/** .env.cloudflare-production を読み、本番の DB・本番のアドレスになっているか、要る値がそろっているかを確かめる */
function loadProductionEnv() {
  if (!existsSync('.env.cloudflare-production')) {
    console.error('.env.cloudflare-production がありません（手引きの「本番の値をそろえる」を先に）')
    process.exit(1)
  }
  const prod = readEnvFile('.env.cloudflare-production')
  const problems = []
  if (!(prod.NEXT_PUBLIC_SUPABASE_URL ?? '').includes(PRODUCTION_REF)) problems.push('NEXT_PUBLIC_SUPABASE_URL が本番の DB ではありません')
  if (prod.NEXT_PUBLIC_APP_URL !== PRODUCTION_APP_URL) problems.push(`NEXT_PUBLIC_APP_URL が ${PRODUCTION_APP_URL} ではありません`)
  for (const key of PRODUCTION_REQUIRED) if (!prod[key]) problems.push(`${key} が空です`)
  if (problems.length > 0) {
    console.error('.env.cloudflare-production を直してください:')
    for (const p of problems) console.error(`- ${p}`)
    process.exit(1)
  }
  // 空でも止めないが、その機能が本番で黙って動かなくなるので、名前を出して知らせる
  const emptyOptional = PRODUCTION_SECRET_KEYS.filter((k) => !PRODUCTION_REQUIRED.includes(k) && !prod[k])
  if (emptyOptional.length > 0) {
    console.warn(`注意：空の値があります（その機能だけ本番で動きません）: ${emptyOptional.join('、')}`)
  }
  return prod
}

// OpenNext は組み立てのときに、これらのファイルの値を Worker の中に「予備の値」として組みこむ。
// 本番の値（.env.local など）がまぎれこむと、試験環境から本番の LINE に送ってしまうおそれがあるので止める
const LEAKY_ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local']
if (mode !== 'secrets-production') {
  const found = LEAKY_ENV_FILES.filter((f) => existsSync(f))
  if (found.length > 0) {
    console.error(`組み立てに値がまぎれこむので止めます。次のファイルをこのフォルダの外へ移してください: ${found.join('、')}`)
    process.exit(1)
  }
}

/** 本番に出す前の確かめ：保存していない変更・GitHub との食い違い・ブランチ */
function checkProductionTree() {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' }).stdout.trim()
  // Next.js の開発サーバーが書きかえる AGENTS.md と、Supabase CLI の記録は見ない
  const IGNORED = ['AGENTS.md', 'supabase/.temp/']
  // 行の先頭の空白は状態を表すので、git() の trim を通さずに読む
  const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).stdout
    .split('\n')
    .filter(Boolean)
    .filter((l) => !IGNORED.some((p) => l.slice(3).startsWith(p)))
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
  spawnSync('git', ['fetch', '-q', 'origin', branch])
  const head = git('rev-parse', 'HEAD')
  const remote = git('rev-parse', `origin/${branch}`)
  const problems = []
  if (dirty.length > 0) problems.push(`保存していない変更があります: ${dirty.map((l) => l.slice(3)).join('、')}`)
  if (head !== remote) problems.push(`GitHub の ${branch} と食い違っています（git pull / git push を先に）`)
  if (branch !== 'master' && branch !== 'feat/cloudflare-migration') {
    problems.push(`ブランチが ${branch} です（本番は master から出す。切り替えの日だけ feat/cloudflare-migration）`)
  }
  if (problems.length > 0) {
    console.error('本番に出す前に直してください:')
    for (const p of problems) console.error(`- ${p}`)
    process.exit(1)
  }
  console.log(`本番に出す版：${branch} ${head.slice(0, 7)}`)
}

const env = { ...process.env, CF_BUILD: '1' }

// Windows では、組み立ての最後のショートカット作りが権限で止まるので、
// 作れないときは中身を写す仕掛けを読みこむ（scripts/symlink-copy-win.mjs）
if (process.platform === 'win32') {
  const hook = new URL('./symlink-copy-win.mjs', import.meta.url).href
  env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import ${hook}`].filter(Boolean).join(' ')
}

// 試験環境へ出すとき・手元で試すときは、.env.staging（Git に入れない）の
// 公開用の値（NEXT_PUBLIC_...）を組み立てに使う（画面に組みこまれるため）。
// 秘密の値は組み立てに使わず、wrangler secret で Worker に入れる
if ((mode === 'deploy-staging' || mode === 'preview') && existsSync('.env.staging')) {
  for (const line of readFileSync('.env.staging', 'utf8').split(/\r?\n/)) {
    const match = line.match(/^(NEXT_PUBLIC_[A-Z_]+)=(.*)$/)
    if (match) env[match[1]] = match[2]
  }
  // 組み立てのときに作られる部分があるので、サーバー用のキーは見本の値にする
  env.SUPABASE_SERVICE_ROLE_KEY ??= 'build-placeholder'
}
if (mode === 'deploy-staging') {
  env.NEXT_PUBLIC_APP_URL = 'https://houkago-app-staging.plus-one-naruse.workers.dev'
}
if (mode === 'deploy-production' && !process.argv.includes('--cutover')) {
  console.error('本番に出すと、決まった時刻の処理（LINE の知らせ）が動き始めます。')
  console.error('切り替えの日だけ、--cutover を付けて動かしてください（Vercel の cron と二重になるため）。')
  process.exit(1)
}
if (mode === 'deploy-production') {
  checkProductionTree()
  const prod = loadProductionEnv()
  for (const [key, value] of Object.entries(prod)) {
    if (key.startsWith('NEXT_PUBLIC_')) env[key] = value
  }
  env.SUPABASE_SERVICE_ROLE_KEY ??= 'build-placeholder'
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (mode === 'secrets-production') {
  const prod = loadProductionEnv()
  const secrets = Object.fromEntries(PRODUCTION_SECRET_KEYS.filter((k) => prod[k]).map((k) => [k, prod[k]]))
  // 秘密の値はファイルに書かず、wrangler の標準入力へ直接わたす（失敗してもディスクに残らない）
  const result = spawnSync('npx', ['wrangler', 'secret', 'bulk'], {
    input: JSON.stringify(secrets),
    stdio: ['pipe', 'inherit', 'inherit'],
    env,
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
  console.log(`本番の Worker に ${Object.keys(secrets).length} 個の値を入れました`)
  process.exit(0)
}

run('node', ['scripts/gen-docs-module.mjs'])
run('npx', ['opennextjs-cloudflare', 'build'])

if (mode === 'preview') {
  run('npx', ['opennextjs-cloudflare', 'preview', '--env', 'staging'])
} else if (mode === 'deploy-staging') {
  run('npx', ['opennextjs-cloudflare', 'deploy', '--env', 'staging'])
} else if (mode === 'deploy-production') {
  run('npx', ['opennextjs-cloudflare', 'deploy'])
} else if (mode !== 'build') {
  console.error(`知らない命令です: ${mode}`)
  process.exit(1)
}
