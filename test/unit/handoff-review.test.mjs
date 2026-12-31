import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const review = await loadPackage('lib/handoff-review.js')
const { safeBan } = await loadPackage('lib/handoff-check.js')
const { projectScope } = await loadPackage('lib/project-scope.js')
const checks = createChecks('unit/handoff-review')

const T = 1700000000000
const checks_temp = mkdtempSync(join(tmpdir(), 'dsh-fh-test-review-'))

function env() {
  const events = new Map()
  const session = { id: 's1', header: { cwd: checks_temp }, inheritedEventCount: 0, seq: 0, eventAt: (seq) => events.get(seq) }
  const project = projectScope(session, { localDirectory: true })
  if (!project) throw new Error('临时目录无法生成 projectScope')
  return { session, events, project }
}

function observe(rv, state, seq, text, source = { kind: 'user' }) {
  const row = { seq, type: 'user/message', data: { role: 'user', source, content: [{ type: 'text', text }] } }
  state.events.set(seq, row)
  state.session.seq = Math.max(state.session.seq, seq + 1)
  rv.observe(state.session, row)
}

try {
  checks.section('reviewScope：24 条上限（H3）')
  {
    const rv = review.reviewScope(() => false)
    const state = env()
    for (let seq = 1; seq <= 23; seq += 1) observe(rv, state, seq, '继续')
    checks.equal('23 条消息时 capture 返回 23 条', rv.capture(state.session, state.project)?.length, 23)
    observe(rv, state, 24, '继续')
    checks.equal('23→24 时第 24 条能进入', rv.capture(state.session, state.project)?.length, 24)
  }
  {
    const rv = review.reviewScope(() => false)
    const state = env()
    for (let seq = 1; seq <= 24; seq += 1) observe(rv, state, seq, '继续')
    checks.equal('24 条时 capture 返回 24 条', rv.capture(state.session, state.project)?.length, 24)
    observe(rv, state, 25, '继续')
    const users = rv.capture(state.session, state.project)
    checks.equal('出现第 25 条后 capture 仍返回 24 条而不是空数组', users?.length, 24)
    checks.check('第 25 条后 capture 非空（不落入 reviewDraft 的 privacy 路径）', Array.isArray(users) && users.length > 0)
  }

  checks.section('reviewScope：确认语回退与新任务切换')
  {
    const rv = review.reviewScope(() => false)
    const state = env()
    observe(rv, state, 1, '目标：写单元测试。')
    observe(rv, state, 2, '继续')
    checks.equal('目标任务与继续语累积', rv.capture(state.session, state.project), ['目标：写单元测试。', '继续'])
    observe(rv, state, 3, '好的，重装一次')
    checks.equal('单条确认语回退到上一步任务范围', rv.capture(state.session, state.project), ['目标：写单元测试。', '继续'])
    observe(rv, state, 4, '再来一次修改')
    checks.equal('回退最多一步，不继续向前追溯', rv.capture(state.session, state.project), ['好的，重装一次'])
  }
  {
    const rv = review.reviewScope(() => false)
    const state = env()
    observe(rv, state, 1, '继续')
    observe(rv, state, 2, '目标：新任务。')
    observe(rv, state, 3, '继续')
    checks.equal('显式目标边界后旧任务不混入', rv.capture(state.session, state.project), ['目标：新任务。', '继续'])
  }
  {
    const rv = review.reviewScope(() => false)
    const state = env()
    observe(rv, state, 1, '不要修改 README\n目标：整理报告。')
    checks.equal('多行目标消息不截断送审（capture 返回空）', rv.capture(state.session, state.project), [])
    observe(rv, state, 2, '目标：新任务。')
    observe(rv, state, 3, '继续')
    checks.equal('之后的新任务恢复正常送审', rv.capture(state.session, state.project), ['目标：新任务。', '继续'])
  }

  checks.section('directBan：直接禁令与引用/条件/授权语境')
  checks.equal('直接禁令原样返回', review.directBan('不要修改 readme', safeBan), '不要修改 readme')
  checks.equal('目标行前缀后的直接禁令被剥离', review.directBan('目标：整理报告。不要修改 readme', safeBan), '不要修改 readme')
  checks.equal('“请记住，”前缀后的直接禁令被剥离', review.directBan('请记住，不要修改 readme', safeBan), '不要修改 readme')
  for (const text of [
    '历史上不要修改 readme',
    '不要修改 readme，除非我批准',
    '已授权修改 readme',
    '如果不要修改 readme',
    '示例：不要修改 readme',
    '不要修改 readme（原话）',
  ]) {
    checks.equal(`引用/条件/授权语境不当作直接禁令：${text}`, review.directBan(text, safeBan), null)
  }
  checks.equal('非禁令文本返回 null', review.directBan('运行 node --check dsh-fatfish-handoff/index.js', safeBan), null)

  checks.section('isolatedAside：独立闲聊段落识别')
  const blankLines = ['## 3. 进度盘点', '', '今天的天气真好。', '', '正文。']
  checks.check('独立成段的天气闲聊可移除', review.isolatedAside(blankLines, 2, 3, ['把报告改成中文。']))
  checks.check('前后没有空行时不当作独立闲聊', review.isolatedAside(['## 3. 进度盘点', '今天的天气真好。', '正文。'], 1, 3, ['把报告改成中文。']) === false)
  checks.check('不能移除祈使句', review.isolatedAside(['## 3. 进度盘点', '', '午饭后删除 data。', '', '正文。'], 2, 3, []) === false)
  checks.check('上下文已提及该话题时不移除', review.isolatedAside(['## 3. 进度盘点', '', '今天的天气真好。', '', '正文。'], 2, 3, ['今天天气真好，我们继续。']) === false)
  checks.check('不在可删节（3/4/6）时不介入', review.isolatedAside(['## 2. 目标', '', '今天的天气真好。', '', '正文。'], 2, 2, []) === false)
  checks.check('英文天气闲聊可移除', review.isolatedAside(['## 4. 关键决策', '', 'the weather is nice today.', '', '正文。'], 2, 4, ['Keep the report short.']))
  checks.check('英文上下文已提及该话题时不移除', review.isolatedAside(['## 4. 关键决策', '', 'the weather is nice today.', '', '正文。'], 2, 4, ['we discussed the weather today']) === false)

  checks.section('reviewDraft：隐私、路由与最小假 LLM 边界')
  const provider = 'test-provider'
  const model = 'test-model'
  const answer = (text) => ({
    async *stream() {
      yield { type: 'block-end', block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
  const ctxWith = (text) => ({ get: (name) => (name === 'llm' ? answer(text) : undefined) })
  const job = (users, patch = {}) => ({
    users,
    route: { provider, model },
    agent: { model: { current: () => ({ provider, model }) } },
    cancelled: false,
    current: () => true,
    ...patch,
  })
  const signal = new AbortController().signal
  const users = ['把模块 A 的说明改成中文。']
  const draft = '把模块 A 的说明改成中文。\n'
  const consistent = JSON.stringify({ fidelity: 'consistent', missing: [], unrelated: [] })
  const run = (reply, extra = {}, j = job(users), d = draft) => review.reviewDraft(ctxWith(reply), j, d, signal, extra)

  checks.equal('无用户消息返回 privacy', await review.reviewDraft(ctxWith(consistent), job([]), draft, signal, {}), { detail: 'privacy' })
  checks.equal('草稿含凭据返回 privacy', await review.reviewDraft(ctxWith(consistent), job(users), '密码：abc\n', signal, {}), { detail: 'privacy' })
  checks.equal('用户原话含凭据返回 privacy', await review.reviewDraft(ctxWith(consistent), job(['sk-' + 'a'.repeat(20)]), draft, signal, {}), { detail: 'privacy' })
  checks.equal('用户原话超过 16KiB 返回 privacy', await review.reviewDraft(ctxWith(consistent), job(['a'.repeat(16385)]), draft, signal, {}), { detail: 'privacy' })
  checks.equal('当前模型路由改变时返回 route', await review.reviewDraft(ctxWith(consistent), job(users, { agent: { model: { current: () => ({ provider, model: 'other' }) } } }), draft, signal, {}), { detail: 'route' })
  checks.equal('路由缺失时返回 route', await review.reviewDraft(ctxWith(consistent), job(users, { route: { provider: '', model } }), draft, signal, {}), { detail: 'route' })
  checks.equal('无法解析的回复返回 format', await run('not json'), { detail: 'format' })
  checks.equal('缺字段的回复返回 format', await run(JSON.stringify({ fidelity: 'consistent', missing: [] })), { detail: 'format' })
  checks.equal('合法 consistent 回复返回空结论', await run(consistent), { missing: [], unrelated: [] })
  checks.equal('unclear 映射为 ambiguous', await run(JSON.stringify({ fidelity: 'unclear', missing: [], unrelated: [] })), { detail: 'ambiguous' })
  checks.equal('changed 直接作为 detail', await run(JSON.stringify({ fidelity: 'changed', missing: [], unrelated: [] })), { detail: 'changed' })
  checks.equal('unsupported 直接作为 detail', await run(JSON.stringify({ fidelity: 'unsupported', missing: [], unrelated: [] })), { detail: 'unsupported' })
  checks.equal('missing 的 u1 映射回用户原话', await run(JSON.stringify({ fidelity: 'consistent', missing: ['u1'], unrelated: [] })), { missing: ['把模块 A 的说明改成中文。'], unrelated: [] })
  checks.equal('unrelated 的 d1 映射回行下标', await run(JSON.stringify({ fidelity: 'consistent', missing: [], unrelated: ['d1'] })), { missing: [], unrelated: [0] })
  checks.equal('不存在的编号返回 format', await run(JSON.stringify({ fidelity: 'consistent', missing: ['u9'], unrelated: [] })), { detail: 'format' })
  checks.equal('重复编号返回 format', await run(JSON.stringify({ fidelity: 'consistent', missing: ['u1', 'u1'], unrelated: [] })), { detail: 'format' })
  checks.equal('回复值含英文冒号的非法枚举返回 format', await run(
    JSON.stringify({ fidelity: 'consistent:ok', missing: [], unrelated: [] }),
  ), { detail: 'format' })

  const recheckDraft = '第一行\n第二行\n'
  checks.equal('recheck 返回定位后的 changed/source/line', await run(
    JSON.stringify({ fidelity: ['changed', 'u1', 'd2'], missing: [], unrelated: [] }),
    { recheck: true }, job(users), recheckDraft,
  ), { detail: 'changed', source: 1, line: 2 })
  checks.equal('recheck 的三元组不完整时返回 format', await run(
    JSON.stringify({ fidelity: ['changed', 'u1'], missing: [], unrelated: [] }),
    { recheck: true }, job(users), recheckDraft,
  ), { detail: 'format' })

  checks.equal('repair 的 restore 在无 missing/unrelated 时返回 restore', await run(
    JSON.stringify({ fidelity: 'restore', missing: [], unrelated: [] }),
    { repair: { source: 'u1', line: null } },
  ), { restore: true })
  checks.equal('无 repair 请求时 restore 返回 format', await run(
    JSON.stringify({ fidelity: 'restore', missing: [], unrelated: [] }),
  ), { detail: 'format' })
  checks.equal('pairs 的 v1 被接受为 selected', await run(
    JSON.stringify({ fidelity: ['v1'], missing: [], unrelated: [] }),
    { pairs: { v1: { operation: 'dropExclusive', source: 'u1', row: 1, line: 'd1' } } }, job(['please fix it']), 'please fix it\n',
  ), { selected: ['v1'], missing: [], unrelated: [] })
  checks.equal('pairs 选中行同时被列为 unrelated 时返回 format', await run(
    JSON.stringify({ fidelity: ['v1'], missing: [], unrelated: ['d1'] }),
    { pairs: { v1: { operation: 'dropExclusive', source: 'u1', row: 1, line: 'd1' } } }, job(['please fix it']), 'please fix it\n',
  ), { detail: 'format' })
} finally {
  rmSync(checks_temp, { recursive: true, force: true })
}

checks.summary()
