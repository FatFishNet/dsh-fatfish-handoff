// 集成测试：压缩后恢复参考的假 ctx 链路与公开纯函数行为。
//
// 覆盖范围：
//   A. 假 ctx 驱动真实 index.js：user/message 任务卡 → compaction/summary → compaction/end
//      → 自动后台自检（假 subagents 返回固定报告）→ finishRecovery → agent/pre-step 注入
//      source.kind=RECOVERY_SOURCE 的恢复消息；含同压缩去重与 autoProbe:false 语义用例。
//   B. 公开纯函数：latestCompaction / noticeReport / recoveryText（UTF-8 字节预算、优先级、
//      整条跳过、隐私过滤、已有送达回执去重）。
//
// 边界：这里没有 DSH 宿主，也没有真实模型/fork；会话事件日志与 session.eventAt 按本仓库
// 事件形状在临时目录构造，不伪造真实 LLM 响应或 session.surface 等宿主扩展。真实宿主里的
// compaction 事件投递、fork 隔离与压缩触发仍需按 docs/TESTING.md 人工核对。
// autoProbe 语义已确认（docs/DECISIONS.md「待确认项收口（2026-12-31）」）：关闭 autoProbe 时压缩后自检与恢复参考一起停用；第 4 节断言固定该语义。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createChecks, waitFor } from '../lib/harness.mjs'
import { createEnv, PROBE_ANSWER } from '../lib/fake-ctx.mjs'
import { loadPackage } from '../lib/target.mjs'

const checks = createChecks('integration/recovery')
const PROBE_MARKER = '[[DSH-CONTEXT-GUARD:PROBE:'
const RECOVERY_SOURCE = 'dsh-fatfish-handoff-recovery'
const PROBE_SOURCE = 'dsh-fatfish-handoff'
const { applyGuardEvent } = await loadPackage('lib/core.js')
const { readSessionCard } = await loadPackage('lib/session-card.js')
const { latestCompaction, noticeReport, recoveryText } = await loadPackage('lib/session-recovery.js')

const OWNER_TEXT = '目标：完成恢复集成测试\n不要修改生产源码。\n需要[步骤A]：检查输出'

function makeGitProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fh-test-'))
  // 最小 .git 元数据：让 projectScope 识别临时目录为真实作用域；不调用任何 git 命令。
  fs.mkdirSync(path.join(dir, '.git'))
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  return dir
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
}

function fakeSession(events, { inheritedEventCount = 0 } = {}) {
  const bySeq = new Map(events.map((event) => [event.seq, event]))
  const seq = events.reduce((max, event) => Math.max(max, event.seq), -1) + 1
  return {
    id: 'fake-session',
    header: { id: 'fake-session', cwd: path.join(os.tmpdir(), 'dsh-fh-fake') },
    seq,
    inheritedEventCount,
    eventAt: (at) => bySeq.get(at),
  }
}

// ---------------------------------------------------------------------------
// 1. latestCompaction / noticeReport 公开纯函数
// ---------------------------------------------------------------------------
{
  checks.section('latestCompaction：最近一次成功压缩、摘要关联与继承前缀')
  const compactEvents = [
    { type: 'compaction/summary', seq: 0, data: { compactionId: 'c1', summary: [{ type: 'text', text: '摘要一' }] } },
    { type: 'compaction/end', seq: 1, data: { compactionId: 'c1' } },
    { type: 'compaction/summary', seq: 2, data: { compactionId: 'c2', summary: [{ type: 'text', text: '摘要二' }] } },
    { type: 'compaction/end', seq: 3, data: { compactionId: 'c2' } },
    { type: 'compaction/summary', seq: 4, data: { compactionId: 'c3', summary: [{ type: 'text', text: '摘要三' }] } },
    { type: 'compaction/end', seq: 5, data: { compactionId: 'c3', error: { message: 'failed' } } },
    { type: 'compaction/end', seq: 6, data: { compactionId: 'c2' } },
  ]
  const latest = latestCompaction(fakeSession(compactEvents))
  checks.equal('取最近一次成功压缩的 id 与 seq', [latest?.id, latest?.seq], ['c2', 3])
  checks.equal('只关联同一 compactionId 的摘要', [latest?.summary?.seq, latest?.summary?.data?.summary?.[0]?.text],
    [2, '摘要二'])
  checks.equal('失败压缩不覆盖最近成功压缩，重复 end 不覆盖原记录',
    latest?.seq === 5 || latest?.seq === 6, false)

  const inheritedEvents = [
    { type: 'compaction/summary', seq: 0, data: { compactionId: 'c1', summary: [{ type: 'text', text: '继承摘要' }] } },
    { type: 'compaction/end', seq: 1, data: { compactionId: 'c1' } },
    { type: 'compaction/summary', seq: 2, data: { compactionId: 'c2', summary: [{ type: 'text', text: '本会话摘要' }] } },
    { type: 'compaction/end', seq: 3, data: { compactionId: 'c2' } },
  ]
  const inherited = latestCompaction(fakeSession(inheritedEvents, { inheritedEventCount: 2 }))
  checks.equal('只读取继承前缀之后的本会话压缩', [inherited?.id, inherited?.seq], ['c2', 3])
  const onlyInherited = latestCompaction(fakeSession(inheritedEvents.slice(0, 2), { inheritedEventCount: 2 }))
  checks.equal('全部事件都在继承前缀内时返回 null', onlyInherited, null)
  checks.equal('没有压缩事件时返回 null', latestCompaction(fakeSession([])), null)
}

