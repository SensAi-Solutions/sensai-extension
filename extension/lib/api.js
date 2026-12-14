// The Sens Ai calls of the panel. Bearer token only (no cookie), `credentials: 'omit'`, redirects refused. Every answer is
// reduced to a closed kind; a server text is kept only where the runtime wrote it for a person (resolve).
import { GOALS } from './callbacks.js'

export const API = 'https://api.sens-ai.work'
export const APP = 'https://app.sens-ai.biz'
/** Every request, body included, ends within this delay (plan 2026-12-10 « À traiter » §8 n° 3). */
export const TIMEOUT_MS = 10000

const ID = /^[A-Za-z0-9_-]{1,64}$/
const isId = (v) => typeof v === 'string' && ID.test(v) // never String(v): a missing id would pass as « undefined »
const REQUEST_KEY = /^[A-Za-z0-9_-]{1,64}\/\d{1,10}$/ // `<conversation_id>/<episode>`

async function call(f, path, { method = 'GET', token, body } = {}) {
  const headers = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  // the same deadline cuts a fetch or a body that ignores the signal: a stalled request never holds the panel
  const cut = new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }) })
  cut.catch(() => {})
  const res = await Promise.race([f(`${API}${path}`, {
    method, headers, credentials: 'omit', redirect: 'error', signal, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), cut])
  let data = null
  try { data = await Promise.race([res.json(), cut]) } catch { data = null }
  return { status: res.status, data }
}

const guard = async (run) => {
  try { return await run() } catch { return { kind: 'network' } }
}

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null)
const str = (v) => (typeof v === 'string' ? v : null)
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)

/** What the panel keeps of an inbox thread (the locator's item, a list item). A missing or malformed value is null, never
 *  undefined: the final click compares defined values only (plan §7 n° 1). */
function threadFields(x) {
  if (!x || !isId(x.threadId) || !isId(x.botId)) return null
  return {
    threadId: x.threadId, botId: x.botId, status: String(x.status ?? ''),
    displayName: typeof x.displayName === 'string' ? x.displayName : null,
    strongIdentifier: typeof x.strongIdentifier === 'string' ? x.strongIdentifier : null,
    assignedToUserId: typeof x.assignedToUserId === 'string' ? x.assignedToUserId : null,
    isMine: x.isMine === true,
    canReassign: x.canReassign === true,
    threadLastMsgAt: Number.isFinite(x.threadLastMsgAt) ? x.threadLastMsgAt : null,
    messagesCount: count(x.messagesCount),
    requestKey: typeof x.requestKey === 'string' && REQUEST_KEY.test(x.requestKey) ? x.requestKey : null,
    unhandledCount: count(x.unhandledCount),
  }
}

export const login = (f, email, password) => guard(async () => {
  const { status, data } = await call(f, '/auth/login', { method: 'POST', body: { email, password } })
  if (status === 200 && typeof data?.token === 'string' && data.token.length > 0) return { kind: 'ok', token: data.token }
  if (status === 401 || status === 400) return { kind: 'credentials' }
  if (status === 429) return { kind: 'rate' }
  return { kind: 'error' }
})

export const lookup = (f, token, q) => guard(async () => {
  const { status, data } = await call(f, '/api/registre/lookup', { method: 'POST', token, body: q })
  if (status === 401) return { kind: 'expired' }
  if (status === 403) return { kind: 'forbidden' }
  // a 404 / 409 counts only with its closed code: an unmatched route's 404 must never be remembered as « not a register »
  if (status === 404 && data?.code === 'not_a_register') return { kind: 'not_a_register' }
  if (status === 409 && data?.code === 'register_unreachable') return { kind: 'unreachable' }
  if (status === 429) return { kind: 'rate' }
  if (status !== 200) return { kind: 'error' }
  if (data?.state === 'not_a_request') return { kind: 'not_a_request' }
  if (data?.state === 'ok' && isId(data.botId) && isId(data.conversationId)) {
    return { kind: 'ok', botId: data.botId, conversationId: data.conversationId }
  }
  return { kind: 'error' }
})

/** The agent that fills this register (spreadsheet + tab): the binding and team checks of the lookup, no Google read. */
export const registerBot = (f, token, { spreadsheetId, gid }) => guard(async () => {
  const { status, data } = await call(f, '/api/registre/register', { method: 'POST', token, body: { spreadsheetId, gid } })
  if (status === 401) return { kind: 'expired' }
  if (status === 403) return { kind: 'forbidden' }
  if (status === 404 && data?.code === 'not_a_register') return { kind: 'not_a_register' }
  if (status === 429) return { kind: 'rate' }
  if (status === 200 && isId(data?.botId)) return { kind: 'ok', botId: data.botId }
  return { kind: 'error' }
})

