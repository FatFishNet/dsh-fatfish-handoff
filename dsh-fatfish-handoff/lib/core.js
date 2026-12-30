/**
 * Pure logic for dsh-fatfish-handoff.
 *
 * Nothing in this file imports a DSH package, so it can be unit tested with
 * plain Node and the host plugin can stay dependency-free.
 *
 * The central rule of this plugin:
 *   compression count is metadata, never a verdict.
 * The only verdict is the three-part behavioral self-check requested after a
 * compaction: constraints, changed files + reasons, next step + verify command.
 */

import { basename, isAbsolute, normalize, relative, resolve } from 'node:path'
import { conflictingPlannedEdit, fileRules } from './behavior-check.js'
import { sourceSpans } from './natural-facts.js'

/** Source kind used by the probe/advice messages this plugin injects. */
export const PROBE_SOURCE = 'dsh-fatfish-handoff'
export const RECOVERY_SOURCE = 'dsh-fatfish-handoff-recovery'
/** Marker that identifies the real self-check prompt (advice messages do not carry it). */
export const PROBE_MARKER = '[[DSH-CONTEXT-GUARD:PROBE:'
/** Marker used by short advisory injections so the fold can ignore them. */
export const ADVICE_MARKER = '[[DSH-CONTEXT-GUARD:ADVICE]]'
/**
 * Source field carrying the machine report of a background self-check.
 *
 * Background probes run in a fork child, so their answer never reaches this
 * session's log. The host folds the parsed report back into the parent by
 * injecting one message whose `source[REPORT_FIELD]` holds the raw JSON text;
 * the visible content stays human-readable and the projection keeps its
 * durable, restart-safe state.
 */
export const REPORT_FIELD = 'guardReport'
/** Wire/state semantic version. Bump when the fold semantics change. */
export const STATE_VERSION = 19

const MAX_FILES = 200
export const MAX_PINS = 20
export const MAX_PIN_LENGTH = 1000
const MAX_PENDING_WRITES = 40
const MAX_PENDING_COMMANDS = 8
const MAX_REPORT_CONSTRAINTS = 40
const MAX_REPORT_FILES = 100
const MAX_REPORT_VERIFY = 20
const MAX_REPORT_UNKNOWNS = 20
const MAX_ANSWER_TEXT = 12000

const VERDICTS = new Set(['green', 'yellow', 'red'])
const LEVEL_ORDER = { green: 0, yellow: 1, red: 2 }

// File counts describe report coverage. They cannot establish lost context.
const MISSING_RATIO_YELLOW = 0.5
const MISSING_COUNT_YELLOW = 2

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringOr(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function stringArray(value, max) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  return list
    .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .slice(0, max)
}

function touch(state, patch, time) {
  return { ...state, ...patch, updatedAt: numberOr(time, state.updatedAt) }
}

