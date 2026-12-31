// 守卫：docs/项目地图.md 里的「符号 + 行号」引用必须还能在包源码里对上。
//
// 地图行号是 2026-12-31 的源码快照；改代码后行号会漂移。本守卫不信任行号本身，
// 而是按地图中引用的符号/锚点回到 dsh-fatfish-handoff/ 的 JS 源码核对：
//   1) 行号/区间在当前文件中不越界、起止合法；
//   2) 有文件前缀（index/core/handoff-check/... 或 lib/*.js）时只查该文件；
//      无文件前缀时查全部 10 个包内 JS 文件，至少一个文件对应行含符号；
//   3) 直接符号锚点命不中时，使用下方显式的「上下文锚点」表（少量、具体，
//      每项写明期望的代码片段）复核；再不行才允许极小的 allowlist（地图格式示例）。
//
// 覆盖统计一定会打印：引用总数、直接符号锚点覆盖、上下文锚点覆盖、allowlist、
// 未覆盖项。未覆盖的条目逐条列出原因，不允许「只查一部分却全绿」。
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { REPO_ROOT } from '../lib/target.mjs'
import { createChecks } from '../lib/harness.mjs'

const ROOT = process.env.TEST_REPO_ROOT ? resolve(process.env.TEST_REPO_ROOT) : REPO_ROOT
const MAP_FILE = join(ROOT, 'docs', '项目地图.md')
const PKG_ROOT = join(ROOT, 'dsh-fatfish-handoff')
const checks = createChecks('guard/map-anchors')

// 地图中使用的文件前缀/简称 → 包内真实文件（全部 10 个 JS 文件）。
const PACKAGE_FILES = {
  index: 'index.js',
  core: 'lib/core.js',
  'session-card': 'lib/session-card.js',
  'natural-facts': 'lib/natural-facts.js',
  'behavior-check': 'lib/behavior-check.js',
  'handoff-check': 'lib/handoff-check.js',
  'handoff-review': 'lib/handoff-review.js',
  'handoff-restore': 'lib/handoff-restore.js',
  'session-recovery': 'lib/session-recovery.js',
  'project-scope': 'lib/project-scope.js',
}
const FILE_KEYS = Object.keys(PACKAGE_FILES)

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NAME_ALT = FILE_KEYS.map(escapeRe).join('|')
const DIRECT_HINT_RE = new RegExp(
  `(?:^|[^A-Za-z0-9_-])(?:lib\\/)?(${NAME_ALT})(?:\\.js)?$`,
)
const TOKEN_FILE_RE = new RegExp(`^(?:lib/)?(?:${NAME_ALT})(?:\\.js)?$`)
const SOURCE_FILE_EXT_RE =
  /^[A-Za-z0-9_./\\-]+\.(?:js|mjs|cjs|json|yml|yaml|md|txt)$/
const REF_RE = /L(\d+)(?:\s*[–—\-]\s*L?(\d+))?/g

// allowlist 只放「不是源码行号引用」的格式示例；每项都必须精确命中地图行文本。
const ALLOWLIST = [
  {
    ref: 'L123',
    mapContains: '`symbol`（L123）',
    why: '地图第 4 行的格式示例（`symbol`（L123）），不是源码引用',
  },
]

