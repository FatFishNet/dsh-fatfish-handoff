// 集成测试：index.js 的触发路径（compaction / 压力 / 步数 / compression-drop / 对话内模式）。
// 用假 ctx 驱动真实 apply()；状态通过 applyGuardEvent 折叠构造，事件通过 ctx.on('session/event') 注入。
// 不启动 DSH，不调用模型，不读写真实用户目录。
import { createChecks, waitFor, sleep } from '../lib/harness.mjs'
import { createEnv, RUNTIME_INBOX, PROBE_ANSWER } from '../lib/fake-ctx.mjs'
import { loadPackage } from '../lib/target.mjs'

const { initialGuardState, applyGuardEvent, PROBE_SOURCE, PROBE_MARKER, REPORT_FIELD } =
  await loadPackage('lib/core.js')

const checks = createChecks('integration/triggers')
const FIXED_TIME = 1_700_000_000_000

const hasLog = (env, level, needle) =>
  env.logs.some(([l, message]) => l === level && message.includes(needle))
const countLog = (env, level, needle) =>
  env.logs.filter(([l, message]) => l === level && message.includes(needle)).length
const deliveries = (env) => env.injected.length + env.followups.length

// 折叠一次成功的 compaction/end，得到 probe.status='due'、lastCompaction.seq=seq 的状态。
function compacted(session, { id = 'cmp-1', seq = 2 } = {}) {
  return applyGuardEvent(initialGuardState(session.header, session.inheritedEventCount ?? 0), {
    type: 'compaction/end',
    seq,
    time: FIXED_TIME,
    data: { compactionId: id },
  })
}

// 构造 env 并把 fatfishHandoff 投影状态交给测试控制（可随时 setState 模拟投影折叠）。
async function makeEnv({ state: seed, config = {}, ...rest } = {}) {
  let current = null
  const env = await createEnv({
    ...rest,
    config,
    stateOf: (session, key) => {
      if (key === 'fatfishHandoff') return current
      if (key === 'inbox') return RUNTIME_INBOX
      return undefined
    },
  })
  current = seed ? seed(env.session) : initialGuardState(env.session.header, env.session.inheritedEventCount ?? 0)
  env.getState = () => current
  env.setState = (next) => {
    current = next
  }
  return env
}

