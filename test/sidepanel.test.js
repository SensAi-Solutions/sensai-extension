// @vitest-environment happy-dom
// The panel's controller (sidepanel.js) on a fake Chrome: the event sequences behind Codex extension r1 #1 and #3.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

function fakeChrome(initialToken) {
  const store = initialToken ? { token: initialToken } : {}
  const changed = []
  const ports = []
  const activated = []
  const fire = (changes) => Promise.resolve().then(() => changed.forEach((l) => l(changes, 'session')))
  const chrome = {
    runtime: { lastError: undefined },
    windows: { getCurrent: async () => ({ id: 1 }) },
    tabs: {
      query: async () => [{ id: 7 }],
      connect: () => {
        const msg = []; const disc = []
        const port = { posted: [], postMessage(m) { this.posted.push(m) }, disconnect() {}, onMessage: { addListener: (f) => msg.push(f) },
          onDisconnect: { addListener: (f) => disc.push(f) }, push: (m) => msg.forEach((f) => f(m)), drop: () => disc.forEach((f) => f()) }
        ports.push(port)
        return port
      },
      onActivated: { addListener: (f) => activated.push(f) }, onUpdated: { addListener() {} },
    },
    storage: {
      onChanged: { addListener: (f) => changed.push(f) },
      session: {
        get: async () => ({ ...store }),
        set: async (o) => { const old = store.token; Object.assign(store, o); await fire({ token: { oldValue: old, newValue: store.token } }) },
        remove: async () => { const old = store.token; delete store.token; await fire({ token: { oldValue: old, newValue: undefined } }) },
      },
    },
  }
  return { chrome, store, ports, activate: (info) => activated.forEach((f) => f(info)) }
}

async function loadPanel(env) {
  document.body.innerHTML = '<header><button id="signout" hidden></button></header><main id="view"></main>'
  vi.stubGlobal('chrome', env.chrome)
  vi.resetModules()
  await import('../extension/sidepanel.js')
  await vi.advanceTimersByTimeAsync(0)
}
const json = (status, body) => new Response(JSON.stringify(body), { status })
const view = () => document.getElementById('view')

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('sign-in', () => {
  it('a late login answer never overwrites a sign-in made meanwhile (another panel / window)', async () => {
    const env = fakeChrome(null)
    let answer
    vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { answer = r })))
    await loadPanel(env)
    view().querySelector('input[type=email]').value = 'a@hotel.fr'
    view().querySelector('input[type=password]').value = 'pw'
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.advanceTimersByTimeAsync(0)
    await env.chrome.storage.session.set({ token: 'token-B' }) // B signs in elsewhere
    await vi.advanceTimersByTimeAsync(0)
    answer(json(200, { token: 'token-A' })) // A's slow answer arrives
    await vi.advanceTimersByTimeAsync(0)
    expect(env.store.token).toBe('token-B')
  })

  it('a late login answer never restores an account after a sign-in then a sign-out made meanwhile', async () => {
    const env = fakeChrome(null)
    let answer
    vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { answer = r })))
    await loadPanel(env)
    view().querySelector('input[type=email]').value = 'a@hotel.fr'
    view().querySelector('input[type=password]').value = 'pw'
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.advanceTimersByTimeAsync(0)
    await env.chrome.storage.session.set({ token: 'token-B' })
    await vi.advanceTimersByTimeAsync(0)
    await env.chrome.storage.session.remove('token')
    await vi.advanceTimersByTimeAsync(0)
    answer(json(200, { token: 'token-A' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(env.store.token).toBeUndefined()
  })
})

describe('selection', () => {
  it('a register tab opened before the install has no content script: the panel says to reload it (live test 12-10)', async () => {
    const env = fakeChrome('jwt')
    vi.stubGlobal('fetch', vi.fn())
    await loadPanel(env)
    view().replaceChildren() // the bind already shows the sentence: only the disconnect handler may put it back
    env.ports.at(-1).drop() // Chrome injects no manifest content script into tabs already open: nothing answers
    await vi.advanceTimersByTimeAsync(0)
    expect(view().textContent).toContain('rechargez la page')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('the previous row’s actions disappear as soon as another row is selected, before the debounce', async () => {
    const env = fakeChrome('jwt')
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' })))
    await loadPanel(env)
    const port = env.ports.at(-1)
    const sid = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(600)
    expect(view().querySelector('a')?.getAttribute('href')).toBe('https://app.sens-ai.biz/inbox?c=conv-9')
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A10' })
    expect(view().querySelector('a')).toBeNull()
    expect(view().querySelector('button')).toBeNull()
  })

  it('activating another tab of the window rebinds: a new port, the previous row gone at once', async () => {
    const env = fakeChrome('jwt')
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' })))
    await loadPanel(env)
    const first = env.ports.at(-1)
    first.push({ type: 'selection', spreadsheetId: '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g', gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(600)
    expect(view().querySelector('a')).not.toBeNull()
    env.activate({ windowId: 1, tabId: 8 })
    expect(view().querySelector('a')).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(env.ports.length).toBe(2)
    env.activate({ windowId: 2, tabId: 9 }) // another window's tab: not ours
    await vi.advanceTimersByTimeAsync(0)
    expect(env.ports.length).toBe(2)
  })

  it('moving within the row shown asks nothing again', async () => {
    const env = fakeChrome('jwt')
    const f = vi.fn(async () => json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }))
    vi.stubGlobal('fetch', f)
    await loadPanel(env)
    const port = env.ports.at(-1)
    const sid = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(600)
    const asked = f.mock.calls.length // the lookup, then the thread's state (owner D8)
    expect(asked).toBe(2)
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'C9' })
    await vi.advanceTimersByTimeAsync(600)
    expect(f).toHaveBeenCalledTimes(asked)
    expect(view().querySelector('a')).not.toBeNull()
  })
})

