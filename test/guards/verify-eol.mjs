// 守卫：公开文本文件使用 LF 行尾、且不带 UTF-8 BOM。
//
// 范围：
//   - 仓库根的公开文件（AGENTS.md、README.md、CONTRIBUTING.md、CHANGELOG.md、
//     LICENSE、.gitignore、.gitattributes 等，按存在情况）；
//   - docs/、test/、dsh-fatfish-handoff/ 下的文本文件（按扩展名/文件名过滤）。
//   - 排除 .git/、node_modules/、temp/、.dsh/、.dsh-handoff/、
//     .dsh-fatfishdream-memory/、docs-dsh-api/、.vs/ 与二进制文件（png 等）。
//
// 目录不存在时不报错（可选目录跳过），但若一个文本文件都没扫描到会判红，
// 避免“空扫描=全绿”。
import fs from 'node:fs'
import { join, resolve, relative, sep, extname } from 'node:path'
import { REPO_ROOT } from '../lib/target.mjs'
import { createChecks } from '../lib/harness.mjs'

const ROOT = process.env.TEST_REPO_ROOT ? resolve(process.env.TEST_REPO_ROOT) : REPO_ROOT
const checks = createChecks('guard/eol')

const ROOT_PUBLIC_FILES = [
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  'AGENTS.md',
  'README.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'LICENSE',
]
const SCAN_DIRS = ['docs', 'test', 'dsh-fatfish-handoff']
const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'temp',
  '.dsh',
  '.dsh-handoff',
  '.dsh-fatfishdream-memory',
  'docs-dsh-api',
  '.vs',
])
const TEXT_EXTS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.txt',
  '.toml',
  '.sh',
  '.py',
  '.ps1',
  '.html',
  '.css',
])
const TEXT_NAMES = new Set([
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.npmignore',
  'LICENSE',
])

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

function toPosix(p) {
  return p.split(sep).join('/')
}

const files = new Map()
const missingRootFiles = []
const missingDirs = []
let skippedNonText = 0

for (const name of ROOT_PUBLIC_FILES) {
  const p = join(ROOT, name)
  if (isFile(p)) files.set(toPosix(relative(ROOT, p)), p)
  else missingRootFiles.push(name)
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue
      walk(join(dir, entry.name))
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase()
      if (TEXT_EXTS.has(ext) || TEXT_NAMES.has(entry.name)) {
        const p = join(dir, entry.name)
        files.set(toPosix(relative(ROOT, p)), p)
      } else {
        skippedNonText++
      }
    }
  }
}

for (const dir of SCAN_DIRS) {
  const p = join(ROOT, dir)
  if (isDir(p)) walk(p)
  else missingDirs.push(dir)
}

const entries = [...files.entries()].sort(([a], [b]) => a.localeCompare(b))
const crFiles = []
const bomFiles = []
const groupCounts = { root: 0, docs: 0, test: 0, package: 0 }
let binarySkipped = 0

for (const [rel, absPath] of entries) {
  let buf
  try {
    buf = fs.readFileSync(absPath)
  } catch (error) {
    crFiles.push({ rel, cr: 0, error: `读取失败：${error?.message ?? error}` })
    continue
  }
  // 文本扩展名之外仍可能混入二进制：含 NUL 字节的一律跳过并单独计数。
  if (buf.includes(0)) {
    binarySkipped++
    continue
  }
  if (rel.startsWith('docs/')) groupCounts.docs++
  else if (rel.startsWith('test/')) groupCounts.test++
  else if (rel.startsWith('dsh-fatfish-handoff/')) groupCounts.package++
  else groupCounts.root++

  let cr = 0
  let crlf = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d) {
      cr++
      if (buf[i + 1] === 0x0a) crlf++
    }
  }
  if (cr > 0) crFiles.push({ rel, cr, crlf })
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    bomFiles.push(rel)
  }
}

checks.section('扫描范围')
console.log(
  `扫描文本文件 ${entries.length} 个（根 ${groupCounts.root}、docs ${groupCounts.docs}、test ${groupCounts.test}、dsh-fatfish-handoff ${groupCounts.package}）`,
)
console.log(
  `排除目录：${[...EXCLUDED_DIRS].join('、')}；跳过的非文本/二进制文件：${skippedNonText + binarySkipped} 个`,
)
if (missingDirs.length > 0) console.log(`不存在的可选目录（跳过）：${missingDirs.join('、')}`)
if (missingRootFiles.length > 0) console.log(`不存在的根公开文件（由其他守卫负责）：${missingRootFiles.join('、')}`)

checks.check('扫描到至少一个文本文件', entries.length > 0, `实际 ${entries.length} 个`)

checks.section('行尾：只允许 LF（不允许 CRLF / CR）')
for (const f of crFiles.slice(0, 30)) {
  console.log(
    `  [行尾] ${f.rel}：CR=${f.cr}${f.crlf !== undefined ? `（其中 CRLF=${f.crlf}）` : ''}${f.error ? `；${f.error}` : ''}`,
  )
}
if (crFiles.length > 30) console.log(`  …还有 ${crFiles.length - 30} 个带 CR 的文件`)
checks.check(
  '所有扫描到的文本文件仅含 LF（无 CRLF / 裸 CR）',
  entries.length > 0 && crFiles.length === 0,
  crFiles.length === 0
    ? `检查 ${entries.length} 个文件`
    : `${crFiles.length} 个文件带 CR：${crFiles
        .slice(0, 8)
        .map((f) => f.rel)
        .join(', ')}${crFiles.length > 8 ? ` …等 ${crFiles.length} 个` : ''}`,
)

checks.section('编码：文本文件不带 UTF-8 BOM')
for (const rel of bomFiles.slice(0, 30)) console.log(`  [BOM] ${rel}`)
if (bomFiles.length > 30) console.log(`  …还有 ${bomFiles.length - 30} 个带 BOM 的文件`)
checks.check(
  '所有扫描到的文本文件不带 UTF-8 BOM',
  entries.length > 0 && bomFiles.length === 0,
  bomFiles.length === 0
    ? `检查 ${entries.length} 个文件`
    : `${bomFiles.length} 个文件带 BOM：${bomFiles.join(', ')}`,
)

checks.section('统计')
console.log(`已检查文本文件：${entries.length} 个；带 CR：${crFiles.length} 个；带 BOM：${bomFiles.length} 个`)
console.log('覆盖边界：只扫描公开根文件与 docs/、test/、dsh-fatfish-handoff/ 下的文本文件；不扫描 .git、node_modules、temp、.dsh*、docs-dsh-api 与二进制文件。')

checks.summary()
