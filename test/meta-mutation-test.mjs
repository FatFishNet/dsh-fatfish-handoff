// 变异测试：改坏一处语义，看测试是否会红。
//
// 与相邻项目不同，本仓库的变异只在系统临时目录的源码副本里进行，永远不改仓库里的
// 生产源码（因此没有 .mutbak 残留、也不要求 git status 干净）。测试通过
// TEST_PACKAGE_ROOT 环境变量指向这份副本。
//
// 用法（仓库根目录）：
//   node test/meta-mutation-test.mjs --dry-run     # 只校验锚点，不改任何文件
//   node test/meta-mutation-test.mjs               # 全量跑
//   node test/meta-mutation-test.mjs --only=h1-edit-tool-guard
//
// 结果分类（必须区分，不能把 ERROR 当成 KILLED）：
//   KILLED    测试进程退出码非 0 且打印了 FAIL>0 的汇总行（断言真的红了）
//   SURVIVED  测试进程退出码 0（变异没被抓到 → 测试盲区）
//   SKIP      变异锚点在当前源码中不唯一/不存在（锚点过期 → 必须更新 MUTATIONS）
//   ERROR     测试进程没起来 / 崩溃且没有断言汇总行（本次结果无效，先修测试或变异）
//
// SKIP / SURVIVED / ERROR 都会让整体退出码非 0。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runCaptured } from './lib/spawn-capture.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const PACKAGE = path.join(REPO, 'dsh-fatfish-handoff')

