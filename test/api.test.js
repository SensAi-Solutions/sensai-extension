import { describe, it, expect } from 'vitest'
import { login, lookup, threadOf, resolveThread, conversationUrl, API } from '../extension/lib/api.js'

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
      [[429, {}], 'rate'], [[503, {}], 'error'], [[403, {}], 'forbidden'], [[200, { state: 'ok', botId: '../x', conversationId: 'c' }], 'error']]
    for (const [answer, kind] of cases) expect((await lookup(server(answer).f, 'jwt', q)).kind).toBe(kind)
  })
})

describe('threadOf', () => {
  it('reads the inbox locator and trusts it only when it echoes the conversation', async () => {
    const item = { threadId: 't-1', botId: 'bot-1', status: 'escalated', displayName: 'Jean Dupont', strongIdentifier: '+33612345678', extra: 'x' }
    const s = server([200, { data: [item], conversation_id: 'c-1' }])
    expect(await threadOf(s.f, 'jwt', 'c-1')).toEqual({ kind: 'ok', item: { threadId: 't-1', botId: 'bot-1', status: 'escalated', displayName: 'Jean Dupont', strongIdentifier: '+33612345678' } })
    expect(s.calls[0].url).toBe(`${API}/api/inbox?conversation_id=c-1`)
    expect((await threadOf(server([200, { data: [item], conversation_id: 'other' }]).f, 'jwt', 'c-1')).kind).toBe('error')
    expect((await threadOf(server([200, { data: [], conversation_id: 'c-1' }]).f, 'jwt', 'c-1')).kind).toBe('gone')
    expect((await threadOf(server([403, {}]).f, 'jwt', 'c-1')).kind).toBe('gone')
    expect((await threadOf(server([429, {}]).f, 'jwt', 'c-1')).kind).toBe('rate')
    expect((await threadOf(server([401, {}]).f, 'jwt', 'c-1')).kind).toBe('expired')
    expect((await threadOf(server().f, 'jwt', 'c/1')).kind).toBe('gone')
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
