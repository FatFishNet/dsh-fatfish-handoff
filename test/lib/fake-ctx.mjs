// 假 ctx / 假 session 工厂，用于在没有 DSH 运行时的情况下驱动 index.js 的 apply()。
// 只模拟插件依赖的最小服务：commands、agents、sessionProjections、logger、
// 事件注册、effect，以及可注入的 subagents/tokenMeter 等服务。
import { loadPackage } from './target.mjs'

export const RUNTIME_INBOX = {
  queues: { 'next-turn': [], 'next-step': [] },
  claim: { pending: [], interrupted: [] },
}
export const OLD_INBOX = { 'next-turn': [], 'next-step': [] }

export const PROBE_ANSWER = [
  'A. 约束：无',
  'B. 已改文件：无',
  'C. 下一步：运行校验',
  'DSH_GUARD_JSON: {"verdict":"green","objective":"自检","nextStep":"运行校验","verify":["node --check dsh-fatfish-handoff/index.js"]}',
].join('\n')

export function makeActivation(answer = PROBE_ANSWER, { calls } = {}) {
  return {
    async startActivation(spec) {
      calls?.push(spec)
      return {
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: answer }] }),
        async dispose() {},
      }
    },
  }
}

export function rejectingThenable(error) {
  const promise = Promise.reject(error)
  return {
    then: (onFulfilled, onRejected) => promise.then(onFulfilled, onRejected),
    dispose: async () => {},
  }
}

export function resolvingThenable(handle) {
  return {
    then: (onFulfilled, onRejected) => Promise.resolve(handle).then(onFulfilled, onRejected),
    dispose: async () => {},
  }
}

/**
 * 创建一个应用了插件的假环境。
 *
 * 可选参数：
 * - config / rawConfig：默认会叠加快测试用的配置（probeDelayMs=0、cooldownMs=0 等）；
 *   rawConfig=true 时原样传给 apply，用于测试真实默认值/非法配置。
 * - inbox：{ value } 或 { throw: true }；默认是运行时真实形状 RUNTIME_INBOX。
 * - agentInbox：默认 { nextStep: [], nextTurn: [] }；传 null 可模拟缺失。
 * - subagents：不传则用默认自动应答（answer 可覆盖）；null 表示没有该服务；也可传自定义对象。
 * - services：额外服务（如 tokenMeter、tools、fs、llm）。
 * - register / stateOf / agentsService：覆盖对应服务行为。
 * - sessionId / cwd / seq / inheritedEventCount：会话基础字段。
 */
export async function createEnv(options = {}) {
  const { apply } = await loadPackage('index.js')
  const { initialGuardState } = await loadPackage('lib/core.js')
  const {
    config = {},
    rawConfig = false,
    sessionId = 'test-session',
    cwd = process.cwd(),
    seq = 5,
    inheritedEventCount = 0,
    inbox = { value: RUNTIME_INBOX },
    agentInbox = { nextStep: [], nextTurn: [] },
    subagents,
    answer = PROBE_ANSWER,
    register,
    stateOf: customStateOf,
    services: extraServices = {},
    agentsService,
  } = options

  const logs = []
  const logger = {
    info: (message) => logs.push(['info', String(message)]),
    warn: (message) => logs.push(['warn', String(message)]),
    error: (message) => logs.push(['error', String(message)]),
    debug: (message) => logs.push(['debug', String(message)]),
  }
  const handlers = new Map()
  const commands = []
  const followups = []
  const injected = []
  const activationCalls = []
  const services = { ...extraServices }

  let subagentsService = subagents
  if (subagents === undefined) {
    subagentsService = makeActivation(answer, { calls: activationCalls })
  }
  if (subagentsService !== null && subagentsService !== undefined) services.subagents = subagentsService

  const session = {
    id: sessionId,
    header: { id: sessionId, cwd },
    seq,
    inheritedEventCount,
    eventAt: () => undefined,
  }
  const agent = {
    session,
    inbox: agentInbox,
    status: 'idle',
    model: { current: () => undefined },
    followup: (message) => followups.push(message),
    inject: (message) => injected.push(message),
  }
  const state = initialGuardState(session.header, inheritedEventCount)

  const ctx = {
    logger: () => logger,
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(fn)
    },
    effect: (fn) => {
      const effect = fn()
      return typeof effect === 'function' ? effect : () => {}
    },
    commands: {
      register: (definition) => {
        commands.push(definition)
      },
    },
    sessionProjections: {
      register: register ?? (() => {}),
      stateOf:
        customStateOf ??
        ((_session, key) => {
          if (key === 'fatfishHandoff') return state
          if (key === 'inbox') {
            if (inbox && inbox.throw) throw new Error('stub: inbox projection unavailable')
            return inbox ? inbox.value : undefined
          }
          return undefined
        }),
    },
    agents:
      agentsService ?? {
        get: (id) => (id === sessionId ? agent : undefined),
      },
    get: (name) => services[name],
  }

  let applyError = null
  try {
    const applyConfig = rawConfig
      ? config
      : {
          autoProbe: true,
          backgroundProbe: true,
          probeDelayMs: 0,
          cooldownMs: 0,
          stepProbeInterval: 0,
          rootsOnly: false,
          pressureProbe: false,
          ...config,
        }
    apply(ctx, applyConfig)
  } catch (error) {
    applyError = error
  }

  function fire(type, eventSeq = 1, data = {}) {
    const event = { type, seq: eventSeq, time: data.time ?? Date.now(), data }
    for (const fn of handlers.get('session/event') ?? []) fn(session, event)
  }

  function emit(name, ...args) {
    for (const fn of handlers.get(name) ?? []) fn(...args)
  }

  async function runCommand(rawInput) {
    const handler = commands[0]?.handler
    if (!handler) throw new Error('未注册 /handoff 命令')
    return handler({ agent, rawInput })
  }

  return {
    ctx,
    session,
    agent,
    state,
    handlers,
    logs,
    commands,
    followups,
    injected,
    activationCalls,
    applyError,
    fire,
    emit,
    runCommand,
  }
}
