// Callbacks L3d (plan sensai-solutions/docs/plans/2026-12-11-rappels-l3-plan.md v0.5 §5): the panel's pure rules — the
// callback name (the server's own rule, `sensai-chatbot/src/utils/person-name.ts`, mirrored to check before sending; the
// server decides), who the call names, and what each attempt shows. No I/O here.
import { T } from './texts.js'

const MAX_CALLBACK_NAME = 30
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const CALLBACK_NAME_RE = /^\p{L}[\p{L}\p{M} '’-]*$/u
const tidy = (s) => s.normalize('NFC').trim().replace(/\s+/gu, ' ')
// what the gateway removes from a name before speaking it (`cleanCallbackName`, sensai-chatbot src/agent/callback-claim.ts):
// control and format characters (a ZWNJ, a soft hyphen, a zero-width space), line / paragraph separators, braces
const clean = (s) => s.replace(/[\p{C}\u2028\u2029{}]/gu, '').replace(/\s+/gu, ' ').trim()

/** null = not set (her first name is said), '' = the establishment, else the name; `ok: false` = refused. */
export function normalizeCallbackName(input) {
  if (input === null) return { ok: true, value: null }
  if (typeof input !== 'string' || CONTROL_RE.test(input)) return { ok: false }
  const value = tidy(input)
  if (value === '') return { ok: true, value: '' }
  return [...value].length <= MAX_CALLBACK_NAME && CALLBACK_NAME_RE.test(value) ? { ok: true, value } : { ok: false }
}

/** The name the callback says (`renderCallbackTexts` of the gateway): the callback name, or when it is not set the first
 *  name if it passes the same rule; null = the establishment is said. */
export function spokenName({ callbackName, firstName }) {
  if (callbackName !== null) return clean(callbackName) || null
  const first = firstName === null ? null : normalizeCallbackName(clean(firstName))
  return first?.ok && first.value ? clean(first.value) || null : null
}

/** The thread's attempt the panel shows: the first one (the server lists open attempts first, then the newest). */
export const attemptOf = (attempts, threadId) => (threadId === null ? null : attempts.find((a) => a.threadId === threadId) ?? null)

/** Open = the request has a callback in progress (an ended call still has its result to write): no second one. */
export const isOpen = (a) => a.state === 'queued' || a.state === 'dialing' || a.state === 'in_call' || a.state === 'ended'

/** L3e — her queue of this agent: her live call (at most one) and her queued callbacks in the queue's order (position,
 *  then as listed). */
export function myQueue(attempts) {
  const mine = attempts.filter((a) => a.mine)
  const live = mine.find((a) => a.state === 'dialing' || a.state === 'in_call') ?? null
  const queued = mine.filter((a) => a.state === 'queued')
    .map((a, i) => ({ a, i })).sort((x, y) => (x.a.position ?? Infinity) - (y.a.position ?? Infinity) || x.i - y.i).map((x) => x.a)
  return { live, queued, ready: queued.filter((a) => !a.launched).length }
}

/** What an item says of its attempt; null = nothing (withdrawn by a receptionist). */
export function attemptLine(a, now = Date.now()) {
  if (a.state === 'queued') return a.mine ? T.cbQueued : T.cbQueuedColleague
  if (a.state === 'dialing' || a.state === 'in_call') return T.cbInCall
  // a call that ended says its outcome; an unknown one is « Inconnue », as in the register (never « non passé »)
  if ((a.state === 'ended' || a.state === 'closed') && a.endedAt !== null) {
    const issue = a.outcome === 'no_answer' && a.closeReason === 'voicemail' ? T.cbIssues.voicemail
      : a.outcome === 'reached' && a.closeReason === 'wants_human' ? T.cbIssues.wantsHuman : T.cbIssues[a.outcome] ?? T.cbIssues.unknown
    return T.cbDone(T.when(a.endedAt, now), issue)
  }
  if (a.state === 'cancelled' && a.closeReason === 'withdrawn') return null
  return T.cbNotPlaced
}
