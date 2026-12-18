#!/usr/bin/env node
/**
 * HTML のページを、LINE で送れる画像（JPEG）にする。開発窓口で「画像にして」と頼まれたとき、
 * パソコンの Claude が作った表・手順の絵を `desk image` で送るために使う。
 * パソコンの Chrome（なければ Edge）を画面なしで動かす。依存パッケージは使わない。
 *
 *   node render.mjs ページ.html --out 画像.jpg [--width 540]
 *
 * 幅は CSS の px（既定 540）。2倍の細かさで写すので、画像の幅は 1080px になる。
 * 縦はページの長さに合わせる（最大 4000 CSS px）。画像が 1MB を超えたら、
 * 同じ名前に -preview を付けた小さい版も作る（`desk image --preview` に渡す）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
]
const MAX_HEIGHT = 4000
const MAX_PREVIEW = 1024 * 1024

const argv = process.argv.slice(2)
const flag = (name) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}
const input = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'))
const out = flag('out')
const width = Number(flag('width') ?? 540)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, what, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn().catch(() => null)
    if (v) return v
    await sleep(100)
  }
  throw new Error(`${what}が始まりませんでした`)
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      const { resolve: ok, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else ok(msg.result)
    } else if (msg.method && listeners.has(msg.method)) {
      listeners.get(msg.method)(msg.params)
      listeners.delete(msg.method)
    }
  })
  return {
    open: new Promise((ok, ng) => {
      ws.addEventListener('open', ok)
      ws.addEventListener('error', () => ng(new Error('Chrome につながりませんでした')))
    }),
    send: (method, params = {}) =>
      new Promise((ok, reject) => {
        const n = ++id
        pending.set(n, { resolve: ok, reject })
        ws.send(JSON.stringify({ id: n, method, params }))
      }),
    once: (method) => new Promise((ok) => listeners.set(method, ok)),
    close: () => ws.close(),
  }
}

async function main() {
  if (!input || !out) throw new Error('使い方: node render.mjs ページ.html --out 画像.jpg [--width 540]')
  if (!(width >= 240 && width <= 1200)) throw new Error('--width は 240〜1200 にしてください')
  const url = /^https?:\/\//.test(input) ? input : pathToFileURL(resolve(input)).href
  const browser = BROWSERS.find((p) => existsSync(p))
  if (!browser) throw new Error('Chrome も Edge も見つかりません')

  const profile = mkdtempSync(join(tmpdir(), 'dev-desk-render-'))
  const proc = spawn(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  )
  try {
    const port = await waitFor(async () => {
      const f = join(profile, 'DevToolsActivePort')
      return existsSync(f) ? readFileSync(f, 'utf8').split('\n')[0].trim() : null
    }, 'Chrome')
    const targets = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      return list.find((t) => t.type === 'page') ?? null
    }, 'Chrome のページ')
    const page = cdp(targets.webSocketDebuggerUrl)
    await page.open
    await page.send('Page.enable')
    const metrics = (height, scale) =>
      page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
    await metrics(800, 2)
    const loaded = page.once('Page.loadEventFired')
    await page.send('Page.navigate', { url })
    await loaded
    await page.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true })
    const { result } = await page.send('Runtime.evaluate', {
      expression: 'Math.ceil(document.documentElement.getBoundingClientRect().height)',
      returnByValue: true,
    })
    const height = Math.min(MAX_HEIGHT, Math.max(100, Number(result.value) || 800))

    const shot = async (scale, quality) => {
      await metrics(height, scale)
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality })
      return Buffer.from(data, 'base64')
    }
    writeFileSync(out, await shot(2, 88))
    console.log(`${out}（幅 ${width * 2}px・縦 ${height * 2}px・${Math.round(statSync(out).size / 1024)}KB）`)
    if (statSync(out).size > MAX_PREVIEW) {
      const preview = out.replace(/(\.[a-z]+)?$/i, '-preview.jpg')
      let buf = await shot(1, 70)
      if (buf.length > MAX_PREVIEW) buf = await shot(0.5, 60)
      writeFileSync(preview, buf)
      console.log(`${preview}（プレビュー・${Math.round(buf.length / 1024)}KB。desk image の --preview に渡す）`)
    }
    if (Number(result.value) > MAX_HEIGHT) console.log(`ページが長いので、上から ${MAX_HEIGHT}px（CSS）までを写しました。分けてください`)
    page.close()
  } finally {
    proc.kill()
    await sleep(300)
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

main().catch((e) => {
  console.error(`エラー: ${e.message}`)
  process.exit(1)
})
