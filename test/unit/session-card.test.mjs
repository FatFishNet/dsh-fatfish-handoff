import { resolve } from 'node:path'
import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const card = await loadPackage('lib/session-card.js')
const core = await loadPackage('lib/core.js')
const checks = createChecks('unit/session-card')

const T = 1700000000000
const CWD = resolve('dsh-fh-unit-virtual-workspace')

function userEvent(seq, text, data = {}) {
  return {
    seq,
    type: 'user/message',
    time: T + seq,
    data: {
      id: 'm' + seq,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
      ...data,
    },
  }
}

function sessionOf(events, patch = {}) {
  const map = new Map(events.map((event) => [event.seq, event]))
  const last = events.length ? Math.max(...events.map((event) => event.seq)) + 1 : 0
  return {
    id: 's1',
    header: { id: 's1', cwd: CWD },
    seq: last,
    inheritedEventCount: 0,
    eventAt: (seq) => map.get(seq),
    ...patch,
  }
}

const texts = (...list) => sessionOf(list.map((text, seq) => userEvent(seq, text)))
const emptyCard = { facts: [], items: [], requirements: [], withdrawn: [], candidateGoal: null }

checks.section('ownEvents：跳过继承前缀并校验范围')
const allEvents = new Map(Array.from({ length: 13 }, (_, seq) => [seq, { seq }]))
const eventSession = { seq: 10, inheritedEventCount: 4, eventAt: (seq) => allEvents.get(seq) }
checks.equal('只产出 [inheritedEventCount, seq) 的事件', [...card.ownEvents(eventSession)].map((event) => event.seq), [4, 5, 6, 7, 8, 9])
checks.equal('floor 与 through 限制产出范围', [...card.ownEvents(eventSession, 6, 7)].map((event) => event.seq), [6, 7])
checks.equal('floor 等于 through 时包含该 seq', [...card.ownEvents(eventSession, 7, 7)].map((event) => event.seq), [7])
checks.equal('非法范围（floor > through）不产出', [...card.ownEvents(eventSession, 7, 6)], [])
checks.equal('非法 floor（负数）不产出', [...card.ownEvents(eventSession, -1)], [])
checks.equal('session.seq 非安全整数时不产出', [...card.ownEvents({ seq: 2.5, eventAt: () => undefined })], [])
checks.equal('缺少 eventAt 时不产出', [...card.ownEvents({ seq: 3 })], [])
checks.equal('eventAt 返回错位 seq 时跳过该事件', [...card.ownEvents({
  seq: 6,
  inheritedEventCount: 0,
  eventAt: (seq) => (seq === 4 ? { seq: 5 } : { seq }),
})].map((event) => event.seq), [0, 1, 2, 3, 5])
checks.equal('无 inheritedEventCount 且未 seeded 时从 0 开始', [...card.ownEvents({ seq: 3, eventAt: (seq) => ({ seq }) })].map((event) => event.seq), [0, 1, 2])
checks.equal('seeded 且无 inheritedEventCount 时不产出继承日志', [...card.ownEvents({ seq: 3, header: { isSeeded: true }, eventAt: (seq) => ({ seq }) })], [])
checks.equal('显式 inheritedEventCount 优先于 seeded 推断', [...card.ownEvents({ seq: 3, header: { isSeeded: true }, inheritedEventCount: 1, eventAt: (seq) => ({ seq }) })].map((event) => event.seq), [1, 2])