/** One page of the agent's « À traiter » list. An answer without the mode's echo (an older runtime answers the whole inbox)
 *  or with one item that has no request to handle is refused whole (plan §7 n° 1). */
export const toHandle = (f, token, botId, page) => guard(async () => {
  if (!isId(botId) || !Number.isSafeInteger(page) || page < 1) return { kind: 'error' }
  const { status, data } = await call(f, `/api/bots/${botId}/inbox?to_handle=1&page=${page}`, { token })
  if (status === 401) return { kind: 'expired' }
  if (status === 403) return { kind: 'forbidden' }
  if (status === 429) return { kind: 'rate' }
  if (status !== 200 || data?.to_handle !== true || !Array.isArray(data.data)) return { kind: 'error' }
  const items = []
  for (const x of data.data) {
    const t = threadFields(x)
    if (!t || t.requestKey === null || !(t.unhandledCount >= 1)) return { kind: 'error' }
    items.push({
      ...t,
      channelsUsed: Array.isArray(x.channelsUsed) ? x.channelsUsed.filter((c) => typeof c === 'string').slice(0, 8) : [],
      assignedToName: text(x.assignedToName, 80),
      // both cut by the runtime at 240 code points (up to 480 UTF-16 units with emoji): kept whole, shown as text only
      lastUserMessageExcerpt: str(x.lastUserMessageExcerpt),
      requestAt: Number.isFinite(x.requestAt) ? x.requestAt : null,
      requestSummary: str(x.requestSummary),
      lastUserAt: Number.isFinite(x.lastUserAt) ? x.lastUserAt : null,
      // callbacks L3d: the request carries a number the platform may call (the runtime's one rule, never re-decided here)
      callbackNumber: x.callbackNumber === true,
    })
  }
  return { kind: 'ok', items, hasNext: data.has_next === true }
})

/** The thread of a conversation (the inbox's own locator, scope re-checked server-side): read at a row's selection (its
 *  state), when a detail's confirmation opens and at every final « Résoudre » click. */
export const threadOf = (f, token, conversationId) => guard(async () => {
  if (!isId(conversationId)) return { kind: 'gone' }
  const { status, data } = await call(f, `/api/inbox?conversation_id=${encodeURIComponent(conversationId)}`, { token })
  if (status === 401) return { kind: 'expired' }
  if (status === 429) return { kind: 'rate' }
  if (status === 400 || status === 403 || status === 404) return { kind: 'gone' }
  if (status !== 200 || data?.conversation_id !== conversationId || !Array.isArray(data?.data)) return { kind: 'error' }
  if (data.data.length === 0) return { kind: 'gone' }
  const item = data.data.length === 1 ? threadFields(data.data[0]) : null
  if (!item) return { kind: 'error' }
  return { kind: 'ok', item }
})

export const resolveThread = (f, token, botId, threadId) => guard(async () => {
  if (!isId(botId) || !isId(threadId)) return { kind: 'error' }
  const { status, data } = await call(f, `/api/bots/${botId}/contact-threads/${threadId}/resolve`, { method: 'POST', token })
  if (status === 200) return { kind: 'ok' }
  if (status === 401) return { kind: 'expired' }
  if (status === 402 || status === 403 || status === 404 || status === 409) {
    const msg = typeof data?.error === 'string' && data.error.length <= 200 ? data.error : null
    return { kind: 'refused', message: msg }
  }
  return { kind: 'error' }
})

// --- callbacks L3d (plan 2026-12-11 §5): the receptionist's callback name, her agent's callbacks, her queue ------------

/** A server sentence written for a person (the gateway rebuilds every one of them), kept only when short. */
const sentence = (data) => (typeof data?.error === 'string' && data.error.length <= 200 ? data.error : null)

/** The signed-in member's callback name (lot N): null = not set (her first name is said), '' = the establishment, else
 *  the name; her first name for the « au nom de » line. */
export const me = (f, token) => guard(async () => {
  const { status, data } = await call(f, '/api/me', { token })
  if (status === 401) return { kind: 'expired' }
  const u = data?.user
  if (status !== 200 || !u || typeof u !== 'object') return { kind: 'error' }
  return { kind: 'ok', firstName: str(u.firstName), callbackName: str(u.callbackName) }
})

