// 守卫：公开文档的完整性、导航覆盖、链接有效性与文档卫生。
//
// 判据来源：docs/项目文档与Agent指令整理规范.md
//   - AGENTS.md 暂定阈值：警告 16000 B、硬失败 24000 B；另有下限兜底防删空。
//   - docs/ 下的每个 .md 都必须从 AGENTS.md 的触发条件导航可达（禁止孤岛）。
//   - 公开文件不得出现本机绝对路径/账号或机器专属信息。
//
// 覆盖边界（明确写出，避免「以为查了」）：
//   - 只检查下方 PUBLIC_DOCS 显式列出的文件；清单里的文件缺失直接判红。
//   - Markdown 相对链接：跳过 fenced code block 与行内代码 span（其中的链接语法
//     不算真实链接），跳过 http(s)/mailto/data/# 锚点；目标按「文档所在目录」与
//     「仓库根」两处解析，含 `../` 的链接也会检查。
//   - 反引号里的仓库相对路径（如 `docs/TESTING.md`、`test/...`）不在本守卫范围内；
//     这些路径可能由其他守卫或人工核对。本脚本会打印这一边界，不会静默漏查清单文档。
//   - 绝对路径只按模式扫描：`[A-Za-z]:\`、`C:\Users`、`D:\workspace`、`AppData\Local`；
//     不用短字符串（如账号缩写）做匹配，避免误报。
import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { REPO_ROOT } from '../lib/target.mjs'
import { createChecks } from '../lib/harness.mjs'

const ROOT = process.env.TEST_REPO_ROOT ? resolve(process.env.TEST_REPO_ROOT) : REPO_ROOT
const checks = createChecks('guard/docs')

const DOCS_FILES = [
  '项目地图.md',
  '维护手册.md',
  'TESTING.md',
  'DECISIONS.md',
  'TODO.md',
  '踩坑清单.md',
  '审查判据.md',
  '项目文档与Agent指令整理规范.md',
]

// 公开文档清单（显式列出；缺失必须失败，不能当「不适用」跳过）。
const PUBLIC_DOCS = [
  'AGENTS.md',
  'README.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'dsh-fatfish-handoff/README.md',
  ...DOCS_FILES.map((name) => `docs/${name}`),
]

const AGENTS_WARN_BYTES = 16000
const AGENTS_HARD_BYTES = 24000
const AGENTS_MIN_BYTES = 5000

const REQUIRED_AGENTS_ANCHORS = [
  { needle: '## 按需加载', why: '触发条件导航表是入口的加载入口' },
  { needle: '## 硬约束', why: '硬约束编号被全仓引用，删除会让引用悬空' },
  { needle: '## 项目结构', why: '项目结构是定位源码与包边界的入口' },
  { needle: '## 怎么改这个项目', why: '修改流程是每次改代码都要走的步骤' },
  { needle: '## 遇到不确定', why: '不确定时的查证路径缺失会诱发编造' },
  { needle: '## 文档与记忆的边界', why: '文档与记忆边界是跨会话规则落点' },
]

