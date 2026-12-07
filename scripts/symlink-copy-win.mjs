/**
 * Windows で、権限が無くてショートカット（symlink）を作れないときに、
 * 中身を写して代わりにする。Cloudflare 向けの組み立てのときだけ読みこむ
 * （scripts/cf.mjs が NODE_OPTIONS の --import で付ける）。
 *
 * OpenNext は組み立ての最後に node_modules へのショートカットを作るが、
 * Windows は開発者モードか管理者でないと作れず EPERM で止まる。
 * Windows の設定を変えずに組み立てられるよう、そのときだけ写す。
 */
import fs from 'node:fs'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

const original = fs.symlinkSync
fs.symlinkSync = function symlinkSyncOrCopy(target, linkPath, type) {
  try {
    return original.call(fs, target, linkPath, type)
  } catch (error) {
    if (error?.code !== 'EPERM') throw error
    const source = path.resolve(path.dirname(String(linkPath)), String(target))
    fs.cpSync(source, linkPath, { recursive: true, dereference: true })
  }
}
syncBuiltinESMExports()
