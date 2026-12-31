// 子进程输出捕获 —— 受限沙箱安全版（借自相邻项目 dsh-fatfishdream-memory 的
// _dbpreview/lib-spawn-capture.mjs 思路与实现）。
//
// 受限文件权限（workspace-write / read-only）下，程序不能开命名管道；而
// spawnSync(..., { encoding: 'utf8' }) 的默认 stdio 是 'pipe'，会得到 EPERM、
// status = null。若调用方写成 `status ?? -1`，就会把「根本没跑起来」当成
// 「跑了并失败」。这里先试管道，被拒就退回临时文件捕获，让 status 仍可信。
//
// 约定：runCaptured 不把 status=null 伪装成 -1；调用方必须区分 PASS / FAIL / ERROR。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function isPipeDenied(error) {
  return Boolean(error) && (error.code === 'EPERM' || error.code === 'EACCES')
}

/**
 * @param {string[]} nodeArgs 传给当前 Node 的参数（第一个通常是脚本路径）
 * @param {{ cwd?: string, timeout?: number, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ status: number|null, signal: string|null, stdout: string, stderr: string,
 *             error: (Error & { code?: string })|null, captureMode: 'pipe'|'file' }}
 */
export function runCaptured(nodeArgs, opts = {}) {
  const base = {
    cwd: opts.cwd ?? process.cwd(),
    timeout: opts.timeout ?? 120000,
    env: opts.env ?? process.env,
  }

  const first = spawnSync(process.execPath, nodeArgs, { ...base, encoding: 'utf8' })
  if (!first.error) {
    return { ...first, stdout: first.stdout ?? '', stderr: first.stderr ?? '', captureMode: 'pipe' }
  }
  if (!isPipeDenied(first.error)) {
    return { ...first, stdout: first.stdout ?? '', stderr: first.stderr ?? '', captureMode: 'pipe' }
  }

  const tmp = path.join(
    os.tmpdir(),
    `dsh-fatfish-capture-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.txt`,
  )
  let fd = null
  try {
    fd = fs.openSync(tmp, 'w')
    const second = spawnSync(process.execPath, nodeArgs, { ...base, stdio: ['ignore', fd, fd] })
    fs.closeSync(fd)
    fd = null
    let captured = ''
    try {
      captured = fs.readFileSync(tmp, 'utf8')
    } catch {
      // 读不到就保持空串；second.status 仍然可信。
    }
    return {
      status: second.status,
      signal: second.signal ?? null,
      stdout: captured,
      stderr: '',
      error: second.error ?? null,
      captureMode: 'file',
    }
  } catch (error) {
    return { status: null, signal: null, stdout: '', stderr: '', error, captureMode: 'file' }
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch { /* 已关闭 */ }
    }
    try { fs.unlinkSync(tmp) } catch { /* 没建出来或已删除 */ }
  }
}