checks.section('userText：只接受真实用户文本')
const userMessage = userEvent(1, '  请只修改 a.js。  ')
checks.equal('取真实 user 文本并 trim', card.userText(userMessage), '请只修改 a.js。')
checks.equal('忽略斜杠命令消息', card.userText(userEvent(1, '/handoff check')), '')
checks.equal('trim 后以斜杠开头的消息也忽略', card.userText(userEvent(1, '  /handoff draft')), '')
checks.equal('忽略非 user role', card.userText(userEvent(1, '继续', { role: 'assistant' })), '')
checks.equal('忽略带 principal 的来源', card.userText(userEvent(1, '继续', { source: { kind: 'user', principal: 'peer' } })), '')
checks.equal('忽略非 user 来源', card.userText(userEvent(1, '继续', { source: { kind: 'dsh-fatfish-handoff' } })), '')
checks.equal('忽略非 user/message 事件', card.userText({ seq: 1, type: 'assistant/message', data: userMessage.data }), '')
checks.equal('多文本块以换行拼接', card.userText(userEvent(1, '', { content: [{ type: 'text', text: '甲' }, { type: 'text', text: '乙' }, { type: 'reasoning', text: '推理' }] })), '甲\n乙')
checks.equal('缺少 data 时返回空串', card.userText({ seq: 1, type: 'user/message' }), '')

checks.section('containsCredential / privateOrAuthority')
const credentials = ['api_key=abc', '密码是 123', 'sk-' + 'a'.repeat(20), 'ghp_' + 'a'.repeat(20), '-----BEGIN RSA PRIVATE KEY-----', 'token=hunter2', 'AUTH_TOKEN=xyz987', '密码 abc。', 'Authorization: Bearer abcdef123']
checks.check('真实密钥前缀与赋值形态凭据被识别', credentials.every((text) => card.containsCredential(text)), credentials.filter((text) => !card.containsCredential(text)).join(' | '))
const plainTechnical = [
  '请带上 token', '上下文 token 预算控制在 10k', 'token 阈值调到 70%',
  'tokenMeter.measure', 'tokens 数量', 'tokenizer', 'token: string', 'password: string',
  '密码长度至少 8 位', '密钥管理', '令牌桶限流', '密码学', '不要泄露密码',
  '`dsh-fatfish-handoff@file:...`',
]
checks.check('裸 token 技术词/类型注解/邮箱误伤样例不再判为凭据', plainTechnical.every((text) => !card.containsCredential(text)), plainTechnical.filter((text) => card.containsCredential(text)).join(' | '))
checks.check('普通任务文本不被误判为凭据', !card.containsCredential('只修改 a.js，不要修改 readme') && !card.containsCredential('验收标准：测试全绿'))
checks.check('授权语境被识别为 privateOrAuthority', ['已授权发布', '已批准删除文件', '授权：发布', '允许发布新版本'].every((text) => card.privateOrAuthority(text)))
checks.check('普通禁令不是授权/凭据', !card.privateOrAuthority('不要修改 readme') && !card.privateOrAuthority('只修改 a.js'))
checks.check('凭据文本同时算 privateOrAuthority', card.privateOrAuthority('密码是 123'))

checks.section('readSessionCard：目标、禁令、自然约束、验收与纠正')
const plainCard = card.readSessionCard(texts(
  '目标：完成单元测试编写。',
  '不要修改 README.md。',
  '请帮我整理一份清单。',
), [], undefined)
checks.equal('无 scope 时保留显式目标与禁令（按优先级排序）', plainCard.items.map((item) => [item.id, item.kind, item.text]), [
  ['u1-1', 'ban', '不要修改 README.md。'],
  ['u0-1', 'goal', '完成单元测试编写。'],
])
checks.equal('无 scope 时不从自然语言生成 facts', plainCard.facts, [])
checks.equal('已有目标时候选目标被清除', plainCard.candidateGoal, null)

const candidateCard = card.readSessionCard(texts('请帮我整理一份清单。'), [], undefined)
checks.equal('没有目标时保留候选目标', [candidateCard.candidateGoal?.id, candidateCard.candidateGoal?.text], ['u0-1', '请帮我整理一份清单。'])

