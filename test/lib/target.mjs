// 被测包路径解析。
// 默认指向仓库内 dsh-fatfish-handoff/；变异测试通过环境变量 TEST_PACKAGE_ROOT
// 指向系统临时目录里的源码副本，测试脚本本身不需要知道差异。
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

export const REPO_ROOT = resolve(HERE, '..', '..')
export const PKG_ROOT = process.env.TEST_PACKAGE_ROOT
  ? resolve(process.env.TEST_PACKAGE_ROOT)
  : join(REPO_ROOT, 'dsh-fatfish-handoff')

export function packagePath(rel) {
  return join(PKG_ROOT, rel)
}

export function readPackageSource(rel) {
  return readFileSync(packagePath(rel), 'utf8')
}

export async function loadPackage(rel) {
  return import(pathToFileURL(packagePath(rel)).href)
}

export const PACKAGE_MODULES = [
  'index.js',
  'lib/behavior-check.js',
  'lib/core.js',
  'lib/handoff-check.js',
  'lib/handoff-restore.js',
  'lib/handoff-review.js',
  'lib/natural-facts.js',
  'lib/project-scope.js',
  'lib/session-card.js',
  'lib/session-recovery.js',
]
