import { join, resolve } from 'node:path'
import { createChecks } from '../lib/harness.mjs'
import { loadPackage, readPackageSource } from '../lib/target.mjs'
import { stripComments } from '../lib/source.mjs'

const core = await loadPackage('lib/core.js')
const checks = createChecks('unit/core')

const T = 1700000000000
const CWD = resolve('dsh-fh-unit-virtual-workspace')
const emptyProbe = {
  status: 'none',
  forCompactionSeq: null,
  promptSeq: null,
  promptAt: null,
  answerSeq: null,
  answerAt: null,
  answeredForCompactionSeq: null,
  requestedBy: null,
  answerText: '',
}

function base(patch = {}) {
  return { ...core.initialGuardState({ id: 's1', cwd: CWD }, 0), updatedAt: T, ...patch }
}

function reportFrom(fields = {}, seq = 7, forCompactionSeq = null) {
  const text = 'DSH_GUARD_JSON: ' + JSON.stringify({
    verdict: 'green',
    objective: '测试目标',
    nextStep: '运行 node --check dsh-fatfish-handoff/index.js',
    verify: ['node --check dsh-fatfish-handoff/index.js'],
    ...fields,
  })
  return core.parseReport(text, T, seq, forCompactionSeq)
}

const fileAt = (name) => ({ path: name, abs: join(CWD, name), writes: 1, added: 1, removed: 0, lastAt: T })

checks.section('常量与初始状态')
checks.equal('STATE_VERSION 固定为 20', core.STATE_VERSION, 20)
checks.equal('历史 wire 名保持不变', [core.PROBE_SOURCE, core.RECOVERY_SOURCE, core.PROBE_MARKER, core.REPORT_FIELD], [
  'dsh-fatfish-handoff',
  'dsh-fatfish-handoff-recovery',
  '[[DSH-CONTEXT-GUARD:PROBE:',
  'guardReport',
])

const initial = core.initialGuardState({ id: 's1', cwd: CWD }, 3)
checks.equal('initialGuardState 返回完整默认状态', initial, {
  v: 20,
  sessionId: 's1',
  inheritedEventCount: 3,
  auditRevision: 0,
  reviewSeq: null,
  cwd: CWD,
  compactions: 0,
  seenCompactions: [],
  lastCompaction: null,
  lastSummary: null,
  firstAudit: null,
  probe: emptyProbe,
  report: null,
  files: [],
  pendingWrites: [],
  handoff: null,
  openTurn: null,
  pendingCommands: [],
  request: null,
  updatedAt: 0,
})
checks.equal('缺省 header 的初始状态', (() => {
  const value = core.initialGuardState()
  return [value.sessionId, value.cwd, value.inheritedEventCount, value.v]
})(), ['', '', 0, 20])

const parsedState = { v: 20 }
checks.check('stateSchema 接受 v20', core.stateSchema.parse(parsedState) === parsedState)
checks.check('stateSchema 拒绝旧版本', (() => {
  try { core.stateSchema.parse({ v: 19 }); return false } catch { return true }
})())
checks.check('stateSchema 拒绝非对象', (() => {
  try { core.stateSchema.parse(null); return false } catch { return true }
})())
checks.check('viewSchema 接受 v20 视图', core.viewSchema.parse({ v: 20 }) !== null)
checks.check('viewSchema 拒绝旧版本视图', (() => {
  try { core.viewSchema.parse({ v: 19 }); return false } catch { return true }
})())

checks.section('H9 继承事件前缀')
const inheriting = core.initialGuardState({ id: 's1', cwd: CWD }, 7)
const inheritedTurn = { type: 'turn/start', seq: 3, time: T, data: { turn: 1 } }
checks.check('seq 小于 inheritedEventCount 的 turn/start 不折叠（引用不变）', core.applyGuardEvent(inheriting, inheritedTurn) === inheriting)
const liveTurn = core.applyGuardEvent(inheriting, { type: 'turn/start', seq: 9, time: T + 1, data: { turn: 1 } })
checks.equal('seq 达到 inheritedEventCount 后正常折叠', liveTurn.openTurn, { id: 1, seq: 9 })
checks.equal('继承计数保留在状态中', inheriting.inheritedEventCount, 7)

const indexSource = stripComments(readPackageSource('index.js'))
const fallbacks = indexSource.match(/initialGuardState\(session\.header(?:,\s*session\.inheritedEventCount \?\? 0)?\)/g) ?? []
checks.equal('readState 兜底初始化的调用数为 2', fallbacks.length, 2)
checks.check('readState 兜底调用都传 inheritedEventCount（H9）', fallbacks.length === 2 && fallbacks.every((call) => call.includes('inheritedEventCount')))