try {
  checks.section('compaction/end 成功后延迟 probeDelayMs 调度后台自检，force 绕过冷却')
  {
    const env = await makeEnv({
      state: (session) => compacted(session),
      config: { probeDelayMs: 40, cooldownMs: 10 * 60 * 1000, stepProbeInterval: 0 },
    })
    env.session.header.delegationDepth = 0
    // 最近刚答过一次，非 force 的触发会被 cooldown 挡住。
    env.getState().probe.answerAt = Date.now()

    env.fire('compaction/end', 2, { compactionId: 'cmp-1' })
    checks.equal('compaction/end 后立即尚未发起（由 probeDelayMs 延迟）', env.activationCalls.length, 0)

    const fired = await waitFor(() => env.activationCalls.length === 1, { timeout: 1200 })
    checks.check('延迟后调用 subagents.startActivation', fired, `activationCalls=${env.activationCalls.length}`)
    const spec = env.activationCalls[0]
    checks.equal('startActivation spec.label', spec?.label, `fatfish-handoff-probe:${env.session.id}`)
    checks.equal('startActivation spec.provider', spec?.provider, 'fork')
    checks.equal('startActivation spec.delivery', spec?.delivery, 'caller')
    checks.check(
      'startActivation spec.prompt 含 PROBE_MARKER',
      Array.isArray(spec?.prompt) && spec.prompt[0]?.type === 'text' && spec.prompt[0]?.text?.includes(PROBE_MARKER) === true,
    )

    const delivered = await waitFor(() => deliveries(env) >= 1)
    checks.check('判定通知已投递到 agent', delivered)
    const notice = [...env.injected, ...env.followups][0]
    checks.check('判定消息 source.guardReport 存在', notice?.source?.[REPORT_FIELD] !== undefined)
    checks.check(
      'info 日志记录 compaction 来源的判定投递',
      hasLog(env, 'info', `background verdict delivered for ${env.session.id} (compaction)`),
    )
  }

  checks.section('compaction/end 失败（data.error）不调度自检')
  {
    const env = await makeEnv({ config: { probeDelayMs: 0, cooldownMs: 0 } })
    env.session.header.delegationDepth = 0
    env.fire('compaction/end', 2, { compactionId: 'cmp-fail', error: { message: 'stub: compaction failed' } })
    await sleep(30)
    checks.equal('失败压缩不发起后台自检', env.activationCalls.length, 0)
  }

  checks.section('同一证据版本成功投递后不再发起；证据变化后可以再次发起')
  {
    const env = await makeEnv({
      state: (session) => compacted(session),
      config: { stepProbeInterval: 1, cooldownMs: 0 },
    })
    env.fire('step/end', 3)
    const first = await waitFor(() => env.activationCalls.length === 1)
    checks.check('首次 step 触发后台自检', first)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('首次判定已投递', sent)
    await sleep(15)

    env.fire('step/end', 4)
    await sleep(30)
    checks.equal('同证据版本再次触发不再发起（防重复计费）', env.activationCalls.length, 1)
    checks.equal('同证据版本不再新增投递', deliveries(env), 1)

    // 证据变化（新增文件记录）→ revision 改变 → 预算重置，允许再次发起。
    env.setState({
      ...env.getState(),
      files: [{ abs: 'C:\\work\\probe-evidence.js', writes: 1, added: 2, removed: 1 }],
    })
    env.fire('step/end', 5)
    const second = await waitFor(() => env.activationCalls.length === 2)
    checks.check('证据版本变化后再次发起', second, `activationCalls=${env.activationCalls.length}`)
  }

  checks.section('H4: startActivation 抛错后释放预算，同证据版本可以重试；成功投递后不再重复')
  {
    let envRef
    let calls = 0
    const subagents = {
      async startActivation(spec) {
        envRef.activationCalls.push(spec)
        calls += 1
        if (calls === 1) throw new Error('stub: activation rejected')
        return {
          result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: PROBE_ANSWER }] }),
          async dispose() {},
        }
      },
    }
    const env = await makeEnv({
      state: (session) => compacted(session),
      subagents,
      config: { stepProbeInterval: 1, cooldownMs: 0 },
    })
    envRef = env

    env.fire('step/end', 3)
    const first = await waitFor(() => env.activationCalls.length === 1)
    checks.check('首次触发调用 startActivation', first)
    const failed = await waitFor(() => hasLog(env, 'warn', 'background probe failed: Error: stub: activation rejected'))
    checks.check('失败被记录为 warn', failed, env.logs.filter(([l]) => l === 'warn').map(([, m]) => m).join(' | '))
    await sleep(15)

    env.fire('step/end', 4)
    const retried = await waitFor(() => env.activationCalls.length === 2)
    checks.check('同证据版本失败后可再次发起', retried, `activationCalls=${env.activationCalls.length}`)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('重试成功后判定已投递', sent)
    await sleep(15)

    env.fire('step/end', 5)
    await sleep(30)
    checks.equal('成功投递后同证据版本不再发起', env.activationCalls.length, 2)
  }

  checks.section('H4: 后台自检没有产出判定（stopReason=error）时释放预算，可以重试')
  {
    let envRef
    let calls = 0
    const subagents = {
      async startActivation(spec) {
        envRef.activationCalls.push(spec)
        calls += 1
        const stopReason = calls === 1 ? 'error' : 'completed'
        return {
          result: Promise.resolve({
            stopReason,
            output: [{ type: 'text', text: calls === 1 ? 'stub: no report' : PROBE_ANSWER }],
          }),
          async dispose() {},
        }
      },
    }
    const env = await makeEnv({
      state: (session) => compacted(session),
      subagents,
      config: { stepProbeInterval: 1, cooldownMs: 0 },
    })
    envRef = env

    env.fire('step/end', 3)
    const first = await waitFor(() => env.activationCalls.length === 1)
    checks.check('首次触发调用 startActivation', first)
    const noVerdict = await waitFor(() => hasLog(env, 'warn', 'background probe produced no verdict'))
    checks.check('无判定时保持 probe due 并告警', noVerdict)
    await sleep(15)

    env.fire('step/end', 4)
    const retried = await waitFor(() => env.activationCalls.length === 2)
    checks.check('无判定后同证据版本可再次发起', retried, `activationCalls=${env.activationCalls.length}`)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('重试成功后判定已投递', sent)
  }

  checks.section('H4: subagents 服务缺失时释放预算，服务恢复后同证据版本可再次触发')
  {
    const env = await makeEnv({
      state: (session) => compacted(session),
      subagents: null,
      config: { stepProbeInterval: 1, cooldownMs: 0 },
    })
    env.fire('step/end', 3)
    const warned = await waitFor(() => hasLog(env, 'warn', 'subagents service is unavailable'))
    checks.check('服务缺失时告警且不发起', warned && env.activationCalls.length === 0, `activationCalls=${env.activationCalls.length}`)
    await sleep(15)

    const service = {
      async startActivation(spec) {
        env.activationCalls.push(spec)
        return {
          result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: PROBE_ANSWER }] }),
          async dispose() {},
        }
      },
    }
    env.ctx.get = (name) => (name === 'subagents' ? service : undefined)
    env.fire('step/end', 4)
    const retried = await waitFor(() => env.activationCalls.length === 1)
    checks.check('服务恢复后同证据版本可再次发起', retried, `activationCalls=${env.activationCalls.length}`)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('恢复后判定已投递', sent)
  }

  checks.section('pressureProbe: 阈值（tokenMeter.measure + request.contextWindow）与冷却')
  {
    let measured = 0
    const env = await makeEnv({
      state: (session) =>
        applyGuardEvent(initialGuardState(session.header, 0), {
          type: 'request/context',
          seq: 1,
          time: FIXED_TIME,
          data: { contextWindow: 1000 },
        }),
      services: {
        tokenMeter: {
          measure: () => {
            measured += 1
            return { totalTokens: 700 }
          },
        },
      },
      config: { pressureProbe: true, pressureThreshold: 0.7, cooldownMs: 0 },
    })
    env.fire('turn/end', 3)
    const fired = await waitFor(() => env.activationCalls.length === 1)
    checks.check('700/1000 = 0.7 达到阈值（>=）时发起后台自检', fired, `activationCalls=${env.activationCalls.length}`)
    checks.check('tokenMeter.measure 被调用', measured >= 1)
    checks.check('info 日志记录 70% 压力触发', hasLog(env, 'info', 'pressure 70% crossed threshold'))
  }

  checks.section('pressureProbe 负例：低于阈值不发起')
  {
    let measured = 0
    const env = await makeEnv({
      state: (session) =>
        applyGuardEvent(initialGuardState(session.header, 0), {
          type: 'request/context',
          seq: 1,
          time: FIXED_TIME,
          data: { contextWindow: 1000 },
        }),
      services: {
        tokenMeter: {
          measure: () => {
            measured += 1
            return { totalTokens: 699 }
          },
        },
      },
      config: { pressureProbe: true, pressureThreshold: 0.7, cooldownMs: 0 },
    })
    env.fire('turn/end', 3)
    checks.check('tokenMeter.measure 被调用（触发了阈值计算）', measured >= 1)
    await sleep(30)
    checks.equal('0.699 < 0.7 不发起自检', env.activationCalls.length, 0)
    checks.check('没有记录 crossed threshold', !hasLog(env, 'info', 'crossed threshold'))
  }

  checks.section('pressureProbe 负例：缺少 contextWindow 不发起')
  {
    let measured = 0
    const env = await makeEnv({
      services: {
        tokenMeter: {
          measure: () => {
            measured += 1
            return { totalTokens: 900 }
          },
        },
      },
      config: { pressureProbe: true, pressureThreshold: 0.1, cooldownMs: 0 },
    })
    env.fire('turn/end', 3)
    checks.check('tokenMeter.measure 被调用', measured >= 1)
    await sleep(30)
    checks.equal('没有 contextWindow 时比率不可计算，不发起', env.activationCalls.length, 0)
    checks.check('没有记录 crossed threshold', !hasLog(env, 'info', 'crossed threshold'))
  }

  checks.section('pressureProbe: cooldownMs 限制同会话连续 turn/end 只触发一次')
  {
    const env = await makeEnv({
      state: (session) =>
        applyGuardEvent(initialGuardState(session.header, 0), {
          type: 'request/context',
          seq: 1,
          time: FIXED_TIME,
          data: { contextWindow: 1000 },
        }),
      services: { tokenMeter: { measure: () => ({ totalTokens: 700 }) } },
      config: { pressureProbe: true, pressureThreshold: 0.7, cooldownMs: 10 * 60 * 1000 },
    })
    env.fire('turn/end', 3)
    const fired = await waitFor(() => env.activationCalls.length === 1)
    checks.check('首次达到阈值发起自检', fired)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('首次判定已投递', sent)
    await sleep(15)

    env.fire('turn/end', 4)
    const attempted = await waitFor(() => countLog(env, 'info', 'crossed threshold') >= 2)
    checks.check('第二次 turn/end 仍走到阈值判断', attempted)
    await sleep(30)
    checks.equal('冷却期内第二次不发起自检', env.activationCalls.length, 1)
  }

  checks.section('stepProbeInterval: 只在间隔整数倍触发（cooldown=0）')
  {
    const env = await makeEnv({ config: { stepProbeInterval: 2, cooldownMs: 0 } })
    env.fire('step/end', 1)
    await sleep(30)
    checks.equal('第 1 步未到间隔不触发', env.activationCalls.length, 0)

    env.fire('step/end', 2)
    const first = await waitFor(() => env.activationCalls.length === 1)
    checks.check('第 2 步触发自检', first, `activationCalls=${env.activationCalls.length}`)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('第 2 步判定已投递', sent)
    await sleep(15)

    env.fire('step/end', 3)
    await sleep(30)
    checks.equal('第 3 步不触发', env.activationCalls.length, 1)

    env.fire('step/end', 4)
    const second = await waitFor(() => env.activationCalls.length === 2)
    checks.check('第 4 步再次触发', second, `activationCalls=${env.activationCalls.length}`)
  }

  checks.section('stepProbeInterval: 步数触发受 cooldownMs 限制')
  {
    const env = await makeEnv({
      config: { stepProbeInterval: 1, cooldownMs: 10 * 60 * 1000 },
    })
    env.fire('step/end', 1)
    const fired = await waitFor(() => env.activationCalls.length === 1)
    checks.check('首次步数触发发起自检', fired)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('首次判定已投递', sent)
    await sleep(15)

    env.fire('step/end', 2)
    await sleep(30)
    checks.equal('冷却期内下一步不发起自检', env.activationCalls.length, 1)
  }

  checks.section('manualChecksOnly:true 时 compaction / pressure / steps 均不自动发起')
  {
    const env = await makeEnv({
      state: (session) => {
        let state = compacted(session)
        state = applyGuardEvent(state, {
          type: 'request/context',
          seq: 3,
          time: FIXED_TIME,
          data: { contextWindow: 1000 },
        })
        return state
      },
      services: { tokenMeter: { measure: () => ({ totalTokens: 900 }) } },
      config: {
        manualChecksOnly: true,
        stepProbeInterval: 1,
        pressureProbe: true,
        pressureThreshold: 0.7,
        cooldownMs: 0,
        probeDelayMs: 0,
      },
    })
    env.session.header.delegationDepth = 0
    env.fire('step/end', 4)
    env.fire('turn/end', 5)
    env.fire('compaction/end', 2, { compactionId: 'cmp-1' })
    await sleep(50)
    checks.equal('manualChecksOnly=true 时自动触发均不发起', env.activationCalls.length, 0)
    checks.equal('manualChecksOnly=true 时没有投递任何自检消息', deliveries(env), 0)
  }

  checks.section('compression-drop: 阈值边界（下降 >=10000 且 total <= previous*0.6）')
  {
    const run = async (from, to, expectFire) => {
      let total = from
      const env = await makeEnv({
        services: { tokenMeter: { measure: () => ({ totalTokens: total }) } },
        config: { pressureProbe: false, cooldownMs: 0 },
      })
      env.fire('turn/end', 1)
      const baselineOnly = env.activationCalls.length === 0 && !hasLog(env, 'info', 'request shrank')
      total = to
      env.fire('turn/end', 2)
      if (expectFire) {
        const fired = await waitFor(() => env.activationCalls.length === 1)
        checks.check(`${from} -> ${to} 触发自检`, fired, `activationCalls=${env.activationCalls.length}`)
        checks.check(
          `${from} -> ${to} 记录 request shrank 日志`,
          hasLog(env, 'info', `request shrank ${from} -> ${to} tokens`),
        )
      } else {
        await sleep(30)
        checks.equal(`${from} -> ${to} 不触发自检`, env.activationCalls.length, 0)
        checks.check(`${from} -> ${to} 没有 request shrank 日志`, !hasLog(env, 'info', 'request shrank'))
      }
      return baselineOnly
    }

    checks.check('首次 turn/end 只记录基线', await run(25000, 15000, true))
    checks.check('边界：下降 9999 不触发', await run(25000, 15001, false))
    checks.check('下降足够但 total > previous*0.6 不触发', await run(30000, 19500, false))
  }

  checks.section('compression-drop: 冷却期内仍强制发起检查')
  {
    let total = 90000
    const env = await makeEnv({
      state: (session) =>
        applyGuardEvent(initialGuardState(session.header, 0), {
          type: 'request/context',
          seq: 1,
          time: FIXED_TIME,
          data: { contextWindow: 100000 },
        }),
      services: { tokenMeter: { measure: () => ({ totalTokens: total }) } },
      config: { pressureProbe: true, pressureThreshold: 0.7, cooldownMs: 10 * 60 * 1000 },
    })
    env.fire('turn/end', 1)
    const pressureFired = await waitFor(() => env.activationCalls.length === 1)
    checks.check('第一次 turn/end 由压力触发自检', pressureFired)
    const sent = await waitFor(() => deliveries(env) >= 1)
    checks.check('压力判定已投递', sent)
    await sleep(15)

    total = 30000
    env.fire('turn/end', 2)
    const dropFired = await waitFor(() => env.activationCalls.length === 2)
    checks.check('冷却期内 compression-drop 仍强制发起自检', dropFired, `activationCalls=${env.activationCalls.length}`)
    checks.check(
      '记录 request shrank 90000 -> 30000',
      hasLog(env, 'info', 'request shrank 90000 -> 30000 tokens'),
    )
    checks.equal('第二次 turn/end 低于压力阈值，压力只触发过一次', countLog(env, 'info', 'crossed threshold'), 1)
  }

  checks.section('backgroundProbe:false 时走对话内自检（followup 消息）')
  {
    const env = await makeEnv({
      config: { backgroundProbe: false, stepProbeInterval: 1, cooldownMs: 0 },
    })
    env.fire('step/end', 1)
    const queued = await waitFor(() => env.followups.length === 1)
    checks.check('把自检排入下一轮对话（followup）', queued)
    const message = env.followups[0]
    checks.equal('排入消息的 role', message?.role, 'user')
    checks.equal('排入消息的 source.kind', message?.source?.kind, PROBE_SOURCE)
    const text = message?.content?.[0]?.text ?? ''
    checks.check(
      '提示词含 PROBE_MARKER 与 A/B/C 三段',
      text.includes(PROBE_MARKER) && text.includes('A.') && text.includes('B.') && text.includes('C.'),
    )
    checks.equal('未调用后台激活', env.activationCalls.length, 0)
    checks.equal('未走 inject 投递', env.injected.length, 0)
  }
} finally {
  // 所有定时器都由插件 unref 或在 finally 中清理；测试不写任何文件。
}

checks.summary()