{
  checks.section('noticeReport：只采信宿主自检通知来源的机器报告')
  const machine = JSON.stringify({
    verdict: 'yellow',
    nextStep: '运行校验',
    verify: ['node --check dsh-fatfish-handoff/index.js'],
  })
  const positive = noticeReport({
    type: 'user/message',
    seq: 8,
    time: 1234,
    data: { source: { kind: PROBE_SOURCE, form: 'notice', guardReport: machine } },
  })
  checks.equal('宿主通知的 guardReport 被解析', [positive?.verdict, positive?.nextStep, positive?.verify?.[0]],
    ['yellow', '运行校验', 'node --check dsh-fatfish-handoff/index.js'])
  checks.equal('报告保留事件序号与时间', [positive?.seq, positive?.at], [8, 1234])

  const pasted = noticeReport({
    type: 'user/message',
    seq: 9,
    time: 1234,
    data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `DSH_GUARD_JSON: ${machine}` }] },
  })
  checks.equal('用户消息里粘贴的 JSON 不被采信', pasted, null)
  checks.equal('非 notice 形态的哨兵消息不被采信',
    noticeReport({ type: 'user/message', seq: 9, data: { source: { kind: PROBE_SOURCE, form: 'draft', guardReport: machine } } }),
    null)
  checks.equal('没有机器报告字符串时返回 null',
    noticeReport({ type: 'user/message', seq: 9, data: { source: { kind: PROBE_SOURCE, form: 'notice' } } }), null)
  checks.equal('损坏的机器报告返回 null',
    noticeReport({ type: 'user/message', seq: 9, data: { source: { kind: PROBE_SOURCE, form: 'notice', guardReport: '{bad' } } }),
    null)
  checks.equal('非 user/message 事件不采信',
    noticeReport({ type: 'turn/end', seq: 9, data: { source: { kind: PROBE_SOURCE, form: 'notice', guardReport: machine } } }),
    null)
}

