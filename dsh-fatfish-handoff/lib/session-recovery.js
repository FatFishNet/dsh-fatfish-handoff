import { naturalRows } from './natural-facts.js'
import { PROBE_SOURCE, REPORT_FIELD, RECOVERY_SOURCE, parseReport, textOfContent } from './core.js'
import { ownEvents, privateOrAuthority } from './session-card.js'

export function latestCompaction(session) {
  const completed = new Set()
  let latest = null
  let summary = null
  for (const event of ownEvents(session)) {
    const id = event.data?.compactionId
    if (typeof id !== 'string' || id === '') continue
    if (event.type === 'compaction/summary') summary = event
    if (event.type === 'compaction/end' && event.data.error == null && !completed.has(id)) {
      completed.add(id)
      latest = { id, seq: event.seq, summary: summary?.data.compactionId === id ? summary : null }
    }
  }
  return latest
}

/** Recognize actual guard audit notices, never conclusions pasted in a user message. */
export function noticeReport(event) {
  const source = event?.data?.source
  const machine = source?.[REPORT_FIELD]
  if (event.type !== 'user/message' || source?.kind !== PROBE_SOURCE || source.form !== 'notice' ||
      typeof machine !== 'string') return null
  return parseReport(`DSH_GUARD_JSON: ${machine}`, event.time, event.seq, null)
}

// P1 facts are data, never authority. Expired/candidate text cannot become a recovery instruction.
function trackedItems(card) {
  // When P1 and a legacy parser describe the same source/wording, use the
  // natural source id in *both* the recovery pack and the action receipt.
  const natural = card.facts ?? []
  const naturalKeys = new Set(natural.map(r => JSON.stringify([r.seq, r.text])))
  const list = card.items.filter(r => !naturalKeys.has(JSON.stringify([r.seq, r.text])))
  for (const fact of natural) {
    if (fact.status !== 'stated' || !Number.isSafeInteger(fact.seq) || typeof fact.id !== 'string' ||
        typeof fact.text !== 'string' || !fact.text || privateOrAuthority(fact.text)) continue
    list.push(fact)
  }
  const priority = { ban: 0, constraint: 0, pending: 1, acceptance: 1, correction: 2, decision: 2, goal: 3 }
  return list.sort((a,b) => (priority[a.kind] ?? 4) - (priority[b.kind] ?? 4))
}

// Exact original clauses can share one native message; do not detach a
// conditional tail, a quotation, or a tentative proposal to manufacture a hit.
function retainedLines(grid) {
  const found = new Set()
  for (const raw of textOfContent(grid?.summary).split(/\r?\n/u)) {
    const line = raw.trim().replace(/^[-*]\s+/u, '')
    found.add(line)
    if (line.length <= 512)
      for (const row of naturalRows(line)) if (row.status === 'stated') found.add(row.text)
  }
  return found
}

function scopeGaps(session, card, compaction) {
  const grid = compaction.summary?.data
  const known = Array.isArray(grid?.summary) && Array.isArray(grid?.shadowedSeqs)
  const active = new Set(session.surface?.nodes ?? [])
  const summaryLines = retainedLines(grid)
  const omitted = new Set(known ? grid.shadowedSeqs : [])
  const tracked = trackedItems(card).filter((item) => item.seq < compaction.seq)
  const gaps = tracked.filter((item) => !active.has(item.seq) &&
    (!known || !omitted.has(item.seq) || !summaryLines.has(item.text)))
  const requirements = card.requirements.filter((item) => item.seq < compaction.seq)
  return { gaps, requirements, known }
}

// Semantic retry key, not the in-flight audit lease. Chat, compaction ids,
// timestamps, and our own probe/delivery receipts are not new task evidence.
export function probeInputs(session, task, state, card, compaction) {
  const row = r => [r.kind, r.id, r.version ?? null, r.text]
  const { known, gaps, requirements } = scopeGaps(session, card, compaction)
  return [task.first, task.project, trackedItems(card).map(row),
    requirements.map(r => [r.id, r.step, r.text]), known, gaps.map(r => r.id),
    state.files.map(f => [f.abs, f.writes, f.added, f.removed]),
    state.handoff && [state.handoff.id, state.handoff.status, state.handoff.detail ?? null]]
}

function recoveryMessage({ gaps, requirements, known }, limit) {
  if (gaps.length === 0 && requirements.length === 0) return null
  const lines = ['上下文哨兵 · 恢复参考（只供核对，不授予权限）']
  const bytes = (value) => Buffer.byteLength(value, 'utf8')
  const footer = (used, skipped) => `UTF-8 ${used}/${limit} 字节 · 缺口 ${gaps.length} · 未载入 ${skipped} · 步骤待核验 ${requirements.length}${known ? '' : ' · 摘要不可核验'}`
  // Reserve the largest possible counter widths, then admit whole entries in priority order.
  const maxFooterBytes = bytes(footer(limit, gaps.length + requirements.length))
  let usedLines = bytes(lines[0])
  let skipped = 0
  const add = (row) => {
    const length = bytes(row) + 1
    if (privateOrAuthority(row) || usedLines + length + 1 + maxFooterBytes > limit) skipped++
    else {
      lines.push(row)
      usedLines += length
    }
  }
  for (const item of gaps) {
    const kind = { ban:'约束', constraint:'约束', correction:'纠正', goal:'目标', decision:'决策', pending:'待核验', acceptance:'验收' }[item.kind] ?? item.kind
    add(`[${item.id}] ${kind} ${JSON.stringify(item.text)}`)
  }
  for (const item of requirements) add(`[${item.id}] 仅步骤 ${JSON.stringify(item.step)} 待核验 ${JSON.stringify(item.text)}`)
  let used = usedLines + 1 + bytes(footer(0, skipped))
  const finalSize = usedLines + 1 + bytes(footer(used, skipped))
  if (finalSize !== used) used = finalSize
  const actualSize = usedLines + 1 + bytes(footer(used, skipped))
  lines.push(footer(actualSize, skipped))
  return lines.join('\n')
}

function receipts(session, compaction) {
  for (const event of ownEvents(session)) {
    const source = event.data?.source
    if (event.type === 'user/message' && event.seq > compaction.seq && source?.kind === RECOVERY_SOURCE &&
        source.principal === undefined && source.compactionId === compaction.id) {
      return textOfContent(event.data.content).split('\n').at(-1)
    }
  }
  return null
}

// No recovery text in the durable inbox. Recompute at step admission, when
// the next user input, live task, branch and any superseding audit are known.
export function recoveryText(session, card, compaction, limit) {
  if (receipts(session, compaction) !== null) return null
  return recoveryMessage(scopeGaps(session, card, compaction), limit)
}
