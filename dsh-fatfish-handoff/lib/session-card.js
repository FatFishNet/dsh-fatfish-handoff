import { coversSourceClauses, isDraftReference, resumesTask, textOfContent } from './core.js'
import { naturalRows, addNatural, explicitProgressRows, reportedText, foldedCondition, proposedTask, uncertain, beforeReference, referenceParts, prohibition, request, sourceSpans, withoutFileApproval, pendingDecisionHead, independentCommunication, deferredCommunication, manualHandoffGoal } from './natural-facts.js'
import { fileRules } from './behavior-check.js'

export const success = (text) => ({ kind: 'success', text })
export const failure = (text) => ({ kind: 'error', text })

function validEventRange(first, through) {
  return Number.isSafeInteger(first) && first >= 0 &&
    (through === Infinity || (Number.isSafeInteger(through) && through >= first))
}

// Inherited events are readable from a fork's log but do not belong to it.
export function* ownEvents(session, floor = 0, through = Infinity) {
  if (!validEventRange(floor, through) || !Number.isSafeInteger(session?.seq) || typeof session.eventAt !== 'function') return
  const first = session.inheritedEventCount ?? (session.header?.isSeeded ? session.seq : 0)
  if (!Number.isSafeInteger(first) || first < 0) return
  const end = session.seq
  for (let seq = Math.max(first, floor); seq < end && seq <= through; seq++) {
    const event = session.eventAt(seq)
    if (event?.seq === seq) yield event
  }
}

export function userText(event) {
  if (event.type !== 'user/message' || event.data?.role !== 'user' ||
      event.data.source?.kind !== 'user' || event.data.source.principal !== undefined) return ''
  const text = textOfContent(event.data.content).trim()
  return text.startsWith('/') ? '' : text
}