/** `PUT /api/me {callbackName}` — the server applies its own rule; a 400 brings its sentence back. */
export const setCallbackName = (f, token, value) => guard(async () => {
  const { status, data } = await call(f, '/api/me', { method: 'PUT', token, body: { callbackName: value } })
  if (status === 200) return { kind: 'ok' }
  if (status === 401) return { kind: 'expired' }
  if (status === 400) return { kind: 'invalid', message: sentence(data) }
  return { kind: 'error' }
})

const ATTEMPT_STATES = new Set(['queued', 'dialing', 'in_call', 'ended', 'closed', 'cancelled', 'expired'])
const OUTCOMES = new Set(['reached', 'no_answer', 'not_confirmed', 'failed'])
const OFF_REASONS = new Set(['switch_off', 'no_line'])
// 0.4.1 (design 2026-12-14 « rappels : traces » §2.3): the server's estimate of her next call and her calls ended today. Both are
// read field by field and TOLERANT — a malformed one is dropped, never the whole answer (no button depends on them).
const NEXT_REASONS = new Set(['next_tick', 'pause', 'window', 'own_call', 'lines_busy', 'tenant_day', 'number_day', 'unavailable'])
const MAX_LABEL = 200
const MAX_HISTORY = 50

/** `{reason, at, label}` (`at` = unix seconds or null), or null: absent (an older server), nothing launched, or malformed. */
function nextDialOf(v) {
  if (!v || typeof v !== 'object' || !NEXT_REASONS.has(v.reason) || typeof v.label !== 'string' || !v.label || v.label.length > MAX_LABEL) return null
  return { reason: v.reason, at: Number.isSafeInteger(v.at) ? v.at : null, label: v.label }
}

/** 0.5.0 (design 2026-12-14 rappels-mission §4, Codex plan r2 #4): the goal she set — only a known one, else null (=
 *  « complete »: an older server sends none) — and whether the register refused the report (true only). Tolerant, as nextDial. */
const missionFields = (x) => ({ goal: GOALS.includes(x.goal) ? x.goal : null, reportFailed: x.reportFailed === true })

/** Her calls ended today, as listed (newest first); an entry that does not read is skipped. An unknown outcome is null. */
function historyOf(v) {
  if (!Array.isArray(v)) return []
  const out = []
  for (const h of v.slice(0, MAX_HISTORY)) {
    if (!h || !isId(h.attemptId) || typeof h.requestKey !== 'string' || !REQUEST_KEY.test(h.requestKey) || !Number.isFinite(h.endedAt)) continue
    out.push({ attemptId: h.attemptId, requestKey: h.requestKey, endedAt: h.endedAt, outcome: OUTCOMES.has(h.outcome) ? h.outcome : null,
      closeReason: typeof h.closeReason === 'string' ? h.closeReason.slice(0, 32) : null, ...missionFields(h) })
  }
  return out
}

/** The agent's callbacks of the last 24 h (open ones first) and whether its button is on. One malformed attempt refuses
 *  the whole answer, as the list does (a hidden queued callback would show a button the server then refuses). */
export const callbacks = (f, token, botId) => guard(async () => {
  if (!isId(botId)) return { kind: 'error' }
  const { status, data } = await call(f, `/api/callbacks?botId=${encodeURIComponent(botId)}`, { token })
  if (status === 401) return { kind: 'expired' }
  if (status === 403) return { kind: 'forbidden' }
  if (status === 429) return { kind: 'rate' }
  if (status !== 200 || typeof data?.available !== 'boolean' || !Array.isArray(data.attempts)) return { kind: 'error' }
  const attempts = []
  for (const a of data.attempts) {
    if (!a || !isId(a.attemptId) || !ATTEMPT_STATES.has(a.state)) return { kind: 'error' }
    attempts.push({
      attemptId: a.attemptId, threadId: isId(a.threadId) ? a.threadId : null, state: a.state,
      outcome: OUTCOMES.has(a.outcome) ? a.outcome : null, endedAt: Number.isFinite(a.endedAt) ? a.endedAt : null,
      mine: a.mine === true, closeReason: typeof a.closeReason === 'string' ? a.closeReason.slice(0, 32) : null,
      // L3e: an older server sends neither — every row was launched at once there
      launched: a.launched !== false, position: Number.isSafeInteger(a.position) ? a.position : null,
      ...missionFields(a),
    })
  }
  const reason = data.available ? null : OFF_REASONS.has(data.reason) ? data.reason : 'other'
  return { kind: 'ok', available: data.available, reason, attempts, running: data.running === true,
    nextDial: nextDialOf(data.nextDial), history: historyOf(data.history) }
})

