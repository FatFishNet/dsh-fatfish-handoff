import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const handoff = await loadPackage('lib/handoff-check.js')
const core = await loadPackage('lib/core.js')
const checks = createChecks('unit/handoff-check')

const names = ['任务来源', '目标与完成标准', '进度盘点', '关键决策', '涉及文件', '已知坑', '当前卡点', '下一步', '约束', '复跑命令', '代码状态']
const marker = '<!-- dsh-fatfish-handoff-end:abcd1234 -->'
const oldMarker = 'ctx-guard-end:abcd1234'

function makeDoc({ omit = [], sub = false, pins = [], after = [], endMarker = marker, header = ['用途：测试。', '当前最重要的事实：测试。'] } = {}) {
  const lines = [...header]
  names.forEach((name, index) => {
    if (omit.includes(index + 1)) return
    lines.push('', `## ${index + 1}. ${name}`, '测试正文。')
    if (sub && index === 9) lines.push('### 10.1 子标题', '子项。')
    if (index === 8) for (const pin of pins) lines.push('- ' + pin)
  })
  lines.push(...after)
  return lines.join('\n') + '\n' + endMarker + '\n'
}

checks.section('inspectHandoff：结构、标记与修复计划')
checks.equal('合成十一节合格交接单返回 verified', handoff.inspectHandoff(makeDoc(), [], marker), { status: 'verified' })
checks.equal('### 10.1 子标题不破坏分节', handoff.inspectHandoff(makeDoc({ sub: true }), [], marker), { status: 'verified' })
checks.equal('旧结束标记在函数级兼容（传入旧 marker）', handoff.inspectHandoff(makeDoc({ endMarker: oldMarker }), [], oldMarker), { status: 'verified' })
checks.equal('缺少结束标记返回 pending boundary', handoff.inspectHandoff(makeDoc().replace(marker, ''), [], marker), { status: 'pending', detail: 'boundary' })
checks.equal('结束标记重复返回 pending boundary', handoff.inspectHandoff(makeDoc() + marker + '\n', [], marker), { status: 'pending', detail: 'boundary' })
checks.equal('缺少第 11 节返回 pending structure', handoff.inspectHandoff(makeDoc({ omit: [11] }), [], marker), { status: 'pending', detail: 'structure' })
checks.equal('缺少开头两句说明返回 pending structure', handoff.inspectHandoff(makeDoc({ header: ['只为测试。'] }), [], marker), { status: 'pending', detail: 'structure' })
checks.equal('正文含未闭合围栏返回 pending structure', handoff.inspectHandoff(makeDoc({ after: ['```'] }), [], marker), { status: 'pending', detail: 'structure' })
checks.equal('正文中途出现自我纠错残句返回 pending extra', handoff.inspectHandoff(makeDoc({ after: ['等等，我需要重写。'] }), [], marker), { status: 'pending', detail: 'extra' })
checks.equal('标记后附整句自我纠错（可识别草稿旁白）修复为 repair tail', (() => {
  const result = handoff.inspectHandoff(makeDoc().trimEnd() + '\n等等，我需要重写。\n', [], marker)
  return [result.status, result.detail, result.clean?.includes('等等')]
})(), ['repair', 'tail', false])
checks.equal('标记后附无法识别的散文返回 pending extra', (() => {
  const result = handoff.inspectHandoff(makeDoc().trimEnd() + '\n这是额外说明。\n', [], marker)
  return [result.status, result.detail]
})(), ['pending', 'extra'])

checks.equal('缺少固定禁令且不可自动补回返回 pending missing', handoff.inspectHandoff(makeDoc(), [{ text: '不要修改 readme', restore: false }], marker), { status: 'pending', detail: 'missing' })
checks.equal('固定禁令原文存在时 verified', handoff.inspectHandoff(makeDoc({ pins: ['不要修改 readme'] }), [{ text: '不要修改 readme', restore: true }], marker), { status: 'verified' })
const repaired = handoff.inspectHandoff(makeDoc(), [{ text: '不要修改 readme', restore: true }], marker)
checks.equal('固定禁令缺失且可补回时返回 repair pins', [repaired.status, repaired.detail], ['repair', 'pins'])
checks.check('补回的固定禁令插在第 9 节标题之后', repaired.clean?.includes('## 9. 约束\n- 不要修改 readme'))
checks.equal('补回后的 clean 再核验verified', handoff.inspectHandoff(repaired.clean ?? '', [{ text: '不要修改 readme', restore: true }], marker), { status: 'verified' })
checks.equal('safeBan 之外的固定禁令无法自动补回', handoff.inspectHandoff(makeDoc(), [{ text: '不要修改 README.md', restore: true }], marker), { status: 'pending', detail: 'missing' })

