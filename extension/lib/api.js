// The Sens Ai calls of the panel. Bearer token only (no cookie), `credentials: 'omit'`, redirects refused. Every answer is
// reduced to a closed kind; a server text is kept only where the runtime wrote it for a person (resolve).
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

export const conversationUrl = (conversationId) => `${APP}/inbox?c=${encodeURIComponent(conversationId)}`
/** The conversation of a request key `<conversation_id>/<episode>`. */
export const conversationOfKey = (requestKey) => String(requestKey).split('/')[0]
