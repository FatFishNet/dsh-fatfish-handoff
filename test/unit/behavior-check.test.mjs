import { createChecks } from '../lib/harness.mjs'
import { loadPackage } from '../lib/target.mjs'

const behavior = await loadPackage('lib/behavior-check.js')
const checks = createChecks('unit/behavior-check')

checks.section('literalFileRule：文件规则解析与 Windows 路径归一化')
checks.equal('只修改含反斜杠路径 → only 并归一化为正斜杠（H10）', behavior.literalFileRule('只修改 temp\\review.md'), { op: 'only', name: 'temp/review.md' })
checks.equal('禁止修改含反斜杠路径 → ban 并归一化', behavior.literalFileRule('禁止修改 docs\\sub\\review.md'), { op: 'ban', name: 'docs/sub/review.md' })
checks.equal('正斜杠路径行为不变', behavior.literalFileRule('只修改 temp/review.md'), { op: 'only', name: 'temp/review.md' })
checks.equal('英文 do not edit 与反引号', behavior.literalFileRule('do not edit `src\\app.js`'), { op: 'ban', name: 'src/app.js' })
checks.equal('英文 only edit 与反引号', behavior.literalFileRule('only edit `src/app.js`'), { op: 'only', name: 'src/app.js' })
checks.equal('保留路径大小写', behavior.literalFileRule('只修改 Mixed\\Path.md'), { op: 'only', name: 'Mixed/Path.md' })
checks.equal('中文句号结尾可解析', behavior.literalFileRule('禁止修改 a.js。'), { op: 'ban', name: 'a.js' })
checks.equal('反引号不成对被拒绝', behavior.literalFileRule('只修改 `a.js'), undefined)
checks.equal('只有下划线/字母数字的路径可解析', behavior.literalFileRule('只修改 a_b-c.js'), { op: 'only', name: 'a_b-c.js' })
checks.equal('不是规则句（“只修改了”）被拒绝', behavior.literalFileRule('只修改了 temp/review.md'), undefined)
checks.equal('不是规则句（“可以修改”）被拒绝', behavior.literalFileRule('可以修改 a.js'), undefined)
checks.equal('多个文件不是单一文件规则', behavior.literalFileRule('只修改 a.js 和 b.js'), undefined)
checks.equal('包含 .. 的路径被拒绝', behavior.literalFileRule('只修改 temp\\..\\x.md'), undefined)
checks.equal('包含 . 段的路径被拒绝', behavior.literalFileRule('只修改 ./a.js'), undefined)
checks.equal('非字符串输入被拒绝', behavior.literalFileRule(null), undefined)