/** « Ajouter à ma file » (L3e: `prepare` — launched only while her queue runs). 0.5.0: `mission` `{goal, note?}` (lib/callbacks.js
 *  `missionOf`); undefined = the default, sent with NO `mission` key (the server refuses `mission: null`). A refusal wrote
 *  nothing; any other failure may have (unknown). `invalid_mission` = her goal or instruction refused (its text is never shown
 *  back). */
export const enqueueCallback = (f, token, botId, requestKey, mission) => guard(async () => {
  if (!isId(botId) || typeof requestKey !== 'string' || !REQUEST_KEY.test(requestKey)) return { kind: 'error' }
  if (mission !== undefined && !(mission && GOALS.includes(mission.goal))) return { kind: 'error' }
  const body = { botId, requestKey, prepare: true }
  // rebuilt: only the goal and a non-empty instruction leave the panel
  if (mission) body.mission = typeof mission.note === 'string' && mission.note ? { goal: mission.goal, note: mission.note } : { goal: mission.goal }
  const { status, data } = await call(f, '/api/callbacks', { method: 'POST', token, body })
  if (status === 201 && isId(data?.attemptId)) return { kind: 'ok', attemptId: data.attemptId }
  if (status === 401) return { kind: 'expired' }
  if (status === 429) return { kind: 'rate' }
  if (status === 400 && data?.reason === 'invalid_mission') return { kind: 'invalid_mission' }
  if ([400, 402, 403, 404, 409, 422].includes(status)) return { kind: 'refused', message: sentence(data) }
  return { kind: 'error' }
})

/** « Retirer »: her own callback, while it is still in line (404 = already gone or dialled). */
export const cancelCallback = (f, token, attemptId) => guard(async () => {
  if (!isId(attemptId)) return { kind: 'error' }
  const { status } = await call(f, `/api/callbacks/${attemptId}`, { method: 'DELETE', token })
  if (status === 204) return { kind: 'ok' }
  if (status === 401) return { kind: 'expired' }
  if (status === 404) return { kind: 'gone' }
  if (status === 429) return { kind: 'rate' }
  return { kind: 'error' }
})

const QUEUE_OPS = new Set(['launch', 'suspend', 'clear'])

/** L3e « Lancer » / « Suspendre » / « Vider la file » on her queue of the agent: `{changed}`. A refusal wrote nothing; any
 *  other failure may have (unknown). */
export const queueCommand = (f, token, op, botId) => guard(async () => {
  if (!QUEUE_OPS.has(op) || !isId(botId)) return { kind: 'error' }
  const { status, data } = await call(f, `/api/callbacks/${op}`, { method: 'POST', token, body: { botId } })
  if (status === 200 && Number.isSafeInteger(data?.changed)) return { kind: 'ok', changed: data.changed }
  if (status === 401) return { kind: 'expired' }
  if (status === 429) return { kind: 'rate' }
  // a 404 without the relay's code is a gateway without the route (« Not found »): never shown (review r1 #8)
  if (status === 404) return { kind: 'refused', message: typeof data?.code === 'string' ? sentence(data) : null }
  if ([400, 402, 403, 409].includes(status)) return { kind: 'refused', message: sentence(data) }
  return { kind: 'error' }
})

/** L3e « ↑ / ↓ »: `{moved}` (false = at an end, or the queue changed); 404 = no longer her queued row. */
export const moveCallback = (f, token, attemptId, direction) => guard(async () => {
  if (!isId(attemptId) || (direction !== 'up' && direction !== 'down')) return { kind: 'error' }
  const { status, data } = await call(f, `/api/callbacks/${attemptId}/move`, { method: 'POST', token, body: { direction } })
  if (status === 200 && typeof data?.moved === 'boolean') return { kind: 'ok', moved: data.moved }
  if (status === 401) return { kind: 'expired' }
  if (status === 404) return { kind: 'gone' }
  if (status === 429) return { kind: 'rate' }
  if ([400, 402, 403, 409].includes(status)) return { kind: 'refused', message: sentence(data) } // review r1 #8
  return { kind: 'error' }
})

export const conversationUrl = (conversationId) => `${APP}/inbox?c=${encodeURIComponent(conversationId)}`
/** The conversation of a request key `<conversation_id>/<episode>`. */
export const conversationOfKey = (requestKey) => String(requestKey).split('/')[0]
