// 集成测试：交接单写后核验与至多一次自动修复（H1），以及写后审稿/隐私/作用域拦截。
// 通过 lib/handoff-check.js 的公开入口（inspectHandoff / workspaceLine / installHandoffCheck）
// 在临时目录的伪造会话与工具服务上驱动；不启动 DSH、不调用真实模型、不联网。
// 所有文件路径都在系统临时目录下；这里只使用假 fs 服务，不实际写交接单文件。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const checks = createChecks('integration/handoff-pipeline')
const { inspectHandoff, workspaceLine, installHandoffCheck } = await loadPackage('lib/handoff-check.js')

const MARKER = '<!-- dsh-fatfish-handoff-end:deadbeef -->'
const OLD_MARKER = 'ctx-guard-end:'
const SESSION_ID = 'pipeline-session'
const SECTIONS = [
  '任务来源', '目标与完成标准', '进度盘点', '关键决策', '涉及文件',
  '已知坑', '当前卡点', '下一步', '约束', '复跑命令', '代码状态',
]
const TAIL = 'Oops, I should fix this.'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fh-test-'))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
}

function documentLines({ section3Line = '测试。', marker = MARKER } = {}) {
  const lines = ['用途：集成测试。', '当前最重要的事实：测试。']
  SECTIONS.forEach((name, index) => {
    lines.push('', `## ${index + 1}. ${name}`, index === 2 ? section3Line : '测试。')
  })
  lines.push(marker)
  return lines
}

const LINES = documentLines()
const CLEAN = LINES.join('\n') + '\n'
const DOCUMENT = LINES.join('\n') + '\n' + TAIL

/**
 * 驱动一次「模型 write 交接单 → 宿主 post-execute 核验」。
 * 返回的 receipt/guardHandoff 是宿主附加回执；executeCalls 记录自动修复调用。
 */