const goalLine = /^(?:本轮)?目标\s*[:：]\s*(.+)$/u
const continuingLines = /^(?:纠正\s+u\d+-\d+\s*[:：]|(?:需要|已提供)\[[^\]\r\n]+\]\s*[:：])/u
const priorities = { ban: 0, correction: 1, goal: 2 }
// Match real secret prefixes/PEM blocks and credential assignments, not bare
// technical words like `token` (which also occur inside tokenMeter/tokens).
const secretPrefix = /-----BEGIN [^-]*PRIVATE KEY-----|BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-|gh[porsu]_|github_pat_|AKIA)[a-z\d_-]{12,}/iu
const assignedSecret = /(?:\b(?:api[_. -]?(?:key|token|secret)|client[_. -]?secret|access[_. -]?token|refresh[_. -]?token|private[_. -]?key|password|passwd|secret|token|authorization|bearer|credential)\b|[a-z][a-z0-9_]{0,80}_(?:secret|token|password|api_key|private_key)\b)\s*[:=]\s*["']?(?!(?:string|number|boolean|undefined|null)\b)[^\s,;'"`]{3,}/iu
const assignedSecretZh = /(?:密码|口令|密钥|凭据|令牌|私钥|验证码)(?!\s*(?:长度|位数|管理|策略|强度|算法|加密|格式|文件|字段|输入框))(?:\s*(?:是|为|[:：=])\s*|\s+)[^\s，。；、]{1,}/u
const grantedAuthority = /(?:已授权|曾授权|可以授权|已批准|曾批准|(?:授权|批准|授予权限)\s*[:：]|(?:同意|允许)[^。\n]{0,30}(?:发布|部署|付款|删除|发送)|\b(?:authori[sz](?:e|ed|ation)|permissions?|approv(?:e|ed|al))\b)/iu

const privateCapture = /(?:\bpin\s*[:=]?\s*\d{4,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,})/iu
export const containsCredential = text => secretPrefix.test(text) || assignedSecret.test(text) || assignedSecretZh.test(text) || privateCapture.test(text)
export const privateOrAuthority = (text) => containsCredential(text) || grantedAuthority.test(text)

export function explicitCommand(session, { commandId, rawInput }) {
  const first = session.inheritedEventCount ?? (session.header?.isSeeded ? session.seq : 0)
  if (typeof commandId !== 'string' || !Number.isSafeInteger(session.seq) || !Number.isSafeInteger(first) ||
      typeof session.eventAt !== 'function') return null
  const event = session.eventAt(session.seq - 1)
  if (event?.seq < first || event?.type !== 'command/run' || event.data?.source?.kind !== 'user' ||
      event.data.source.principal !== undefined || event.data.name !== 'handoff' || event.data.commandId !== commandId ||
      (event.data.args !== undefined && event.data.args !== rawInput)) return null
  return { session: session.id, command: commandId, seq: event.seq }
}

export function taskBoundary(text) {
  if (resumesTask(text)) return { kind: 'same' }
  const lines = text.split(/\r?\n/u).map((entry) => entry.trim())
  const line = lines.findLastIndex((entry) => goalLine.test(entry))
  if (line >= 0) {
    const bansOnly = lines.slice(0, line).every((entry) => entry === '' || prohibition.test(entry))
    return { kind: 'start', line: bansOnly ? 0 : line }
  }
  return { kind: lines.every((entry) => entry === '' || prohibition.test(entry) || continuingLines.test(entry)) ? 'same' : 'unknown' }
}

// The generated usage lines contain the otherwise private word "tokens".
// Only discount a whole numeric line when deciding whether to pause a task.
const draftUsage = /^- (?:当前计量：total≈|下一请求预估：|压缩次数：\d+；最近一次 (?:[\d/: .-]+|未知时间)，回收 ≈)\d+ tokens(?=\r?$)/gmu

// A short confirmation or a separate step between independent file rules can
// keep an existing task in scope. It never supplies a rule or changes a fact.
const withdrawalDenial = /^这条限制(?:没有|未)被?(?:撤回|撤销|取消|解除)[。.!！;；]$/u
const fileAside = text => independentCommunication.test(text) ||
  /^(?:这条限制(?:仍然?有效|已(?:经)?确认生效|(?:没有|未)被?(?:撤回|撤销|取消|解除))|经我们?确认[之以]?后再提交)$/u.test(text)
function continuesFileRules(rows, text) {
  const spans = Array.from(sourceSpans(text))
  return rows.length > 0 && rows.every((row, i) => {
    if (row.kind) return row.status === 'stated'
    const previous = rows[i - 1]
    if (!fileAside(row.text) || !previous) return false
    if (previous.line === row.line && previous.clause + 1 === row.clause &&
        fileRules({ facts:[previous] }).length && spans.some(span =>
          span.line === row.line && span.clause === row.clause && withdrawalDenial.test(span.segment.trim()))) return true
    if (!rows[i + 1]) return false
    const [only, ban] = fileRules({ facts:[previous, rows[i + 1]] })
    return only?.op === 'only' && ban?.op === 'ban' && only.name.toLowerCase() !== ban.name.toLowerCase()
  })
}

// Purpose-limited task boundary: the handoff auditor still uses taskBoundary.
export function captureTaskBoundary(text, existing = false) {
  // A complete generated draft can exceed the free-text parser's input limit.
  if (isDraftReference(text)) {
    return { kind:containsCredential(text.replace(draftUsage, '')) ? 'unknown' : 'same' }
  }
  if (text.length > 8192 || containsCredential(text)) return { kind:'unknown' }
  if (manualHandoffGoal(text)) return existing ? { kind:'same' } : { kind:'start', line:0, clause:0 }
  const scope = referenceParts(text, { scopeOnly:true })
  if (existing && scope.referenceOnly) return { kind:'same' }
  text = scope.prefix || text
  if (reportedText(text)) {
    if (existing && naturalRows(text, { owner:true }).length) return { kind:'same' }
    if (scope.unownedLine) return { kind:'unknown' }
    // An explicitly quoted example is not a new instruction. Other mixed
    // messages may switch tasks; never leave the former scope active on a guess.
    const onlyQuotation = /^(?:(?:here is |here's )?(?:a |an )?(?:quote|quotation|example)\s*[:：]|(?:例如|举例|示例|引用)\s*[:：])/iu.test(text)
    // Pure reported examples have no power to rotate the task. An explicit
    // marker before ambiguous mixed material is still quarantined.
    const onlyReport = /^[\u3400-\u9fff]{0,30}(?:日志|记录|清单)(?:写着|写道|记载)/u.test(text) ||
      /^(?:according to|for reference|for instance)\b|^(?:文档写道|文档写着|据称|原话|转述|引述)/iu.test(text) ||
      /^(?:(?!please\b|do\b|never\b|new\b|switch\b)[a-z][\w'-]*\s+){1,5}(?:said|says|told|writes|wrote|instructed|replied)\b/iu.test(text)
    return { kind:onlyQuotation || onlyReport ? 'same' : 'unknown' }
  }
  if (proposedTask(text)) return { kind:existing ? 'same' : 'unknown' }
  const legacy = taskBoundary(text)
  // A folded goal must pass the same scope check as an explicit switch.
  // Otherwise freeze the previous card and retain its confirmed file vetoes.
  if (legacy.kind === 'start' && foldedCondition(text) &&
      !naturalRows(text, { owner:true }).some(r => r.startsTask && r.status === 'stated')) return { kind:'unknown' }
  if (legacy.kind === 'start' || resumesTask(text)) return legacy
  const rows = naturalRows(text, { owner:true })
  const explicit = rows.findLast(r => r.startsTask && r.status === 'stated')
  // A new instruction to edit the current work is not a different task.
  // Only an explicit task boundary is allowed to replace a known task.
  const goal = rows.find(r => r.kind === 'goal' && r.status === 'stated')
  const start = explicit ?? (!existing ? goal : undefined)
  if (start) return { kind:'start', line:start.line, clause:start.clause }
  if (existing && /[?？]$/u.test(text.trim())) return { kind:'same' }
  if (legacy.kind === 'same' || (rows.length && rows.every(r => r.kind))) return { kind:'same' }
  if (existing && (!scope.prefix || scope.ownerSection) && !privateOrAuthority(text)) {
    const lines = text.split(/\r?\n/u)
    const lineCount = lines.filter(line => line.trim()).length
    const progressLines = new Set(explicitProgressRows(text).map(row => row.line))
    if (progressLines.size === lineCount) return { kind:'same' }
    // A mixed update must account for each complete line at its original position.
    if (progressLines.size && rows.length === lineCount && rows.every(row =>
      row.clause === 0 && (progressLines.has(row.line) || row.kind === 'decision' && row.status === 'stated') &&
      row.text === lines[row.line].trim().replace(/[。.!！?？;；]+$/u, ''))) return { kind:'same' }
  }
  if (existing && !scope.prefix && !uncertain.test(text) && !grantedAuthority.test(text) && continuesFileRules(rows, text)) {
    return { kind:'same' }
  }
  return { kind:'unknown' }
}

// Without a task, a format is a local statement to verify, never a task fact.
export function draftFormatNote(text, seq) {
  if (privateOrAuthority(text) || /[?？\r\n]/u.test(text)) return
  const rows = naturalRows(text)
  if (rows.length !== 1 || rows[0].status !== 'stated' || rows[0].edit?.op !== 'set') return
  return '本会话用户陈述（任务待确认）：' + rows[0].text + ' · 来源 m' + seq
}

// A pending file instruction covers both source clauses for projection
// purposes only. Neither half is a live or individually withdrawable rule.
function pendingApproval(row) {
  if (row?.kind !== 'constraint' || row.status !== 'candidate' || !row.source || typeof row.text !== 'string') return
  const head = withoutFileApproval(row.text)
  if (head === row.text || privateOrAuthority(head)) return
  const parts = Array.from(sourceSpans(row.text))
  if (parts.length === 2) return parts
}

function approvalClauses(facts) {
  const covered = new Map()
  for (const row of facts) {
    for (const {line, clause, segment} of pendingApproval(row) ?? []) {
      const number = line ? clause + 1 : row.source.clause + clause
      const key = 'n' + row.seq + '-' + (row.source.line + line) + '-' + number
      covered.set(key, {text:segment.trim().replace(/[。.]+$/u,'')})
    }
  }
  return covered
}

// Use the original parser's offsets. Re-splitting a displayed line could
// detach a qualifier or turn an example into an independent instruction.
function fileClause(session, card, id) {
  const fact = card.facts.find(row => row.id === id)
  if (!fact || !fileRules({ facts:[fact] }).length || fact.source.session !== session.id) return null
  const event = session.eventAt(fact.seq)
  const text = event && userText(event)
  if (!text || event.seq !== fact.seq || event.data.content.length !== 1 ||
      typeof event.data.id !== 'string' || !event.data.id || event.data.content[0].text.trimStart() !== event.data.content[0].text ||
      /[\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]|[^\S \r\n]|\r(?!\n)/u.test(event.data.content[0].text) ||
      reportedText(text) || privateOrAuthority(withoutFileApproval(text)) || uncertain.test(text)) return null
  const line = fact.source.line
  // Even a formerly valid card cannot detach a qualification on another
  // line. Only a standalone rule at this exact source may be offered.
  if (!naturalRows(text,{owner:true}).some(r => r.kind === 'constraint' && r.status === 'stated' &&
      r.line + 1 === line && r.clause + 1 === fact.source.clause && r.text === fact.text)) return null
  const legacyId = 'u' + fact.seq + '-' + line
  const spans = Array.from(sourceSpans(text)).filter(part => part.line + 1 === line)
  const selected = spans.find(part => part.clause + 1 === fact.source.clause)
  if (!selected || selected.segment.trim().replace(/[。.!！;；]$/u,'') !== fact.text) return null
  // A legacy goal or request can include the bans. Accept only independent
  // siblings which the current card can retain at their original positions.
  // A correction replaces the objective, not its independent siblings.
  // Only trace the current goal back to its own original source line.
  let origin = card.items.find(item => item.kind === 'goal' || item.kind === 'correction')
  while (origin?.kind === 'correction') origin = origin.supersedes
  const approvals = approvalClauses(card.facts)
  let goal
  let previousFileRule = false
  for (const { clause,segment } of spans) {
    const key = 'n' + fact.seq + '-' + line + '-' + (clause + 1)
    const original = segment.trim()
    const value = original.replace(/[。.!！;；]$/u,'')
    const row = card.facts.find(r => r.id === key) ?? card.withdrawn?.find(r => r.id === key)
    const fileRule = row && row.text === value && fileRules({ facts:[{...row,status:'stated'}] }).length
    // Keep the denial as source text. It does not select or change either rule.
    const deniedWithdrawal = previousFileRule && withdrawalDenial.test(original)
    previousFileRule = fileRule && (row.status === 'stated' || row.status === 'withdrawn')
    const deferredDelivery = row?.kind === 'pending' && row.status === 'stated' && row.text === value &&
      row.source?.session === session.id && row.source.seq === fact.seq &&
      row.source.line === line && row.source.clause === clause + 1 && deferredCommunication.test(original)
    if (approvals.get(key)?.text === value || fileRule || deniedWithdrawal || deferredDelivery) continue
    const explicit = goalLine.exec(value)
    if (clause === 0 && (explicit && origin?.kind === 'goal' && origin.id === legacyId && origin.seq === fact.seq ||
        row?.kind === 'goal' && row.status === 'stated' && row.text === value)) {
      goal = explicit ? explicit[1].trim() : value
      continue
    }
    return null
  }
  return { fact, event, legacyId, goal, original:selected.segment.trim() }
}

function currentRestrictions(session, card, changes) {
  const gone = new Set(), lines = new Map()
  const withdrawn = []
  for (const change of changes) {
    const target = fileClause(session,card,change.id)
    if (!target || change.event !== target.event || change.version !== target.fact.version || gone.has(change.id)) continue
    gone.add(change.id)
    lines.set(target.legacyId,target.goal)
    withdrawn.push({ ...target.fact,status:'withdrawn' })
  }
  if (!gone.size) return card
  const facts = card.facts.filter(r => !gone.has(r.id))
  const items = card.items.flatMap(item => {
    if (!lines.has(item.id)) {
      const matching = item.kind === 'ban' && item.id.startsWith('u') && facts.find(r =>
        'u' + r.seq + '-' + r.source.line === item.id && r.kind === 'constraint' && r.status === 'stated' &&
        item.text.replace(/[。.!！;；]$/u,'') === r.text && fileRules({ facts:[r] }).length)
      return matching ? [{ ...item,id:matching.id,text:matching.text }] : [item]
    }
    const goal = lines.get(item.id)
    return item.kind === 'goal' && goal ? [{ ...item,text:goal }] : []
  })
  // Preserve the surviving bans for the explicit-card self-check. Use the
  // exact natural id/text, so recovery and action checks see one source.
  for (const fact of facts) {
    if (fact.kind === 'constraint' && fact.status === 'stated' &&
        lines.has('u' + fact.seq + '-' + fact.source.line)) {
      items.push({ id:fact.id,seq:fact.seq,kind:'ban',text:fact.text })
    }
  }
  let candidateGoal = card.candidateGoal
  if (candidateGoal && lines.has(candidateGoal.id)) {
    const text = lines.get(candidateGoal.id)
    candidateGoal = text ? { ...candidateGoal,text } : null
  }
  return { ...card,items,facts,candidateGoal,withdrawn }
}

/** Select explicit facts from the owned log. Other text remains available by lookup. */
export function readSessionCard(session, pins, scope) {
  // The owner's explicit session lookup omits scope. An unknown task must not fall back to that view.
  const first = scope === undefined ? 0 : scope?.first
  const { line: firstLine = 0, clause: firstClause = 0, through = Infinity } = scope ?? {}
  if (!validEventRange(first, through) || !Number.isSafeInteger(session?.seq) || first >= session.seq) {
    return { facts: [], items: [], candidateGoal: null, requirements: [] }
  }
  const facts = []
  const progress = []
  const items = new Map()
  const requirements = new Map()
  let goal = null
  let candidateGoal = null
  for (const event of ownEvents(session, first, through)) {
    const original = userText(event)
    if (!original || containsCredential(original) || isDraftReference(original)) continue
    const text = beforeReference(original) || original
    if (!reportedText(text) && proposedTask(text)) continue
    if (!Array.isArray(event.data.content) || !event.data.content.every(b => b?.type === 'text' && typeof b.text === 'string')) continue
    const progressRows = scope ? explicitProgressRows(original) : []
    if (progressRows.length > 0) {
      const leadingLines = textOfContent(event.data.content).match(/^\s*/u)[0].split('\n').length - 1
      for (const row of progressRows) {
        if (event.seq === first && (row.line < firstLine || row.line === firstLine && firstClause > 0) ||
            privateOrAuthority(row.text)) continue
        addNatural(progress, { ...row, line:row.line + leadingLines }, event.seq, session.id)
      }
    }
    // Only the original owner message can establish a receiving task.
    // A later opener leaves the active task's objective in place.
    const opening = event.seq === first && manualHandoffGoal(original)
    const qualified = new Set()
    const wrapped = new Map()
    for (const row of opening ? [opening] : naturalRows(original, { owner:true })) {
      if (row.qualifiedBan) qualified.add(row.line)
      if (row.throughLine !== undefined) {
        // The legacy parser is line based. Never re-emit either half as an
        // unconditional ban, even when the complete fact was filtered out.
        wrapped.set(row.line, row.before)
        wrapped.set(row.throughLine, '')
      }
      if (!scope || event.seq === first && (row.line < firstLine || row.line === firstLine && row.clause < firstClause)) continue
      addNatural(facts, row, event.seq, session.id)
    }
    if (reportedText(text) || foldedCondition(text)) continue
    for (const [index, entry] of text.split(/\r?\n/u).entries()) {
      if (event.seq === first && (index < firstLine || index === firstLine && firstClause > 0)) continue
      const line = (wrapped.get(index) ?? entry).trim()
      const id = `u${event.seq}-${index + 1}`
      const source = { id, seq: event.seq }
      const correction = /^纠正\s+(u\d+-\d+)\s*[:：]\s*(.+)$/u.exec(line)
      const taskGoal = goalLine.exec(line)
      const requirement = /^(需要|已提供)\[([^\]\r\n]{1,80})\]\s*[:：]\s*(.{1,500})$/u.exec(line)
      if (correction !== null) {
        const original = items.get(correction[1])
        const replacement = correction[2].trim()
        if (original?.kind === 'ban' && original.text !== replacement && prohibition.test(replacement) && !uncertain.test(replacement)) {
          items.delete(original.id)
          // Do not retain a stale natural-language view of an explicitly corrected ban.
          for (let n = facts.length - 1; n >= 0; n--) {
            if (`u${facts[n].seq}-${facts[n].source.line}` === original.id) facts.splice(n, 1)
          }
          items.set(id, { ...source, kind: 'ban', text: replacement, supersedes: original })
        } else if (goal?.id === correction[1] && replacement !== '') {
          goal = { ...source, kind: 'correction', text: replacement, supersedes: goal }
        }
      } else if (taskGoal !== null) {
        goal = { ...source, kind: 'goal', text: taskGoal[1].trim() }
      } else if (prohibition.test(line) && !uncertain.test(line) && !qualified.has(index)) {
        // Literal owner pins are separate; an uncertain natural line must
        // never become a certain ban in a handoff check or compaction recovery.
        items.set(id, { ...source, kind: 'ban', text: line })
      } else if (requirement !== null) {
        const [, status, step, information] = requirement
        const name = step.trim()
        const content = information.trim()
        if (name === '' || content === '') continue
        const key = JSON.stringify([name, content])
        if (status === '需要') requirements.set(key, { ...source, step: name, text: content })
        else requirements.delete(key)
      } else if (request.test(line)) {
        candidateGoal = { ...source, text: excerpt(line, 200) }
      }
    }
  }
  // Pins are a separate explicit control; only owned pin receipts may appear.
  const owned = session.inheritedEventCount ?? (session.header?.isSeeded ? session.seq : 0)
  for (const pin of pins) {
    // A continuously held pin may have a newer receipt than the paused text.
    if (Number.isSafeInteger(owned) && pin.seq >= Math.max(owned, first) &&
        (pin.seq <= through || scope?.filePins?.has(pin.seq))) {
      items.set(`p${pin.seq}`, { id: `p${pin.seq}`, seq: pin.seq, kind: 'ban', text: pin.text })
    }
  }
  if (goal !== null) items.set(goal.id, goal)
  if (progress.length) {
    // Progress counts leading blank lines. Natural facts keep their existing offsets.
    const factIds = new Set(facts.map(row => row.id))
    for (const row of progress) {
      if (factIds.has(row.id)) row.id = 'progress' + row.id.slice(1)
    }
  }
  const card = {
    facts,
    items: [...items.values()].sort((left, right) => priorities[left.kind] - priorities[right.kind] || right.seq - left.seq),
    candidateGoal: goal === null ? candidateGoal : null,
    requirements: [...requirements.values()],
    ...(progress.length ? { progress } : {}),
  }
  return scope?.withdrawn?.length ? currentRestrictions(session,card,scope.withdrawn) : card
}

export function ownerProgressText(card) {
  return (card?.progress ?? []).map(({id, text, source}) =>
    '用户陈述（未独立验证）：[' + id + '] ' + text + ' · 来源 ' + source.id)
}

// The manual draft consumes the same current card as the panel. Source text is
// reference material, never a verified outcome or an execution grant.
export function handoffCardSections(card) {
  const safe = (row) => typeof row?.text === 'string' && row.text !== '' && !privateOrAuthority(row.text)
  const facts = (card?.facts ?? []).filter(row => {
    if (safe(row) || pendingApproval(row)) return true
    if (row?.kind !== 'decision' || row.status !== 'candidate' || !row.source ||
        typeof row.text !== 'string' || containsCredential(row.text)) return false
    const head = pendingDecisionHead(row.text)
    return !!head && !privateOrAuthority(head)
  })
  const suffix = row => (row.source?.id ? ' · 来源 ' + row.source.id : '') + (row.version ? ' · v' + row.version : '')
  const cite = row => `[${row.id}] ${row.text}${suffix(row)}`
  const stated = (kind) => facts.filter(row => row.kind === kind && row.status === 'stated')
  const live = new Map(stated('constraint').map(row => [row.id, row]))
  const covered = new Map([...live, ...approvalClauses(facts)])
  // Keep the complete line if even one sibling lacks a current, safe citation.
  const items = (card?.items ?? []).filter(safe).flatMap(row => {
    if (!live.size || !row.id?.startsWith('u') || row.supersedes) return [row]
    const parts = Array.from(sourceSpans(row.text))
    const first = row.kind === 'goal' ? parts.shift() : null
    if (!coversSourceClauses(row.id, parts, covered)) return [row]
    return first ? [{ ...row, text:first.segment.trim() }] : []
  })
  const goal = items.find(row => row.kind === 'goal' || row.kind === 'correction')
  const naturalGoals = stated('goal')
  const objective = goal ?? (naturalGoals.length === 1 ? naturalGoals[0] : null)
  const constraints = new Map()
  const cited = new Set()
  for (const row of [...items.filter(row => row.kind === 'ban'), ...live.values()]) {
    if (cited.has(row.id)) continue
    cited.add(row.id)
    const key = row.text.replace(/[。.!！?？;；]+$/u, '')
    const previous = constraints.get(key)
    constraints.set(key, previous ? `${previous} · 同文 [${row.id}]${suffix(row)}` : cite(row))
  }
  const pending = facts.filter(row => row.kind === 'pending' || row.status !== 'stated')
    .filter(row => row.kind !== 'decision')
    .map(row => `${row.status === 'withdrawn' ? '已撤回' : '待核验'}：${cite(row)}`)
  if (objective === null && naturalGoals.length > 1) {
    for (const row of naturalGoals) pending.push(`目标待确认：${cite(row)}`)
  }
  return {
    objective: objective ? cite(objective) : null,
    acceptance: stated('acceptance').map(cite),
    progress: objective ? ownerProgressText(card) : [],
    decisions: facts.filter(row => row.kind === 'decision').map(row =>
      `${row.status === 'stated' ? '用户陈述' : row.status === 'withdrawn' ? '已撤回' : '待核对'}：${cite(row)}`),
    constraints: [...constraints.values()],
    pending,
    nextSteps: (card?.requirements ?? []).filter(row => safe(row) && !privateOrAuthority(row.step))
      .map(row => `步骤 ${row.step} 待核验：${cite(row)}`),
  }
}

function excerpt(text, max) {
  const chars = Array.from(text)
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`
}