// 上下文锚点：地图中有些引用描述的是某个已锚定符号内部的具体行（如
// inspectHandoff 的 L207），或符号实现里的具体片段；这些行本身不含符号名。
// 这里逐条写出期望命中的源码片段，命中即视为锚点校验通过；未命中则失败。
// 键为 `ref + mapContains`，避免同一个 L#### 在其它章节被误套。
const CONTEXT_ANCHORS = [
  {
    ref: 'L1107–L1111',
    mapContains: '再调度（L1107–L1111）',
    file: 'index',
    contains: ['captured?.waiting'],
    why: 'waitingForTurn 的 turn/end 再调度分支',
  },
  {
    ref: 'L1178',
    mapContains: '命令 handler',
    file: 'index',
    contains: ['handler: async (invocation)'],
    why: '/handoff 命令 handler 定义行',
  },
  {
    ref: 'L1187–L1198',
    mapContains: 'L1187–L1198 注释',
    file: 'core',
    contains: ['Deterministic evidence check of one model self-report'],
    why: 'assessReport 的前导注释块',
  },
  {
    ref: 'L1213–L1338',
    mapContains: '逻辑在 L1213–L1338',
    file: 'core',
    contains: ['if (cardCheck?.conflict)'],
    why: 'assessReport 主体：任务卡/文件/下一步核对',
  },
  {
    ref: 'L5',
    mapContains: '正则在 L5',
    file: 'behavior-check',
    contains: ['const rule = /^(?:(do not edit'],
    why: 'literalFileRule 使用的正则常量',
  },
  {
    ref: 'L206',
    mapContains: 'L206 用传入的',
    file: 'handoff-check',
    contains: ['lines.findIndex(line => line.startsWith(marker))'],
    why: 'inspectHandoff 用传入 marker 前缀定位结束行',
  },
  {
    ref: 'L207',
    mapContains: 'L207',
    file: 'handoff-check',
    contains: ['ctx-guard-end:|dsh-fatfish-handoff-end:'],
    why: 'inspectHandoff 结束标记唯一性检查',
  },
  {
    ref: 'L237–L240',
    mapContains: 'L237–L240',
    file: 'handoff-check',
    contains: ['const heading = /^#{1,6}'],
    why: 'inspectHandoff 章节标题解析',
  },
  {
    ref: 'L260–L261',
    mapContains: '最重要的事实」（L260–L261）',
    file: 'handoff-check',
    contains: ["intro.includes('用途')"],
    why: 'inspectHandoff 开头用途/当前事实检查',
  },
  {
    ref: 'L219–L256',
    mapContains: '可核对行（L219–L256）',
    file: 'handoff-check',
    contains: ['let historical = false'],
    why: 'inspectHandoff 历史/失效/撤回段落收集',
  },
  {
    ref: 'L547',
    mapContains: '（L547）用',
    file: 'index',
    contains: ['admitHandoffReceipts(decision.messages'],
    why: 'agent/pre-step 接纳交接回执',
  },
  {
    ref: 'L446–L456',
    mapContains: '（core L446–L456）',
    file: 'core',
    contains: ['const check = source?.guardHandoff'],
    why: 'applyGuardEvent 折叠交接单回执分支',
  },
  {
    ref: 'L222',
    mapContains: '超时 60 秒（L222）',
    file: 'handoff-review',
    contains: ['setTimeout(stop, 60000)'],
    why: 'reviewDraft 60 秒超时',
  },
  {
    ref: 'L228',
    mapContains: 'tokens（L228）',
    file: 'handoff-review',
    contains: ['provider: route.provider, model: route.model'],
    why: 'reviewDraft 审稿调用参数',
  },
  {
    ref: 'L825',
    mapContains: 'L825',
    file: 'index',
    contains: ['review.capture(session, project)'],
    why: 'requestHandoff 捕获审稿用户消息',
  },
  {
    ref: 'L1079',
    mapContains: '触发器（index L1079）',
    file: 'index',
    contains: ["ctx.on('session/event'"],
    why: 'session/event 监听注册',
  },
  {
    ref: 'L786–L794',
    mapContains: '（index L786–L794',
    file: 'index',
    contains: ['message.source.guardDraftWithdrawalPending = true'],
    why: 'requestHandoff 撤回待核验提示',
  },
  {
    ref: 'L375–L378',
    mapContains: 'handoff-check L375–L378',
    file: 'handoff-check',
    contains: ['if (job.withdrawalPending)'],
    why: 'checkWrite 跳过审稿的撤回待核验分支',
  },
  {
    ref: 'L1144',
    mapContains: '自动触发分支（L1144）',
    file: 'index',
    contains: ['if (options.manualChecksOnly) return'],
    why: 'session/event 自动触发分支的手动限制',
  },
  {
    ref: 'L1325',
    mapContains: '（L1325）',
    file: 'index',
    contains: ['${session.id}-${stamp}.md'],
    why: '/handoff draft 草稿文件名',
  },
  {
    ref: 'L1334–L1339',
    mapContains: '（L1334–L1339）',
    file: 'index',
    contains: ['交接单文件写入失败：'],
    why: '/handoff draft 写文件失败回执',
  },
  {
    ref: 'L1191',
    mapContains: '已有排队自检（L1191）',
    file: 'index',
    contains: ["state.probe.status === 'queued'"],
    why: '/handoff check 已有排队自检检查',
  },
  {
    ref: 'L1753',
    mapContains: '最重要的事实」（L1753）',
    file: 'core',
    contains: ['用途：新对话冷启动'],
    why: 'buildHandoffInstruction 开头要求',
  },
  {
    ref: 'L1755–L1772',
    mapContains: '规则 L1755–L1772',
    file: 'core',
    contains: ['1. **任务来源与授权边界**'],
    why: 'buildHandoffInstruction 十一节标题与规则',
  },
  {
    ref: 'L1799',
    mapContains: '说明 L1799',
    file: 'core',
    contains: ['本次指示未列出固定禁令'],
    why: 'buildHandoffInstruction 无固定禁令时的说明',
  },
  {
    ref: 'L1800',
    mapContains: '在 L1800 指定',
    file: 'core',
    contains: ['在第 11 节全部正文之后'],
    why: 'buildHandoffInstruction 结束标记要求',
  },
  {
    ref: 'L1264–L1275',
    mapContains: 'L1264–L1275',
    file: 'index',
    contains: ['已把写交接单的请求交给模型，尚未确认写入'],
    why: '/handoff 成功回执文本',
  },
  {
    ref: 'L35–L42',
    mapContains: 'L35–L42',
    file: 'session-card',
    contains: ['const secretPrefix ='],
    why: '隐私/授权文本过滤的底层正则常量',
  },
  {
    ref: 'L56–L59',
    mapContains: 'L56–L59',
    file: 'handoff-review',
    contains: ['scope.last?.project === project'],
    why: 'reviewScope 的 capture 回退一步',
  },
  {
    ref: 'L199–L200',
    mapContains: 'L199–L200',
    file: 'handoff-review',
    contains: ['users.some(containsCredential)'],
    why: 'reviewDraft 直接拒绝含凭据的审稿输入',
  },
  {
    ref: 'L236–L258',
    mapContains: 'L236–L258',
    file: 'handoff-review',
    contains: ['const valid = (ids, rows, max = 3)'],
    why: 'reviewDraft 对审稿结果的有界 id 校验',
  },
  {
    ref: 'L358–L364',
    mapContains: 'L358–L364',
    file: 'handoff-check',
    contains: ['await readBack(fs, original, path, raw, signal)'],
    why: 'checkWrite 读回核对',
  },
  {
    ref: 'L390–L392',
    mapContains: 'L390–L392',
    file: 'handoff-check',
    contains: ["const candidate = plan.status === 'verified' && restoration("],
    why: 'checkWrite 调用 restoration/alignments 候选',
  },
  {
    ref: 'L1173–L1177',
    mapContains: 'L1173–L1177',
    file: 'index',
    contains: ["hint: 'draft | check'"],
    why: '/handoff 命令描述与提示',
  },
  {
    ref: 'L1299–L1301',
    mapContains: 'L1299–L1301',
    file: 'index',
    contains: ['readSessionCard(session'],
    why: '/handoff draft 读取任务卡',
  },
  {
    ref: 'L1331–L1333',
    mapContains: 'L1331–L1333',
    file: 'index',
    contains: ['交接单已写入：'],
    why: '/handoff draft 成功回执含目标文件与 Markdown',
  },
  {
    ref: 'L782',
    mapContains: 'index L782',
    file: 'index',
    contains: ['buildHandoffInstruction(draft'],
    why: 'requestHandoff 调用 buildHandoffInstruction 的位置',
  },
  {
    ref: 'L1315',
    mapContains: 'index L1315',
    file: 'index',
    contains: ['buildHandoffMarkdown({'],
    why: '/handoff draft 调用 buildHandoffMarkdown 的位置',
  },
  {
    ref: 'L1034',
    mapContains: 'L1034',
    file: 'index',
    contains: ["runAutoProbe(session, 'compression-drop', true)"],
    why: '外部压缩骤降以 force=true 调用 runAutoProbe',
  },
  {
    ref: 'L1164',
    mapContains: 'L1164',
    file: 'index',
    contains: ['maybeCompressionDropProbe(session)'],
    why: 'turn/end 分支里调用 maybeCompressionDropProbe',
  },
  {
    ref: 'L550–L579',
    mapContains: 'L550–L579',
    file: 'index',
    contains: ['recoveryText(session, card, compaction'],
    why: 'agent/pre-step 的恢复参考注入段',
  },
  {
    ref: 'L774',
    mapContains: 'L774',
    file: 'index',
    contains: ["'<!-- dsh-fatfish-handoff-end:' + stamp.slice(-8)"],
    why: 'requestHandoff 生成结束标记',
  },
  {
    ref: 'L1187',
    mapContains: 'L1187/L1252/L1278',
    file: 'index',
    contains: ["if (command.verb === 'check')"],
    why: '/handoff check 命令分支',
  },
  {
    ref: 'L1187',
    mapContains: '（L1187 起）',
    file: 'index',
    contains: ["if (command.verb === 'check')"],
    why: '手动 /handoff check 分支起点',
  },
  {
    ref: 'L1237–L1249',
    mapContains: 'L1237–L1249',
    file: 'index',
    contains: ["queueProbe(agent, 'manual')"],
    why: '/handoff check 的对话内回退路径',
  },
  {
    ref: 'L1278',
    mapContains: 'L1187/L1252/L1278',
    file: 'index',
    contains: ['Only an explicit current root owner'],
    why: '/handoff draft 分支起始注释',
  },
]

