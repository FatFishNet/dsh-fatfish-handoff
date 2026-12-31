// 全量测试入口（唯一脚本清单）。
//
// 用法（仓库根目录）：
//   node test/run-all.mjs            # 跑全部
//   node test/run-all.mjs --verbose  # 同时打印每个脚本的完整输出
//   node test/run-all.mjs --only unit:core,verify-docs
//   node test/run-all.mjs --list
//
// 注意：run-all 不跑「全量变异测试」，只跑 meta-mutation-test 的 --dry-run
// （校验变异锚点仍匹配，不改选任何文件）。全量变异单独跑：
//   node test/meta-mutation-test.mjs
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runCaptured } from './lib/spawn-capture.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')

// 脚本清单唯一真相：新增测试只改这里，文档不要再手抄完整清单。
export const SCRIPTS = [
  { id: 'guard:syntax', script: 'test/guards/verify-syntax.mjs' },
  { id: 'guard:docs', script: 'test/guards/verify-docs.mjs' },
  { id: 'guard:map-anchors', script: 'test/guards/verify-map-anchors.mjs' },
  { id: 'guard:package', script: 'test/guards/verify-package.mjs' },
  { id: 'guard:eol', script: 'test/guards/verify-eol.mjs' },
  { id: 'unit:core', script: 'test/unit/core.test.mjs' },
  { id: 'unit:session-card', script: 'test/unit/session-card.test.mjs' },
  { id: 'unit:behavior-check', script: 'test/unit/behavior-check.test.mjs' },
  { id: 'unit:handoff-check', script: 'test/unit/handoff-check.test.mjs' },
  { id: 'unit:handoff-review', script: 'test/unit/handoff-review.test.mjs' },
  { id: 'unit:handoff-restore', script: 'test/unit/handoff-restore.test.mjs' },
  { id: 'unit:session-recovery', script: 'test/unit/session-recovery.test.mjs' },
  { id: 'unit:project-scope', script: 'test/unit/project-scope.test.mjs' },
  { id: 'integration:config', script: 'test/integration/config.test.mjs' },
  { id: 'integration:triggers', script: 'test/integration/triggers.test.mjs' },
  { id: 'integration:commands', script: 'test/integration/commands.test.mjs' },
  { id: 'integration:handoff-pipeline', script: 'test/integration/handoff-pipeline.test.mjs' },
  { id: 'integration:recovery', script: 'test/integration/recovery.test.mjs' },
  { id: 'integration:projection', script: 'test/integration/projection.test.mjs' },
  { id: 'mutation:dry-run', script: 'test/meta-mutation-test.mjs', args: ['--dry-run'] },
]

function isMainModule() {
  return process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
}

async function main() {
  const args = process.argv.slice(2)
  const verbose = args.includes('--verbose')
  const onlyArg = args.find((arg) => arg.startsWith('--only=')) ?? (args.includes('--only') ? `--only=${args[args.indexOf('--only') + 1] ?? ''}` : null)
  if (args.includes('--list')) {
    for (const entry of SCRIPTS) console.log(entry.id)
    return
  }
  const only = onlyArg ? onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean) : null
  const selected = only ? SCRIPTS.filter((entry) => only.includes(entry.id)) : SCRIPTS
  if (only && selected.length !== only.length) {
    const known = new Set(SCRIPTS.map((entry) => entry.id))
    const unknown = only.filter((id) => !known.has(id))
    console.error(`未知脚本 id：${unknown.join(', ')}`)
    process.exitCode = 1
    return
  }

  let failed = 0
  let errored = 0
  for (const entry of selected) {
    const result = runCaptured([entry.script, ...(entry.args ?? [])], {
      cwd: REPO,
      timeout: 300000,
      env: { ...process.env },
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const lines = output.split(/\r?\n/).filter((line) => line.trim() !== '')
    const lastLine = lines.at(-1) ?? ''
    let status = 'PASS'
    if (result.status === null || result.error) {
      status = 'ERROR'
      errored++
    } else if (result.status !== 0) {
      status = 'FAIL'
      failed++
    }
    const suffix = result.captureMode === 'file' ? '（输出经临时文件捕获）' : ''
    console.log(`${status.padEnd(5)} ${entry.id}${suffix}${lastLine ? ` :: ${lastLine}` : ''}`)
    if (verbose || status !== 'PASS') {
      if (result.error) console.log(`  error: ${result.error.code ?? ''} ${result.error.message ?? String(result.error)}`)
      if (output.trim()) console.log(output.trim().split(/\r?\n/).map((line) => `  | ${line}`).join('\n'))
    }
  }
  const total = selected.length
  console.log(`\nTOTAL=${total} PASS=${total - failed - errored} FAIL=${failed} ERROR=${errored}`)
  process.exitCode = failed > 0 || errored > 0 ? 1 : 0
}

if (isMainModule()) await main()