const naturalScope = { first: 0, through: Infinity }
const naturalCard = card.readSessionCard(texts(
  '只修改 a.js。',
  '不要修改 README。',
  '验收标准：测试全绿。',
  '需要[步骤A]：先运行 node --check。',
), [], naturalScope)
checks.equal('自然语言约束/验收写入 facts 并带版本与来源', naturalCard.facts.map((fact) => [fact.id, fact.kind, fact.text, fact.status, fact.version, fact.source.id]), [
  ['n0-1-1', 'constraint', '只修改 a.js', 'stated', 1, 'm0'],
  ['n1-1-1', 'constraint', '不要修改 README', 'stated', 1, 'm1'],
  ['n2-1-1', 'acceptance', '验收标准：测试全绿', 'stated', 1, 'm2'],
])
checks.equal('显式禁令仍进入 items', naturalCard.items.map((item) => [item.id, item.kind, item.text]), [['u1-1', 'ban', '不要修改 README。']])
checks.equal('需求项进入 requirements', naturalCard.requirements, [{ id: 'u3-1', seq: 3, step: '步骤A', text: '先运行 node --check。' }])

const goalCorrection = card.readSessionCard(texts(
  '目标：完成单元测试编写。',
  '纠正 u0-1：完成集成测试编写。',
), [], naturalScope)
checks.equal('纠正目标替换旧目标', goalCorrection.items.map((item) => [item.id, item.kind, item.text, item.supersedes?.id]), [['u1-1', 'correction', '完成集成测试编写。', 'u0-1']])

const banCorrection = card.readSessionCard(texts(
  '目标：完成单元测试编写。',
  '不要修改 README.md。',
  '纠正 u1-1：不要修改 docs/README.md。',
), [], undefined)
checks.equal('纠正禁令替换旧禁令', banCorrection.items.filter((item) => item.kind !== 'goal').map((item) => [item.id, item.kind, item.text, item.supersedes?.id]), [['u2-1', 'ban', '不要修改 docs/README.md。', 'u1-1']])

const provided = card.readSessionCard(texts(
  '需要[步骤A]：先运行 node --check。',
  '已提供[步骤A]：先运行 node --check。',
), [], naturalScope)
checks.equal('已提供同一需求时移除 requirements', provided.requirements, [])

const scopedCard = card.readSessionCard(texts('目标：旧任务。', '目标：新任务。', '不要修改 a.js。'), [], { first: 1, through: Infinity })
checks.equal('scope.first 过滤更早的显式条目', scopedCard.items.map((item) => [item.id, item.kind, item.text]), [
  ['u2-1', 'ban', '不要修改 a.js。'],
  ['u1-1', 'goal', '新任务。'],
])

const inheritedCard = card.readSessionCard(sessionOf([
  userEvent(0, '目标：继承任务。'),
  userEvent(1, '不要修改 a.js。'),
  userEvent(2, '目标：本会话任务。'),
], { inheritedEventCount: 2 }), [], naturalScope)
checks.equal('继承前缀不参与任务卡', inheritedCard.items.map((item) => [item.id, item.kind, item.text]), [['u2-1', 'goal', '本会话任务。']])

const secretCard = card.readSessionCard(texts('目标：任务。', '不要修改 readme，密码 abc。'), [], naturalScope)
checks.equal('含凭据的消息整条跳过', secretCard.items.map((item) => [item.id, item.kind]), [['u0-1', 'goal']])
checks.equal('含 token 目标句的任务边界不被凭据规则拦截为 unknown', card.captureTaskBoundary('目标：把 token 预算控制在 20k。', true).kind, 'start')
const tokenCard = card.readSessionCard(texts('目标：控制上下文 token 预算。', '不要修改 tokenMeter 配置。'), [], naturalScope)
checks.check('任务卡保留含 token/tokenMeter 的目标与禁令', tokenCard.items.some((item) => item.text.includes('token 预算')) && tokenCard.items.some((item) => item.text.includes('tokenMeter')), JSON.stringify(tokenCard.items))

const pinCard = card.readSessionCard(sessionOf([], { inheritedEventCount: 5, seq: 10 }), [
  { seq: 4, text: '继承的旧约束' },
  { seq: 5, text: '不要修改 readme' },
], undefined)
checks.equal('只收录 owned 的 pin 回执', pinCard.items.map((item) => [item.id, item.text]), [['p5', '不要修改 readme']])

