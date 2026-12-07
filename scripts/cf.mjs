/**
 * Cloudflare（OpenNext）向けの命令をまとめて呼ぶ。
 *
 *   node scripts/cf.mjs build                 組み立てだけ
 *   node scripts/cf.mjs preview               組み立てて、手元で Workers と同じ仕組みで動かす（試験の設定）
 *   node scripts/cf.mjs deploy-staging        組み立てて、試験環境（houkago-app-staging）に出す
 *
 * Windows でも同じように動くよう、環境変数の CF_BUILD=1（next.config.ts が出力先を
 * .next にする合図）をこのスクリプトで付ける。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const mode = process.argv[2] ?? 'build'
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

function run(cmd, args) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run('node', ['scripts/gen-docs-module.mjs'])
run('npx', ['opennextjs-cloudflare', 'build'])

if (mode === 'preview') {
  run('npx', ['opennextjs-cloudflare', 'preview', '--env', 'staging'])
} else if (mode === 'deploy-staging') {
  run('npx', ['opennextjs-cloudflare', 'deploy', '--env', 'staging'])
} else if (mode !== 'build') {
  console.error(`知らない命令です: ${mode}`)
  process.exit(1)
}