checks.section('workspaceLine：本机工作目录真实拦截（H1）')
const cwd = 'D:\\workspace\\demo'
const workspaceCases = [
  ['参考 D:\\workspace\\demo\\file.js', 1],
  ['D:/workspace/demo/file.js', 1],
  ['file:///D:/workspace/demo/file.js', 1],
  ['d:/WORKSPACE/DEMO/a', 1],
  ['前缀D:/workspace/demo，后', 1],
  ['D:/workspace/demo', 1],
  ['D:/workspace/demo2/file.js', 0],
  ['xD:/workspace/demo/file.js', 0],
  ['-D:/workspace/demo', 0],
  ['file://server/D:/workspace/demo/file.js', 0],
]
for (const [line, expected] of workspaceCases) {
  checks.equal(`workspaceLine(${JSON.stringify(line)})`, handoff.workspaceLine(line, cwd), expected)
}
checks.equal('命中时返回所在行号（从 1 计）', handoff.workspaceLine('第一行\n第二行\n参考 D:/workspace/demo/file.js', cwd), 3)
checks.equal('根目录 cwd 不误报', handoff.workspaceLine('D:/x', 'D:\\'), 0)
checks.equal('POSIX cwd 命中', handoff.workspaceLine('/home/u/p/file', '/home/u/p'), 1)
checks.equal('POSIX cwd 不命中嵌入前缀', handoff.workspaceLine('x/home/u/p/file', '/home/u/p'), 0)
checks.equal('POSIX cwd 不命中兄弟目录', handoff.workspaceLine('/home/u/p2/file', '/home/u/p'), 0)
checks.equal('file URL 解码后命中', handoff.workspaceLine('file:///D:/workspace/demo/my%20file.js', cwd), 1)

checks.section('safeBan：可安全复述的固定禁令')
checks.check('可复述的中文禁令', ['不要修改 readme', '禁止发布。', '不要发布', '禁止删除 data', '不要上传', '严禁修改', '不得合并', '不要改文件'].every((text) => handoff.safeBan(text)))
checks.check('可复述的英文禁令', ['do not deploy prod', 'must not edit config', 'don\'t publish'].every((text) => handoff.safeBan(text)))
checks.check('非禁令/不在动作白名单内被拒绝', [
  '可以发布', '不要编写测试', 'do not wait for approval', '不要修改 README.md',
  '不要修改 README 的兼容说明', '禁止使用 token', '不要泄露密码', '不要' + 'x'.repeat(181),
].every((text) => handoff.safeBan(text) === false))
checks.equal('非字符串被拒绝', handoff.safeBan(null), false)

checks.section('admitHandoffReceipts：回执与最终投影绑定')
const receipt = (check, source = {}) => ({
  role: 'user', id: 'r1',
  source: { kind: core.PROBE_SOURCE, form: 'notice', principal: undefined, guardHandoff: check, ...source },
  content: [{ type: 'text', text: '回执' }],
})
const latest = (patch = {}) => ({ id: 'h1', session: 's1', callId: 'w1', status: 'verified', detail: 'reviewed', reviewedMessages: 2, ...patch })
const check = (patch = {}) => ({ id: 'h1', session: 's1', callId: 'w1', status: 'verified', detail: null, ...patch })

const same = handoff.admitHandoffReceipts([receipt(check())], 's1', latest())
checks.equal('id/session/callId 匹配时回执更新为最终状态', [same.length, same[0].source.guardHandoff.status, same[0].source.guardHandoff.detail, same[0].source.guardHandoff.reviewedMessages], [1, 'verified', 'reviewed', 2])
checks.check('回执内容替换为 handoffLabel 文本与禁止重写提示', same[0].content[0].text.includes('模型审核时只对照了写单前最近 2 条用户消息') && same[0].content[0].text.endsWith('未经人工抽验。回复时说明此结果。不要再次写入或另建文件。'))
const mixedBatch = handoff.admitHandoffReceipts([receipt(check()), { source: { kind: 'user' } }], 's1', latest())
checks.equal('同批出现用户消息时丢弃待定回执', mixedBatch.length, 1)
checks.check('丢弃的是回执，用户消息保留', mixedBatch[0].source?.kind === 'user' && !mixedBatch[0].source?.guardHandoff)
checks.equal('无 latest 时丢弃回执', handoff.admitHandoffReceipts([receipt(check())], 's1', null).length, 0)
checks.equal('id 不匹配时丢弃回执', handoff.admitHandoffReceipts([receipt(check())], 's1', latest({ id: 'h2' })).length, 0)
checks.equal('callId 不匹配时丢弃回执', handoff.admitHandoffReceipts([receipt(check())], 's1', latest({ callId: 'w2' })).length, 0)
checks.equal('session 不匹配时丢弃回执', handoff.admitHandoffReceipts([receipt(check())], 's2', latest()).length, 0)
checks.equal('带 principal 的回执不被采信', handoff.admitHandoffReceipts([receipt(check(), { principal: 'peer' })], 's1', latest()).length, 0)
checks.equal('非 notice 的回执不被采信', handoff.admitHandoffReceipts([receipt(check(), { form: 'other' })], 's1', latest()).length, 0)
const pending = handoff.admitHandoffReceipts([receipt(check({ status: 'pending' }))], 's1', latest({ status: 'verified' }))
checks.equal('投影未验证时不能把 pending 回执升级为 verified', [pending[0].source.guardHandoff.status, pending[0].source.guardHandoff.detail], ['pending', 'reviewed'])
const repairedReceipt = handoff.admitHandoffReceipts([receipt(check({ status: 'repaired' }))], 's1', latest({ status: 'repaired', detail: 'pins' }))
checks.equal('repaired 状态可透传', [repairedReceipt[0].source.guardHandoff.status, repairedReceipt[0].source.guardHandoff.detail], ['repaired', 'pins'])
checks.check('非交接回执消息原样保留', handoff.admitHandoffReceipts([{ role: 'user', source: { kind: 'user' } }], 's1', latest()).length === 1)

checks.summary()