export const MUTATIONS = [
  {
    id: 'h1-edit-tool-guard',
    file: 'lib/handoff-check.js',
    desc: 'H1：edit 不可见时不再 fail-closed，跳过守卫直接尝试 tools.execute',
    from: "  let editTool\n  try { editTool = tools.get('edit', agent) } catch { return 'pending' }\n  if (!editTool) return 'pending'",
    to: "  let editTool\n  try { editTool = tools.get('edit', agent) } catch { return 'pending' }\n  if (false) return 'pending'",
    tests: ['test/integration/handoff-pipeline.test.mjs'],
  },
  {
    id: 'h2-inbox-queues-shape',
    file: 'index.js',
    desc: 'H2：durableInbox 退回旧的顶层 inbox 形状（运行时真实形状下恒 false）',
    from: "      return Array.isArray(inbox?.queues?.['next-turn']) && Array.isArray(inbox?.queues?.['next-step'])",
    to: "      return Array.isArray(inbox?.['next-turn']) && Array.isArray(inbox?.['next-step'])",
    tests: ['test/integration/commands.test.mjs'],
  },
  {
    id: 'h3-review-limit-boundary',
    file: 'lib/handoff-review.js',
    desc: 'H3：审稿推送守卫 <= 改回 <=（第 25 条后 capture 返回空）',
    from: '    if (rows.length < MAX_REVIEW_MESSAGES) rows.push(mixed || boundary.line > 0 ? null : event.seq)',
    to: '    if (rows.length <= MAX_REVIEW_MESSAGES) rows.push(mixed || boundary.line > 0 ? null : event.seq)',
    tests: ['test/unit/handoff-review.test.mjs'],
  },
  {
    id: 'h4-release-budget',
    file: 'index.js',
    desc: 'H4：失败/未投递时不再释放 autoAttempts 预算（同一证据版本永不重试）',
    from: '      const releaseBudget = () => {\n        if (key !== undefined && budget !== undefined && autoAttempts.get(key) === budget) autoAttempts.delete(key)\n      }',
    to: '      const releaseBudget = () => {\n        if (false && key !== undefined && budget !== undefined && autoAttempts.get(key) === budget) autoAttempts.delete(key)\n      }',
    tests: ['test/integration/triggers.test.mjs'],
  },
  {
    id: 'h6-bool-false-tokens',
    file: 'index.js',
    desc: 'H6：不再识别字符串假值 token（off/no/0 被当成非法显式值）',
    from: "    if (token === 'false' || token === '0' || token === 'off' || token === 'no') return false",
    to: "    if (token === 'false') return false",
    tests: ['test/integration/config.test.mjs'],
  },
  {
    id: 'h8-bare-json-accepted',
    file: 'lib/core.js',
    desc: 'H8：无标记的裸 JSON 也被 parseCompleteReport 接受',
    from: '  } else if (!marked) {\n    return null\n  }',
    to: '  } else if (!marked) {\n    // mutated: 裸 JSON 不再拒绝\n  }',
    tests: ['test/unit/core.test.mjs'],
  },
  {
    id: 'h10-backslash-normalization',
    file: 'lib/behavior-check.js',
    desc: 'H10：literalFileRule 不再把 Windows 反斜杠归一化为 /',
    from: "  const m = rule.exec(text.replace(/\\\\/gu, '/').trim().replace(/[。.]$/u, ''))",
    to: "  const m = rule.exec(text.trim().replace(/[。.]$/u, ''))",
    tests: ['test/unit/behavior-check.test.mjs'],
  },
  {
    id: 'h13-progress-search',
    file: 'lib/session-card.js',
    desc: 'H13：文本搜索不再包含 card.progress（漏掉 progress 行）',
    from: '  const searchItems = [...cardItems, ...(card.progress ?? [])]',
    to: '  const searchItems = [...cardItems]',
    tests: ['test/unit/session-card.test.mjs'],
  },
  {
    id: 'workspace-line-disabled',
    file: 'lib/handoff-check.js',
    desc: 'workspaceLine 恒返回 0（工作目录路径泄漏不再被拦截）',
    from: "export function workspaceLine(text, cwd) {\n  const windows = /^[a-z]:[\\\\/]/iu.test(cwd)",
    to: "export function workspaceLine(text, cwd) {\n  return 0\n  const windows = /^[a-z]:[\\\\/]/iu.test(cwd)",
    tests: ['test/unit/handoff-check.test.mjs'],
  },
  {
    id: 'recovery-receipt-dedupe',
    file: 'lib/session-recovery.js',
    desc: 'recoveryText 不再检查同一压缩的已送达回执（同一压缩重复注入）',
    from: '  if (receipts(session, compaction) !== null) return null',
    to: '  if (false && receipts(session, compaction) !== null) return null',
    tests: ['test/unit/session-recovery.test.mjs'],
  },
  {
    id: 'boundary-marker-count',
    file: 'lib/handoff-check.js',
    desc: 'inspectHandoff 不再要求全文只出现一个结束标记（重复标记可被接受）',
    from: "  if (!marker || end < 0 || text.split(/ctx-guard-end:|dsh-fatfish-handoff-end:/u).length !== 2) return pending('boundary')",
    to: "  if (!marker || end < 0) return pending('boundary')",
    tests: ['test/unit/handoff-check.test.mjs'],
  },
  {
    id: 'h7-isowner-reintroduced',
    file: 'index.js',
    desc: 'H7：重新引入恒真的 isOwner 伪门禁源码锚点',
    from: 'const VIEW_CACHE = new WeakMap()',
    to: 'const VIEW_CACHE = new WeakMap()\nconst isOwner = () => true',
    tests: ['test/integration/projection.test.mjs'],
  },
  {
    id: 'parse-pin-unknown',
    file: 'lib/core.js',
    desc: 'parseHandoffCommand 把旧 pin 子命令重新当作 handoff 接受',
    from: "  return { verb: 'unknown', text: input }",
    to: "  if (head === 'pin') return { verb: 'handoff', text: 'pin' }\n  return { verb: 'unknown', text: input }",
    tests: ['test/unit/core.test.mjs'],
  },
  {
    id: 'credential-bare-token-overreach',
    file: 'lib/session-card.js',
    desc: '凭据过滤退回裸 token 词匹配（误伤 tokenMeter/tokens/token 预算等技术文本）',
    from: 'export const containsCredential = text => secretPrefix.test(text) || assignedSecret.test(text) || assignedSecretZh.test(text) || privateCapture.test(text)',
    to: 'export const containsCredential = text => secretPrefix.test(text) || assignedSecret.test(text) || assignedSecretZh.test(text) || privateCapture.test(text) || /token/iu.test(text)',
    tests: ['test/unit/session-card.test.mjs'],
  },
]

function isMainModule() {
  return process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
}

function countOccurrences(text, needle) {
  if (!needle) return 0
  let count = 0
  let index = 0
  for (;;) {
    const found = text.indexOf(needle, index)
    if (found === -1) return count
    count++
    index = found + needle.length
  }
}

