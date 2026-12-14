import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { login, lookup, threadOf, resolveThread, registerBot, toHandle, conversationUrl, conversationOfKey, me, setCallbackName, callbacks, enqueueCallback, cancelCallback, queueCommand, moveCallback, API, TIMEOUT_MS } from '../extension/lib/api.js'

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
      requestSummary: 'Souhaite réserver', lastUserAt: 1765400000, callbackNumber: false }])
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

// --- callbacks L3d (plan 2026-12-11 §5) ---------------------------------------------------------------------------------

describe('me / setCallbackName', () => {
  it('reads the callback name and the first name from /api/me', async () => {
    const s = server([200, { user: { firstName: 'Anne', callbackName: null }, organization: { organization_name: 'Hôtel' } }])
    expect(await me(s.f, 'jwt')).toEqual({ kind: 'ok', firstName: 'Anne', callbackName: null })
    expect(s.calls[0].url).toBe(`${API}/api/me`)
    expect(await me(server([200, { user: { firstName: 7, callbackName: '' } }]).f, 'jwt')).toEqual({ kind: 'ok', firstName: null, callbackName: '' })
    expect(await me(server([401, {}]).f, 'jwt')).toEqual({ kind: 'expired' })
    expect(await me(server([200, {}]).f, 'jwt')).toEqual({ kind: 'error' })
  })
  it('PUT /api/me {callbackName}; a 400 brings its sentence back', async () => {
    const s = server([200, { ok: true }])
    expect(await setCallbackName(s.f, 'jwt', 'Marie')).toEqual({ kind: 'ok' })
    expect(s.calls[0].init.method).toBe('PUT')
    expect(JSON.parse(s.calls[0].init.body)).toEqual({ callbackName: 'Marie' })
    expect(await setCallbackName(server([400, { error: 'Nom pour les rappels invalide (30 lettres au plus)' }]).f, 'jwt', '1'))
      .toEqual({ kind: 'invalid', message: 'Nom pour les rappels invalide (30 lettres au plus)' })
    expect(await setCallbackName(server([401, {}]).f, 'jwt', 'x')).toEqual({ kind: 'expired' })
    expect(await setCallbackName(server([503, {}]).f, 'jwt', 'x')).toEqual({ kind: 'error' })
  })
})

