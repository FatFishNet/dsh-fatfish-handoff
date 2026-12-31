import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const scope = await loadPackage('lib/project-scope.js')
const checks = createChecks('unit/project-scope')

const windows = process.platform === 'win32'
const session = (cwd) => ({ header: { cwd } })
const hex64 = /^[0-9a-f]{64}$/u

checks.section('localAbsolute：平台相关的绝对路径判定')
if (windows) {
  checks.check('Windows 盘符绝对路径', ['C:\\x', 'C:/x', 'c:\\', 'D:\\dir\\file.js'].every((path) => scope.localAbsolute(path)))
  checks.check('Windows 相对路径/无盘符路径被拒绝', ['C:x', '/x', 'x', '', '   ', '\\\\server\\share'].every((path) => scope.localAbsolute(path) === false))
} else {
  checks.check('POSIX 绝对路径', ['/x', '/tmp/a', '/'].every((path) => scope.localAbsolute(path)))
  checks.check('POSIX 相对路径/Windows 路径被拒绝', ['C:\\x', 'C:/x', 'x', '', '   ', 'a/b'].every((path) => scope.localAbsolute(path) === false))
}
checks.equal('非字符串被拒绝', scope.localAbsolute(null), false)

const root = mkdtempSync(join(tmpdir(), 'dsh-fh-test-scope-'))
try {
  checks.section('projectScope：无 .git 的临时目录')
  const plain = join(root, 'plain')
  mkdirSync(plain)
  checks.equal('无 .git 且未指定 localDirectory 时返回 null', scope.projectScope(session(plain)), null)
  const local = scope.projectScope(session(plain), { localDirectory: true })
  checks.check('localDirectory 时返回 sha256 scope', typeof local === 'string' && hex64.test(local))
  checks.equal('同一目录重复调用 scope 稳定', scope.projectScope(session(plain), { localDirectory: true }), local)
  const other = join(root, 'other')
  mkdirSync(other)
  checks.check('不同目录 scope 不同', scope.projectScope(session(other), { localDirectory: true }) !== local)
  checks.equal('相对 cwd 即使 localDirectory 也返回 null', scope.projectScope(session('relative'), { localDirectory: true }), null)
  checks.equal('缺少 header 时返回 null', scope.projectScope({}, { localDirectory: true }), null)

  checks.section('projectScope：.git 目录、HEAD 与 withHead')
  const repo = join(root, 'repo')
  mkdirSync(join(repo, '.git'), { recursive: true })
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const main = scope.projectScope(session(repo))
  checks.check('合法 git 目录返回 64 位 sha256', typeof main === 'string' && hex64.test(main))
  checks.equal('同一仓库重复调用 scope 稳定', scope.projectScope(session(repo)), main)
  const head = scope.projectScope(session(repo), { withHead: true })
  checks.equal('withHead 结构含 scope/branch/head', [head?.scope === main, head?.branch, /^\d+:\d+:\d+:\d+:\d+$/u.test(head?.head ?? '')], [true, 'main', true])
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature-long-name\n')
  const feature = scope.projectScope(session(repo))
  checks.check('分支变化使 scope 改变', feature !== main)
  checks.equal('withHead 反映新分支', scope.projectScope(session(repo), { withHead: true })?.branch, 'feature-long-name')

  const child = join(repo, 'sub')
  mkdirSync(child)
  checks.equal('子目录向上找到父级 .git，scope 与根一致', scope.projectScope(session(child)), feature)
  checks.equal('子目录 localDirectory 也返回同一 scope', scope.projectScope(session(child), { localDirectory: true }), feature)

  const repo2 = join(root, 'repo2')
  mkdirSync(join(repo2, '.git'), { recursive: true })
  writeFileSync(join(repo2, '.git', 'HEAD'), 'ref: refs/heads/feature-long-name\n')
  checks.check('仓库根变化使 scope 改变', scope.projectScope(session(repo2)) !== feature)

  checks.section('projectScope：异常 Git 元数据 fail-closed')
  writeFileSync(join(repo, '.git', 'HEAD'), '0123456789abcdef\n')
  checks.equal('detached HEAD 返回 null', scope.projectScope(session(repo)), null)
  checks.equal('detached HEAD 在 localDirectory 下也不回退', scope.projectScope(session(repo), { localDirectory: true }), null)
  checks.equal('detached HEAD 的 withHead 也返回 null', scope.projectScope(session(repo), { withHead: true }), null)
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(repo, '.git', 'commondir'), '../elsewhere\n')
  checks.equal('.git 目录含 commondir 时返回 null', scope.projectScope(session(repo)), null)
  rmSync(join(repo, '.git', 'commondir'))
  rmSync(join(repo, '.git', 'HEAD'))
  checks.equal('.git 缺少 HEAD 时返回 null', scope.projectScope(session(repo)), null)

  const fake = join(root, 'fake-gitfile')
  mkdirSync(fake)
  writeFileSync(join(fake, '.git'), 'gitdir: ../nowhere\n')
  checks.equal('指向不存在 gitdir 的 .git 文件返回 null', scope.projectScope(session(fake)), null)
  writeFileSync(join(fake, '.git'), '不是 gitdir 指针\n')
  checks.equal('格式错误的 .git 文件返回 null', scope.projectScope(session(fake)), null)
} finally {
  rmSync(root, { recursive: true, force: true })
}

checks.summary()
