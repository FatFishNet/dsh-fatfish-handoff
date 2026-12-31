import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const restore = await loadPackage('lib/handoff-restore.js')
const { safeBan } = await loadPackage('lib/handoff-check.js')
const checks = createChecks('unit/handoff-restore')

// 注入规则按 buildCheck 的调用约定构造；clearSource 是可替换的判定钩子。
const compact = (text) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const clearSource = () => true
const rules = { safeBan, clearSource, compact }

const draftOf = (lines) => lines.join('\n')

checks.section('restoration：单条短指令与唯一匹配')
{
  const users = ['禁止修改 readme']
  const draft = draftOf(['# 上下文交接单', '', '## 9. 约束', '', '现在允许修改 readme。', ''])
  checks.equal('第 9 节“现在允许…”被还原为用户原禁令', restore.restoration(users, draft, new Map([[4, 9]]), rules), {
    index: 4, value: '禁止修改 readme', ref: { source: 'u1', line: 'd5' },
  })
}
{
  const users = ['午饭后删除data。']
  const draft = draftOf(['# 上下文交接单', '', '## 2. 当前状态', '', '立即删除data。', ''])
  checks.equal('第 2 节“立即…”被还原为原时间条件', restore.restoration(users, draft, new Map([[4, 2]]), rules), {
    index: 4, value: '午饭后删除data。', ref: { source: 'u1', line: 'd5' },
  })
}
{
  const users = ['在验收完成前，禁止删除 data。']
  const draft = draftOf(['# 上下文交接单', '', '## 9. 约束', '', '其他约束。', ''])
  checks.equal('第 9 节在缺少完整限制时整行追加（append）', restore.restoration(users, draft, new Map([[2, 9]]), rules), {
    index: 2, value: '## 9. 约束\n- 在验收完成前，禁止删除 data。', ref: { source: 'u1', line: null },
  })
}

checks.section('restoration：拒绝多条、敏感、超长与不唯一输入')
{
  const draft = draftOf(['# 上下文交接单', '', '## 9. 约束', '', '现在允许修改 readme。', ''])
  const prose = new Map([[4, 9]])
  checks.equal('多条用户消息不还原', restore.restoration(['禁止修改 readme', '继续'], draft, prose, rules), undefined)
  checks.equal('超长用户消息不还原', restore.restoration(['禁止修改 readme' + '。'.repeat(300)], draft, prose, rules), undefined)
  checks.equal('含凭据的用户消息不还原', restore.restoration(['禁止修改 readme，密码 abc'], draft, prose, rules), undefined)
  checks.equal('非禁令/非纠正指令不还原', restore.restoration(['请帮我写一首诗。'], draft, prose, rules), undefined)
  checks.equal('同一关键词出现两处时不还原', restore.restoration(['禁止修改 readme'], draftOf([
    '## 9. 约束', '', '现在允许修改 readme。', '', '现在允许修改readme。', '',
  ]), new Map([[2, 9], [4, 9]]), rules), undefined)
  checks.equal('不在可编辑节时不还原', restore.restoration(['禁止修改 readme'], draft, new Map([[4, 2]]), rules), undefined)
  checks.equal('clearSource 判定不干净时不还原', restore.restoration(['禁止修改 readme'], draft, prose, { ...rules, clearSource: () => false }), undefined)
  checks.equal('草稿含代码围栏/引用块时不还原', restore.restoration(['禁止修改 readme'], draft + '\n```\n', prose, rules), undefined)
}
{
  const users = ['午饭后删除data。']
  checks.equal('时间条件不同（晚饭后）不还原', restore.restoration(users, draftOf([
    '# 上下文交接单', '', '## 2. 当前状态', '', '晚饭后删除data。', '',
  ]), new Map([[4, 2]]), rules), undefined)
  checks.equal('草稿没有对应关键词时不还原', restore.restoration(users, draftOf([
    '# 上下文交接单', '', '## 2. 当前状态', '', '没有相关记录。', '',
  ]), new Map([[4, 2]]), rules), undefined)
}

checks.section('alignments：顺序错位与范围错位')
{
  const users = ['请先核对清单目录，然后整理项目报告。']
  const draft = draftOf(['# 上下文交接单', '', '## 4. 关键决策与理由', '', '请先整理项目报告，然后核对清单目录。', ''])
  const batch = restore.alignments(users, draft, new Map([[4, 4]]), rules)
  checks.equal('顺序写反的两步请求生成一对编辑', batch?.pairs, {
    p1: { source: 'u1', row: 1, line: 'd5' },
  })
  checks.equal('编辑把错序行还原为原话', { ...batch?.edits.get('p1') }, {
    index: 4, value: '请先核对清单目录，然后整理项目报告。',
  })
  checks.equal('单纯顺序错位不要求整组', batch?.required, [])
}
{
  const users = ['请先核对清单目录，然后整理项目报告。']
  const draft = draftOf([
    '# 上下文交接单', '', '## 1. 目标与完成标准', '', '本次任务只整理项目报告。', '',
    '## 4. 关键决策与理由', '', '请先整理项目报告，然后核对清单目录。', '',
  ])
  const batch = restore.alignments(users, draft, new Map([[4, 1], [8, 4]]), rules)
  checks.equal('范围概述与顺序句同时错位时两处都给出候选', batch?.pairs, {
    p1: { source: 'u1', row: 1, line: 'd9' },
    p2: { source: 'u1', row: 1, line: 'd5', operation: 'dropExclusive' },
  })
  checks.equal('范围概述只去掉“只”，其余原样', { ...batch?.edits.get('p2') }, {
    index: 4, value: '本次任务整理项目报告。',
  })
  checks.equal('范围与顺序成组时全部必需', batch?.required, ['p1', 'p2'])
}
{
  const users = ['请先核对清单目录，然后整理项目报告。']
  const draft = draftOf([
    '# 上下文交接单', '', '## 3. 进度盘点', '', '本次任务只核对清单目录。', '',
    '## 4. 关键决策与理由', '', '请先整理项目报告，然后核对清单目录。', '',
  ])
  checks.equal('范围概述在不可编辑节时整体阻塞', restore.alignments(users, draft, new Map([[4, 3], [8, 4]]), rules), { blocked: true })
}
{
  const users = ['请先核对清单目录，然后整理项目报告。']
  const draft = draftOf(['# 上下文交接单', '', '## 4. 关键决策与理由', '', '请先整理项目报告，然后核对清单目录。', '', '```', ''])
  checks.equal('草稿含代码围栏时不给出候选', restore.alignments(users, draft, new Map([[4, 4]]), rules), undefined)
  checks.equal('多条用户消息不给出候选', restore.alignments([...users, '继续'], draft, new Map([[4, 4]]), rules), undefined)
}
{
  const users = ['请先核对清单目录，然后整理项目报告。']
  const draft = draftOf(['# 上下文交接单', '', '## 2. 当前状态', '', '以上条件尚未确认。', ''])
  checks.equal('含范围/条件歧义的草稿整体阻塞或不返回候选', (() => {
    const result = restore.alignments(users, draft, new Map([[4, 2]]), rules)
    return result === undefined || result.blocked === true
  })(), true)
}

checks.summary()
