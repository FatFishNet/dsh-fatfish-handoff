// 集成测试：配置归一化（H6 manualChecksOnly 布尔 token、非法显式值 fail-safe、
// enabled 早退、默认值与 cooldownMs 夹取）。
// 通过假 ctx 驱动 index.js 的真实 apply() → runAutoProbe 路径；不启动 DSH。
import { createChecks, waitFor, sleep } from '../lib/harness.mjs'
import { createEnv } from '../lib/fake-ctx.mjs'

const checks = createChecks('integration/config')

const readyLine = (env) =>
  env.logs.find(([, message]) => message.includes('dsh-fatfish-handoff ready ('))?.[1] ?? ''
const warns = (env, needle) =>
  env.logs.filter(([level, message]) => level === 'warn' && message.includes(needle))

// stepProbeInterval=1 时每次 step/end 都会尝试一次自动自检（runAutoProbe）。
async function stepTriggered(env) {
  env.fire('step/end', 1)
  return waitFor(() => env.activationCalls.length >= 1, { timeout: 1000 })
}

try {
  checks.section('H6: manualChecksOnly 字符串假值 token 视为 false，并真的发起自动自检')
  for (const token of ['0', 'off', 'no', ' OFF ', 'false']) {
    const env = await createEnv({ config: { manualChecksOnly: token, stepProbeInterval: 1 } })
    const fired = await stepTriggered(env)
    checks.check(
      `manualChecksOnly=${JSON.stringify(token)} 能发起自动自检`,
      fired,
      `activationCalls=${env.activationCalls.length}`,
    )
    checks.match(
      `manualChecksOnly=${JSON.stringify(token)} ready 日志为 false`,
      readyLine(env),
      /manualChecksOnly=false/,
    )
    checks.equal(
      `manualChecksOnly=${JSON.stringify(token)} 是合法配置，不告警`,
      warns(env, 'invalid boolean config').length,
      0,
    )
  }

  checks.section('H6: 显式 true（字符串与布尔）保持 true，不自动发起自检')
  for (const value of ['true', true]) {
    const env = await createEnv({ config: { manualChecksOnly: value, stepProbeInterval: 1 } })
    env.fire('step/end', 1)
    await sleep(30)
    checks.equal(
      `manualChecksOnly=${JSON.stringify(value)} 时不自动发起自检`,
      env.activationCalls.length,
      0,
    )
    checks.match(
      `manualChecksOnly=${JSON.stringify(value)} ready 日志为 true`,
      readyLine(env),
      /manualChecksOnly=true/,
    )
    checks.equal(
      `manualChecksOnly=${JSON.stringify(value)} 是合法配置，不告警`,
      warns(env, 'invalid boolean config').length,
      0,
    )
  }

  checks.section('H6: 非法显式值保持 fail-safe true，不自动发起，并产生一条 warn')
  for (const { value, shown } of [
    { value: 'maybe', shown: '"maybe"' },
    { value: 0, shown: 'number' },
    { value: null, shown: 'null' },
  ]) {
    const env = await createEnv({ config: { manualChecksOnly: value, stepProbeInterval: 1 } })
    env.fire('step/end', 1)
    await sleep(30)
    checks.equal(
      `manualChecksOnly=${String(value)} 不发起自动自检（fail-safe）`,
      env.activationCalls.length,
      0,
    )
    const invalid = warns(env, 'ignoring invalid boolean config "manualChecksOnly"')
    checks.equal(`manualChecksOnly=${String(value)} 产生一条 warn`, invalid.length, 1, invalid.map(([, m]) => m).join(' | '))
    checks.match(
      `manualChecksOnly=${String(value)} warn 说明回退为 true`,
      invalid[0]?.[1] ?? '',
      new RegExp(`"manualChecksOnly"=${shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; falling back to true`),
    )
    checks.match(
      `manualChecksOnly=${String(value)} ready 日志为 true`,
      readyLine(env),
      /manualChecksOnly=true/,
    )
  }

  checks.section('合法布尔 false 不告警且可以自动自检')
  {
    const env = await createEnv({ config: { manualChecksOnly: false, stepProbeInterval: 1 } })
    const fired = await stepTriggered(env)
    checks.check('manualChecksOnly=false（布尔）能发起自动自检', fired)
    checks.equal('合法布尔不产生 warn', warns(env, 'invalid boolean config').length, 0)
  }

  checks.section('enabled:false 时 apply 早退，不注册命令、不写 ready 日志')
  {
    const env = await createEnv({ config: { enabled: false, stepProbeInterval: 1 } })
    checks.equal('apply 不抛错', env.applyError, null)
    checks.equal('commands 未注册', env.commands.length, 0)
    checks.check('没有 ready 日志', readyLine(env) === '', readyLine(env))
    checks.check(
      '记录 disabled by config 日志',
      env.logs.some(([level, message]) => level === 'info' && message.includes('disabled by config')),
    )
    env.fire('step/end', 1)
    await sleep(20)
    checks.equal('早退后触发事件也不发起自检', env.activationCalls.length, 0)
  }

  checks.section('默认值（rawConfig:true, config:{}）')
  {
    const env = await createEnv({ rawConfig: true, config: {} })
    checks.check(
      'ready 日志反映 DEFAULTS：manualChecksOnly=false, autoProbe=true, rootsOnly=true, cooldown=600000ms',
      readyLine(env).includes('manualChecksOnly=false') &&
        readyLine(env).includes('autoProbe=true') &&
        readyLine(env).includes('rootsOnly=true') &&
        readyLine(env).endsWith('cooldown=600000ms)'),
      readyLine(env),
    )
    checks.equal('默认配置不产生 warn', env.logs.filter(([level]) => level === 'warn').length, 0)
  }

  checks.section('cooldownMs 数值夹取/回退（ready 日志）')
  for (const { value, expected } of [
    { value: -1, expected: 0 },
    { value: 24 * 60 * 60 * 1000 * 1000, expected: 24 * 60 * 60 * 1000 },
    { value: '60000', expected: 60000 },
    { value: 'not-a-number', expected: 600000 },
  ]) {
    const env = await createEnv({ rawConfig: true, config: { cooldownMs: value } })
    checks.check(
      `cooldownMs=${JSON.stringify(value)} → cooldown=${expected}ms`,
      readyLine(env).endsWith(`cooldown=${expected}ms)`),
      readyLine(env),
    )
  }
} finally {
  // 没有需要清理的共享资源：每个 env 的定时器均为 unref，且不写文件。
}

checks.summary()
