import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { login, lookup, threadOf, resolveThread, registerBot, toHandle, conversationUrl, conversationOfKey, API, TIMEOUT_MS } from '../extension/lib/api.js'

// Sens Ai's API is simulated here (the panel is a client); every request is recorded.
function server(...answers) {
  const calls = []
  const f = async (url, init) => {
    calls.push({ url, init })
    const [status, body] = answers.shift() ?? [500, {}]
    if (status === 'throw') throw new TypeError('Failed to fetch')
    return new Response(body === undefined ? '' : JSON.stringify(body), { status })
  }
  return { f, calls }
}

describe('login', () => {
  it('POST /auth/login without cookies, redirects refused; the token comes back', async () => {
    const s = server([200, { token: 'jwt', tenant: {} }])
    expect(await login(s.f, 'a@b.fr', 'pw')).toEqual({ kind: 'ok', token: 'jwt' })
    expect(s.calls[0].url).toBe(`${API}/auth/login`)
    expect(s.calls[0].init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(JSON.parse(s.calls[0].init.body)).toEqual({ email: 'a@b.fr', password: 'pw' })
  })
  it('401 credentials, 429 rate, a network failure is network', async () => {
    expect(await login(server([401, {}]).f, 'a', 'b')).toEqual({ kind: 'credentials' })
    expect(await login(server([429, {}]).f, 'a', 'b')).toEqual({ kind: 'rate' })
    expect(await login(server(['throw']).f, 'a', 'b')).toEqual({ kind: 'network' })
    expect(await login(server([200, {}]).f, 'a', 'b')).toEqual({ kind: 'error' })
  })
})

describe('lookup', () => {
  const q = { spreadsheetId: 'S'.repeat(20), gid: 7, row: 9 }
  it('sends the Bearer token and the selection; maps every answer to a closed kind', async () => {
    const s = server([200, { state: 'ok', botId: 'bot-1', conversationId: 'c_1' }])
    expect(await lookup(s.f, 'jwt', q)).toEqual({ kind: 'ok', botId: 'bot-1', conversationId: 'c_1' })
    expect(s.calls[0].init.headers.authorization).toBe('Bearer jwt')
    expect(JSON.parse(s.calls[0].init.body)).toEqual(q)
    const cases = [[[200, { state: 'not_a_request' }], 'not_a_request'], [[401, {}], 'expired'],
      [[404, { code: 'not_a_register' }], 'not_a_register'], [[404, { error: 'Not Found' }], 'error'],
      [[409, { code: 'register_unreachable' }], 'unreachable'], [[409, {}], 'error'],
      [[429, {}], 'rate'], [[503, {}], 'error'], [[403, {}], 'forbidden'], [[200, { state: 'ok', botId: '../x', conversationId: 'c' }], 'error'],
      [[200, { state: 'ok', conversationId: 'c' }], 'error']] // a missing id never passes as « undefined »
    for (const [answer, kind] of cases) expect((await lookup(server(answer).f, 'jwt', q)).kind).toBe(kind)
  })
})

describe('threadOf', () => {
  const item = { threadId: 't-1', botId: 'bot-1', status: 'escalated', displayName: 'Jean Dupont', strongIdentifier: '+33612345678', extra: 'x',
    assignedToUserId: 'u-1', isMine: true, canReassign: false, threadLastMsgAt: 1765400000, messagesCount: 4, requestKey: 'c-1/2', unhandledCount: 1 }
  const kept = { threadId: 't-1', botId: 'bot-1', status: 'escalated', displayName: 'Jean Dupont', strongIdentifier: '+33612345678',
    assignedToUserId: 'u-1', isMine: true, canReassign: false, threadLastMsgAt: 1765400000, messagesCount: 4, requestKey: 'c-1/2', unhandledCount: 1 }
  it('reads the inbox locator and trusts it only when it echoes the conversation', async () => {
    const s = server([200, { data: [item], conversation_id: 'c-1' }])
    expect(await threadOf(s.f, 'jwt', 'c-1')).toEqual({ kind: 'ok', item: kept })
    expect(s.calls[0].url).toBe(`${API}/api/inbox?conversation_id=c-1`)
    expect((await threadOf(server([200, { data: [item], conversation_id: 'other' }]).f, 'jwt', 'c-1')).kind).toBe('error')
    expect((await threadOf(server([200, { data: [], conversation_id: 'c-1' }]).f, 'jwt', 'c-1')).kind).toBe('gone')
    expect((await threadOf(server([403, {}]).f, 'jwt', 'c-1')).kind).toBe('gone')
    expect((await threadOf(server([429, {}]).f, 'jwt', 'c-1')).kind).toBe('rate')
    expect((await threadOf(server([401, {}]).f, 'jwt', 'c-1')).kind).toBe('expired')
    expect((await threadOf(server().f, 'jwt', 'c/1')).kind).toBe('gone')
  })

  it('keeps what the final click compares; nothing left to handle is null / 0; a malformed or missing value is null, never undefined', async () => {
    const handled = await threadOf(server([200, { data: [{ ...item, requestKey: null, unhandledCount: 0 }], conversation_id: 'c-1' }]).f, 'jwt', 'c-1')
    expect(handled.item).toMatchObject({ requestKey: null, unhandledCount: 0 })
    // an older runtime: no requestKey / unhandledCount at all (plan §7 n° 1, H1)
    const { requestKey, unhandledCount, threadLastMsgAt, messagesCount, assignedToUserId, ...old } = item
    const r = await threadOf(server([200, { data: [old], conversation_id: 'c-1' }]).f, 'jwt', 'c-1')
    expect(r.item).toMatchObject({ requestKey: null, unhandledCount: null, threadLastMsgAt: null, messagesCount: null, assignedToUserId: null })
    const bad = await threadOf(server([200, { data: [{ ...item, requestKey: 'c-1/2; drop', unhandledCount: 1.5, messagesCount: -1 }], conversation_id: 'c-1' }]).f, 'jwt', 'c-1')
    expect(bad.item).toMatchObject({ requestKey: null, unhandledCount: null, messagesCount: null })
  })
})

describe('registerBot — which agent fills this register (contract A, no Google read)', () => {
  const q = { spreadsheetId: 'S'.repeat(20), gid: 7 }
  it('POSTs the spreadsheet and its tab with the Bearer token; the agent comes back', async () => {
    const s = server([200, { botId: 'bot-1' }])
    expect(await registerBot(s.f, 'jwt', q)).toEqual({ kind: 'ok', botId: 'bot-1' })
    expect(s.calls[0].url).toBe(`${API}/api/registre/register`)
    expect(s.calls[0].init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(s.calls[0].init.headers.authorization).toBe('Bearer jwt')
    expect(JSON.parse(s.calls[0].init.body)).toEqual(q)
  })
  it('maps every answer to a closed kind', async () => {
    const cases = [[[404, { code: 'not_a_register' }], 'not_a_register'], [[404, { error: 'Not Found' }], 'error'], [[401, {}], 'expired'],
      [[403, {}], 'forbidden'], [[429, { code: 'rate_limited' }], 'rate'], [[503, { code: 'unavailable' }], 'error'],
      [[400, { code: 'invalid_request' }], 'error'], [[200, { botId: '../x' }], 'error'], [[200, {}], 'error'], [['throw'], 'network']]
    for (const [answer, kind] of cases) expect((await registerBot(server(answer).f, 'jwt', q)).kind).toBe(kind)
  })
})

describe('toHandle — one page of the « À traiter » list (contract B)', () => {
  const raw = (o = {}) => ({ threadId: 't-1', botId: 'bot-1', status: 'resolved', displayName: 'Mme Durand', strongIdentifier: '+33612345634',
    channelsUsed: ['whatsapp'], assignedToUserId: null, assignedToName: null, isMine: false, canReassign: true, threadLastMsgAt: 1765400000,
    messagesCount: 4, lastUserMessageExcerpt: 'merci', requestAt: 1765399000, requestKey: 'conv-1/2', requestSummary: 'Souhaite réserver',
    unhandledCount: 1, lastUserAt: 1765400000, subject: 'x', hasNotes: true, ...o })
  const page = (items, o = {}) => ({ to_handle: true, data: items, page: 1, page_size: 50, has_next: false, ...o })

  it('GETs the page of the agent with to_handle=1 and keeps only the fields the panel uses', async () => {
    const s = server([200, page([raw()], { page: 2, has_next: true })])
    const r = await toHandle(s.f, 'jwt', 'bot-1', 2)
    expect(s.calls[0].url).toBe(`${API}/api/bots/bot-1/inbox?to_handle=1&page=2`)
    expect(s.calls[0].init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' })
    expect(r.kind).toBe('ok')
    expect(r.hasNext).toBe(true)
    expect(r.items).toEqual([{ threadId: 't-1', botId: 'bot-1', status: 'resolved', displayName: 'Mme Durand', strongIdentifier: '+33612345634',
      assignedToUserId: null, isMine: false, canReassign: true, threadLastMsgAt: 1765400000, messagesCount: 4, requestKey: 'conv-1/2',
      unhandledCount: 1, channelsUsed: ['whatsapp'], assignedToName: null, lastUserMessageExcerpt: 'merci', requestAt: 1765399000,
      requestSummary: 'Souhaite réserver', lastUserAt: 1765400000 }])
  })

  it('refuses an answer without the to_handle echo: an older runtime ignores the mode and answers the whole inbox (H1)', async () => {
    const { to_handle, ...old } = page([raw()])
    expect((await toHandle(server([200, old]).f, 'jwt', 'bot-1', 1)).kind).toBe('error')
    expect((await toHandle(server([200, page([raw()], { to_handle: 'true' })]).f, 'jwt', 'bot-1', 1)).kind).toBe('error')
  })

  it.each([
    ['no requestKey', { requestKey: undefined }], ['a null requestKey', { requestKey: null }], ['a malformed requestKey', { requestKey: 'conv-1' }],
    ['no unhandledCount', { unhandledCount: undefined }], ['unhandledCount 0', { unhandledCount: 0 }], ['a fractional count', { unhandledCount: 1.5 }],
    ['a malformed thread id', { threadId: '../t' }], ['no thread id', { threadId: undefined }],
  ])('refuses the whole answer when one item has %s (never shows a list it cannot resolve safely)', async (_l, o) => {
    expect((await toHandle(server([200, page([raw({ threadId: 't-0' }), raw(o)])]).f, 'jwt', 'bot-1', 1)).kind).toBe('error')
  })

  it('keeps the summary and the excerpt whole: the runtime cuts them at 240 code points, up to 480 UTF-16 units with emoji', async () => {
    const emoji = '🙂'.repeat(240) // 240 code points, 480 UTF-16 units: never refused, never split in the middle of a pair
    const r = await toHandle(server([200, page([raw({ requestSummary: emoji, lastUserMessageExcerpt: emoji })])]).f, 'jwt', 'bot-1', 1)
    expect(r.kind).toBe('ok')
    expect(r.items[0].requestSummary).toBe(emoji)
    expect(r.items[0].lastUserMessageExcerpt).toBe(emoji)
  })

  it('a summary is a string or null: anything else is null, the item is kept', async () => {
    for (const v of [null, undefined, 42, { x: 1 }]) {
      const r = await toHandle(server([200, page([raw({ requestSummary: v, lastUserMessageExcerpt: v })])]).f, 'jwt', 'bot-1', 1)
      expect(r.kind).toBe('ok')
      expect(r.items[0]).toMatchObject({ requestSummary: null, lastUserMessageExcerpt: null })
    }
  })

  it('maps the other answers to a closed kind; never calls with a malformed agent or page', async () => {
    const cases = [[[401, {}], 'expired'], [[403, {}], 'forbidden'], [[429, {}], 'rate'], [[404, {}], 'error'], [[400, {}], 'error'], [[503, {}], 'error'], [['throw'], 'network']]
    for (const [answer, kind] of cases) expect((await toHandle(server(answer).f, 'jwt', 'bot-1', 1)).kind).toBe(kind)
    const s = server()
    expect((await toHandle(s.f, 'jwt', 'bot/1', 1)).kind).toBe('error')
    expect((await toHandle(s.f, 'jwt', 'bot-1', 0)).kind).toBe('error')
    expect(s.calls).toHaveLength(0)
  })
})

describe('every request is bounded by AbortSignal.timeout, body included (plan §8 n° 3)', () => {
  // AbortSignal.timeout runs on a timer the fake clock does not drive: it is replaced by the same signal on a fake-clock timer.
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController()
      setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return c.signal
    })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('a request that never answers ends at 10 s; fetch got the signal', async () => {
    let init
    const f = vi.fn((_u, i) => { init = i; return new Promise(() => {}) })
    const p = threadOf(f, 'jwt', 'c-1')
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1)
    let settled = false
    void p.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await p).toEqual({ kind: 'network' })
    expect(TIMEOUT_MS).toBe(10000)
    expect(AbortSignal.timeout).toHaveBeenCalledWith(10000)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('a body that never ends is cut at 10 s too (the status alone is never trusted for a read)', async () => {
    const f = vi.fn(async () => ({ status: 200, json: () => new Promise(() => {}) }))
    const p = toHandle(f, 'jwt', 'bot-1', 1)
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)
    expect((await p).kind).toBe('error')
  })

  it('a resolve POST cut by the delay is an unknown outcome, never « ok »', async () => {
    const p = resolveThread(vi.fn(() => new Promise(() => {})), 'jwt', 'bot-1', 't-1')
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)
    expect((await p).kind).toBe('network')
  })
})

