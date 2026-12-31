// 集成测试：/handoff 命令入口（裸写单请求、后台 check、本地 draft、未知子命令与门控）。
// 通过 test/lib/fake-ctx.mjs 的假 ctx 驱动真实 index.js，不启动 DSH、不调用模型、不联网。
// 所有会写文件的用例都把 cwd 放在系统临时目录，并在 finally 中清理，不触碰仓库的 .dsh-handoff/。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createChecks, waitFor } from '../lib/harness.mjs'
import { createEnv, RUNTIME_INBOX, OLD_INBOX, PROBE_ANSWER } from '../lib/fake-ctx.mjs'

const checks = createChecks('integration/commands')
const PROBE_MARKER = '[[DSH-CONTEXT-GUARD:PROBE:'
const HANDOFF_MARKER = '[[DSH-FATFISH-HANDOFF]]'
const DRAFT_TARGET = /\.dsh-handoff\/HANDOFF-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}\.md/u
const DRAFT_FILE = /^draft-session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.md$/u

function tempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fh-test-'))
  // 最小 .git 元数据：让 projectScope 把临时目录识别为真实仓库作用域，不执行任何 git 命令。
  fs.mkdirSync(path.join(dir, '.git'))
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  return dir
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
}

function makeProbeSubagents(answer = PROBE_ANSWER, calls = []) {
  return {
    rootOf: (agent) => agent,
    async startActivation(spec) {
      calls.push(spec)
      return {
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: answer }] }),
        async dispose() {},
      }
    },
  }
}

function noticeOf(env) {
  return [...env.injected, ...env.followups].find(
    (message) => message?.source?.kind === 'dsh-fatfish-handoff' && message?.source?.form === 'notice',
  )
}

// 1. 裸 /handoff：运行时真实 inbox 形状下写单请求带 guardDraft / guardDraftSeq。
{
  checks.section('裸 /handoff：请求消息、提示词与 H2 guardDraftSeq')
  const dir = tempProject()
  try {
    const env = await createEnv({
      cwd: dir,
      sessionId: 'cmd-session',
      seq: 7,
      inbox: { value: RUNTIME_INBOX },
      subagents: makeProbeSubagents(),
    })
    checks.check('apply 未抛错', env.applyError === null, String(env.applyError))
    checks.equal('注册了一个命令', env.commands.map((command) => command.name), ['handoff'])

    const result = await env.runCommand('')
    checks.equal('裸命令返回 success', result?.kind, 'success')
    checks.match('回执说明尚未确认写入并给出目标文件', result?.text, /尚未确认写入[\s\S]*目标文件 \.dsh-handoff\/HANDOFF-/u)
    checks.equal('只发出 1 条 followup', env.followups.length, 1)
    checks.equal('不写 inject、不调用模型', [env.injected.length, env.activationCalls.length], [0, 0])
    checks.check('请求未在临时 cwd 写文件', fs.existsSync(path.join(dir, '.dsh-handoff')) === false)

    const message = env.followups[0]
    const text = message?.content?.[0]?.text ?? ''
    checks.equal('消息带 role=user 与稳定 id', [message?.role, typeof message?.id], ['user', 'string'])
    checks.check('提示词首行是交接单标识', text.startsWith(HANDOFF_MARKER + '\n'), text.slice(0, 60))
    checks.match('提示词包含此前未确认的写单要求', text, /把文件写到工作目录的 `\.dsh-handoff\/HANDOFF-/u)
    checks.equal('消息来源为交接哨兵通知', [message?.source?.kind, message?.source?.form, message?.source?.summary],
      ['dsh-fatfish-handoff', 'notice', '交接单请求'])
    checks.equal('guardDraft 绑定当前会话', message?.source?.guardDraft, 'cmd-session')
    checks.equal('运行时 inbox 形状下 guardDraftSeq === session.seq', message?.source?.guardDraftSeq, 7)
    checks.match('guardDraftPath 是十一节正式交接单路径', message?.source?.guardDraftPath, DRAFT_TARGET)
    checks.check('提示词里的写单路径与 guardDraftPath 一致',
      text.includes(`工作目录的 \`${message?.source?.guardDraftPath}\``))
    checks.match('提示词含一次性的结束标记', text,
      /<!-- dsh-fatfish-handoff-end:[0-9a-f]{8} -->/u)
  } finally {
    cleanup(dir)
  }
}