checks.section('applyGuardEvent：turn 与 compaction')
let state = base()
state = core.applyGuardEvent(state, { type: 'turn/start', seq: 1, time: T, data: { turn: 2 } })
checks.equal('turn/start 打开回合', state.openTurn, { id: 2, seq: 1 })
checks.equal('turn/start 缺少合法 turn 时清空 openTurn', core.applyGuardEvent(state, { type: 'turn/start', seq: 2, time: T + 1, data: {} }).openTurn, null)

let compacted = base()
compacted = core.applyGuardEvent(compacted, {
  type: 'compaction/summary', seq: 3, time: T,
  data: { compactionId: 'c1', shadowedTokenCount: 1234, shadowedSeqs: [1, 2], provider: 'prov', model: 'mod' },
})
checks.equal('compaction/summary 记录 lastSummary', compacted.lastSummary, {
  compactionId: 'c1', shadowedTokens: 1234, shadowedCount: 2, provider: 'prov', model: 'mod', seq: 3, at: T,
})
compacted = core.applyGuardEvent(compacted, { type: 'compaction/end', seq: 4, time: T + 1, data: { compactionId: 'c1' } })
checks.equal('成功 compaction/end 使 compactions 加一', compacted.compactions, 1)
checks.equal('seenCompactions 记录成功压缩 id', compacted.seenCompactions, ['c1'])
checks.equal('lastCompaction 字段完整', compacted.lastCompaction, {
  seq: 4, time: T + 1, compactionId: 'c1', shadowedTokens: 1234, shadowedCount: 2,
  provider: 'prov', model: 'mod', sourceCommandId: null, failed: false, error: null,
})
checks.equal('compaction/end 清空 lastSummary', compacted.lastSummary, null)
checks.equal('compaction/end 设置 probe 为 due 并绑定压缩 seq', [compacted.probe.status, compacted.probe.forCompactionSeq], ['due', 4])
const replay = core.applyGuardEvent(compacted, { type: 'compaction/end', seq: 5, time: T + 2, data: { compactionId: 'c1' } })
checks.check('同 compactionId 的重放事件不改变状态（引用不变）', replay === compacted)

let summaryOnly = base()
summaryOnly = core.applyGuardEvent(summaryOnly, { type: 'compaction/summary', seq: 1, time: T, data: { compactionId: 'c9' } })
summaryOnly = core.applyGuardEvent(summaryOnly, { type: 'compaction/end', seq: 2, time: T + 1, data: {} })
checks.equal('compaction/end 未带 id 时沿用上一条 summary 的 id', summaryOnly.lastCompaction.compactionId, 'c9')

const failed = core.applyGuardEvent(base(), {
  type: 'compaction/end', seq: 6, time: T, data: { compactionId: 'c2', error: { message: 'boom' } },
})
checks.equal('失败压缩不增加 compactions', failed.compactions, 0)
checks.equal('失败压缩记录 failed 与摘要错误', [failed.lastCompaction.failed, failed.lastCompaction.error], [true, 'boom'])
checks.equal('失败压缩不触发 due 自检', failed.probe.status, 'none')

checks.section('applyGuardEvent：user/message 与自检')
const liveReport = reportFrom({}, 5, 4)
const answeredProbe = { ...emptyProbe, status: 'answered', answerSeq: 5, answeredForCompactionSeq: 4, answerText: 'model' }
const withReport = () => base({
  report: liveReport,
  auditRevision: 2,
  lastCompaction: { seq: 4 },
  probe: answeredProbe,
})

let expired = core.applyGuardEvent(withReport(), {
  type: 'user/message', seq: 6, time: T + 1,
  data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换一个任务' }] },
})
checks.equal('非继续类用户消息递增 auditRevision', expired.auditRevision, 3)
checks.equal('非继续类用户消息使旧报告过期', expired.report, null)
checks.equal('旧报告的 probe 记录被清空', expired.probe, emptyProbe)

const continued = withReport()
const continuedFold = core.applyGuardEvent(continued, {
  type: 'user/message', seq: 6, time: T + 1,
  data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] },
})
checks.check('“继续”不使非 inbox 报告过期', continuedFold.report === liveReport)
checks.equal('“继续”不递增 auditRevision', continuedFold.auditRevision, 2)

const principal = core.applyGuardEvent(withReport(), {
  type: 'user/message', seq: 6, time: T + 1,
  data: { source: { kind: 'user', principal: 'peer' }, content: [{ type: 'text', text: '继续' }] },
})
checks.equal('带 principal 的来源在“继续”时也使其过期', principal.report, null)
checks.equal('带 principal 的来源递增 auditRevision', principal.auditRevision, 3)

