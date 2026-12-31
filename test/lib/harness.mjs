// 轻量测试断言与结果汇总（零依赖，纯 ESM）。
// 约定：每个测试脚本以 createChecks('模块名') 开始，最后调用 summary()；
// summary() 打印唯一汇总行 `[label] PASS=N FAIL=M` 并设置退出码。
// 断言失败仍然继续跑完本文件，便于一次看到全部失败项；未捕获异常则不会打印汇总行
// （变异测试据此把「测试崩溃」与「断言失败」区分开）。

import { isDeepStrictEqual } from 'node:util'

function format(value) {
  if (typeof value === 'string') return JSON.stringify(value)
  if (value === undefined) return 'undefined'
  if (typeof value === 'function') return '[function]'
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text.length > 400 ? `${text.slice(0, 400)}…` : text
  } catch {
    return String(value)
  }
}

export function createChecks(label) {
  let passed = 0
  const failures = []

  function record(name, ok, detail = '') {
    if (ok) {
      passed++
      console.log(`  PASS ${name}${detail ? ` :: ${detail}` : ''}`)
    } else {
      failures.push({ name, detail })
      console.log(`  FAIL ${name}${detail ? ` :: ${detail}` : ''}`)
    }
  }

  return {
    section(title) {
      console.log(`\n=== ${title} ===`)
    },
    check(name, ok, detail = '') {
      record(name, ok === true, detail)
    },
    equal(name, actual, expected, detail = '') {
      const ok = isDeepStrictEqual(actual, expected)
      record(name, ok, ok ? detail : `actual=${format(actual)} expected=${format(expected)}${detail ? ` ${detail}` : ''}`)
    },
    match(name, text, pattern, detail = '') {
      const ok = typeof text === 'string' && pattern.test(text)
      record(name, ok, ok ? detail : `text=${format(String(text).slice(0, 200))} pattern=${pattern}`)
    },
    fail(name, detail = '') {
      record(name, false, detail)
    },
    get passed() {
      return passed
    },
    get failures() {
      return failures
    },
    summary() {
      console.log(`\n[${label}] PASS=${passed} FAIL=${failures.length}`)
      if (failures.length > 0) {
        console.log('失败项：')
        for (const failure of failures) console.log(`  - ${failure.name}${failure.detail ? ` — ${failure.detail}` : ''}`)
      }
      process.exitCode = failures.length === 0 ? 0 : 1
      return failures.length === 0
    },
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 轮询等待条件成立（用于异步触发/投递断言，避免依赖固定睡眠时长）。
 * 超时后返回 false，由调用方自己 check，不在这里判失败。
 */
export async function waitFor(predicate, { timeout = 1500, interval = 10 } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    let value = false
    try {
      value = await predicate()
    } catch {
      value = false
    }
    if (value) return true
    if (Date.now() >= deadline) return false
    await sleep(interval)
  }
}