// 2. 负向：旧 inbox 形状 / 缺 queues / 读投影抛错 / agent.inbox 缺失，均不写 guardDraftSeq 且命令仍成功。
{
  checks.section('裸 /handoff 负向：durable inbox 不成立时不写 guardDraftSeq')
  const dir = tempProject()
  try {
    const cases = [
      ['旧顶层 inbox 形状', { inbox: { value: OLD_INBOX } }],
      ['空对象 inbox 投影', { inbox: { value: {} } }],
      ['inbox 投影 stateOf 抛错', { inbox: { throw: true } }],
      ['agent.inbox 缺失', { agentInbox: null }],
    ]
    for (const [label, options] of cases) {
      const env = await createEnv({
        cwd: dir,
        sessionId: 'cmd-session',
        seq: 7,
        subagents: makeProbeSubagents(),
        ...options,
      })
      const result = await env.runCommand('')
      const message = env.followups[0]
      checks.check(`${label}：命令仍返回 success`, result?.kind === 'success', JSON.stringify(result))
      checks.check(`${label}：仍发出写单 followup`, env.followups.length === 1 && Boolean(message))
      checks.equal(`${label}：guardDraft 仍写入`, message?.source?.guardDraft, 'cmd-session')
      checks.check(`${label}：不写 guardDraftSeq 字段`,
        message !== undefined && Object.hasOwn(message.source, 'guardDraftSeq') === false,
        JSON.stringify(message?.source))
      checks.match(`${label}：仍给出正式目标路径`, message?.source?.guardDraftPath, DRAFT_TARGET)
    }
  } finally {
    cleanup(dir)
  }
}

// 3. /handoff check：后台判定写入 injected、guardInbox 绑定运行时真实 seq。
{
  checks.section('/handoff check：后台判定、运行时 guardInbox 与无 A/B/C 泄漏')
  const dir = tempProject()
  try {
    const calls = []
    const env = await createEnv({
      cwd: dir,
      sessionId: 'check-session',
      seq: 9,
      subagents: makeProbeSubagents(PROBE_ANSWER, calls),
    })
    const result = await env.runCommand('check')
    checks.equal('命令返回 success', result?.kind, 'success')
    checks.match('回执是完整状态文本', result?.text, /上下文交接哨兵[\s\S]*判定：GREEN/u)
    checks.check('等待后台判定通知送达', await waitFor(() => noticeOf(env) !== undefined))
    checks.equal('只发起 1 次后台激活', calls.length, 1)
    const call = calls[0]
    checks.equal('激活参数：provider / delivery / parent', [call?.provider, call?.delivery, call?.parent === env.agent],
      ['fork', 'caller', true])
    checks.check('激活 prompt 使用自检提示词标识',
      typeof call?.prompt?.[0]?.text === 'string' && call.prompt[0].text.startsWith(PROBE_MARKER),
      String(call?.prompt?.[0]?.text).slice(0, 60))
    checks.equal('请求标签与会话绑定', call?.label, 'fatfish-handoff-probe:check-session')
    checks.check('激活带 AbortSignal', call?.signal instanceof AbortSignal)

    const notice = noticeOf(env)
    checks.check('判定通知已通过 inject 送达（非红色不额外唤醒）',
      env.injected.length === 1 && env.followups.length === 0, `injected=${env.injected.length} followups=${env.followups.length}`)
    checks.equal('通知来源与形态', [notice?.source?.kind, notice?.source?.form], ['dsh-fatfish-handoff', 'notice'])
    checks.equal('guardInbox.session 绑定当前会话', notice?.source?.guardInbox?.session, 'check-session')
    checks.equal('guardInbox.seq === session.seq', notice?.source?.guardInbox?.seq, 9)
    checks.check('guardInbox.id 与消息 id 一致', notice?.source?.guardInbox?.id === notice?.id)
    checks.check('source.guardReport 是可解析的机器报告',
      typeof notice?.source?.guardReport === 'string' && JSON.parse(notice.source.guardReport).verdict === 'green')
    const noticeText = notice?.content?.[0]?.text ?? ''
    checks.match('通知只呈现判定，不粘贴 A/B/C 与 JSON', noticeText, /交接哨兵 · 后台自检完成：/u)
    checks.check('通知不含自检问答或机器 JSON',
      !noticeText.includes('DSH_GUARD_JSON') && !noticeText.includes('A. 约束') && !noticeText.includes('B. 已改文件'))
  } finally {
    cleanup(dir)
  }
}