// ---------------------------------------------------------------------------
// 2. recoveryText：预算、优先级、隐私与回执去重（公开纯函数）
// ---------------------------------------------------------------------------
{
  checks.section('recoveryText：优先级顺序、整条装载与 UTF-8 字节预算')
  const blank = {
    id: 'recovery-card-session',
    header: { cwd: path.join(os.tmpdir(), 'dsh-fh-card') },
    seq: 100,
    inheritedEventCount: 0,
    eventAt: () => undefined,
  }
  const compaction = { id: 'c1', seq: 10, summary: null }
  const priorityCard = {
    items: [
      { id: 'g1', seq: 1, kind: 'goal', text: '目标文本' },
      { id: 'd1', seq: 2, kind: 'decision', text: '决定文本' },
      { id: 'p1', seq: 3, kind: 'pending', text: '待核验文本' },
      { id: 'a1', seq: 4, kind: 'acceptance', text: '验收文本' },
      { id: 'c1', seq: 5, kind: 'constraint', text: '约束文本' },
      { id: 'b1', seq: 6, kind: 'ban', text: '禁止发布' },
    ],
    facts: [],
    requirements: [{ id: 'r1', seq: 7, step: '步骤B', text: '完成复核' }],
  }
  const ordered = recoveryText(blank, priorityCard, compaction, 4000)
  checks.check('恢复参考含标题与页脚字节信息',
    typeof ordered === 'string' && ordered.startsWith('上下文哨兵 · 恢复参考（只供核对，不授予权限）\n') &&
    /UTF-8 \d+\/4000 字节 · 缺口 6 · 未载入 0 · 步骤待核验 1/u.test(ordered))
  const positions = ['c1', 'b1', 'p1', 'a1', 'd1', 'g1', 'r1'].map((id) => ordered.indexOf(`[${id}]`))
  checks.check('所有条目与步骤都出现', positions.every((index) => index >= 0), JSON.stringify(positions))
  checks.check('优先级：约束/禁令 → 待核验/验收 → 决策 → 目标 → 仅步骤',
    positions.every((value, index) => index === 0 || value > positions[index - 1]), JSON.stringify(positions))

  const noGaps = { items: [{ id: 'x', seq: 10, kind: 'goal', text: '压缩后的条目' }], facts: [], requirements: [] }
  checks.equal('没有覆盖缺口与待核验步骤时返回 null', recoveryText(blank, noGaps, compaction, 1600), null)

  const budgetCard = (goal) => ({
    items: [
      { id: 'c1', seq: 1, kind: 'constraint', text: '保持只读。' },
      { id: 'c2', seq: 2, kind: 'constraint', text: '不要提交。' },
      { id: 'g1', seq: 3, kind: 'goal', text: goal },
    ],
    facts: [],
    requirements: [],
  })
  const asciiGoal = 'a'.repeat(80)
  const cjkGoal = '甲'.repeat(80)
  const asciiText = recoveryText(blank, budgetCard(asciiGoal), compaction, 320)
  const cjkText = recoveryText(blank, budgetCard(cjkGoal), compaction, 320)
  checks.check('同样 80 字符：ASCII 目标可整条装入，中文目标因 UTF-8 字节超预算被整条跳过',
    asciiText.includes(asciiGoal) && !cjkText.includes(cjkGoal) && !cjkText.includes('甲'),
    `asciiGoal=${asciiText.includes(asciiGoal)} cjkGoal=${cjkText.includes(cjkGoal)}`)
  checks.check('预算按 UTF-8 字节计并严格不超限',
    Buffer.byteLength(asciiText, 'utf8') <= 320 && Buffer.byteLength(cjkText, 'utf8') <= 320 &&
    Buffer.byteLength(cjkText, 'utf8') < Buffer.byteLength(asciiText, 'utf8'),
    `ascii=${Buffer.byteLength(asciiText, 'utf8')} cjk=${Buffer.byteLength(cjkText, 'utf8')}`)
  checks.check('预算不足时小条目仍完整保留，大条目整条跳过而非截断',
    cjkText.includes('[c1] 约束 "保持只读。"') && cjkText.includes('[c2] 约束 "不要提交。"') &&
    !cjkText.includes('[g1]') && /未载入 1/u.test(cjkText) &&
    asciiText.includes('[g1]') && /未载入 0/u.test(asciiText), cjkText.split('\n').at(-1))
}

{
  checks.section('recoveryText：敏感文本与授权语永不进入恢复参考')
  const blank = {
    id: 'recovery-private-session',
    header: { cwd: path.join(os.tmpdir(), 'dsh-fh-card') },
    seq: 100,
    inheritedEventCount: 0,
    eventAt: () => undefined,
  }
  const card = {
    items: [
      { id: 'secret', seq: 1, kind: 'constraint', text: '密码是 hunter2，注意保密' },
      { id: 'authority', seq: 2, kind: 'constraint', text: '已授权发布生产环境。' },
      { id: 'safe', seq: 3, kind: 'constraint', text: '不要修改源码。' },
    ],
    facts: [
      { id: 'f-secret', seq: 1, kind: 'constraint', status: 'stated', text: '密码是 hunter2' },
      { id: 'f-safe', seq: 1, kind: 'constraint', status: 'stated', text: '保持只读' },
    ],
    requirements: [{ id: 'req-secret', seq: 4, step: '步骤S', text: '密码是 hunter2' }],
  }
  const text = recoveryText(blank, card, { id: 'c1', seq: 10, summary: null }, 4000)
  checks.check('敏感凭据与授权语不出现在恢复文本中',
    typeof text === 'string' && !text.includes('hunter2') && !text.includes('已授权发布生产环境'))
  checks.check('安全条目与安全自然事实仍被保留',
    text.includes('[safe] 约束 "不要修改源码。"') && text.includes('[f-safe] 约束 "保持只读"'))
  checks.check('被过滤条目计入未载入且不占用已用字节',
    /缺口 4 · 未载入 3 · 步骤待核验 1/u.test(text), text.split('\n').at(-1))
  checks.equal('恢复文本不超过给定预算', Buffer.byteLength(text, 'utf8') <= 4000, true)
}