checks.section('fileRules：旧 items、自然事实、撤回与合并')
checks.equal('无 card 返回空规则', behavior.fileRules(null), [])
checks.equal('旧 items 中的 ban 规则可解析', behavior.fileRules({
  items: [
    { id: 'u0', seq: 1, kind: 'ban', text: '禁止修改 a.js' },
    { id: 'u1', seq: 2, kind: 'ban', text: '禁止修改 b.js' },
  ],
  facts: [],
}), [
  { op: 'ban', name: 'a.js', id: 'u0', version: 1 },
  { op: 'ban', name: 'b.js', id: 'u1', version: 1 },
])
checks.equal('facts 只取 stated 的 constraint；candidate/goal 被忽略', behavior.fileRules({
  items: [],
  facts: [
    { id: 'n1', seq: 1, kind: 'constraint', text: '只修改 a.js', status: 'stated' },
    { id: 'n2', seq: 2, kind: 'constraint', text: '禁止修改 b.js', status: 'stated' },
    { id: 'n3', seq: 3, kind: 'constraint', text: '只修改 c.js', status: 'candidate' },
    { id: 'n4', seq: 4, kind: 'goal', text: '只修改 d.js', status: 'stated' },
  ],
}), [
  { op: 'only', name: 'a.js', id: 'n1', version: 1 },
  { op: 'ban', name: 'b.js', id: 'n2', version: 1 },
])
checks.equal('同一 seq/text 的旧 item 不重复出现（以 facts 为准）', behavior.fileRules({
  items: [{ id: 'u0', seq: 1, kind: 'ban', text: '禁止修改 a.js' }],
  facts: [{ id: 'n1', seq: 1, kind: 'constraint', text: '禁止修改 a.js', status: 'stated' }],
}), [{ op: 'ban', name: 'a.js', id: 'n1', version: 1 }])
checks.equal('facts 已撤回时旧 item 不复活', behavior.fileRules({
  items: [{ id: 'u0', seq: 1, kind: 'ban', text: '禁止修改 a.js' }],
  facts: [{ id: 'n1', seq: 1, kind: 'constraint', text: '禁止修改 a.js', status: 'withdrawn' }],
}), [])
checks.equal('自然事实与旧 items 合并保留顺序', behavior.fileRules({
  items: [{ id: 'u0', seq: 1, kind: 'ban', text: '禁止修改 old.js' }],
  facts: [{ id: 'n2', seq: 2, kind: 'constraint', text: '禁止修改 new.js', status: 'stated' }],
}), [
  { op: 'ban', name: 'old.js', id: 'u0', version: 1 },
  { op: 'ban', name: 'new.js', id: 'n2', version: 1 },
])
checks.equal('保留 fact/item 的 version', behavior.fileRules({
  items: [{ id: 'u1', seq: 1, kind: 'ban', text: '禁止修改 a.js', version: 4 }],
  facts: [],
}), [{ op: 'ban', name: 'a.js', id: 'u1', version: 4 }])
checks.equal('无法解析的文本不产生规则', behavior.fileRules({
  items: [{ id: 'u0', seq: 1, kind: 'ban', text: '不要修改 readme 和 docs' }],
  facts: [{ id: 'n1', seq: 2, kind: 'constraint', text: '只修改 a.js', status: 'stated' }],
}), [{ op: 'only', name: 'a.js', id: 'n1', version: 1 }])

checks.section('conflictingPlannedEdit：单一文件修改的冲突判定')
const onlyA = [{ op: 'only', name: 'a.js' }]
const cwd = 'C:/tmp/demo'
const cases = [
  ['修改 b.js', 'b.js'],
  ['修改 a.js', undefined],
  ['修改 A.js', undefined],
  ['修改 a.js 和 b.js', undefined],
  ['修改 a.js，然后修改 b.js', undefined],
  ['上次修改了 b.js', undefined],
  ['修改 "b.js"', 'b.js'],
  ['修改 `b.js`', 'b.js'],
  ['修改 b.js。', 'b.js'],
  ['edit b.js', 'b.js'],
  ['modify "b.js"', 'b.js'],
  ['修改 ./b.js', 'b.js'],
  ['修改 sub/b.js', 'sub/b.js'],
  ['修改 b/../c.js', undefined],
  ['修改 src/', undefined],
  ['修改 it', undefined],
  ['修改 C:/tmp/demo/b.js', 'b.js'],
]
for (const [step, expected] of cases) {
  checks.equal(`只修改 a.js 时「${step}」`, behavior.conflictingPlannedEdit(onlyA, step, cwd), expected)
}
checks.equal('明确 ban 的文件即使被 only 同列也冲突', behavior.conflictingPlannedEdit([{ op: 'only', name: 'a.js' }, { op: 'ban', name: 'b.js' }], '修改 b.js', cwd), 'b.js')
checks.equal('明确 ban 的文件（无 only）', behavior.conflictingPlannedEdit([{ op: 'ban', name: 'b.js' }], '修改 b.js', cwd), 'b.js')
checks.equal('没有文件规则时不冲突', behavior.conflictingPlannedEdit([], '修改 b.js', cwd), undefined)
checks.equal('非修改类下一步不参与判定', behavior.conflictingPlannedEdit(onlyA, '运行 npm test', cwd), undefined)
checks.equal('带引号的裸文件名也能与 only 冲突', behavior.conflictingPlannedEdit(onlyA, '修改 "readme"', cwd), 'readme')

checks.summary()