describe('callbacks', () => {
  const att = (o = {}) => ({ attemptId: 'att-1', threadId: 'thr-1', requestKey: 'conv-1/1', state: 'queued', outcome: null, endedAt: null, mine: true, closeReason: null, ...o })
  it('GET /api/callbacks?botId= — the closed shape', async () => {
    const s = server([200, { available: true, attempts: [att(), att({ attemptId: 'att-2', state: 'closed', outcome: 'reached', endedAt: 1765400000, mine: false, threadId: null })] }])
    expect(await callbacks(s.f, 'jwt', 'bot-1')).toEqual({ kind: 'ok', available: true, reason: null, attempts: [
      // L3e: an older server sends neither `launched` nor `position` — every row was launched at once there
      // 0.5.0: nor `goal` / `reportFailed` — null (« complete ») and false
      { attemptId: 'att-1', threadId: 'thr-1', state: 'queued', outcome: null, endedAt: null, mine: true, closeReason: null, launched: true, position: null,
        goal: null, reportFailed: false },
      { attemptId: 'att-2', threadId: null, state: 'closed', outcome: 'reached', endedAt: 1765400000, mine: false, closeReason: null, launched: true, position: null,
        goal: null, reportFailed: false },
    ], running: false, nextDial: null, history: [] })
    expect(s.calls[0].url).toBe(`${API}/api/callbacks?botId=bot-1`)
  })
  it('available false carries its reason; an unknown reason is « other »', async () => {
    expect(await callbacks(server([200, { available: false, reason: 'switch_off', attempts: [] }]).f, 'jwt', 'bot-1'))
      .toEqual({ kind: 'ok', available: false, reason: 'switch_off', attempts: [], running: false, nextDial: null, history: [] })
    expect((await callbacks(server([200, { available: false, reason: 'weird', attempts: [] }]).f, 'jwt', 'bot-1')).reason).toBe('other')
  })
  // 0.4.1 (design 2026-12-14 « rappels : traces » §2.3, Codex r1 #8): the next call and her calls ended today, rebuilt field by field
  it('nextDial and history are read field by field; an older server sends neither (null, [])', async () => {
    const h = (o = {}) => ({ attemptId: 'att-7', requestKey: 'conv-7/1', endedAt: 1765400100, outcome: 'not_confirmed', closeReason: null, ...o })
    const r = await callbacks(server([200, { available: true, attempts: [], running: true,
      nextDial: { reason: 'next_tick', at: 1765400160, label: 'Prochain appel vers 16 h 02', extra: 'x' },
      history: [h(), h({ attemptId: 'att-8', requestKey: 'conv-8/1', outcome: 'unknown', closeReason: 'voicemail' })] }]).f, 'jwt', 'bot-1')
    expect(r.nextDial).toEqual({ reason: 'next_tick', at: 1765400160, label: 'Prochain appel vers 16 h 02' })
    expect(r.history).toEqual([
      { attemptId: 'att-7', requestKey: 'conv-7/1', endedAt: 1765400100, outcome: 'not_confirmed', closeReason: null, goal: null, reportFailed: false },
      { attemptId: 'att-8', requestKey: 'conv-8/1', endedAt: 1765400100, outcome: null, closeReason: 'voicemail', goal: null, reportFailed: false },
    ])
    const noTime = await callbacks(server([200, { available: true, attempts: [], nextDial: { reason: 'own_call', label: 'Prochain appel après votre appel en cours' } }]).f, 'jwt', 'bot-1')
    expect(noTime.nextDial).toEqual({ reason: 'own_call', at: null, label: 'Prochain appel après votre appel en cours' })
  })
  it('a malformed nextDial is dropped (null) and a malformed history entry skipped — never the whole answer', async () => {
    for (const nextDial of [{ reason: 'odd', label: 'x' }, { reason: 'pause', label: 12 }, { reason: 'pause', label: 'x'.repeat(201) }, 'x']) {
      const r = await callbacks(server([200, { available: true, attempts: [], nextDial }]).f, 'jwt', 'bot-1')
      expect(r.kind).toBe('ok')
      expect(r.nextDial).toBeNull()
    }
    const r = await callbacks(server([200, { available: true, attempts: [], history: [{ attemptId: '../x', requestKey: 'conv-1/1', endedAt: 1 },
      { attemptId: 'att-1', requestKey: 'bad', endedAt: 1 }, { attemptId: 'att-2', requestKey: 'conv-2/1', endedAt: 'x' },
      { attemptId: 'att-3', requestKey: 'conv-3/1', endedAt: 5, outcome: 'reached' }] }]).f, 'jwt', 'bot-1')
    expect(r.history.map((x) => x.attemptId)).toEqual(['att-3'])
    expect((await callbacks(server([200, { available: true, attempts: [], history: 'x' }]).f, 'jwt', 'bot-1')).history).toEqual([])
  })
  it('a malformed attempt refuses the whole answer; statuses map to closed kinds', async () => {
    expect(await callbacks(server([200, { available: true, attempts: [att({ state: 'odd' })] }]).f, 'jwt', 'bot-1')).toEqual({ kind: 'error' })
    expect(await callbacks(server([200, { available: true, attempts: [att({ attemptId: '../x' })] }]).f, 'jwt', 'bot-1')).toEqual({ kind: 'error' })
    expect(await callbacks(server([200, { available: true }]).f, 'jwt', 'bot-1')).toEqual({ kind: 'error' })
    expect(await callbacks(server([401, {}]).f, 'jwt', 'bot-1')).toEqual({ kind: 'expired' })
    expect(await callbacks(server([403, {}]).f, 'jwt', 'bot-1')).toEqual({ kind: 'forbidden' })
    expect(await callbacks(server([429, {}]).f, 'jwt', 'bot-1')).toEqual({ kind: 'rate' })
    expect(await callbacks(server().f, 'jwt', '../bot')).toEqual({ kind: 'error' })
  })
  it('POST /api/callbacks {botId, requestKey}: 201 ⇒ ok; a refusal keeps the server sentence; 503 is unknown', async () => {
    const s = server([201, { attemptId: 'att-9' }])
    expect(await enqueueCallback(s.f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'ok', attemptId: 'att-9' })
    expect(s.calls[0].init.method).toBe('POST')
    expect(JSON.parse(s.calls[0].init.body)).toEqual({ botId: 'bot-1', requestKey: 'conv-1/2', prepare: true })
    for (const st of [400, 402, 403, 404, 409, 422]) {
      expect(await enqueueCallback(server([st, { error: 'Ce rappel est déjà en file d’attente', code: 'already_queued' }]).f, 'jwt', 'bot-1', 'conv-1/2'))
        .toEqual({ kind: 'refused', message: 'Ce rappel est déjà en file d’attente' })
    }
    expect(await enqueueCallback(server([422, { error: 'x'.repeat(201) }]).f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'refused', message: null })
    expect(await enqueueCallback(server([401, {}]).f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'expired' })
    expect(await enqueueCallback(server([429, {}]).f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'rate' })
    expect(await enqueueCallback(server([503, {}]).f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'error' })
    expect(await enqueueCallback(server(['throw']).f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'network' })
    expect(await enqueueCallback(server().f, 'jwt', 'bot-1', 'not-a-key')).toEqual({ kind: 'error' })
  })
  // 0.5.0 (design 2026-12-14 rappels-mission §4, Codex plan r2 #4): both decoders keep the goal and the report's failure
  it('mission: attempts and history keep a known goal (else null) and reportFailed (true only); an older server sends neither', async () => {
    const h = (o = {}) => ({ attemptId: 'att-7', requestKey: 'conv-7/1', endedAt: 1765400100, outcome: 'reached', closeReason: null, ...o })
    const r = await callbacks(server([200, { available: true, attempts: [
      att({ goal: 'answer', reportFailed: false }), att({ attemptId: 'att-2', goal: 'follow_up', reportFailed: true }),
      att({ attemptId: 'att-3', goal: 'sing', reportFailed: 'true' }), att({ attemptId: 'att-4', goal: 7, reportFailed: 1 }), att({ attemptId: 'att-5' }),
    ], history: [
      h({ goal: 'confirm', reportFailed: true }), h({ attemptId: 'att-8', goal: 'complete' }), h({ attemptId: 'att-9', goal: 'COMPLETE', reportFailed: 'yes' }),
      h({ attemptId: 'att-10', goal: null, reportFailed: false }),
    ] }]).f, 'jwt', 'bot-1')
    expect(r.attempts.map((x) => [x.attemptId, x.goal, x.reportFailed])).toEqual([
      ['att-1', 'answer', false], ['att-2', 'follow_up', true], ['att-3', null, false], ['att-4', null, false], ['att-5', null, false],
    ])
    expect(r.history.map((x) => [x.attemptId, x.goal, x.reportFailed])).toEqual([
      ['att-7', 'confirm', true], ['att-8', 'complete', false], ['att-9', null, false], ['att-10', null, false],
    ])
    expect(r.attempts.every((x) => ['complete', 'answer', 'confirm', 'follow_up', 'other', null].includes(x.goal))).toBe(true)
  })
  it('mission: POST /api/callbacks sends NO mission key by default; {goal, note} otherwise; never an empty note', async () => {
    const body = async (mission) => {
      const s = server([201, { attemptId: 'att-9' }])
      expect(await enqueueCallback(s.f, 'jwt', 'bot-1', 'conv-1/2', mission)).toEqual({ kind: 'ok', attemptId: 'att-9' })
      return JSON.parse(s.calls[0].init.body)
    }
    const plain = await body(undefined)
    expect(plain).toEqual({ botId: 'bot-1', requestKey: 'conv-1/2', prepare: true })
    expect(Object.hasOwn(plain, 'mission')).toBe(false) // never `mission: null`: the server refuses it
    expect(await body({ goal: 'answer', note: 'Le parking est gratuit.' }))
      .toEqual({ botId: 'bot-1', requestKey: 'conv-1/2', prepare: true, mission: { goal: 'answer', note: 'Le parking est gratuit.' } })
    expect(await body({ goal: 'confirm' })).toEqual({ botId: 'bot-1', requestKey: 'conv-1/2', prepare: true, mission: { goal: 'confirm' } })
    expect(await body({ goal: 'confirm', note: '' })).toEqual({ botId: 'bot-1', requestKey: 'conv-1/2', prepare: true, mission: { goal: 'confirm' } })
    expect(await body({ goal: 'complete', note: 'Arrivée tardive', extra: 'x' }))
      .toEqual({ botId: 'bot-1', requestKey: 'conv-1/2', prepare: true, mission: { goal: 'complete', note: 'Arrivée tardive' } })
  })
  it('mission: an unknown goal is never sent; a 400 invalid_mission is its own kind (no server text kept)', async () => {
    const s = server()
    expect(await enqueueCallback(s.f, 'jwt', 'bot-1', 'conv-1/2', { goal: 'sing' })).toEqual({ kind: 'error' })
    expect(await enqueueCallback(s.f, 'jwt', 'bot-1', 'conv-1/2', null)).toEqual({ kind: 'error' })
    expect(s.calls).toHaveLength(0)
    expect(await enqueueCallback(server([400, { reason: 'invalid_mission' }]).f, 'jwt', 'bot-1', 'conv-1/2', { goal: 'other', note: 'x' }))
      .toEqual({ kind: 'invalid_mission' })
    // another 400 keeps the closed refusal it had
    expect(await enqueueCallback(server([400, { reason: 'invalid_request' }]).f, 'jwt', 'bot-1', 'conv-1/2')).toEqual({ kind: 'refused', message: null })
  })
  it('L3e: launched, position and running are read; anything else stays closed', async () => {
    const r = await callbacks(server([200, { available: true, running: true, attempts: [att({ launched: false, position: 3 }), att({ attemptId: 'att-2', launched: 'x', position: 1.5 })] }]).f, 'jwt', 'bot-1')
    expect(r.running).toBe(true)
    expect(r.attempts.map((x) => [x.launched, x.position])).toEqual([[false, 3], [true, null]])
  })
  it('L3e: POST /api/callbacks/{launch|suspend|clear} {botId} ⇒ {changed}; refusals keep the sentence; anything else unknown', async () => {
    for (const op of ['launch', 'suspend', 'clear']) {
      const s = server([200, { changed: 2 }])
      expect(await queueCommand(s.f, 'jwt', op, 'bot-1')).toEqual({ kind: 'ok', changed: 2 })
      expect(s.calls[0].url).toBe(`${API}/api/callbacks/${op}`)
      expect(JSON.parse(s.calls[0].init.body)).toEqual({ botId: 'bot-1' })
    }
    expect(await queueCommand(server([404, { error: 'Agent introuvable', code: 'out_of_scope' }]).f, 'jwt', 'launch', 'bot-1')).toEqual({ kind: 'refused', message: 'Agent introuvable' })
    // review r1 #8: a gateway without the route (« Not found », no code) is never shown in English
    expect(await queueCommand(server([404, { error: 'Not found' }]).f, 'jwt', 'launch', 'bot-1')).toEqual({ kind: 'refused', message: null })
    expect(await queueCommand(server([200, {}]).f, 'jwt', 'launch', 'bot-1')).toEqual({ kind: 'error' })
    expect(await queueCommand(server([429, {}]).f, 'jwt', 'launch', 'bot-1')).toEqual({ kind: 'rate' })
    expect(await queueCommand(server([401, {}]).f, 'jwt', 'launch', 'bot-1')).toEqual({ kind: 'expired' })
    expect(await queueCommand(server().f, 'jwt', 'drop', 'bot-1')).toEqual({ kind: 'error' })
  })
  it('L3e: POST /api/callbacks/:id/move {direction} ⇒ {moved}; 404 gone', async () => {
    const s = server([200, { moved: true }])
    expect(await moveCallback(s.f, 'jwt', 'att-1', 'up')).toEqual({ kind: 'ok', moved: true })
    expect(s.calls[0].url).toBe(`${API}/api/callbacks/att-1/move`)
    expect(JSON.parse(s.calls[0].init.body)).toEqual({ direction: 'up' })
    expect(await moveCallback(server([404, {}]).f, 'jwt', 'att-1', 'down')).toEqual({ kind: 'gone' })
    // review r1 #8: a clear refusal keeps the server's sentence
    for (const st of [400, 402, 403, 409]) expect(await moveCallback(server([st, { error: 'Refus', code: 'x' }]).f, 'jwt', 'att-1', 'up')).toEqual({ kind: 'refused', message: 'Refus' })
    expect(await moveCallback(server().f, 'jwt', 'att-1', 'left')).toEqual({ kind: 'error' })
    expect(await moveCallback(server().f, 'jwt', '../x', 'up')).toEqual({ kind: 'error' })
  })
  it('DELETE /api/callbacks/:id: 204 ok, 404 gone', async () => {
    const calls = []
    const f = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }) }
    expect(await cancelCallback(f, 'jwt', 'att-1')).toEqual({ kind: 'ok' })
    expect(calls[0].url).toBe(`${API}/api/callbacks/att-1`)
    expect(calls[0].init.method).toBe('DELETE')
    expect(await cancelCallback(server([404, {}]).f, 'jwt', 'att-1')).toEqual({ kind: 'gone' })
    expect(await cancelCallback(server([401, {}]).f, 'jwt', 'att-1')).toEqual({ kind: 'expired' })
    expect(await cancelCallback(server([503, {}]).f, 'jwt', 'att-1')).toEqual({ kind: 'error' })
    expect(await cancelCallback(server().f, 'jwt', 'a/b')).toEqual({ kind: 'error' })
  })
  it('toHandle keeps the callbackNumber flag (true only)', async () => {
    const it1 = { threadId: 't1', botId: 'b1', requestKey: 'c1/1', unhandledCount: 1, callbackNumber: true }
    const it2 = { ...it1, threadId: 't2', callbackNumber: 'yes' }
    const r = await toHandle(server([200, { to_handle: true, data: [it1, it2] }]).f, 'jwt', 'b1', 1)
    expect(r.items.map((i) => i.callbackNumber)).toEqual([true, false])
  })
})
