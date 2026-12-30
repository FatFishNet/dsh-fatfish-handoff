/**
 * dsh-fatfish-handoff — host half.
 *
 * Works beside dsh-context: dsh-context tells you what the context is made of;
 * this plugin decides when the context can no longer prove itself, by running
 * the three behavioral tests after every compaction, and by making the handoff
 * cheap (`/handoff`).
 *
 * Design rule: the number of compactions is only a timestamp. The verdict is
 * always behavioral:
 *   A. can it recite the immovable constraints?
 *   B. can it list changed files with reasons, at file level?
 *   C. can it give the next step and a runnable verify command?
 */

import { naturalRows } from './lib/natural-facts.js'
import { createHash, randomUUID } from 'node:crypto'
import { admitHandoffReceipts, installHandoffCheck, safeBan } from './lib/handoff-check.js'
import { reviewScope } from './lib/handoff-review.js'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { projectScope } from './lib/project-scope.js'
import { explicitCommand, failure, handoffCardSections, lookupSession, privateOrAuthority, readSessionCard, success, captureTaskBoundary, userText, draftFormatNote } from './lib/session-card.js'
import { probeInputs, recoveryText, latestCompaction, noticeReport } from './lib/session-recovery.js'
import {
  HANDOFF_SCOPE_NOTICE,
  HANDOFF_WITHDRAWAL_NOTICE,
  DRAFT_PIN_NOTICE,
  PROBE_MARKER,
  PROBE_SOURCE,
  RECOVERY_SOURCE,
  REPORT_FIELD,
  resumesTask,
  STATE_VERSION,
  MAX_PINS,
  MAX_PIN_LENGTH,
  applyGuardEvent,
  assessReport,
  buildHandoffInstruction,
  buildHandoffMarkdown,
  buildProbePrompt,
  buildStatusText,
  buildVerdictNotice,
  buildView,
  checkTaskCard,
  handoffTargetLabel,
  initialGuardState,
  isDraftReference,
  matchesAuditCompaction,
  currentReview,
  parseHandoffCommand,
  parseReport,
  parseCompleteReport,
  stateSchema,
  textFromOutput,
  viewSchema,
} from './lib/core.js'

export const name = 'dsh-fatfish-handoff'
export const inject = ['commands', 'agents', 'sessionProjections']

const DEFAULTS = {
  enabled: true,
  autoProbe: true,
  probeDelayMs: 1200,
  cooldownMs: 10 * 60 * 1000,
  rootsOnly: true,
  handoffDir: '.dsh-handoff',
  // Run the self-check in a fork child so the A/B/C answer never lands in the
  // user's conversation; only the verdict comes back.
  backgroundProbe: true,
  probeProvider: 'fork',
  probeTimeoutMs: 120_000,
  // Structural triggers decide *when* to test; they never grade the result.
  // Fire a background check when the next request would use this much of the
  // window, and/or every N steps. No compaction required.
  pressureProbe: true,
  pressureThreshold: 0.7,
  stepProbeInterval: 0,
  recoveryMaxBytes: 1600,
}

const VIEW_CACHE = new WeakMap()