describe('resolveThread', () => {
  it('POSTs the resolve of THAT thread; a refusal keeps the runtime\'s sentence', async () => {
    const s = server([200, { ok: true }])
    expect(await resolveThread(s.f, 'jwt', 'bot-1', 't-1')).toEqual({ kind: 'ok' })
    expect(s.calls[0].url).toBe(`${API}/api/bots/bot-1/contact-threads/t-1/resolve`)
    expect(s.calls[0].init.method).toBe('POST')
    expect(await resolveThread(server([409, { error: 'Ce fil vient d’être pris en charge par un autre conseiller' }]).f, 'jwt', 'bot-1', 't-1'))
      .toEqual({ kind: 'refused', message: 'Ce fil vient d’être pris en charge par un autre conseiller' })
    expect(await resolveThread(server([404, { error: 'x'.repeat(300) }]).f, 'jwt', 'bot-1', 't-1')).toEqual({ kind: 'refused', message: null })
    expect(await resolveThread(server([402, { error: 'Abonnement inactif' }]).f, 'jwt', 'bot-1', 't-1')).toEqual({ kind: 'refused', message: 'Abonnement inactif' })
    expect((await resolveThread(server([401, {}]).f, 'jwt', 'bot-1', 't-1')).kind).toBe('expired')
    expect((await resolveThread(server().f, 'jwt', 'bot/1', 't-1')).kind).toBe('error')
  })
})

it('conversationUrl encodes the id', () => {
  expect(conversationUrl('c 1')).toBe('https://app.sens-ai.biz/inbox?c=c%201')
})

it('conversationOfKey: the conversation of a request key `<conversation>/<episode>`', () => {
  expect(conversationOfKey('conv-1/2')).toBe('conv-1')
})
