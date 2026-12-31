// 语法守卫：对包内 10 个 JS 模块逐一执行 `node --check`（当前 Node 进程）。
// 只检查语法，不执行、不校验导入解析；行为验证由单元/集成测试负责。
import { join } from 'node:path'
import { createChecks } from '../lib/harness.mjs'
import { PACKAGE_MODULES, PKG_ROOT, REPO_ROOT } from '../lib/target.mjs'
import { runCaptured } from '../lib/spawn-capture.mjs'

const checks = createChecks('guard/syntax')
checks.section(`node --check（${PACKAGE_MODULES.length} 个 JS 模块）`)

for (const rel of PACKAGE_MODULES) {
  const result = runCaptured(['--check', join(PKG_ROOT, rel)], { cwd: REPO_ROOT, timeout: 30000 })
  const detail = result.status === 0 ? '' : (result.stderr || result.stdout || `status=${result.status}`).trim().slice(0, 300)
  checks.check(`node --check ${rel}`, result.status === 0, detail)
}

checks.summary()