function boolOption(value, fallback) {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

function numberOption(value, fallback, min, max) {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function normalizeOptions(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return {
    enabled: boolOption(raw.enabled, DEFAULTS.enabled),
    // Preserve existing trigger combinations. An invalid explicit manual setting
    // must not silently authorize automatic model checks.
    manualChecksOnly: boolOption(raw.manualChecksOnly, raw.manualChecksOnly !== undefined),
    autoProbe: boolOption(raw.autoProbe, DEFAULTS.autoProbe),
    probeDelayMs: numberOption(raw.probeDelayMs, DEFAULTS.probeDelayMs, 0, 60_000),
    cooldownMs: numberOption(raw.cooldownMs, DEFAULTS.cooldownMs, 0, 24 * 60 * 60 * 1000),
    rootsOnly: boolOption(raw.rootsOnly, DEFAULTS.rootsOnly),
    recoveryMaxBytes: Math.floor(numberOption(raw.recoveryMaxBytes, DEFAULTS.recoveryMaxBytes, 384, 12_000)),
    handoffDir:
      typeof raw.handoffDir === 'string' && raw.handoffDir.trim().length > 0
        ? raw.handoffDir.trim()
        : DEFAULTS.handoffDir,
    backgroundProbe: boolOption(raw.backgroundProbe, DEFAULTS.backgroundProbe),
    probeProvider:
      typeof raw.probeProvider === 'string' && raw.probeProvider.trim().length > 0
        ? raw.probeProvider.trim()
        : DEFAULTS.probeProvider,
    probeTimeoutMs: numberOption(raw.probeTimeoutMs, DEFAULTS.probeTimeoutMs, 5_000, 10 * 60 * 1000),
    pressureProbe: boolOption(raw.pressureProbe, DEFAULTS.pressureProbe),
    pressureThreshold: numberOption(raw.pressureThreshold, DEFAULTS.pressureThreshold, 0.1, 0.95),
    stepProbeInterval: numberOption(raw.stepProbeInterval, DEFAULTS.stepProbeInterval, 0, 1000),
  }
}

// Keep the log fold deterministic. Check the current Git scope only at read
// boundaries, including restored snapshots and live projection updates.
function scopedState(state) {
  if (!state.report?.inbox || state.report.project === projectScope({ header: { cwd: state.cwd } })) return state
  const probe = state.probe.answerSeq === state.report.seq
    ? { ...state.probe, status: '历史自检，当前任务待核验' } : state.probe
  return { ...state, report: null, probe }
}

function cacheView(state) {
  const visible = scopedState(state)
  const cached = VIEW_CACHE.get(state)
  if (cached && cached.report === visible.report) return cached.view
  const view = buildView(visible)
  VIEW_CACHE.set(state, { report: visible.report, view })
  return view
}

/**
 * Project one just-finished background verdict into a state snapshot that
 * `buildStatusText` can render.
 *
 * Older hosts fold the notice only on the next model step. This snapshot
 * makes the command response independent of the host's inbox support.
 */
function withFreshReport(state, outcome) {
  const now = Date.now()
  return {
    ...state,
    probe: {
      ...state.probe,
      status: 'answered',
      answerAt: now,
      answeredForCompactionSeq: state.lastCompaction?.seq ?? state.probe.forCompactionSeq,
      answerText: '',
    },
    report: { ...outcome.report, assessment: outcome.assessment },
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context
 * @param {object} config - row config from the bundle patch / profile patch
 */
export function apply(ctx, config) {
  const options = normalizeOptions(config)
  const logger = typeof ctx.logger === 'function' ? ctx.logger('dsh-fatfish-handoff') : console
  if (!options.enabled) {
    logger.info('dsh-fatfish-handoff is disabled by config')
    return
  }

  const timers = new Map()
  const lastAutoAt = new Map()
  const stepCounts = new Map()
  const lastTotals = new Map()
  const tasks = new WeakMap()
  // A reference in an empty session can be followed by one owner statement.
  // Keep it out of task state, automatic recovery, audits and transfers.
  const draftHints = new WeakMap()
  const compactTasks = new WeakMap()
  const pendingAudits = new WeakMap()
  const foreground = new WeakMap()
  const reportedAudits = new WeakMap()
  const activeAudits = new WeakMap()
  const autoAttempts = new WeakMap() // one attempt per unchanged evidence version; never store conversations
  const guestTurns = new WeakSet()
  const approvedPins = new WeakMap()
  const pinReceipts = new WeakMap()
  // Keep live scope proof separate from the persistent pin list. Loss of
  // proof requires confirmation, never propagation of an old permission.
  const restorablePins = new WeakMap()
  const scheduledCompactions = new WeakMap()

  // Older hosts may acknowledge followup() before the request reaches
  // their projection. Show the new target without minting a receipt.
  const latestHandoffs = new WeakMap()
  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    const question = foreground.get(agent.session)
    if (question && !question.admitted && question.id === message?.id) foreground.delete(agent.session)
    if (message?.id && latestHandoffs.get(agent.session)?.id === message.id) {
      latestHandoffs.set(agent.session, { id: message.id, status: 'cancelled' })
    }
  })
  const reviewedTask = (session, state) => {
    const task = session && tasks.get(session)
    return task && task.through === undefined && !guestTurns.has(session) && session.id === state.sessionId &&
      session.header?.cwd === state.cwd && task.project === projectScope(session) ? task : null
  }
  const needsReviewScope = (session, state) => state.reviewSeq != null &&
    (!reviewedTask(session, state) || !isMainSession(session) || !isOwner())
  const commandStatus = (session, state) => {
    if (needsReviewScope(session, state)) {
      return buildStatusText({ ...state, report:null, userVerdict:null, handoff:null }) +
        '\n- 本次会话的原任务范围待确认。请核对原话和仍生效的限制，再明确当前目标。旧核对不会延续。'
    }
    const latest = latestHandoffs.get(session)
    if (latest?.status === 'cancelled') {
      return buildStatusText({ ...state, handoff: null }) + '\n- 最近的交接请求已取消。请勿把旧文件当作本次成稿。'
    }
    if (!latest && state.handoff && state.handoff.status !== 'cancelled') {
      return buildStatusText(state) + '\n- 这里只显示宿主已记录的请求。重新打开会话后，请按原请求的目标文件名核对。'
    }
    if (!latest || latest.id === state.handoff?.id) return buildStatusText(state)
    return buildStatusText({ ...state, handoff: latest })
  }

  // A replay can retain a later verdict while losing the live task on
  // which it depended. Keep that history in the fold, not in current views.
  const reviewState = (state) => {
    if (state.reviewSeq == null && !state.report?.questionId) return state
    let session
    try { session = ctx.agents.get(state.sessionId)?.session } catch { /* detached snapshot */ }
    if (state.report?.questionId) state = foregroundState(session, state)
    if (state.reviewSeq == null) return state
    const task = reviewedTask(session, state)
    if (task) {
      const report = state.report?.seq < task.first ? null : state.report
      const userVerdict = state.userVerdict?.seq < task.first ? null : state.userVerdict
      // The log has no dispatch event for a fork or an undelivered question.
      // Keep an old due slot only for its live task and unstarted first check.
      const compact = compactTasks.get(session)
      const seq = state.probe.forCompactionSeq
      if (state.probe.status === 'due' && seq < state.reviewSeq &&
          (compact?.task !== task || compact.seq !== seq || compact.startedAtSeq <= state.reviewSeq)) {
        return { ...state, report, userVerdict, probe: { ...state.probe, status: 'none', forCompactionSeq: null } }
      }
      return report === state.report && userVerdict === state.userVerdict ? state : { ...state, report, userVerdict }
    }
    return { ...state, report:null, userVerdict:null, handoff:null, firstAudit:null,
      probe:{ ...state.probe, status:'历史自检，当前任务待核验' } }
  }

  /** Read the guard projection state; never throw into a command or event handler. */
  const readState = (session) => {
    try {
      return scopedState(reviewState(ctx.sessionProjections.stateOf(session, 'fatfishHandoff') ?? initialGuardState(session.header)))
    } catch (error) {
      logger.warn(`dsh-fatfish-handoff: cannot read projection state: ${String(error)}`)
      return initialGuardState(session.header)
    }
  }

  /** Whether this session belongs to a runtime root agent (not a subagent). */
  const isRootSession = (session, strict = false) => {
    if (!strict && !options.rootsOnly) return true
    if (session.header?.origin === 'subagent' || session.header?.delegationDepth > 0) return false
    try {
      const agent = agentOf(session)
      if (!agent || agent.session !== session) return false
      // DSH 0.2.2 omits depth on top-level sessions and moved tree lookup.
      const trees = serviceOf('subagents')
      if (typeof trees?.rootOf === 'function') return trees.rootOf(agent) === agent
      if (typeof ctx.agents.roots === 'function') {
        return ctx.agents.roots().includes(agent)
      }
    } catch {
      return false
    }
    return (session.header?.delegationDepth ?? (strict ? null : 0)) === 0
  }

  /** Resolve the live agent for one session. */
  const agentOf = (session) => {
    try {
      return ctx.agents.get(session.id) ?? undefined
    } catch {
      return undefined
    }
  }

  /**
   * Build one host-shaped inbox message.
   *
   * The host splices `agent.followup()`/`agent.inject()` payloads into the
   * request as they are, and only assigns an identity — it does not infer a
   * role. A bare `{ content, source }` therefore reaches the provider with no
   * `role`, and the whole request fails to deserialize (`messages[n]: missing
   * field role`). Mirror `createUserMessage()` from `@deepseek-ai/dsh-llm`:
   * always carry a role and a stable id.
   */
  const createInboxMessage = (input) => ({
    ...input,
    role: 'user',
    id: randomUUID(),
  })

  const isMainSession = (session) => session.header?.origin !== 'subagent' &&
    !(session.header?.delegationDepth > 0) && isRootSession(session, true)

  const retainedTask = (session) => {
    const task = tasks.get(session)
    if (task === undefined) return null
    if (task.project === projectScope(session)) return task
    tasks.delete(session)
    return null
  }
  const currentTask = session => {
    const task = retainedTask(session)
    return task?.through === undefined ? task : null
  }
  const suspendedReference = (session, pins) => {
    const task = retainedTask(session)
    if (!task || task.through === undefined || guestTurns.has(session)) return []
    const card = readSessionCard(session, pins, task)
    const sections = handoffCardSections(card)
    const source = `m${task.through + 1}`
    const pending = lookupSession(session, card, 'read', source).kind === 'success'
      ? `请先在原会话核对来源 ${source} 的未归属消息。`
      : '未归属消息原话不可回查，请重新确认当前目标和适用约束。'
    const hasOriginal = card.facts.some(row => row.kind === 'constraint' && row.status === 'stated' &&
      row.source?.id && row.text && !privateOrAuthority(row.text))
    const sourceGuide = hasOriginal
      ? ['只读回查历史原话：对带「来源」的历史约束，在原会话核对来源行，填写该条「来源」后的 m 编号。n 编号仅标识历史条目。']
      : []
    return [`上次已确认的任务（历史参考，不是当前目标、最新约束或授权）：作用域待核验。${pending}`,
      ...sourceGuide,
      ...[sections.objective, ...sections.acceptance, ...sections.decisions, ...sections.constraints, ...sections.pending, ...sections.nextSteps]
        .filter(Boolean).map(text => '历史参考：' + text)]
  }

  const review = reviewScope(safeBan)
  const observeTask = (session, event) => {
    review.observe(session, event)
    if (typeof session.eventAt !== 'function' || !Number.isSafeInteger(event.seq)) return
    const committed = session.eventAt(event.seq)
    if (committed === undefined || committed.seq < (session.inheritedEventCount ?? 0)) return
    const hint = draftHints.get(session)
    const latest = committed.seq === session.seq - 1 && committed.seq !== hint?.seq
    const source = committed.data?.source
    if (latest && hint) {
      // DSH commits its startup messages after the first owner message.
      const startup = committed.seq === event.seq && committed.type === 'user/message' &&
        committed.data?.role === 'user' && source?.principal === undefined &&
        (source?.kind === 'runtime-context' || source?.kind === 'skill-catalog')
      if (!startup || hint.note || hint.project !== projectScope(session)) draftHints.delete(session)
    }
    if (source?.kind === 'user' && source.principal !== undefined) {
      guestTurns.add(session)
      compactTasks.delete(session)
      pendingAudits.delete(session)
      return
    }
    const text = userText(committed)
    if (text === '') return
    guestTurns.delete(session)
    const plainOwnerText = committed.data.content.every(b => b?.type === 'text' && typeof b.text === 'string')
    const existing = currentTask(session)
    const boundary = plainOwnerText ? captureTaskBoundary(text, Boolean(existing)) : { kind:'unknown' }
    // A session-only attempt has no card. Retire it on a new goal or an
    // actual owner fact, never on a replay, a tentative suggestion or chat.
    if (latest && autoAttempts.has(session) && (boundary.kind === 'start' ||
        (boundary.kind === 'same' && !resumesTask(text) && !isDraftReference(text) &&
          naturalRows(text, { owner:true }).some(row => row.status === 'stated')))) {
      autoAttempts.delete(session)
    }
    if (latest && boundary.kind === 'same' && !tasks.has(session)) {
      if (isDraftReference(text)) {
        const project = projectScope(session)
        if (project !== null) draftHints.set(session, { project, seq:committed.seq })
      } else if (hint && !hint.note && hint.project === projectScope(session)) {
        const note = draftFormatNote(text, committed.seq)
        if (note) draftHints.set(session, { project:hint.project, seq:committed.seq, note })
      }
    }
    // Freeze the last confirmed messages without losing the checkpoint's
    // identity. currentTask still withholds this card from recall and delivery.
    if (boundary.kind === 'unknown' && existing) {
      existing.through = event.seq - 1
      existing.filePins = new Set(trustedPins(session, readState(session))
        .filter(pin => pin.seq >= existing.first && pin.seq <= existing.through).map(pin => pin.seq))
    }
    if (existing && !resumesTask(text)) existing.changed = event.seq
    if (boundary.kind === 'start') {
      const project = existing?.project ?? projectScope(session)
      if (project !== null) tasks.set(session, { project, first: event.seq, line: boundary.line, clause: boundary.clause ?? 0 })
    }
  }

  const isOwner = () => {
    const principal = ctx.invocation?.peer?.principal
    return principal === undefined || principal.kind === 'owner'
  }

  const ownerCommand = (agent, invocation, rootOnly = true) => {
    if (!isOwner() || agentOf(agent.session) !== agent || (rootOnly && !isMainSession(agent.session))) return null
    return explicitCommand(agent.session, invocation)
  }

  const trustedPins = (session, state) => state.pins.filter((pin) => approvedPins.get(session)?.has(pin.seq))

  // No task means no card, history lookup or recovery binding. Count only
  // observable changes in this live session, independent of compression IDs.
  const unboundRevision = (session, state) => createHash('sha256').update(JSON.stringify([
    projectScope(session), trustedPins(session, state).map(pin => pin.seq),
    state.files.map(f => [f.abs, f.writes, f.added, f.removed]),
    state.handoff && [state.handoff.id, state.handoff.status, state.handoff.detail ?? null],
  ])).digest('hex')

  const auditScope = (session) => {
    const task = currentTask(session)
    const head = task && projectScope(session, { withHead:true })
    return { task, changed:task?.changed, project:task?.project ?? projectScope(session),
      head:head?.head, revision:readState(session).auditRevision }
  }
  const matchesScope = (session, scope, state) => {
    if (!scope || guestTurns.has(session) || scope.revision !== (state ?? readState(session)).auditRevision) return false
    const task = currentTask(session)
    if (scope.task !== task || scope.changed !== task?.changed) return false
    if (!task) return scope.project === projectScope(session)
    const origin = session.eventAt?.(task.first)
    const head = projectScope(session, {withHead:true})
    return origin?.seq === task.first && Boolean(userText(origin)) &&
      head?.scope === scope.project && head.head === scope.head
  }

  const compareTask = (session, state, task, report) => task === null ? null :
    checkTaskCard(readSessionCard(session, trustedPins(session, state), task), report, session.header?.cwd)

  // Keep the replayable fold free of task material. Only a live, admitted
  // question can resolve a provisional answer, for both commands and the dock.
  const foregroundState = (session, state) => {
    const question = foreground.get(session)
    const report = state.report
    if (!question?.admitted || question.id !== report.questionId || question.agent !== agentOf(session) ||
        !matchesScope(session, question.scope, state) || !matchesAuditCompaction(question.target, state.lastCompaction) ||
        (question.answer && question.answer.seq !== report.seq)) {
      const probe = state.probe.answerSeq === report.seq
        ? { ...state.probe, status:'历史自检，当前任务待核验' } : state.probe
      return { ...state, report:null, probe }
    }
    if (!question.answer) {
      const check = compareTask(session, state, question.scope.task, report)
      question.answer = { seq: report.seq, assessment: assessReport(state, report, check) }
    }
    return { ...state, report:{ ...report, assessment:question.answer.assessment } }
  }

  const beginAudit = (session) => {
    const { lastCompaction:compaction, reviewSeq } = readState(session)
    const compact = compactTasks.get(session)
    if (compact && compact.seq === compaction?.seq) compact.startedAtSeq ??= session.seq
    return { guardCompactionId: compaction?.compactionId ?? null, guardCompactionSeq: compaction?.seq ?? null,
      ...(reviewSeq == null ? {} : { guardReviewSeq:reviewSeq }) }
  }

  // The native fork copies only through the last completed turn. A manual
  // /compact may be newer than that turn. Never score its pre-compression seed.
  const waitingForTurn = (session) => {
    if (!options.backgroundProbe || options.probeProvider !== 'fork' ||
        typeof serviceOf('subagents')?.rootOf !== 'function') return false
    const compaction = readState(session).lastCompaction
    if (!compaction || compaction.failed || typeof session.eventAt !== 'function') return false
    for (let i = session.seq - 1; i > compaction.seq; i--) {
      if (session.eventAt(i)?.type === 'turn/end') return false
    }
    return true
  }

  const finishRecovery = (session, compaction) => {
    if (!options.autoProbe || compaction === null || !isMainSession(session)) return
    const captured = compactTasks.get(session)
    if (captured?.id === compaction.id && captured.task !== null && captured.task === currentTask(session)) {
      captured.ready = true
    }
  }

  // The driver can claim a queued notice and an unrelated new task together.
  // Wait until the final admitted batch. Never append inside session/event.
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    let decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const session = agent.session
    const isQuestion = row => row.source?.kind === PROBE_SOURCE && (row.source.guardAuditRevision !== undefined ||
      (row.source.form !== 'notice' && row.source.guardCompactionSeq !== undefined) ||
      (Array.isArray(row.content) && row.content.some(b => typeof b?.text === 'string' && b.text.includes(PROBE_MARKER))))
    // A checkpoint is local bookkeeping, never model input. Queued foreground
    // questions and handoffs from an earlier revision cannot run later.
    if (decision.messages.some(row => row.source?.kind === PROBE_SOURCE)) {
      const state = readState(session)
      const sameTask = decision.messages.every(input => input.source?.kind !== 'user' ||
        (Array.isArray(input.content) && input.content.every(b => b?.type === 'text' && typeof b.text === 'string') &&
          resumesTask(userText({ type:'user/message', data:input }))))
      const admitQueued = row => {
        if (isQuestion(row)) {
          const question = foreground.get(session)
          if (!question || question.id !== row.id || question.admitted) return false
          const valid = sameTask && !decision.messages.some(m => m.source?.guardDraft) &&
            question.agent === agent && agentOf(session) === agent && row.role === 'user' &&
            row.source.principal === undefined && row.source.form === undefined && row.source[REPORT_FIELD] === undefined &&
            !needsReviewScope(session, state) &&
            matchesScope(session, question.scope, state) && matchesAuditCompaction(question.target, state.lastCompaction) &&
            matchesAuditCompaction(row.source, state.lastCompaction) && row.source.guardAuditRevision === state.auditRevision &&
            Array.isArray(row.content) && row.content.length === 1 &&
            row.content[0]?.type === 'text' && row.content[0].text === question.prompt
          if (valid) question.admitted = true
          else foreground.delete(session)
          return valid
        }
        if (row.source.guardDraft === undefined) return true
        if (state.reviewSeq == null && !row.source.guardDraftBound) return true
        const queued = latestHandoffs.get(session)
        if (!queued?.admit || queued.id !== row.id) return false
        const valid = queued.admit(agent,row,state) && sameTask
        delete queued.admit
        if (!valid) {
          latestHandoffs.set(session,{ id:row.id, status:'cancelled' })
          handoffCheck.cancel(session)
        }
        return valid
      }
      const valid = decision.messages.filter(row => row.source?.kind !== PROBE_SOURCE ||
        (!row.source.guardRecheck && currentReview(state,row.source) && admitQueued(row)))
      if (valid.length !== decision.messages.length) decision = { ...decision,messages:valid }
    }
    if (decision.messages.some(row => row.source?.guardHandoff)) {
      const admitted = admitHandoffReceipts(decision.messages, session.id, readState(session).handoff)
      decision = { ...decision, messages: admitted }
    }
    const captured = compactTasks.get(session)
    const messages = decision.messages
    const notice = (row) => row.source?.kind === PROBE_SOURCE && row.source.form === 'notice' &&
      typeof row.source[REPORT_FIELD] === 'string'
    const legacy = (row) => row.source?.kind === RECOVERY_SOURCE
    if (!captured?.ready && !messages.some((row) => notice(row) || legacy(row))) return decision
    const users = messages.filter((row) => row.source?.kind === 'user')
    const continuing = users.length > 0 && users.every((row) => resumesTask(userText({ type: 'user/message', data: row })))
    const task = currentTask(session)
    const sameScope = isMainSession(session) && continuing && task === captured?.task
    const active = readState(session).lastCompaction
    const pending = pendingAudits.get(session)
    // A verdict can quote a conflicting filename. A recovery can also
    // reintroduce omitted pins or supply answers to the foreground check.
    const dedicated = messages.some(row => row.source?.guardDraft || isQuestion(row))
    const filtered = messages.filter((row) => !legacy(row) && (!notice(row) ||
      (!dedicated && pending?.id === row.id && (continuing || (users.length === 0 && pending.wake)) &&
        matchesScope(session, pending.scope) && matchesAuditCompaction(row.source, active))))
    const accepted = filtered.length === messages.length ? decision : { ...decision, messages: filtered }
    if (dedicated || !sameScope || task === null || !captured.ready || filtered.length === 0 || active?.compactionId !== captured.id) return accepted
    const compaction = latestCompaction(session)
    if (compaction?.id !== captured.id) return accepted
    const card = readSessionCard(session, trustedPins(session, readState(session)), task)
    const text = recoveryText(session, card, compaction, options.recoveryMaxBytes)
    if (text === null) return accepted
    const reference = createInboxMessage({
      content: [{ type: 'text', text }],
      source: { kind: RECOVERY_SOURCE, compactionId: captured.id },
    })
    return { ...accepted, messages: [...filtered, reference] }
  }, { prepend: true })

  /** Queue the three-test probe through the agent's ordinary next-turn inbox. */
  const queueProbe = (agent, reason) => {
    if (typeof agent?.followup !== 'function') {
      throw new Error('the live agent does not accept follow-up messages')
    }
    const session = agent.session
    const scope = auditScope(session)
    const target = beginAudit(session)
    const prompt = buildProbePrompt(reason)
    const message = createInboxMessage({
      content: [{ type:'text', text:prompt }],
      source: { kind:PROBE_SOURCE, ...target, guardAuditRevision:scope.revision },
    })
    const previous = foreground.get(session)
    foreground.set(session, { id:message.id, agent, scope, target, prompt })
    try {
      agent.followup(message)
    } catch (error) {
      if (previous) foreground.set(session, previous)
      else foreground.delete(session)
      throw error
    }
  }

  /** Resolve an optional host service without failing when it is absent. */
  const serviceOf = (serviceName) => {
    try {
      if (typeof ctx.get !== 'function') return undefined
      return ctx.get(serviceName, false) ?? undefined
    } catch {
      return undefined
    }
  }

  /** The subagent service, when this composition exposes fork/activation slots. */
  const subagentService = () => {
    // Never touch `ctx.subagents` as a property: cordis throws
    // `cannot get property "subagents" without inject` unless the service is
    // declared in `inject`, and declaring it would make the plugin refuse to
    // load at all in compositions without subagents. `ctx.get()` is the
    // declaration-free accessor (same one used for `tokenMeter`).
    const service = serviceOf('subagents')
    if (service === undefined || service === null) return undefined
    return typeof service.startActivation === 'function' ? service : undefined
  }

  /**
   * Run one self-check in a fork child instead of in this conversation.
   *
   * The child inherits the parent's completed turns, so it is measured on
   * exactly the same working memory, but it answers in its own session. Nothing
   * it writes reaches the user's transcript: only the verdict comes back.
   *
   * @returns {{report: object, assessment: object}|null} null when the backend
   * is unavailable, times out, or the child produced no parsable report.
   */
  const runBackgroundProbe = async (session, agent, reason, attempted) => {
    const subagents = subagentService()
    if (subagents === undefined) return null
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    const timer = setTimeout(() => {
      try {
        controller?.abort()
      } catch {
        // ignore
      }
    }, options.probeTimeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    let activation
    try {
      // Current hosts accept a flat spec. Keep the same input for older hosts
      // without retrying a potentially billable activation.
      const scope = auditScope(session)
      if (!matchesScope(session, scope)) return null
      const request = { prompt: [{ type: 'text', text: buildProbePrompt(reason) }], parent: agent }
      attempted?.()
      activation = await subagents.startActivation({
        provider: options.probeProvider,
        label: `fatfish-handoff-probe:${session.id}`,
        ...request,
        request,
        delivery: 'caller',
        signal: controller?.signal,
      })
      const result = await activation.result
      const stopReason = result?.stopReason
      if (typeof stopReason === 'string' && stopReason !== 'completed') {
        logger.warn(`dsh-fatfish-handoff: background probe stopped with ${stopReason}`)
        return null
      }
      const answer = textFromOutput(result?.output)
      if (typeof answer !== 'string' || Buffer.byteLength(answer, 'utf8') > 65536) return null
      const state = readState(session)
      const manual = reason === 'manual'
      const parse = manual ? parseReport : parseCompleteReport
      const report = parse(answer, Date.now(), 0, state.lastCompaction?.seq ?? null)
      if (report === null || (!manual && stopReason !== 'completed')) {
        logger.warn('dsh-fatfish-handoff: background probe answered without a parsable report')
        return null
      }
      if (!matchesScope(session, scope)) return null
      const cardCheck = compareTask(session, state, scope.task, report)
      return { report, scope, cardCheck, assessment: assessReport(state, report, cardCheck) }
    } finally {
      clearTimeout(timer)
      try {
        await activation?.dispose?.()
      } catch {
        // disposal is best effort; the activation already settled
      }
    }
  }

  const durableInbox = (agent) => {
    const session = agent.session
    if (!agent.inbox || !session.id || session.header?.id !== session.id || !Number.isSafeInteger(session.seq)) return false
    try {
      const inbox = ctx.sessionProjections.stateOf(session, 'inbox')
      return Array.isArray(inbox?.['next-turn']) && Array.isArray(inbox?.['next-step'])
    } catch {
      return false
    }
  }

  /**
   * Fold one background verdict back into the session.
   *
   * `inject()` adds model-facing context without waking the driver, so the
   * verdict lands in the durable log (and the dock) without spending a turn.
   * The machine report rides in `source[REPORT_FIELD]`; the visible text is the
   * human account only.
   */
  const deliverVerdict = (agent, outcome, target) => {
    if (agent === undefined || !matchesScope(agent.session, outcome.scope)) return false
    const notice = buildVerdictNotice(outcome.report, outcome.assessment)
    const message = createInboxMessage({
      content: [{ type: 'text', text: notice.text }],
      source: {
        kind: PROBE_SOURCE,
        form: 'notice',
        summary: notice.summary,
        [REPORT_FIELD]: JSON.stringify(outcome.report),
        guardCardCheck: outcome.cardCheck,
        guardCardVersion: STATE_VERSION,
        ...target,
      },
    })
    // Bind the notice to this insertion, not to a future model turn. Older
    // hosts without a durable inbox keep the user/message delivery path.
    const session = agent.session
    if (durableInbox(agent)) {
      message.source.guardInbox = { session: session.id, seq: session.seq, id: message.id, project: outcome.scope.project }
    }
    // Preserve the existing red wake-up policy. Quiet reports cost no extra turn.
    const red = outcome.assessment !== null && outcome.assessment !== undefined && outcome.assessment.level === 'red'
    const running = agent.status === 'running'
    pendingAudits.set(agent.session, { scope: outcome.scope, id: message.id, wake: red && !running })
    if (red && !running && typeof agent.followup === 'function') {
      try {
        agent.followup(message)
        return 'followup'
      } catch (error) {
        logger.warn(`dsh-fatfish-handoff: followup delivery failed, falling back to inject: ${String(error)}`)
      }
    }
    if (typeof agent.inject !== 'function') return false
    agent.inject(message)
    return 'inject'
  }

  /**
   * Ask the model to write the handoff itself.
   *
   * The plugin only knows the deterministic state; the reasons, rejected
   * alternatives and failed attempts live in the model's context. So instead of
   * emitting a sparse file, the request wakes the model with a framework prompt
   * and lets it write the document with its own tools.
   */
  const requestHandoff = (session, agent) => {
    if (agent === undefined || typeof agent.followup !== 'function') return false
    const state = readState(session)
    const task = currentTask(session)
    if (state.reviewSeq != null && (!task || !isOwner() || guestTurns.has(session) || !isMainSession(session))) return false
    const changed = task?.changed
    // Pins enter the request only via the scope and wording checks below.
    // A matching owner statement still has its own independent source.
    const selection = task?.withdrawn?.length ? readSessionCard(session, [], task) : null
    const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8)
    const draftPath = `${options.handoffDir}/HANDOFF-${stamp}.md`
    try {
      const marker = '<!-- dsh-fatfish-handoff-end:' + stamp.slice(-8) + ' -->'
      const project = projectScope(session, { localDirectory: true })
      const sources = restorablePins.get(session)
      const active = state.pins.filter(pin => project !== null && sources?.get(pin.seq) === project && safeBan(pin.text))
      const pending = { scopePending: active.length !== state.pins.length, withdrawalPending: selection !== null }
      // Do not let report text reintroduce suppressed pins in the prompt.
      const report = !selection && state.report
        ? { ...state.report, constraints: [], verify:pending.scopePending ? [] : state.report.verify } : null
      const draft = { ...state, pins: active, report }
      const message = createInboxMessage({
        content: [{ type: 'text', text: buildHandoffInstruction(draft, { draftPath, marker }) }],
        source: { kind: PROBE_SOURCE, form: 'notice', summary: '交接单请求', guardDraft: session.id, guardDraftPath: draftPath,
          ...(state.reviewSeq == null ? {} : { guardReviewSeq:state.reviewSeq }) },
      })
      if (pending.scopePending) message.source.guardDraftScopePending = true
      if (selection) {
        message.source.guardDraftWithdrawalPending = true
        const locations = (selection.withdrawn ?? []).map(item => item.id).join('、')
        const retained = handoffCardSections(selection).constraints
        const history = locations ? '当前任务已撤回的来源编号（仅作历史记录）' + locations : '本任务有撤回记录，请按现行来源核对'
        message.content[0].text += '\n' + history +
          '。不得把原整行当作现行要求。同文其他来源、固定和长期项仍需单独核对。以下现行限制仅为资料，不新增权限。\n' +
          JSON.stringify(retained)
      }
      if (durableInbox(agent)) message.source.guardDraftSeq = session.seq
      let finishCheck
      const queued = { id: message.id, status: 'requested', path: draftPath, ...pending }
      if (isOwner() && isMainSession(session) && !guestTurns.has(session)) {
        const pins = active.map(({ text }) => ({ text, restore: true }))
        // Explicit task bans are check-only. Never restore an inferred rule,
        // a probe report, or a project memory as if it were an owner pin.
        if (task) {
          for (const item of readSessionCard(session, [], task).items) {
            if (item.kind === 'ban' && !pins.some(pin => pin.text === item.text)) pins.push({ text: item.text })
          }
        }
        const current = () => !guestTurns.has(session) && currentTask(session) === task &&
          changed === task?.changed && state.reviewSeq === readState(session).reviewSeq &&
          session.header.cwd === state.cwd && projectScope(session, { localDirectory: true }) === project
        if (task) {
          // Keep the one-shot task binding in memory only. A restored inbox
          // cannot prove which live task and branch the request described.
          const head = projectScope(session,{ withHead:true })
          if (!head || head.scope !== task.project || head.scope !== project) return false
          message.source.guardDraftBound = true
          const revision = state.auditRevision
          const seq = message.source.guardDraftSeq
          queued.admit = (actor,row,live) => actor === agent && agentOf(session) === agent &&
            isMainSession(session) && row.source.guardDraft === session.id && row.source.principal === undefined &&
            row.source.guardDraftPath === draftPath && row.source.guardDraftSeq === seq &&
            (seq === undefined || (live.handoff?.id === row.id && live.handoff.status === 'requested' &&
              live.handoff.queuedSeq === seq && live.handoff.writerSeq === undefined)) &&
            live.auditRevision === revision && current() && projectScope(session,{ withHead:true })?.head === head.head
        }
        const users = selection ? [] : review.capture(session, project)
        let route
        try {
          const selected = agent.model?.current?.()
          if (selected) route = { provider: selected.provider, model: selected.model }
        } catch { /* unavailable */ }
        finishCheck = handoffCheck.track(agent, message, draftPath, { pins, marker, current, ...pending, users, route })
      }
      const previous = latestHandoffs.get(session)
      latestHandoffs.set(session, queued)
      try {
        agent.followup(message)
      } catch (error) {
        const rolledBack = finishCheck?.(false) ?? true
        if (rolledBack && latestHandoffs.get(session) === queued) {
          if (previous) latestHandoffs.set(session, previous)
          else latestHandoffs.delete(session)
        }
        throw error
      }
      finishCheck?.(true)
      return { id: message.id, target: handoffTargetLabel(state.cwd, draftPath), ...pending }
    } catch {
      logger.warn('dsh-fatfish-handoff: cannot confirm the handoff request')
      return false
    }
  }

  /**
   * One automatic self-check, shared by every structural trigger (compaction,
   * context pressure, step interval). The trigger only decides *when*; the
   * verdict never depends on it.
   */
  const runAutoProbe = (session, reason = 'auto', force = false) => {
    if (options.manualChecksOnly) return
    const agent = agentOf(session)
    if (agent === undefined) return
    if (!isRootSession(session) || waitingForTurn(session) || guestTurns.has(session)) return
    if (reason !== 'compaction' && timers.has(session.id)) return
    const now = Date.now()
    const state = readState(session)
    if (state.probe.status === 'queued' || needsReviewScope(session, state)) return
    const epoch = state.lastCompaction?.seq ?? null
    if (activeAudits.get(session) === epoch) return
    const pending = pendingAudits.get(session)
    if (pending && matchesScope(session, pending.scope) &&
        agent.inbox?.nextStep?.some((row) => row.id === pending.id &&
          matchesAuditCompaction(row.source, state.lastCompaction))) return
    // A compression rewrites working memory, so its probe must not be skipped
    // just because a pressure/steps probe ran minutes earlier. Pressure and
    // step triggers keep the cooldown; compaction and compression-drop force.
    if (!force) {
      if (state.probe.answerAt !== null && now - state.probe.answerAt < options.cooldownMs) return
      const last = lastAutoAt.get(session.id) ?? 0
      if (now - last < options.cooldownMs) return
    }
    lastAutoAt.set(session.id, now)

    const run = async () => {
      // `backgroundProbe` is an explicit mode switch, not a "try background
      // first" hint: when it is on, a self-check never dumps the A/B/C
      // questionnaire into the conversation. Only an explicit `false` uses the
      // legacy in-conversation probe.
      const compaction = latestCompaction(session)
      const task = currentTask(session)
      let budget
      // Older hosts can expose a successful projection without eventAt().
      if (compaction || (task === null && state.lastCompaction?.failed === false)) {
        const key = task ?? session
        // auditRevision/task.changed deliberately protect delivery of an old
        // report after *any* owner intervention. They are not a spending key.
        const revision = task === null ? unboundRevision(session, state) : createHash('sha256').update(JSON.stringify(
          probeInputs(session, task, state, readSessionCard(session, trustedPins(session, state), task), compaction)
        )).digest('hex')
        const prior = autoAttempts.get(key)
        if (prior?.revision === revision) {
          prior.skipped = Math.min(65535, prior.skipped + 1)
          finishRecovery(session, compaction)
          return // no automatic model request; prior verdict is never reused for this compaction
        }
        budget = {revision, issued:0, skipped:0}
        autoAttempts.set(key, budget)
      }
      if (options.backgroundProbe) {
        if (subagentService() === undefined) {
          finishRecovery(session, compaction)
          logger.warn('dsh-fatfish-handoff: backgroundProbe is on but the subagents service is unavailable; leaving the probe due')
          return
        }
        try {
          const target = beginAudit(session)
          const outcome = await runBackgroundProbe(session, agent, reason, () => { if (budget) budget.issued = 1 })
          if (outcome !== null && matchesAuditCompaction(target, readState(session).lastCompaction) &&
              deliverVerdict(agent, outcome, target)) {
            finishRecovery(session, compaction)
            logger.info(`dsh-fatfish-handoff: background verdict delivered for ${session.id} (${reason})`)
            return
          }
          // The missing verdict is still unknown. Recovery of scoped facts is deterministic.
          finishRecovery(session, compaction)
          logger.warn('dsh-fatfish-handoff: background probe produced no verdict; leaving the probe due')
          return
        } catch (error) {
          finishRecovery(session, compaction)
          logger.warn(`dsh-fatfish-handoff: background probe failed: ${String(error)}`)
          return
        }
      }
      try {
        queueProbe(agent, 'auto')
        if (budget) budget.issued = 1
        logger.info(`dsh-fatfish-handoff: auto probe queued for ${session.id} (${reason})`)
      } catch (error) {
        logger.warn(`dsh-fatfish-handoff: auto probe failed: ${String(error)}`)
      }
    }
    activeAudits.set(session, epoch)
    void run().finally(() => {
      if (activeAudits.get(session) === epoch) activeAudits.delete(session)
    }).catch((error) => {
      logger.warn(`dsh-fatfish-handoff: auto probe crashed: ${String(error)}`)
    })
  }

  /** Run the auto-probe after a compaction settles. */
  const maybeAutoProbe = (session, compactionSeq) => {
    const state = readState(session)
    if (state.probe.status !== 'due') return
    if (state.probe.forCompactionSeq !== compactionSeq) return
    if (state.lastCompaction?.seq !== compactionSeq) return
    if (state.lastCompaction?.failed === true) return
    // A new task may arrive while the delay timer is still pending.
    // Amendments of the original task retain the unstarted first check.
    const captured = compactTasks.get(session)
    if (isMainSession(session) && (captured?.seq !== compactionSeq || captured.task !== currentTask(session))) return
    // Compaction rewrote memory: probe even if a pressure check just ran.
    runAutoProbe(session, 'compaction', true)
  }

  /** Current request size as a fraction of the model window, when measurable. */
  const pressureOf = (session, state) => {
    const meter = serviceOf('tokenMeter')
    if (meter === undefined || typeof meter.measure !== 'function') return null
    let measurement
    try {
      measurement = meter.measure(session)
    } catch {
      return null
    }
    const total = typeof measurement?.totalTokens === 'number' ? measurement.totalTokens : null
    const window = typeof state.request?.contextWindow === 'number' ? state.request.contextWindow : null
    if (total === null || window === null || window <= 0) return null
    return total / window
  }

  /** Structural trigger: context pressure or step interval, no compaction needed. */
  const maybePressureProbe = (session) => {
    if (!options.pressureProbe) return
    if (agentOf(session) === undefined || !isRootSession(session)) return
    const state = readState(session)
    const ratio = pressureOf(session, state)
    if (ratio === null || ratio < options.pressureThreshold) return
    logger.info(`dsh-fatfish-handoff: pressure ${Math.round(ratio * 100)}% crossed threshold, running a check`)
    runAutoProbe(session, 'pressure')
  }

  /**
   * Structural trigger for compression that happens outside DSH's own session
   * events.
   *
   * billion-context and other proxy-level compressors fold history in front of
   * the host, so `compaction/end` never arrives and the normal post-compaction
   * probe would not fire. The observable trace is a sudden, large drop in the
   * measured request size; re-test after it. The cooldown in `runAutoProbe`
   * suppresses duplicates when a native compaction event also fired.
   */
  const maybeCompressionDropProbe = (session) => {
    if (agentOf(session) === undefined || !isRootSession(session)) return
    const meter = serviceOf('tokenMeter')
    if (meter === undefined || typeof meter.measure !== 'function') return
    let total = null
    try {
      const measurement = meter.measure(session)
      total = typeof measurement?.totalTokens === 'number' ? measurement.totalTokens : null
    } catch {
      return
    }
    if (total === null) return
    const previous = lastTotals.get(session.id)
    lastTotals.set(session.id, total)
    if (previous === undefined) return
    const dropped = previous - total
    // Estimates move by a few percent on their own; a real fold removes at
    // least 40% of a 10k+ request.
    if (dropped < 10000 || total > previous * 0.6) return
    logger.info(
      `dsh-fatfish-handoff: request shrank ${previous} -> ${total} tokens, treating it as an external compression and re-checking`,
    )
    runAutoProbe(session, 'compression-drop', true)
  }

  /** Defer the probe so the compaction turn has a chance to settle. */
  const scheduleAutoProbe = (session, compactionSeq) => {
    if (options.manualChecksOnly || !options.autoProbe) return
    const existing = timers.get(session.id)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      timers.delete(session.id)
      try {
        maybeAutoProbe(session, compactionSeq)
      } catch (error) {
        logger.warn(`dsh-fatfish-handoff: deferred auto probe failed: ${String(error)}`)
      }
    }, options.probeDelayMs)
    if (typeof timer.unref === 'function') timer.unref()
    timers.set(session.id, timer)
  }

  // The projection is the durable truth: it folds compactions, file writes,
  // probe messages, answers, and /handoff verdicts from the session log.
  ctx.sessionProjections.register({
    key: 'fatfishHandoff',
    stateSchema,
    stateVersion: STATE_VERSION,
    init: initialGuardState,
    apply: applyGuardEvent,
    wire: {
      viewSchema,
      view: state => cacheView(reviewState(state)),
    },
  })

  const readScope = session => session && isMainSession(session) && !guestTurns.has(session) ? currentTask(session) : null
  const handoffCheck = installHandoffCheck(ctx)

  // Triggers: a successful compaction means working memory was rewritten;
  // context pressure and the step interval catch long sessions that never
  // compact. All three only decide *when* to test — never how to grade.
  ctx.on('session/event', (session, event) => {
    handoffCheck.onEvent(session, event)
    const type = event?.type
    if (type === 'agent/inbox/spliced') {
      if (event.data?.inserted?.[0]?.source?.guardRecheck && readState(session).reviewSeq === event.seq) {
        pendingAudits.delete(session)
        foreground.delete(session)
        reportedAudits.delete(session)
        latestHandoffs.delete(session)
        handoffCheck.cancel(session)
      }
      const pending = pendingAudits.get(session)
      if (pending && event.data?.inserted?.[0]?.id === pending.id && readState(session).report?.seq === event.seq) {
        reportedAudits.set(session, { scope: pending.scope, seq: event.seq })
      }
    }
    if (type === 'user/message' && isMainSession(session)) {
      observeTask(session, event)
      if (event.data?.source?.kind === 'user' && !resumesTask(userText(event))) restorablePins.delete(session)
      const pending = pendingAudits.get(session)
      if (pending && pending.id === event.data?.id) {
        if (!event.data.source?.guardInbox) reportedAudits.set(session, { scope: pending.scope, seq: event.seq })
        pendingAudits.delete(session)
      }
      const captured = compactTasks.get(session)
      if (captured && event.data?.source?.kind === RECOVERY_SOURCE &&
          captured.id === event.data.source.compactionId) captured.ready = false
    }
    if (type === 'turn/end') {
      const captured = compactTasks.get(session)
      if (captured?.waiting) {
        captured.waiting = false
        if (captured.task === currentTask(session)) scheduleAutoProbe(session, captured.seq)
      }
    }
    if (type === 'command/done') {
      const pending = pinReceipts.get(session)
      const finished = pending && pending.command === event.data?.commandId
      if (finished) pinReceipts.delete(session)
      if (finished && pending.verb === 'pin' && event.data.kind === 'success') {
        const pins = approvedPins.get(session) ?? new Set()
        pins.add(event.seq)
        approvedPins.set(session, pins)
        // A repeat replaces the live receipt. Once removed, an identical new
        // pin has no predecessor and cannot revive the paused association.
        const task = retainedTask(session)
        if (task?.filePins?.delete(pending.repeat)) task.filePins.add(event.seq)
        const sources = restorablePins.get(session) ?? new Map()
        sources.set(event.seq, projectScope(session, { localDirectory: true }))
        restorablePins.set(session, sources)
      }
    }
    if (isMainSession(session) && (type === 'turn/end' || type === 'user/message')) {
      const noticeId = event.data?.source?.guardCompactionId
      const committedNotice = typeof noticeId === 'string' && noticeReport(event) !== null &&
        matchesAuditCompaction(event.data.source, readState(session).lastCompaction)
      const receipt = type === 'turn/end' ? readState(session).report : null
      const completedLocalProbe = receipt?.seq === event.seq
      if (committedNotice || completedLocalProbe) {
        const compaction = latestCompaction(session)
        if (compaction !== null && (committedNotice ? noticeId === compaction.id : receipt.forCompactionSeq === compaction.seq)) {
          finishRecovery(session, compaction)
        }
      }
    }
    if (type === 'compaction/end') {
      if (event.data?.error !== undefined && event.data?.error !== null) return
      const id = event.data?.compactionId
      if (readState(session).lastCompaction?.seq === event.seq && scheduledCompactions.get(session) !== event.seq) {
        scheduledCompactions.set(session, event.seq)
        lastTotals.delete(session.id)
        const waiting = waitingForTurn(session) && isMainSession(session)
        if (isMainSession(session)) {
          // In the gap before a fork can see this checkpoint, use the local
          // card/summary comparison only. A later audit observes assisted context.
          const task = currentTask(session)
          const fileTask = guestTurns.has(session) ? null : task ?? retainedTask(session)
          compactTasks.set(session, { id, seq: event.seq, task, fileTask, waiting, ready: waiting && options.autoProbe })
        }
        if (!waiting) scheduleAutoProbe(session, event.seq)
      }
      return
    }
    if (options.manualChecksOnly) return
    if (type === 'step/end') {
      const count = (stepCounts.get(session.id) ?? 0) + 1
      stepCounts.set(session.id, count)
      if (options.stepProbeInterval > 0 && count % options.stepProbeInterval === 0) {
        try {
          runAutoProbe(session, 'steps')
        } catch (error) {
          logger.warn(`dsh-fatfish-handoff: step trigger failed: ${String(error)}`)
        }
      }
      return
    }
    if (type === 'turn/end') {
      try {
        maybePressureProbe(session)
      } catch (error) {
        logger.warn(`dsh-fatfish-handoff: pressure trigger failed: ${String(error)}`)
      }
      try {
        maybeCompressionDropProbe(session)
      } catch (error) {
        logger.warn(`dsh-fatfish-handoff: compression-drop trigger failed: ${String(error)}`)
      }
    }
  })

  ctx.commands.register({
    name: 'handoff',
    description:
      '/handoff 写交接单、/handoff draft 草稿、/handoff check 自检',
    input: {
      hint: 'draft | check',
    },
    handler: async (invocation) => {
      const { agent, rawInput } = invocation
      if (agent === undefined || agent === null) {
        return { kind: 'error', text: '当前没有可用的 agent。' }
      }
      const session = agent.session
      const command = parseHandoffCommand(rawInput)
      const state = readState(session)

      if (command.verb === 'check') {
        if (needsReviewScope(session, state)) {
          return failure('未启动自检。请回到机主的主会话，核对仍适用的限制并明确当前目标，再运行 /handoff check。')
        }
        if (state.probe.status === 'queued') {
          return {
            kind: 'success',
            text: '已经有一次自检在等待模型回答；等它结束，或先发一条消息打断它。',
          }
        }
        if (options.backgroundProbe) {
          if (waitingForTurn(session)) return failure('等待压缩后回合结束。后台审核只能继承已结束的回合，暂不能判定。')
          if (subagentService() === undefined) {
            return {
              kind: 'error',
              text: [
                '后台自检不可用：当前组合没有加载 `subagents` 服务（或没有 startActivation）。',
                '把插件配置里的 `backgroundProbe` 设为 false 可以退回旧的“在对话里回答 A/B/C”模式。',
              ].join('\n'),
            }
          }
          const epoch = state.lastCompaction?.seq ?? null
          if (activeAudits.get(session) === epoch) return failure('当前会话已有后台自检正在运行，请等待本次结果。')
          activeAudits.set(session, epoch)
          try {
            const compaction = latestCompaction(session)
            const target = beginAudit(session)
            const outcome = await runBackgroundProbe(session, agent, 'manual')
            if (outcome === null) {
              return {
                kind: 'error',
                text: [
                  '后台自检没有产出可解析的报告（子 agent 没给出 DSH_GUARD_JSON，或后端被取消/超时）。',
                  '对话里不会出现 A/B/C 内容；可以再试一次。',
                ].join('\n'),
              }
            }
            if (!matchesAuditCompaction(target, readState(session).lastCompaction)) return failure('自检期间发生了新压缩，旧回执未写入。')
            if (!deliverVerdict(agent, outcome, target)) return failure('自检作用域已变更或无法送达，请重新核对。')
            finishRecovery(session, compaction)
            // `/handoff check` returns the full state of record: a separate
            // no separate status command is needed to see the verdict.
            return { kind: 'success', text: commandStatus(session, withFreshReport(state, outcome)) }
          } catch (error) {
            logger.warn(`dsh-fatfish-handoff: background self-check failed: ${String(error)}`)
            return { kind: 'error', text: `后台自检失败：${String(error)}` }
          } finally {
            if (activeAudits.get(session) === epoch) activeAudits.delete(session)
          }
        }
        try {
          queueProbe(agent, 'manual')
        } catch (error) {
          return { kind: 'error', text: `无法把自检排入下一轮：${String(error)}` }
        }
        return {
          kind: 'success',
          text: [
            '三项行为自检已排入下一轮。',
            '模型会先回答 A 约束 / B 已改文件+原因 / C 下一步+验证命令，再输出 DSH_GUARD_JSON。',
            '回答结束后本插件会自动核对证据并记录判定；不要只看压缩次数。',
          ].join('\n'),
        }
      }

      if (command.verb === 'handoff') {
        // Default: the model writes the document. It is the only participant
        // that knows why plans were rejected and what was tried and failed, so
        // asking it beats emitting a sparse file from deterministic state.
        if (command.text !== '' && command.text !== 'draft') {
          return failure('未执行。用 `/handoff draft` 生成本地草稿，或用 `/handoff` 请求模型写交接单，可能计费。')
        }
        if (command.text === '') {
          const requested = requestHandoff(session, agent)
          if (!requested) {
            return failure('未能确认模型收到本次交接单请求。先检查原会话，避免重复生成。需要手动整理时，可由所有者输入 /handoff draft 生成本地草稿。')
          }
          return {
            kind: 'success',
            text: [
              '已把写交接单的请求交给模型，尚未确认写入。生成交接单可能经云端并计费。',
              requested.scopePending || requested.withdrawalPending
                ? '本次将跳过写后的模型审核，请手动核对。'
                : '满足核验条件时，当前模型还会对照选入的用户消息审核新稿，可能另行计费。较早的材料可能不在审核范围内。',
              ...(requested.target ? [requested.target] : []),
              ...(requested.scopePending ? [HANDOFF_SCOPE_NOTICE + '。'] : []),
              ...(requested.withdrawalPending ? [HANDOFF_WITHDRAWAL_NOTICE + '。'] : []),
              '核对后请把完整正文提供给新会话。',
              '想要不依赖模型的确定性草稿，用 `/handoff draft`。',
            ].join('\n'),
          }
        }
        // Only an explicit current root owner may export the deterministic
        // task card. The preexisting model handoff path remains unchanged.
        if (ownerCommand(agent, invocation) === null || guestTurns.has(session)) {
          return failure('任务卡草稿只接受当前主会话的所有者命令。')
        }
        const cwd = typeof session.header?.cwd === 'string' && session.header.cwd.length > 0 ? session.header.cwd : process.cwd()
        let measurement = null
        try {
          const meter = ctx.get('tokenMeter', false)
          if (meter !== undefined && typeof meter.measure === 'function') {
            measurement = meter.measure(session)
          }
        } catch (error) {
          logger.warn(`dsh-fatfish-handoff: token meter unavailable: ${String(error)}`)
        }
        let pressure = null
        try {
          pressure = ctx.sessionProjections.stateOf(session, 'contextPressure') ?? null
        } catch {
          pressure = null
        }
        const task = readScope(session)
        const card = task === null ? null : readSessionCard(session, trustedPins(session, state), task)
        const pinsOmitted = card === null && state.pins.length > 0
        const extra = { ...handoffCardSections(card), currentCard: true, pinsOmitted }
        if (task === null) {
          extra.pending.push(...suspendedReference(session, trustedPins(session, state)).slice(0, 1))
          const hint = draftHints.get(session)
          if (hint && hint.project !== projectScope(session)) draftHints.delete(session)
          else if (hint?.note && !tasks.has(session)) extra.pending.push(hint.note)
        }
        const prior = reportedAudits.get(session)
        if (task && state.report && prior?.seq === state.report.seq && matchesScope(session, prior.scope)) {
          extra.pending.push(`当前任务有自检回执（序号 ${prior.seq}）；可在原会话核对，不作为独立验证。`)
        }
        // Session-wide file totals and old model reports cannot establish
        // current-task facts. They remain inspectable in the original host.
        const draftState = { ...state, report: null, files: [], pins: [], userVerdict: null }
        const markdown = buildHandoffMarkdown({
          state: draftState,
          extra,
          sessionId: session.id,
          measurement,
          pressure,
          fileExists: (abs) => existsSync(abs),
        })
        const dir = isAbsolute(options.handoffDir) ? options.handoffDir : resolve(cwd, options.handoffDir)
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const file = resolve(dir, `${session.id}-${stamp}.md`)
        try {
          await mkdir(dir, { recursive: true })
          await writeFile(file, markdown, 'utf8')
          return {
            kind: 'success',
            text: (extra.objective ? '' : '草稿未识别当前目标，先别交接。请对照原话补齐副本。\n') +
              (pinsOmitted ? DRAFT_PIN_NOTICE + '\n' : '') +
              `交接单已写入：\n${file}\n\n---\n${markdown}`,
          }
        } catch (error) {
          return {
            kind: 'success',
            text: `交接单文件写入失败：${String(error)}\n下面是完整内容，请手动保存：\n\n---\n${markdown}`,
          }
        }
      }

      return {
        kind: 'error',
        text: `未知的 /handoff 子命令：${command.text}\n可用：/handoff、/handoff draft、/handoff check`,
      }
    },
  })

  ctx.effect(() => () => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    lastAutoAt.clear()
    lastTotals.clear()
  }, 'dsh-fatfish-handoff: timers')

  logger.info(
    `dsh-fatfish-handoff ready (manualChecksOnly=${String(options.manualChecksOnly)}, autoProbe=${String(options.autoProbe)}, rootsOnly=${String(options.rootsOnly)}, cooldown=${options.cooldownMs}ms)`,
  )
}