// 4. /handoff check 负向：旧 inbox 形状、读投影抛错、agent.inbox 缺失均不写 guardInbox。
{
  checks.section('/handoff check 负向：durable inbox 不成立时不写 guardInbox')
  const dir = tempProject()
  try {
    const cases = [
      ['旧顶层 inbox 形状', { inbox: { value: OLD_INBOX } }],
      ['空对象 inbox 投影', { inbox: { value: {} } }],
      ['inbox 投影 stateOf 抛错', { inbox: { throw: true } }],
      ['agent.inbox 缺失', { agentInbox: null }],
    ]
    for (const [label, options] of cases) {
      const calls = []
      const env = await createEnv({
        cwd: dir,
        sessionId: 'check-session',
        seq: 9,
        subagents: makeProbeSubagents(PROBE_ANSWER, calls),
        ...options,
      })
      const result = await env.runCommand('check')
      checks.check(`${label}：命令返回 success`, result?.kind === 'success', JSON.stringify(result))
      checks.check(`${label}：判定通知已送达`,
        await waitFor(() => noticeOf(env) !== undefined))
      const notice = noticeOf(env)
      checks.check(`${label}：不写 guardInbox 字段`,
        notice !== undefined && Object.hasOwn(notice.source, 'guardInbox') === false,
        JSON.stringify(notice?.source))
      checks.check(`${label}：通知仍是可解析的机器报告`,
        typeof notice?.source?.guardReport === 'string' && JSON.parse(notice.source.guardReport).verdict === 'green')
    }
  } finally {
    cleanup(dir)
  }
}

