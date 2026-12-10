/**
 * Cloudflare（OpenNext）向けの命令をまとめて呼ぶ。
 *
 *   node scripts/cf.mjs build                 組み立てだけ
 *   node scripts/cf.mjs preview               組み立てて、手元で Workers と同じ仕組みで動かす（試験の設定）
 *   node scripts/cf.mjs deploy-staging        組み立てて、試験環境（houkago-app-staging）に出す
 *   node scripts/cf.mjs secrets-production    .env.cloudflare-production の秘密の値を本番の Worker（houkago-app）に入れる
 *   node scripts/cf.mjs deploy-production --cutover
 *                                             組み立てて、本番（houkago-app）に出す。切り替えの日だけ。
 *                                             出した時点で決まった時刻の処理が動き始めるので、
 *                                             押しまちがえないよう --cutover を付けたときだけ動く
 *
 * Windows でも同じように動くよう、環境変数の CF_BUILD=1（next.config.ts が出力先を
 * .next にする合図）をこのスクリプトで付ける。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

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
]
// これが空だと本番が動かない（ほかは空なら、その機能だけ止まる）
const PRODUCTION_REQUIRED = [
  'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_APP_URL', 'CRON_SECRET', 'NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY',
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
  return prod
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
  // 秘密の値の一時ファイルは、入れ終わったらすぐ消す
  const tmp = '.secrets-production.tmp.json'
  writeFileSync(tmp, JSON.stringify(secrets))
  try {
    run('npx', ['wrangler', 'secret', 'bulk', tmp])
  } finally {
    rmSync(tmp, { force: true })
  }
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