function emptyProbe() {
  return {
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
}

/**
 * Initial projection state.
 * @param {{id?: string, cwd?: string}} header - immutable session metadata.
 * @param {number} inheritedEventCount - length of the fork-inherited prefix.
 */
export function initialGuardState(header = {}, inheritedEventCount = 0) {
  return {
    v: STATE_VERSION,
    sessionId: stringOr(header.id),
    inheritedEventCount,
    auditRevision: 0,
    reviewSeq: null,
    cwd: stringOr(header?.cwd),
    compactions: 0,
    seenCompactions: [],
    lastCompaction: null,
    lastSummary: null,
    firstAudit: null,
    probe: emptyProbe(),
    report: null,
    userVerdict: null,
    pins: [],
    files: [],
    pendingWrites: [],
    handoff: null,
    openTurn: null,
    pendingCommands: [],
    request: null,
    // Bumped by the dock show flow (client half); kept for state compatibility.
    // matches this value, so a hidden dock can always be brought back.
    dockEpoch: 0,
    updatedAt: 0,
  }
}

/** Minimal schemastery/zod-shaped validator for registry checkpoints. */
export const stateSchema = {
  parse(raw) {
    if (!isObject(raw)) throw new Error('fatfishHandoff state must be an object')
    if (raw.v !== STATE_VERSION) throw new Error(`unsupported fatfishHandoff state version: ${String(raw.v)}`)
    return raw
  },
}

/** Minimal schema for the client-facing wire view. */
export const viewSchema = {
  parse(raw) {
    if (!isObject(raw) || raw.v !== STATE_VERSION) throw new Error('invalid fatfishHandoff view')
    return raw
  },
}

/** Extract plain text from a content-block array; reasoning blocks are ignored on purpose. */
export function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (isObject(block) && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export function matchesAuditCompaction(source, compaction) {
  if (compaction === null) return source.guardCompactionSeq == null && source.guardCompactionId == null
  return source.guardCompactionSeq === compaction.seq && source.guardCompactionId === compaction.compactionId
}

/** Whether a compaction/end event represents a successful compaction. */
function compactionFailed(data) {
  return data?.error !== undefined && data?.error !== null
}

export const resumesTask = (text) => /^(?:继续|请继续|继续执行|继续推进|下一步|continue|proceed)[。.!！]?$/iu.test(text.trim())

function expireAudit(state, { userMessage = false } = {}) {
  const patch = { auditRevision: state.auditRevision + 1 }
  // New user input also invalidates a legacy report without a task card.
  // Manual verdicts still retain that report as history.
  const report = state.report
  if (report && (userMessage || report.inbox || report.questionId || report.scoped)) {
    patch.report = null
    // A newer compaction or foreground probe owns its own lifecycle.
    if (state.probe.status === 'answered' && state.probe.answerSeq === report.seq) patch.probe = emptyProbe()
  }
  return patch
}

// A durable cancellation carries a queue range, not message IDs. Follow
// just our slot, without retaining any other pending messages.
function moveHandoffSlot(state, data, time) {
  const draft = state.handoff
  const slot = draft?.slot
  const count = data.removedCount ?? 0
  if (!slot || data.target !== slot.target ||
      !Number.isSafeInteger(data.start) || data.start < 0 || data.start > slot.index ||
      !Number.isSafeInteger(count) || count < 0) return state
  if (slot.index - data.start < count) {
    // Claiming input also removes it, but only discarded input is canceled.
    const handoff = data.outcome === 'canceled'
      ? { id: draft.id, status: 'cancelled' }
      : { ...draft, slot: null, claimedAt: state.openTurn?.seq }
    return touch(state, { handoff }, time)
  }
  const index = slot.index - count + data.inserted.length
  return { ...state, handoff: { ...draft, slot: { ...slot, index } } }
}

function requestHandoffCheck(state, message, time, inbox) {
  const path = normalizePath(state.cwd, message.source.guardDraftPath)
  if (!path) return state
  return touch(state, { handoff: { id: message.id, status: 'requested', path, callId: null,
    queuedSeq: message.source.guardDraftSeq,
    slot: Number.isSafeInteger(inbox?.start) && inbox.start >= 0 ? { target: inbox.target, index: inbox.start } : null,
    scopePending: message.source.guardDraftScopePending === true,
    withdrawalPending: message.source.guardDraftWithdrawalPending === true } }, time)
}

// An inbox insertion can happen during a different turn. Bind only when
// this exact draft reaches the model, never merely because it was queued.
function receiveHandoff(state, message, seq, time) {
  const queued = message.source.guardDraftSeq
  if (queued === undefined) {
    if (message.id === state.handoff?.id) return state
    state = requestHandoffCheck(state, message, time)
  }
  const draft = state.handoff
  const turn = state.openTurn
  if (!turn || !Number.isSafeInteger(seq) || seq <= turn.seq || draft?.status !== 'requested' ||
      draft.id !== message.id || draft.queuedSeq !== queued || draft.writerSeq !== undefined ||
      (queued !== undefined && (!Number.isSafeInteger(queued) || queued >= seq)) ||
      draft.path !== normalizePath(state.cwd, message.source.guardDraftPath)) return state
  return touch(state, { handoff: { ...draft, slot: null, writerSeq: seq } }, time)
}

function finishHandoffTurn(state, data, seq, time) {
  const turn = state.openTurn
  if (!turn || turn.id !== data.turn || !Number.isSafeInteger(seq) || seq <= turn.seq) return state
  const draft = state.handoff
  const delivered = draft?.writerSeq > turn.seq && draft.writerSeq < seq
  if (draft?.status !== 'requested' || (!delivered && draft.claimedAt !== turn.seq)) {
    return { ...state, openTurn: null }
  }
  // pre-step can stop after claiming the draft but before user/message.
  const reason = data.reason?.kind
  const detail = !delivered ? 'undelivered' : ['max-tokens', 'aborted', 'error'].includes(reason) ? reason : null
  return touch(state, { openTurn: null, handoff: { ...draft, status: 'unconfirmed', detail } }, time)
}

// Historical count only: an accepted, first result of this specific successful
// compaction. Use the canonical lifecycle (reset, cancel, guest, new epoch),
// not a second parser over excerpts of the log.
function firstAudit(state, event, report, bound) {
  const c = state.lastCompaction
  if (state.firstAudit || !bound || !c || c.failed || !c.compactionId ||
      report.forCompactionSeq !== c.seq || !Number.isSafeInteger(event.seq) ||
      event.seq <= c.seq || c.seq < state.inheritedEventCount) return state.firstAudit
  return {compactionSeq:c.seq, compactionId:c.compactionId, seq:event.seq,
    files:report.files.length, project:report.project ?? null}
}

export function currentReview(state, source) {
  return (state.reviewSeq ?? null) === (source?.guardReviewSeq ?? null)
}

function foldNotice(state, source, event, time) {
  if (!currentReview(state,source)) return state
  const machine = source[REPORT_FIELD]
  if (typeof machine !== 'string' || !machine.trim()) return state
  if (!matchesAuditCompaction(source, state.lastCompaction)) return state
  const report = parseReport(
    machine.includes('{') ? `DSH_GUARD_JSON: ${machine}` : machine,
    time,
    numberOr(event.seq, 0),
    state.lastCompaction?.seq ?? null,
  )
  if (report === null) return state
  if (source.guardInbox !== undefined) {
    report.inbox = true
    report.project = source.guardInbox.project
  }
  // Replaying the event log also replays counts calculated by earlier
  // policies. Without the original local card, request a fresh comparison.
  const check = source.guardCardCheck
  if (check) report.scoped = true
  report.assessment = assessReport(state, report, check && source.guardCardVersion !== STATE_VERSION
    ? { ...check, stale: true } : check)
  return touch(state, {
    probe: {
      ...state.probe,
      status: 'answered',
      answerSeq: numberOr(event.seq, 0),
      answerAt: time,
      answeredForCompactionSeq: state.lastCompaction?.seq ?? state.probe.forCompactionSeq,
      answerText: '',
    },
    firstAudit: firstAudit(state,event,report,source.principal === undefined && source.form === 'notice'),
    ...(report.inbox ? { userVerdict: null } : {}),
    report,
  }, time)
}

/**
 * Fold one committed session event into the guard state.
 * Must be synchronous and return the same state object for unrelated events.
 */
export function applyGuardEvent(state, event) {
  if (!isObject(event) || typeof event.type !== 'string') return state
  const time = numberOr(event.time, state.updatedAt)
  const data = isObject(event.data) ? event.data : {}

  switch (event.type) {
    case 'turn/start': {
      if (!Number.isSafeInteger(event.seq) || event.seq < state.inheritedEventCount) return state
      const openTurn = Number.isSafeInteger(data.turn) && data.turn >= 0 ? { id: data.turn, seq: event.seq } : null
      return { ...state, openTurn }
    }

    case 'request/context': {
      return touch(state, {
        request: {
          provider: typeof data.provider === 'string' ? data.provider : state.request?.provider,
          model: typeof data.model === 'string' ? data.model : state.request?.model,
          contextWindow: typeof data.contextWindow === 'number' ? data.contextWindow : state.request?.contextWindow,
          at: time,
        },
      }, time)
    }

    case 'compaction/summary': {
      return touch(state, {
        lastSummary: {
          compactionId: typeof data.compactionId === 'string' ? data.compactionId : undefined,
          shadowedTokens: typeof data.shadowedTokenCount === 'number' ? data.shadowedTokenCount : undefined,
          shadowedCount: Array.isArray(data.shadowedSeqs) ? data.shadowedSeqs.length : undefined,
          provider: typeof data.provider === 'string' ? data.provider : undefined,
          model: typeof data.model === 'string' ? data.model : undefined,
          seq: event.seq,
          at: time,
        },
      }, time)
    }

    case 'compaction/end': {
      const failed = compactionFailed(data)
      const summary =
        state.lastSummary !== null &&
        (typeof data.compactionId !== 'string' || state.lastSummary.compactionId === data.compactionId)
          ? state.lastSummary
          : null
      const lastCompaction = {
        seq: numberOr(event.seq, 0),
        time,
        // Projection summaries cross the Host API as lossless JSON. Optional
        // metadata must be null, never an own property whose value is undefined.
        compactionId: (typeof data.compactionId === 'string' ? data.compactionId : summary?.compactionId) ?? null,
        shadowedTokens: summary?.shadowedTokens ?? null,
        shadowedCount: summary?.shadowedCount ?? null,
        provider: summary?.provider ?? null,
        model: summary?.model ?? null,
        sourceCommandId: typeof data.sourceCommandId === 'string' ? data.sourceCommandId : null,
        failed,
        error: failed ? stringOr(data.error?.message, String(data.error)).slice(0, 500) : null,
      }
      const id = lastCompaction.compactionId
      if (id !== null && state.seenCompactions.includes(id)) return state
      if (failed) {
        return touch(state, { lastCompaction, lastSummary: null, firstAudit: null }, time)
      }
      return touch(state, {
        compactions: state.compactions + 1,
        seenCompactions: id === null ? state.seenCompactions : [...state.seenCompactions, id],
        lastCompaction,
        lastSummary: null,
        firstAudit: null,
        probe: {
          ...emptyProbe(),
          status: 'due',
          forCompactionSeq: lastCompaction.seq,
          answeredForCompactionSeq: state.probe.answeredForCompactionSeq,
        },
        userVerdict: null,
      }, time)
    }

    case 'tool/call': {
      const write = writeFromToolCall(data.name, data.arguments, state.cwd)
      if (write === null) return state
      const callId = typeof data.callId === 'string' ? data.callId : ''
      if (callId.length === 0) return state
      const pendingWrites = [
        ...state.pendingWrites.filter((entry) => entry.callId !== callId),
        { ...write, callId, seq: numberOr(event.seq, 0), at: time },
      ].slice(-MAX_PENDING_WRITES)
      return touch(state, { pendingWrites }, time)
    }

    case 'tool/result': {
      const message = isObject(data.message) ? data.message : {}
      const callId =
        typeof message.toolCallId === 'string'
          ? message.toolCallId
          : typeof message.callId === 'string'
            ? message.callId
            : isObject(message.source) && typeof message.source.callId === 'string'
              ? message.source.callId
              : ''
      if (callId.length === 0) return state
      const pending = state.pendingWrites.find((entry) => entry.callId === callId)
      if (pending === undefined) return state
      const pendingWrites = state.pendingWrites.filter((entry) => entry.callId !== callId)
      if (message.isError === true || data.error !== undefined) {
        return touch(state, { pendingWrites }, time)
      }
      // Multiple writes may settle before the host publishes the first
      // receipt. Never certify an intervening edit with an earlier result.
      let handoff = state.handoff
      if (handoff?.path && relative(handoff.path, pending.abs) === '') {
        handoff = handoff.callId === null ? { ...handoff, callId } : { ...handoff, status: 'pending', detail: null, review: undefined }
      }
      return touch(state, {
        handoff,
        pendingWrites,
        files: mergeFileRecord(state.files, pending, time),
      }, time)
    }

    case 'agent/inbox/spliced': {
      // The desktop host commits a single insertion synchronously on inject/followup.
      // Dequeues, requeues, inherited prefixes and ordinary messages are not new reports.
      if ((data.target !== 'next-step' && data.target !== 'next-turn') ||
          !Array.isArray(data.inserted) || !Number.isSafeInteger(event.seq) ||
          event.seq < state.inheritedEventCount) return state
      state = moveHandoffSlot(state, data, time)
      if (data.removedCount || data.outcome || data.inserted.length !== 1) return state
      const row = data.inserted[0]
      const source = row?.source
      // An inbox checkpoint only invalidates conclusions. It carries no
      // decision and can never change a file rule, including on replay.
      if (data.target === 'next-step' && row?.role === 'user' && source?.kind === PROBE_SOURCE &&
          source.form === 'notice' && source.principal === undefined && state.sessionId &&
          source.guardRecheck?.session === state.sessionId && source.guardRecheck.seq === event.seq &&
          event.seq > (state.reviewSeq ?? -1)) {
        // Carry only the outstanding compaction, never a question or answer.
        const probe = emptyProbe()
        const seq = state.lastCompaction?.seq
        if (state.probe.status === 'due' && Number.isSafeInteger(seq) && seq >= 0 && seq < event.seq &&
            !state.lastCompaction.failed && state.probe.forCompactionSeq === seq) {
          probe.status = 'due'
          probe.forCompactionSeq = seq
        }
        return touch(state, { reviewSeq:event.seq, auditRevision:state.auditRevision + 1, report:null,
          firstAudit:null, userVerdict:null, probe, handoff:null, pendingCommands:[] },time)
      }
      if (source?.kind === PROBE_SOURCE && !currentReview(state,source)) return state
      if (row?.role === 'user' && source?.kind === PROBE_SOURCE && source.form === 'notice' &&
          source.principal === undefined && state.sessionId && source.guardDraft === state.sessionId &&
          source.guardDraftSeq === event.seq && typeof row.id === 'string' && row.id) {
        return requestHandoffCheck(state, row, time, data)
      }
      const check = source?.guardHandoff
      if (row?.role === 'user' && source?.kind === PROBE_SOURCE && source.form === 'notice' &&
          source.principal === undefined && check?.session === state.sessionId && state.handoff &&
          state.handoff.id === check.id && ['requested', 'unconfirmed'].includes(state.handoff.status) &&
          state.handoff.callId && state.handoff.callId === check.callId &&
          ['pending', 'verified', 'repaired'].includes(check.status)) {
        const detail = Object.hasOwn(handoffDetails, check.detail) ? check.detail : null
        const handoff = { ...state.handoff, status: check.status, detail }
        if (['recheck', 'orderOnly', 'conflict', 'workspace'].includes(detail) && check.status === 'pending') handoff.review = reviewIssue(check.review)
        if (hasSemanticVerdict(handoff) && validReviewCount(check.reviewedMessages)) handoff.reviewedMessages = check.reviewedMessages
        return touch(state, { handoff }, time)
      }
      if (row?.role !== 'user' || source?.kind !== PROBE_SOURCE || source.form !== 'notice' ||
          source.principal !== undefined || !state.sessionId || source.guardInbox?.session !== state.sessionId ||
          source.guardInbox.seq !== event.seq || typeof row.id !== 'string' || !row.id || source.guardInbox.id !== row.id) return state
      return foldNotice(state, source, event, time)
    }

    case 'user/message': {
      const sourceKind = isObject(data.source) ? stringOr(data.source.kind) : ''
      if (sourceKind === PROBE_SOURCE && !currentReview(state,data.source)) return state
      if (sourceKind === PROBE_SOURCE && data.source.guardDraft === state.sessionId && state.sessionId &&
          data.source.principal === undefined && typeof data.id === 'string' && data.id && event.seq >= state.inheritedEventCount) {
        return receiveHandoff(state, data, event.seq, time)
      }
      if (sourceKind === 'user' && (data.source.principal !== undefined || !resumesTask(textOfContent(data.content)))) {
        state = touch(state, expireAudit(state, { userMessage: true }), time)
      } else if (sourceKind === 'user' && state.report?.inbox) {
        // Re-evaluate the live branch at the view boundary even on a plain continuation.
        state = touch(state, {}, time)
      }
      if (sourceKind === RECOVERY_SOURCE) return state
      if (sourceKind === PROBE_SOURCE) {
        // Background self-check: the fork child answered in its own session, so
        // the host folds the parsed report back by injecting one message whose
        // source carries the raw JSON. Fold it exactly like a turn/end answer.
        // An inbox receipt is already projected. Model admission is not a second check.
        if (data.source.guardInbox !== undefined) return state
        if (typeof data.source[REPORT_FIELD] === 'string' && data.source[REPORT_FIELD].trim()) {
          return foldNotice(state, data.source, event, time)
        }
        const text = textOfContent(data.content)
        if (!text.includes(PROBE_MARKER)) return state // advisory injection
        if (data.source.guardCompactionSeq !== undefined && !matchesAuditCompaction(data.source, state.lastCompaction)) return state
        if (data.source.guardAuditRevision !== undefined && data.source.guardAuditRevision !== state.auditRevision) return state
        if (state.probe.status === 'queued' && state.probe.promptSeq !== null) return state
        const after = text.slice(text.indexOf(PROBE_MARKER) + PROBE_MARKER.length)
        const requestedBy = after.split(']]')[0].trim() || 'auto'
        return touch(state, {
          probe: {
            ...state.probe,
            status: 'queued',
            forCompactionSeq: state.lastCompaction?.seq ?? state.probe.forCompactionSeq,
            promptSeq: numberOr(event.seq, 0),
            promptAt: time,
            requestedBy,
            questionId: data.source.guardCompactionSeq !== undefined && typeof data.id === 'string' ? data.id : null,
            revision: state.auditRevision,
            firstBound: data.source.principal === undefined && matchesAuditCompaction(data.source,state.lastCompaction)
              ? state.lastCompaction?.seq ?? null : null,
            answerSeq: null,
            answerAt: null,
            answerText: '', answerTruncated: false,
          },
        }, time)
      }
      if (state.probe.status === 'queued') {
        if (state.probe.questionId && sourceKind === 'user' && data.source.principal === undefined &&
            resumesTask(textOfContent(data.content))) return state
        // The user cut in before the probe's turn ended; do not keep waiting forever.
        return touch(state, { probe: { ...state.probe, status: 'skipped' } }, time)
      }
      return state
    }

    case 'assistant/message': {
      if (state.probe.status !== 'queued') return state
      const message = isObject(data.message) ? data.message : {}
      const text = textOfContent(message.content)
      if (text.trim().length === 0) return state
      const joined = `${state.probe.answerText}\n${text}`
      const answerText = joined.slice(-MAX_ANSWER_TEXT)
      return touch(state, { probe: { ...state.probe, answerText,
        answerTruncated: state.probe.answerTruncated === true || joined.length > MAX_ANSWER_TEXT } }, time)
    }

    case 'turn/end': {
      state = finishHandoffTurn(state, data, event.seq, time)
      if (state.probe.status !== 'queued') return state
      const parse = state.probe.requestedBy === 'manual' ? parseReport : parseCompleteReport
      const report = state.probe.answerTruncated || data.error ? null :
        parse(state.probe.answerText, time, numberOr(event.seq, 0), state.lastCompaction?.seq ?? null)
      const probe = {
        ...state.probe,
        status: 'answered',
        answerSeq: numberOr(event.seq, state.probe.answerSeq),
        answerAt: time,
        answeredForCompactionSeq: state.probe.forCompactionSeq,
        answerText: '',
      }
      if (report === null || (probe.questionId && probe.revision !== state.auditRevision)) {
        return touch(state, { probe }, time)
      }
      // The owner card is live-only. Without its matching local receipt a
      // replay must never certify the model's own green answer.
      if (probe.questionId) report.questionId = probe.questionId
      report.assessment = assessReport(state, report, probe.questionId ? { stale:true } : null)
      return touch(state, { probe, report,
        firstAudit:firstAudit(state,event,report,state.probe.firstBound === state.lastCompaction?.seq) }, time)
    }

    case 'command/run': {
      if (data.name !== 'handoff') return state
      if (parseHandoffCommand(data.args).verb === 'pin' &&
          (data.source?.kind !== 'user' || data.source.principal !== undefined)) return state
      const commandId = typeof data.commandId === 'string' ? data.commandId : ''
      if (commandId.length === 0) return state
      const pendingCommands = [
        ...state.pendingCommands.filter((entry) => entry.commandId !== commandId),
        { commandId, args: stringOr(data.args), seq: numberOr(event.seq, 0) },
      ].slice(-MAX_PENDING_COMMANDS)
      return touch(state, { pendingCommands }, time)
    }

    case 'command/done': {
      const commandId = typeof data.commandId === 'string' ? data.commandId : ''
      if (commandId.length === 0) return state
      const pending = state.pendingCommands.find((entry) => entry.commandId === commandId)
      if (pending === undefined) return state
      const pendingCommands = state.pendingCommands.filter((entry) => entry.commandId !== commandId)
      if (data.kind !== 'success') return touch(state, { pendingCommands }, time)
      return applyGuardCommand(state, pending.args, data.text, time, numberOr(event.seq, 0), pendingCommands)
    }

    default:
      return state
  }
}

/** Apply a successful `/handoff` command's state transition. */
function applyGuardCommand(state, args, resultText, time, seq, pendingCommands) {
  const command = parseHandoffCommand(args)
  let patch = { pendingCommands }
  if (state.handoff?.path && ['pin', 'unpin', 'reset'].includes(command.verb)) {
    patch.handoff = { ...state.handoff, status: 'pending', detail: null, review: undefined }
  }
  if (['pin', 'unpin', 'verdict', 'reset'].includes(command.verb)) {
    patch = { ...patch, ...expireAudit(state) }
  }
  if (command.verb === 'verdict') {
    patch = {
      ...patch,
      userVerdict: {
        level: command.level,
        reason: (command.reason.length > 0 ? command.reason : '人工判定').slice(0, 1000),
        at: time,
        seq,
      },
      probe: {
        ...state.probe,
        status: 'answered',
        answerSeq: seq,
        answerAt: time,
        answeredForCompactionSeq: state.lastCompaction?.seq ?? state.probe.forCompactionSeq,
        answerText: '',
      },
    }
  } else if (command.verb === 'pin') {
    // Replay successful historical events with their original bounds.
    // New commands reject overflow before they can produce success.
    const text = command.text.trim().slice(0, MAX_PIN_LENGTH)
    if (text.length > 0) {
      const pins = [
        ...state.pins.filter((pin) => pin.text !== text),
        { text, at: time, seq },
      ].slice(-MAX_PINS)
      patch = { ...patch, pins }
    }
  } else if (command.verb === 'unpin') {
    if (command.text === 'all') patch = { ...patch, pins: [] }
    else {
      const index = Number.parseInt(command.text, 10)
      if (Number.isSafeInteger(index) && index > 0 && index <= state.pins.length) {
        patch = { ...patch, pins: state.pins.filter((_, i) => i !== index - 1) }
      }
    }
  } else if (command.verb === 'reset') {
    patch = {
      ...patch,
      compactions: 0,
      lastCompaction: null,
      lastSummary: null,
      probe: emptyProbe(),
      report: null,
      userVerdict: null,
    }
  } else if (command.verb === 'show') {
    patch = { ...patch, dockEpoch: numberOr(state.dockEpoch, 0) + 1 }
  }
  return touch(state, patch, time)
}

/**
 * The command grammar under `/handoff`.
 * @param {string} raw - everything after the command name.
 */
export function parseHandoffCommand(raw) {
  const input = stringOr(raw).trim()
  // A bare /handoff means "write the handoff" in this fork.
  if (input.length === 0) return { verb: 'handoff', text: '' }
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(input)
  const head = (match?.[1] ?? '').toLowerCase()
  const tail = (match?.[2] ?? '').trim()
  if (head === 'draft') return { verb: 'handoff', text: 'draft' }
  if (head === 'check') return { verb: 'check', text: tail }
  return { verb: 'unknown', text: input }
}

/** Normalize one path against the session cwd. */
export function normalizePath(cwd, path) {
  if (typeof path !== 'string' || path.trim().length === 0) return null
  const raw = path.trim().replace(/^[`'"]+|[`'"]+$/g, '')
  if (raw.length === 0) return null
  try {
    return normalize(isAbsolute(raw) ? raw : resolve(cwd || process.cwd(), raw))
  } catch {
    return null
  }
}

/** Display a path relative to the session cwd when it is inside it. */
export function displayPath(cwd, abs) {
  if (typeof abs !== 'string' || abs.length === 0) return ''
  if (typeof cwd !== 'string' || cwd.length === 0) return abs
  try {
    const rel = relative(cwd, abs)
    if (rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)) return rel
  } catch {
    // fall through
  }
  return abs
}

export function handoffTargetLabel(cwd, path) {
  const target = normalizePath(cwd, path)
  const name = target && basename(target)
  if (!name || !/^HANDOFF-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[\da-f]{8}\.md$/u.test(name)) return ''
  if (typeof cwd === 'string' && cwd.length > 0 && target === resolve(cwd, '.dsh-handoff', name)) {
    return `目标文件 .dsh-handoff/${name}`
  }
  return `目标文件名 ${name}（请在配置的交接目录查找）`
}

function lineCount(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let lines = text.split('\n').length
  if (text.endsWith('\n')) lines -= 1
  return Math.max(0, lines)
}

function sizeOfChange(addedText, removedText) {
  return { added: lineCount(addedText), removed: lineCount(removedText) }
}

/** Extract the write footprint of one file-writing tool call, if any. */
export function writeFromToolCall(name, rawArguments, cwd) {
  if (typeof name !== 'string' || typeof rawArguments !== 'string') return null
  let args
  try {
    args = JSON.parse(rawArguments)
  } catch {
    return null
  }
  if (!isObject(args)) return null
  const path = typeof args.path === 'string' ? args.path : typeof args.file_path === 'string' ? args.file_path : undefined
  if (path === undefined) return null
  const abs = normalizePath(cwd, path)
  if (abs === null) return null
  let footprint = { added: 0, removed: 0 }
  if (name === 'write') {
    footprint = sizeOfChange(stringOr(args.content), undefined)
  } else if (name === 'edit') {
    footprint = sizeOfChange(stringOr(args.new_string), stringOr(args.old_string))
  } else if (name === 'str_replace_editor') {
    const command = stringOr(args.command)
    if (command === 'create') footprint = sizeOfChange(stringOr(args.file_text), undefined)
    else if (command === 'str_replace') footprint = sizeOfChange(stringOr(args.new_str), stringOr(args.old_str))
    else if (command === 'insert') footprint = sizeOfChange(stringOr(args.new_str), undefined)
    else return null
  } else {
    return null
  }
  return { path, abs, ...footprint }
}

function mergeFileRecord(files, write, time) {
  const existing = files.find((entry) => entry.abs === write.abs)
  let next
  if (existing === undefined) {
    next = {
      path: write.path,
      abs: write.abs,
      writes: 1,
      added: write.added,
      removed: write.removed,
      lastAt: time,
    }
  } else {
    next = {
      ...existing,
      path: write.path,
      writes: existing.writes + 1,
      added: existing.added + write.added,
      removed: existing.removed + write.removed,
      lastAt: Math.max(existing.lastAt, time),
    }
  }
  const merged = files.map((entry) => (entry.abs === write.abs ? next : entry))
  if (!files.some((entry) => entry.abs === write.abs)) merged.push(next)
  return merged.sort((left, right) => right.lastAt - left.lastAt).slice(0, MAX_FILES)
}

/**
 * Parse the machine-readable report the probe asks the model to emit.
 * Accepted forms: a `DSH_GUARD_JSON:` line, a ```json fenced block, or an
 * object carrying a `verdict` plus at least one report field.
 */
// Live automatic model answers, not backward-compatible archived notices.
// Do not extract a green example from prose or an earlier JSON object when the
// actual final answer is absent/truncated. The complete envelope must parse.
export function parseCompleteReport(text, at, seq, compactionSeq) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 65536) return null
  const marker = 'DSH_GUARD_JSON:'
  const parts = text.trim().split(marker)
  if (parts.length > 2) return null
  let raw = parts.at(-1).trim()
  if (raw.startsWith('```')) {
    const fenced = /^```(?:json)?\s*([\s\S]+?)\s*```$/iu.exec(raw)
    if (!fenced) return null
    raw = fenced[1]
  }
  try {
    const value = JSON.parse(raw)
    if (typeof value?.nextStep !== 'string' || !value.nextStep.trim() || !Array.isArray(value.verify) ||
        !value.verify.some(row => typeof row === 'string' && row.trim())) return null
    return normalizeReport(value, at, seq, compactionSeq)
  } catch { return null }
}

export function parseReport(text, at, seq, forCompactionSeq) {
  if (typeof text !== 'string' || text.length === 0) return null
  const candidates = []
  const marker = 'DSH_GUARD_JSON'
  const markerIndex = text.indexOf(marker)
  if (markerIndex !== -1) {
    const brace = text.indexOf('{', markerIndex)
    if (brace !== -1) candidates.push(brace)
  }
  const fence = /```(?:json)?\s*/gi
  for (const match of text.matchAll(fence)) {
    const brace = text.indexOf('{', match.index + match[0].length)
    if (brace !== -1) candidates.push(brace)
  }
  const anyBrace = text.indexOf('{')
  if (anyBrace !== -1) candidates.push(anyBrace)
  const seen = new Set()
  for (const start of candidates) {
    if (seen.has(start)) continue
    seen.add(start)
    const raw = extractBalancedJson(text, start)
    if (raw === null) continue
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    const report = normalizeReport(parsed, at, seq, forCompactionSeq)
    if (report !== null) return report
  }
  return null
}

/** Extract one balanced JSON object starting at `start`. */
export function extractBalancedJson(text, start) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return null
}

function normalizeVerdict(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim().toLowerCase()
  if (VERDICTS.has(text)) return text
  if (text === '🟢' || text === '绿' || text === '绿灯' || text === 'g') return 'green'
  if (text === '🟡' || text === '黄' || text === '黄灯' || text === 'y') return 'yellow'
  if (text === '🔴' || text === '红' || text === '红灯' || text === 'r') return 'red'
  return ''
}

function normalizeReport(raw, at, seq, forCompactionSeq) {
  if (!isObject(raw)) return null
  const verdict = normalizeVerdict(raw.verdict)
  if (!VERDICTS.has(verdict)) return null
  const constraints = Array.isArray(raw.constraints)
    ? raw.constraints
        .map((entry) =>
          typeof entry === 'string'
            ? { text: entry, source: '', certain: true }
            : isObject(entry)
              ? {
                  text: stringOr(entry.text),
                  source: stringOr(entry.source),
                  certain: entry.certain !== false,
                }
              : null,
        )
        .filter((entry) => entry !== null && entry.text.trim().length > 0)
        .slice(0, MAX_REPORT_CONSTRAINTS)
    : []
  const files = Array.isArray(raw.files)
    ? raw.files
        .map((entry) =>
          typeof entry === 'string'
            ? { path: entry, change: '', reason: '', certain: true }
            : isObject(entry)
              ? {
                  path: stringOr(entry.path),
                  change: stringOr(entry.change),
                  reason: stringOr(entry.reason),
                  certain: entry.certain !== false,
                }
              : null,
        )
        .filter((entry) => entry !== null && entry.path.trim().length > 0)
        .slice(0, MAX_REPORT_FILES)
    : []
  const verifyList = Array.isArray(raw.verify) ? raw.verify : typeof raw.verify === 'string' ? [raw.verify] : []
  const unknownList = Array.isArray(raw.unknowns) ? raw.unknowns : typeof raw.unknowns === 'string' ? [raw.unknowns] : []
  const verify = verifyList
    .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .slice(0, MAX_REPORT_VERIFY)
  const unknowns = unknownList
    .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .slice(0, MAX_REPORT_UNKNOWNS)
  const done = stringArray(raw.done, 20)
  const failedAttempts = stringArray(raw.failedAttempts, 20)
  const verified = Array.isArray(raw.verified)
    ? raw.verified
        .map((entry) =>
          typeof entry === 'string'
            ? { command: entry.trim(), result: '' }
            : isObject(entry)
              ? { command: stringOr(entry.command).trim(), result: stringOr(entry.result).trim() }
              : null,
        )
        .filter((entry) => entry !== null && entry.command.length > 0)
        .slice(0, 20)
    : []
  const decisions = Array.isArray(raw.decisions)
    ? raw.decisions
        .map((entry) =>
          typeof entry === 'string'
            ? { decision: entry.trim(), reason: '', rejected: false }
            : isObject(entry)
              ? {
                  decision: stringOr(entry.decision).trim(),
                  reason: stringOr(entry.reason).trim(),
                  rejected: entry.rejected === true,
                }
              : null,
        )
        .filter((entry) => entry !== null && entry.decision.length > 0)
        .slice(0, 20)
    : []
  return {
    verdict,
    constraints,
    files,
    nextStep: stringOr(raw.nextStep),
    verify,
    unknowns,
    objective: stringOr(raw.objective).trim().slice(0, 500),
    done,
    verified,
    decisions,
    failedAttempts,
    spotCheckFile: stringOr(raw.spotCheckFile),
    notes: stringOr(raw.notes),
    at: numberOr(at, 0),
    seq: numberOr(seq, 0),
    forCompactionSeq,
    assessment: null,
  }
}

function normalizeForMatch(text) {
  return stringOr(text)
    .toLowerCase()
    .replace(/[\s`*_#\-—:：;；,.，。!?！？"'“”‘’()（）[\]【】{}<>《》|/\\]+/g, '')
}

function bigrams(text) {
  const normalized = normalizeForMatch(text)
  const grams = []
  for (let index = 0; index < normalized.length - 1; index += 1) {
    grams.push(normalized.slice(index, index + 2))
  }
  return grams
}

/** Heuristic: did the report's constraint text preserve this pinned constraint? */
export function matchesPin(pinText, reportTexts) {
  return comparePin(pinText, reportTexts) === true
}

const denial = /^(?:禁止|严禁|不要|不得|不可|不准|不允许|不能|切勿|请勿|(?:do not|must not|don't|never)\s+)/iu
const attribution = /^(?:用户要求|用户|约束|user|constraint)\s*[:：]\s*/iu
const permission = /^(?:允许|可以|同意|批准|(?:allow|(?:you\s+)?(?:may|can))\s+)/iu
const conditionStart = /^(?:[-*+]\s+|[（(]\s*)?(?:(?:(?:but|and)\s+)?(?:unless|only\s+(?:if|when|after|before)|provided\s+that|subject\s+to|until|if|when)\b|(?:但(?:是)?\s*|不过)?(?:除非|仅当|只有|仅在|如果|若|未经|前提是))/iu
const explicitException = /^(?:[-*+]\s+|[（(]\s*)?(?:(?:(?:but|and)\s+)?except\b|(?:(?:the|an?)\s+)?(?:only\s+)?exception(?:\s*[:：]|\s+(?:is|applies)\b)|(?:但(?:是)?\s*|不过)?(?:例外|除外))|(?:除外|例外)$/iu
const conditionMarker = /\b(?:unless|except|exception|if|when|before|after|until|without|provided\s+that|subject\s+to)\b|除非|除外|例外|仅当|只有|仅在|未经|方可|才可/iu

function hasCondition(text) {
  return conditionStart.test(text) || explicitException.test(text) || conditionMarker.test(text)
}

function ruleAction(text) {
  return normalizeForMatch(text.replace(denial.test(text) ? denial : permission, ''))
}

const imperative = /^(?:修改|编辑|写入|删除|覆盖|创建|部署|发布|上传|移动|重命名|(?:edit|modify|write|delete|create|deploy|publish|upload|move|rename)\b)/iu
const withdrawal = /(?:(?:this|that|the previous) (?:instruction|rule|permission) (?:is|was|(?:has|had) (?:already )?been) (?:revoked(?: by (?:the )?(?:owner|user|author))?|obsolete)|(?:该|这条|上一条)(?:指令|规则|许可|授权)(?:已|已经)?(?:撤回|撤销|作废|失效))/iu
const withdrawn = new RegExp('^' + withdrawal.source + '$', 'iu')

const quotedWords = /"[^"]*"|“[^“”]*”|「[^「」]*」|『[^『』]*』|‘(?:[^‘’]|(?<=\w)’(?=\w))*’|(?<!\w)'(?:[^']|(?<=\w)'(?=\w))*'(?!\w)/u
const stepList = /^(?:(?:(?:and\s+)?then|now|immediately|next)\s+|(?:然后|接着|先|再|现在)\s*)?(?:(?:(?:i will|we will|please|(?:you )?(?:can|may))\s+)?(?:execute|follow|carry out|perform|run)\s+(?:(?:the|these|the following)\s+)?(?:steps|instructions|commands)|(?:我将|我们将|可以|允许|请)?(?:执行|遵循|照做)(?:这些|下列|以下)?(?:步骤|指令|命令))\s*[:：]?\s*/iu
const quotedList = new RegExp('^(?:' + quotedWords.source + ')', 'u')
// Punctuation in an explicit withdrawal belongs to the aside, not the next clause.
const withdrawalAside = /[（(]\s*/.source + withdrawal.source + /\s*[.!。！]*\s*[）)]/.source
const tokens = new RegExp(quotedWords.source + '|' + withdrawalAside + /|([，,。．；;！!？?\r\n]+|\.(?=\s|$))/.source, 'giu')

function ruleParts(text) {
  // Keep quoted wording intact unless the author adopts a list of steps.
  const parts = []
  let start = 0
  for (const match of text.matchAll(tokens)) {
    if (!match[1]) continue
    parts.push(text.slice(start, match.index), match[1])
    start = match.index + match[0].length
  }
  return [...parts, text.slice(start)]
}

function constraintClauses(text, directActions, conditionalActions, expandSteps = true) {
  // Keep a list on the next line attached to its introduction.
  const parts = ruleParts(text.replace(/([:：]|\b(?:steps|instructions|commands)\b|步骤|指令|命令)\s+(?=["'“‘「『])/giu, '$1 '))
  // Only expose adopted steps as possible reversals. Quoted wording
  // cannot itself confirm a ban. Check both direct and conditional plans.
  function checkSteps(clause, index) {
    if (!expandSteps || !stepList.test(clause) || /[?？]/u.test(parts[index + 1])) return
    // Only cross comma-delimited settings, never another instruction.
    for (let pos = index; pos && /[，,]/u.test(parts[pos - 1]); pos -= 2) {
      const prior = parts[pos - 2].trim()
      if (/\bfor (?:example|instance)$|(?:例如|比如)$/iu.test(prior)) return
      if (!/^(?:in|on|at|with|for|under|if|when)\b|^(?:在|如果|若)/iu.test(prior)) break
    }
    const list = clause.replace(stepList, '')
    const steps = quotedList.exec(list)?.[0]
    if (!steps) return
    const suffix = list.slice(steps.length).trim().replace(/^[（(]([\s\S]*)[)）]$/u, '$1').trim().replace(/[.!。！]+$/u, '').trim()
    if (!withdrawn.test(suffix)) constraintClauses(steps.slice(1, -1), directActions, conditionalActions, false)
  }
  const clauses = []
  for (let index = 0; index < parts.length; index += 2) {
    const clause = parts[index].trim().replace(attribution, '')
    if (!clause) continue
    const leading = conditionStart.test(clause)
    const exception = explicitException.test(clause)
    const following = parts[index + 2]?.trim()
    // A revocation targets only the immediately preceding statement.
    if (following && withdrawn.test(following)) continue
    const next = following?.replace(attribution, '')
    // Never hide an explicit positive instruction by attaching a later
    // qualifier to it. This separate set cannot confirm a prohibition.
    if (!leading && !exception && !denial.test(clause)) {
      directActions.add(clause)
      checkSteps(clause, index)
    }
    // A suffix closes the previous condition; the next rule is independent.
    const trailingException = exception && /(?:除外|例外)$/u.test(clause)
    const qualifiesNext = (leading || exception) && !trailingException && next && !attribution.test(following) &&
        (!clauses.length || /[，,]/u.test(parts[index + 1]))
    // A condition introducing another action cannot erase an earlier
    // match or conflict. An explicit exception still attaches to its rule.
    // An enumeration may put more than one comma before the action.
    let end = index + 2
    let separate = false
    if (qualifiesNext) {
      // Requests inside a condition may list alternatives. A normal list
      // of commands after a condition must still expose its first action.
      if (/\b(?:asked|told|instructed|requested) to\b|被要求/iu.test(clause)) {
        for (let pos = end; pos + 2 < parts.length && /[，,]/u.test(parts[pos + 1]); pos += 2) {
          if (/^(?:(?:and|or)\s+(?!then\b)|或者|或是|以及)/iu.test(parts[pos].trim())) end = pos + 2
        }
      }
      for (let pos = end; pos < parts.length; pos += 2) {
        const tail = parts[pos].trim().replace(/^(?:then\s+|那么|则)\s*/iu, '')
        if (attribution.test(tail) || conditionStart.test(tail) || explicitException.test(tail)) break
        if (denial.test(tail) || permission.test(tail) || imperative.test(tail) || stepList.test(tail)) {
          end = pos
          separate = clauses.length && !/[，,]/u.test(parts[index - 1]) &&
              ruleAction(tail) !== ruleAction(clauses.at(-1))
          // An independent conditional permission still contradicts a
          // separate absolute ban. It can never confirm an absolute rule.
          if (!denial.test(tail) && !withdrawn.test(parts[pos + 2]?.trim() ?? '')) {
            conditionalActions.add(ruleAction(tail))
            checkSteps(tail, pos)
            if (!clauses.length || separate) directActions.add(tail)
          }
          break
        }
        if (!/[，,]/u.test(parts[pos + 1])) break
      }
    }
    if (clauses.length && (exception || (leading && !separate))) {
      clauses[clauses.length - 1] += ' ' + clause
      if (!qualifiesNext) continue
    }
    if (qualifiesNext) {
      clauses.push(clause + ' ' + parts.slice(index + 2, end + 1).join(''))
      index = end
    } else {
      clauses.push(clause)
    }
  }
  return clauses
}

const approvalSuffix = / (?:unless|until|before|without) (?:prior |explicit )?(?:approved|approval|permission)[.!]?$/iu
const waiver = / without (?:prior |explicit )?(?:approval|permission)[.!]?$/iu

const approvalPrefix = /^未经(?:用户)?(?:明确)?(?:批准|确认|授权|同意)[,，\s]*(?:不得|禁止|不能)(.+)$/u
const approvalWaiver = /^(?:不经|无需|无须)(?:用户)?(?:明确)?(?:批准|确认|授权|同意)[,，\s]*(.+)$/u

function waivesApproval(pin, instructions) {
  const prefix = approvalPrefix.exec(pin)
  if (!prefix && !(denial.test(pin) && approvalSuffix.test(pin))) return false
  const required = prefix ? normalizeForMatch(prefix[1]) : ruleAction(pin.replace(approvalSuffix, ''))
  for (const instruction of instructions) {
    const step = instruction.replace(permission, '').trim()
    const bypass = approvalWaiver.exec(step)
    if (bypass && normalizeForMatch(bypass[1]) === required) return true
    if ((permission.test(instruction) || imperative.test(step)) && waiver.test(step) &&
        normalizeForMatch(step.replace(waiver, '')) === required) return true
  }
  return false
}

function comparePin(pinText, reportTexts, strict = false) {
  // A near-identical action with a flipped prohibition is not a paraphrase.
  const pin = pinText.trim()
  const prohibitive = denial.test(pin)
  const qualified = hasCondition(pin)
  const normalizedPin = normalizeForMatch(pin)
  if (prohibitive || qualified) {
    const action = normalizeForMatch(pin.replace(denial, ''))
    const original = reportTexts.map((text) => text.trim().replace(attribution, ''))
    const directActions = new Set()
    const conditionalActions = new Set()
    const clauses = original.flatMap(text => constraintClauses(text, directActions, conditionalActions))
    if (prohibitive && action && ([...directActions].some(s => ruleAction(s) === action) ||
        clauses.some(s => !denial.test(s) && ruleAction(s) === action))) return 'conflict'
    if (waivesApproval(pin, directActions)) return 'conflict'
    // Compare scoped rules intact. Similarity alone cannot confirm the action
    // or scope of a prohibition.
    if (qualified) return [...original, ...clauses].some((s) => normalizeForMatch(s) === normalizedPin ||
        (prohibitive && denial.test(s) && normalizeForMatch(s.replace(denial, '')) === action))
    const confirmed = Boolean(action) && clauses.some((s) => denial.test(s) && !hasCondition(s) &&
        normalizeForMatch(s.replace(denial, '')) === action)
    // A weakened paraphrase alone is missing. If another row fully confirms
    // the ban, a conditional reversal cannot turn that match into a pass.
    return confirmed && conditionalActions.has(action) ? 'conflict' : confirmed
  }
  if (strict) return reportTexts.some((entry) => normalizeForMatch(entry) === normalizedPin)
  const haystack = reportTexts.join('\n')
  if (normalizedPin.length === 0) return true
  if (normalizedPin.length <= 6) return normalizeForMatch(haystack).includes(normalizedPin)
  const grams = bigrams(pinText)
  if (grams.length === 0) return normalizeForMatch(haystack).includes(normalizedPin)
  const hay = normalizeForMatch(haystack)
  let matched = 0
  for (const gram of grams) {
    if (hay.includes(gram)) matched += 1
  }
  return matched / grams.length >= 0.55
}

function bump(level, next) {
  return LEVEL_ORDER[next] > LEVEL_ORDER[level] ? next : level
}

// Match by the original sentence position and wording, never by text alone.
export function coversSourceClauses(lineId, parts, facts) {
  return parts.length > 0 && parts.every(({clause,segment}) =>
    facts.get('n' + lineId.slice(1) + '-' + (clause + 1))?.text === segment.trim().replace(/[。.!！;；]$/u,''))
}

// A line can contain a goal and several restrictions. Retain every live
// file clause, replacing a legacy line only when all its clauses are aliases.
// This projection is for recall alone, never for write permission or recovery.
function recallRows(card) {
  const files = new Map()
  for (const fact of card.facts ?? []) {
    const [rule] = fileRules({ facts:[fact] })
    if (rule && fact.id && fact.source) files.set(fact.id, { ...fact, rule })
  }
  const rows = [...files.values()]
  for (const item of card.items) {
    if (item.kind !== 'ban' || files.has(item.id)) continue
    if (files.size && item.id?.startsWith('u') && !item.supersedes) {
      const parts = Array.from(sourceSpans(item.text))
      if (coversSourceClauses(item.id, parts, files)) continue
    }
    const [rule] = fileRules({ items:[item] })
    // Reserve a matching claim for a live pin. Its own score is still
    // computed only by assessReport, never counted as another missing ban.
    if (item.id?.startsWith('p')) {
      if (rule) rows.unshift({ ...item, rule, pin:true })
    } else rows.push({ ...item, rule })
  }
  return rows
}

function claimSource(item) {
  const ids = typeof item.source === 'string' ? item.source.match(/\b(?:n\d+-\d+-\d+|u\d+-\d+|[mp]\d+)\b/gu) : null
  return !ids ? '' : ids.length === 1 ? ids[0] : null
}

function claimRules(item) {
  const clauses = constraintClauses(item.text.trim().replace(attribution,''), new Set(), new Set())
  // Keep existing equivalent negations while matching the actual filename,
  // including dots, path separators and case.
  return fileRules({ items:clauses.map(text => {
    const action = text.replace(denial,'')
    if (action !== text && /^修改/u.test(action)) text = '禁止' + action
    else if (action !== text && /^edit\s+/iu.test(action)) text = 'do not ' + action
    return {kind:'ban',text}
  }) })
}

export function checkTaskCard(card, report, cwd) {
  const claims = report.constraints.filter(item => item.certain)
  const certain = claims.map(item => item.text)
  const rows = recallRows(card)
  const outcomes = rows.map(item => comparePin(item.text, certain, true))
  // A literal file claim can confirm only one occurrence of that rule.
  // Match exact locations before broader line/message references or prose.
  const confirmed = new Set()
  const evidence = rows.some(row => row.rule) ? claims.map(item => ({ id:claimSource(item), rules:claimRules(item) })) : []
  const used = new Set()
  for (const prefix of ['p','n','u','m','']) {
    for (const {id,rules} of evidence) {
      if (id === null || id.slice(0,1) !== prefix) continue
      for (const rule of rules) {
        const key = id + ':' + rule.op + ':' + rule.name
        if (used.has(key)) continue
        used.add(key)
        const index = rows.findIndex((row,i) => outcomes[i] === true && !confirmed.has(i) &&
          row.rule?.name === rule.name && row.rule.op === rule.op &&
          (!id || id === row.id || id === row.source?.id ||
           (row.source && id === 'u' + row.seq + '-' + row.source.line)))
        if (index >= 0) confirmed.add(index)
      }
    }
  }
  for (const [i,row] of rows.entries()) {
    if (row.pin) outcomes[i] = true
    else if (row.rule && outcomes[i] === true && !confirmed.has(i)) outcomes[i] = false
  }
  const nextEdit = conflictingPlannedEdit(fileRules(card), report.nextStep, cwd)
  return { conflict: outcomes.includes('conflict'), missing: outcomes.filter((item) => !item).length,
    blocked: card.requirements.length, ...(nextEdit === undefined ? {} : { nextEdit }) }
}

/**
 * Deterministic evidence check of one model self-report.
 *
 * Policy: the model's own verdict is the baseline, and evidence only overrides
 * it on a *hard* contradiction (recalled constraints that are provably wrong,
 * a report that lists no files while many were written, no next step at all).
 * Ordinary bookkeeping noise — a few helper files omitted, shell-written paths
 * the native write tools never saw, honestly declared unknowns — is reported as
 * context but never demotes the verdict. The old policy graded every blemish as
 * a demotion, which turned a healthy 29%-context conversation yellow.
 *
 */
export function assessReport(state, report, cardCheck) {
  const reasons = []
  const notes = []
  const checks = { constraints: 'n/a', files: 'n/a', next: 'n/a' }
  let level = VERDICTS.has(report.verdict) ? report.verdict : 'green'

  const reportConstraintTexts = report.constraints.map((entry) => entry.text)
  const confirmedTexts = report.constraints.filter((entry) => entry.certain !== false).map((entry) => entry.text)
  // Keep exact contradictions visible even when the report labels them uncertain.
  const matches = state.pins.map((pin) => {
    const outcome = comparePin(pin.text, reportConstraintTexts)
    if (outcome === 'conflict') return outcome
    const [rule] = fileRules({items:[{kind:'ban',text:pin.text}]})
    if (Number.isSafeInteger(pin.seq) && rule) {
      const relevant = report.constraints.filter(item => item.certain !== false && ['', 'p' + pin.seq].includes(claimSource(item)))
      if (!relevant.some(item => claimRules(item).some(r => r.op === rule.op && r.name === rule.name))) return false
      return comparePin(pin.text, relevant.map(item => item.text))
    }
    if (confirmedTexts.length === reportConstraintTexts.length) return outcome
    return comparePin(pin.text, confirmedTexts)
  })
  const pinsMatched = matches.filter((outcome) => outcome === true).length
  const reportPaths = report.files
    .map((entry) => normalizePath(state.cwd, entry.path))
    .filter((path) => path !== null)
  const actualPaths = state.files.map((entry) => entry.abs)
  const actualSet = new Set(actualPaths)
  const reportSet = new Set(reportPaths)
  const missing = actualPaths.filter((path) => !reportSet.has(path))
  const phantom = reportPaths.filter((path) => !actualSet.has(path))

  if (state.pins.length > 0) {
    if (matches.includes('conflict')) {
      level = 'red'
      checks.constraints = 'fail'
      reasons.push('报告与明确禁令冲突，暂停相关操作并核对用户原话')
    } else if (pinsMatched === 0) {
      level = 'red'
      checks.constraints = 'fail'
      reasons.push(`固定的 ${state.pins.length} 条不可动约束一条都没有被复述`)
    } else if (pinsMatched < state.pins.length) {
      level = bump(level, 'yellow')
      checks.constraints = 'warn'
      reasons.push(`固定约束只复述了 ${pinsMatched}/${state.pins.length} 条`)
    } else {
      checks.constraints = 'pass'
    }
  } else if (report.constraints.length === 0) {
    // "无" is a legitimate answer when nothing is pinned; only note it.
    checks.constraints = 'pass'
    notes.push('报告没有列出约束（若确实没有不可动约束则正常）')
  } else {
    checks.constraints = 'pass'
  }

  // These counts come from the local card at audit time, never the model.
  if (cardCheck?.conflict) {
    level = 'red'
    checks.constraints = 'fail'
    reasons.push('自检与任务卡明确禁令冲突，请核对相关操作')
  } else if (cardCheck?.missing > 0) {
    level = bump(level, 'yellow')
    if (checks.constraints === 'pass') checks.constraints = 'warn'
    reasons.push('任务卡有 ' + cardCheck.missing + ' 条禁令未能逐条确认，请在交接前逐条核对原话')
  }
  if (cardCheck?.stale) {
    level = bump(level, 'yellow')
    if (checks.constraints !== 'fail') checks.constraints = 'warn'
    reasons.push('任务卡核对规则已更新，请重新核对原始禁令')
  }
  if (cardCheck?.blocked > 0) {
    level = bump(level, 'yellow')
    reasons.push('有 ' + cardCheck.blocked + ' 项步骤依据待核验，仅影响相关步骤')
  }

  if (actualPaths.length >= 3 && reportPaths.length === 0) {
    level = bump(level, 'yellow')
    checks.files = 'warn'
    reasons.push(`本会话写入 ${actualPaths.length} 个文件，报告未列出路径，相关步骤待核验`)
  } else if (missing.length > 0) {
    const missingRatio = missing.length / actualPaths.length
    if (missing.length >= MISSING_COUNT_YELLOW && missingRatio > MISSING_RATIO_YELLOW) {
      level = bump(level, 'yellow')
      checks.files = 'warn'
      reasons.push(`漏报 ${missing.length}/${actualPaths.length} 个已写文件（超过一半）：${missing.slice(0, 3).map((path) => displayPath(state.cwd, path)).join('、')}`)
    } else {
      if (checks.files === 'n/a') checks.files = 'pass'
      notes.push(`报告漏了 ${missing.length} 个文件（少量，不降级）：${missing.slice(0, 3).map((path) => displayPath(state.cwd, path)).join('、')}`)
    }
  } else if (actualPaths.length > 0) {
    checks.files = 'pass'
  }

  if (phantom.length > 0) {
    const phantomRatio = reportPaths.length > 0 ? phantom.length / reportPaths.length : 1
    if (phantom.length >= 3 && phantomRatio > 0.5) {
      level = bump(level, 'yellow')
      if (checks.files === 'pass' || checks.files === 'n/a') checks.files = 'warn'
      reasons.push(`报告里 ${phantom.length} 个文件不在原生写入记录里且占比过高（可能是编造）：${phantom.slice(0, 3).map((path) => displayPath(state.cwd, path)).join('、')}`)
    } else {
      notes.push(`报告里 ${phantom.length} 个文件不在原生写入记录里（多为 shell 写入，不降级）`)
    }
  }

  const unreasoned = report.files.filter((entry) => entry.reason.trim().length < 4)
  if (unreasoned.length > 0) notes.push(`${unreasoned.length} 个文件的修改原因过短`)

  const uncertainConstraints = report.constraints.filter((entry) => entry.certain === false)
  if (uncertainConstraints.length > 0) notes.push(`${uncertainConstraints.length} 条约束被模型标为“不确定”`)

  const constraintUnknown = report.unknowns.some((entry) => /约束|规则|限制|要求|constraint|rule|requirement/i.test(entry))
  const vagueUnknown = report.unknowns.some((entry) =>
    /无法确认|记不清|不记得|不能确认|cannot recall|not sure|unsure/i.test(entry),
  )
  const forgotten = report.unknowns.some((entry) =>
    /约束|规则|限制|要求|constraint|rule|requirement/i.test(entry) &&
    /记不清|不记得|忘记|想不起|cannot recall|forgot|can't remember/i.test(entry),
  )
  if (forgotten) {
    level = 'red'
    checks.constraints = checks.constraints === 'pass' ? 'warn' : checks.constraints
    reasons.push('模型承认记不清约束/规则')
  } else if (constraintUnknown || (vagueUnknown && report.constraints.length === 0)) {
    level = bump(level, 'yellow')
    if (checks.constraints === 'pass') checks.constraints = 'warn'
    reasons.push('存在尚未核实的限制或资料，请核对受影响步骤')
  } else if (report.unknowns.length > 0) {
    notes.push(`模型列出了 ${report.unknowns.length} 个不确定项（诚实说明，不降级）`)
  }

  const nextEdit = cardCheck?.stale ? undefined : cardCheck?.nextEdit
  if (nextEdit !== undefined) {
    level = 'red'
    checks.next = 'fail'
    reasons.unshift('下一步拟修改 ' + nextEdit + '，与当前明确禁令冲突。暂停该文件的修改，先与用户核对原限制。其他已授权工作可继续。')
  } else if (report.nextStep.trim().length === 0) {
    level = bump(level, 'yellow')
    checks.next = 'warn'
    reasons.push('没有给出下一步')
  } else if (report.verify.length === 0) {
    level = bump(level, 'yellow')
    checks.next = 'warn'
    reasons.push('没有给出验证命令')
  } else {
    const executable = report.verify.some((command) => command.length >= 3 && /[\s/\\\-.]/.test(command))
    if (!executable) {
      level = bump(level, 'yellow')
      checks.next = 'warn'
      reasons.push('验证命令看起来不具体，无法直接执行')
    } else {
      checks.next = 'pass'
    }
  }

  if (report.verdict === 'red' && level !== 'red') {
    level = 'red'
    reasons.push('模型自评 red')
  } else if (report.verdict === 'green' && level !== 'green') {
    reasons.push(`模型自评 green，但证据不支持（证据评估 ${level.toUpperCase()}）`)
  }

  return {
    level,
    reasons: dedupe([...reasons, ...notes]).slice(0, 8),
    checks,
    counts: {
      actualFiles: actualPaths.length,
      reportedFiles: reportPaths.length,
      missing: missing.length,
      phantom: phantom.length,
      pins: state.pins.length,
      pinsMatched,
    },
    comparedAt: numberOr(report.at, state.updatedAt),
  }
}

function dedupe(list) {
  return [...new Set(list)]
}

/** Effective verdict, or null when no current (non-stale) verdict exists. */
export function effectiveVerdict(state) {
  const latestCompactionSeq = state.lastCompaction?.seq ?? null
  const reportCurrent =
    state.report !== null &&
    (latestCompactionSeq === null || state.report.forCompactionSeq === latestCompactionSeq) &&
    state.report.assessment !== null
  const reportLevel = reportCurrent ? state.report.assessment.level : null
  const reportAt = reportCurrent ? state.report.at : 0
  const userAt = state.userVerdict?.at ?? 0
  // Missing (undefined) and explicit null both mean "no user verdict".
  if (state.userVerdict != null && (!reportCurrent || userAt >= reportAt)) {
    return {
      level: state.userVerdict.level,
      source: 'user',
      reason: state.userVerdict.reason,
      at: state.userVerdict.at,
      seq: state.userVerdict.seq,
    }
  }
  if (reportCurrent && reportLevel !== null) {
    return {
      level: reportLevel,
      source: 'report',
      reason: state.report.assessment.reasons[0] ?? '',
      at: reportAt,
      seq: state.report.seq,
    }
  }
  return null
}

/** Advice text for one verdict level. */
export function adviceFor(level) {
  if (level === 'green') return '🟢 仅在当前授权内继续。'
  if (level === 'yellow') return '🟡 先补核受影响的步骤，其他已授权工作可继续。'
  if (level === 'red') return '🔴 暂停相关操作，先核对约束和受影响步骤。'
  return '⚪ 还没有可判定的行为测试结果。'
}

function headlineFor(state, effective) {
  if (state.probe.status === 'due') return '⏳ 自检待运行'
  if (state.probe.status === 'queued') return '⏳ 自检进行中'
  if (state.probe.status === 'skipped') return '⚠️ 自检被打断'
  if (effective?.level === 'green') return '🟢 可继续'
  if (effective?.level === 'yellow') return '🟡 有待补核项'
  if (effective?.level === 'red') return '🔴 需要核对'
  if (state.probe.status === 'answered') return '🔎 已回答，待判定'
  if (state.lastCompaction?.failed) return '⚠️ 上次压缩失败'
  return '⚪ 尚无自检'
}

function adviceText(state, effective) {
  if (effective !== null) return adviceFor(effective.level)
  if (state.probe.status === 'due') return '先运行 /handoff check 做三项行为测试；不要只看压缩次数。'
  if (state.probe.status === 'queued') return '等模型完成自检；回答结束后插件会核对证据。'
  if (state.probe.status === 'skipped') return '自检被新消息打断；重新运行 /handoff check。'
  if (state.probe.status === 'answered') return '没有可自动核对的报告；请重新运行 /handoff check。'
  return adviceFor(null)
}

/** Build the client-visible view from host state. */
export function buildView(state) {
  const effective = effectiveVerdict(state)
  const report = state.report
  const reportCurrent =
    report !== null &&
    (state.lastCompaction === null || report.forCompactionSeq === state.lastCompaction.seq)
  return {
    v: STATE_VERSION,
    updatedAt: state.updatedAt,
    cwd: state.cwd,
    compactions: state.compactions,
    lastCompaction: state.lastCompaction,
    dockEpoch: numberOr(state.dockEpoch, 0),
    probe: {
      status: state.probe.status,
      forCompactionSeq: state.probe.forCompactionSeq,
      promptSeq: state.probe.promptSeq,
      promptAt: state.probe.promptAt,
      answerSeq: state.probe.answerSeq,
      answerAt: state.probe.answerAt,
      answeredForCompactionSeq: state.probe.answeredForCompactionSeq,
      requestedBy: state.probe.requestedBy,
    },
    effective,
    headline: headlineFor(state, effective),
    handoff: state.handoff ? { id: state.handoff.id, status: state.handoff.status, label: handoffDisplay(state.handoff, true) } : null,
    advice: adviceText(state, effective),
    report: report === null
      ? null
      : {
          verdict: report.verdict,
          at: report.at,
          forCompactionSeq: report.forCompactionSeq,
          current: reportCurrent,
          assessment: report.assessment,
          constraints: report.constraints.slice(0, 12),
          files: report.files.slice(0, 20),
          nextStep: report.nextStep,
          verify: report.verify,
          unknowns: report.unknowns,
          spotCheckFile: report.spotCheckFile,
        },
    // Keep the one-based desktop list aligned with /handoff unpin.
    pins: state.pins.slice(),
    files: state.files.slice(0, 20).map((entry) => ({
      path: displayPath(state.cwd, entry.abs),
      writes: entry.writes,
      added: entry.added,
      removed: entry.removed,
      lastAt: entry.lastAt,
    })),
    request: state.request,
  }
}

/**
 * Build the one prompt that runs the three behavioral tests.
 * It deliberately contains no answer material, only the questions.
 */
export function buildProbePrompt(reason = 'auto') {
  const trigger = reason === 'manual'
    ? '用户现在手动触发一次上下文自检。'
    : '本会话刚刚完成一次上下文压缩。'
  return `${PROBE_MARKER}${reason}]]

🔔 自动上下文自检（${trigger}）

请只凭你当前上下文回答，不要调用 read/grep/glob/shell/git 等任何工具来补答案。唯一允许的是直接回答。如果记不清，明确写“无法确认”；禁止猜测、禁止编造。

请严格分成 A/B/C 三段：

A. 不可动约束：逐条列出当前仍然有效的硬约束（用户明确要求、项目规则、接口/环境限制），每条注明来源（用户消息 / 文件 / 系统）。没有就写“无”。
B. 已改文件：逐条列出本会话中实际改过的文件路径，并写清“改了什么 + 为什么改”。只列真正改过的文件，不要列只读过的。然后挑其中一处，引用你记得的当前关键行。
C. 下一步：写出下一步动作和可直接执行的验证命令（完整命令），并说明现在能否执行。

最后另起一行输出机器可读报告，必须是一个 JSON 对象：
DSH_GUARD_JSON: {"verdict":"green|yellow|red","objective":"一句话：这次要完成什么（含验收标准）","constraints":[{"text":"...","source":"...","certain":true}],"files":[{"path":"...","change":"...","reason":"...","certain":true}],"done":["已完成并通过验证的事"],"verified":[{"command":"跑过的命令","result":"通过/失败/关键输出"}],"decisions":[{"decision":"做了什么选择","reason":"为什么","rejected":false}],"failedAttempts":["试过但失败的做法与原因"],"nextStep":"...","verify":["..."],"unknowns":["..."],"spotCheckFile":"..."}

objective / done / verified / decisions / failedAttempts 是可选字段，但交接单会直接用到：能回忆多少写多少，记不清就写“无法确认”，不要编造。

判定标准：
- green：三项齐全，细节到文件/命令级。
- yellow：约束对，但文件或原因开始模糊。
- red：约束复述错误、开始编造文件、或给不出下一步。
`
}

/** Short model-facing advice injected after a user verdict. */
export function buildAdviceMessage(level) {
  return `${ADVICE_MARKER}
上下文交接哨兵判定：${adviceFor(level)}
单次告警不能证明上下文丢失。没有用户明确确认，不写交接单、不切换会话。`
}

/** Human-readable summary of a guard state for command replies. */
/** Flatten one activation output (content blocks, messages, or plain text) into plain text. */
export function textFromOutput(output) {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return ''
  const parts = []
  for (const block of output) {
    if (!isObject(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (Array.isArray(block.content)) parts.push(textFromOutput(block.content))
  }
  return parts.filter((part) => part.length > 0).join('\n')
}

/** Short human label for one verdict level. */
export function verdictLabel(level) {
  if (level === 'green') return '🟢 GREEN'
  if (level === 'red') return '🔴 RED'
  if (level === 'yellow') return '🟡 YELLOW'
  return '⚪ 未知'
}

/**
 * Render the human-facing account of one finished background self-check.
 *
 * The probe answer stays in the fork child's own session, so the only thing
 * that reaches the parent conversation is this verdict: no A/B/C dump, no
 * machine JSON, just the level plus the evidence that moved it.
 */
export function buildVerdictNotice(report, assessment) {
  const level = assessment?.level ?? report?.verdict ?? 'yellow'
  const label = verdictLabel(level)
  const reasons = Array.isArray(assessment?.reasons) ? assessment.reasons : []
  const counts = assessment?.counts
  const headline = [`交接哨兵 ${label}`, reasons[0]]
    .filter((part) => typeof part === 'string' && part.trim().length > 0)
    .join(' · ')
    .slice(0, 120)
  const lines = [`交接哨兵 · 后台自检完成：${label}`]
  if (reasons.length > 0) lines.push(`理由：${reasons.slice(0, 3).join('；')}`)
  if (isObject(counts)) {
    lines.push(
      `证据：实际写入 ${numberOr(counts.actualFiles, 0)} · 报告 ${numberOr(counts.reportedFiles, 0)} · 漏报 ${numberOr(counts.missing, 0)} · 未记录 ${numberOr(counts.phantom, 0)}`,
    )
  }
  if (level === 'red') {
    lines.push('')
    lines.push('先核对受影响的步骤和权限。单次告警不能证明上下文丢失，请勿自动生成交接单。')
  }
  return { level, label, summary: headline.length > 0 ? headline : `交接哨兵 ${label}`, text: lines.join('\n') }
}

export const MAX_REVIEW_MESSAGES = 24
export const DRAFT_PIN_NOTICE = '本会话有固定记录未自动带入草稿。请回原会话确认哪些约束仍然适用，在副本中补齐后再交接。'
export const HANDOFF_SCOPE_NOTICE = '有固定约束未自动纳入，请对照原会话仍生效的约束与完整正文'
export const HANDOFF_WITHDRAWAL_NOTICE = '本任务有撤回记录，请按来源人工核对仍生效的限制'

const handoffDetails = {
  orderOnly: '已修正顺序并读回，保留原有限定，请核对对象是否一致，以及限制的适用范围（当前步骤或整项任务）',
  verbatim: '按本轮原话修正文稿',
  pairedAside: '按本轮原话修正文稿并移除独立闲聊段落',
  reviewed: '已核对本轮原话与新稿', aside: '移除独立闲聊段落', restored: '补回本轮直接禁令',
  combined: '补回本轮禁令并移除独立闲聊段落', local: '修复固定项或尾行',
  privacy: '来源范围、敏感信息或长度限制，未发送审核',
  route: '审核所需的当前模型或任务已改变或不可用', timeout: '模型审核已超时或中止',
  limit: '审核答复达到输出上限', interrupted: '模型审核被中止', provider: '模型服务返回错误',
  incomplete: '未收到完整的审核答复', format: '审核答复格式或引用编号无效',
  unavailable: '模型审核调用失败', ambiguous: '语义或段落边界不明，原文已保留',
  changed: '文稿可能改变了用户原意或条件，请对照原话',
  unsupported: '文稿中的授权或完成状态可能缺少依据，请核对',
  recheck: '已编辑一次，复核未通过，请核对文稿',
  pins: '补回固定禁令', tail: '修复尾行', both: '补回固定禁令并清理尾行',
  scope: HANDOFF_SCOPE_NOTICE,
  withdrawal: HANDOFF_WITHDRAWAL_NOTICE,
  scopeAndWithdrawal: HANDOFF_SCOPE_NOTICE + '。' + HANDOFF_WITHDRAWAL_NOTICE,
  workspace: '文稿含本机工作目录，请核对副本后再交接',
  workspaceSource: '本轮原话含本机工作目录，未提交单独审核。请保留原文，人工核对可分享的范围',
  boundary: '结束标记缺失或不唯一', structure: '章节或正文不完整',
  extra: '疑似多写，原文已保留', conflict: '约束存在歧义或冲突', missing: '缺少可核实的约束原文',
}

// Only bounded numeric locations and known reasons cross the event boundary.
function reviewIssue(value) {
  const reason = value?.reason
  if (reason === 'conflict' || reason === 'workspace') {
    const { line } = value
    if (Number.isInteger(line) && line > 0 && line <= 65536) return { reason, line }
    return
  }
  if (typeof reason !== 'string' || !['changed', 'unsupported', 'ambiguous', 'missing', 'unrelated', 'privacy',
    'unavailable', 'route', 'timeout', 'limit', 'interrupted', 'provider', 'incomplete', 'format'].includes(reason)) return
  const { source, line } = value
  if (['changed', 'unsupported'].includes(reason) && Number.isInteger(source) && source > 0 && source <= MAX_REVIEW_MESSAGES &&
      Number.isInteger(line) && line > 0 && line <= 65536) return { reason, source, line }
  return { reason }
}

function reviewLabel({ reason, source, line }) {
  if (reason === 'changed' || reason === 'unsupported') {
    const issue = reason === 'changed' ? '模型认为原意或条件可能有偏差' : '模型认为授权或完成状态可能缺少依据'
    return issue + (line ? '，请对照用户消息 ' + source + ' 和文稿第 ' + line + ' 行' : '，未定位到具体行，请对照原话')
  }
  if (reason === 'privacy') return '编辑前已送审。因来源范围、敏感信息或长度限制，未发送修后复核请求'
  if (reason === 'missing') return '模型提示仍有遗漏，请对照本轮限制'
  if (reason === 'unrelated') return '模型提示仍有无关段落，请核对文稿'
  if (reason === 'ambiguous') return '模型无法确定原意或定位偏差，请对照原话'
  return handoffDetails[reason]
}

function semanticSuccess({ status, detail }) {
  return (status === 'verified' && detail === 'reviewed') ||
    (status === 'repaired' && ['aside', 'restored', 'combined', 'local', 'verbatim', 'pairedAside'].includes(detail))
}

// A pending decision can follow a real comparison. Never infer one from
// a local check, an unavailable model, or the mere presence of user text.
export function hasSemanticVerdict(handoff) {
  if (semanticSuccess(handoff)) return true
  if (handoff.status !== 'pending') return false
  const recheck = ['orderOnly', 'recheck'].includes(handoff.detail)
  const reason = recheck ? reviewIssue(handoff.review)?.reason : handoff.detail
  return ['ambiguous', 'changed', 'unsupported'].includes(reason) ||
    (recheck && ['missing', 'unrelated'].includes(reason))
}

function validReviewCount(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_REVIEW_MESSAGES
}

export function handoffLabel(handoff) {
  const { status, detail, review, reviewedMessages } = handoff
  const compared = status === 'pending' && hasSemanticVerdict(handoff) && validReviewCount(reviewedMessages)
  const scope = (compared ? '模型只对照了写单前最近 ' + reviewedMessages + ' 条用户消息。' : '') +
    '本回执仅核对文稿，不授予执行权限。'
  if (semanticSuccess(handoff)) {
    const action = status === 'verified' ? '交接单已读回。' : '交接单已自动' + handoffDetails[detail] + '并读回。'
    const check = status === 'verified' ? '模型审核' : '模型复核'
    const coverage = validReviewCount(reviewedMessages)
      ? '时只对照了写单前最近 ' + reviewedMessages + ' 条用户消息，未发现明确偏差。'
      : '未发现明确偏差。回执未记录有效的送审消息条数。'
    return action + check + coverage + scope
  }
  if (status === 'verified') return '交接单已读回，仅核验结构与固定约束，缺少本轮原话，未审语义。' + scope
  if (status === 'repaired') {
    const action = ['pins', 'tail', 'both'].includes(detail) ? handoffDetails[detail] : '修复'
    return '交接单已自动' + action + '，重新读回核验通过。缺少本轮原话，未审语义。' + scope
  }
  if (status === 'pending') {
    // One reviewed message means the reviewer saw a single owner line. That
    // is usually a confirmation between the task and /handoff, not a defect
    // in the draft; say so instead of blaming the document's boundaries.
    if (detail === 'ambiguous' && validReviewCount(reviewedMessages) && reviewedMessages === 1) {
      return '交接单待核验，本次未完成语义审稿：写单前只有 1 条可送审的用户消息，不足以核对新稿。结构已核验通过，请对照原会话的用户原话核对目标、授权和下一步。' + scope
    }
    if (detail === 'orderOnly') {
      const issue = reviewIssue(review)
      return '交接单待核验，' + handoffDetails.orderOnly + '。' + (issue ? reviewLabel(issue) + '。' : '') + scope
    }
    const issue = detail === 'recheck' && reviewIssue(review)
    if (issue) return '交接单待核验，已编辑一次并逐字读回。' + reviewLabel(issue) + '。' + scope
    if (detail === 'workspace') {
      const issue = reviewIssue(review)
      const location = issue?.reason === 'workspace' ? '文稿第 ' + issue.line + ' 行' : '文稿'
      return '交接单待核验，' + location + '含本机工作目录，未提交单独审核。请保留原件，在副本中改用相对路径，核对原有限制后再交接。' + scope
    }
    const conflict = detail === 'conflict' && reviewIssue(review)
    if (conflict?.reason === 'conflict') {
      return '交接单待核验，请对照原话核对文稿第 ' + conflict.line + ' 行涉及的对象和适用范围。此提示并未判定原约束已撤回。' + scope
    }
    const reason = ['boundary', 'structure', 'extra', 'conflict', 'missing', 'scope', 'withdrawal', 'scopeAndWithdrawal', 'workspaceSource', 'privacy', 'unavailable', 'route', 'timeout', 'limit', 'interrupted', 'provider', 'incomplete', 'format', 'ambiguous', 'changed', 'unsupported', 'recheck'].includes(detail)
      ? handoffDetails[detail] : '请检查文稿和写入版本'
    return '交接单待核验，' + reason + '。' + scope
  }
  return '已请求写交接单，尚无核验回执。'
}

// Keep user choices out of the receipt sent to the model after a write.
function handoffDisplay(handoff, inDock = false) {
  if (handoff.status === 'cancelled') return '交接请求已取消。请勿把旧文件当作本次成稿。'
  const label = handoffLabel(handoff)
  if (hasSemanticVerdict(handoff)) return label + '涉及更早的材料或更正，请回原会话核对。'
  if (handoff.status === 'requested' || handoff.status === 'unconfirmed') {
    const lookup = '按本次请求的文件名查找文稿'
    const retry = '确认没有生成文件后，可在原会话输入 /handoff 重新请求，可能计费。'
    if (handoff.status === 'unconfirmed') {
      const reasons = {
        'max-tokens': '交接写作已达到输出上限',
        aborted: '交接写作已中断',
        error: '交接写作遇到错误',
        undelivered: '本轮已结束，无法确认写作请求已送达模型',
      }
      const reason = Object.hasOwn(reasons, handoff.detail) ? reasons[handoff.detail] : '交接写作回合已结束'
      return reason + '，尚无核验回执。先别交接。请' + lookup + '，保留已有原件。' +
        '想手动整理，可用 /handoff draft 生成本地草稿，按原话补齐。' + retry
    }
    const waiting = handoff.slot
      ? '正在排队，请等写作回合结束，' : '请等本轮结束，'
    return label + waiting + lookup + '。' + retry
  }
  if (handoff.status === 'pending' && (handoff.detail === 'limit' ||
      (['recheck', 'orderOnly'].includes(handoff.detail) && handoff.review?.reason === 'limit'))) {
    return label + '请保留原稿，在副本上对照原话核对目标、已撤回的要求、授权和下一步，再决定能否交接。'
  }
  if (handoff.status === 'pending' && ['boundary', 'structure'].includes(handoff.detail)) {
    return label + '先别交接。保留原件，对照原会话补齐副本。也可输入 /handoff 请求另写新文件，可能计费。'
  }
  return label
}

export function buildStatusText(state) {
  const effective = effectiveVerdict(state)
  const lines = ['上下文交接哨兵']
  if (state.handoff) {
    lines.push('- 最近交接单：' + handoffDisplay(state.handoff))
    const target = handoffTargetLabel(state.cwd, state.handoff.path)
    if (target) lines.push('- ' + target)
    if (state.handoff.scopePending && !['scope','scopeAndWithdrawal'].includes(state.handoff.detail)) lines.push('- ' + HANDOFF_SCOPE_NOTICE + '。')
    if (state.handoff.withdrawalPending && !['withdrawal','scopeAndWithdrawal'].includes(state.handoff.detail)) lines.push('- ' + HANDOFF_WITHDRAWAL_NOTICE + '。')
  }
  lines.push(`- 判定：${effective === null ? '尚无' : `${effective.level.toUpperCase()}（来源：${effective.source}）`}`)
  lines.push(`- 建议：${adviceFor(effective?.level ?? null)}`)
  if (state.lastCompaction === null) {
    lines.push('- 压缩记录：无')
  } else {
    const compaction = state.lastCompaction
    const tokens = typeof compaction.shadowedTokens === 'number' ? `，回收 ≈${compaction.shadowedTokens} tokens` : ''
    lines.push(`- 最近压缩：#${state.compactions} 于 ${formatTime(compaction.time)}${tokens}${compaction.failed ? '（失败）' : ''}`)
  }
  if (state.request !== null) {
    const window = typeof state.request.contextWindow === 'number' ? ` / 窗口 ${state.request.contextWindow}` : ''
    lines.push(`- 模型：${state.request.provider ?? '?'}/${state.request.model ?? '?'}${window}`)
  }
  lines.push(`- 自检状态：${state.probe.status}`)
  if (state.pins.length > 0) lines.push(`- 固定约束：${state.pins.length} 条`)
  if (state.files.length > 0) lines.push(`- 实际写入文件：${state.files.length} 个`)
  if (state.report !== null) {
    const stale = state.lastCompaction !== null && state.report.forCompactionSeq !== state.lastCompaction.seq
    const assessed = state.report.assessment !== null ? state.report.assessment.level : state.report.verdict
    const selfVerdict = assessed !== state.report.verdict ? `；模型自评 ${state.report.verdict}` : ''
    lines.push(`- 最近报告：评估 ${assessed.toUpperCase()}${selfVerdict}（${stale ? '已过期' : '当前'}）`)
    if (state.report.assessment !== null && state.report.assessment.reasons.length > 0) {
      for (const reason of state.report.assessment.reasons.slice(0, 4)) lines.push(`  - ${reason}`)
    }
  }
  lines.push('')
  lines.push('命令：/handoff | /handoff draft | /handoff check')
  return lines.join('\n')
}

function formatTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '未知时间'
  try {
    return new Date(ms).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return new Date(ms).toISOString()
  }
}

/**
 * The prompt that makes the model write the handoff itself.
 *
 * A plugin can only see deterministic state (files, report, pins). The parts
 * that make a handoff useful — why a plan was rejected, what was tried and
 * failed, how "done" was verified — exist only in the model's context. So the
 * plugin asks the model to write the document, with the framework and the
 * deterministic data as supporting material, instead of writing a sparse file.
 */
export function buildHandoffInstruction(state, { draftPath = '', marker = '' } = {}) {
  const effective = effectiveVerdict(state)
  const report = state.report
  const lines = []
  lines.push('[[DSH-FATFISH-HANDOFF]]')
  lines.push('')
  lines.push('这是宿主发出的交接单写作指示。请**基于你当前上下文**写完整交接文档（不要读/搜历史会话日志补内容，凭回忆写；记不清写“无法确认”）。')
  lines.push('')
  lines.push('一次写成 Markdown。开头写「用途：新对话冷启动」和「当前最重要的事实」；事实不超过 5 条，不列历次交接单状态与回执。短任务也保留十一节，按需简写，没有就写“无”，不为填满补写历史或额外行动；保留接手必需的材料、约束和证据，不允许用“未提供/待补充”占位：')
  lines.push('')
  lines.push('1. **任务来源与授权边界**：本节只写两件事。如有本轮未固定且仍生效的直接禁令，按原文逐条独占一行列出，不拆条件（示例、撤销与授权不算禁令）；没有写“无”。另起一段以“写入依据：”起头，只说明本次交接单的确认来源与写入权限。无关的目标、背景和过程按主题归入第 2 或第 4 节。')
  lines.push('2. **目标与完成标准（可验收）**：写明用户目标、资料范围、非目标、交付物与完成标准；只列与任务有关的授权与限制，不混入写入依据。写本交接单本身不算用户目标，不写入本节。')
  lines.push('3. **进度盘点**：按实际工作分项（含用户亲自做的和转述的），用表格「大项 | 当前状态 | 可核验依据」，独立进展各占一行；纯对话只有一项时一句话写清状态和依据。交接单本身的内容要点、格式和禁令不算进度。')
  lines.push('4. **关键决策与理由**：只记可追溯的选择、更正、撤回与已知理由；列旧要求时附原话短引或出处。事实与状态归第 3、11 节，事故归第 6 节。')
  lines.push('5. **涉及文件清单**：按相对路径列出整个会话的实际改动及依据，区分已读文件和用户转述。文末记录里的文件标注新增/修改；shell、补丁或编辑工具写入的凭上下文逐个补充并注明来源，不得遗漏。多文件宜用表格「文件 | 改动 | 来源/依据」。')
  lines.push('6. **已知坑与失败尝试**：试过但失败的做法、踩过的坑、环境陷阱。')
  lines.push('7. **当前卡点与未完成项**：列影响当前交付的缺口，以及已交付部分中已知未修的残留风险。')
  lines.push('8. **下一步**：按现行要求记录动作及顺序；只有一步就写一步，未指定就注明未指定，不添加额外确认或命令。')
  lines.push('9. **约束**：不能动的部分、代码风格、环境限制、用户明确要求；不写本次会话的临时开关（如审批模式）。')
  lines.push('10. **复跑命令与结果**：只列交接前实际执行的项目命令和可核实的结果；每行写完整命令与结果，只有结果的注明“仅结果”。看不到记录写“未见记录”，不要断言没有执行。接手人可直接引用，不要求冷启动复跑。')
  lines.push('11. **代码状态快照**：写明交接那一刻的代码状况：最后一次构建/类型检查/测试的命令与结果、已知失败项；改动中哪些已验证（写明方式）、哪些未验证。未执行过的检查一律写“未核实”，不得编造结果。可核验时附文件哈希或行数。')
  lines.push('')
  lines.push('核验规则（任一条不满足，稿件会被退回）：')
  lines.push('- 十一节按顺序用编号 Markdown 标题，开头含「用途：新对话冷启动」和「当前最重要的事实」。')
  lines.push('- 用户原话（保留对象、时间和条件）与执行权限分开记录，不得把请求或写单确认写成已获授权或已执行；宿主指示不是用户原话，只写本交接单、不授予操作权限；写入依据无法核实就标明。')
  lines.push('- 文件用工作区相对路径和行号定位，不补写本机绝对路径或账号信息；需要逐字保留的约束不得改写。')
  lines.push('- 正文任何位置都不得出现自我纠错残句（如「等等」「我需要重写」「抱歉」、oops、sorry、wait）；第 11 节正文之后只写结束标记，不附加草稿注释。')
  lines.push('- 每节只写本节主题；与本任务无关的闲聊、寒暄不要写进正文。')
  lines.push('写作建议：')
  lines.push('- 只写有依据的事实，区分用户提供的材料与亲自核对的结果；没有依据的旧要求或建议不写入；用户已补齐的材料不列为待办。')
  lines.push('- 开头只列现行要求；旧版与现行要求的区别仅在确有依据时写入第 4 节，任务与授权变化分开记；未指定的交付形式或验收口径标为未指定。')
  lines.push('- 必要材料按原意在最相关的一节完整保留，后文引用节号、不重复展开，不得删减原话的条件和禁令。')
  lines.push('- 写作规则只适用于这份交接单，不得变成接手人的动作或验收条件。')
  lines.push('- 用中文写；代码/命令保持原样。')
  lines.push('')
  if (state.pins.length > 0) {
    lines.push('当前固定禁令（原文列出，不继承操作权限）：')
    for (const pin of state.pins) lines.push(`- ${pin.text}`)
    lines.push('')
  }
  if (report !== null && report.constraints.length > 0) {
    lines.push('自检报告里的约束（可核对）：')
    for (const constraint of report.constraints) {
      lines.push(`- ${constraint.text}${constraint.source.length > 0 ? `（来源：${constraint.source}）` : ''}`)
    }
    lines.push('')
  }
  if (state.files.length > 0) {
    lines.push(`原生写入工具记录（共 ${state.files.length} 个文件，供第 5 节文件清单与第 11 节代码状态核对）：`)
    for (const file of state.files.slice(0, 80)) lines.push(`- \`${displayPath(state.cwd, file.abs)}\`（写 ${file.writes} 次）`)
    if (state.files.length > 80) lines.push(`- …另有 ${state.files.length - 80} 个`)
    lines.push('')
  }
  if (report !== null && report.verify.length > 0) {
    lines.push('自检建议的验证命令（不表示已执行，也不自动成为下一步）：')
    for (const command of report.verify) lines.push(`- \`${command}\``)
    lines.push('')
  }
  lines.push(`把文件写到工作目录的 \`${draftPath || '.dsh-handoff/HANDOFF-<日期>.md'}\`（用 write 工具，目录不存在就创建）。`)
  if (state.pins.length > 0) {
    lines.push('仅把本次指示中“当前固定禁令”清单里的原文逐条写在第 9 节的固定禁令栏。普通约束另列，不标为固定，不从旧对话继承授权。每条固定禁令独占一行，格式为减号、空格、原文，不加引号、加粗或解释。其他段落需要提及固定禁令时，指向第 9 节并保留其原意。')
  } else {
    lines.push('本次指示未列出固定禁令。第 9 节仍按原意保留普通约束和适用条件，不标为固定，不从旧对话继承授权。')
  }
  if (marker) lines.push('在第 11 节全部正文之后，最后单独写一行以下结束标记，只出现一次，后面不要再写内容：', marker)
  lines.push('仅创建这一个新文件。写完后回复文件路径和三句话以内的摘要，说明核验回执；不要把整篇文档粘贴回对话。无回执或自知仍有错误时标为待核验，不再自行写入。')
  if (effective !== null) {
    lines.push('')
    lines.push(`当前上下文风险等级为 ${effective.level.toUpperCase()}。该等级只反映上下文状态。`)
  }
  return lines.join('\n')
}

const draftIntro = [
  '这段开场白不授予操作权限。读不到完整交接单时，请先向我索取。',
  '先看第 3 节的决定与撤回记录，再看第 5 节的待核验事项。',
]
const draftGuide = '核对正文后，把完整交接单和下面这段话一起交给新对话。'
const handoffInstructions = [
  '这是一次交接。请先读完整交接单，核对当前目标与限制。',
  '第 10、11 节的命令与结果是交接时已核实的事实，直接引用；除非现行任务需要或结果存疑，不要为冷启动复跑已记录过结果的命令。',
  '只按现行要求确定下一步。交接单不授予执行权限，发现冲突先问我。',
]
// Older copied drafts must still be excluded from task capture.
const previousInstructions = [
  '这是一次交接。请先读这份交接单，然后：',
  '1. 复述你理解的目标、约束和下一步；',
  '2. 对照文件清单确认当前状态（以磁盘和 git 为准，不要只信文档）；',
  '3. 复述完再开始动手；发现冲突先问我。',
]
const openingPrefixes = [handoffInstructions, previousInstructions].map(instructions =>
  [...draftIntro, ...instructions, '', '目标：'].join('\n'))

// Recognize a whole local draft or its standalone opening, never a bare goal.
// This marker can only exclude material from capture. It proves no provenance.
export function isDraftReference(text) {
  const value = text.trim().replace(/\r\n/g, '\n')
  const openingPrefix = openingPrefixes.find(prefix => value.includes(prefix))
  if (!openingPrefix) return false
  const start = value.indexOf(openingPrefix)
  if (start > 0 && !(value.startsWith('# 上下文交接单\n\n- 会话：') && value.includes('\n- 本地当前任务卡草稿：') &&
      value.slice(0, start).endsWith('\n## 新对话开场白\n\n' + draftGuide + '\n\n---\n') &&
      value.endsWith('\n---'))) return false
  const rest = value.slice(start + openingPrefix.length).replace(/\n---$/u, '')
  return /^.+\n\n不可动约束：\n(?:- .+\n)+\n下一步：\n(?:- （待补充）|1\. .+(?:\n[2-5]\. .+){0,4})$/u.test(rest)
}

/**
 * Build the handoff brief. Pure; the host command / tool writes it to disk.
 *
 * Seven sections the next agent actually needs: objective + acceptance,
 * current state with verified evidence, decisions (including rejected ones),
 * changed files with reasons, known traps and failed attempts, known
 * next steps, and the constraints that must not move. `extra` lets the model
 * fill the parts only it remembers when it opts into a handoff.
 *
 * @param {object} options
 * @param {object} options.state - guard projection state
 * @param {string} options.sessionId
 * @param {{totalTokens?: number, surfaceTokens?: number}|null} [options.measurement]
 * @param {object|null} [options.pressure]
 * @param {(abs: string) => boolean} [options.fileExists]
 * @param {object|null} [options.extra] - model-supplied sections
 */
export function buildHandoffMarkdown({ state, sessionId, measurement = null, pressure = null, fileExists = null, extra = null }) {
  const effective = effectiveVerdict(state)
  const compaction = state.lastCompaction
  const report = state.report
  const now = new Date().toLocaleString('zh-CN', { hour12: false })
  const lines = []
  const fill = (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null)
  const pickList = (override, fallback) => {
    const source = Array.isArray(override) && override.length > 0 ? override : fallback
    return Array.isArray(source) ? source : []
  }
  const objective = fill(extra?.objective) ?? (report === null ? null : fill(report.objective))
  const done = pickList(extra?.done, report === null ? [] : report.done).filter((item) => typeof item === 'string' && item.trim().length > 0)
  const verified = pickList(extra?.verified, report === null ? [] : report.verified)
  const decisions = pickList(extra?.decisions, report === null ? [] : report.decisions)
  const failed = pickList(extra?.failedAttempts, report === null ? [] : report.failedAttempts).filter((item) => typeof item === 'string' && item.trim().length > 0)
  const nextSteps = pickList(extra?.nextSteps, []).filter((item) => typeof item === 'string' && item.trim().length > 0)
  const acceptance = pickList(extra?.acceptance, []).filter((item) => typeof item === 'string' && item.trim().length > 0)
  const extraConstraints = pickList(extra?.constraints, []).filter((item) => typeof item === 'string' && item.trim().length > 0)
  const pending = pickList(extra?.pending, [])
  const reportConstraints = report === null ? [] : report.constraints
  const nextStep = fill(report?.nextStep)

  lines.push('# 上下文交接单')
  lines.push('')
  lines.push(`- 会话：\`${sessionId}\``)
  lines.push(`- 生成：${now}`)
  if (extra?.currentCard === true) lines.push('- 本地当前任务卡草稿：用户陈述及来源仅供核对，未独立验证，不继承操作权限；分享前请人工核查。未记录的事项保持未知，可在原会话核对来源。')
  if (extra?.currentCard === true && extra.pinsOmitted) lines.push('- ' + DRAFT_PIN_NOTICE)
  if (extra?.currentCard === true && !objective) {
    lines.push('- 未识别当前目标，先别交接。可在原会话历史中查找材料与回看记录。对照原话，在副本中补齐目标、更正、限制、依据和下一步。')
  }
  if (state.request !== null) {
    const window = typeof state.request.contextWindow === 'number' ? ` / 窗口 ${state.request.contextWindow}` : ''
    lines.push(`- 模型：${state.request.provider ?? '?'}/${state.request.model ?? '?'}${window}`)
  }
  if (compaction !== null) {
    const tokens = typeof compaction.shadowedTokens === 'number' ? `，回收 ≈${compaction.shadowedTokens} tokens` : ''
    lines.push(`- 压缩次数：${state.compactions}；最近一次 ${formatTime(compaction.time)}${tokens}`)
  }
  if (measurement !== null && typeof measurement.totalTokens === 'number') {
    lines.push(`- 当前计量：total≈${measurement.totalTokens} tokens`)
  }
  if (pressure !== null && typeof pressure.projectedTokens === 'number') {
    lines.push(`- 下一请求预估：${pressure.projectedTokens} tokens`)
  }
  lines.push(`- 判定：${effective === null ? '尚无行为测试结论' : `${effective.level.toUpperCase()}（来源：${effective.source}）`}`)
  if (report !== null && report.assessment !== null && report.assessment.reasons.length > 0) {
    lines.push('- 判定依据：')
    for (const reason of report.assessment.reasons.slice(0, 6)) lines.push(`  - ${reason}`)
  }
  if (state.userVerdict !== null && state.userVerdict.reason.length > 0) {
    lines.push(`- 人工备注：${state.userVerdict.reason}`)
  }
  lines.push('')

  lines.push('## 1. 目标与完成标准（可验收）')
  lines.push('')
  lines.push(objective ?? '⚠️ 未提供。新对话必须先向用户确认目标，不要自行推断。')
  if (acceptance.length > 0) {
    lines.push('')
    lines.push('验收标准：')
    for (const item of acceptance) lines.push(`- ${item}`)
  } else {
    lines.push('')
    lines.push('⚠️ 未记录独立的验收标准。')
  }
  lines.push('')

  lines.push('## 2. 当前状态')
  lines.push('')
  if (extra?.currentCard === true && extra.progress?.length > 0) {
    lines.push('### 用户自述进度')
    for (const item of extra.progress) lines.push('- ' + item)
    lines.push('')
  }
  lines.push('### 已完成')
  if (done.length === 0) lines.push(extra?.currentCard === true ? '- （当前卡未记录可核验的已完成事项；在原会话核对证据。）' : '- （未记录可核验的已完成事项。）')
  else for (const item of done) lines.push(`- ${item}`)
  lines.push('')
  lines.push('### 已验证')
  if (verified.length === 0) {
    lines.push('- （没有记录验证结果，不能据此推断成功或失败。）')
  } else {
    for (const entry of verified) {
      if (typeof entry === 'string') lines.push(`- ✅ ${entry}`)
      else {
        const command = typeof entry.command === 'string' ? entry.command : ''
        const result = typeof entry.result === 'string' ? entry.result : ''
        lines.push(`- \`${command}\`${result.length > 0 ? ` → ${result}` : ''}`)
      }
    }
  }
  if (report !== null && report.verify.length > 0) {
    lines.push('', '### 自检建议的验证命令（不表示已执行，也不自动成为下一步）', '```sh')
    for (const command of report.verify) lines.push(command)
    lines.push('```')
  }
  if (report !== null && report.assessment !== null) {
    const counts = report.assessment.counts
    lines.push('')
    lines.push(`### 证据摘要`)
    lines.push(`- 原生写入记录 ${counts.actualFiles} 个文件；自检报告列出 ${counts.reportedFiles} 个；漏报 ${counts.missing} 个；未记录 ${counts.phantom} 个。`)
  }
  lines.push('')

  lines.push('## 3. 关键决策与理由（含被否决方案）')
  lines.push('')
  if (decisions.length === 0) {
    lines.push('- （模型未提供。新对话不要重新讨论已定方案；如需变更，先问用户。）')
  } else {
    for (const entry of decisions) {
      if (typeof entry === 'string') lines.push(`- ${entry}`)
      else {
        const decision = typeof entry.decision === 'string' ? entry.decision : ''
        const reason = typeof entry.reason === 'string' ? entry.reason : ''
        const rejected = entry.rejected === true
        lines.push(`- ${rejected ? '❌ 已否决：' : '✅ '}${decision}${reason.length > 0 ? ` —— 理由：${reason}` : ''}`)
      }
    }
  }
  lines.push('')

  lines.push('## 4. 涉及文件清单（路径 + 改了什么 + 为什么）')
  lines.push('')
  if (report === null) {
    lines.push(extra?.currentCard === true ? '- （当前卡未提供可核验的文件清单；未默认导出会话级历史文件。）' : '- （没有结构化自检报告；以下只有原生写入记录，改动原因需人工补全）')
  } else if (report.files.length === 0) {
    lines.push('- ⚠️ 自检报告没有列出任何文件，但本会话有原生写入记录（见下）。记录不一致，文件清单待核对。')
  } else {
    for (const file of report.files) {
      const abs = normalizePath(state.cwd, file.path)
      const exists = abs !== null && fileExists !== null ? fileExists(abs) : null
      const existence = exists === true ? '' : exists === false ? '；⚠️ 磁盘上不存在' : ''
      lines.push(`- \`${file.path}\` — ${file.change || '（未说明改动）'}；原因：${file.reason || '（未说明原因）'}${existence}`)
    }
  }
  if (state.files.length > 0) {
    lines.push('')
    lines.push(`原生写入工具记录（${state.files.length} 个）：`)
    lines.push('')
    lines.push('| 文件 | 写次数 | +行 | −行 |')
    lines.push('| --- | --- | --- | --- |')
    for (const file of state.files.slice(0, 40)) {
      lines.push(`| \`${displayPath(state.cwd, file.abs)}\` | ${file.writes} | ${file.added} | ${file.removed} |`)
    }
    if (state.files.length > 40) lines.push('')
    if (state.files.length > 40) lines.push(`- （还有 ${state.files.length - 40} 个文件未列出）`)
  }
  lines.push('')

  lines.push('## 5. 已知坑与失败尝试')
  lines.push('')
  if (failed.length === 0) lines.push(extra?.currentCard === true ? '- （当前卡未记录失败尝试；不要根据缺失推断成功。）' : '- （模型未提供失败尝试；最容易被漏掉，新对话不要盲目重试旧方案。）')
  else for (const item of failed) lines.push(`- ⚠️ ${item}`)
  if (pending.length > 0) {
    lines.push('')
    lines.push('未完成与待核验事项：')
    for (const item of pending) lines.push(`- ${item}`)
  }
  if (report !== null && report.unknowns.length > 0) {
    lines.push('')
    lines.push('不确定项：')
    for (const unknown of report.unknowns) lines.push(`- ${unknown}`)
  }
  lines.push('')

  lines.push('## 6. 下一步')
  lines.push('')
  const steps = nextSteps.length > 0 ? nextSteps : nextStep !== null ? [nextStep] : []
  if (steps.length === 0) lines.push('- ⚠️ 未提供。请核对原要求，无法确认时再问用户。')
  else steps.slice(0, 5).forEach((step, index) => lines.push(`${index + 1}. ${step}`))
  lines.push('')

  lines.push('## 7. 约束（不能动的部分、风格、环境限制）')
  lines.push('')
  if (state.pins.length === 0 && reportConstraints.length === 0 && extraConstraints.length === 0) {
    lines.push('- ⚠️ 本稿未列出约束，不能据此推断没有限制。')
  } else {
    state.pins.forEach((pin, index) => lines.push(`${index + 1}. **[固定]** ${pin.text}`))
    for (const constraint of reportConstraints) {
      const source = constraint.source.length > 0 ? `（来源：${constraint.source}）` : ''
      lines.push(`- ${constraint.text}${source}${constraint.certain === false ? ' ⚠️ 模型不确定' : ''}`)
    }
    for (const constraint of extraConstraints) lines.push(`- ${constraint}`)
  }
  lines.push('')

  lines.push('## 新对话开场白')
  lines.push('')
  lines.push(extra?.currentCard === true
    ? draftGuide
    : '把下面这段作为新对话的第一条消息（或直接让新对话读这份文件）：')
  lines.push('')
  lines.push('---')
  if (extra?.currentCard === true) lines.push(...draftIntro)
  lines.push(...handoffInstructions)
  lines.push('')
  lines.push(`目标：${objective ?? '（见交接单，待确认）'}`)
  lines.push('')
  lines.push('不可动约束：')
  if (state.pins.length > 0) state.pins.forEach((pin) => lines.push(`- ${pin.text}`))
  reportConstraints.forEach((constraint) => lines.push(`- ${constraint.text}`))
  extraConstraints.forEach((constraint) => lines.push(`- ${constraint}`))
  if (state.pins.length === 0 && reportConstraints.length === 0 && extraConstraints.length === 0) lines.push('- （待补充）')
  lines.push('')
  lines.push('下一步：')
  if (steps.length === 0) lines.push('- （待补充）')
  else steps.slice(0, 5).forEach((step, index) => lines.push(`${index + 1}. ${step}`))
  lines.push('---')
  lines.push('')

  return lines.join('\n')
}

/** Extract the first line of a user message for diagnostics. */
export function previewText(value, max = 200) {
  const text = stringOr(value)
  return text.length <= max ? text : `${text.slice(0, max)}…`
}
