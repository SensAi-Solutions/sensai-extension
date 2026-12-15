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

/** The outcome an ended call says (the register's words): a voicemail and « souhaite vous parler » have their own. */
const issueOf = (outcome, closeReason) => (outcome === 'no_answer' && closeReason === 'voicemail' ? T.cbIssues.voicemail
  : outcome === 'reached' && closeReason === 'wants_human' ? T.cbIssues.wantsHuman : T.cbIssues[outcome] ?? T.cbIssues.unknown)

/** 0.4.1 — one of her calls ended today: « Raccroché à HH:MM — issue »; an unknown outcome says « Fin inconnue » (its time is
 *  the 20-minute net, not a hang-up — design 2026-12-14 §2.3, F10). */
export function historyLine(h, now = Date.now()) {
  if (h.outcome === null) return T.endUnknown
  return T.hungUp(T.when(h.endedAt, now), issueOf(h.outcome, h.closeReason).toLowerCase())
}

/** What an item says of its attempt; null = nothing (withdrawn by a receptionist). */
export function attemptLine(a, now = Date.now()) {
  if (a.state === 'queued') return a.mine ? T.cbQueued : T.cbQueuedColleague
  if (a.state === 'dialing' || a.state === 'in_call') return T.cbInCall
  // a call that ended says its outcome; an unknown one is « Inconnue », as in the register (never « non passé »)
  if ((a.state === 'ended' || a.state === 'closed') && a.endedAt !== null) {
    return T.cbDone(T.when(a.endedAt, now), issueOf(a.outcome, a.closeReason))
  }
  if (a.state === 'cancelled' && a.closeReason === 'withdrawn') return null
  return T.cbNotPlaced
}

// --- 0.5.0: the mission at « Ajouter à ma file » (design 2026-12-14 rappels-mission v0.4 §1, §4) -----------------------

/** The server's goals (`contracts/callback-mission.ts`): what the decoders and « Ma file » know. `other` is retired (0.5.1): the
 *  server refuses it at the add, a row written before is still read. */
export const GOALS = ['complete', 'answer', 'confirm', 'follow_up', 'other']
/** The form's goals, in its order; `complete` is the default (0.5.1, design 2026-12-15 rappels-message-lu v0.3 §2.1: « Autre »
 *  is gone). */
export const FORM_GOALS = ['complete', 'answer', 'confirm', 'follow_up']
/** The message's bound, in code points as the server counts them (`MISSION_NOTE_MAX`). */
export const NOTE_MAX = 300
const NOTE_REQUIRED = new Set(['answer', 'confirm', 'follow_up'])

/** 0.5.1: « Répondre », « Confirmer » and « Prendre des nouvelles » carry her message to the client, read word for word by
 *  the platform: it is required (`NOTE_REQUIRED_GOALS`); « Compléter » takes none. */
export const noteRequired = (goal) => NOTE_REQUIRED.has(goal)

/** What « Ajouter » sends: `mission` undefined = « Compléter » — no `mission` key at all, whatever the field holds (it is
 *  hidden; no message on this goal); else `{goal, note}`, the note trimmed and never empty. A tab (a cell pasted from a sheet)
 *  becomes a space: the server refuses control characters (it folds line breaks itself). `ok: false` = a required message is
 *  missing, out of bounds, or a goal the form does not offer. */
export function missionOf(goal, text) {
  if (!FORM_GOALS.includes(goal)) return { ok: false }
  if (goal === 'complete') return { ok: true, mission: undefined }
  const note = typeof text === 'string' ? text.replace(/[\t\v\f]/g, ' ').trim() : ''
  if ([...note].length > NOTE_MAX || note === '') return { ok: false }
  return { ok: true, mission: { goal, note } }
}

/** A callback's goal as « Ma file » says it: none (an older server, or the default) is « Compléter la demande ». */
export const goalLabel = (goal) => T.goals[GOALS.includes(goal) ? goal : 'complete']

/** One of her ended calls whose report the register refused (`sync_state` failed): said under it; else null. */
export const reportLine = (h) => (h.reportFailed === true ? T.reportFailed : null)