describe('« Résoudre » reads the sheet’s selection again before resolving (owner choice B, Codex extension r1 #2)', () => {
  const sid = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
  const api = () => vi.fn(async (url) => {
    const u = String(url)
    if (u.endsWith('/api/registre/lookup')) return json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' })
    if (u.includes('/api/inbox?')) {
      return json(200, { conversation_id: 'conv-9', data: [{ threadId: 'thr-9', botId: 'bot-1', status: 'open', displayName: 'Mme Durand', strongIdentifier: '+33612345634' }] })
    }
    if (u.endsWith('/resolve')) return json(200, { ok: true })
    return json(500, {})
  })
  const resolves = (f) => f.mock.calls.filter(([u]) => String(u).endsWith('/resolve'))
  async function confirmShownThenYes() {
    const env = fakeChrome('jwt')
    const f = api()
    vi.stubGlobal('fetch', f)
    await loadPanel(env)
    const port = env.ports.at(-1)
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(600)
    view().querySelector('button.primary').click() // « Résoudre le fil… »
    await vi.advanceTimersByTimeAsync(0)
    expect(view().textContent).toContain('Mme Durand (…34)') // a real name keeps the identifier's masked end
    view().querySelector('button.danger').click() // « Résoudre »
    await vi.advanceTimersByTimeAsync(0)
    const check = port.posted.find((m) => m.type === 'check')
    return { env, f, port, check }
  }

  it('the same row still selected (another cell of it) ⇒ resolved, and only after the sheet answered', async () => {
    const { f, port, check } = await confirmShownThenYes()
    expect(check).toBeDefined()
    expect(resolves(f)).toHaveLength(0)
    port.push({ type: 'checked', id: check.id, spreadsheetId: sid, gid: 7, nameBox: 'D9' })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolves(f)).toHaveLength(1)
    expect(view().textContent).toContain('Fil résolu.')
  })

  it.each([
    ['another row of the tab', { spreadsheetId: sid, gid: 7, nameBox: 'A10' }],
    ['the same row of another tab', { spreadsheetId: sid, gid: 8, nameBox: 'A9' }],
    ['several rows', { spreadsheetId: sid, gid: 7, nameBox: 'A9:A10' }],
    ['the same row and tab of another spreadsheet', { spreadsheetId: '2xyzPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC', gid: 7, nameBox: 'A9' }],
  ])('%s, not yet polled ⇒ nothing resolved, the receptionist is told', async (_label, now) => {
    const { f, port, check } = await confirmShownThenYes()
    port.push({ type: 'checked', id: check.id, ...now })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolves(f)).toHaveLength(0)
    expect(view().textContent).toContain('rien n’a été résolu')
    expect(view().querySelector('button.danger').disabled).toBe(false)
    expect(view().querySelector('button.secondary').disabled).toBe(false)
  })

  it('the poll moved the panel to another row before the answer came: even a matching answer resolves nothing', async () => {
    const { f, port, check } = await confirmShownThenYes()
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A10' })
    port.push({ type: 'checked', id: check.id, spreadsheetId: sid, gid: 7, nameBox: 'A9' }) // back on row 9 meanwhile
    await vi.advanceTimersByTimeAsync(0)
    expect(resolves(f)).toHaveLength(0)
  })

  it('an answer to another check id is ignored; the right one resolves', async () => {
    const { f, port, check } = await confirmShownThenYes()
    port.push({ type: 'checked', id: check.id + 1, spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolves(f)).toHaveLength(0)
    port.push({ type: 'checked', id: check.id, spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolves(f)).toHaveLength(1)
  })

  it('the sheet’s port closes, or the receptionist signs out, while waiting ⇒ nothing resolved', async () => {
    const a = await confirmShownThenYes()
    a.port.drop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(resolves(a.f)).toHaveLength(0)
    expect(view().textContent).toContain('Ouvrez votre registre')
    const b = await confirmShownThenYes()
    await b.env.chrome.storage.session.remove('token')
    await vi.advanceTimersByTimeAsync(0)
    b.port.push({ type: 'checked', id: b.check.id, spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(resolves(b.f)).toHaveLength(0)
    expect(view().querySelector('form')).not.toBeNull()
  })

  it('no answer from the sheet ⇒ nothing resolved; a late answer to that check changes nothing', async () => {
    const { f, port, check } = await confirmShownThenYes()
    await vi.advanceTimersByTimeAsync(2000)
    expect(resolves(f)).toHaveLength(0)
    expect(view().textContent).toContain('rien n’a été résolu')
    port.push({ type: 'checked', id: check.id, spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolves(f)).toHaveLength(0)
  })
})

describe('the thread’s state is shown as soon as a row is recognised (owner D8, live test 12-10)', () => {
  const sid = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
  const thread = (status) => ({ conversation_id: 'conv-9', data: [{ threadId: 'thr-9', botId: 'bot-1', status, displayName: 'Mme Durand', strongIdentifier: '+33612345634' }] })
  const api = (inbox) => vi.fn(async (url) => {
    const u = String(url)
    if (u.endsWith('/api/registre/lookup')) return json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' })
    if (u.includes('/api/inbox?')) return inbox()
    return json(500, {})
  })
  async function select(f, nameBox = 'A9') {
    const env = fakeChrome('jwt')
    vi.stubGlobal('fetch', f)
    await loadPanel(env)
    const port = env.ports.at(-1)
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox })
    await vi.advanceTimersByTimeAsync(600)
    return { env, port }
  }

  it('a resolved thread ⇒ « Ce fil est déjà résolu. », no resolve button, the conversation link stays; the name is not shown', async () => {
    await select(api(() => json(200, thread('resolved'))))
    expect(view().textContent).toContain('ligne 9')
    expect(view().textContent).toContain('Ce fil est déjà résolu.')
    expect(view().querySelector('a')?.getAttribute('href')).toBe('https://app.sens-ai.biz/inbox?c=conv-9')
    expect(view().querySelector('button')).toBeNull()
    expect(view().textContent).not.toContain('Durand')
  })

  it('an open thread ⇒ « Résoudre le fil… », as before', async () => {
    await select(api(() => json(200, thread('open'))))
    expect(view().querySelector('button.primary')?.textContent).toBe('Résoudre le fil…')
    expect(view().textContent).not.toContain('déjà résolu')
  })

  it('the thread cannot be read ⇒ the row still offers « Résoudre le fil… » (the click reads it again)', async () => {
    await select(api(() => json(503, {})))
    expect(view().querySelector('button.primary')?.textContent).toBe('Résoudre le fil…')
  })

  it('a 401 on the thread read ⇒ signed out with « Session expirée »', async () => {
    await select(api(() => json(401, {})))
    expect(view().querySelector('input[type=password]')).not.toBeNull()
    expect(view().textContent).toContain('Session expirée')
  })

  it('open at display, resolved meanwhile (inbox, another row) ⇒ the click reads it again: « déjà résolu », no confirmation', async () => {
    const states = ['open', 'resolved']
    await select(api(() => json(200, thread(states.shift() ?? 'resolved'))))
    view().querySelector('button.primary').click()
    await vi.advanceTimersByTimeAsync(0)
    expect(view().textContent).toContain('Ce fil est déjà résolu.')
    expect(view().querySelector('button.danger')).toBeNull()
  })

  it('a thread of another agent ⇒ « Ligne sans demande Sens Ai », no link and no button', async () => {
    await select(api(() => json(200, { conversation_id: 'conv-9', data: [{ threadId: 'thr-9', botId: 'bot-2', status: 'open', displayName: 'Mme Durand', strongIdentifier: '+33612345634' }] })))
    expect(view().textContent).toContain('Ligne sans demande Sens')
    expect(view().querySelector('a')).toBeNull()
    expect(view().querySelector('button')).toBeNull()
  })

  it('another row selected while the thread is read ⇒ the late answer is never shown', async () => {
    let answer
    const f = api(() => new Promise((r) => { answer = r }))
    const { port } = await select(f)
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A10' })
    answer(json(200, thread('resolved')))
    await vi.advanceTimersByTimeAsync(0)
    expect(view().textContent).not.toContain('ligne 9')
    expect(view().textContent).not.toContain('déjà résolu')
  })
})

describe('the confirmation names the client once', () => {
  it('a client known only by an e-mail (the inbox shows it as the name) ⇒ no « (…fr) » repeating its end (live test 12-10)', async () => {
    const sid = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url)
      if (u.endsWith('/api/registre/lookup')) return json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' })
      if (u.includes('/api/inbox?')) return json(200, { conversation_id: 'conv-9', data: [{ threadId: 'thr-9', botId: 'bot-1', status: 'open', displayName: 'jean@x.fr', strongIdentifier: 'jean@x.fr' }] })
      return json(500, {})
    }))
    const env = fakeChrome('jwt')
    await loadPanel(env)
    env.ports.at(-1).push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(600)
    view().querySelector('button.primary').click()
    await vi.advanceTimersByTimeAsync(0)
    expect(view().textContent).toContain('Résoudre le fil de jean@x.fr ?')
    expect(view().textContent).not.toContain('(…fr)')
  })
})