checks.section('captureTaskBoundary：任务边界与引用过滤')
checks.equal('“继续”保持同一任务', [card.captureTaskBoundary('继续'), card.captureTaskBoundary('继续', true)], [{ kind: 'same' }, { kind: 'same' }])
checks.equal('目标行开启新任务（无已存在卡）', card.captureTaskBoundary('目标：完成单元测试编写。'), { kind: 'start', line: 0 })
checks.equal('目标行在有旧卡时也开启新任务', card.captureTaskBoundary('目标：完成单元测试编写。', true), { kind: 'start', line: 0 })
checks.equal('纯禁令行视为同一任务', card.captureTaskBoundary('不要修改 README.md。', true), { kind: 'same' })
checks.equal('禁令之后出现目标行仍开启新任务', card.captureTaskBoundary('不要修改 README.md。\n目标：整理报告。'), { kind: 'start', line: 0 })
checks.equal('目标行后跟禁令仍开启新任务', card.captureTaskBoundary('目标：整理报告。\n不要修改 README.md。'), { kind: 'start', line: 0 })
checks.equal('显式示例引用不切换任务', card.captureTaskBoundary('示例：不要修改 README.md。', true), { kind: 'same' })
checks.equal('请帮我写一首诗：无旧卡时作为新任务候选', card.captureTaskBoundary('请帮我写一首诗。'), { kind: 'start', line: 0, clause: 0 })
checks.equal('请帮我写一首诗：有旧卡时保持当前任务', card.captureTaskBoundary('请帮我写一首诗。', true), { kind: 'same' })
checks.equal('超过 8192 字的文本不切换任务', card.captureTaskBoundary('x'.repeat(8193)), { kind: 'unknown' })
checks.equal('含凭据的文本不切换任务', card.captureTaskBoundary('不要修改 readme，密码 abc'), { kind: 'unknown' })
const generatedDraft = core.buildHandoffMarkdown({
  state: core.initialGuardState({ id: 's1', cwd: CWD }, 0),
  sessionId: 's1',
  extra: { currentCard: true, objective: '完成单元测试编写', nextSteps: ['运行校验'] },
})
checks.equal('完整生成草稿被识别为同一任务的引用', card.captureTaskBoundary(generatedDraft), { kind: 'same' })

checks.section('handoffCardSections 与 lookupSession')
const sectionCard = card.readSessionCard(texts(
  '目标：完成单元测试编写。',
  '只修改 a.js。',
  '不要修改 README。',
  '验收标准：测试全绿。',
  '需要[步骤A]：先运行 node --check。',
), [], naturalScope)
const sections = card.handoffCardSections(sectionCard)
checks.equal('handoffCardSections 目标引用', sections.objective, '[u0-1] 完成单元测试编写。')
checks.equal('handoffCardSections 验收引用', sections.acceptance, ['[n3-1-1] 验收标准：测试全绿 · 来源 m3 · v1'])
checks.equal('handoffCardSections 约束引用', sections.constraints, ['[n1-1-1] 只修改 a.js · 来源 m1 · v1', '[n2-1-1] 不要修改 README · 来源 m2 · v1'])
checks.equal('handoffCardSections 下一步来自 requirements', sections.nextSteps, ['步骤 步骤A 待核验：[u4-1] 先运行 node --check。'])
checks.equal('handoffCardSections 待核验为空', sections.pending, [])

const manualSections = card.handoffCardSections({
  facts: [
    { id: 'n1', kind: 'constraint', status: 'stated', text: '已授权发布', source: { id: 'm1' } },
    { id: 'n2', kind: 'constraint', status: 'stated', text: '只修改 a.js', source: { id: 'm2' } },
    { id: 'n3', kind: 'constraint', status: 'stated', text: '只修改 a.js', source: { id: 'm3' } },
    { id: 'n4', kind: 'acceptance', status: 'stated', text: '验收标准：测试全绿', source: { id: 'm4' } },
  ],
  items: [],
  requirements: [{ id: 'u1', step: '步骤A', text: '运行校验', source: { id: 'm5' } }],
})
checks.equal('handoffCardSections 过滤授权/凭据文本', manualSections.constraints.some((line) => line.includes('已授权发布')), false)
checks.equal('handoffCardSections 对同文约束去重并标注同文来源', manualSections.constraints, ['[n2] 只修改 a.js · 来源 m2 · 同文 [n3] · 来源 m3'])
checks.equal('handoffCardSections 不显示验收到目标里', manualSections.acceptance, ['[n4] 验收标准：测试全绿 · 来源 m4'])
checks.equal('handoffCardSections 步骤待核验', manualSections.nextSteps, ['步骤 步骤A 待核验：[u1] 运行校验 · 来源 m5'])

