// 守卫：npm 包边界与 package.json 元数据自洽（只读，不联网、不改文件）。
//
// 判据：
//   - package.json 的 files 中每个条目在包内存在；
//   - 包内实际文件集合 == files 列出的文件 + package.json + LICENSE
//     （package.json 与 LICENSE 按 npm 行为自动包含）；
//   - 测试不混入发布包：包内没有 test/ 目录，files 也不包含 test/ 或 ../test/；
//   - main / exports 的入口存在，engines.dsh 存在且是 semver 范围格式，
//     dsh.bundle.patch 指向的 cordis.patch.yml 存在；
//   - 包内全部 JS 模块（index.js + lib/*.js，动态枚举）都在 files 中。
import fs from 'node:fs'
import { join, resolve, relative, sep } from 'node:path'
import { REPO_ROOT } from '../lib/target.mjs'
import { createChecks } from '../lib/harness.mjs'

const ROOT = process.env.TEST_REPO_ROOT ? resolve(process.env.TEST_REPO_ROOT) : REPO_ROOT
const PKG = join(ROOT, 'dsh-fatfish-handoff')
const checks = createChecks('guard/package')

function toPosix(p) {
  return p.split(sep).join('/')
}

function relToPkg(p) {
  return toPosix(relative(PKG, p))
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function normalizeEntry(entry) {
  return toPosix(String(entry)).replace(/^\.\//, '')
}

function walkFiles(dir, out = []) {
  if (!isDir(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      // npm 不会打包 node_modules / .git；本仓库包内也不应有它们。
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      walkFiles(join(dir, entry.name), out)
    } else if (entry.isFile()) {
      out.push(relToPkg(join(dir, entry.name)))
    }
  }
  return out
}

function resolveExportTargets(value) {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(resolveExportTargets)
  if (value && typeof value === 'object') return Object.values(value).flatMap(resolveExportTargets)
  return []
}

checks.section('package.json 与 files 清单')
let pkg = null
let parseError = ''
try {
  pkg = JSON.parse(fs.readFileSync(join(PKG, 'package.json'), 'utf8'))
} catch (error) {
  parseError = String(error?.message ?? error)
}
checks.check('package.json 存在且可解析', pkg !== null && typeof pkg === 'object', parseError || join(PKG, 'package.json'))

const filesList = Array.isArray(pkg?.files) ? pkg.files : []
checks.check('package.json 的 files 是非空数组', filesList.length > 0, `files=${filesList.length}`)

const fileEntries = filesList.map(normalizeEntry)
const badEntryTypes = filesList.filter((entry) => typeof entry !== 'string')
checks.check(
  'files 中每个条目都是字符串',
  badEntryTypes.length === 0,
  badEntryTypes.length === 0 ? `${filesList.length} 项` : `非字符串：${badEntryTypes.length} 项`,
)
const missingListed = fileEntries.filter((entry) => !isFile(join(PKG, entry)))
checks.check(
  'files 中每个条目在包内存在且为普通文件',
  fileEntries.length === filesList.length && missingListed.length === 0,
  missingListed.length === 0 ? `${fileEntries.length} 项全部存在` : `缺失/不是文件：${missingListed.join(', ')}`,
)
const escapingEntries = fileEntries.filter(
  (entry) => entry.startsWith('../') || entry.includes('/../') || entry === '..' || entry.startsWith('/'),
)
checks.check(
  'files 条目不越出包目录',
  escapingEntries.length === 0,
  escapingEntries.length === 0 ? '' : `越界条目：${escapingEntries.join(', ')}`,
)

checks.section('包内文件集合 == files + package.json + LICENSE')
const actualFiles = walkFiles(PKG).sort()
const expectedFiles = [...new Set([...fileEntries, 'package.json', 'LICENSE'])].sort()
const missingFiles = expectedFiles.filter((name) => !actualFiles.includes(name))
const extraFiles = actualFiles.filter((name) => !expectedFiles.includes(name))
console.log(
  `包内实际文件 ${actualFiles.length} 个；期望 ${expectedFiles.length} 个（files ${fileEntries.length} 项 + package.json + LICENSE，去重后）`,
)
console.log(`包内文件清单：${actualFiles.join(', ')}`)
checks.check(
  '包内实际文件集合与 files + package.json + LICENSE 一致',
  missingFiles.length === 0 && extraFiles.length === 0,
  missingFiles.length === 0 && extraFiles.length === 0
    ? `${actualFiles.length} 个文件`
    : `少 ${missingFiles.length} 个：${missingFiles.join(', ') || '无'}；多 ${extraFiles.length} 个：${extraFiles.join(', ') || '无'}`,
)
checks.check(
  '包内文件数与期望一致',
  actualFiles.length === expectedFiles.length,
  `实际 ${actualFiles.length} / 期望 ${expectedFiles.length}`,
)

checks.section('测试不混入发布包')
const testDir = join(PKG, 'test')
checks.check(
  '包内不存在 test/ 目录',
  !fs.existsSync(testDir),
  fs.existsSync(testDir) ? `${testDir} 存在，测试不应进入 npm 包` : '',
)
const testEntries = fileEntries.filter(
  (entry) => entry === 'test' || entry.startsWith('test/') || entry.includes('../test/') || entry.endsWith('/test'),
)
checks.check(
  'package.json 的 files 不包含 test/ 或 ../test/',
  testEntries.length === 0,
  testEntries.length === 0 ? '' : `包含：${testEntries.join(', ')}`,
)

checks.section('入口、engines.dsh 与 bundle patch')
const main = typeof pkg?.main === 'string' ? normalizeEntry(pkg.main) : null
checks.check('package.json 有字符串 main', main !== null, main ?? 'main 缺失或不是字符串')
checks.check(
  'main 入口文件存在',
  main !== null && isFile(join(PKG, main)),
  main === null ? 'main 缺失' : `${main} ${isFile(join(PKG, main)) ? '存在' : '不存在'}`,
)

let exportsField = pkg?.exports
let dotTargets = []
if (typeof exportsField === 'string') dotTargets = [exportsField]
else if (exportsField && typeof exportsField === 'object' && !Array.isArray(exportsField)) {
  dotTargets = resolveExportTargets(exportsField['.'])
} else if (Array.isArray(exportsField)) {
  dotTargets = resolveExportTargets(exportsField)
}
const normalizedDotTargets = dotTargets.map(normalizeEntry)
checks.check(
  'exports 提供 . 入口',
  normalizedDotTargets.length > 0,
  normalizedDotTargets.length === 0
    ? `exports 未提供 . 入口（当前类型：${typeof exportsField}）`
    : normalizedDotTargets.join(', '),
)
const missingExportTargets = normalizedDotTargets.filter((target) => !isFile(join(PKG, target)))
checks.check(
  'exports["."] 指向的入口文件存在',
  normalizedDotTargets.length > 0 && missingExportTargets.length === 0,
  normalizedDotTargets.length === 0
    ? '没有 . 入口'
    : missingExportTargets.length === 0
      ? normalizedDotTargets.join(', ')
      : `不存在：${missingExportTargets.join(', ')}`,
)
const packageJsonExport =
  exportsField && typeof exportsField === 'object' && !Array.isArray(exportsField)
    ? resolveExportTargets(exportsField['./package.json'])
    : []
if (packageJsonExport.length > 0) {
  const normalized = packageJsonExport.map(normalizeEntry)
  const missing = normalized.filter((target) => !isFile(join(PKG, target)))
  checks.check(
    'exports["./package.json"] 指向的文件存在',
    missing.length === 0,
    missing.length === 0 ? normalized.join(', ') : `不存在：${missing.join(', ')}`,
  )
}
const mainMatchesDot =
  main !== null &&
  normalizedDotTargets.length > 0 &&
  normalizedDotTargets.every((target) => target === main)
checks.check(
  'main 与 exports["."] 指向同一入口',
  mainMatchesDot,
  main === null
    ? 'main 缺失'
    : `main=${main}；exports["."]=${normalizedDotTargets.join(', ') || '(无)'}`,
)

const dshEngine = pkg?.engines?.dsh
checks.check(
  'engines.dsh 存在且为非空字符串',
  typeof dshEngine === 'string' && dshEngine.trim() !== '',
  `engines.dsh=${JSON.stringify(dshEngine)}`,
)
// 只检查「是 semver 范围格式」，不写死最低版本要求。
const SEMVER_RANGE_RE =
  /^\s*(?:\^|~|>=|<=|>|<|=)?\s*v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\s+(?:<|<=|>|>=)\s*v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)?\s*$/
checks.check(
  'engines.dsh 是合法 semver 范围格式',
  typeof dshEngine === 'string' && SEMVER_RANGE_RE.test(dshEngine),
  `value=${JSON.stringify(dshEngine)}`,
)

const patch = pkg?.dsh?.bundle?.patch
checks.check(
  'dsh.bundle.patch 存在且为字符串',
  typeof patch === 'string' && patch.trim() !== '',
  `dsh.bundle.patch=${JSON.stringify(patch)}`,
)
const patchPath = typeof patch === 'string' ? normalizeEntry(patch) : null
checks.check(
  'dsh.bundle.patch 指向的文件存在',
  patchPath !== null && isFile(join(PKG, patchPath)),
  patchPath === null ? 'patch 缺失' : `${patchPath} ${isFile(join(PKG, patchPath)) ? '存在' : '不存在'}`,
)

checks.section('包内 JS 模块覆盖')
const hasIndex = isFile(join(PKG, 'index.js'))
const libDir = join(PKG, 'lib')
let libModules = []
if (isDir(libDir)) {
  libModules = fs
    .readdirSync(libDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => `lib/${entry.name}`)
    .sort()
}
const modules = [...(hasIndex ? ['index.js'] : []), ...libModules]
console.log(`包内 JS 模块 ${modules.length} 个：${modules.join(', ') || '(无)'}`)
checks.check('index.js 存在', hasIndex, hasIndex ? '' : 'index.js 缺失')
checks.check('lib/*.js 可枚举到模块', libModules.length > 0, `lib/*.js=${libModules.length}`)
const modulesNotInFiles = modules.filter((module) => !fileEntries.includes(module))
checks.check(
  '全部包内 JS 模块都在 files 中',
  modules.length > 0 && modulesNotInFiles.length === 0,
  modules.length === 0
    ? '没有枚举到 JS 模块'
    : modulesNotInFiles.length === 0
      ? `${modules.length} 个模块全部在 files 中`
      : `未列入 files：${modulesNotInFiles.join(', ')}`,
)

checks.section('包边界统计')
console.log(
  `实际包内文件 ${actualFiles.length} 个；files 条目 ${fileEntries.length} 个；JS 模块 ${modules.length} 个（index.js ${hasIndex ? 1 : 0} + lib/*.js ${libModules.length}）`,
)
console.log(`package.json 名称：${pkg?.name ?? '(无)'}；版本：${pkg?.version ?? '(无)'}；engines.dsh：${dshEngine ?? '(无)'}`)

checks.summary()