// 5. /handoff draft：显式命令在临时 cwd 生成 7 节草稿，不调用模型。
{
  checks.section('/handoff draft：本地 7 节草稿、文件命名与显式命令门控')
  const dir = tempProject()
  try {
    const calls = []
    const env = await createEnv({
      cwd: dir,
      sessionId: 'draft-session',
      seq: 5,
      subagents: makeProbeSubagents(PROBE_ANSWER, calls),
    })
    const events = new Map()
    env.session.eventAt = (seq) => events.get(seq)
    const userEvent = {
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: {
        id: 'owner-1',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '目标：为正式测试体系编写三个集成测试文件\n不要修改源码。\n' }],
      },
    }
    events.set(1, userEvent)
    env.fire('user/message', 1, userEvent.data)
    events.set(4, {
      type: 'command/run',
      seq: 4,
      time: Date.now(),
      data: { source: { kind: 'user' }, name: 'handoff', commandId: 'cmd-draft', args: 'draft' },
    })

    const handler = env.commands[0].handler
    const result = await handler({ agent: env.agent, rawInput: 'draft', commandId: 'cmd-draft' })
    checks.equal('draft 返回 success', result?.kind, 'success')
    checks.match('回执包含交接单已写入与完整路径', result?.text, /交接单已写入：\r?\n/u)
    checks.equal('不发起模型激活', calls.length, 0)
    checks.equal('不产生 followup / inject', [env.followups.length, env.injected.length], [0, 0])

    const outputDir = path.join(dir, '.dsh-handoff')
    const files = fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : []
    checks.equal('在 <cwd>/.dsh-handoff 下只生成一个草稿文件', files.length, 1)
    checks.match('草稿文件名是 <sessionId>-<时间戳>.md，且不是正式 HANDOFF 名称', files[0], DRAFT_FILE)
    checks.check('文件名不以 HANDOFF- 开头（Doc-1）', !String(files[0]).startsWith('HANDOFF-'))

    const filePath = path.join(outputDir, files[0] ?? '')
    const markdown = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : ''
    checks.match('草稿标题与会话信息', markdown, /^# 上下文交接单\r?\n\r?\n- 会话：`draft-session`/u)
    checks.check('草稿标记为本地当前任务卡草稿', markdown.includes('- 本地当前任务卡草稿：'))
    checks.check('草稿带出当前目标', markdown.includes('为正式测试体系编写三个集成测试文件'))
    checks.check('草稿带出用户约束', markdown.includes('不要修改源码'))

    const numbered = [...markdown.matchAll(/^## (\d+)\. (.+)$/gmu)].map((match) => ({ n: Number(match[1]), title: match[2] }))
    checks.equal('恰好 7 个编号章节且顺序为 1..7', numbered.map((row) => row.n), [1, 2, 3, 4, 5, 6, 7])
    checks.equal('章节名称是 7 节草稿格式', numbered.map((row) => row.title), [
      '目标与完成标准（可验收）',
      '当前状态',
      '关键决策与理由（含被否决方案）',
      '涉及文件清单（路径 + 改了什么 + 为什么）',
      '已知坑与失败尝试',
      '下一步',
      '约束（不能动的部分、风格、环境限制）',
    ])
    checks.check('草稿含新对话开场白及确定性提示',
      markdown.includes('## 新对话开场白') && markdown.includes('这段开场白不授予操作权限') &&
      markdown.includes('这是一次交接。请先读完整交接单，核对当前目标与限制。'))
    checks.check('草稿不伪装成十一节模型交接单',
      !markdown.includes('## 8.') && !markdown.includes('## 11.') && !markdown.includes(HANDOFF_MARKER) &&
      !markdown.includes('<!-- dsh-fatfish-handoff-end:') && !markdown.includes('ctx-guard-end:'))
    checks.check('命令回执附完整 Markdown 并指向实际文件', result?.text.includes(filePath) && result.text.endsWith(markdown))
  } finally {
    cleanup(dir)
  }
}

// 6. /handoff draft 负向：没有显式命令事件 / 非主会话时拒绝，且不落盘。
{
  checks.section('/handoff draft 负向：非显式命令或非主会话被拒绝、不写文件')
  const dir = tempProject()
  try {
    const env = await createEnv({
      cwd: dir,
      sessionId: 'draft-session',
      seq: 5,
      subagents: makeProbeSubagents(),
    })
    const events = new Map()
    env.session.eventAt = (seq) => events.get(seq)
    events.set(4, {
      type: 'command/run',
      seq: 4,
      time: Date.now(),
      data: { source: { kind: 'user' }, name: 'handoff', commandId: 'cmd-draft', args: 'draft' },
    })
    const handler = env.commands[0].handler

    const withoutId = await env.runCommand('draft')
    checks.equal('无 commandId 时返回 error', withoutId?.kind, 'error')
    checks.match('提示只接受当前主会话显式命令', withoutId?.text, /只接受当前主会话里的显式命令/u)

    const wrongId = await handler({ agent: env.agent, rawInput: 'draft', commandId: 'other-cmd' })
    checks.equal('commandId 不匹配时返回 error', wrongId?.kind, 'error')
    checks.match('commandId 不匹配同样提示显式命令门控', wrongId?.text, /只接受当前主会话里的显式命令/u)

    env.session.header.origin = 'subagent'
    const subagent = await handler({ agent: env.agent, rawInput: 'draft', commandId: 'cmd-draft' })
    checks.equal('子会话即使带匹配 commandId 也拒绝', subagent?.kind, 'error')
    checks.match('子会话提示主会话门控', subagent?.text, /只接受当前主会话里的显式命令/u)

    checks.check('拒绝路径未创建 .dsh-handoff 目录', fs.existsSync(path.join(dir, '.dsh-handoff')) === false)
    checks.equal('拒绝路径未产生 followup / 模型激活', [env.followups.length, env.activationCalls.length], [0, 0])
  } finally {
    cleanup(dir)
  }
}

// 7. 未知子命令：拒绝并列出可用形式，不产生任何写单/自检动作。
{
  checks.section('未知子命令：pin a 被拒绝且无副作用')
  const dir = tempProject()
  try {
    const calls = []
    const env = await createEnv({
      cwd: dir,
      sessionId: 'unknown-session',
      seq: 5,
      subagents: makeProbeSubagents(PROBE_ANSWER, calls),
    })
    const result = await env.runCommand('pin a')
    checks.equal('未知子命令返回 error', result?.kind, 'error')
    checks.match('回执列出未知子命令与可用形式', result?.text,
      /未知的 \/handoff 子命令：pin a\n可用：\/handoff、\/handoff draft、\/handoff check/u)
    checks.equal('不触发模型激活', calls.length, 0)
    checks.equal('不产生 followup / inject', [env.followups.length, env.injected.length], [0, 0])
    checks.check('不写任何文件', fs.existsSync(path.join(dir, '.dsh-handoff')) === false)
  } finally {
    cleanup(dir)
  }
}

checks.summary()