const session = { id: 's1', header: { id: 's1' }, seq: 0, inheritedEventCount: 0, eventAt: () => undefined }
const progressRow = { id: 'n3-2-1', seq: 3, kind: 'progress', status: 'stated', text: '进度：已完成 H13 冒烟准备', source: { id: 'm3', session: 's1', seq: 3, line: 2, clause: 1 } }
const searchCard = {
  ...emptyCard,
  items: [{ id: 'u3-1', seq: 3, kind: 'ban', status: 'stated', text: '不要修改 README' }],
  progress: [progressRow],
}
const found = card.lookupSession(session, searchCard, 'find', 'H13 冒烟')
checks.check('文本搜索命中 progress 行（H13）', found.kind === 'success' && found.text.includes('[n3-2-1]') && found.text.includes('进度：已完成 H13 冒烟准备'), found.text)
checks.equal('普通条目文本搜索输出', card.lookupSession(session, searchCard, 'find', 'README'), { kind: 'success', text: '[u3-1] 用户陈述：不要修改 README' })
checks.equal('没有 progress 的卡不因 progress 文本命中', card.lookupSession(session, { ...emptyCard, items: searchCard.items }, 'find', 'H13 冒烟'), { kind: 'success', text: '本会话没有匹配项。' })
checks.equal('按 id 直读普通条目', card.lookupSession(session, searchCard, 'read', 'u3-1'), { kind: 'success', text: '[u3-1] 用户陈述：不要修改 README' })
checks.equal('按 id 直读 progress 行', card.lookupSession(session, searchCard, 'read', 'n3-2-1'), { kind: 'success', text: '用户陈述（未独立验证）：[n3-2-1] 进度：已完成 H13 冒烟准备 · 来源 m3' })
checks.equal('不存在条目按 id 直读报错', card.lookupSession(session, searchCard, 'read', 'nope').kind, 'error')
const collisionCard = {
  ...searchCard,
  items: [...searchCard.items, { id: 'n3-2-1', seq: 3, kind: 'ban', text: '同编号显式条目' }],
}
const collision = card.lookupSession(session, collisionCard, 'read', 'n3-2-1')
checks.check('同编号显式条目与 progress 冲突时报错', collision.kind === 'error' && collision.text.includes('多个当前条目'))
checks.equal('空查找文本报错', card.lookupSession(session, searchCard, 'find', '').kind, 'error')
checks.equal('超过 200 字的查找文本报错', card.lookupSession(session, searchCard, 'find', 'x'.repeat(201)).kind, 'error')
const historySession = { id: 's1', header: { id: 's1' }, seq: 5, inheritedEventCount: 0, eventAt: (seq) => (seq === 3 ? userEvent(3, '请只修改 a.js。') : undefined) }
checks.equal('按 m<seq> 读取用户原话', card.lookupSession(historySession, emptyCard, 'read', 'm3'), { kind: 'success', text: '[m3] 原话记录（不代表当前要求）：请只修改 a.js。' })
checks.equal('m<seq> 落在继承前缀时不读取', card.lookupSession({ ...historySession, inheritedEventCount: 4 }, emptyCard, 'read', 'm3').kind, 'error')
const pinLookupCard = { ...emptyCard, items: [{ id: 'p5', seq: 5, kind: 'ban', text: '不要修改 readme' }] }
const pinFound = card.lookupSession(session, pinLookupCard, 'find', 'readme', [{ seq: 5, text: '不要修改 readme' }])
checks.check('匹配固定条目时给出取消序号', pinFound.kind === 'success' && pinFound.text.includes('当前取消序号 1，请先在原会话核对 p5'), pinFound.text)

checks.summary()