let mapText = null
try {
  mapText = fs.readFileSync(MAP_FILE, 'utf8')
} catch {
  mapText = null
}

const sources = {}
const missingSourceFiles = []
for (const key of FILE_KEYS) {
  try {
    const text = fs.readFileSync(join(PKG_ROOT, PACKAGE_FILES[key]), 'utf8')
    sources[key] = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
  } catch {
    missingSourceFiles.push(PACKAGE_FILES[key])
  }
}

const mapLines = mapText === null ? [] : mapText.split(/\r?\n/)
const refs = []
for (let lineIndex = 0; lineIndex < mapLines.length; lineIndex++) {
  const line = mapLines[lineIndex]
  for (const m of line.matchAll(REF_RE)) {
    const start = Number(m[1])
    const end = m[2] ? Number(m[2]) : null
    const ref = end === null ? `L${start}` : `L${start}–L${end}`
    const prefix = line.slice(0, m.index)
    const suffix = line.slice(m.index + m[0].length)
    // 文件前缀必须紧贴 L 引用（允许中间有反引号/空白），例如 core L1537、
    // index L765、`lib/handoff-check.js` L502；不是「本行最近出现的文件名」。
    const compactPrefix = prefix.replace(/[`\s]+$/, '')
    const hintMatch = compactPrefix.match(DIRECT_HINT_RE)
    const hint = hintMatch ? hintMatch[1] : null
    refs.push({ mapLine: lineIndex + 1, line, prefix, suffix, start, end, ref, hint })
  }
}

function backtickTokens(text, limit, fromStart = false) {
  const tokens = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim())
  const out = []
  const indexes = fromStart
    ? Array.from({ length: tokens.length }, (_, i) => i)
    : Array.from({ length: tokens.length }, (_, i) => tokens.length - 1 - i)
  for (const i of indexes) {
    if (out.length >= limit) break
    const token = tokens[i]
    if (!token) continue
    if (TOKEN_FILE_RE.test(token)) continue
    if (SOURCE_FILE_EXT_RE.test(token)) continue
    out.push(token)
  }
  return out
}

function bareTokens(text, limit) {
  const ids = [...text.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g)].map((m) => m[0])
  const out = []
  for (let i = ids.length - 1; i >= 0 && out.length < limit; i--) {
    const token = ids[i]
    if (FILE_KEYS.includes(token) || token === 'L') continue
    out.push(token)
  }
  return out
}

function candidateStrings(token) {
  const out = []
  const weakLiterals = new Set(['true', 'false', 'null', 'undefined', 'fork'])
  const add = (value) => {
    const s = String(value ?? '').trim()
    if (s.length < 2 || out.includes(s)) return
    out.push(s)
  }
  const raw = token.trim()
  if (!raw) return out
  add(raw)
  const cleaned = raw.replace(/\.\.\./g, '').replace(/\*+$/g, '').trim()
  add(cleaned)
  add(cleaned.replace(/^[`[\](){}]+|[`[\](){}]+$/g, ''))
  const call = cleaned.match(/^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/)
  if (call) add(call[1])
  const looksLikeExpression = /[{}<>*:=\s]|['"\/?,]/.test(cleaned)
  // 事件名/路径（session/event、/handoff check 等）和带占位符的模板
  // （<handoffDir>/HANDOFF-<stamp>.md）只按完整 token 匹配，不拆出
  // session/handoff/seq 这类过弱的片段。
  const looksLikePathOrEvent = /[\/]/.test(cleaned) && !/[{}]/.test(cleaned)
  const hasPlaceholder = /<[^>]*>/.test(cleaned)
  if (looksLikeExpression && !looksLikePathOrEvent && !hasPlaceholder) {
    const ids = [...cleaned.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g)]
      .map((m) => m[0])
      .filter((s) => s.length >= 3)
      .sort((a, b) => b.length - a.length)
    for (const id of ids) add(id)
  } else {
    const first = cleaned.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/)
    if (first) add(first[0])
  }
  // 字面量（true/false/fork 等）作为锚点太弱：排到具体符号之后，只有没有
  // 具体候选命中时才回退到它们。
  return out.sort((a, b) => Number(weakLiterals.has(a)) - Number(weakLiterals.has(b)))
}

function includesCandidate(sliceText, candidate) {
  if (sliceText.includes(candidate)) return true
  // 允许源码里的可选链写法：地图写 `lastCompaction.seq`，源码是
  // `lastCompaction?.seq`。
  const compact = (s) => s.replace(/\?\./g, '.')
  return compact(sliceText).includes(compact(candidate))
}

function sliceFor(fileKey, start, end) {
  const lines = sources[fileKey]
  if (!lines) return { error: `${PACKAGE_FILES[fileKey]} 缺失` }
  if (start < 1 || end < start || end > lines.length) {
    return { error: `行号/区间越界 [${start}, ${end}]（文件共 ${lines.length} 行）` }
  }
  return { text: lines.slice(start - 1, end).join('\n') }
}

for (const entry of CONTEXT_ANCHORS) entry.matched = 0

const results = []
for (const occ of refs) {
  const end = occ.end ?? occ.start
  const allow = ALLOWLIST.find(
    (item) => item.ref === occ.ref && occ.line.includes(item.mapContains),
  )
  if (allow) {
    results.push({ ...occ, status: 'allowlist', allow })
    continue
  }

  const contextEntries = CONTEXT_ANCHORS.filter(
    (item) => item.ref === occ.ref && occ.line.includes(item.mapContains),
  )
  if (contextEntries.length > 0) {
    const reasons = []
    let matched = null
    for (const entry of contextEntries) {
      const slice = sliceFor(entry.file, occ.start, end)
      if (slice.error) {
        reasons.push(`${entry.file}: ${slice.error}`)
        continue
      }
      const hit = entry.contains.find((needle) => includesCandidate(slice.text, needle))
      if (hit) {
        entry.matched++
        matched = { file: entry.file, token: hit, why: entry.why }
        break
      }
      reasons.push(
        `${entry.file}: 期望片段未命中 ${entry.contains.map((s) => JSON.stringify(s)).join(' / ')}`,
      )
    }
    if (matched) {
      results.push({ ...occ, status: 'context', match: matched })
    } else {
      results.push({
        ...occ,
        status: 'fail',
        reason: `上下文锚点未命中：${reasons.join('；')}`,
      })
    }
    continue
  }

  const before = backtickTokens(occ.prefix, 4)
  const beforeBare = before.length > 0 ? [] : bareTokens(occ.prefix, 3)
  const after = backtickTokens(occ.suffix, 2, true)
  const afterBare =
    before.length > 0 || beforeBare.length > 0 || after.length > 0
      ? []
      : bareTokens(occ.suffix, 2)
  const tokens = [...before, ...beforeBare, ...after, ...afterBare]
  const candidates = [...new Set(tokens.flatMap(candidateStrings))]
  if (candidates.length === 0) {
    results.push({
      ...occ,
      status: 'fail',
      reason: '没有可识别的符号/锚点，且不在 allowlist/上下文锚点中',
    })
    continue
  }

  const files = occ.hint ? [occ.hint] : FILE_KEYS
  const reasons = []
  let matched = null
  for (const fileKey of files) {
    const slice = sliceFor(fileKey, occ.start, end)
    if (slice.error) {
      reasons.push(`${fileKey}: ${slice.error}`)
      continue
    }
    const hit = candidates.find((candidate) => includesCandidate(slice.text, candidate))
    if (hit) {
      matched = { file: fileKey, token: hit }
      break
    }
  }
  if (matched) {
    results.push({ ...occ, status: 'anchor', hint: occ.hint, match: matched })
  } else {
    const shown = candidates
      .slice(0, 8)
      .map((s) => JSON.stringify(s))
      .join(', ')
    results.push({
      ...occ,
      status: 'fail',
      reason:
        (reasons.length > 0 ? `${reasons.join('；')}；` : '') +
        `候选锚点均未命中（${shown}${candidates.length > 8 ? ' …' : ''}）`,
    })
  }
}

const anchorResults = results.filter((r) => r.status === 'anchor')
const contextResults = results.filter((r) => r.status === 'context')
const allowResults = results.filter((r) => r.status === 'allowlist')
const failedResults = results.filter((r) => r.status === 'fail')
const boundsFailures = results.filter((r) => /越界/.test(r.reason ?? ''))
const unusedAllowlist = ALLOWLIST.filter(
  (item) => !allowResults.some((r) => r.allow === item),
)
const unusedContextAnchors = CONTEXT_ANCHORS.filter((item) => item.matched === 0)

checks.section('覆盖统计（必须逐项可核对）')
console.log(`地图文件：${MAP_FILE}`)
console.log(`地图行数：${mapLines.length}；L 行号引用总数：${refs.length}`)
console.log(
  `  区间引用：${refs.filter((r) => r.end !== null).length}；单行引用：${refs.filter((r) => r.end === null).length}`,
)
console.log(`  直接符号/锚点校验覆盖：${anchorResults.length}`)
console.log(
  `    其中显式文件前缀：${anchorResults.filter((r) => r.hint).length}；无前缀按全部 ${FILE_KEYS.length} 个文件匹配：${anchorResults.filter((r) => !r.hint).length}`,
)
console.log(`  上下文锚点校验覆盖：${contextResults.length}`)
console.log(`  allowlist 跳过：${allowResults.length}`)
console.log(`  未覆盖/失败：${failedResults.length}`)
console.log(`  源文件：${FILE_KEYS.length} 个 JS 文件（${FILE_KEYS.map((k) => PACKAGE_FILES[k]).join(', ')}）`)

for (const r of allowResults) {
  console.log(`  [allowlist] 地图 L${r.mapLine} ${r.ref}：${r.allow.why}`)
}
if (contextResults.length > 0) {
  console.log(`  [上下文锚点] ${CONTEXT_ANCHORS.length} 条配置中有 ${CONTEXT_ANCHORS.filter((a) => a.matched > 0).length} 条命中：`)
  for (const entry of CONTEXT_ANCHORS.filter((a) => a.matched > 0)) {
    console.log(
      `    ${entry.file} ${entry.ref} ← ${entry.contains.map((s) => JSON.stringify(s)).join(' / ')}（${entry.why}）`,
    )
  }
}
for (const r of failedResults) {
  console.log(
    `  [未覆盖] 地图 L${r.mapLine} ${r.ref}${r.hint ? `（前缀 ${r.hint}）` : '（无文件前缀）'}：${r.reason}`,
  )
}
for (const r of boundsFailures) {
  console.log(`  [越界] 地图 L${r.mapLine} ${r.ref}：${r.reason}`)
}

checks.section('校验结果')
checks.check('项目地图存在且可读取', mapText !== null, mapText === null ? `${MAP_FILE} 缺失` : MAP_FILE)
checks.check(
  '全部包内 JS 源文件存在',
  missingSourceFiles.length === 0,
  missingSourceFiles.length === 0
    ? `${FILE_KEYS.length} 个文件`
    : `缺少：${missingSourceFiles.join(', ')}`,
)
checks.check('解析到 L 行号引用', refs.length > 0, `共 ${refs.length} 个`)
checks.check(
  '所有 L 引用的行号/区间不越界且起止合法',
  boundsFailures.length === 0,
  boundsFailures.length === 0
    ? ''
    : boundsFailures
        .slice(0, 10)
        .map((r) => `L${r.mapLine} ${r.ref}（${r.reason}）`)
        .join(' | '),
)
checks.check(
  '所有 L 引用均被符号锚点/上下文锚点/allowlist 覆盖',
  failedResults.length === 0,
  failedResults.length === 0
    ? `${anchorResults.length} 直接 + ${contextResults.length} 上下文 + ${allowResults.length} allowlist = ${refs.length}`
    : `${failedResults.length} 条未覆盖：` +
        failedResults
          .slice(0, 10)
          .map((r) => `地图 L${r.mapLine} ${r.ref}`)
          .join('、'),
)
checks.check(
  'allowlist 条目均已命中地图',
  unusedAllowlist.length === 0,
  unusedAllowlist.length === 0
    ? ''
    : `未命中：${unusedAllowlist.map((a) => `${a.ref}（${a.mapContains}）`).join('、')}`,
)
checks.check(
  '上下文锚点条目均已命中源码',
  unusedContextAnchors.length === 0,
  unusedContextAnchors.length === 0
    ? `${CONTEXT_ANCHORS.length} 条配置全部命中`
    : `未命中：${unusedContextAnchors.map((a) => `${a.file} ${a.ref}（${a.why}）`).join('、')}`,
)
checks.check(
  '至少有一条引用由符号/锚点直接校验',
  anchorResults.length > 0,
  `直接覆盖 ${anchorResults.length} 条`,
)

checks.summary()