function abs(rel) {
  return join(ROOT, rel)
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function readText(rel) {
  try {
    return fs.readFileSync(abs(rel), 'utf8')
  } catch {
    return null
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ---------------------------------------------------------------------------
checks.section('公开文档清单存在性')
for (const rel of PUBLIC_DOCS) {
  const p = abs(rel)
  const ok = isFile(p)
  checks.check(`文档存在：${rel}`, ok, ok ? `${fs.statSync(p).size} B` : '文件缺失或不是普通文件')
}

let docsDirFiles = []
try {
  docsDirFiles = fs
    .readdirSync(abs('docs'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort()
} catch {
  docsDirFiles = []
}
const expectedDocs = [...DOCS_FILES].sort()
const extraDocs = docsDirFiles.filter((name) => !expectedDocs.includes(name))
const missingDocs = expectedDocs.filter((name) => !docsDirFiles.includes(name))
checks.check(
  'docs/ 下的 md 文件与守卫清单一致',
  extraDocs.length === 0 && missingDocs.length === 0,
  `实际 ${docsDirFiles.length} 个、清单 ${expectedDocs.length} 个` +
    (extraDocs.length ? `；多出：${extraDocs.join(', ')}` : '') +
    (missingDocs.length ? `；缺少：${missingDocs.join(', ')}` : ''),
)

// ---------------------------------------------------------------------------
checks.section('AGENTS.md 体积守卫')
let agentsBuf = null
let agentsText = null
try {
  agentsBuf = fs.readFileSync(abs('AGENTS.md'))
  agentsText = agentsBuf.toString('utf8')
} catch {
  agentsBuf = null
  agentsText = null
}
const agentsBytes = agentsBuf ? agentsBuf.length : -1
console.log(
  `AGENTS.md = ${agentsBytes} B；阈值：警告 ${AGENTS_WARN_BYTES} B / 硬失败 ${AGENTS_HARD_BYTES} B / 下限 ${AGENTS_MIN_BYTES} B` +
    '（暂定值见 docs/项目文档与Agent指令整理规范.md）',
)
checks.check(
  `AGENTS.md 体积不超过硬失败阈值（${AGENTS_HARD_BYTES} B）`,
  agentsBytes >= 0 && agentsBytes <= AGENTS_HARD_BYTES,
  agentsBytes < 0
    ? 'AGENTS.md 缺失，无法测体积'
    : agentsBytes > AGENTS_HARD_BYTES
      ? `超出 ${agentsBytes - AGENTS_HARD_BYTES} B：先把细节搬进 docs/ 再提交`
      : `${agentsBytes} B`,
)
checks.check(
  `AGENTS.md 体积在警告线内（${AGENTS_WARN_BYTES} B）`,
  agentsBytes >= 0 && agentsBytes <= AGENTS_WARN_BYTES,
  agentsBytes < 0
    ? 'AGENTS.md 缺失，无法测体积'
    : agentsBytes > AGENTS_WARN_BYTES
      ? `超出警告线 ${agentsBytes - AGENTS_WARN_BYTES} B：下次加内容容易顶到硬失败`
      : `${agentsBytes} B`,
)
checks.check(
  `AGENTS.md 体积不低于下限（${AGENTS_MIN_BYTES} B，防删空）`,
  agentsBytes >= AGENTS_MIN_BYTES,
  agentsBytes < 0
    ? 'AGENTS.md 缺失，无法测体积'
    : agentsBytes < AGENTS_MIN_BYTES
      ? `仅 ${agentsBytes} B：疑似被删空`
      : `${agentsBytes} B`,
)

checks.section('AGENTS.md 必备结构锚点')
for (const { needle, why } of REQUIRED_AGENTS_ANCHORS) {
  const ok = agentsText !== null && agentsText.includes(needle)
  checks.check(`AGENTS.md 含结构锚点：${needle}`, ok, ok ? '' : `找不到；${why}`)
}

// ---------------------------------------------------------------------------
function stripFencedBlocks(text) {
  const lines = text.split(/\r?\n/)
  const out = []
  let fence = null
  let fences = 0
  for (const line of lines) {
    const m = line.match(/^\s*(`{3,}|~{3,})/)
    if (m) {
      if (fence === null) {
        fence = m[1][0].repeat(3)
        fences++
        out.push('')
        continue
      }
      if (line.trim().startsWith(fence)) {
        fence = null
        out.push('')
        continue
      }
    }
    out.push(fence === null ? line : '')
  }
  return { text: out.join('\n'), fences }
}

function stripInlineCode(text) {
  let spans = 0
  const out = text.replace(/(`+)([^`]*?)\1/g, () => {
    spans++
    return 'CODE'
  })
  return { text: out, spans }
}

const LINK_RE = /\[[^\]]*\]\(([^)\r\n]+)\)/g
const EXTERNAL_RE = /^(?:https?:|mailto:|data:)/i

checks.section('Markdown 相对链接')
console.log(
  '覆盖边界：跳过 fenced code block 与行内代码 span；跳过 http(s)/mailto/data/# 链接；' +
    '目标按文档所在目录与仓库根两处解析；反引号中的仓库路径引用不在此项（只查 Markdown 相对链接）。',
)

let totalLinks = 0
let externalLinks = 0
let totalFences = 0
let totalInlineSpans = 0
let totalInlineLinkSyntax = 0
for (const rel of PUBLIC_DOCS) {
  const raw = readText(rel)
  if (raw === null) {
    checks.check(`相对链接有效：${rel}`, false, '文档缺失，无法解析链接')
    continue
  }
  const fenced = stripFencedBlocks(raw)
  totalFences += fenced.fences
  const inline = stripInlineCode(fenced.text)
  totalInlineSpans += inline.spans
  const text = inline.text
  // 行内代码里保留的链接语法被替换成 CODE，不会进入下面的匹配；这里单独统计，
  // 以免读者误以为它们被当成了真实链接。
  for (const m of raw.matchAll(/`([^`]*)`/g)) {
    if (/\]\([^)]*\)/.test(m[1])) totalInlineLinkSyntax++
  }

  const docDir = dirname(abs(rel))
  let docLinks = 0
  let docExternal = 0
  const broken = []
  for (const m of text.matchAll(LINK_RE)) {
    let target = m[1].trim()
    if (target.startsWith('<')) {
      const end = target.indexOf('>')
      if (end > 0) target = target.slice(1, end)
    } else {
      target = target.split(/\s+/)[0]
    }
    if (!target || target.startsWith('#') || EXTERNAL_RE.test(target)) {
      docExternal++
      continue
    }
    const clean = target.split('#')[0].split('?')[0]
    if (!clean) {
      docExternal++
      continue
    }
    docLinks++
    let decoded = clean
    try {
      decoded = decodeURIComponent(clean)
    } catch {
      // 保留原样路径继续检查；下面找不到时会报出断链。
    }
    const fromDoc = resolve(docDir, decoded)
    const fromRoot = resolve(ROOT, decoded)
    if (!fs.existsSync(fromDoc) && !fs.existsSync(fromRoot)) broken.push(target)
  }
  totalLinks += docLinks
  externalLinks += docExternal
  checks.check(
    `相对链接有效：${rel}（${docLinks} 条）`,
    broken.length === 0,
    broken.length === 0 ? `外部/锚点链接 ${docExternal} 条已跳过` : `断链：${broken.join(' | ')}`,
  )
  for (const b of broken) console.log(`  [断链] ${rel} → ${b}`)
}
console.log(
  `共核对相对链接 ${totalLinks} 条；跳过外部/锚点链接 ${externalLinks} 条；` +
    `跳过 fenced code block ${totalFences} 处、行内代码 span ${totalInlineSpans} 个（其中含链接语法的行内代码 ${totalInlineLinkSyntax} 处）。`,
)
checks.check('至少核对到一条相对链接', totalLinks > 0, `实际 ${totalLinks} 条`)

// ---------------------------------------------------------------------------
checks.section('孤岛文档与导航覆盖')
for (const name of DOCS_FILES) {
  const needle = `docs/${name}`
  const ok = agentsText !== null && agentsText.includes(needle)
  checks.check(
    `AGENTS.md 导航覆盖 docs/${name}`,
    ok,
    ok ? '' : `AGENTS.md 中找不到 ${needle}（孤岛/导航缺失）`,
  )
}

const readmeText = readText('README.md')
let navSection = null
if (readmeText !== null) {
  const navStart = readmeText.indexOf('## 文档导航')
  if (navStart >= 0) {
    const rest = readmeText.slice(navStart + '## 文档导航'.length)
    const next = rest.search(/\n## /)
    navSection = next >= 0 ? rest.slice(0, next) : rest
  }
}
checks.check(
  'README.md 含「## 文档导航」章节',
  navSection !== null,
  navSection === null ? 'README.md 缺失或没有该章节' : '',
)
for (const name of DOCS_FILES) {
  const needle = `docs/${name}`
  const ok = navSection !== null && navSection.includes(needle)
  checks.check(
    `README 文档导航覆盖 docs/${name}`,
    ok,
    ok ? '' : `README.md 的「## 文档导航」中找不到 ${needle}`,
  )
}

// ---------------------------------------------------------------------------
const ABS_PATTERNS = [
  { label: '盘符绝对路径（[A-Za-z]:\\）', re: /[A-Za-z]:\\/ },
  { label: 'C:\\Users', re: /C:\\Users/i },
  { label: 'D:\\workspace', re: /D:\\workspace/i },
  { label: 'AppData\\Local', re: /AppData\\Local/i },
]

checks.section('公开文件绝对路径/机器专属信息')
for (const rel of PUBLIC_DOCS) {
  const text = readText(rel)
  if (text === null) {
    checks.check(`无本机绝对路径模式：${rel}`, false, '文档缺失，无法扫描')
    continue
  }
  const hits = []
  for (const { label, re } of ABS_PATTERNS) {
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
    for (const m of text.matchAll(global)) {
      const line = text.slice(0, m.index).split(/\r?\n/).length
      const snippet = text.slice(Math.max(0, m.index - 30), m.index + 60).replace(/\s+/g, ' ')
      hits.push(`${label} @L${line}: ${snippet}`)
    }
  }
  checks.check(
    `无本机绝对路径模式：${rel}`,
    hits.length === 0,
    hits.length === 0 ? '' : hits.join(' | '),
  )
  for (const hit of hits) console.log(`  [命中] ${rel} ${hit}`)
}

// ---------------------------------------------------------------------------
checks.section('覆盖统计')
console.log(`公开文档：${PUBLIC_DOCS.length} 份（含 docs/*.md ${DOCS_FILES.length} 份）`)
console.log(`相对链接：${totalLinks} 条；断链检查覆盖的文档：${PUBLIC_DOCS.length} 份`)
console.log(`AGENTS.md 体积：${agentsBytes} B`)
console.log(`docs 导航覆盖：${DOCS_FILES.length} 份（AGENTS.md 与 README.md 两处）`)
console.log('未覆盖项：反引号中的仓库相对路径引用（按设计不在 verify-docs 中检查）；docs-dsh-api/ 与 temp/ 不在公开文档扫描清单。')

checks.summary()