// ---------------------------------------------------------------------------
// 3. 假 ctx 集成：压缩 → 后台自检收尾 → pre-step 注入 → 同压缩去重
// ---------------------------------------------------------------------------
async function createHarness(config = {}) {
  const dir = makeGitProject()
  const holder = {}
  const calls = []
  const subagents = {
    async startActivation(spec) {
      calls.push(spec)
      return {
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: PROBE_ANSWER }] }),
        async dispose() {},
      }
    },
  }
  // 用 agents.roots 判定主会话，同时避免 subagents.rootOf 触发 real-fork 的
  // waitingForTurn 路径；该路径依赖宿主才能提供的 eventAt 完成回合状态。
  const agentsService = {
    get: (id) => (holder.agent && holder.agent.session.id === id ? holder.agent : undefined),
    roots: () => (holder.agent ? [holder.agent] : []),
  }
  const env = await createEnv({
    cwd: dir,
    sessionId: 'recovery-session',
    seq: 0,
    agentsService,
    subagents,
    config,
  })
  holder.agent = env.agent
  const events = new Map()
  env.session.eventAt = (seq) => events.get(seq)
  function commit(type, data = {}, fire = true) {
    const seq = env.session.seq
    const event = { type, seq, time: Date.now(), data }
    events.set(seq, event)
    env.session.seq = seq + 1
    // 假宿主没有投影 registry 运行时，这里按同样的事件形状折叠状态，再交给真实 handler。
    Object.assign(env.state, applyGuardEvent(env.state, event))
    if (fire) env.fire(type, seq, data)
    return event
  }
  return { dir, env, events, commit, calls }
}

function seedCompaction(h) {
  h.commit('user/message', {
    id: 'owner-1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: OWNER_TEXT }],
  })
  h.commit('compaction/summary', {
    compactionId: 'c1',
    shadowedSeqs: [0],
    summary: [{ type: 'text', text: '已压缩前文，保留总体目标与约束。' }],
    shadowedTokenCount: 120,
  })
  h.commit('compaction/end', { compactionId: 'c1' })
}