const queued = core.applyGuardEvent(base({ auditRevision: 2 }), {
  type: 'user/message', seq: 7, time: T,
  data: { id: 'm1', source: { kind: core.PROBE_SOURCE }, content: [{ type: 'text', text: core.PROBE_MARKER + 'manual]] 提示' }] },
})
checks.equal('PROBE_MARKER 消息进入 queued', [queued.probe.status, queued.probe.promptSeq, queued.probe.requestedBy, queued.probe.revision], ['queued', 7, 'manual', 2])
const advisoryState = base()
checks.check('不含 PROBE_MARKER 的插件消息不改变状态', core.applyGuardEvent(advisoryState, {
  type: 'user/message', seq: 7, time: T,
  data: { source: { kind: core.PROBE_SOURCE }, content: [{ type: 'text', text: '仅提示' }] },
}) === advisoryState)

const interrupted = core.applyGuardEvent(queued, {
  type: 'user/message', seq: 8, time: T + 1,
  data: { source: { kind: 'user' }, content: [{ type: 'text', text: '先做别的' }] },
})
checks.equal('queued 自检被新的非继续用户消息中断为 skipped', interrupted.probe.status, 'skipped')

function queuedProbe(requestedBy) {
  return base({
    probe: {
      ...emptyProbe,
      status: 'queued', promptSeq: 7, promptAt: T, requestedBy,
      revision: 0, questionId: null, firstBound: null, forCompactionSeq: null,
    },
  })
}
const fullAnswer = 'A. 约束：无\nDSH_GUARD_JSON: {"verdict":"green","objective":"自检","nextStep":"运行 node --check","verify":["node --check x"]}'
let answered = core.applyGuardEvent(queuedProbe('auto'), {
  type: 'assistant/message', seq: 8, time: T + 1,
  data: { message: { content: [{ type: 'text', text: fullAnswer }] } },
})
checks.equal('assistant/message 累积 answerText', answered.probe.answerText, '\n' + fullAnswer)
answered = core.applyGuardEvent(answered, { type: 'turn/end', seq: 9, time: T + 2, data: { error: null } })
checks.equal('turn/end 解析自动自检报告', [answered.probe.status, answered.report?.verdict, answered.report?.nextStep, answered.report?.assessment?.level], ['answered', 'green', '运行 node --check', 'green'])
checks.equal('turn/end 后清空 answerText', answered.probe.answerText, '')

const bareReport = '{"verdict":"green","nextStep":"运行 node --check","verify":["node --check x"]}'
let manualAnswer = core.applyGuardEvent(queuedProbe('manual'), {
  type: 'assistant/message', seq: 8, time: T + 1,
  data: { message: { content: [{ type: 'text', text: bareReport }] } },
})
manualAnswer = core.applyGuardEvent(manualAnswer, { type: 'turn/end', seq: 9, time: T + 2, data: { error: null } })
checks.equal('手动自检接受裸 JSON（parseReport 路径）', manualAnswer.report?.verdict, 'green')

let autoBare = core.applyGuardEvent(queuedProbe('auto'), {
  type: 'assistant/message', seq: 8, time: T + 1,
  data: { message: { content: [{ type: 'text', text: bareReport }] } },
})
autoBare = core.applyGuardEvent(autoBare, { type: 'turn/end', seq: 9, time: T + 2, data: { error: null } })
checks.equal('自动自检拒绝裸 JSON（parseCompleteReport 路径）', autoBare.report, null)
checks.equal('自动自检拒绝裸 JSON 后仍标记 answered', autoBare.probe.status, 'answered')

checks.section('applyGuardEvent：命令与 inbox 通知')
let commandState = core.applyGuardEvent(base(), {
  type: 'command/run', seq: 1, time: T, data: { name: 'handoff', commandId: 'c1', args: 'pin a' },
})
commandState = core.applyGuardEvent(commandState, {
  type: 'command/run', seq: 2, time: T, data: { name: 'other', commandId: 'c2', args: 'x' },
})
checks.equal('只记录 /handoff 命令的 pendingCommands', commandState.pendingCommands, [{ commandId: 'c1', args: 'pin a', seq: 1 }])
commandState = core.applyGuardEvent(commandState, { type: 'command/done', seq: 3, time: T, data: { commandId: 'c1', kind: 'success' } })
checks.equal('command/done 移除待处理命令', commandState.pendingCommands, [])
checks.check('已移除的 pin 子命令不产生 pins/userVerdict 字段', !('pins' in commandState) && !('userVerdict' in commandState))

