// 集成测试：会话投影注册（H5 thenable 拒绝/解析）、注册定义、H7 源码断言、
// H9 readState 兜底（源码断言 + initialGuardState 语义 + stateOf 抛错时命令不穿透）。
import { createChecks, waitFor, sleep } from '../lib/harness.mjs'
import { createEnv, rejectingThenable, resolvingThenable, RUNTIME_INBOX } from '../lib/fake-ctx.mjs'
import { loadPackage, readPackageSource } from '../lib/target.mjs'
import { stripComments } from '../lib/source.mjs'

const checks = createChecks('integration/projection')
const { initialGuardState, applyGuardEvent, stateSchema, viewSchema, STATE_VERSION } =
  await loadPackage('lib/core.js')
const source = stripComments(readPackageSource('index.js'))

const errorLogs = (env) => env.logs.filter(([level]) => level === 'error').map(([, message]) => message)

// H5：Node 的 unhandledRejection 在微任务队列清空后触发；先装监听，失败由检查项记录。
const unhandled = []
const onUnhandled = (reason) => {
  unhandled.push(String(reason))
}
process.on('unhandledRejection', onUnhandled)

try {
  checks.section('H5: sessionProjections.register 返回 rejected thenable 时被观察，apply 继续')
  {
    const marker = unhandled.length
    const env = await createEnv({
      register: () => rejectingThenable(new Error('stub: projection registration failed')),
    })
    const logged = await waitFor(() =>
      env.logs.some(([level, message]) => level === 'error' && message.includes('projection registration failed')),
    )
    checks.check('rejection 被观察并写 error 日志', logged, errorLogs(env).join(' | '))
    checks.check(
      'error 日志包含原始错误信息',
      errorLogs(env).some((message) => message.includes('Error: stub: projection registration failed')),
      errorLogs(env).join(' | '),
    )
    checks.equal('apply 不抛错', env.applyError, null)
    checks.equal('apply 继续注册 /handoff 命令', env.commands.length, 1)
    await sleep(30)
    checks.equal('不产生 unhandledRejection', unhandled.length - marker, 0, unhandled.join(' | '))
  }

  checks.section('H5: register 返回 resolved thenable 时不产生 error 日志')
  {
    const marker = unhandled.length
    const env = await createEnv({
      register: () => resolvingThenable({ stateOf: () => undefined, dispose: async () => {} }),
    })
    await sleep(30)
    checks.equal('apply 不抛错', env.applyError, null)
    checks.equal('commands.register 被调用', env.commands.length, 1)
    checks.equal('resolved 路径不产生 error 日志', env.logs.filter(([level]) => level === 'error').length, 0)
    checks.equal('不产生 unhandledRejection', unhandled.length - marker, 0, unhandled.join(' | '))
  }

  checks.section('投影注册定义：key=fatfishHandoff，含 stateSchema/stateVersion/init/apply/wire')
  {
    const defs = []
    const env = await createEnv({
      register: (definition) => {
        defs.push(definition)
      },
    })
    checks.equal('sessionProjections.register 调用一次', defs.length, 1)
    const def = defs[0] ?? {}
    checks.equal('注册 key', def.key, 'fatfishHandoff')
    checks.equal('stateVersion 等于 core 的 STATE_VERSION', def.stateVersion, STATE_VERSION)
    checks.check('stateSchema 提供 parse', typeof def.stateSchema?.parse === 'function')

    const initial = def.init?.({ id: 'proj-session', cwd: '/tmp/proj' }, 4)
    checks.equal('init 透传 inheritedEventCount', initial?.inheritedEventCount, 4)
    checks.check(
      'stateSchema.parse 接受 init 产物',
      (() => {
        try {
          return def.stateSchema?.parse?.(initial) === initial
        } catch {
          return false
        }
      })(),
    )
    checks.check(
      'stateSchema.parse 拒绝版本不符的状态',
      (() => {
        try {
          def.stateSchema?.parse?.({ v: 'not-a-version' })
          return false
        } catch {
          return true
        }
      })(),
    )

    const folded = def.apply?.(def.init?.({ id: 'proj-session', cwd: '/tmp/proj' }, 0), {
      type: 'compaction/end',
      seq: 2,
      time: 1000,
      data: { compactionId: 'cmp-proj' },
    })
    checks.equal('apply 折叠 compaction/end 后 probe.status=due', folded?.probe?.status, 'due')
    checks.equal('apply 折叠后 lastCompaction.compactionId', folded?.lastCompaction?.compactionId, 'cmp-proj')

    checks.equal('wire.viewSchema 与 core viewSchema 一致', def.wire?.viewSchema, viewSchema)
    const view = def.wire?.view?.(initialGuardState({ id: 'proj-session', cwd: '/tmp/proj' }, 0))
    checks.equal('wire.view 输出 v = STATE_VERSION', view?.v, STATE_VERSION)
    checks.check(
      'wire.view 输出可被 viewSchema.parse 接受',
      (() => {
        try {
          return def.wire?.viewSchema?.parse?.(view) === view
        } catch {
          return false
        }
      })(),
    )
    checks.equal('注册成功后不产生 error 日志', env.logs.filter(([level]) => level === 'error').length, 0)
  }

  checks.section('H7: 源码断言（剥注释后 index.js 不读取不存在的调用方身份）')
  checks.equal('index.js 不含 isOwner', /\bisOwner\b/.test(source), false)
  checks.equal('index.js 不含 ctx.invocation?.peer?.principal', /ctx\.invocation\?\.peer\?\.principal/.test(source), false)

  checks.section('H9: readState 两处兜底调用传入 inheritedEventCount（源码断言）')
  {
    const calls = source.match(/initialGuardState\(session\.header(?:,\s*session\.inheritedEventCount \?\? 0)?\)/g) ?? []
    const legacy = calls.filter((call) => !call.includes('inheritedEventCount'))
    checks.equal('readState 的 initialGuardState 兜底调用数为 2', calls.length, 2)
    checks.equal('两处兜底均传入 inheritedEventCount', legacy.length, 0, legacy.join(' | '))
  }

  checks.section('H9: initialGuardState(header, n) 继承计数语义')
  {
    const header = { id: 'h9-session', cwd: '/tmp/h9' }
    const inherited = initialGuardState(header, 7)
    checks.equal('initialGuardState(header, 7).inheritedEventCount', inherited.inheritedEventCount, 7)
    checks.equal('initialGuardState(header) 默认继承计数为 0', initialGuardState(header).inheritedEventCount, 0)

    const stale = applyGuardEvent(inherited, { type: 'turn/start', seq: 3, time: 1000, data: { turn: 1 } })
    checks.check('seq < inheritedEventCount 的事件不折叠（引用不变）', stale === inherited)

    const live = applyGuardEvent(inherited, { type: 'turn/start', seq: 9, time: 1000, data: { turn: 1 } })
    checks.check('seq >= inheritedEventCount 的事件正常折叠', live !== inherited)
    checks.equal('折叠后 openTurn.seq', live.openTurn?.seq, 9)
  }

  checks.section('H9: stateOf 抛错时 /handoff 不穿透、仍返回 success，并产生 warn')
  {
    const env = await createEnv({
      inheritedEventCount: 3,
      stateOf: (_session, key) => {
        if (key === 'fatfishHandoff') throw new Error('stub: projection unavailable')
        if (key === 'inbox') return RUNTIME_INBOX
        return undefined
      },
    })
    let result
    let handlerError = null
    try {
      result = await env.runCommand('')
    } catch (error) {
      handlerError = error
    }
    checks.equal('命令 handler 不抛错', handlerError, null)
    checks.equal('/handoff 仍返回 success', result?.kind, 'success')
    checks.equal('交接请求仍交给模型（followup 一条）', env.followups.length, 1)
    checks.check(
      'readState 兜底产生 warn',
      env.logs.some(([level, message]) => level === 'warn' && message.includes('cannot read projection state')),
      env.logs.filter(([l]) => l === 'warn').map(([, m]) => m).join(' | '),
    )
    checks.check(
      'warn 包含原始异常信息',
      env.logs.some(([level, message]) => level === 'warn' && message.includes('stub: projection unavailable')),
    )
  }
} finally {
  process.off('unhandledRejection', onUnhandled)
}

checks.summary()