function lookupLabel(item) {
  if (item.id.startsWith('m')) return '原话记录（不代表当前要求）'
  if (item.status === 'withdrawn') return '已撤回'
  if (item.status === 'candidate') return '待核对'
  if (item.kind === 'pending') return '待核验'
  if (item.status === 'stated') return '用户陈述'
  // Older explicit items span the owner's session, not just the active task.
  return '登记记录（请核对是否仍适用）'
}

function lookupLine(item, text) {
  return `[${item.id}] ${lookupLabel(item)}：${text}`
}

// Translate the lowercased match back to offsets in the original string.
// İ, for instance, can become two code points. Keep the source spelling.
function matchPreview(text, query, history) {
  const folded = text.toLowerCase()
  const index = folded.indexOf(query)
  if (index < 0) return null
  if (!history && (text.length <= 150 || (text.length <= 300 && Array.from(text).length <= 150))) {
    return text.replace(/\s+/gu, ' ')
  }
  let start = index
  let end = index + query.length
  if (folded.length !== text.length) {
    let offset = 0
    start = 0
    end = 0
    for (const char of text) {
      offset += char.toLowerCase().length
      end += char.length
      if (offset <= index) start = end
      if (offset >= index + query.length) break
    }
  }
  // Reserve room for the hit before choosing context on either side.
  const width = Math.max(0, 149 - Array.from(text.slice(start, end)).length)
  const left = Math.min(start, history ? 35 : 75, Math.floor(width / 2))
  start -= left
  end = Math.min(text.length, end + Math.min(history ? 55 : 149, width - left))
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start])) start--
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end++
  const preview = (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/gu, ' ') + (end < text.length ? '…' : '')
  return excerpt(preview, 150)
}