const noticeReport = '{"verdict":"green","objective":"自检","nextStep":"运行校验","verify":["node --check x"]}'
const lastCompaction = { seq: 5, compactionId: 'c1', failed: false }
const noticeSource = {
  kind: core.PROBE_SOURCE,
  form: 'notice',
  [core.REPORT_FIELD]: noticeReport,
  guardCompactionSeq: 5,
  guardCompactionId: 'c1',
  guardInbox: { session: 's1', seq: 9, id: 'row1' },
}
const noticeBase = () => base({
  lastCompaction,
  probe: { ...emptyProbe, status: 'due', forCompactionSeq: 5 },
})
const spliced = core.applyGuardEvent(noticeBase(), {
  type: 'agent/inbox/spliced', seq: 9, time: T + 3,
  data: { target: 'next-step', inserted: [{ id: 'row1', role: 'user', source: noticeSource }] },
})
checks.equal('inbox spliced 的合法通知折叠为报告并标 answered', [
  spliced.report?.verdict, spliced.report?.inbox, spliced.probe.status, spliced.probe.answerSeq,
], ['green', true, 'answered', 9])
checks.equal('首次审计记录绑定该压缩与报告', spliced.firstAudit, { compactionSeq: 5, compactionId: 'c1', seq: 9, files: 0, project: null })

const staleReviewBase = noticeBase()
staleReviewBase.reviewSeq = 8
const staleNotice = core.applyGuardEvent(staleReviewBase, {
  type: 'agent/inbox/spliced', seq: 9, time: T + 3,
  data: { target: 'next-step', inserted: [{ id: 'row1', role: 'user', source: { ...noticeSource, guardReviewSeq: 7 } }] },
})
checks.check('非当前 review 的通知被忽略（引用不变）', staleNotice === staleReviewBase)
const plain = base()
checks.check('无效事件返回原状态', core.applyGuardEvent(plain, null) === plain)
checks.check('未知事件类型返回原状态', core.applyGuardEvent(plain, { type: 'mystery', seq: 2, time: T }) === plain)

checks.section('parseHandoffCommand')
checks.equal('空输入表示写交接单', core.parseHandoffCommand(''), { verb: 'handoff', text: '' })
checks.equal('空白输入表示写交接单', core.parseHandoffCommand('   '), { verb: 'handoff', text: '' })
checks.equal('draft 子命令', core.parseHandoffCommand('draft'), { verb: 'handoff', text: 'draft' })
checks.equal('draft 大小写不敏感且忽略尾随内容', core.parseHandoffCommand('Draft 其他参数'), { verb: 'handoff', text: 'draft' })
checks.equal('check 子命令保留文本', core.parseHandoffCommand('check 核对约束'), { verb: 'check', text: '核对约束' })
checks.equal('check 子命令无文本', core.parseHandoffCommand('check'), { verb: 'check', text: '' })
checks.equal('大小写与多余空白归一化', core.parseHandoffCommand('  Check    核对  '), { verb: 'check', text: '核对' })
for (const old of ['pin a', 'unpin 1', 'verdict red x', 'reset', 'show']) {
  checks.equal(`旧子命令 ${old} 返回 unknown`, core.parseHandoffCommand(old), { verb: 'unknown', text: old })
}

checks.section('parseCompleteReport 与 parseReport')
const json = '{"verdict":"green","objective":"冒烟","nextStep":"运行 node --check","verify":["node --check x"]}'
const withMarker = core.parseCompleteReport(`DSH_GUARD_JSON: ${json}`, T, 2, 1)
checks.equal('DSH_GUARD_JSON: 标记可解析', [withMarker?.verdict, withMarker?.nextStep, withMarker?.at, withMarker?.seq, withMarker?.forCompactionSeq], ['green', '运行 node --check', T, 2, 1])
checks.equal('整段 json 围栏可解析', core.parseCompleteReport('```json\n' + json + '\n```', T, 2, 1)?.nextStep, '运行 node --check')
checks.equal('标记后的围栏可解析', core.parseCompleteReport('DSH_GUARD_JSON: ```json\n' + json + '\n```', T, 2, 1)?.verdict, 'green')
checks.equal('裸 JSON 被拒绝（H8）', core.parseCompleteReport(json, T, 2, 1), null)
checks.equal('JSON 外包散文被拒绝', core.parseCompleteReport('前言\n' + json + '\n后记', T, 2, 1), null)
checks.equal('出现两次标记被拒绝', core.parseCompleteReport(`DSH_GUARD_JSON: ${json}\nDSH_GUARD_JSON: ${json}`, T, 2, 1), null)
checks.equal('verify 为空被拒绝', core.parseCompleteReport('DSH_GUARD_JSON: {"verdict":"green","nextStep":"x","verify":[]}', T, 2, 1), null)
checks.equal('nextStep 空白被拒绝', core.parseCompleteReport('DSH_GUARD_JSON: {"verdict":"green","nextStep":"  ","verify":["x"]}', T, 2, 1), null)
checks.equal('围栏未闭合被拒绝', core.parseCompleteReport('```json\n' + json, T, 2, 1), null)
checks.equal('超过 64KiB 被拒绝', core.parseCompleteReport('DSH_GUARD_JSON: ' + json + ' '.repeat(66000), T, 2, 1), null)
checks.equal('非字符串被拒绝', core.parseCompleteReport(null, T, 2, 1), null)