function validateAnchor(mutation) {
  const original = fs.readFileSync(path.join(PACKAGE, mutation.file), 'utf8')
  const count = countOccurrences(original, mutation.from)
  const problems = []
  if (count !== 1) problems.push(`锚点出现 ${count} 次（必须恰好 1 次）`)
  if (mutation.from === mutation.to) problems.push('from 与 to 相同')
  if (/[A-Za-z]:[\\/]/.test(mutation.to)) problems.push('变异值含写死的盘符绝对路径（会污染真实磁盘）')
  return { original, count, problems }
}

function parseSummary(output) {
  const matches = [...output.matchAll(/PASS=(\d+)\s+FAIL=(\d+)/g)]
  if (matches.length === 0) return null
  const last = matches.at(-1)
  return { pass: Number(last[1]), fail: Number(last[2]) }
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const verbose = args.includes('--verbose')
  const onlyArg = args.find((arg) => arg.startsWith('--only='))
  const only = onlyArg ? onlyArg.slice('--only='.length).split(',').filter(Boolean) : null
  const selected = only ? MUTATIONS.filter((m) => only.includes(m.id)) : MUTATIONS
  if (only && selected.length !== only.length) {
    console.error('未知变异 id，可用：' + MUTATIONS.map((m) => m.id).join(', '))
    process.exitCode = 1
    return
  }

  let skipped = 0
  let killed = 0
  let survived = 0
  let errored = 0

  for (const mutation of selected) {
    const { original, problems } = validateAnchor(mutation)
    if (problems.length > 0) {
      skipped++
      console.log(`SKIP  ${mutation.id} :: ${problems.join('；')}`)
      continue
    }
    if (dryRun) {
      console.log(`OK    ${mutation.id} :: ${mutation.file} 锚点唯一`)
      continue
    }

    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fh-mut-'))
    const mutatedRoot = path.join(sandbox, 'dsh-fatfish-handoff')
    try {
      fs.cpSync(PACKAGE, mutatedRoot, { recursive: true })
      const mutatedFile = path.join(mutatedRoot, mutation.file)
      const text = fs.readFileSync(mutatedFile, 'utf8')
      const mutated = text.replace(mutation.from, mutation.to)
      if (mutated === text) {
        skipped++
        console.log(`SKIP  ${mutation.id} :: 副本中锚点未匹配`)
        continue
      }
      fs.writeFileSync(mutatedFile, mutated)

      let killedThis = false
      let killedBy = 0
      let killedTest = null
      let errorDetail = null
      for (const test of mutation.tests) {
        const result = runCaptured([test], {
          cwd: REPO,
          timeout: 120000,
          env: { ...process.env, TEST_PACKAGE_ROOT: mutatedRoot },
        })
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
        const summary = parseSummary(output)
        if (result.status === null || result.error) {
          errorDetail = `${test} 进程未正常启动：${result.error?.code ?? result.error?.message ?? 'status=null'}`
          break
        }
        if (result.status !== 0 && summary && summary.fail > 0) {
          killedThis = true
          killedBy = summary.fail
          killedTest = test
          if (verbose) console.log(`KILLED ${mutation.id} :: ${test} FAIL=${summary.fail}`)
          break
        }
        if (result.status !== 0) {
          errorDetail = `${test} 非 0 退出但没有 FAIL>0 的断言汇总（可能是语法错误/导入失败）`
          break
        }
      }
      if (errorDetail) {
        errored++
        console.log(`ERROR ${mutation.id} :: ${errorDetail}`)
      } else if (killedThis) {
        killed++
        if (!verbose) console.log(`KILLED ${mutation.id} :: ${mutation.desc}（${killedTest}，FAIL=${killedBy}）`)
      } else {
        survived++
        console.log(`SURVIVED ${mutation.id} :: ${mutation.desc}（测试没有抓到）`)
      }
    } finally {
      try {
        fs.rmSync(sandbox, { recursive: true, force: true })
      } catch { /* 清理失败不覆盖主结果 */ }
    }
  }

  if (dryRun) {
    console.log(`\nDRY-RUN TOTAL=${selected.length} OK=${selected.length - skipped} SKIP=${skipped}`)
    process.exitCode = skipped === 0 ? 0 : 1
    return
  }
  console.log(`\nMUTATION TOTAL=${selected.length} KILLED=${killed} SURVIVED=${survived} SKIP=${skipped} ERROR=${errored}`)
  process.exitCode = survived === 0 && skipped === 0 && errored === 0 ? 0 : 1
}

if (isMainModule()) await main()
