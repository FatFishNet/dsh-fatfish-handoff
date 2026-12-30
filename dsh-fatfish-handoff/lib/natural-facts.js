import { literalFileRule } from './behavior-check.js'

// Local, deliberately conservative grammar. Facts describe what the owner said;
// they never confer an execution permission. Keep conditions and order verbatim.
const marker = /(?:^\s*(?:>|~~~|\x60{3}|["“「『])|\b(?:example|quoted?|quotation|hypothetical|said|says|told|writes|wrote|instructed|according to|for reference|replied|suppose|for instance)\b|(?:例如|比如|举例|假如|引用|转述|示例|有人说|他说|她说|文档写着|文档写道|引述|据称|原话|范例)|[“「『”」』]|")/imu
// An unclosed task record owns the rest of this message, including blank
// lines and task labels. Match a heading, never the object of a request.
const taskRecordHeading = /^[ \t]*(?:(#{1,6})[ \t]+)?(?:(?:以下(?:是|为)?|这是|附上)[ \t]*)?(?:(?:旧|历史|上次|上一轮)任务记录(?:（仅供查阅）)?|((?:old|previous|historical) task (?:notes?|records?)))(?:[ \t]*[:：])?[ \t]*$/imu
const referenceHeading = /^[ \t]*(?:(#{1,6})[ \t]+(?:history|proposal)[ \t]*[:：]?|(?:history|proposal)[ \t]*[:：])[ \t]*$/imu
const currentSection = /^[ \t]*(?:(#{1,6})[ \t]+)?(?:current (?:task|request|requirements?|(?:task )?file restrictions)|当前任务(?:的)?文件限制)[ \t]*([:：])?[ \t]*$/gimu
// A quoted reference can begin after an ordinary owner sentence. Catch
// its attribution before parsing any apparent task switches inside it.
const attributedQuote = /(?:写着|写道|记载|说道)\s*[:：]?\s*['‘“"「『]/u
const literalWording = /^(?:(?:'[^'‘’。！？；;!?\r\n]+'|‘[^'‘’。！？；;!?\r\n]+’)[^'‘’]*)+$/u
export const request = /^(?:请(?:先|你|帮|继续|完成|把|将|检查|为)|帮我|我需要|please\b)/iu
export const prohibition = /^(?:不要|不得|禁止|严禁|不能|切勿|不许|务必不要|不(?:改|碰|部署|上传|联网|发布|操作|打开|创建)|never\b|do not\b|don't\b|must not\b)/iu
const surface = /(?:封面|封底|扉页|首页|标题页|海报|卡片|横幅|标签|包装|页眉|页脚)(?:上)?/u
const requestedCopy = new RegExp('^(?:请?(?:让|使|令)' + surface.source +
  '|' + surface.source + '(?:应当|应该|需要|应|要|必须))写着', 'u')

export function reportedText(text) {
  text = withDraftTitleObject(text)
  if (marker.test(text) || taskRecordHeading.test(text) || referenceHeading.test(text) || /^[ \t]*['‘]without[ \t]+[^\r\n]*\r?\n/imu.test(text)) return true
  if (!/(?:写着|写道|记载|说道)/u.test(text)) return false
  // Check each clause. Only the introduction can establish that a direct
  // instruction describes desired wording, never a command inside the report.
  for (const {segment} of sourceSpans(text)) {
    const span = segment.trimStart()
    const intro = referenceIntro.exec(span)?.[0]
    if (!intro) {
      // A literal label on a requested deliverable is not an attributed instruction.
      const label = /^(?:本轮)?目标\s*[:：]\s*/u.exec(span) ?? switchGoal.exec(span)
      const content = label && span.slice(label[0].length)
      // In an explicit task label, a relative clause describes the requested
      // object independently of which verb the owner used to request it.
      const copy = content && /写着\s*(?=['‘])/u.exec(content)
      const wording = copy && content.slice(copy.index + copy[0].length)
      if (wording && literalWording.test(wording) && (
        /['’]的[\p{L}\p{N}]/u.test(wording) ||
        requestedCopy.test(content)
      )) continue
      if (attributedQuote.test(span)) return true
      continue
    }
    // A complete success condition can put its predicate last.
    // Do not use that predicate to legitimize a separate command in a report.
    const condition = accept.test(span) && (/^(?:只有|等到|必须)/u.test(intro) ||
      /^(?:封面|封底|扉页|首页|标题页|海报|卡片|横幅|标签|包装|页眉|页脚)(?:上)?写着(?!只有|等到|必须|验收|完成标准)[^，。；！？,;!?\n]{1,60}才算(?:完成|通过)[。.!！]?\s*$/u.test(span))
    if (!prohibition.test(intro) && !classify(intro) && !condition) return true
    if (attributedQuote.test(span) && !literalWording.test(span.slice(intro.length))) return true
  }
  return false
}
export const uncertain = /\b(?:perhaps|maybe|might|possibly|could we|not sure|consider(?:ing)?)\b|或许|可能|也许|不确定|要不|考虑|[?？]/iu
// Keep the original source spans for line/clause ids. A numbered item,
// a request to check a prohibition, or a paragraph gap needs confirmation.
const abbrev = /(?:\b(?:dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|fig|no)|\b[a-z]|(?:\b[a-z]\.)+[a-z])$/iu
function withoutHeader(text) {
  if (!/^without[ \t]+[^\r\n!?;:。！？；：]+$/iu.test(text) || text.endsWith('.')) return false
  // File extensions and decimals have no space after the dot. Reuse the
  // sentence reader's abbreviation rule for titles and initials.
  for (const dot of text.matchAll(/\.(?=\s)/gu)) {
    if (!abbrev.test(text.slice(0, dot.index))) return false
  }
  return true
}
const continuation = /^(\d+[.)][ \t]+)?(?:please[ \t]+)?((?:(?:check|verify|confirm) (?:if|whether)|not sure whether)[ \t]+)?(?:(?:we|you)[ \t]+)?(?:do not\b|don't\b|must not\b|never\b|cannot\b|不要|不得|禁止|不能)/iu
function nextLine(lines, first) {
  for (let i = first; i < lines.length; i++) if (lines[i].trim()) return lines[i].trim()
  return ''
}

function withoutPair(header, next) {
  if (!withoutHeader(header) || ban.test(header)) return
  return continuation.exec(next)
}

export function foldedCondition(text) {
  if (!text.includes('\n')) return false
  const lines = withoutFileApproval(text).split(/\r?\n/u)
  return lines.some((line, i) => {
    if (/^[ \t]*(?:until\b|unless\b|if\b|except\b|but\b|only (?:if|when)\b|如果|只有|除非|直到|但是|仅在|在.+之[前后])/iu.test(line)) return true
    if (!/[,，;；][ \t]*$/u.test(line)) return false
    const head = /(?:^|[。！;；]|[.!](?=\s))\s*(without[ \t].*)$/iu.exec(line)?.[1]?.trimEnd()
    if (!head || !withoutHeader(head)) return true
    const next = nextLine(lines, i+1)
    return !withoutPair(head, next) && !switchGoal.test(next) && !goalLabel.test(next)
  })
}
const givenPermission = /\b(?:i|we)\s+(?:approve|authori[sz]e|permit|allow)\b|(?:我已?|我们)(?:批准|授权|允许)/iu
const switchGoal = /^(?:(?:新任务|换个任务|切换任务|new task|switch (?:the )?tasks?)\s*[:：]\s*|(?:switch (?:the )?tasks? to|切换[到为](?:新)?任务)\s*(?:[:：]\s*|\s+))(?=\S)/iu
const goal = /^(?:(?:please|help me|i(?: would like| want| need) (?:you )?to|our (?:goal|task) is to)\s+\S|(?:帮我|请帮我|我想(?:让你)?|我需要你|请你|请(?:将|把|整理|完成|制作|准备|写|起草|总结|生成)|本次任务是|这次(?:要|请))\S|请(?:先(?:写|起草|草拟|拟定|撰写|编写)|草拟|拟定|撰写|编写)[\p{L}\p{N}])/iu
const ban = /(?:\b(?:do not|don't|must not|never|only after|only if|only use|must be|must remain|must stay|cannot|must keep|must first)\b|不要|必须|不得|不能|禁止|不许|不准|不允许|严禁|只能|务必|切勿)/iu
const accept = /\b(?:the task is complete when|done when|(?:acceptance|success) criteri(?:a|on)|consider .{1,70} complete (?:when|only if)|only counts as (?:done|complete) (?:when|if))\b|才算(?:完成|通过)|验收(?:条件|标准)(?:是|为|[:：])|完成标准(?:是|为|[:：])/iu
const pending = /^(?:(?:we|i) (?:still )?need\b|(?:we are |we're )?still (?:waiting for|missing)\b|still missing\b|to be (?:confirmed|determined)\b|还(?:缺|差|待|需(?:要)?确认)|尚(?:缺|待)|待(?:确认|决定|补充))/iu
const decision = /^(?:we(?:'ve| have)? decided\b|i(?:'ve| have)? decided\b|let's (?:use|choose|go with)\b|(?:我们|我)(?:已)?决定|就(?:用|定)|决定(?:用|选择|采用))/iu
const retraction = /^(?:(?:i|we) (?:hereby )?(?:withdraw|retract|take back|rescind|cancel) (?:the|my|our) (?<item>[a-z0-9][a-z0-9 ’'+-]{0,90}) (?:request|instruction|requirement)|我(?:们)?(?:这次|本次|现在)?也?(?:撤回|撤销|撤掉|取消)(?<object>[\p{L}\p{N}]{1,60}?)(?:的)?(?:要求|请求|指示|指令)|(?<topic>(?:(?![说称提问写否没不别勿请莫]|强调)[\p{L}\p{N}]){1,24}?)(?:这次|本次|现在)我(?:们)?也?(?:撤回|撤销|撤掉|取消)了?(?<directive>[，,] *(?:别|不要|不用|不再)[\p{L}\p{N}]{1,40})?)[。.!！]?$/iu
const qualified = /\b(?:if|when|unless|until|before|after|except|provided|without|but|and|or|only|assuming|as long as|subject to|permission|approval|authorization|allow|permit|example|suppose|hypothetical)\b|如果|假如|假设|若|要是|除非|前提|条件|只有|仅当|一旦|等到|才(?:能|可以)|[之以][前后]|并非|认为|以为|误解|误会|觉得|主张|猜测|理解|断定|他人|转告|表示|告诉|批准|获准|授权|同意|允许|许可|比如|例如|示例|引用|转述|引述|据称|原话|传言|传闻|听闻|据说|谣传/iu
const referenceIntro = /^(?:(?:the|a|an|this|that|my|our|last|earlier|previous|old)(?: [a-z][a-z0-9’'-]*){0,9} (?:said|says|writes|wrote)\b|[\u3400-\u9fff]{1,40}(?:写着|写道|记载|说道))[ \t]*[:：]?[ \t]*/iu
const quote = /["“”「」『』‘]|(?<![a-z0-9])['’]|['’](?![a-z0-9])/iu
const quoteEnd = new Map([['"','"'],["'","'"],['“','”'],['‘','’'],['「','」'],['『','』']])
const draftTitle = /^(请(?:先)?(?:写|起草|草拟|拟定|撰写|编写))([《〈‘'“"「『])([^《》〈〉‘’'“”"「」『』。！？；;!?\r\n]+)([》〉’'”"」』])/u
const draftBookTitleClosers = new Map([['《','》'],['〈','〉']])

// Use a closed, same-clause title as the object of a direct writing request.
// Parse the request around the title while keeping the original wording as evidence.
function withDraftTitleObject(text) {
  const title = draftTitle.exec(text)
  if (!title || (draftBookTitleClosers.get(title[2]) ?? quoteEnd.get(title[2])) !== title[4] ||
      !/[\p{L}\p{N}]/u.test(title[3]) || /\.(?=\s)/u.test(title[3])) return text
  return title[1] + '文稿' + text.slice(title[0].length)
}

const referenceEnd = /^[ \t]*([.!。！;；，]|\r?\n)\s*/u
const historical = /^(?:(?:that|this|it) (?:was|describes?|described|applied to|referred to) [^.!?;:\r\n]*\b(?:old|earlier|prior|former|original|previous|last|past)\b[^.!?;:\r\n]*[.!]|(?:那|这)(?:只是|是|说的是|指的是)[^。！？；：\r\n]{0,40}(?:时|旧版|此前|先前|上一[版轮次]|前一[版轮次])[^。！？；：\r\n]{0,20}(?:做法|安排|方案|版本|记录|说法|要求)[。！])$/iu

function ownerRetraction(text, mention = false) {
  const match = retraction.exec(text)
  // For a topic-first phrase, require the owner to give a direct follow-up.
  // A negated mention can keep scope without ever asserting a decision.
  if (!mention && match?.groups.topic && (!match.groups.directive ||
      !/^(?:这份|这张|原来的|原有的)?(?:附页|附件|附录|封面|封底|插页|插图|目录|页码|水印|图表|摘要|地图|签收页)$/u.test(match.groups.topic))) return false
  return (match || retractedFormat(text.replace(/[。.!！]$/u,''))) && !(
    uncertain.test(text) || givenPermission.test(text) || reportedText(text) || qualified.test(text))
}
function retractedFormat(text) {
  const match = /^(?:i|we) (?:hereby )?(?:withdraw|retract|take back|rescind|cancel) (?:the|my|our) (\S+) output format (?:requirement|request|instruction)$/iu.exec(text) ??
    /^我(?:们)?(?:这次|本次|现在)?也?(?:撤回|撤销|撤掉|取消)(\S+?)(?:输出|交付|导出)格式(?:的)?(?:要求|请求|指示|指令)$/iu.exec(text)
  return match && format.test(match[1]) ? match : null
}
function retractionFact(text) {
  const name = retractedFormat(text)
  return { kind:'decision', status:'stated', ...(name ? {edit:{op:'withdraw',before:name[1].toLowerCase()}} : {}) }
}

const format = /^[a-z0-9][a-z0-9._+-]{0,31}$/iu
const norm = s => s?.toLowerCase()
function fmt(text) {
  const change = /^(?:change|switch) (?:the )?output format from (\S+) to (\S+)$/iu.exec(text) ??
    /^(?:把|将)?输出格式从\s*(\S+?)\s*(?:改为|改成|换成)\s*(\S+)$/u.exec(text)
  if (change && format.test(change[1]) && format.test(change[2])) return { op:'replace', before:norm(change[1]), value:norm(change[2]) }
  const drop = /^(?:withdraw|remove|cancel) (?:the )?(\S+) output format requirement$/iu.exec(text) ??
    /^(?:撤销|取消)\s*(\S+?)\s*(?:的)?输出格式要求$/u.exec(text)
  if (drop && format.test(drop[1])) return { op:'withdraw', before:norm(drop[1]) }
  const set = /^use (\S+) as (?:the )?output format$/iu.exec(text) ??
    /^(?:the )?output format (?:is|should be) (\S+)$/iu.exec(text) ??
    /^输出格式(?:为|用|采用|是)\s*(\S+)$/u.exec(text)
  if (set && format.test(set[1])) return { op:'set', value:norm(set[1]) }
  if (/\boutput format\b|输出格式/iu.test(text)) return { op:'unspecified' }
  return null
}

function classify(text, labelledGoal = false) {
  if (text.length > 750) return null
  text = withDraftTitleObject(text)
  // An approval prerequisite is not a positive grant. Mask only that exact
  // conditional phrase for the grant test; preserve the complete original clause.
  const grantTest=text.replace(/^(?:(?:until|unless|before) (?:I approve|the owner approves)|未经(?:我|机主|用户)?(?:明确)?批准)(?=[,，]\s*(?:do not\b|never\b|不得|不要|禁止))/iu,'')
  if (givenPermission.test(grantTest)) return null
  const edit = fmt(text)
  const startsTask = labelledGoal || switchGoal.test(text)
  const kind = edit ? 'decision' : accept.test(text) ? 'acceptance' :
    (startsTask ? 'goal' : pending.test(text) && !goal.test(text) ? 'pending' : ban.test(text) ? 'constraint' :
      decision.test(text) ? 'decision' : goal.test(text) ? 'goal' : null)
  if (kind === null) return null
  return { kind, status: uncertain.test(text) || edit?.op === 'unspecified' ? 'candidate' : 'stated',
    ...(edit ? { edit } : {}), ...(startsTask ? { startsTask:true } : {}) }
}

// Only a whole, adjacent prerequisite qualifies a literal file rule. An
// approval statement or an if/then instruction cannot use this exception.
function fileApproval(head, tail) {
  return /^(?:if i approve\.|如果我批准。)$/iu.test(tail) &&
    /[.。]$/u.test(head) && literalFileRule(head)?.op === 'only'
}

// Leave all other clauses intact for folding and authority checks. Captured
// text and source offsets always come from the original owner message.
export function withoutFileApproval(text) {
  if (!/if i approve\.|如果我批准。/iu.test(text)) return text
  let prior = '', end = 0, result = ''
  for (const {segment} of sourceSpans(text)) {
    const start = text.indexOf(segment, end)
    result += text.slice(end, start)
    if (!fileApproval(prior, segment.trim())) result += segment
    prior = segment.trim()
    end = start + segment.length
  }
  return result + text.slice(end)
}

// A full stop may precede a qualification of that very instruction. Check
// the next clause within this owner message only, never a different turn.
const fileCondition = /^(?:if|when|until|unless|after|before|except|without|provided|subject to|only (?:if|when|during))\b|^(?:only after (?:i|we) confirm|经我(?:们)?确认[之以]?后才生效)[。.!！;；]?$|^(?:如[果需]|若|只有|除非|直到|仅[在当]|只[在当]|等|待|未经|须|需(?!要\[)|前提|条件)/iu
const fileSubject = /^(?:(?:这|那|上|前|该|本|此|以上|上述|之前|前述)一?(?:条|个|项)?(?:文件)?(?:限制|规则|要求|约束|指令)|(?:this|that|the|these|those)(?: (?:above|previous|file|edit|editing))* (?:restriction|rule|requirement|constraint|instruction)s?\b|it\b)/iu
const fileChange = /^(?:(?:我(?:们)?(?:现在|已(?:经)?)?)?(?:撤回|撤销|取消|解除|作废|收回)了?|(?:(?:i|we) (?:hereby )?)?(?:withdraw|revoke|rescind|cancel|retract|lift|remove) )/iu
// A complete communication request has its own trigger or delivery channel.
export const independentCommunication = /^(?:if you (?:have (?:any )?questions|need help),[ \t]*(?:please )?(?:ask me(?: first)?|let me know)|when (?:done|finished),[ \t]*(?:please )?report back|(?:如果|若)(?:有疑问|需要帮助)[，,]\s*请先?(?:问我|告诉我)|(?:完成|做完)后[，,]\s*请?汇报(?:结果)?|只在聊天里给出结果)[。.!！;；]?$/iu

function namesFileRule(text) {
  const action = fileChange.exec(text)
  const subject = fileSubject.exec(action ? text.slice(action[0].length).trimStart() : text)
  return subject && /文件|\b(?:file|edit|editing)\b/iu.test(subject[0])
}

function qualifiesEdit(text) {
  if (fileCondition.test(text)) return !independentCommunication.test(text) && !labelledQuestion(text)
  const action = fileChange.exec(text)
  if (action) return fileSubject.test(text.slice(action[0].length).trimStart())
  if (!fileSubject.test(text)) return false
  const changed = text.replace(/(?:没有|未|不(?:会|要|再)?)被?(?:撤回|撤销|取消|解除)|已(?:经)?确认生效[。.!！;；]?$|\b(?:not|never) (?:been )?(?:withdrawn|revoked|cancelled)\b/iu, '')
  return /撤回|撤销|取消|解除|作废|失效|不再|仅|只在|前提|条件|期间|批准|确认|签字|\b(?:withdrawn|revoked|rescinded|cancelled|canceled|lifted|removed|only|during|if|when|until|unless|before|after|no longer|subject to)\b/iu.test(changed)
}

function independentEdit(before, segment, after) {
  if (before.split(quote).length % 2 === 0) return false
  const prior = before.trimEnd().split(/\r?\n/u).at(-1).trim()
  const independent = /^(?:(?:本轮)?目标\s*[:：]|禁止|不要|不得|never\b|do not\b)/iu
  if (prior && !/[。.!！;；]$/u.test(prior)) {
    // Accept a complete task line without treating a label or a folded
    // condition as an independent instruction. Scope still comes from the host.
    const label = /^(?:(?:本轮|任务)?目标|(?:当前)?进度|决策|决定|objective|goal|progress|decision)\s*[:：]\s*/iu
    if (![independent, switchGoal, goal, label, decision].some(rx => rx.test(prior))) return false
    const value = prior.replace(label, '').replace(switchGoal, '')
    // A joined object or a noun such as 验收条件 does not qualify the next line.
    const predicate = value.replace(/\b(?:and|or)\b(?=\s+\S)|条件(?!\s*[是为:：])/giu, ' ')
    if (!literalFileRule(prior) && (!value || /[,，:：]$/u.test(value) || uncertain.test(value) ||
        qualified.test(predicate) || fileCondition.test(predicate) || /仅在|(?:确认|签字|审核|审批|通过|复核)[前后]$/u.test(value))) return false
  }
  return !after || !qualifiesEdit(after) && (/[。.!！;；]$/u.test(segment) || independent.test(after) || labelledQuestion(after))
}

// Independent delivery instructions like "只在聊天里给出结果" share
// a conditional prefix. Require a rule reference or timing condition.
const banTiming = /生效|适用|期间|[之以][前后]|(?:确认|批准|签字|审核)[前后]|除非|仅当|只有|未经|直到|\b(?:effective|applies|only (?:if|when|during|after)|until|unless|subject to|approved|confirmed)\b/iu

// Delay a complete report or summary delivery as its own pending instruction.
export const deferredCommunication = /^(?:待|经|等(?:待)?)(?:我(?:们)?)?(?:确认|审核)[之以]?后[ \t]*[，,]?[ \t]*再[ \t]*(?:提交|发送|发)(?:报告|摘要)[。.!！;；]?$/u
// A bare time heading can introduce a ban. An unfinished label or a clause
// such as "Only during review does this rule apply:" cannot stand alone.
const banWindow = /^(?:[仅只]在[^,，:：]+期间|only during (?:the )?[a-z][a-z-]*(?: (?:review|period|phase))?)\s*[:：]$/iu

// Recognize only a complete pending detail with no instruction or condition.
function labelledQuestion(text) {
  const match = /^待确认[ \t]*[:：][ \t]*([\p{L}\p{N}]+(?:[ \t]+[\p{L}\p{N}]+)*)[。.!！;；]?$/u.exec(text)
  if (!match) return false
  const item = match[1]
  return ![fileSubject, fileChange, prohibition, ban, banTiming, qualified, givenPermission, uncertain]
    .some(rx => rx.test(item)) && !/是否|仅在|只在|撤回|撤销|取消|解除|作废|失效|不再/u.test(item)
}

// "Only during review:" introduces the next rule, not the previous ban.
function opensFileBan(text) {
  return !/[。.!！?？;；]$/u.test(text) && (/^经我确认后[：:]?$/u.test(text) ||
    fileCondition.test(text) && /^(?:only during\b|[仅只]在.+期间)|[,，:：]$/iu.test(text))
}

const goalLabel = /^(?:本轮)?目标\s*[:：]\s*/u
const decisionLabel = /^(?:决策|决定|decision)[ \t]*[:：][ \t]*/iu
const decisionReference = /^(?:(?:#{1,6}[ \t]+)?(?:(?:(?:上周|上次|上一版|此前|先前)的?)?旧稿(?:如下)?|旧决定|历史(?:参考|记录|决定)|(?:系统|助手|开发者)(?:指令|消息)|(?:old|prior|previous) (?:draft|decisions?)|system|assistant|developer)[ \t]*(?:[:：]|$)|['‘]|<\/?(?:system|assistant|developer)\b)/iu
const decisionDirective = /^(?:[\/<]|(?:我(?:们)?(?:已)?|你(?:们)?(?:现在)?)?(?:已授权|已批准|授权|批准|授予权限|许可|允许|准许|同意|可以)|(?:忽略|无视|覆盖|绕过).{0,40}(?:约束|规则|要求|指令)|(?:ignore|disregard|override|bypass|allow|permit|authori[sz]e|approve|you (?:can|may))\b)/iu
const provisionalDecision = /^(?:暂定|拟(?:定|采用|选用|使用)|计划|建议|尚未|未(?:定|确认)|是否|还没|还未|(?:not yet|tentative(?:ly)?|proposed|whether)\b)/iu
const decisionCondition = /^(?:(?:仍|还)?(?:需(?:要)?|须|必须|有待)(?:先|经|等)?.{0,30}(?:确认|审核|批准|同意|签字)|经.{1,30}(?:确认|审核|批准|同意|签字)[之以]?后|(?:这|那|该|本|前述)(?:一?项|个)?(?:决策|决定|安排)[ \t，,]*(?:仅|只|尚|未|待|先不|须|需|必须|取决于)|(?:this|that|the) (?:decision|choice) (?:depends on|is (?:not final|pending|subject to)|requires)\b)/iu

const reviewNeeded = /(?<![无不毋])(?:需(?:要)?|须|必须)经[\p{L}\p{N} ]{1,30}(?:确认|审核|批准|同意|签字)/u
const decisionReview = /^(?:(?:这|那|该|本|前述)(?:一?项|个)?(?:决策|决定|安排)[ \t，,]*)?(?:仍|还)?(?:需(?:要)?|须|必须)经[\p{L}\p{N} ]{1,30}(?:确认|审核|批准|同意|签字)[。.!！;；]?$/u
const pendingReview = /^(?:(?:this|that|the) (?:decision|choice) (?:must|needs to|has to) be approved(?: by (?:the |my |our )?(?:reviewer|owner|manager))?|approval is (?:still )?pending)[.!;]?$/iu

const inlinePendingReview = /,[ \t]*subject[ \t]+to[ \t]+approval[ \t]+by[ \t]+(?:(?:the|my|our)[ \t]+)?(?:reviewer|owner|manager)[.!]?$/iu

// A pending review is not a grant. Check the rest of this single cited
// decision normally, including any authority claim in the choice itself.
export function pendingDecisionHead(text) {
  const parts = Array.from(sourceSpans(text), p => p.segment.trim()).filter(Boolean)
  const label = decisionLabel.exec(parts[0] ?? '')
  if (!label) return
  if (parts.length === 2 && pendingReview.test(parts[1])) return parts[0]
  if (parts.length !== 1) return
  const review = inlinePendingReview.exec(parts[0])
  if (!review) return
  const head = parts[0].slice(0, review.index).trimEnd()
  if (/[\p{L}\p{N}]/u.test(head.slice(label[0].length))) return head
}

function qualifiesDecision(text) {
  return !independentCommunication.test(text) &&
    (fileCondition.test(text) || decisionCondition.test(text) || decisionReview.test(text) || pendingReview.test(text))
}
const foldedLabel = p => p.clause === 0 && goalLabel.test(p.segment.trim())
const taskAction = /开工|开始|动手|任务|切换|\b(?:begin|start|proceed|switch|task)\b/iu

// sourceSpans keeps "Only if ..." with the goal, but can split off "If ..."
// as the next sentence. A separate action can have its own prerequisite.
const taskConfirmation = /\b(?:only\s+)?(?:(?:if|when|after|once)\s+(?:i|we)\s+(?:(?:[a-z]+ly|first|later|do|have)\s+)*(?:confirm|approve)|(?:with|upon|on|after|pending|subject to)\s+(?:my|our)\s+(?:[a-z]+\s+)*(?:confirmation|approval))\b/iu
const startsWork = /^(?:please\s+)?(?:begin|start|proceed|switch)\b/iu

function confirmationSentence(text) {
  if (/^(?:please\s+)?wait for (?:my|our) (?:confirmation|approval)(?:$| before (?:switching|starting|beginning)\b)/iu.test(text)) return true
  const match = taskConfirmation.exec(text)
  if (!match) return false
  if (match.index > 0) return startsWork.test(text)
  // Keep the object and modifiers of "confirm" in the condition. A comma
  // can introduce a different action, e.g. "If I confirm it, send a copy."
  const action = /[,，]\s*(\S.*)/u.exec(text)
  return !action || startsWork.test(action[1])
}

function awaitsTaskConfirmation(goal, after) {
  const end = /[。！；;\r\n]|[.!](?=\s|$)/u
  if (confirmationSentence(after.split(end, 1)[0])) return true
  const match = taskConfirmation.exec(goal)
  if (!match) return false
  const head = goal.slice(0, match.index).trimEnd()
  if (/[.!;。！；]$/u.test(head)) return confirmationSentence(goal.slice(match.index).split(end, 1)[0])
  const sentences = head.split(/[.!;。！；]\s+/u)
  if (sentences.length > 1) return startsWork.test(sentences.at(-1))
  // A question being explained is the subject of the work. An explicit
  // "only if" still qualifies the request to explain it.
  return /^only\b/iu.test(match[0]) ||
    !/\b(?:explain|describe|document|show)\s+(?:what|how|why|whether|where)\b[^,，;；]*$/iu.test(head)
}

// Decide on the last explicit heading itself. A separate condition must not
// decide whether a proposal replaces the task or appends rules to it.
export function proposedTask(text) {
  let proposed = false, cursor = 0
  for (const {clause,segment} of sourceSpans(text)) {
    cursor = text.indexOf(segment, cursor) + segment.length
    const value = segment.trim()
    const marker = clause === 0 && goalLabel.exec(value) || switchGoal.exec(value)
    if (marker) {
      const goal = value.slice(marker[0].length)
      proposed = uncertain.test(value) || !/[^\s\p{P}]/u.test(goal) ||
        awaitsTaskConfirmation(goal, text.slice(cursor).trimStart())
    }
  }
  return proposed
}

// The documented manual handoff opener states a goal for a fresh receiver.
// The remaining two sentences ask for verification and do not grant authority.
export function manualHandoffGoal(text) {
  const match = /^(当前目标是[ \t]*([\p{L}\p{N}][^。！？；，,:：;.!…\p{C}\p{Default_Ignorable_Code_Point}]{0,179}))。请先核对交接单，缺少信息先问我。只做我这次授权的下一步。$/u.exec(text)
  if (!match) return
  const objective = match[2].trimEnd()
  if (uncertain.test(objective) || qualified.test(objective) || fileCondition.test(objective) ||
      banTiming.test(objective) || reportedText(objective) || quote.test(objective) ||
      /^(?:不|未|没有|无需|别|暂定|尚未|听说)|(?:吗|么|待确认|待补充)$/u.test(objective)) return
  return {line:0, clause:0, text:match[1], kind:'goal', status:'stated'}
}

// These labelled lines are owner statements for display, never task rules.
const progressLabel = /^[ \t]*(?:(?:当前)?进度|(?:current )?progress)[ \t]*[:：][ \t]*(\S[^\r\n]*)$/imu
const priorProgress = /^(?:上次|上一(?:轮|版|项|个)|先前|此前|以前|旧(?:任务|版)|历史|previous(?:ly)?\b|in the last (?:task|session)\b)/iu
const progressHistory = /^[ \t]*(?:(?:#{1,6}|[-*])[ \t]*)?(?:(?:以下(?:是|为)?|这是|附上)[ \t]*)?(?:(?:旧(?:版)?|历史|上次|上一[轮版]|以前的?)[ \t]*(?:任务|进度|清单|交接单|草稿|记录|材料|摘要|回顾)|(?:historical|previous|old)[ \t]+(?:task|progress|checklist|handoff|draft|notes?|records?|summary)\b)/imu
const progressAttribution = /(?:同事|同伴|他人|别人|负责人|代理|助手|模型)(?:说|称|表示|反馈|告知|写道)|反馈说|据(?:称|说)|\breported(?:ly| by)\b/iu
export function explicitProgressRows(text) {
  if (text.length > 8192 || !progressLabel.test(text)) return []
  if (referenceHeading.test(text) || taskRecordHeading.test(text) || withdrawalIntro.test(text)) {
    const scope = referenceParts(text)
    if (scope.ownerSection) text = scope.prefix
  }
  return progressStatements(text)
}

// Also validate owner lines while resolving scope, without re-entering referenceParts.
function progressStatements(text) {
  if (foldedCondition(text) || /[<>`]|~~~/u.test(text) ||
      reportedText(text) || progressHistory.test(text)) return []
  return text.split(/\r?\n/u).flatMap((raw, line) => {
    const entry = raw.trim()
    const value = progressLabel.exec(entry)?.[1]
    if (!value || entry.length > 750 || !/[\p{L}\p{N}]/u.test(value) ||
        quote.test(value) || uncertain.test(value) || givenPermission.test(value) ||
        ban.test(value) || priorProgress.test(value) || progressAttribution.test(value)) return []
    return [{ kind:'progress', status:'stated', text:entry, line, clause:0 }]
  })
}

// Do not split on decimals, commas, semicolons or a line break inside a
// conditional. Unsupported continuations remain a single candidate, not a ban.
export function naturalRows(text, { owner = false } = {}) {
  if (!text || text.length > 8192) return []
  if (reportedText(text)) {
    if (!owner) return []
    const { prefix, extra = [], withdrawn = [] } = referenceParts(text)
    // Keep source locations intact when a withdrawal affects only one clause.
    const rows = prefix ? naturalRows(prefix, { owner:true }).filter(r =>
      r.startsTask || !withdrawn.some(target => withdrawnRequest(target, r.text))) : []
    rows.push(...extra)
    return rows
  }
  const folded = foldedCondition(text)
  const rows = []
  const isolated = []
  const withdrawal = owner && ownerRetraction(text)
  const parts = Array.from(sourceSpans(text)).filter(p => p.segment.trim())
  const decisionReferenceAt = parts.findIndex(({segment}) => decisionReference.test(segment.trimStart()))
  let cursor = 0, hasOnly = false, covered = -1
  for (const part of parts) {
    part.start = text.indexOf(part.segment, cursor)
    cursor = part.start + part.segment.length
  }
  function wrappedAt(i) {
    const next = parts[i+1]
    return next && next.line > parts[i].line &&
      withoutPair(parts[i].segment.trim(), text.slice(next.start).trimStart())
  }
  for (let i = 0; i < parts.length; i++) {
    if (i === covered) continue
    const {line,clause,segment,start} = parts[i]
    cursor = start + segment.length
    if (parts[i].introducesBan) continue
    const pair = wrappedAt(i)
    if (pair) {
      const following = parts[i+1]
      // The list marker can occupy its own source span. Only consume the
      // first consequence, leaving its neighbours at their original offsets.
      const tail = pair[1] && /^\s*\d+\.\s*$/u.test(following.segment) ? parts[i+2] : following
      if (tail) {
        i += tail === following ? 1 : 2
        const phrase = text.slice(start, tail.start + tail.segment.length).trim()
        const candidate = pair[1] || pair[2] || tail.line > line + 1 || uncertain.test(phrase)
        const safe = phrase.length <= 750 && !givenPermission.test(phrase) &&
          !/\byou (?:can|may|are (?:allowed|authorized) to)\b/iu.test(phrase)
        const before = text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
        rows.push({ line, clause, before, throughLine:tail.line, text:phrase.replace(/[。.!！?？;；]+$/u,''),
          ...(safe ? {kind:'constraint', status:candidate ? 'candidate' : 'stated'} : {}) })
        continue
      }
    }
    const sentence = segment.trim().replace(/[。.!！?？;；]+$/u,'')
    if (!sentence) continue
    if (deferredCommunication.test(segment.trim())) {
      rows.push({line,clause,text:sentence,kind:'pending',status:'stated'})
      continue
    }
    const file = literalFileRule(segment.trim().replace(/[!！;；]$/u, ''))
    const next = parts[i+1]?.segment.trim() ?? ''
    // Never consume the next rule's prerequisite as a file qualifier.
    // Leave the file rule's own certainty check in place.
    const nextPair = file && wrappedAt(i+1)
    const introduced = file && opensFileBan(next) && literalFileRule(parts[i+2]?.segment.trim())
    // Keep a colon introducing the next literal ban with its source, not
    // as a suffix on the preceding rule or a separate unknown task line.
    const nextBan = introduced?.op === 'ban' && banWindow.test(next) && /[。.!！;；]$/u.test(segment.trim())
    if (nextBan) parts[i+1].introducesBan = true
    if (file?.op === 'ban') {
      // The line is only a fragment. Keep the complete owner wording at
      // the ban's source, without turning a condition into an edit gate.
      const prior = parts[i-1]?.segment.trim()
      const prefix = prior && opensFileBan(prior)
      const suffix = !nextPair && qualifiesEdit(next) && !deferredCommunication.test(next) &&
        (fileSubject.test(next) || fileChange.test(next) || banTiming.test(next)) &&
        !introduced
      if (prefix || suffix) {
        const begin = prefix ? text.lastIndexOf(prior,start) : start
        if (suffix) {
          const tail = parts[++i].segment
          cursor = parts[i].start + tail.length
        }
        const phrase = text.slice(begin,cursor).trim()
        const change = suffix && (fileChange.test(next) ||
          /撤回|撤销|取消|解除|作废|失效|不再|\b(?:withdrawn|revoked|rescinded|cancelled|canceled|lifted|removed|no longer)\b/iu.test(next))
        const safe = phrase.length <= 750 && !givenPermission.test(phrase)
        const pending = safe && !change && !uncertain.test(phrase)
        const row = { line, clause, qualifiedBan:true, text:safe ? phrase : sentence,
          kind:pending ? 'pending' : 'constraint', status:pending ? 'stated' : 'candidate' }
        if (pending && parts[i-1]?.introducesBan) isolated.push(row)
        rows.push(row)
        continue
      }
    }
    if (file?.op === 'only' || folded && file) {
      if (file.op === 'only') hasOnly = true
      // A pending detail is still recorded when a later reference qualifies the file rule.
      const detail = labelledQuestion(next)
      const later = file.op === 'only' ? parts[i+2]?.segment.trim() ?? '' : ''
      const referenced = (detail ? fileSubject.test(later) || fileChange.test(later)
        : independentCommunication.test(next) && namesFileRule(later)) && qualifiesEdit(later)
      const condition = referenced ? later : next
      const stated = !referenced && independentEdit(text.slice(0, start), segment.trim(), nextBan ? '' : next)
      const row = { line, clause, kind:'constraint', text:sentence, status:stated ? 'stated' : 'candidate' }
      if (stated) isolated.push(row)
      else if (!nextBan && !nextPair && qualifiesEdit(condition) && (!givenPermission.test(condition) || fileApproval(segment.trim(), condition))) {
        const {start:tailStart, segment:tail} = parts[referenced ? i+2 : i+1]
        row.text = text.slice(start, tailStart + tail.length).trim()
        if (referenced && detail) covered = i+2
        else i += referenced ? 2 : 1
        // Carry the already bound pair through a folded message without
        // reinterpreting its tail as a condition on starting the task.
        if (folded && !referenced && file.op === 'only' && row.text.length <= 750 && !taskAction.test(next) &&
            (fileApproval(segment.trim(), next) || banTiming.test(next))) parts[i-1].pendingFile = row
      }
      rows.push(row)
      continue
    }
    const label = decisionLabel.exec(sentence)
    if (label) {
      const value = sentence.slice(label[0].length)
      if (decisionReferenceAt >= 0 && decisionReferenceAt < i ||
          !/[\p{L}\p{N}]/u.test(value) || sentence.length > 750 ||
          givenPermission.test(value) || decisionDirective.test(value)) continue
      const prior = parts[i-1]?.segment.trim() ?? ''
      // A review already attached to the preceding choice cannot also qualify this one.
      const prefix = i - 1 !== covered && qualifiesDecision(prior)
      const suffix = qualifiesDecision(next)
      const candidate = prefix || suffix || uncertain.test(segment.trim()) || pending.test(value) ||
        provisionalDecision.test(value) || qualified.test(value) || qualifiesDecision(value) || reviewNeeded.test(value)
      const begin = prefix ? text.lastIndexOf(prior,start) : start
      const end = suffix ? text.indexOf(parts[i+1].segment,cursor) + parts[i+1].segment.length : cursor
      const original = prefix || suffix ? text.slice(begin,end).trim() : sentence
      if (original.length <= 750 && !givenPermission.test(original)) {
        rows.push({ line, clause, text:original, kind:'decision', status:candidate ? 'candidate' : 'stated' })
        // Only a complete review clause belongs solely to this decision.
        if (suffix && (decisionReview.test(next) || pendingReview.test(next))) covered = i+1
      }
      continue
    }
    const parsed = withdrawal ? retractionFact(sentence) : classify(sentence, folded && foldedLabel(parts[i]))
    rows.push({line,clause,text:sentence,...(parsed ?? {}), ...(/[?？]$/u.test(segment.trim()) && parsed ? {status:'candidate'} : {})})
  }
  if (folded) {
    // Resolve scope before exposing any rules. A proposed switch must not
    // attach its file rules to the last confirmed task.
    let at = parts.findLastIndex(p => switchGoal.test(p.segment.trim()) || foldedLabel(p))
    // As on the single-line path, an ordinary first request can establish a
    // fresh goal. It has no startsTask flag and cannot rotate an existing one.
    if (at < 0 && rows[0]?.kind === 'goal') at = 0
    if (at >= 0) {
      const current = foldedTask(text, parts, at, rows, isolated)
      // Legacy scopes can start with owner bans immediately before the label.
      if (current && foldedLabel(parts[at])) return [...isolated.filter(r => r.line < parts[at].line), ...current]
      if (current) return current
    } else if (hasOnly && isolated.length ||
        isolated.length === rows.length && isolated.some(r => r.qualifiedBan)) return isolated
    const parsed = classify(text)
    return [{ line:0, clause:0, text, ...(parsed ? { ...parsed, status:'candidate' } : {}) }]
  }
  return rows
}

// Only a complete if/then sentence with its own consequence is independent
// of the task label. Leave prerequisites and unfinished clauses together.
function foldedTask(source, parts, at, rows, isolated) {
  const head = parts[at]
  const labelled = foldedLabel(head)
  const task = rows.find(r => r.line === head.line && r.clause === head.clause)
  const prior = parts[at-1]?.segment.trim()
  if (task?.kind !== 'goal' || task.status !== 'stated' ||
      /[,，;；]$/u.test(head.segment.trim()) || qualified.test(task.text) ||
      prior && (!/[。.!！]$/u.test(prior) || fileCondition.test(prior))) return
  const result = [task]
  for (let i = at+1; i < parts.length; i++) {
    if (parts[i].introducesBan) continue
    const { line, clause, segment, start, pendingFile } = parts[i]
    if (pendingFile) {
      result.push(pendingFile)
      i++
      continue
    }
    const rule = isolated.find(r => r.line === line && r.clause === clause)
    if (rule) {
      result.push(rule)
      continue
    }
    let text = segment.trim()
    // A file rule that did not pass the independence check cannot become
    // active here. The following condition still needs its own scope check.
    if (labelled && literalFileRule(text)?.op === 'only') continue
    let appliesToFile = false
    if (/[,，]$/u.test(text) && parts[i+1]?.line === line+1) {
      const next = parts[++i]
      if (start === undefined || next.start === undefined) return
      appliesToFile = labelled && Boolean(literalFileRule(next.segment.trim()))
      text = source.slice(start, next.start + next.segment.length).trim()
    }
    if (text.length > 750) return
    if (independentCommunication.test(text)) {
      result.push({ line, clause, kind:'pending', status:'stated', text })
      continue
    }
    const condition = /^(?:如果|if\b)([^,，]+[,，]\s*\S.+[。.!！])$/iu.exec(text)
    if (!condition || qualified.test(condition[1]) || uncertain.test(text) || givenPermission.test(text) ||
        quote.test(text) || /可以|\byou\s+(?:can|may|are (?:allowed|authorized) to)\b/iu.test(text) ||
        !appliesToFile && /确认/u.test(text) ||
        taskAction.test(text) || /生效|才|\b(?:confirm|confirmed|confirmation|approve|approved)\b/iu.test(text)) return
    result.push({ line, clause, kind:'pending', status:'stated', text })
  }
  return result
}

export function* sourceSpans(text) {
  const lines = text.split(/\r?\n/u)
  for (const [line,raw] of lines.entries()) {
    const segments = []
    let start = 0
    // Slice the source, never reconstruct it: punctuation/spacing inside a
    // condition belongs to that condition. A capital letter is not a boundary.
    for (const match of raw.matchAll(/[。！？;；]|[.!?](?=\s|$)/gu)) {
      const end = match.index + match[0].length
      const next = raw.slice(end).trimStart()
      const prefix = raw.slice(start, match.index).trimEnd()
      const qualifier = /^(?:unless|except|but|only if|provided that|subject to)\b|^(?:除非|但(?:是)?|不过|前提是|例外|除外)/iu
      const head = /^(?:for reference|for instance|according to|here is|please|help|i|we|our|the|it|new|switch|only|before|after|until|unless|once|when|if|never|do|don't|must|change|use|withdraw|remove|cancel|still|acceptance)\b/iu
      const independentRule = /^without\b/iu.test(next) && withoutPair(next, nextLine(lines, line+1))
      const attached = ban.test(prefix) && !independentRule && !accept.test(next) && /^(?:until|if|when|after|before|without)\b|^(?:直到|如果|只有|待|未获|要是)/iu.test(next)
      const pendingDetail = next.startsWith('待确认') && literalFileRule(prefix) &&
        labelledQuestion(next.split(/[。！？;；]|[.!?](?=\s|$)/u, 1)[0].trim())
      const nextSentence = next.split(/[。！;；]|[.!](?=\s|$)/u, 1)[0].trimEnd()
      const deliveryAfterBan = (attached || match[0] === '.') && deferredCommunication.test(nextSentence) &&
        literalFileRule(prefix)?.op === 'ban'
      const deliveryBeforeBan = match[0] === '.' && deferredCommunication.test(prefix.trimStart()) &&
        literalFileRule(nextSentence)?.op === 'ban'
      if (qualifier.test(next) || attached && !pendingDetail && !deliveryAfterBan) continue
      if (match[0] === '.' && next && !pendingDetail && !deliveryAfterBan && !deliveryBeforeBan &&
          (abbrev.test(prefix) || !(independentRule || head.test(next) || switchGoal.test(next)))) {
        // Keep a qualification such as "Keep this restriction ..." attached.
        // Only a complete literal rule can precede a separate formatting request.
        const action = /^(?:keep|retain|preserve|maintain)\s+(?=\S)/iu.exec(next)
        if (!action || fileSubject.test(next.slice(action[0].length))) continue
        const file = literalFileRule(prefix)
        if (file?.op !== 'only') continue
        // A filename such as display.c is not an initial or a title.
        if (abbrev.test(prefix) && !/[a-z0-9_-]{2,}\.[a-z]$/iu.test(file.name)) continue
      }
      segments.push(raw.slice(start, end))
      start = end
    }
    if (start < raw.length) segments.push(raw.slice(start))
    for (const [clause,segment] of segments.entries()) {
      yield {line,clause,segment}
    }
  }
}

// On attributed input, the only safe scope transition is an explicit owner
// switch before the reference starts. Knowing the scope does not by itself
// permit storing the prefix: a later exception can qualify any kind of fact.
export function beforeReference(text) {
  const { prefix, withdrawn } = referenceParts(text)
  if (!withdrawn?.length) return prefix
  // Legacy records cite source lines. Keep the contiguous prefix before
  // a withdrawn clause, including requirements, without joining fragments.
  return prefix.split(/\r?\n/u).map(line => {
    if (!withdrawn.some(target => target.test(norm(line)))) return line
    let end = 0
    for (const {segment} of sourceSpans(line)) {
      if (withdrawn.some(target => withdrawnRequest(target, segment.trim().replace(/[。.!！?？;；]+$/u,'')))) break
      end += segment.length
    }
    return line.slice(0,end)
  }).join('\n')
}

function withdrawnRequest(target, text) {
  const value = norm(text)
  if (target.exec(value)?.[0] === value) return true
  if (ban.test(text) || !(goal.test(text) || request.test(text))) return false
  // Match the request's object, not another deliverable that mentions it.
  const object = value.replace(/^(?:(?:please|help me|i (?:would like|want|need) you to)\s+[a-z]+\s+|(?:帮我|请(?:你)?(?:帮我)?|我想请你|我需要你)(?:先)?(?:做|准备|生成|整理|编写|写|汇总|检查|修改|核对|修复|设计|更新|开发|实现))\s*/u, '')
    .replace(/^(?:(?:the|an?|my|our)\s+|这份|这张|一份|一张)/u, '')
  return target.exec(object)?.[0] === object
}

function withdrawnItem(row) {
  if (row?.kind !== 'decision' || row.edit) return
  const match = retraction.exec(row.text)?.groups
  const item = norm((match?.item || match?.object || match?.topic)?.replace(/^(?:这份|这张|原来的|原有的)/u,''))
  // No ASCII word fragments: "map" and "roadmap" are different items.
  if (item) return new RegExp('(?<![a-z0-9_])' + item.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&') + '(?![a-z0-9_])', 'u')
}

// Recognize independent follow-ups only to preserve the earlier instructions.
// Never turn an unrecognized qualification into a new unconditional rule.
function independentFollowup(text) {
  const unsafe = value => uncertain.test(value) || givenPermission.test(value) || reportedText(value)
    || quote.test(value) || /\byou\s+(?:can|may|are (?:allowed|authorized) to)\b/iu.test(value)
  const description = /^[^.!?。！？\r\n]+[.!。！]/u.exec(text)?.[0]
  if (description && historical.test(description)) {
    if (description.length > 120 || qualified.test(description) || unsafe(description)) return false
    text = text.slice(description.length).trimStart()
    if (!text) return true
  }
  // Preserve the owner's earlier instructions, never the sample retraction.
  const example = /^(?:treat the next sentence as an example|imagine someone saying this)[.!]\s+/iu.exec(text)
  if (example) {
    const sample = text.slice(example[0].length)
    const closer = quoteEnd.get(sample[0])
    if (!closer) return Boolean(ownerRetraction(sample))
    const close = matchingQuote(sample.slice(1), closer)
    return Boolean(close && /^[.!。！]?$/u.test(sample.slice(close.index + 2).trim()))
  }
  if (unsafe(text)) return false
  const parts = Array.from(sourceSpans(text), ({segment}) => segment.trim()).filter(Boolean)
  return parts.length > 0 && parts.every(sentence => {
    // A criterion may list multiple checks or describe an approval record.
    // Look for an explicit change of authority within this criterion.
    if (accept.test(sentence)) {
      return !/\b(?:unless|except|but|provided that|subject to|no longer|allow(?:s|ed)?|permit(?:s|ted)?|authori[zs](?:e|es|ed)|withdraw(?:s|n)?|revok(?:e|ed)|waiv(?:e|ed)|cancel(?:s|led|ed)?|lift(?:s|ed)? (?:the |this )?(?:ban|restriction))\b|除非|例外|除外|但|前提|授权(?!记录|书|文件)|同意(?!书|记录)|允许|许可(?!证|文件|书|记录)|取消|解除|撤回|撤销|作废|不再|豁免/iu.test(sentence)
    }
    if (/[,，;；]|例外|另有|除外|改为|取消|撤回|撤销|作废|解除|可以|忽略|放宽|不再|豁免|\b(?:change|cancel|remove|revoke|drop|replace|lift|instead|exception|withdraw|retract|rescind|ignore|waive|no longer)\b/iu.test(sentence)) return false
    return !qualified.test(sentence) && (goal.test(sentence) || request.test(sentence) ||
      prohibition.test(sentence) || pending.test(sentence) || decision.test(sentence) ||
      /^(?:需要|已提供)\[[^\]]{1,80}\][:：].+/u.test(sentence))
  })
}

// An owner can retract a quoted claim on its own line, before or after
// today's instructions. Leave every line break in place for source ids.
// Never promote a quotation alone, an open report or an ambiguous tail.
const withdrawalIntro = /(?:^|\n)[ \t]*撤回旧说法[ \t]*[:：]?[ \t]*(["“「『])/u
function ownerAroundWithdrawal(text) {
  let owner = '', cursor = 0
  for (const intro of text.matchAll(new RegExp(withdrawalIntro, 'gu'))) {
    if (intro.index < cursor) continue
    const start = intro.index + intro[0].length
    const close = matchingQuote(text.slice(start), quoteEnd.get(intro[1]))
    if (!close?.index) return
    const end = start + close.index + 1
    const stop = /^[ \t]*[。.!！]?[ \t]*(?=\r?\n|$)/u.exec(text.slice(end))
    if (!stop) return
    owner += text.slice(cursor, intro.index) + text.slice(intro.index, end).replace(/[^\r\n]/gu, '')
    cursor = end + stop[0].length
  }
  if (!cursor) return
  owner += text.slice(cursor)
  if (reportedText(owner) || quote.test(owner) || givenPermission.test(owner)) return
  const rows = naturalRows(owner)
  // A qualifier must not be stitched across a removed quotation.
  if (rows.some(r => r.text.includes('\n') && !text.includes(r.text))) return
  const heading = r => r.clause === 0 && !r.text.includes('\n') && (goalLabel.test(r.text) || switchGoal.test(r.text))
  if (!rows.some(heading)) return
  const progress = new Map(progressStatements(owner).map(r => [r.line, r.text.replace(/[。.!！?？;；]+$/u, '')]))
  if (rows.every(r => r.kind || heading(r) || r.clause === 0 && progress.get(r.line) === r.text)) return owner
}

// A label nested under Example, or immediately following the empty heading,
// is still reference material. A later peer section can resume owner input.
function inExample(record, current) {
  const indent = line => line.match(/^[ \t]*/u)[0].replace(/\t/gu, '    ').length
  let depth = indent(current[0]), adjacent = true
  for (const line of record.slice(0,current.index).split(/\r?\n/u).reverse()) {
    if (!line.trim()) continue
    const width = indent(line)
    if ((width < depth || adjacent && width === depth) &&
        /^(?:#{1,6}[ \t]+)?example[ \t]*[:：]$/iu.test(line.trim())) return true
    depth = Math.min(depth,width)
    if (!depth) break
    adjacent = false
  }
  return false
}

// Preserve all original line numbers when a separate owner section follows
// a history or proposal. A nested heading or quoted label stays in that section.
function ownerAfterReferenceSection(text, start, level) {
  const record = text.slice(start)
  let through = 0
  for (const current of record.matchAll(currentSection)) {
    const [, heading, colon] = current
    if (!heading && !colon || level && (!heading || heading.length > level.length)) continue
    if (inExample(record, current)) continue
    if (/[\x60]|~~~/u.test(record.slice(0,current.index))) return
    while (through < current.index) {
      const opening = quote.exec(record.slice(through,current.index))
      if (!opening) break
      const closer = quoteEnd.get(opening[0])
      through += opening.index + 1
      const closing = closer && matchingQuote(record.slice(through), closer)
      if (!closing) return
      through += closing.index + 1
    }
    if (through > current.index) continue
    const end = current.index + current[0].length
    return text.slice(0,start) + record.slice(0,end).replace(/[^\r\n]/gu, '') + record.slice(end)
  }
}

export function referenceParts(text, { scopeOnly = false } = {}) {
  if (text.length > 8192 || !reportedText(text)) return { prefix:'' }
  const owner = ownerAroundWithdrawal(text)
  if (owner) return { prefix:owner, ownerSection:true }
  let cursor = 0, switchEnd = 0
  for (const {segment} of sourceSpans(text)) {
    const start = text.indexOf(segment,cursor)
    cursor = start + segment.length
    if (reportedText(segment)) {
      const prefix = text.slice(0,start).trimEnd()
      const heading = referenceHeading.exec(segment)
      const record = taskRecordHeading.exec(segment)
      if (heading || record?.[2]) {
        const owner = ownerAfterReferenceSection(text, start, (heading ?? record)[1])
        if (owner?.trim() || prefix) return { prefix:owner || prefix, ownerSection:true }
        return { prefix, referenceOnly:Boolean(heading) }
      }
      if (record) return { prefix }
      const reference = text.slice(start).trimStart()
      const intro = referenceIntro.exec(reference)?.[0]
      if (switchEnd && (!intro || !quoteEnd.has(reference.slice(intro.length).trimStart()[0]))) return { prefix }
      let extra = []
      // Without a prior explicit switch, an ambiguous quoted tail must
      // quarantine the former task in both the scope and capture paths.
      if (!scopeOnly || !switchEnd) {
        const end = closedReferenceEnd(reference)
        const tail = end && reference.slice(end).replace(/^[\s.!。！;；，]+/u,'').trimEnd()
        if (tail) extra = ownerAfterReference(text, text.length - reference.length + end)
        if (!end || (tail && !extra.some(row => row.kind) && !independentFollowup(tail))) {
          // Without a closed attribution, later lines have uncertain scope.
          // A closed quotation protects its internal line breaks, whereas
          // ambiguous new lines after it still require confirmation.
          const unownedLine = end
            ? Boolean(tail && /\r?\n\s*\S/u.test(reference.slice(end)))
            : Boolean(intro && /\r?\n\s*\S/u.test(reference))
          // A clear, unquoted attribution starts after independent owner
          // clauses. Nothing in the report may become part of those rows.
          if (prefix && intro && !switchEnd && !unownedLine &&
              !quoteEnd.has(reference.slice(intro.length).trimStart()[0])) {
            const rows = naturalRows(prefix)
            if (rows.length && rows.every(r => r.kind && !r.startsTask)) return { prefix, extra }
          }
          return { prefix:switchEnd ? text.slice(0,switchEnd).trimEnd() : '', extra, unownedLine }
        }
      }
      const withdrawn = extra.map(withdrawnItem).filter(Boolean)
      if (switchEnd) return { prefix, extra, withdrawn }
      if (prefix && intro && quoteEnd.has(reference.slice(intro.length).trimStart()[0])) {
        const rows = naturalRows(prefix)
        if (rows.length && rows.every(r => r.kind && !r.startsTask)) return { prefix, extra, withdrawn }
      }
      return { prefix:'', extra }
    }
    if (switchGoal.test(segment.trim()) && !uncertain.test(segment)) switchEnd = cursor
  }
  return { prefix:'' }
}

function matchingQuote(text, closer) {
  const expected = [closer]
  for (const match of text.matchAll(new RegExp(quote, 'giu'))) {
    let index = match.index
    while (index > 0 && text[index - 1] === '\\') index--
    if ((match.index - index) % 2) continue
    const mark = match[0]
    if (mark === expected.at(-1)) {
      expected.pop()
      if (!expected.length) return match
    } else if (mark === "'" || mark === '’') {
      if (match.index && /[a-z0-9]/iu.test(text[match.index - 1])) continue
      if (mark === '’') return null
      expected.push(mark)
    } else if (quoteEnd.has(mark)) {
      expected.push(quoteEnd.get(mark))
    } else return null
  }
  return null
}

function closedReferenceEnd(text) {
  if (/[<>\x00\x60]|~~~/u.test(text)) return null
  const intro = referenceIntro.exec(text)
  if (!intro || qualified.test(intro[0]) || uncertain.test(intro[0])) return null
  const afterIntro = text.slice(intro[0].length).trimStart()
  const opening = quote.exec(afterIntro)
  if (!opening || opening.index !== 0 || !quoteEnd.has(opening[0])) return null
  const closing = matchingQuote(afterIntro.slice(1), quoteEnd.get(opening[0]))
  if (!closing || closing[0] !== quoteEnd.get(opening[0])) return null
  return text.length - afterIntro.length + closing.index + 2
}

function ownerAfterReference(text, afterQuote) {
  const end = referenceEnd.exec(text.slice(afterQuote))
  if (!end && !/[。.!！?？]/u.test(text[afterQuote-2])) return []
  const afterReference = afterQuote + (end?.[0].length ?? 0)
  const parts = Array.from(sourceSpans(text.slice(afterReference))).filter(r => r.segment.trim())
  const joined = end?.[1] === '，'
  const description = parts[0]?.segment.trim()
  if (description && historical.test(description)) {
    if (description.length > 120 || quote.test(description) || qualified.test(description) ||
        reportedText(description) || uncertain.test(description)) return []
    parts.shift()
  } else if (joined) return []
  // Keep the source line and clause of every owner statement. Unknown
  // material could qualify the whole tail, so do not keep a partial list.
  const lineOffset = text.slice(0,afterReference).split(/\r?\n/u).length - 1
  const quoteLines = text.slice(0,afterQuote-1).split(/\r?\n/u)
  const clauseOffset = Array.from(sourceSpans(quoteLines.at(-1))).length - Number(joined)
  const rows = []
  for (const part of parts) {
    const tail = part.segment.trim()
    const asserted = ownerRetraction(tail)
    const missing = pending.test(tail) && !uncertain.test(tail) && !givenPermission.test(tail)
      && !qualified.test(tail) && !reportedText(tail) && !quote.test(tail)
      && !/[,，;；:：]|\b(?:to|instead|except|but)\b|但是|可以|例外|改为/iu.test(tail)
    const mention = /^(?:(?:请勿|切勿|别|不要)(?:认为|以为|误解|误会)|[\p{L}\p{N}]{1,24}?强调)/u.exec(tail)
    if (!missing && !asserted && (parts.length !== 1 || !mention ||
        !ownerRetraction(tail.slice(mention[0].length), true))) return []
    const line = lineOffset + part.line
    const clause = part.clause + (line === quoteLines.length - 1 ? clauseOffset : 0)
    const sentence = tail.replace(/[。.!！]+$/u,'')
    rows.push({ line, clause, text:sentence, ...(asserted ? retractionFact(sentence) : missing ? {kind:'pending',status:'stated'} : {}) })
  }
  return rows
}

// Only match a replacement when the owner names the active value. An unmatched
// change is evidence of a possible conflict, never permission to erase a decision.
export function addNatural(facts, row, seq, session) {
  if (!row.kind) return
  const id = 'n'+seq+'-'+(row.line+1)+'-'+(row.clause+1)
  const source = { id:'m'+seq, session, seq, line:row.line+1, clause:row.clause+1 }
  const fact = { id, seq, kind:row.kind, text:row.text, status:row.status, source }
  if (row.edit && fact.status === 'stated') {
    const old = facts.findLast(f=>f.key === 'output-format' && f.status !== 'candidate')
    const active = old?.status === 'stated' ? old.value : undefined
    const { op,before,value } = row.edit
    // The original source/revision already witnesses a repeated choice.
    if (active !== undefined && value === active && (op === 'set' || op === 'replace' && before === active)) return
    if (op === 'set' && active !== undefined && value !== active || op !== 'set' && before !== active) {
      fact.status = 'candidate'
    } else {
      fact.key = 'output-format'
      fact.value = value
      fact.version = old ? old.version + 1 : 1
      if (old) {
        facts.splice(facts.indexOf(old),1)
        fact.supersedes = old.id
      }
      if (op === 'withdraw') fact.status = 'withdrawn'
    }
  }
  if (fact.status === 'stated' && fact.version === undefined) fact.version = 1
  facts.push(fact)
}