checks.equal('parseReport 手动路径接受裸 JSON', core.parseReport(json, T, 3, null)?.nextStep, '运行 node --check')
checks.equal('parseReport 从散文与围栏中提取', core.parseReport('A/B/C 说明\n```json\n' + json + '\n```\n结束', T, 3, null)?.verdict, 'green')
checks.equal('parseReport 无 JSON 返回 null', core.parseReport('没有机器可读报告', T, 3, null), null)
checks.equal('parseReport 无效 verdict 返回 null', core.parseReport('{"verdict":"blue","nextStep":"x"}', T, 3, null), null)
const alias = core.parseReport('{"verdict":"🟢","nextStep":"运行","verify":"npm test"}', T, 3, null)
checks.equal('verdict 别名与字符串 verify 归一化', [alias?.verdict, alias?.verify], ['green', ['npm test']])
const normalized = core.parseReport(`DSH_GUARD_JSON: ${JSON.stringify({
  verdict: 'yellow', constraints: ['不要修改 readme', { text: '只修改 a.js', source: 'm2', certain: false }],
  files: ['a.js', { path: 'b.js', change: '改', reason: '原因', certain: false }],
})}`, T, 3, null)
checks.equal('constraints/files 被归一化为对象', [normalized?.constraints.length, normalized?.constraints[1]?.text, normalized?.constraints[1]?.certain, normalized?.files[0]?.path, normalized?.files[1]?.certain], [2, '只修改 a.js', false, 'a.js', false])

checks.section('buildProbePrompt 与 buildHandoffInstruction')
const autoPrompt = core.buildProbePrompt('auto')
const manualPrompt = core.buildProbePrompt('manual')
checks.match('自动提示还原样含 PROBE_MARKER 与 reason', autoPrompt, /^\[\[DSH-CONTEXT-GUARD:PROBE:auto\]\]/)
checks.match('手动提示还原样含 PROBE_MARKER 与 reason', manualPrompt, /^\[\[DSH-CONTEXT-GUARD:PROBE:manual\]\]/)
checks.check('两种提示分别说明触发原因', autoPrompt.includes('本会话刚刚完成一次上下文压缩') && manualPrompt.includes('用户现在手动触发一次上下文自检'))
for (const prompt of [autoPrompt, manualPrompt]) {
  checks.check('提示包含 DSH_GUARD_JSON: 标记要求', prompt.includes('DSH_GUARD_JSON:'))
  checks.check('提示包含 A/B/C 三段要求', prompt.includes('A. 不可动约束') && prompt.includes('B. 已改文件') && prompt.includes('C. 下一步'))
}

const instructionState = base({
  files: [fileAt('index.js')],
})
const risky = reportFrom({
  constraints: [
    { text: '不要修改 readme', source: 'p3', certain: true },
    { text: '只修改 a.js', source: 'm1', certain: true },
  ],
  verify: ['npm test'],
}, 7, null)
risky.assessment = core.assessReport(instructionState, risky, null)
instructionState.report = risky
const draftPath = '.dsh-handoff/HANDOFF-20260101-000000-abcd1234.md'
const marker = '<!-- dsh-fatfish-handoff-end:abcd1234 -->'
const instruction = core.buildHandoffInstruction(instructionState, { draftPath, marker })
checks.equal('交接指示首行标识', instruction.split('\n')[0], '[[DSH-FATFISH-HANDOFF]]')
const sectionHeads = ['任务来源与授权边界', '目标与完成标准（可验收）', '进度盘点', '关键决策与理由', '涉及文件清单', '已知坑与失败尝试', '当前卡点与未完成项', '下一步', '约束', '复跑命令与结果', '代码状态快照']
let cursor = -1
let ordered = true
for (const [index, head] of sectionHeads.entries()) {
  const at = instruction.search(new RegExp('^' + (index + 1) + '\\. \\*\\*' + head.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + '\\*\\*', 'm'))
  if (at <= cursor) ordered = false
  cursor = at
}
checks.check('十一节按顺序出现在指示中', ordered)
checks.check('包含十一节固定开头要求', instruction.includes('用途：新对话冷启动') && instruction.includes('当前最重要的事实'))
checks.check('包含核验规则与写作建议', instruction.includes('核验规则') && instruction.includes('写作建议'))
checks.check('包含写入路径与唯一结束标记', instruction.includes('`' + draftPath + '`') && instruction.includes(marker))
checks.check('约束原文进入指示', instruction.includes('- 不要修改 readme'))
checks.check('报告约束/文件/验证命令进入指示', instruction.includes('只修改 a.js') && instruction.includes('`index.js`') && instruction.includes('`npm test`'))
checks.match('有效判定时附上下文风险等级', instruction, /当前上下文风险等级为 GREEN/)
const noPinsInstruction = core.buildHandoffInstruction(base(), { draftPath, marker })
checks.check('无固定禁令时说明未列出', noPinsInstruction.includes('本次指示未列出固定禁令'))
checks.check('未传 marker 时不出现结束标记', !core.buildHandoffInstruction(base(), { draftPath }).includes(marker))
checks.check('未传 draftPath 时使用默认目标', core.buildHandoffInstruction(base(), {}).includes('`.dsh-handoff/HANDOFF-<日期>.md`'))