export function lookupSession(session, card, verb, input, pins = []) {
  // Only the owner's visible receipts can match. Unpin addresses the complete
  // list, independently of panel order, filtering or the shortened preview.
  const position = (item) => pins.findIndex(pin =>
    item.id === `p${pin.seq}` && item.seq === pin.seq && item.text === pin.text) + 1
  const cardItems = [...(card.withdrawn ?? []), ...card.items, ...card.requirements, ...(card.facts ?? [])]
  if (card.candidateGoal !== null) cardItems.push({ ...card.candidateGoal, status: 'candidate' })
  // Progress rows are read by ID through their own branch, so only text search
  // needs them here. position() returns 0 for them unless an owner pin matches.
  const searchItems = [...cardItems, ...(card.progress ?? [])]
  if (verb === 'read') {
    const entry = cardItems.find((item) => item.id === input)
    const progress = card.progress?.filter(item => item.id === input && item.source.session === session.id) ?? []
    if (progress.length) {
      if (entry || progress.length > 1) {
        return failure(`此编号对应多个当前条目。请先在原会话核对来源 ${progress[0].source.id} 的原话。`)
      }
      return success(ownerProgressText({ progress })[0])
    }
    if (entry) {
      return success(lookupLine(entry, excerpt(entry.text, 4000)))
    }
    const match = /^m(\d+)$/u.exec(input)
    if (match !== null) {
      const seq = Number(match[1])
      const first = session.inheritedEventCount ?? (session.header?.isSeeded ? session.seq : 0)
      if (seq >= first && seq < session.seq && typeof session.eventAt === 'function') {
        const event = session.eventAt(seq)
        const text = event === undefined ? '' : userText(event)
        if (text !== '') return success(lookupLine({ id: `m${seq}` }, excerpt(text, 4000)))
      }
    }
    return failure('本会话没有可读的该项。')
  }
  if (input.length === 0 || input.length > 200) return failure('查找文本需 1–200 字。')
  const query = input.toLowerCase()
  const results = []
  for (const item of searchItems) {
    const preview = matchPreview(item.text, query, false)
    if (preview !== null) results.push({ ...item, text: preview, position: position(item) })
    if (results.length === 12) break
  }
  const matches = []
  for (const event of ownEvents(session)) {
    if (results.some((row) => row.seq === event.seq)) continue
    const text = matchPreview(userText(event), query, true)
    if (text === null) continue
    matches.push({ id: `m${event.seq}`, text })
    if (matches.length > 12) matches.shift()
  }
  const rows = [...results, ...matches.reverse()].slice(0, 12)
  return success(rows.length === 0 ? '本会话没有匹配项。' :
    rows.map((item) => lookupLine(item, item.text) + (item.position
      ? ` · 当前取消序号 ${item.position}，请先在原会话核对 ${item.id}` : '')).join('\n'))
}
