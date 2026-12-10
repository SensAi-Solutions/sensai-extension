// The four Sens Ai calls of the panel. Bearer token only (no cookie), `credentials: 'omit'`, redirects refused. Every
// answer is reduced to a closed kind; a server text is kept only where the runtime wrote it for a person (resolve).
export const API = 'https://api.sens-ai.work'
export const APP = 'https://app.sens-ai.biz'

const ID = /^[A-Za-z0-9_-]{1,64}$/

async function call(f, path, { method = 'GET', token, body } = {}) {
  const headers = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await f(`${API}${path}`, {
    method, headers, credentials: 'omit', redirect: 'error', ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  let data = null
  try { data = await res.json() } catch { data = null }
  return { status: res.status, data }
}

const guard = async (run) => {
  try { return await run() } catch { return { kind: 'network' } }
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
  if (data?.state === 'ok' && ID.test(String(data.botId)) && ID.test(String(data.conversationId))) {
    return { kind: 'ok', botId: data.botId, conversationId: data.conversationId }
  }
  return { kind: 'error' }
})

/** The thread of a conversation, read when its row is shown and again at the resolve click (the inbox's own locator, scope
 *  re-checked server-side). */
export const threadOf = (f, token, conversationId) => guard(async () => {
  if (!ID.test(conversationId)) return { kind: 'gone' }
  const { status, data } = await call(f, `/api/inbox?conversation_id=${encodeURIComponent(conversationId)}`, { token })
  if (status === 401) return { kind: 'expired' }
  if (status === 429) return { kind: 'rate' }
  if (status === 400 || status === 403 || status === 404) return { kind: 'gone' }
  if (status !== 200 || data?.conversation_id !== conversationId || !Array.isArray(data?.data)) return { kind: 'error' }
  if (data.data.length === 0) return { kind: 'gone' }
  const item = data.data[0]
  if (data.data.length !== 1 || !ID.test(String(item?.threadId)) || !ID.test(String(item?.botId))) return { kind: 'error' }
  return {
    kind: 'ok',
    item: {
      threadId: item.threadId, botId: item.botId, status: String(item.status ?? ''),
      displayName: typeof item.displayName === 'string' ? item.displayName : null,
      strongIdentifier: typeof item.strongIdentifier === 'string' ? item.strongIdentifier : null,
    },
  }
})

export const resolveThread = (f, token, botId, threadId) => guard(async () => {
  if (!ID.test(botId) || !ID.test(threadId)) return { kind: 'error' }
  const { status, data } = await call(f, `/api/bots/${botId}/contact-threads/${threadId}/resolve`, { method: 'POST', token })
  if (status === 200) return { kind: 'ok' }
  if (status === 401) return { kind: 'expired' }
  if (status === 402 || status === 403 || status === 404 || status === 409) {
    const text = typeof data?.error === 'string' && data.error.length <= 200 ? data.error : null
    return { kind: 'refused', message: text }
  }
  return { kind: 'error' }
})

export const conversationUrl = (conversationId) => `${APP}/inbox?c=${encodeURIComponent(conversationId)}`