checks.section('buildHandoffMarkdown 为七节本地草稿')
const markdown = core.buildHandoffMarkdown({
  state: base({ files: [fileAt('a.js')] }),
  sessionId: 's1',
  extra: {
    currentCard: true,
    objective: '完成单元测试编写',
    acceptance: ['测试全绿'],
    progress: ['已完成一半'],
    nextSteps: ['运行校验'],
    constraints: ['不要删除 data'],
  },
})
checks.equal('本地草稿恰有 7 个编号节', (markdown.match(/^## \d+\./gm) ?? []).length, 7)
checks.check('本地草稿不是十一节模板', !/^## (?:8|9|10|11)\./m.test(markdown) && !markdown.includes('任务来源与授权边界') && !markdown.includes('复跑命令与结果'))
checks.check('本地草稿含七节标题', [
  '## 1. 目标与完成标准（可验收）', '## 2. 当前状态', '## 3. 关键决策与理由（含被否决方案）',
  '## 4. 涉及文件清单（路径 + 改了什么 + 为什么）', '## 5. 已知坑与失败尝试', '## 6. 下一步',
  '## 7. 约束（不能动的部分、风格、环境限制）',
].every((heading) => markdown.includes(heading)))
checks.check('本地草稿含会话与开场白', markdown.includes('- 会话：`s1`') && markdown.includes('## 新对话开场白'))
checks.check('extra 的目标/验收/进度/下一步写入', markdown.includes('完成单元测试编写') && markdown.includes('验收标准：') && markdown.includes('### 用户自述进度') && markdown.includes('1. 运行校验'))
checks.check('普通约束写入第 7 节', markdown.includes('- 不要删除 data') && !markdown.includes('**[固定]**'))
checks.check('原生写入文件表写入草稿', markdown.includes('| `a.js` | 1 | 1 | 0 |'))
checks.check('currentCard 草稿带本地声明', markdown.includes('本地当前任务卡草稿'))
checks.check('无约束时给出不能推断的警告', core.buildHandoffMarkdown({ state: base(), sessionId: 's1' }).includes('本稿未列出约束，不能据此推断没有限制'))

checks.section('assessReport：自报为准、硬矛盾覆盖')
const clean = (patch = {}) => ({ ...base(patch) })
const cleanReport = (fields = {}) => reportFrom(fields, 7, null)
checks.equal('空报告 baseline 保持 green', (() => {
  const report = cleanReport()
  return core.assessReport(clean(), report, null).level
})(), 'green')
const baseline = core.assessReport(clean(), cleanReport(), null)
checks.equal('无固定约束时只记备注不降级', [baseline.level, baseline.checks.constraints, baseline.reasons.includes('报告没有列出约束（若确实没有不可动约束则正常）')], ['green', 'pass', true])
checks.equal('模型自报 yellow 保留', core.assessReport(clean(), cleanReport({ verdict: 'yellow' }), null).level, 'yellow')
checks.equal('模型自报 red 保留', core.assessReport(clean(), cleanReport({ verdict: 'red' }), null).level, 'red')

checks.equal('assessReport counts 不再包含固定约束计数', ['pins' in baseline.counts, 'pinsMatched' in baseline.counts], [false, false])

const threeFiles = ['a.js', 'b.js', 'c.js'].map(fileAt)
const smallReport = cleanReport({ files: [
  { path: 'a.js', change: '改', reason: '原因说明', certain: true },
  { path: 'b.js', change: '改', reason: '原因说明', certain: true },
] })
const small = core.assessReport(base({ files: threeFiles }), smallReport, null)
checks.equal('少量漏报文件不降级，只记备注', [small.level, small.checks.files, small.counts.missing, small.reasons.some((reason) => reason.includes('少量，不降级'))], ['green', 'pass', 1, true])
const fiveFiles = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'].map(fileAt)
const majority = core.assessReport(base({ files: fiveFiles }), cleanReport({ files: [
  { path: 'a.js', change: '改', reason: '原因说明', certain: true },
  { path: 'b.js', change: '改', reason: '原因说明', certain: true },
]}), null)
checks.equal('过半漏报文件降级为 yellow', [majority.level, majority.checks.files, majority.counts.missing, majority.reasons.some((reason) => reason.includes('超过一半'))], ['yellow', 'warn', 3, true])
const noFiles = core.assessReport(base({ files: fiveFiles }), cleanReport({ files: [] }), null)
checks.equal('写入多个文件却未列路径降级为 yellow', [noFiles.level, noFiles.checks.files, noFiles.reasons.some((reason) => reason.includes('报告未列出路径'))], ['yellow', 'warn', true])

const honest = core.assessReport(clean(), cleanReport({
  constraints: [{ text: '不要修改 readme', source: '', certain: true }],
  unknowns: ['无法确认某个文件是否已提交'],
}), null)
checks.equal('有约束时的诚实不确定只记备注', [honest.level, honest.reasons.some((reason) => reason.includes('诚实说明，不降级'))], ['green', true])
const unknownNoConstraints = core.assessReport(clean(), cleanReport({ constraints: [], unknowns: ['无法确认某个文件是否已提交'] }), null)
checks.equal('无约束且明确不确定降级为 yellow', [unknownNoConstraints.level, unknownNoConstraints.checks.constraints], ['yellow', 'warn'])
const forgotten = core.assessReport(clean(), cleanReport({ constraints: [], unknowns: ['记不清约束了'] }), null)
checks.equal('模型承认记不清约束时 red', [forgotten.level, forgotten.reasons[0] === '模型承认记不清约束/规则'], ['red', true])
const uncertain = core.assessReport(clean(), cleanReport({ constraints: [{ text: '不要修改 readme', certain: false }] }), null)
checks.equal('约束被标为不确定只记备注', [uncertain.level, uncertain.reasons.some((reason) => reason.includes('约束被模型标为“不确定”'))], ['green', true])

const cardEdit = core.assessReport(clean(), cleanReport(), { conflict: false, missing: 0, blocked: 0, nextEdit: 'b.js' })
checks.equal('任务卡发现下一步编辑冲突时 red', [cardEdit.level, cardEdit.checks.next, cardEdit.reasons[0].startsWith('下一步拟修改 b.js，与当前明确禁令冲突')], ['red', 'fail', true])
const cardConflict = core.assessReport(clean(), cleanReport(), { conflict: true, missing: 0, blocked: 0 })
checks.equal('任务卡冲突时 red', [cardConflict.level, cardConflict.checks.constraints, cardConflict.reasons.includes('自检与任务卡明确禁令冲突，请核对相关操作')], ['red', 'fail', true])
const cardMissing = core.assessReport(clean(), cleanReport(), { conflict: false, missing: 2, blocked: 0 })
checks.equal('任务卡漏确认禁令降级为 yellow', [cardMissing.level, cardMissing.checks.constraints, cardMissing.reasons.includes('任务卡有 2 条禁令未能逐条确认，请在交接前逐条核对原话')], ['yellow', 'warn', true])
const cardStale = core.assessReport(clean(), cleanReport(), { conflict: false, missing: 0, blocked: 0, stale: true })
checks.equal('任务卡规则过期降级为 yellow', [cardStale.level, cardStale.reasons.some((reason) => reason.includes('任务卡核对规则已更新'))], ['yellow', true])
const cardBlocked = core.assessReport(clean(), cleanReport(), { conflict: false, missing: 0, blocked: 1 })
checks.equal('有步骤依据待核验降级为 yellow', [cardBlocked.level, cardBlocked.reasons.some((reason) => reason.includes('步骤依据待核验'))], ['yellow', true])

const noNext = core.assessReport(clean(), cleanReport({ nextStep: '' }), null)
checks.equal('没有下一步降级为 yellow', [noNext.level, noNext.checks.next, noNext.reasons.includes('没有给出下一步')], ['yellow', 'warn', true])
const noVerify = core.assessReport(clean(), cleanReport({ verify: [] }), null)
checks.equal('没有验证命令降级为 yellow', [noVerify.level, noVerify.checks.next, noVerify.reasons.includes('没有给出验证命令')], ['yellow', 'warn', true])
const vague = core.assessReport(clean(), cleanReport({ verify: ['x'] }), null)
checks.equal('验证命令不具体降级为 yellow', [vague.level, vague.checks.next, vague.reasons.includes('验证命令看起来不具体，无法直接执行')], ['yellow', 'warn', true])
checks.equal('assessReport 的 comparedAt 与报告时间一致', baseline.comparedAt, T)

checks.section('有效判定 / 标签 / 视图 / 状态文本')
const countedReport = cleanReport({}, 7, 5)
countedReport.assessment = { level: 'yellow', reasons: ['理由'], counts: {}, comparedAt: T }
const effectiveState = base({ lastCompaction: { seq: 5 }, report: { ...countedReport, forCompactionSeq: 5 } })
checks.equal('当前报告的有效判定', core.buildView(effectiveState).effective, { level: 'yellow', source: 'report', reason: '理由', at: T, seq: 7 })
checks.equal('报告绑定的压缩已过期时无有效判定', core.buildView({ ...effectiveState, lastCompaction: { seq: 6 } }).effective, null)
checks.equal('无报告时无有效判定', core.buildView(base()).effective, null)
checks.equal('判定标签', ['green', 'yellow', 'red'].map((level) => core.buildVerdictNotice({ verdict: level }, { level }).label), ['🟢 GREEN', '🟡 YELLOW', '🔴 RED'])
const expectedAdvice = {
  green: '🟢 仅在当前授权内继续。',
  yellow: '🟡 先补核受影响的步骤，其他已授权工作可继续。',
  red: '🔴 暂停相关操作，先核对约束和受影响步骤。',
}
for (const level of ['green', 'yellow', 'red']) {
  const adviceState = base({ report: { ...cleanReport({}, 7, null), assessment: { level, reasons: [], counts: {}, comparedAt: T } } })
  checks.equal(`建议文案按等级变化：${level}`, core.buildView(adviceState).advice, expectedAdvice[level])
}

const initialView = core.buildView(base())
checks.equal('初始视图核心字段', [initialView.v, initialView.effective, initialView.headline, initialView.handoff, initialView.report, initialView.advice, initialView.compactions], [20, null, '⚪ 尚无自检', null, null, '⚪ 还没有可判定的行为测试结果。', 0])
checks.check('初始视图已移除 dockEpoch/pins 字段', !('dockEpoch' in initialView) && !('pins' in initialView))
const initialStatus = core.buildStatusText(base())
checks.check('初始状态文本包含判定与命令', initialStatus.includes('上下文交接哨兵') && initialStatus.includes('- 判定：尚无') && initialStatus.includes('- 压缩记录：无') && initialStatus.includes('命令：/handoff | /handoff draft | /handoff check'))
checks.check('初始状态文本列出自检状态', initialStatus.includes('- 自检状态：none'))

const shownReport = cleanReport({}, 7, null)
shownReport.assessment = { level: 'green', reasons: ['依据一'], counts: { actualFiles: 0, reportedFiles: 0, missing: 0, phantom: 0 }, comparedAt: T }
const shownState = base({
  report: shownReport,
  probe: { ...emptyProbe, status: 'answered', answerSeq: 7, answerAt: T },
})
const view = core.buildView(shownState)
checks.equal('有报告时视图展示有效判定', [view.effective?.level, view.effective?.source, view.headline, view.report?.current, view.report?.verdict], ['green', 'report', '🟢 可继续', true, 'green'])
const statusText = core.buildStatusText(shownState)
checks.match('状态文本显示 GREEN 来源 report', statusText, /- 判定：GREEN（来源：report）/)
checks.match('状态文本显示最近报告评估', statusText, /- 最近报告：评估 GREEN（当前）/)
checks.match('状态文本列出判定依据', statusText, /依据一/)

const notice = core.buildVerdictNotice(cleanReport({ verdict: 'red' }), {
  level: 'red', reasons: ['理由一', '理由二'], counts: { actualFiles: 5, reportedFiles: 1, missing: 4, phantom: 0 },
})
checks.equal('判定通知等级', [notice.level, notice.label], ['red', '🔴 RED'])
checks.check('red 通知阻止自动生成交接单', notice.text.includes('请勿自动生成交接单'))
checks.check('判定通知含理由与证据计数', notice.text.includes('理由一') && notice.text.includes('实际写入 5 · 报告 1 · 漏报 4 · 未记录 0'))
checks.equal('语义回执标签：verified 且有 reviewedMessages', core.handoffLabel({ status: 'verified', detail: 'reviewed', reviewedMessages: 3 }), '交接单已读回。模型审核时只对照了写单前最近 3 条用户消息，未发现明确偏差。本回执仅核对文稿，不授予执行权限。')
checks.equal('语义回执标签：结构 verified 无 reviewedMessages', core.handoffLabel({ status: 'verified', detail: null, reviewedMessages: 3 }), '交接单已读回，仅核验结构与固定约束，缺少本轮原话，未审语义。本回执仅核对文稿，不授予执行权限。')

checks.section('textOfContent')
checks.equal('只拼接文本块并忽略推理块', core.textOfContent([
  { type: 'reasoning', text: '推理' }, { type: 'text', text: '甲' }, { type: 'text', text: '乙' }, { type: 'image' },
]), '甲\n乙')
checks.equal('非数组返回空串', core.textOfContent('甲'), '')
checks.equal('空文本块被忽略', core.textOfContent([{ type: 'text', text: '' }, { type: 'text', text: '甲' }]), '甲')

checks.summary()