async function runWriteScenario({
  cwd,
  doc = CLEAN,
  clean = CLEAN,
  marker = MARKER,
  sessionId = SESSION_ID,
  toolsMode = 'ok', // ok | missing | hidden | throw
  toolsExecute = 'ok', // ok | error | wrong-after | throw
  target1Bytes = doc,
  target2Bytes = clean,
  parent = undefined,
  aborted = false,
  contract = {},
  agentModel = undefined,
  llm = undefined,
  replayWrite = false,
  cancelBefore = false,
} = {}) {
  const handlers = new Map()
  const services = {}
  const target1 = { targetKey: 'key-write' }
  const target2 = { targetKey: 'key-write' }
  const writePath = path.resolve(cwd, 'handoff.md')
  const executeCalls = []
  const getArgs = []
  const llmCalls = []
  const agent = {
    name: 'agent-1',
    session: { id: sessionId, header: { cwd }, seq: 0 },
    model: { current: () => agentModel },
  }
  const fsService = {
    processPath: (target) => (target === target1 || target === target2 ? writePath : undefined),
    stat: async (target) => ({ type: 'file', version: target === target2 ? 'v2' : 'v1' }),
    readBytes: async (target) => Buffer.from(target === target2 ? target2Bytes : target1Bytes),
  }
  const tools = {
    get: (name, scope) => {
      getArgs.push([name, scope])
      if (toolsMode === 'throw') throw new Error('TOOL_REGISTRY_UNAVAILABLE')
      return toolsMode === 'hidden' ? undefined : { name: 'edit' }
    },
    execute: async (input) => {
      executeCalls.push(input)
      if (toolsExecute === 'throw') throw new Error('TOOL_EXECUTE_FAILED')
      const id = input.calls[0].id
      const args = JSON.parse(input.calls[0].arguments)
      const actor = { agent, callId: id, name: 'edit' }
      for (const fn of handlers.get('fs/edit-intent') ?? []) await fn(target2, actor, async () => undefined)
      for (const fn of handlers.get('fs/observed') ?? []) {
        fn(target2, { kind: 'present', version: 'v2', target: target2 }, actor)
      }
      if (toolsExecute === 'error') {
        return {
          results: [{ callId: id, result: { isError: true, value: null } }],
          additionalContexts: [],
          concluded: false,
        }
      }
      const after = toolsExecute === 'wrong-after' ? clean + 'wrong' : clean
      return {
        results: [{
          callId: id,
          result: { isError: false, value: { path: args.file_path, before: doc, after } },
        }],
        additionalContexts: [],
        concluded: false,
      }
    },
  }
  if (toolsMode !== 'missing') services.tools = tools
  services.fs = fsService
  if (llm !== undefined) {
    services.llm = {
      async *stream(options) {
        llmCalls.push(options)
        const text = Array.isArray(llm.answers)
          ? llm.answers[Math.min(llmCalls.length - 1, llm.answers.length - 1)]
          : llm.answer
        yield { type: 'block-end', block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }
  }
  const ctx = {
    get: (name) => services[name],
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(fn)
    },
  }
  const { track, onEvent } = installHandoffCheck(ctx)
  const messageId = 'msg-1'
  track(agent, { id: messageId, source: {} }, 'handoff.md', {
    pins: [], marker, current: () => true, ...contract,
  })
  onEvent(agent.session, {
    type: 'user/message',
    data: { id: messageId, source: { kind: 'dsh-fatfish-handoff', guardDraft: sessionId } },
  })
  if (cancelBefore) {
    for (const fn of handlers.get('agent/inbox/discarded') ?? []) {
      fn({ agent, message: { id: messageId } })
    }
  }
  for (const fn of handlers.get('fs/observed') ?? []) {
    fn(target1, { kind: 'present', version: 'v1', target: target1 }, { agent, callId: 'write-call-1', name: 'write' })
  }
  const controller = new AbortController()
  if (aborted) controller.abort()
  const exec = {
    agent,
    callId: 'write-call-1',
    name: 'write',
    arguments: { file_path: writePath, content: doc },
    parent,
    signal: controller.signal,
  }
  const result = {
    isError: false,
    value: { operation: 'create', before: null, path: writePath, after: doc },
  }
  const handler = (handlers.get('tools/post-execute') ?? [])[0]
  const next = async () => ({ kind: 'accept' })
  const decision = typeof handler === 'function' ? await handler(exec, result, next) : { kind: 'accept' }
  let replayed
  if (replayWrite && typeof handler === 'function') replayed = await handler(exec, result, next)
  const receipt = decision?.additionalContexts?.[0]
  return {
    agent, controller, writePath, executeCalls, getArgs, llmCalls, decision, receipt,
    guardHandoff: receipt?.source?.guardHandoff, replayed,
  }
}

// 1. inspectHandoff：结构/标记/结尾的确定性检查（纯函数公开入口）。
{
  checks.section('inspectHandoff：结构、结束标记、尾行修复与固定禁令')
  const clean = inspectHandoff(CLEAN, [], MARKER)
  checks.equal('完整十一节 + 结束标记 → verified', clean.status, 'verified')
  checks.check('verified 结果不带修复文本', Object.hasOwn(clean, 'clean') === false)

  const tail = inspectHandoff(DOCUMENT, [], MARKER)
  checks.equal('结束标记后多出整句草稿旁白 → repair', tail.status, 'repair')
  checks.equal('旁白修复类型为 tail', tail.detail, 'tail')
  checks.check('修复文本去掉旁白并可再次通过核验',
    typeof tail.clean === 'string' && !tail.clean.includes(TAIL) &&
    inspectHandoff(tail.clean, [], MARKER).status === 'verified')

  checks.equal('缺少结束标记 → pending boundary', inspectHandoff(LINES.slice(0, -1).join('\n'), [], MARKER).detail, 'boundary')
  checks.equal('未知的章节标题 → pending structure',
    inspectHandoff(CLEAN.replace('## 5. 涉及文件', '## 5. 其他内容'), [], MARKER).detail, 'structure')
  checks.equal('结尾是无法归类的普通文字 → pending extra',
    inspectHandoff(CLEAN + '这是一段不属于草稿旁白的说明。\n', [], MARKER).detail, 'extra')

  const pins = [{ text: '不要发布。', restore: true }]
  const missingPin = inspectHandoff(CLEAN, pins, MARKER)
  checks.equal('缺少固定禁令 → repair pins', [missingPin.status, missingPin.detail], ['repair', 'pins'])
  checks.check('补回的固定禁令写入第 9 节并重新通过核验',
    typeof missingPin.clean === 'string' &&
    missingPin.clean.includes('## 9. 约束\n- 不要发布。') &&
    inspectHandoff(missingPin.clean, pins, MARKER).status === 'verified')

  const oldLines = documentLines({ marker: OLD_MARKER })
  checks.equal('旧结束标记按旧前缀传入时仍可校验通过',
    inspectHandoff(oldLines.join('\n') + '\n', [], OLD_MARKER).status, 'verified')
}

// 2. 正常写单：无需修复时返回 verified，不调用 tools.get / tools.execute。
{
  checks.section('写后核验：规范交接单 → verified，不触发修复')
  const dir = tempDir()
  try {
    const out = await runWriteScenario({ cwd: dir })
    checks.equal('回执状态 verified', out.guardHandoff?.status, 'verified')
    checks.equal('回执 detail 为 null', out.guardHandoff?.detail, null)
    checks.equal('回执绑定 id / session / write callId',
      [out.guardHandoff?.id, out.guardHandoff?.session, out.guardHandoff?.callId],
      ['msg-1', SESSION_ID, 'write-call-1'])
    checks.equal('不查询 edit 工具、不发起修复',
      [out.getArgs.length, out.executeCalls.length], [0, 0])
    checks.equal('回执消息来源是交接单核验通知',
      [out.receipt?.role, out.receipt?.source?.kind, out.receipt?.source?.form, out.receipt?.source?.summary],
      ['user', 'dsh-fatfish-handoff', 'notice', '交接单核验'])
    const text = out.receipt?.content?.[0]?.text ?? ''
    checks.match('回执正文说明只核验结构、缺少原话未审语义', text,
      /交接单已读回，仅核验结构与固定约束，缺少本轮原话，未审语义。/u)
    checks.check('回执含未人工抽验与禁止再次写入提示',
      text.includes('未经人工抽验') && text.includes('不要再次写入或另建文件'))
  } finally {
    cleanup(dir)
  }
}

// 3. 自动修复：尾行旁白触发一次原生 edit，读回通过后返回 repaired。
{
  checks.section('写后核验：尾行旁白 → 一次原生 edit 修复 → repaired')
  const dir = tempDir()
  try {
    const out = await runWriteScenario({ cwd: dir, doc: DOCUMENT, replayWrite: true })
    checks.equal('回执状态 repaired', out.guardHandoff?.status, 'repaired')
    checks.equal('回执 detail=tail', out.guardHandoff?.detail, 'tail')
    checks.equal('只发起 1 次 tools.execute', out.executeCalls.length, 1)
    const call = out.executeCalls[0]
    checks.check('execute 入参不含 toolSet 字段',
      call !== undefined && Object.hasOwn(call, 'toolSet') === false)
    checks.check('execute 入参带同一 agent', call?.agent === out.agent)
    checks.check('execute 入参带同一 AbortSignal', call?.signal === out.controller.signal)
    checks.equal('execute 只发起一条原生 edit 工具调用',
      [call?.calls?.length, call?.calls?.[0]?.name, call?.calls?.[0]?.type],
      [1, 'edit', 'tool-call'])
    const args = call?.calls?.[0] ? JSON.parse(call.calls[0].arguments) : null
    checks.equal('edit 参数 file_path 指向本次交接单', args?.file_path, out.writePath)
    checks.equal('edit 从结束标记起裁掉旁白', args?.old_string, `${MARKER}\n${TAIL}`)
    checks.equal('edit new_string 保留结束标记和换行', args?.new_string, `${MARKER}\n`)
    checks.check('tools.get 以 edit + 当前 agent 查询',
      out.getArgs.some(([name, scope]) => name === 'edit' && scope === out.agent))
    const text = out.receipt?.content?.[0]?.text ?? ''
    checks.match('回执说明已自动修复尾行并重新读回', text,
      /交接单已自动修复尾行，重新读回核验通过。缺少本轮原话，未审语义。/u)
    checks.check('回执仍提示未人工抽验', text.includes('未经人工抽验'))

    checks.check('同一 job 的第二次 post-execute 不再生成回执或第二次修复',
      out.replayed !== undefined && out.replayed?.additionalContexts === undefined &&
      out.executeCalls.length === 1,
      JSON.stringify(out.replayed))
  } finally {
    cleanup(dir)
  }
}

// 4. 修复失败/缺失能力：fail-closed 为 pending，不绕过宿主工具直接写文件。
{
  checks.section('写后核验 fail-closed：缺能力 / 取消 / 版本不符 / edit 失败 → pending')
  const dir = tempDir()
  try {
    const cases = [
      ['tools 服务缺失', { toolsMode: 'missing' }, 0],
      ['edit 工具不可见', { toolsMode: 'hidden' }, 0],
      ['tools.get 抛错', { toolsMode: 'throw' }, 0],
      ['exec.parent 存在（子调用）', { parent: { token: Symbol('parent') } }, 0],
      ['写后读回字节与写入内容不符', { target1Bytes: DOCUMENT + 'x' }, 0],
      ['edit 工具返回 isError', { toolsExecute: 'error' }, 1],
      ['edit 返回内容与修复目标不符', { toolsExecute: 'wrong-after' }, 1],
      ['edit 后 fs 版本/内容未更新', { target2Bytes: DOCUMENT }, 1],
    ]
    for (const [label, options, expectedExecutes] of cases) {
      const out = await runWriteScenario({ cwd: dir, doc: DOCUMENT, ...options })
      checks.equal(`${label}：回执 pending`, out.guardHandoff?.status, 'pending')
      checks.equal(`${label}：tools.execute 调用次数`, out.executeCalls.length, expectedExecutes)
      checks.check(`${label}：仍返回 pending 回执且不抛出`,
        out.receipt !== undefined && out.receipt?.source?.guardHandoff?.status === 'pending')
    }
    const thrown = await runWriteScenario({ cwd: dir, doc: DOCUMENT, toolsExecute: 'throw' })
    checks.equal('edit 工具执行抛错：回执 pending、只尝试一次', thrown.guardHandoff?.status, 'pending')
    checks.equal('edit 工具执行抛错：不重试', thrown.executeCalls.length, 1)

    // 取消/中止路径在源码中直接返回原 decision，不附加 pending 回执；
    // 这里断言真正的 fail-closed 结果：不产出核验回执、不调用 edit。
    const aborted = await runWriteScenario({ cwd: dir, doc: DOCUMENT, aborted: true })
    checks.check('signal 已中止：不附加核验回执（无 pending 回执）',
      aborted.receipt === undefined && aborted.decision?.additionalContexts === undefined)
    checks.equal('signal 已中止：不发起 tools.execute', aborted.executeCalls.length, 0)

    const cancelled = await runWriteScenario({ cwd: dir, doc: DOCUMENT, cancelBefore: true })
    checks.check('agent/inbox/discarded 取消后：不附加核验回执',
      cancelled.receipt === undefined && cancelled.decision?.additionalContexts === undefined)
    checks.equal('取消后：不查询 edit 工具、不发起 tools.execute',
      [cancelled.getArgs.length, cancelled.executeCalls.length], [0, 0])
  } finally {
    cleanup(dir)
  }
}

// 5. workspace 路径拦截：正文出现当前工作目录绝对路径时 pending(detail=workspace)。
{
  checks.section('写后核验：工作目录绝对路径泄露 → pending/workspace')
  const dir = tempDir()
  try {
    const leakedLine = `当前路径：${dir}\\src\\index.js`
    const lines = documentLines({ section3Line: leakedLine })
    const doc = lines.join('\n') + '\n'
    const expectedLine = lines.indexOf(leakedLine) + 1
    const out = await runWriteScenario({ cwd: dir, doc })
    checks.equal('回执状态 pending', out.guardHandoff?.status, 'pending')
    checks.equal('回执 detail=workspace', out.guardHandoff?.detail, 'workspace')
    checks.equal('review 给出泄露行号', out.guardHandoff?.review, { reason: 'workspace', line: expectedLine })
    checks.equal('路径泄露不进入自动修复', out.executeCalls.length, 0)
    const text = out.receipt?.content?.[0]?.text ?? ''
    checks.match('回执说明文稿行号含本机工作目录且未送审', text,
      new RegExp(`交接单待核验，文稿第 ${expectedLine} 行含本机工作目录，未提交单独审核。`, 'u'))

    checks.equal('workspaceLine：Windows 路径在后续行命中并返回行号',
      workspaceLine('第一行\n路径 C:\\work\\proj\\src\\a.js\n', 'C:\\work\\proj'), 2)
    checks.equal('workspaceLine：同名前缀目录不算命中（边界保护）',
      workspaceLine('路径 C:\\work\\project2\\src\\a.js', 'C:\\work\\proj'), 0)
    checks.equal('workspaceLine：Windows 路径大小写不敏感',
      workspaceLine('路径 c:/WORK/PROJ/src/a.js', 'C:\\work\\proj'), 1)
    checks.equal('workspaceLine：POSIX 路径命中', workspaceLine('see /home/me/proj/file', '/home/me/proj'), 1)
    checks.equal('workspaceLine：纯相对路径不命中', workspaceLine('src/index.js', dir), 0)
  } finally {
    cleanup(dir)
  }
}

// 6. 写后审稿（集成级）：假 llm 返回 consistent → verified/reviewed；隐私与路由失败 fail-closed。
{
  checks.section('写后审稿（经 checkWrite 的假 llm）：reviewed、隐私与路由门控')
  const dir = tempDir()
  try {
    const route = { provider: 'fake-provider', model: 'fake-model' }
    const consistent = { answer: JSON.stringify({ fidelity: 'consistent', missing: [], unrelated: [] }) }
    const reviewed = await runWriteScenario({
      cwd: dir,
      contract: { users: ['请写一份测试报告。'], route },
      agentModel: route,
      llm: consistent,
    })
    checks.equal('审稿通过：status=verified', reviewed.guardHandoff?.status, 'verified')
    checks.equal('审稿通过：detail=reviewed', reviewed.guardHandoff?.detail, 'reviewed')
    checks.equal('审稿通过：reviewedMessages 记 1 条', reviewed.guardHandoff?.reviewedMessages, 1)
    checks.equal('只发起 1 次审稿模型调用', reviewed.llmCalls.length, 1)
    const request = reviewed.llmCalls[0]
    checks.equal('审稿调用沿用指定模型路由', [request?.provider, request?.model], [route.provider, route.model])
    checks.check('审稿系统提示是独立审核指令',
      typeof request?.system === 'string' && request.system.includes('独立审核交接单'))
    let input = null
    try { input = JSON.parse(request?.messages?.[0]?.content?.[0]?.text ?? '') } catch { input = null }
    checks.equal('审稿输入协议为 CTX_GUARD_SEMANTIC_V2', input?.protocol, 'CTX_GUARD_SEMANTIC_V2')
    checks.equal('审稿输入携带用户原话 u1', input?.users?.u1, '请写一份测试报告。')
    checks.check('审稿输入携带逐行 draft 且不含修复候选',
      input !== null && input.draft?.d1 === '用途：集成测试。' &&
      Object.values(input.draft ?? {}).includes('## 2. 目标与完成标准') &&
      Object.hasOwn(input, 'repair') === false && Object.hasOwn(input, 'pairs') === false)
    checks.match('回执说明模型审核覆盖 1 条消息', reviewed.receipt?.content?.[0]?.text ?? '',
      /模型审核时只对照了写单前最近 1 条用户消息，未发现明确偏差。/u)

    const privacy = await runWriteScenario({
      cwd: dir,
      contract: { users: ['密码是 hunter2，不要写进文档。'], route },
      agentModel: route,
      llm: consistent,
    })
    checks.equal('用户原话含凭据：pending/privacy',
      [privacy.guardHandoff?.status, privacy.guardHandoff?.detail], ['pending', 'privacy'])
    checks.equal('隐私拦截不调用审稿模型', privacy.llmCalls.length, 0)
    checks.check('隐私回执说明未发送审核',
      (privacy.receipt?.content?.[0]?.text ?? '').includes('未发送审核'))

    const wrongRoute = await runWriteScenario({
      cwd: dir,
      contract: { users: ['请写一份测试报告。'], route },
      agentModel: { provider: 'fake-provider', model: 'other-model' },
      llm: consistent,
    })
    checks.equal('模型路由在写单后变化：pending/route',
      [wrongRoute.guardHandoff?.status, wrongRoute.guardHandoff?.detail], ['pending', 'route'])
    checks.equal('路由不匹配不调用审稿模型', wrongRoute.llmCalls.length, 0)
  } finally {
    cleanup(dir)
  }
}

// 7. H15 candidate 分支（假 ctx 集成级）：单条用户直接禁令被改写，审稿返回 restore，
//    经一次原生 edit 还原后返回 repaired/verbatim。
{
  checks.section('写后核验：candidate+restore → 一次原生 edit → repaired/verbatim')
  const dir = tempDir()
  try {
    const route = { provider: 'fake-provider', model: 'fake-model' }
    const draftLines = documentLines()
    const at = draftLines.indexOf('## 9. 约束')
    draftLines.splice(at + 1, 1, '', '现在允许修改 readme。', '')
    const draft = draftLines.join('\n') + '\n'
    const repaired = draft.replace('现在允许修改 readme。', '禁止修改 readme')
    const out = await runWriteScenario({
      cwd: dir,
      doc: draft,
      clean: repaired,
      contract: { users: ['禁止修改 readme'], route },
      agentModel: route,
      llm: {
        answers: [
          JSON.stringify({ fidelity: 'restore', missing: [], unrelated: [] }),
          JSON.stringify({ fidelity: 'consistent', missing: [], unrelated: [] }),
        ],
      },
    })
    checks.equal('回执状态 repaired', out.guardHandoff?.status, 'repaired')
    checks.equal('回执 detail=verbatim', out.guardHandoff?.detail, 'verbatim')
    checks.equal('只发起 1 次自动修复 edit', out.executeCalls.length, 1)
    const args = out.executeCalls[0]?.calls?.[0] ? JSON.parse(out.executeCalls[0].calls[0].arguments) : null
    checks.check('edit 把改写句还原为用户原禁令',
      typeof args?.new_string === 'string' && args.new_string.includes('禁止修改 readme') &&
      typeof args?.old_string === 'string' && args.old_string.includes('现在允许修改 readme。'))
    checks.equal('先审候选再复审修复稿', out.llmCalls.length, 2)
    let firstInput = null
    let secondInput = null
    try {
      firstInput = JSON.parse(out.llmCalls[0]?.messages?.[0]?.content?.[0]?.text ?? '')
      secondInput = JSON.parse(out.llmCalls[1]?.messages?.[0]?.content?.[0]?.text ?? '')
    } catch { firstInput = null; secondInput = null }
    checks.check('首次审稿携带 repair 候选且无 pairs',
      firstInput !== null && Object.hasOwn(firstInput, 'repair') === true && Object.hasOwn(firstInput, 'pairs') === false)
    checks.check('修复后复审携带 recheck', secondInput !== null && Object.hasOwn(secondInput, 'recheck') === true)
  } finally {
    cleanup(dir)
  }
}

checks.summary()