async function runPreStep(env, text = '继续') {
  const handler = env.handlers.get('agent/pre-step')?.[0]
  if (typeof handler !== 'function') throw new Error('agent/pre-step handler not registered')
  const row = { id: 'continue-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }
  const decision = await handler(
    { agent: env.agent, signal: new AbortController().signal },
    async () => ({ kind: 'accept', messages: [row] }),
  )
  return { row, decision }
}

{
  checks.section('假 ctx 集成：compaction/end → 自动自检收尾 → pre-step 注入恢复参考')
  const h = await createHarness()
  try {
    seedCompaction(h)
    checks.equal('压缩事件折叠出成功压缩记录',
      [h.env.state.lastCompaction?.compactionId, h.env.state.lastCompaction?.seq, h.env.state.lastCompaction?.failed],
      ['c1', 2, false])
    const delivered = await waitFor(() => [...h.env.injected, ...h.env.followups].some(
      (message) => message?.source?.kind === PROBE_SOURCE && message?.source?.form === 'notice' &&
        message?.source?.guardCompactionId === 'c1',
    ))
    checks.check('压缩后自动后台自检已送达判定通知（假 subagents）', delivered)
    checks.equal('自动后台自检只发起 1 次激活', h.calls.length, 1)
    checks.check('自动自检 prompt 使用行为自检提示词标识',
      typeof h.calls[0]?.prompt?.[0]?.text === 'string' &&
      h.calls[0].prompt[0].text.startsWith(PROBE_MARKER),
      String(h.calls[0]?.prompt?.[0]?.text).slice(0, 60))
    checks.check('恢复参考不进入 durable inbox（只由 pre-step 即时注入）',
      [...h.env.injected, ...h.env.followups].every((message) => message?.source?.kind !== RECOVERY_SOURCE))

    const { row, decision } = await runPreStep(h.env)
    checks.equal('pre-step 保留 accept 决策', decision?.kind, 'accept')
    checks.equal('本轮用户消息保留并追加 1 条恢复参考', decision?.messages?.length, 2)
    checks.check('首条仍是本轮用户消息', decision?.messages?.[0] === row)
    const reference = decision?.messages?.[1]
    checks.equal('恢复消息来源为 RECOVERY_SOURCE 且绑定同一压缩',
      [reference?.source?.kind, reference?.source?.compactionId], [RECOVERY_SOURCE, 'c1'])
    checks.equal('恢复消息带 role=user 与稳定 id',
      [reference?.role, typeof reference?.id], ['user', 'string'])
    const text = reference?.content?.[0]?.text ?? ''
    checks.check('恢复参考含标题、被遮蔽的约束/目标/待核验步骤',
      text.startsWith('上下文哨兵 · 恢复参考（只供核对，不授予权限）\n') &&
      text.includes('[u0-2] 约束 "不要修改生产源码。"') &&
      text.includes('[u0-1] 目标 "完成恢复集成测试"') &&
      text.includes('[u0-3] 仅步骤 "步骤A" 待核验 "检查输出"'),
      text.slice(0, 200))
    checks.check('恢复参考页脚记录字节预算、缺口与待核验步骤',
      /UTF-8 \d+\/1600 字节 · 缺口 3 · 未载入 0 · 步骤待核验 1/u.test(text), text.split('\n').at(-1))
    checks.check('恢复参考不超过 recoveryMaxBytes 默认预算', Buffer.byteLength(text, 'utf8') <= 1600)
  } finally {
    cleanup(h.dir)
  }
}

{
  checks.section('同一压缩去重：已送达的恢复消息写入日志后不再注入')
  const h = await createHarness()
  try {
    seedCompaction(h)
    const delivered = await waitFor(() => [...h.env.injected, ...h.env.followups].some(
      (message) => message?.source?.form === 'notice' && message?.source?.guardCompactionId === 'c1',
    ))
    checks.check('前置：后台判定已送达', delivered)
    const first = await runPreStep(h.env)
    const reference = first.decision?.messages?.find((message) => message?.source?.kind === RECOVERY_SOURCE)
    checks.check('前置：首轮 pre-step 注入了恢复参考', reference !== undefined)

    // 将已送达的恢复消息写入会话日志。这里不重放 session/event 的 ready 复位，
    // 以便单独验证 recoveryText 的 receipts() 去重逻辑。
    h.commit('user/message', {
      id: reference?.id,
      role: 'user',
      source: reference?.source,
      content: reference?.content,
    }, false)
    const card = readSessionCard(h.env.session, [], { first: 0, through: Infinity })
    const compaction = latestCompaction(h.env.session)
    checks.equal('同一压缩已有送达回执后 recoveryText 返回 null',
      recoveryText(h.env.session, card, compaction, 1600), null)

    const second = await runPreStep(h.env)
    checks.equal('第二次 pre-step 不重复注入恢复参考',
      second.decision?.messages?.filter((message) => message?.source?.kind === RECOVERY_SOURCE).length, 0)
    checks.equal('第二次 pre-step 只保留本轮用户消息', second.decision?.messages?.length, 1)
  } finally {
    cleanup(h.dir)
  }
}

// ---------------------------------------------------------------------------
// 4. autoProbe:false 语义（已确认）
// ---------------------------------------------------------------------------
{
  checks.section('已确认语义：autoProbe=false 时 finishRecovery 提前返回')
  const h = await createHarness({ autoProbe: false })
  try {
    seedCompaction(h)
    const autoTriggered = await waitFor(() => h.calls.length > 0, { timeout: 80 })
    checks.check('已确认语义：autoProbe=false 时压缩不调度自动后台自检',
      autoTriggered === false)

    const result = await h.env.runCommand('check')
    checks.equal('autoProbe=false 时手动 /handoff check 仍返回 success', result?.kind, 'success')
    const delivered = await waitFor(() => [...h.env.injected, ...h.env.followups].some(
      (message) => message?.source?.form === 'notice' && message?.source?.guardCompactionId === 'c1',
    ))
    checks.check('手动自检正常发起并送达判定（说明走到了 finishRecovery 的调用点）', delivered)
    checks.equal('手动自检只发起 1 次后台激活', h.calls.length, 1)

    const { decision } = await runPreStep(h.env)
    checks.equal('已确认语义：autoProbe=false 时压缩后的恢复参考不注入',
      decision?.messages?.filter((message) => message?.source?.kind === RECOVERY_SOURCE).length, 0)
    checks.equal('已确认语义：pre-step 只保留本轮用户输入', decision?.messages?.length, 1)
  } finally {
    cleanup(h.dir)
  }
}

checks.summary()
