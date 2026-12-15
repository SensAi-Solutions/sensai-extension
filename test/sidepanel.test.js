// @vitest-environment happy-dom
// The panel's controller (sidepanel.js) on a fake Chrome and a fake Sens Ai API (fetch is the third party; the panel's own
// modules are never mocked): the event sequences of plan 2026-12-10 « À traiter » §1 lot 5, §7 n° 4 and §8, and of
// Codex extension r1 #1 / #3.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as NodeURL } from 'node:url'
import { T } from '../extension/lib/texts.js'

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

// each test imports a fresh panel: its document listeners are removed after the test, so an earlier panel never reacts
const docListeners = []
const addToDocument = document.addEventListener.bind(document)
let hidden = false
const setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')) }

async function loadPanel(env) {
  document.body.innerHTML = '<header><button id="signout" hidden></button></header><main id="view"></main>'
  vi.stubGlobal('chrome', env.chrome)
  vi.spyOn(document, 'addEventListener').mockImplementation((type, fn, o) => { docListeners.push([type, fn, o]); return addToDocument(type, fn, o) })
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  vi.resetModules()
  await import('../extension/sidepanel.js')
  await vi.advanceTimersByTimeAsync(0)
}
const json = (status, body) => new Response(JSON.stringify(body), { status })
const view = () => document.getElementById('view')
const flush = () => vi.advanceTimersByTimeAsync(0)

// AbortSignal.timeout runs on a timer the fake clock does not drive: the same signal, on a fake-clock timer.
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const c = new AbortController()
    setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
    return c.signal
  })
})
afterEach(() => {
  for (const [type, fn, o] of docListeners.splice(0)) document.removeEventListener(type, fn, o)
  delete document.hidden
  vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals()
})

// --- the fake Sens Ai API ----------------------------------------------------------------------------------------------

const SID = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
const sel = (nameBox, o = {}) => ({ type: 'selection', spreadsheetId: SID, gid: 7, nameBox, ...o })
const T0 = 1765400000
const item = (n, o = {}) => ({
  threadId: `thr-${n}`, botId: 'bot-1', status: 'active', displayName: `Client ${n}`, strongIdentifier: `+336123456${String(n).padStart(2, '0')}`,
  channelsUsed: ['whatsapp'], assignedToUserId: null, assignedToName: null, isMine: false, canReassign: false, threadLastMsgAt: T0 + n,
  messagesCount: 3, lastUserMessageExcerpt: `Dernier message ${n}`, requestAt: T0 + n, requestKey: `conv-${n}/1`, requestSummary: `Demande ${n}`,
  unhandledCount: 1, lastUserAt: T0 + n, ...o,
})
const page = (items, o = {}) => ({ to_handle: true, data: items, page: 1, page_size: 50, has_next: false, ...o })
const located = (cid, it) => json(200, { conversation_id: cid, data: [it] })

function kindOf(url, init) {
  const u = new URL(String(url))
  if (u.pathname === '/api/me') return init?.method === 'PUT' ? 'meWrite' : 'me'
  if (u.pathname === '/api/callbacks') return init?.method === 'POST' ? 'cbAdd' : 'cbList'
  if (/^\/api\/callbacks\/(launch|suspend|clear)$/.test(u.pathname)) return 'cbOp'
  if (/^\/api\/callbacks\/[^/]+\/move$/.test(u.pathname)) return 'cbMove'
  if (u.pathname.startsWith('/api/callbacks/')) return 'cbDel'
  if (u.pathname === '/api/registre/register') return 'register'
  if (/^\/api\/bots\/[^/]+\/inbox$/.test(u.pathname)) return 'list'
  if (u.pathname === '/api/inbox') return 'locate'
  if (u.pathname === '/api/registre/lookup') return 'lookup'
  if (/\/contact-threads\/[^/]+\/resolve$/.test(u.pathname)) return 'resolve'
  return 'other'
}

/** Each route answers a Response (or a promise of one); `calls(kind)` lists the requests of a route. */
function serve(h = {}) {
  const r = {
    register: () => json(200, { botId: 'bot-1' }),
    list: () => json(200, page([item(1), item(2)])),
    locate: (cid) => located(cid, item(Number(cid.split('-')[1]))),
    lookup: () => json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }),
    resolve: () => json(200, { ok: true }),
    // callbacks L3d: unanswered by default (the earlier tests see no callback controls)
    me: () => json(500, {}), meWrite: () => json(500, {}), cbList: () => json(500, {}), cbAdd: () => json(500, {}), cbDel: () => json(500, {}),
    cbOp: () => json(500, {}), cbMove: () => json(500, {}),
    ...h,
  }
  const f = vi.fn(async (url, init) => {
    const u = new URL(String(url))
    const body = init?.body ? JSON.parse(init.body) : undefined
    switch (kindOf(url, init)) {
      case 'me': return r.me(init)
      case 'meWrite': return r.meWrite(body, init)
      case 'cbList': return r.cbList(u.searchParams.get('botId'), init)
      case 'cbAdd': return r.cbAdd(body, init)
      case 'cbDel': return r.cbDel(u.pathname.split('/')[3], init)
      case 'cbOp': return r.cbOp(u.pathname.split('/')[3], body, init)
      case 'cbMove': return r.cbMove(u.pathname.split('/')[3], body, init)
      case 'register': return r.register(body, init)
      case 'list': return r.list(Number(u.searchParams.get('page')), u.pathname.split('/')[3], init)
      case 'locate': return r.locate(u.searchParams.get('conversation_id'), init)
      case 'lookup': return r.lookup(body, init)
      case 'resolve': return r.resolve(u.pathname.split('/')[5], init)
      default: return json(500, {})
    }
  })
  return { f, calls: (k) => f.mock.calls.filter(([u, init]) => kindOf(u, init) === k) }
}

/** The panel opened on a register tab: the content script's first selection reaches the panel. */
async function open(h, { token = 'jwt', first = sel('A1') } = {}) {
  const env = fakeChrome(token)
  const s = serve(h)
  vi.stubGlobal('fetch', s.f)
  await loadPanel(env)
  const port = env.ports.at(-1)
  if (first) port.push(first)
  await flush()
  return { env, s, port }
}

const items = () => [...view().querySelectorAll('li')]
const names = () => items().map((li) => li.querySelector('.name').textContent)
const button = (text, root = view()) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)
const resolveOf = (n) => button('Résoudre', items().find((li) => li.querySelector('.name').textContent === `Client ${n}`))
const yes = () => view().querySelector('button.danger')
async function listConfirmYes(n = 1) {
  resolveOf(n).click()
  await flush()
  yes().click()
  await flush()
}
async function detail(port, nameBox = 'A9') {
  port.push(sel(nameBox))
  await vi.advanceTimersByTimeAsync(600)
}
/** 0.5.0: « Ajouter à ma file » opens the mission form; « Ajouter » sends it — the default goal unless one is chosen. Both
 *  clicks are deliberate (past the 0.5 s during which a freshly drawn button ignores clicks, Codex r1 #1). */
const addForm = () => view().querySelector('form.add-form')
async function chooseMission({ goal, note } = {}) {
  if (goal !== undefined) { const g = addForm().querySelector('select'); g.value = goal; g.dispatchEvent(new Event('change')) }
  if (note !== undefined) { const t = addForm().querySelector('textarea'); t.value = note; t.dispatchEvent(new Event('input')) }
}
async function openAddForm(find) {
  await vi.advanceTimersByTimeAsync(600)
  find().click()
  await flush()
}
async function addToQueue(find, mission = {}) {
  await openAddForm(find)
  await chooseMission(mission)
  await vi.advanceTimersByTimeAsync(600)
  button('Ajouter', addForm()).click()
  await flush()
}

// --- sign-in (unchanged) ---------------------------------------------------------------------------------------------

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

// --- the list « À traiter » is the home --------------------------------------------------------------------------------

describe('the list « À traiter » is the home', () => {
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

  it('the first selection at the connection initialises the register without leaving the list, even on a request row', async () => {
    const { s, port } = await open({}, { first: sel('A9') })
    expect(s.calls('register')).toHaveLength(1)
    expect(JSON.parse(s.calls('register')[0][1].body)).toEqual({ spreadsheetId: SID, gid: 7 })
    expect(s.calls('list').map(([u]) => String(u))).toEqual(['https://api.sens-ai.work/api/bots/bot-1/inbox?to_handle=1&page=1'])
    expect(view().querySelector('h2').textContent).toBe('À traiter (2)')
    expect(names()).toEqual(['Client 1', 'Client 2'])
    port.push(sel('C9')) // another cell of the same row: no change of row
    await vi.advanceTimersByTimeAsync(600)
    expect(s.calls('lookup')).toHaveLength(0)
    expect(names()).toEqual(['Client 1', 'Client 2'])
  })

  it('an item: name, time of the client’s last message, channel, the request’s summary (else the last message), the assignee — text only', async () => {
    await open({ list: () => json(200, page([
      item(1, { displayName: '<img src=x onerror=alert(1)>', channelsUsed: ['whatsapp', 'email'] }),
      item(2, { requestSummary: null, assignedToUserId: 'u-2', assignedToName: 'Julie', canReassign: true }),
      item(3, { assignedToUserId: 'u-me', isMine: true, displayName: null, channelsUsed: ['voice'] }),
    ])) })
    const [a, b, c] = items()
    expect(a.querySelector('.name').textContent).toBe('<img src=x onerror=alert(1)>')
    expect(a.querySelector('img')).toBeNull()
    expect(a.textContent).toContain(`${T.when(T0 + 1)} · WhatsApp, E-mail`)
    expect(a.textContent).toContain('Demande 1')
    expect(a.textContent).not.toContain('Dernier message 1')
    expect(b.textContent).toContain('Dernier message 2')
    expect(b.textContent).toContain('pris en charge par Julie')
    expect(c.textContent).toContain('pris en charge par vous')
    expect(c.textContent).toContain('Appel')
    expect(c.querySelector('.name').textContent).toBe('Client sans nom')
  })

  it('a summary cut by the runtime at 240 code points (480 UTF-16 units with emoji) is listed and shown whole', async () => {
    const emoji = '🙂'.repeat(240)
    await open({ list: () => json(200, page([item(1, { requestSummary: emoji })])) })
    expect(items()[0].querySelector('.summary').textContent).toBe(emoji)
  })

  it('« Ouvrir » opens the conversation of the request (requestKey) in the inbox, in a new tab', async () => {
    await open({ list: () => json(200, page([item(1, { requestKey: 'conv-abc/3' })])) })
    const a = items()[0].querySelector('a')
    expect(a.textContent).toBe('Ouvrir')
    expect(a.getAttribute('href')).toBe('https://app.sens-ai.biz/inbox?c=conv-abc')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('« Résoudre » is shown only if canReassign || unassigned || isMine (design §7 n° 6)', async () => {
    await open({ list: () => json(200, page([item(1), item(2, { assignedToUserId: 'u-2', assignedToName: 'Julie', canReply: true }),
      item(3, { assignedToUserId: 'u-2', canReassign: true }), item(4, { assignedToUserId: 'u-me', isMine: true })])) })
    expect(items().map((li) => Boolean(button('Résoudre', li)))).toEqual([true, false, true, true])
  })

  it('nothing to handle ⇒ « Rien à traiter. »', async () => {
    await open({ list: () => json(200, page([])) })
    expect(view().querySelector('h2').textContent).toBe('À traiter (0)')
    expect(view().textContent).toContain('Rien à traiter.')
  })

  it('a list answer without the to_handle echo is never shown: an older runtime answers the whole inbox (H1)', async () => {
    await open({ list: () => json(200, { data: [item(1)], page: 1, page_size: 50, has_next: false }) })
    expect(items()).toHaveLength(0)
    expect(view().textContent).toContain('Liste non actualisée')
  })

  it('an item without a request to handle refuses the whole answer', async () => {
    await open({ list: () => json(200, page([item(1), item(2, { unhandledCount: 0 })])) })
    expect(items()).toHaveLength(0)
    expect(view().textContent).toContain('Liste non actualisée')
  })
})

// --- list reads -------------------------------------------------------------------------------------------------------

describe('list reads: one shared 15 s delay, page 1 again, de-duplicated, a 429 waits', () => {
  it('« Actualiser » right after the open waits for the 15 s delay, then reads page 1 again, the agent asked first', async () => {
    const { s } = await open()
    await vi.advanceTimersByTimeAsync(5000)
    button('Actualiser').click()
    await vi.advanceTimersByTimeAsync(9999)
    expect(s.calls('list')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.calls('register')).toHaveLength(2)
    expect(s.calls('list')).toHaveLength(2)
    expect(String(s.calls('list')[1][0])).toContain('to_handle=1&page=1')
  })

  it('the list is read again every 60 s while it is on screen', async () => {
    const { s } = await open()
    await vi.advanceTimersByTimeAsync(59999)
    expect(s.calls('list')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.calls('list')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.calls('list')).toHaveLength(3)
  })

  it('no list read in a detail nor in a confirmation; back on the list, the overdue read comes at once', async () => {
    const { s, port } = await open()
    await detail(port)
    expect(view().textContent).toContain('ligne 9')
    await vi.advanceTimersByTimeAsync(120000)
    expect(s.calls('list')).toHaveLength(1)
    button('← Retour à la liste').click()
    await flush()
    expect(s.calls('list')).toHaveLength(2)
    resolveOf(1).click()
    await vi.advanceTimersByTimeAsync(120000)
    expect(s.calls('list')).toHaveLength(2)
    button('Annuler').click()
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(s.calls('list')).toHaveLength(3)
  })

  it('tab return within 15 s: the last list of the same register is shown at once, its read waits for the delay', async () => {
    const { env, s } = await open()
    await vi.advanceTimersByTimeAsync(3000)
    env.activate({ windowId: 1, tabId: 8 })
    await flush()
    env.ports.at(-1).drop() // another tab, not a sheet: nothing answers
    await flush()
    expect(view().textContent).toContain('Ouvrez votre registre')
    await vi.advanceTimersByTimeAsync(2000)
    env.activate({ windowId: 1, tabId: 7 })
    await flush()
    env.ports.at(-1).push(sel('A1'))
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(s.calls('list')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(9999)
    expect(s.calls('list')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.calls('list')).toHaveLength(2)
  })

  it('another register (another tab of the spreadsheet): the previous register’s list is never shown for it', async () => {
    const { port } = await open({
      register: (b) => json(200, { botId: b.gid === 7 ? 'bot-1' : 'bot-2' }),
      list: (_p, bot) => json(200, page(bot === 'bot-1' ? [item(1)] : [item(5, { botId: 'bot-2' })])),
    })
    port.push(sel('A1', { gid: 8 }))
    await flush()
    expect(items()).toHaveLength(0)
    expect(view().textContent).toContain('Recherche…')
    await vi.advanceTimersByTimeAsync(15000)
    expect(names()).toEqual(['Client 5'])
  })

  it('« Voir plus » reads the next page once the delay allows, adds it without duplicates; a refresh restarts at page 1', async () => {
    const pages = { 1: page([item(1), item(2)], { has_next: true }), 2: page([item(2), item(3)], { page: 2 }) }
    const { s } = await open({ list: (p) => json(200, pages[p]) })
    expect(view().querySelector('h2').textContent).toBe('À traiter (2+)')
    button('Voir plus').click()
    await vi.advanceTimersByTimeAsync(14999)
    expect(s.calls('list')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(String(s.calls('list')[1][0])).toContain('to_handle=1&page=2')
    expect(s.calls('register')).toHaveLength(1) // « Voir plus » continues the page 1 it follows, with its agent
    expect(names()).toEqual(['Client 1', 'Client 2', 'Client 3'])
    expect(button('Voir plus')).toBeUndefined()
    button('Actualiser').click()
    await vi.advanceTimersByTimeAsync(15000)
    expect(String(s.calls('list')[2][0])).toContain('to_handle=1&page=1')
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(button('Voir plus')).toBeDefined()
  })

  it.each([['the list', 'list'], ['the register', 'register']])('a 429 on %s ⇒ « non actualisée », the list stays, no new attempt from any button before the next scheduled read', async (_l, route) => {
    let n = 0
    const ok = { register: () => json(200, { botId: 'bot-1' }), list: () => json(200, page([item(1), item(2)], { has_next: true })) }
    const { s } = await open({ ...ok, [route]: (...a) => (++n === 2 ? json(429, { code: 'rate_limited' }) : ok[route](...a)) })
    button('Actualiser').click()
    await vi.advanceTimersByTimeAsync(15000) // the second read is refused
    expect(view().textContent).toContain('non actualisée')
    expect(names()).toEqual(['Client 1', 'Client 2'])
    const before = s.calls(route).length
    button('Actualiser').click()
    button('Voir plus').click()
    await vi.advanceTimersByTimeAsync(59999)
    expect(s.calls(route)).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(1) // 60 s after the refused read: the scheduled one
    expect(s.calls(route)).toHaveLength(before + 1)
    expect(view().textContent).not.toContain('non actualisée')
  })

  it.each([['the list', 'list'], ['the register', 'register']])('a 401 on %s ⇒ signed out with « Session expirée »', async (_l, route) => {
    await open({ [route]: () => json(401, {}) })
    expect(view().querySelector('input[type=password]')).not.toBeNull()
    expect(view().textContent).toContain('Session expirée')
  })

  it('not a Sens Ai register (404) ⇒ said once: no list, no read again, no lookup of its rows', async () => {
    const { s, port } = await open({ register: () => json(404, { code: 'not_a_register' }) })
    expect(view().textContent).toContain('n’est pas un registre')
    await vi.advanceTimersByTimeAsync(120000)
    expect(s.calls('register')).toHaveLength(1)
    expect(s.calls('list')).toHaveLength(0)
    await detail(port)
    expect(s.calls('lookup')).toHaveLength(0)
  })

  it('a 404, then the owner binds the register: the next tab return reads it again and shows the list (plan §8 n° 4)', async () => {
    let bound = false
    const { env, s } = await open({ register: () => (bound ? json(200, { botId: 'bot-1' }) : json(404, { code: 'not_a_register' })) })
    expect(view().textContent).toContain('n’est pas un registre')
    bound = true
    await vi.advanceTimersByTimeAsync(20000)
    env.activate({ windowId: 1, tabId: 7 })
    await flush()
    env.ports.at(-1).push(sel('A1'))
    await flush()
    expect(s.calls('register')).toHaveLength(2)
    expect(names()).toEqual(['Client 1', 'Client 2'])
  })

  it('the 60 s read is skipped while the panel is hidden', async () => {
    const { s } = await open()
    setHidden(true)
    await vi.advanceTimersByTimeAsync(180000)
    expect(s.calls('list')).toHaveLength(1)
  })

  it('back to visible ⇒ one read, through the shared 15 s delay', async () => {
    const { s } = await open()
    setHidden(true)
    await vi.advanceTimersByTimeAsync(5000)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(9999)
    expect(s.calls('list')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.calls('list')).toHaveLength(2)
    setHidden(true)
    await vi.advanceTimersByTimeAsync(120000)
    expect(s.calls('list')).toHaveLength(2)
    setHidden(false)
    await flush()
    expect(s.calls('list')).toHaveLength(3)
  })

  it('« Actualiser » clicked during the read that receives a 429: no new attempt before the next scheduled read', async () => {
    let answer
    let n = 0
    const { s } = await open({ list: () => (++n === 2 ? new Promise((r) => { answer = r }) : json(200, page([item(1)]))) })
    button('Actualiser').click()
    await vi.advanceTimersByTimeAsync(15000) // read 2 starts at 15 s and waits
    await vi.advanceTimersByTimeAsync(1000)
    button('Actualiser').click() // asked during that read
    answer(json(429, { code: 'rate_limited' }))
    await flush()
    await vi.advanceTimersByTimeAsync(58999) // until 74.999 s
    expect(s.calls('list')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1) // 60 s after the refused read began
    expect(s.calls('list')).toHaveLength(3)
  })

  it('no agent kept: every page-1 read asks the register first, so a register re-bound to another agent is followed (plan §8 n° 4)', async () => {
    const bots = ['bot-1', 'bot-2']
    const { s } = await open({ register: () => json(200, { botId: bots.shift() ?? 'bot-2' }), list: (_p, bot) => json(200, page([item(1, { botId: bot })])) })
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.calls('list').map(([u]) => new URL(String(u)).pathname)).toEqual(['/api/bots/bot-1/inbox', '/api/bots/bot-2/inbox'])
  })

  it('a token change: the list is read with the new token; an answer obtained with the old one is never shown', async () => {
    let answer
    const { env, s } = await open({
      list: (_p, _b, init) => (init.headers.authorization === 'Bearer jwt' ? new Promise((r) => { answer = r }) : json(200, page([item(2)]))),
    })
    await env.chrome.storage.session.set({ token: 'jwt-2' })
    await flush()
    env.ports.at(-1).push(sel('A1'))
    await flush()
    answer(json(200, page([item(1)])))
    await flush()
    expect(names()).not.toContain('Client 1')
    await vi.advanceTimersByTimeAsync(15000)
    expect(names()).toEqual(['Client 2'])
    expect(s.calls('register').at(-1)[1].headers.authorization).toBe('Bearer jwt-2')
  })

  it('a register change while its agent is asked: the old register’s « not a register » never halts the new one', async () => {
    let answer
    const { port } = await open({
      register: (b) => (b.gid === 7 ? new Promise((r) => { answer = r }) : json(200, { botId: 'bot-2' })),
      list: (_p, bot) => json(200, page([item(5, { botId: bot })])),
    })
    port.push(sel('A1', { gid: 8 }))
    await flush()
    answer(json(404, { code: 'not_a_register' }))
    await flush()
    expect(view().textContent).not.toContain('n’est pas un registre')
    await vi.advanceTimersByTimeAsync(15000)
    expect(names()).toEqual(['Client 5'])
  })

  it('a 401 answered to the old token never signs the new one out', async () => {
    let answer
    const { env } = await open({ register: (_b, init) => (init.headers.authorization === 'Bearer jwt' ? new Promise((r) => { answer = r }) : json(200, { botId: 'bot-1' })) })
    await env.chrome.storage.session.set({ token: 'jwt-2' })
    await flush()
    env.ports.at(-1).push(sel('A1'))
    await flush()
    answer(json(401, {}))
    await flush()
    expect(env.store.token).toBe('jwt-2')
    expect(view().querySelector('form')).toBeNull()
  })

  it('a list read starting while a row is looked up never voids that lookup', async () => {
    let answer
    const { port, s } = await open({ lookup: () => new Promise((r) => { answer = r }) })
    await vi.advanceTimersByTimeAsync(59000)
    await detail(port) // the lookup is in flight at 59.6 s
    await vi.advanceTimersByTimeAsync(1000) // the 60 s read starts meanwhile
    expect(s.calls('list')).toHaveLength(2)
    answer(json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }))
    await flush()
    expect(view().textContent).toContain('ligne 9')
  })

  it('« Actualiser » then « Voir plus » within the delay: the refresh wins, page 1 is read', async () => {
    const { s } = await open({ list: (p) => json(200, page([item(1), item(2)], { page: p, has_next: true })) })
    button('Actualiser').click()
    button('Voir plus').click()
    await vi.advanceTimersByTimeAsync(15000)
    expect(s.calls('list').map(([u]) => new URL(String(u)).searchParams.get('page'))).toEqual(['1', '1'])
    expect(s.calls('register')).toHaveLength(2)
  })

  it('a list read that never answers is cut at 10 s: the panel keeps reading afterwards (plan §8 n° 3)', async () => {
    let n = 0
    const { s } = await open({ list: () => (++n === 1 ? new Promise(() => {}) : json(200, page([item(1)]))) })
    expect(items()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10000)
    expect(view().textContent).toContain('Liste non actualisée')
    button('Actualiser').click()
    await vi.advanceTimersByTimeAsync(5000)
    expect(s.calls('list')).toHaveLength(2)
    expect(names()).toEqual(['Client 1'])
  })
})

// --- tickets: a row change never voids the list --------------------------------------------------------------------------

describe('tickets: a row change never voids the list; a register, tab or token change does (plan §7 n° 4, §8 n° 1)', () => {
  it('a row selected while a list read is in flight: the list answer is still shown', async () => {
    let answer
    const { port } = await open({ list: () => new Promise((r) => { answer = r }), lookup: () => json(200, { state: 'not_a_request' }) })
    await detail(port, 'A5')
    answer(json(200, page([item(1)])))
    await flush()
    expect(names()).toEqual(['Client 1'])
  })

  it('a row change in the list: the list stays during the lookup; any outcome but a request keeps it; a request opens the detail', async () => {
    const answers = []
    const { port } = await open({ lookup: () => new Promise((r) => answers.push(r)) })
    await detail(port, 'A5')
    expect(names()).toEqual(['Client 1', 'Client 2']) // the lookup is in flight
    answers.shift()(json(200, { state: 'not_a_request' }))
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(view().textContent).toContain('Ligne sans demande Sens')
    await detail(port, 'A6')
    answers.shift()(json(503, {}))
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    await detail(port, 'A9')
    answers.shift()(json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }))
    await flush()
    expect(view().textContent).toContain('Demande Sens Ai — ligne 9')
    expect(items()).toHaveLength(0)
  })

  it('a register change (another tab of the spreadsheet) during a list read: its answer is never shown (§8 n° 1)', async () => {
    let answer
    const { port } = await open({
      register: (b) => json(200, { botId: b.gid === 7 ? 'bot-1' : 'bot-2' }),
      list: (_p, bot) => (bot === 'bot-1' ? new Promise((r) => { answer = r }) : json(200, page([item(5, { botId: 'bot-2' })]))),
    })
    port.push(sel('A1', { gid: 8 }))
    await flush()
    answer(json(200, page([item(1)])))
    await flush()
    expect(names()).not.toContain('Client 1')
    await vi.advanceTimersByTimeAsync(15000)
    expect(names()).toEqual(['Client 5'])
  })

  it('a selection is ignored during a list confirmation; its outcome is shown and the client leaves the list at once', async () => {
    const { port, s } = await open()
    resolveOf(1).click()
    await flush()
    expect(view().textContent).toContain('Résoudre le fil de Client 1 (…01) ?')
    await detail(port)
    expect(s.calls('lookup')).toHaveLength(0)
    expect(view().textContent).toContain('Résoudre le fil de Client 1')
    yes().click()
    await flush()
    expect(s.calls('resolve').map(([u]) => new URL(String(u)).pathname)).toEqual(['/api/bots/bot-1/contact-threads/thr-1/resolve'])
    expect(names()).toEqual(['Client 2'])
    expect(view().querySelector('h2').textContent).toBe('À traiter (1)')
    expect(view().textContent).toContain('Fil résolu.')
  })

  it.each([['during its debounce', 300], ['in flight', 600]])('a lookup started before a list confirmation (%s) never moves to the detail mid-confirmation', async (_l, wait) => {
    let answer
    const { port } = await open({ lookup: () => new Promise((r) => { answer = r }) })
    port.push(sel('A9'))
    await vi.advanceTimersByTimeAsync(wait)
    resolveOf(1).click()
    await vi.advanceTimersByTimeAsync(600)
    answer?.(json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }))
    await flush()
    expect(view().textContent).toContain('Résoudre le fil de Client 1')
    expect(view().textContent).not.toContain('ligne 9')
  })

  it('a register change during the final click’s read: nothing is resolved (§8 n° 1)', async () => {
    let answer
    const { port, s } = await open({ locate: (cid) => new Promise((r) => { answer = () => r(located(cid, item(1))) }) })
    await listConfirmYes(1)
    port.push(sel('A1', { gid: 8 }))
    await flush()
    answer()
    await flush()
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).not.toContain('Résoudre le fil de')
  })

  it('a sign-out while the POST is in flight: its outcome never replaces the sign-in form', async () => {
    let answer
    const { env } = await open({ resolve: () => new Promise((r) => { answer = r }) })
    await listConfirmYes(1)
    await env.chrome.storage.session.remove('token')
    await flush()
    answer(json(200, { ok: true }))
    await flush()
    expect(view().querySelector('form')).not.toBeNull()
    expect(view().textContent).not.toContain('Fil résolu.')
  })

  it('a register change while the POST is in flight: its outcome is not shown on the other register', async () => {
    let answer
    const { port } = await open({
      register: (b) => json(200, { botId: b.gid === 7 ? 'bot-1' : 'bot-2' }),
      list: (_p, bot) => json(200, page(bot === 'bot-1' ? [item(1), item(2)] : [item(5, { botId: 'bot-2' })])),
      resolve: () => new Promise((r) => { answer = r }),
    })
    await listConfirmYes(1)
    port.push(sel('A1', { gid: 8 }))
    await flush()
    answer(json(503, {}))
    await flush()
    expect(view().textContent).not.toContain('n’a pas pu être confirmée')
    expect(view().textContent).toContain('Recherche…')
  })

  it('a tab change voids a list confirmation: its « Annuler » does nothing either', async () => {
    const { env } = await open()
    resolveOf(1).click()
    await flush()
    const stale = button('Annuler')
    env.activate({ windowId: 1, tabId: 8 })
    await flush()
    stale.click()
    await flush()
    expect(items()).toHaveLength(0)
    expect(view().textContent).toContain('Ouvrez votre registre')
  })

  it('a tab change voids a list confirmation: its « Résoudre » does nothing', async () => {
    const { env, s } = await open()
    resolveOf(1).click()
    await flush()
    const stale = yes()
    env.activate({ windowId: 1, tabId: 8 })
    await flush()
    stale.click()
    await flush()
    expect(s.calls('locate')).toHaveLength(0)
    expect(s.calls('resolve')).toHaveLength(0)
  })
})

// --- the detail of a row -------------------------------------------------------------------------------------------------

describe('the detail of a row', () => {
  it('a request row still to handle ⇒ « Demande Sens Ai — ligne N », « Ouvrir », « Résoudre le fil… », « ← Retour à la liste »; its state read once at the selection', async () => {
    const { port, s } = await open()
    await detail(port)
    expect(view().querySelector('h2').textContent).toBe('Demande Sens Ai — ligne 9')
    expect(view().querySelector('a').textContent).toBe('Ouvrir')
    expect(view().querySelector('a').getAttribute('href')).toBe('https://app.sens-ai.biz/inbox?c=conv-9')
    expect(button('Résoudre le fil…')).toBeDefined()
    expect(button('← Retour à la liste')).toBeDefined()
    expect(s.calls('locate').map(([u]) => String(u))).toEqual(['https://api.sens-ai.work/api/inbox?conversation_id=conv-9'])
    expect(JSON.parse(s.calls('lookup')[0][1].body)).toEqual({ spreadsheetId: SID, gid: 7, row: 9 })
  })

  it('« ← Retour à la liste » shows the list; another cell of the same row then opens its detail again (forgetRow)', async () => {
    const { port, s } = await open()
    await detail(port)
    button('← Retour à la liste').click()
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    await detail(port, 'C9')
    expect(s.calls('lookup')).toHaveLength(2)
    expect(view().textContent).toContain('ligne 9')
  })

  it('moving within the row shown asks nothing again', async () => {
    const { port, s } = await open()
    await detail(port)
    expect(s.calls('lookup')).toHaveLength(1)
    await detail(port, 'C9')
    expect(s.calls('lookup')).toHaveLength(1)
    expect(view().querySelector('a')).not.toBeNull()
  })

  it('the previous row’s actions disappear as soon as another row is selected, before the debounce', async () => {
    const { port } = await open()
    await detail(port)
    expect(view().querySelector('a')?.getAttribute('href')).toBe('https://app.sens-ai.biz/inbox?c=conv-9')
    port.push(sel('A10'))
    expect(view().querySelector('a')).toBeNull()
    expect(view().querySelector('button')).toBeNull()
  })

  it('activating another tab of the window rebinds: a new port, the previous row gone at once', async () => {
    const { env, port } = await open()
    await detail(port)
    expect(view().querySelector('a')).not.toBeNull()
    env.activate({ windowId: 1, tabId: 8 })
    expect(view().querySelector('a')).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(env.ports.length).toBe(2)
    env.activate({ windowId: 2, tabId: 9 }) // another window's tab: not ours
    await vi.advanceTimersByTimeAsync(0)
    expect(env.ports.length).toBe(2)
  })

  it('a stale « Résoudre le fil… » (another row selected since) reads nothing', async () => {
    const answers = [json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }), new Promise(() => {})]
    const { port, s } = await open({ lookup: () => answers.shift() })
    await detail(port)
    const stale = button('Résoudre le fil…')
    await detail(port, 'A10')
    stale.click()
    await flush()
    expect(s.calls('locate')).toHaveLength(1) // the selection's read only
  })

  it('« ← Retour à la liste » while the detail’s thread is read: the late answer never opens a confirmation over the list', async () => {
    let answer
    let n = 0
    const { port } = await open({ locate: (cid) => (++n === 1 ? located(cid, item(9)) : new Promise((r) => { answer = () => r(located(cid, item(9))) })) })
    await detail(port)
    button('Résoudre le fil…').click()
    await flush()
    button('← Retour à la liste').click()
    await flush()
    answer()
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(yes()).toBeNull()
  })

  it('a row without a request, from a detail ⇒ « Ligne sans demande Sens Ai » with « ← Retour à la liste »', async () => {
    const answers = [json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-9' }), json(200, { state: 'not_a_request' })]
    const { port } = await open({ lookup: () => answers.shift() })
    await detail(port)
    await detail(port, 'A10')
    expect(view().textContent).toContain('Ligne sans demande Sens')
    button('← Retour à la liste').click()
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2'])
  })
})

describe('the state of a row, read at its selection (owner 12-11: a handled request never offers « Résoudre »)', () => {
  const handled = { status: 'resolved', requestKey: null, unhandledCount: 0 }
  const rows = { lookup: (b) => json(200, { state: 'ok', botId: 'bot-1', conversationId: `conv-${b.row}` }) }

  it('a handled request ⇒ « Ouvrir » and « Plus rien à traiter pour ce client. », no « Résoudre le fil… »', async () => {
    const { port, s } = await open({ locate: (cid) => located(cid, item(9, handled)) })
    await detail(port)
    expect(view().querySelector('h2').textContent).toBe(T.request(9))
    expect(view().querySelector('a').textContent).toBe('Ouvrir')
    expect(view().querySelector('a').getAttribute('href')).toBe('https://app.sens-ai.biz/inbox?c=conv-9')
    expect(view().textContent).toContain('Plus rien à traiter pour ce client.')
    expect(button('Résoudre le fil…')).toBeUndefined()
    expect(button('← Retour à la liste')).toBeDefined()
    expect(s.calls('locate')).toHaveLength(1)
  })

  it('a request still to handle ⇒ « Résoudre le fil… », which reads the thread again at the click', async () => {
    const { port, s } = await open()
    await detail(port)
    expect(s.calls('locate')).toHaveLength(1)
    expect(view().textContent).not.toContain('État non vérifié')
    button('Résoudre le fil…').click()
    await flush()
    expect(s.calls('locate')).toHaveLength(2)
    expect(view().textContent).toContain('Résoudre le fil de Client 9 (…09) ?')
  })

  it('a thread of another agent, selected from the list ⇒ « Ligne sans demande Sens Ai » under the list, which stays (plan §7 n° 4)', async () => {
    const { port } = await open({ locate: (cid) => located(cid, item(9, { botId: 'bot-2' })) })
    await detail(port)
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(view().textContent).toContain('Ligne sans demande Sens')
    expect(button('Résoudre le fil…')).toBeUndefined()
  })

  it('a thread of another agent, selected from a detail ⇒ « Ligne sans demande Sens Ai », no action', async () => {
    const { port } = await open({ ...rows, locate: (cid) => located(cid, cid === 'conv-10' ? item(10, { botId: 'bot-2' }) : item(9)) })
    await detail(port)
    await detail(port, 'A10')
    expect(view().textContent).toContain('Ligne sans demande Sens')
    expect(view().querySelector('a')).toBeNull()
    expect(button('Résoudre le fil…')).toBeUndefined()
    expect(button('← Retour à la liste')).toBeDefined()
  })

  it('a thread taken by another operator, for an account that cannot reassign ⇒ « Ouvrir » and why, no « Résoudre le fil… »', async () => {
    const { port } = await open({ locate: (cid) => located(cid, item(9, { assignedToUserId: 'u-2' })) })
    await detail(port)
    expect(view().querySelector('a').textContent).toBe('Ouvrir')
    expect(view().textContent).toContain('pris en charge par un autre conseiller')
    expect(button('Résoudre le fil…')).toBeUndefined()
  })

  it('no action is shown before the read answers: « Résoudre le fil… » never appears then vanishes', async () => {
    let answer
    const { port } = await open({ ...rows, locate: (cid) => (cid === 'conv-10' ? new Promise((r) => { answer = () => r(located(cid, item(10, handled))) }) : located(cid, item(9))) })
    await detail(port)
    expect(button('Résoudre le fil…')).toBeDefined()
    await detail(port, 'A10')
    expect(button('Résoudre le fil…')).toBeUndefined()
    expect(view().querySelector('a')).toBeNull()
    answer()
    await flush()
    expect(view().querySelector('h2').textContent).toBe(T.request(10))
    expect(view().textContent).toContain('Plus rien à traiter pour ce client.')
    expect(button('Résoudre le fil…')).toBeUndefined()
  })

  it('another row selected while the state is read ⇒ the late answer is never shown', async () => {
    let answer
    const { port } = await open({ ...rows, locate: (cid) => (cid === 'conv-9' ? new Promise((r) => { answer = () => r(located(cid, item(9, handled))) }) : located(cid, item(10))) })
    await detail(port)
    await detail(port, 'A10')
    answer()
    await flush()
    expect(view().querySelector('h2').textContent).toBe(T.request(10))
    expect(view().textContent).not.toContain('Plus rien à traiter')
  })

  it.each([
    ['a 429', () => json(429, {})],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a 404', () => json(404, {})],
  ])('%s on that read ⇒ « État non vérifié. » with « Ouvrir » and « Résoudre le fil… », which reads at the click', async (_l, locate) => {
    const { port } = await open({ locate })
    await detail(port)
    expect(view().querySelector('a').textContent).toBe('Ouvrir')
    expect(button('Résoudre le fil…')).toBeDefined()
    expect(view().textContent).toContain('État non vérifié.')
    expect(view().querySelector('p[role=status]').className).toBe('muted')
  })

  it('a 401 on that read ⇒ signed out with « Session expirée »', async () => {
    const { port } = await open({ locate: () => json(401, {}) })
    await detail(port)
    expect(view().querySelector('input[type=password]')).not.toBeNull()
    expect(view().textContent).toContain('Session expirée')
  })

  it('one locator: a selection while a click’s read is pending reads nothing and says « État non vérifié. »', async () => {
    let n9 = 0
    const { port, s } = await open({ ...rows, locate: (cid) => (cid === 'conv-9' ? (++n9 === 1 ? located(cid, item(9)) : new Promise(() => {})) : located(cid, item(Number(cid.split('-')[1]), handled))) })
    await detail(port)
    button('Résoudre le fil…').click() // its read at the click never answers: the locator is held
    await flush()
    await detail(port, 'A10')
    expect(s.calls('locate').map(([u]) => new URL(String(u)).searchParams.get('conversation_id'))).toEqual(['conv-9', 'conv-9'])
    expect(view().querySelector('h2').textContent).toBe(T.request(10))
    expect(button('Résoudre le fil…')).toBeDefined() // the detail that reads at the click
    expect(view().textContent).toContain('État non vérifié.')
    await vi.advanceTimersByTimeAsync(10000) // the held read is cut: the locator is free again
    await detail(port, 'A11')
    expect(s.calls('locate')).toHaveLength(3)
    expect(view().textContent).toContain('Plus rien à traiter pour ce client.')
  })

  it('a state read in flight holds the one locator: a list’s final click meanwhile is told a check is under way, then goes through', async () => {
    const { port, s } = await open({ locate: (cid) => (cid === 'conv-9' ? new Promise(() => {}) : located(cid, item(1))) })
    port.push(sel('A9')) // from the list: the list stays while the row is looked up and its state read
    await vi.advanceTimersByTimeAsync(600)
    await listConfirmYes(1)
    expect(s.calls('locate').map(([u]) => new URL(String(u)).searchParams.get('conversation_id'))).toEqual(['conv-9'])
    expect(view().textContent).toContain('Une vérification est déjà en cours')
    expect(s.calls('resolve')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10000)
    yes().click()
    await flush()
    expect(s.calls('resolve')).toHaveLength(1)
  })

  it('a state read that never answers is cut at 10 s ⇒ the detail that reads at the click', async () => {
    const { port } = await open({ locate: () => new Promise(() => {}) })
    await detail(port)
    expect(button('Résoudre le fil…')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10000)
    expect(view().querySelector('h2').textContent).toBe(T.request(9))
    expect(button('Résoudre le fil…')).toBeDefined()
    expect(view().textContent).toContain('État non vérifié.')
  })

  it('every recognised row is checked, 10 a minute (the lookup cap): past it the row says why, never an unchecked « Résoudre le fil… »', async () => {
    const { port, s } = await open({ ...rows, locate: (cid) => located(cid, item(Number(cid.split('-')[1]), handled)) })
    for (let r = 9; r <= 18; r++) {
      await detail(port, `A${r}`)
      expect(view().textContent).toContain('Plus rien à traiter pour ce client.')
    }
    expect(s.calls('locate')).toHaveLength(10)
    await detail(port, 'A19')
    expect(s.calls('lookup')).toHaveLength(10)
    expect(s.calls('locate')).toHaveLength(10)
    expect(view().textContent).toContain(T.tooMany)
    expect(button('Résoudre le fil…')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60000)
    await detail(port, 'A20')
    expect(s.calls('locate')).toHaveLength(11)
    expect(view().textContent).toContain('Plus rien à traiter pour ce client.')
  })
})

describe('« Résoudre le fil… » from a detail: one read names the client and decides on the unhandled requests', () => {
  async function opened(locate) {
    let n = 0
    const r = await open({ locate: (cid, init) => (++n === 1 ? located(cid, item(9)) : locate(cid, init)) })
    await detail(r.port)
    button('Résoudre le fil…').click()
    await flush()
    return r
  }

  it('a resolved thread with a request accepted after its resolution is offered: decided on unhandledCount, never on status', async () => {
    await opened((cid) => located(cid, item(9, { status: 'resolved' })))
    expect(view().textContent).toContain('Résoudre le fil de Client 9 (…09) ?')
  })

  it('an open thread with nothing left to handle ⇒ « Plus rien à traiter pour ce client. », no confirmation', async () => {
    await opened((cid) => located(cid, item(9, { status: 'escalated', requestKey: null, unhandledCount: 0 })))
    expect(view().textContent).toContain('Plus rien à traiter pour ce client.')
    expect(yes()).toBeNull()
    expect(button('Résoudre le fil…')).toBeUndefined() // a handled request offers no resolve button (owner 12-11)
    expect(view().querySelector('a').textContent).toBe('Ouvrir')
  })

  it('a thread of another agent ⇒ « Ligne sans demande Sens Ai », no confirmation', async () => {
    await opened((cid) => located(cid, item(9, { botId: 'bot-2' })))
    expect(view().textContent).toContain('Ligne sans demande Sens')
    expect(yes()).toBeNull()
  })

  it('a thread taken by another operator, for an account that cannot reassign ⇒ not offered', async () => {
    await opened((cid) => located(cid, item(9, { assignedToUserId: 'u-2' })))
    expect(view().textContent).toContain('pris en charge par un autre conseiller')
    expect(yes()).toBeNull()
    expect(button('Résoudre le fil…')).toBeUndefined()
  })

  it('a 401 on that read ⇒ signed out with « Session expirée »', async () => {
    await opened(() => json(401, {}))
    expect(view().querySelector('input[type=password]')).not.toBeNull()
    expect(view().textContent).toContain('Session expirée')
  })

  it('another row selected while the thread is read ⇒ the late answer is never shown', async () => {
    let answer
    const { port } = await opened((cid) => new Promise((r) => { answer = () => r(located(cid, item(9))) }))
    port.push(sel('A10'))
    answer()
    await flush()
    expect(view().textContent).not.toContain('Résoudre le fil de')
  })

  it('a client known only by an e-mail (the inbox shows it as the name) ⇒ no « (…fr) » repeating its end (live test 12-10)', async () => {
    await opened((cid) => located(cid, item(9, { displayName: 'jean@x.fr', strongIdentifier: 'jean@x.fr' })))
    expect(view().textContent).toContain('Résoudre le fil de jean@x.fr ?')
    expect(view().textContent).not.toContain('(…fr)')
  })

  it('« Annuler » goes back to the detail', async () => {
    await opened((cid) => located(cid, item(9)))
    button('Annuler').click()
    await flush()
    expect(view().querySelector('h2').textContent).toBe('Demande Sens Ai — ligne 9')
    expect(view().textContent).not.toContain('État non vérifié') // checked at the click just before
  })
})

// --- the final click -----------------------------------------------------------------------------------------------------

const CHANGES = [
  ['another thread (a merge)', { threadId: 'thr-77' }],
  ['taken by an operator', { assignedToUserId: 'u-2' }],
  ['a new message', { threadLastMsgAt: T0 + 100 }],
  ['a newer request', { requestKey: 'conv-1/2' }],
  ['one more unhandled request (a merge, or the same second)', { unhandledCount: 2 }],
  ['one more message in the same second (§8 n° 2)', { messagesCount: 4 }],
]

describe('the final click from the list: one read again, six comparisons, at most one POST', () => {
  it.each(CHANGES)('%s since the list ⇒ « Ce client a écrit… », no POST, back to a list read again', async (_l, o) => {
    const { s } = await open({ locate: (cid) => located(cid, item(1, o)) })
    await listConfirmYes(1)
    expect(s.calls('locate').map(([u]) => String(u))).toEqual(['https://api.sens-ai.work/api/inbox?conversation_id=conv-1'])
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).toContain('Ce client a écrit, ou a été pris en charge, depuis')
    expect(names()).toEqual(['Client 1', 'Client 2'])
    await vi.advanceTimersByTimeAsync(15000)
    expect(s.calls('list')).toHaveLength(2)
  })

  it('the outcome survives the re-read it triggers (last read > 15 s old); the next « Actualiser » replaces it', async () => {
    const { s } = await open({ locate: (cid) => located(cid, item(1, { messagesCount: 4 })) })
    await vi.advanceTimersByTimeAsync(20000)
    await listConfirmYes(1)
    expect(s.calls('list')).toHaveLength(2) // the re-read ran at once
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(view().textContent).toContain('Ce client a écrit, ou a été pris en charge, depuis')
    button('Actualiser').click()
    expect(view().textContent).not.toContain('Ce client a écrit')
    await vi.advanceTimersByTimeAsync(15000)
    expect(s.calls('list')).toHaveLength(3)
    expect(view().textContent).not.toContain('Actualisation…')
  })

  it('« Fil résolu. » stays through a 60 s read; a failed one adds « non actualisée » to it; the next success shows it alone again', async () => {
    let n = 0
    const { s } = await open({ list: () => (++n === 3 ? json(503, {}) : json(200, page(n === 1 ? [item(1), item(2)] : [item(2)]))) })
    await listConfirmYes(1)
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.calls('list')).toHaveLength(2)
    expect(view().querySelector('[role=status]').textContent).toBe('Fil résolu.')
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.calls('list')).toHaveLength(3)
    expect(view().querySelector('[role=status]').textContent).toBe('Fil résolu. Liste non actualisée.')
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.calls('list')).toHaveLength(4)
    expect(view().querySelector('[role=status]').textContent).toBe('Fil résolu.')
  })

  it('the last client resolved, then repeated 429s while a new request arrives: « non actualisée » is shown each time (Codex P2)', async () => {
    let n = 0
    const { s } = await open({ list: () => (++n === 2 || n === 3 ? json(429, { code: 'rate_limited' }) : json(200, page(n === 1 ? [item(1)] : [item(3)]))) })
    await listConfirmYes(1)
    expect(view().textContent).toContain('Rien à traiter.')
    for (const reads of [2, 3]) {
      await vi.advanceTimersByTimeAsync(60000)
      expect(s.calls('list')).toHaveLength(reads)
      expect(view().querySelector('[role=status]').textContent).toBe(`Fil résolu. ${T.notRefreshedRate}`)
      expect(view().textContent).toContain('Rien à traiter.')
    }
    await vi.advanceTimersByTimeAsync(60000)
    expect(names()).toEqual(['Client 3'])
    expect(view().querySelector('[role=status]').textContent).toBe('Fil résolu.')
  })

  it('a list read in flight answered after a 200: the client just resolved stays gone; a later read may list it again', async () => {
    let answer
    let n = 0
    const { s } = await open({ list: () => (++n === 2 ? new Promise((r) => { answer = r }) : json(200, page([item(1), item(2)]))) })
    await vi.advanceTimersByTimeAsync(60000) // the 60 s read is in flight
    await listConfirmYes(1)
    expect(s.calls('resolve')).toHaveLength(1)
    expect(names()).toEqual(['Client 2'])
    answer(json(200, page([item(1), item(2)]))) // read before the resolve was written
    await flush()
    expect(names()).toEqual(['Client 2'])
    await vi.advanceTimersByTimeAsync(60000) // started after the 200: a new request of that client is shown
    expect(s.calls('list')).toHaveLength(3)
    expect(names()).toEqual(['Client 1', 'Client 2'])
  })

  it('unchanged ⇒ one POST for that thread of that agent, only after the read; the client leaves the list at once', async () => {
    const { s } = await open()
    resolveOf(2).click()
    await flush()
    expect(s.calls('locate')).toHaveLength(0) // the confirmation names the client from the list
    yes().click()
    await flush()
    expect(s.calls('locate')).toHaveLength(1)
    expect(s.calls('resolve').map(([u, i]) => [new URL(String(u)).pathname, i.method])).toEqual([['/api/bots/bot-1/contact-threads/thr-2/resolve', 'POST']])
    expect(names()).toEqual(['Client 1'])
  })

  it('an older runtime’s locator (no requestKey, no unhandledCount) never lets a POST through (H1)', async () => {
    const { s } = await open({ locate: (cid) => { const { requestKey, unhandledCount, ...old } = item(1); return located(cid, old) } })
    await listConfirmYes(1)
    expect(s.calls('resolve')).toHaveLength(0)
  })

  it.each([
    ['a 503', () => json(503, {})],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['no answer within 10 s', () => new Promise(() => {})],
  ])('an unknown outcome (%s) ⇒ the confirmation closes, the list is read again, never a second POST', async (_l, answer) => {
    const { s } = await open({ resolve: answer })
    await listConfirmYes(1)
    await vi.advanceTimersByTimeAsync(10000)
    expect(s.calls('resolve')).toHaveLength(1)
    expect(view().textContent).toContain('n’a pas pu être confirmée')
    expect(yes()).toBeNull()
    await vi.advanceTimersByTimeAsync(15000)
    expect(s.calls('list')).toHaveLength(2)
    expect(s.calls('resolve')).toHaveLength(1)
  })

  it('a refusal (409, taken meanwhile) ⇒ the runtime’s sentence, back to the list read again, no second POST', async () => {
    const { s } = await open({ resolve: () => json(409, { error: 'Ce fil vient d’être pris en charge par un autre conseiller' }) })
    await listConfirmYes(1)
    expect(view().textContent).toContain('Ce fil vient d’être pris en charge par un autre conseiller')
    expect(yes()).toBeNull()
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(s.calls('resolve')).toHaveLength(1)
  })

  it('a 401 at the POST ⇒ signed out', async () => {
    await open({ resolve: () => json(401, {}) })
    await listConfirmYes(1)
    expect(view().textContent).toContain('Session expirée')
  })

  it('a read that fails (429) resolves nothing and lets the receptionist click again', async () => {
    const answers = [json(429, {}), null]
    const { s } = await open({ locate: (cid) => answers.shift() ?? located(cid, item(1)) })
    await listConfirmYes(1)
    expect(s.calls('resolve')).toHaveLength(0)
    expect(yes().disabled).toBe(false)
    yes().click()
    await flush()
    expect(s.calls('resolve')).toHaveLength(1)
  })
})

describe('one locator in flight, bounded at 10 s (plan §8 n° 3)', () => {
  it('a final click while a detail’s read is pending is refused, then allowed once that read is cut at 10 s', async () => {
    let n9 = 0
    const { port, s } = await open({ locate: (cid) => (cid === 'conv-9' ? (++n9 === 1 ? located(cid, item(9)) : new Promise(() => {})) : located(cid, item(1))) })
    await detail(port)
    button('Résoudre le fil…').click() // the detail's read at the click never answers
    await flush()
    button('← Retour à la liste').click()
    await flush()
    await listConfirmYes(1)
    expect(s.calls('locate')).toHaveLength(2)
    expect(view().textContent).toContain('Une vérification est déjà en cours')
    expect(yes().disabled).toBe(false)
    await vi.advanceTimersByTimeAsync(10000)
    yes().click()
    await flush()
    expect(s.calls('locate')).toHaveLength(3)
    expect(s.calls('resolve')).toHaveLength(1)
  })

  it('a frozen body of the final read is cut at 10 s: nothing resolved, the locator free again', async () => {
    let frozen = true
    const { s } = await open({ locate: (cid) => (frozen ? { status: 200, json: () => new Promise(() => {}) } : located(cid, item(1))) })
    await listConfirmYes(1)
    await vi.advanceTimersByTimeAsync(10000)
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).toContain('Connexion impossible')
    frozen = false
    yes().click()
    await flush()
    expect(s.calls('resolve')).toHaveLength(1)
  })

  it('a sign-out while the final read is pending: nothing resolved, the late answer changes nothing', async () => {
    let answer
    const { env, s } = await open({ locate: (cid) => new Promise((r) => { answer = () => r(located(cid, item(1))) }) })
    await listConfirmYes(1)
    await env.chrome.storage.session.remove('token')
    await flush()
    answer()
    await flush()
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().querySelector('form')).not.toBeNull()
  })
})

describe('the final click from a detail: the sheet’s selection, then the same read and comparisons (owner choice B, §7 n° 3)', () => {
  async function confirmShownThenYes(h = {}) {
    const { env, s, port } = await open(h)
    await detail(port)
    button('Résoudre le fil…').click()
    await flush()
    expect(view().textContent).toContain('Client 9 (…09)') // a real name keeps the identifier's masked end
    yes().click()
    await flush()
    const check = port.posted.find((m) => m.type === 'check')
    return { env, s, port, check }
  }

  it('the same row still selected (another cell of it) ⇒ read again, then resolved, and only after the sheet answered', async () => {
    const { s, port, check } = await confirmShownThenYes()
    expect(check).toBeDefined()
    expect(s.calls('locate')).toHaveLength(2)
    expect(s.calls('resolve')).toHaveLength(0)
    port.push({ type: 'checked', id: check.id, spreadsheetId: SID, gid: 7, nameBox: 'D9' })
    await flush()
    expect(s.calls('locate')).toHaveLength(3)
    expect(s.calls('resolve').map(([u]) => new URL(String(u)).pathname)).toEqual(['/api/bots/bot-1/contact-threads/thr-9/resolve'])
    expect(view().textContent).toContain('Fil résolu.')
    expect(button('← Retour à la liste')).toBeDefined()
  })

  it.each(CHANGES)('%s since the confirmation opened ⇒ « Ce client a écrit… », no POST, back to the list', async (_l, o) => {
    const reads = [item(9), item(9), item(9, o)]
    const { s, port, check } = await confirmShownThenYes({ locate: (cid) => located(cid, reads.shift()) })
    port.push({ type: 'checked', id: check.id, spreadsheetId: SID, gid: 7, nameBox: 'A9' })
    await flush()
    expect(s.calls('locate')).toHaveLength(3)
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).toContain('Ce client a écrit, ou a été pris en charge, depuis')
    expect(names()).toEqual(['Client 1', 'Client 2'])
  })

  it.each([
    ['another row of the tab', { spreadsheetId: SID, gid: 7, nameBox: 'A10' }],
    ['the same row of another tab', { spreadsheetId: SID, gid: 8, nameBox: 'A9' }],
    ['several rows', { spreadsheetId: SID, gid: 7, nameBox: 'A9:A10' }],
    ['the same row and tab of another spreadsheet', { spreadsheetId: '2xyzPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC', gid: 7, nameBox: 'A9' }],
  ])('%s, not yet polled ⇒ nothing resolved, the receptionist is told', async (_label, now) => {
    const { s, port, check } = await confirmShownThenYes()
    port.push({ type: 'checked', id: check.id, ...now })
    await flush()
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).toContain('rien n’a été résolu')
    expect(yes().disabled).toBe(false)
    expect(button('Annuler').disabled).toBe(false)
  })

  it('the poll moved the panel to another row before the answer came: even a matching answer resolves nothing', async () => {
    const { s, port, check } = await confirmShownThenYes()
    port.push(sel('A10'))
    port.push({ type: 'checked', id: check.id, spreadsheetId: SID, gid: 7, nameBox: 'A9' }) // back on row 9 meanwhile
    await flush()
    expect(s.calls('locate')).toHaveLength(2) // the selection's and the confirmation's reads: not even read again
    expect(s.calls('resolve')).toHaveLength(0)
  })

  it('an answer to another check id is ignored; the right one resolves', async () => {
    const { s, port, check } = await confirmShownThenYes()
    port.push({ type: 'checked', id: check.id + 1, spreadsheetId: SID, gid: 7, nameBox: 'A9' })
    await flush()
    expect(s.calls('resolve')).toHaveLength(0)
    port.push({ type: 'checked', id: check.id, spreadsheetId: SID, gid: 7, nameBox: 'A9' })
    await flush()
    expect(s.calls('resolve')).toHaveLength(1)
  })

  it('the sheet’s port closes, or the receptionist signs out, while waiting ⇒ nothing resolved', async () => {
    const a = await confirmShownThenYes()
    a.port.drop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(a.s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).toContain('Ouvrez votre registre')
    const b = await confirmShownThenYes()
    await b.env.chrome.storage.session.remove('token')
    await flush()
    b.port.push({ type: 'checked', id: b.check.id, spreadsheetId: SID, gid: 7, nameBox: 'A9' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(b.s.calls('resolve')).toHaveLength(0)
    expect(view().querySelector('form')).not.toBeNull()
  })

  it('no answer from the sheet ⇒ nothing resolved; a late answer to that check changes nothing', async () => {
    const { s, port, check } = await confirmShownThenYes()
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.calls('resolve')).toHaveLength(0)
    expect(view().textContent).toContain('rien n’a été résolu')
    port.push({ type: 'checked', id: check.id, spreadsheetId: SID, gid: 7, nameBox: 'A9' })
    await flush()
    expect(s.calls('resolve')).toHaveLength(0)
  })
})


// --- callbacks L3d (plan 2026-12-11 §5) --------------------------------------------------------------------------------

describe('callbacks L3d', () => {
  const ME = (o = {}) => () => json(200, { user: { firstName: 'Anne', callbackName: null, ...o } })
  const att = (o = {}) => ({ attemptId: 'att-1', threadId: 'thr-1', requestKey: 'conv-1/1', state: 'queued', outcome: null, endedAt: null, mine: true, closeReason: null, ...o })
  const CB = (attempts = [], o = {}) => () => json(200, { available: true, attempts, ...o })
  const LIST = () => json(200, page([item(1, { callbackNumber: true }), item(2)]))
  const li = (n) => items().find((x) => x.querySelector('.name').textContent === `Client ${n}`)
  /** A deliberate click: past the 0.5 s after a render during which « Ajouter à ma file » ignores clicks (Codex r1 #1). */
  const press = async (b) => { await vi.advanceTimersByTimeAsync(600); b.click() }
  const text = () => view().textContent

  it('available: « Ajouter à ma file » on a request with a number, « pas de numéro » otherwise, the name the call says', async () => {
    const { s } = await open({ me: ME(), cbList: CB(), list: LIST })
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
    expect(button('Ajouter à ma file', li(2))).toBeUndefined()
    expect(li(2).textContent).toContain('pas de numéro')
    expect(text()).toContain('Rappels au nom de : Anne')
    expect(s.calls('cbList')[0][0]).toContain('botId=bot-1')
  })

  it('not available: no button, and the reason once at the head', async () => {
    const { s } = await open({ me: ME(), cbList: CB([], { available: false, reason: 'switch_off' }), list: LIST })
    expect(s.calls('me')).toHaveLength(0) // the name is read only once callbacks are on
    expect(button('Ajouter à ma file')).toBeUndefined()
    expect(text().split('Les rappels ne sont pas activés pour cet agent.').length - 1).toBe(1)
    expect(text()).not.toContain('Rappels au nom de')
  })

  it('« Ajouter à ma file » queues the request: POST {botId, requestKey}, « Dans ma file » with « Retirer », her queue counted', async () => {
    const { s } = await open({ me: ME(), cbList: CB(), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await addToQueue(() => button('Ajouter à ma file', li(1))) // 0.5.0: through the form, its default goal
    expect(s.calls('cbAdd').map(([, init]) => JSON.parse(init.body))).toEqual([{ botId: 'bot-1', requestKey: 'conv-1/1', prepare: true }])
    expect(li(1).textContent).toContain('Dans ma file')
    expect(button('Retirer', li(1))).toBeTruthy()
    expect(button('Ajouter à ma file', li(1))).toBeUndefined()
    expect(text()).toContain('Rappel de Client 1 ajouté à votre file.')
    expect(text()).toContain('Ma file (1)')
  })

  it('a refusal shows the server sentence and queues nothing', async () => {
    await open({ me: ME(), cbList: CB(), list: LIST, cbAdd: () => json(422, { error: 'Ce numéro a atteint sa limite de rappels pour aujourd’hui', code: 'client_cap' }) })
    await addToQueue(() => button('Ajouter à ma file', li(1)))
    expect(text()).toContain('Ce numéro a atteint sa limite de rappels pour aujourd’hui')
    expect(li(1).textContent).not.toContain('Dans ma file')
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
  })

  it('an unknown outcome (503) says so and asks the list again — never a second POST by itself', async () => {
    const { s } = await open({ me: ME(), cbList: CB(), list: LIST, cbAdd: () => json(503, {}) })
    await addToQueue(() => button('Ajouter à ma file', li(1)))
    expect(text()).toContain('L’ajout du rappel n’a pas pu être confirmé')
    await vi.advanceTimersByTimeAsync(16000)
    expect(s.calls('cbList').length).toBe(2)
    expect(s.calls('cbAdd').length).toBe(1)
  })

  it('« Retirer » only on her own queued callback; another receptionist’s is « Dans la file d’une collègue »; a call in progress has no button', async () => {
    const attempts = [att(), att({ attemptId: 'att-2', threadId: 'thr-2', mine: false }), att({ attemptId: 'att-3', threadId: 'thr-3', state: 'in_call' })]
    await open({ me: ME(), cbList: CB(attempts), list: () => json(200, page([item(1, { callbackNumber: true }), item(2, { callbackNumber: true }), item(3, { callbackNumber: true })])) })
    expect(button('Retirer', li(1))).toBeTruthy()
    expect(li(2).textContent).toContain('Dans la file d’une collègue')
    expect(button('Retirer', li(2))).toBeUndefined()
    expect(li(3).textContent).toContain('Appel en cours')
    expect(button('Ajouter à ma file', li(3))).toBeUndefined()
    expect(button('Retirer', li(3))).toBeUndefined()
    expect(text()).toContain('Ma file (2)')
  })

  it('« Retirer » withdraws it (DELETE) and « Ajouter à ma file » is back; a 404 says the call may have left', async () => {
    const { s } = await open({ me: ME(), cbList: CB([att()]), list: LIST, cbDel: () => new Response(null, { status: 204 }) })
    await press(button('Retirer', li(1)))
    await flush()
    expect(s.calls('cbDel')[0][0]).toContain('/api/callbacks/att-1')
    expect(text()).toContain('Rappel de Client 1 retiré de votre file.')
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
    const second = await open({ me: ME(), cbList: CB([att()]), list: LIST, cbDel: () => json(404, {}) })
    await press(button('Retirer', li(1)))
    await flush()
    expect(view().textContent).toContain('Ce rappel n’est plus en file')
    expect(second.s.calls('cbDel').length).toBe(1)
  })

  it('a closed callback shows its outcome and time, and « Ajouter à ma file » again', async () => {
    const endedAt = Math.floor(Date.now() / 1000) - 60
    await open({ me: ME(), cbList: CB([att({ state: 'closed', outcome: 'reached', endedAt })]), list: LIST })
    expect(li(1).textContent).toMatch(/Rappelé à \d\d:\d\d : Joint/)
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
  })

  it('a list read begun before « Ajouter à ma file » does not bring the button back', async () => {
    let release
    let n = 0
    const { s } = await open({
      me: ME(), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }),
      cbList: () => (++n === 1 ? json(200, { available: true, attempts: [] }) : new Promise((r) => { release = () => r(json(200, { available: true, attempts: [] })) })),
    })
    await vi.advanceTimersByTimeAsync(60000) // the scheduled read starts and waits on its callbacks part
    expect(s.calls('cbList').length).toBe(2)
    await addToQueue(() => button('Ajouter à ma file', li(1)))
    release()
    await flush()
    expect(li(1).textContent).toContain('Dans ma file')
  })

  it('the name: « modifier », an empty name ⇒ the establishment (PUT callbackName ""), an invalid one never leaves the panel', async () => {
    const { s } = await open({ me: ME(), cbList: CB(), list: LIST, meWrite: () => json(200, { ok: true }) })
    button('modifier').click()
    await flush()
    const input = view().querySelector('form input')
    input.value = 'M4rie'
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(text()).toContain('Nom invalide')
    expect(s.calls('meWrite').length).toBe(0)
    input.value = '  '
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(s.calls('meWrite').map(([, init]) => JSON.parse(init.body))).toEqual([{ callbackName: '' }])
    expect(text()).toContain('Rappels au nom de l’établissement')
    expect(view().querySelector('form')).toBeNull()
  })

  it('a server refusal of the name shows its sentence; a stored empty name reads « l’établissement »', async () => {
    await open({ me: ME(), cbList: CB(), list: LIST, meWrite: () => json(400, { error: 'Nom pour les rappels invalide (30 lettres au plus)' }) })
    button('modifier').click()
    await flush()
    view().querySelector('form input').value = 'Marie'
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(text()).toContain('Nom pour les rappels invalide (30 lettres au plus)')
    await open({ me: ME({ callbackName: '' }), cbList: CB(), list: LIST })
    expect(view().textContent).toContain('Rappels au nom de l’établissement')
  })

  it('a background read while the name is edited keeps the form and what is typed', async () => {
    await open({ me: ME(), cbList: CB(), list: LIST })
    button('modifier').click()
    await flush()
    view().querySelector('form input').value = 'Mar'
    await vi.advanceTimersByTimeAsync(60000)
    expect(view().querySelector('form input').value).toBe('Mar')
  })

  it('review r1 #1: the name form closes when the list is left; a write’s outcome shows even while the form is open', async () => {
    const { port } = await open({ me: ME(), cbList: CB(), list: LIST, lookup: () => json(200, { state: 'ok', botId: 'bot-1', conversationId: 'conv-1' }) })
    button('modifier').click()
    await flush()
    port.push(sel('A5'))
    await vi.advanceTimersByTimeAsync(700)
    button('← Retour à la liste').click()
    await flush()
    expect(view().querySelector('form')).toBeNull()
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
  })

  it('Codex r1 #3: while the name is edited, « Ajouter à ma file » and « Retirer » are off (editing and calling one after the other)', async () => {
    const { s: srv } = await open({ me: ME(), cbList: CB([att({ threadId: 'thr-2', requestKey: 'conv-2/1' })]), list: () => json(200, page([item(1, { callbackNumber: true }), item(2)])), cbAdd: () => json(201, { attemptId: 'att-7' }) })
    button('modifier').click()
    await flush()
    expect(button('Ajouter à ma file', li(1)).disabled).toBe(true)
    expect(button('Retirer', li(2)).disabled).toBe(true)
    await press(button('Ajouter à ma file', li(1)))
    await flush()
    expect(srv.calls('cbAdd')).toHaveLength(0)
  })

  it('review r1 #3: a failed /me read is asked again at the next callbacks read', async () => {
    let n = 0
    const { s } = await open({ me: () => (++n === 1 ? json(503, {}) : json(200, { user: { firstName: 'Anne', callbackName: null } })), cbList: CB(), list: LIST })
    expect(text()).not.toContain('Rappels au nom de')
    await vi.advanceTimersByTimeAsync(60000)
    expect(s.calls('me')).toHaveLength(2)
    expect(text()).toContain('Rappels au nom de : Anne')
  })

  it('review r1 #6: a 429 on « Ajouter à ma file » speaks of callbacks, not searches; nothing was written: the form stays', async () => {
    await open({ me: ME(), cbList: CB(), list: LIST, cbAdd: () => json(429, {}) })
    await addToQueue(() => button('Ajouter à ma file', li(1)), { goal: 'follow_up', note: 'Demander si le séjour s’est bien passé' })
    expect(text()).toContain('Trop de demandes de rappel, patientez une minute.')
    expect(addForm().querySelector('textarea').value).toBe('Demander si le séjour s’est bien passé')
    expect(button('Ajouter', addForm()).disabled).toBe(false)
  })

  it('Codex r1 #1: a click in the 0.5 s after a render is ignored (a row the list moved under the cursor)', async () => {
    const { s: srv } = await open({ me: ME(), cbList: CB(), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await vi.advanceTimersByTimeAsync(60000) // the scheduled read draws the rows again, just now
    button('Ajouter à ma file', li(1)).click() // at once, on the redrawn row
    await flush()
    expect(addForm()).toBeNull()
    expect(srv.calls('cbAdd')).toHaveLength(0)
    await addToQueue(() => button('Ajouter à ma file', li(1)))
    expect(srv.calls('cbAdd')).toHaveLength(1)
  })

  it('Codex r1 #2: two of her queued callbacks on one (merged) thread each get « Retirer »', async () => {
    const attempts = [att({ attemptId: 'att-1', mine: false }), att({ attemptId: 'att-2', requestKey: 'conv-9/1' }), att({ attemptId: 'att-3', requestKey: 'conv-8/1' })]
    await open({ me: ME(), cbList: CB(attempts), list: LIST })
    expect([...li(1).querySelectorAll('button')].filter((b) => b.textContent === 'Retirer')).toHaveLength(2)
  })

  it('Codex r1 #4 / #5 (name): an uncertain save reads /me again; a second save waits for the first', async () => {
    let resolveFirst
    let n = 0
    const { s: srv } = await open({
      me: () => json(200, { user: { firstName: 'Anne', callbackName: n >= 2 ? 'Emma' : null } }), cbList: CB(), list: LIST,
      meWrite: () => (++n === 1 ? new Promise((r) => { resolveFirst = () => r(json(503, {})) }) : json(200, { ok: true })),
    })
    button('modifier').click()
    await flush()
    view().querySelector('form input').value = 'Marie'
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    button('Annuler').click()
    await flush()
    button('modifier').click()
    await flush()
    expect(view().querySelector('form button[type=submit]').disabled).toBe(true) // the first save is still pending
    view().querySelector('form input').value = 'Emma'
    view().querySelector('form').dispatchEvent(new Event('submit', { cancelable: true })) // Enter in the field
    await flush()
    expect(srv.calls('meWrite')).toHaveLength(1)
    resolveFirst()
    await flush()
    expect(srv.calls('me')).toHaveLength(2) // uncertain ⇒ /me read again
  })

  it('Codex r1 #5 (queue): a withdrawal acknowledged after a read replaced the list updates the attempt shown', async () => {
    let releaseDel
    let reads = 0
    const { s: srv } = await open({
      me: ME(), list: LIST, cbList: () => { reads++; return json(200, { available: true, attempts: [att()] }) },
      cbDel: () => new Promise((r) => { releaseDel = () => r(new Response(null, { status: 204 })) }),
    })
    await vi.advanceTimersByTimeAsync(54000)
    await press(button('Retirer', li(1))) // the DELETE leaves ~5 s before the scheduled read (within its own 10 s)
    await vi.advanceTimersByTimeAsync(5500) // the scheduled read (60 s) completes while the DELETE waits: a new attempts list
    expect(reads).toBe(2)
    releaseDel()
    await flush()
    expect(li(1).textContent).not.toContain('Dans ma file')
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
    expect(srv.calls('cbDel')).toHaveLength(1)
  })

  it('Codex r1 #5 (queue): a 201 for an attempt the read already shows adds no second one', async () => {
    let releaseAdd
    let releaseRead
    let added = false
    let reads = 0
    await open({
      me: ME(), list: LIST,
      cbList: () => (++reads === 1 ? json(200, { available: true, attempts: [] })
        : new Promise((r) => { releaseRead = () => r(json(200, { available: true, attempts: added ? [att({ attemptId: 'att-7' })] : [] })) })),
      cbAdd: () => { added = true; return new Promise((r) => { releaseAdd = () => r(json(201, { attemptId: 'att-7' })) }) },
    })
    await vi.advanceTimersByTimeAsync(60000) // the scheduled read starts and waits on its callbacks part
    expect(reads).toBe(2)
    await openAddForm(() => button('Ajouter à ma file', li(1))) // the form opens while it is in flight (none starts after)
    await vi.advanceTimersByTimeAsync(600)
    button('Ajouter', addForm()).click()
    await flush()
    releaseRead() // the read sees the committed attempt before the 201 arrives
    await flush()
    releaseAdd()
    await flush()
    expect(text()).toContain('Ma file (1)')
  })

  it('Codex r1 #6: a callbacks read refused 429 says the callbacks are not refreshed and holds the manual refresh', async () => {
    let n = 0
    const { s: srv } = await open({ me: ME(), list: LIST, cbList: () => (++n === 1 ? json(200, { available: true, attempts: [] }) : json(429, {})) })
    await vi.advanceTimersByTimeAsync(60000)
    expect(text()).toContain('Rappels non actualisés')
    button('Actualiser').click()
    await vi.advanceTimersByTimeAsync(20000)
    expect(srv.calls('cbList')).toHaveLength(2)
  })
})

// L3e (design 2026-12-13 v0.2 §3.1, owner 19:22): her queue « préparer puis lancer »
describe('callbacks L3e — her queue', () => {
  const ME = () => json(200, { user: { firstName: 'Anne', callbackName: null } })
  const att = (o = {}) => ({ attemptId: 'att-1', threadId: 'thr-1', requestKey: 'conv-1/1', state: 'queued', outcome: null, endedAt: null, mine: true,
    closeReason: null, launched: false, position: 1, ...o })
  const LIST = () => json(200, page([item(1, { callbackNumber: true }), item(2, { callbackNumber: true }), item(3, { callbackNumber: true })]))
  const text = () => view().textContent
  const queueRows = () => [...view().querySelectorAll('ol.queue li')].map((li) => li.querySelector('.name').textContent)
  const byLabel = (label, root = view()) => [...root.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label)
  const openQueue = async () => { button(text().match(/Ma file \(\d+\)/)[0]).click(); await flush() }
  // the queue's buttons are armed CALLBACK_CLICK_ARM_MS after each render (review r1 #1): a deliberate click comes later
  const press = async (find) => { await vi.advanceTimersByTimeAsync(600); find().click(); await flush() }
  const paused = [att(), att({ attemptId: 'att-2', threadId: 'thr-2', position: 2 }), att({ attemptId: 'att-9', threadId: 'thr-9', position: 3 })]

  it('« Ma file (n) — en pause » opens her queue: the clients in order, ↑ / ↓ at the ends off, « Lancer », never « Suspendre »', async () => {
    await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: paused }), list: LIST })
    expect(text()).toContain('Ma file (3) — en pause')
    await openQueue()
    expect(queueRows()).toEqual(['Client 1', 'Client 2', 'Client']) // beyond the loaded page: « Client »
    expect(text()).toContain('File en pause : lancez-la pour appeler.')
    expect(byLabel('Monter Client 1').disabled).toBe(true)
    expect(byLabel('Descendre Client').disabled).toBe(true)
    expect(button('Lancer')).toBeTruthy()
    expect(button('Suspendre')).toBeUndefined()
    button(T.back).click()
    await flush()
    expect(names()).toEqual(['Client 1', 'Client 2', 'Client 3'])
  })

  it('« Lancer »: POST launch {botId}, « File lancée. », then « Suspendre » and no « Lancer »', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: paused }), list: LIST,
      cbOp: () => json(200, { changed: 3 }) })
    await openQueue()
    await press(() => button('Lancer'))
    expect(s.calls('cbOp').map(([u, init]) => [new URL(u).pathname, JSON.parse(init.body)])).toEqual([['/api/callbacks/launch', { botId: 'bot-1' }]])
    expect(text()).toContain('File lancée.')
    expect(text()).toContain('File en cours')
    expect(button('Suspendre')).toBeTruthy()
    expect(button('Lancer')).toBeUndefined()
  })

  it('a live call is shown without any button; « Suspendre » stops the next ones only', async () => {
    const running = [att({ attemptId: 'live', state: 'in_call', launched: true }), att({ attemptId: 'att-2', threadId: 'thr-2', launched: true, position: 2 })]
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, running: true, attempts: running }), list: LIST,
      cbOp: () => json(200, { changed: 2 }) })
    await openQueue()
    const live = view().querySelector('p.live')
    expect(live.textContent).toBe('Appel en cours : Client 1')
    expect(live.querySelector('button')).toBeNull()
    expect(queueRows()).toEqual(['Client 2'])
    await press(() => button('Suspendre'))
    expect(new URL(s.calls('cbOp')[0][0]).pathname).toBe('/api/callbacks/suspend')
    expect(text()).toContain('File suspendue')
    expect(button('Lancer')).toBeTruthy()
    expect(view().querySelector('p.live').textContent).toBe('Appel en cours : Client 1') // the call in progress goes on
  })

  // 0.4.1 (design 2026-12-14 « rappels : traces » §2.3): the next call's estimate and her calls ended today
  const NEXT = { reason: 'next_tick', at: T0 + 60, label: 'Prochain appel vers 16 h 02' }
  const ended = (o = {}) => ({ attemptId: 'att-5', requestKey: 'conv-2/1', endedAt: T0, outcome: 'not_confirmed', closeReason: null, ...o })

  it('the queue says when the next call should leave (the server\'s estimate, as it wrote it)', async () => {
    const attempts = [att({ launched: true })]
    await open({ me: ME, cbList: () => json(200, { available: true, running: true, attempts, nextDial: NEXT, history: [] }), list: LIST })
    await openQueue()
    expect(view().querySelector('p.next-dial').textContent).toBe('Prochain appel vers 16 h 02')
  })

  it('her calls ended today, under the queue, each with its hang-up time and outcome, never a button; an unknown end says so', async () => {
    const history = [ended(), ended({ attemptId: 'att-6', requestKey: 'conv-1/1', outcome: 'unknown' }),
      ended({ attemptId: 'att-4', requestKey: 'conv-404/1', outcome: 'reached', closeReason: 'wants_human' })]
    await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: [], nextDial: null, history }), list: LIST })
    expect(text()).toContain('Ma file (0)')      // reachable with an empty queue
    await openQueue()
    const done = [...view().querySelectorAll('ol.history li')]
    expect(view().querySelector('h3').textContent).toBe('Terminés aujourd’hui')
    expect(done.map((li) => li.textContent)).toEqual([
      `Client 2Raccroché à ${T.when(T0)} — non confirmé`,
      'Client 1Fin inconnue',
      `ClientRaccroché à ${T.when(T0)} — joint — souhaite vous parler`,
    ])
    expect(done.some((li) => li.querySelector('button'))).toBe(false)
    expect(view().querySelector('p.next-dial')).toBeNull()
  })

  it('an older server (neither field): no next-call line, no history, the queue as before', async () => {
    await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: paused }), list: LIST })
    await openQueue()
    expect(view().querySelector('p.next-dial')).toBeNull()
    expect(view().querySelector('ol.history')).toBeNull()
    expect(queueRows()).toEqual(['Client 1', 'Client 2', 'Client'])
  })

  it('« Vider la file » asks first; « Non » sends nothing; « Oui » clears the calls to come, the live call stays', async () => {
    const attempts = [att({ attemptId: 'live', state: 'dialing', launched: true }), att({ attemptId: 'att-2', threadId: 'thr-2', launched: true, position: 2 })]
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, running: true, attempts }), list: LIST, cbOp: () => json(200, { changed: 1 }) })
    await openQueue()
    await press(() => button('Vider la file'))
    expect(text()).toContain('Retirer l’appel à venir de votre file ? L’appel en cours continue.')
    await press(() => button('Non'))
    expect(s.calls('cbOp')).toHaveLength(0)
    await press(() => button('Vider la file'))
    expect(view().querySelector('.confirm button.danger').textContent).toBe('Oui, vider')
    await press(() => view().querySelector('.confirm button.danger'))
    expect(new URL(s.calls('cbOp')[0][0]).pathname).toBe('/api/callbacks/clear')
    expect(queueRows()).toEqual([])
    expect(text()).toContain('File vidée.')
    expect(view().querySelector('p.live')).not.toBeNull()
  })

  it('↓ swaps two calls (POST move), « Annuler » withdraws one (DELETE)', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: paused.slice(0, 2) }), list: LIST,
      cbMove: () => json(200, { moved: true }), cbDel: () => new Response(null, { status: 204 }) })
    await openQueue()
    await press(() => byLabel('Descendre Client 1'))
    expect(s.calls('cbMove').map(([u, init]) => [new URL(u).pathname, JSON.parse(init.body)])).toEqual([['/api/callbacks/att-1/move', { direction: 'down' }]])
    expect(queueRows()).toEqual(['Client 2', 'Client 1'])
    await press(() => button('Annuler', view().querySelectorAll('ol.queue li')[0]))
    expect(new URL(s.calls('cbDel')[0][0]).pathname).toBe('/api/callbacks/att-2')
    expect(queueRows()).toEqual(['Client 1'])
  })

  it('a refused or unknown command says so and reads the queue again; a move the queue raced says so', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: paused.slice(0, 2) }), list: LIST,
      cbOp: () => json(503, {}), cbMove: () => json(200, { moved: false }) })
    await openQueue()
    const before = s.calls('cbList').length
    await press(() => button('Lancer'))
    expect(text()).toContain('L’action n’a pas pu être confirmée')
    await vi.advanceTimersByTimeAsync(16000)
    expect(s.calls('cbList').length).toBeGreaterThan(before)
    await press(() => byLabel('Descendre Client 1'))
    expect(text()).toContain('La file a changé')
  })

  it('a row selected in the sheet while the queue is open changes nothing (no lookup, the queue stays)', async () => {
    const { s, port } = await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: paused }), list: LIST })
    await openQueue()
    port.push(sel('A9'))
    await vi.advanceTimersByTimeAsync(700)
    expect(s.calls('lookup')).toHaveLength(0)
    expect(queueRows()).toEqual(['Client 1', 'Client 2', 'Client'])
  })

  it('« Ajouter à ma file » while her queue runs: the new call is launched with the others (« en cours » stays)', async () => {
    const running = [att({ launched: true })]
    await open({ me: ME, cbList: () => json(200, { available: true, running: true, attempts: running }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await addToQueue(() => button('Ajouter à ma file', items()[1]))
    expect(text()).toContain('Ma file (2) — en cours')
    await openQueue()
    expect(queueRows()).toEqual(['Client 1', 'Client 2'])
    expect(button('Lancer')).toBeUndefined()
  })

  // --- review r1 (panel, 2026-12-13) ---
  const actionBar = () => [...view().children].filter((e) => e.matches('div.actions')).at(-1)

  it('r1 #1: a double click on « Suspendre » whose 200 lands between the clicks never relaunches (the new button is not armed)', async () => {
    const running = [att({ attemptId: 'att-2', threadId: 'thr-2', launched: true, position: 2 })]
    const { s } = await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: true, attempts: running }),
      cbOp: () => json(200, { changed: 1 }) })
    await openQueue()
    await vi.advanceTimersByTimeAsync(600)
    const spot = [...actionBar().querySelectorAll('button')].findIndex((b) => b.textContent === 'Suspendre')
    actionBar().querySelectorAll('button')[spot].click()
    await flush()
    const under = actionBar().querySelectorAll('button')[spot]
    expect(under.textContent).toBe('Lancer')
    under.click() // the second click of the double click
    await flush()
    expect(s.calls('cbOp').map(([u]) => new URL(u).pathname)).toEqual(['/api/callbacks/suspend'])
    await vi.advanceTimersByTimeAsync(600)
    button('Lancer').click() // a deliberate click, later, goes through
    await flush()
    expect(s.calls('cbOp').map(([u]) => new URL(u).pathname)).toEqual(['/api/callbacks/suspend', '/api/callbacks/launch'])
  })

  it('r1 #1: « Annuler » names the client it withdrew', async () => {
    await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: false, attempts: paused.slice(0, 2) }),
      cbDel: () => new Response(null, { status: 204 }) })
    await openQueue()
    await vi.advanceTimersByTimeAsync(600)
    button('Annuler', view().querySelectorAll('ol.queue li')[1]).click()
    await flush()
    expect(text()).toContain('Rappel de Client 2 retiré de votre file.')
  })

  it('r1 #2: a read that already shows the move, applied before its 200, is not swapped a second time', async () => {
    const before = [att(), att({ attemptId: 'att-2', threadId: 'thr-2', position: 2 }), att({ attemptId: 'att-3', threadId: 'thr-3', position: 3 })]
    const after = [att({ position: 2 }), att({ attemptId: 'att-2', threadId: 'thr-2', position: 1 }), att({ attemptId: 'att-3', threadId: 'thr-3', position: 3 })]
    let moved = false
    let release
    await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: false, attempts: moved ? after : before }),
      cbMove: () => { moved = true; return new Promise((r) => { release = () => r(json(200, { moved: true })) }) } })
    await openQueue()
    await vi.advanceTimersByTimeAsync(59000)
    byLabel('Descendre Client 1').click()
    await vi.advanceTimersByTimeAsync(1500) // the scheduled read completes with the moved order
    release()
    await flush()
    await vi.advanceTimersByTimeAsync(16000)
    expect(queueRows()).toEqual(['Client 2', 'Client 1', 'Client 3'])
  })

  it('r1 #3: an add reads the queue again (the server, not a minute-old « running », says whether it is launched)', async () => {
    let attempts = [att({ state: 'in_call', launched: true })]
    const { s } = await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: attempts.some((a) => a.launched && a.state !== 'closed'), attempts }),
      cbAdd: () => {
        attempts = [att({ state: 'closed', outcome: 'reached', endedAt: 1765400100, launched: true }),
          att({ attemptId: 'att-7', threadId: 'thr-2', launched: false, position: 2 })]
        return json(201, { attemptId: 'att-7' })
      } })
    const reads = s.calls('cbList').length
    await addToQueue(() => button('Ajouter à ma file', items()[1]))
    await vi.advanceTimersByTimeAsync(16000)
    expect(s.calls('cbList').length).toBeGreaterThan(reads)
    expect(text()).toContain('Ma file (1) — en pause')
  })

  it('r1 #4: the « Vider la file » question is dropped when the queue empties by itself; it never comes back unasked', async () => {
    let attempts = [att({ attemptId: 'att-2', threadId: 'thr-2', launched: true, position: 2 })]
    await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: true, attempts }) })
    await openQueue()
    await vi.advanceTimersByTimeAsync(600)
    button('Vider la file').click()
    await flush()
    attempts = [att({ attemptId: 'att-2', threadId: 'thr-2', state: 'dialing', launched: true, position: 2 })]
    await vi.advanceTimersByTimeAsync(61000)
    attempts = [att({ attemptId: 'att-2', threadId: 'thr-2', launched: false, position: 2 })]
    await vi.advanceTimersByTimeAsync(61000)
    expect(queueRows()).toEqual(['Client 2'])
    expect(view().querySelector('.confirm')).toBeNull()
  })

  it('r1 #5: with no call in progress, the texts never speak of one; a paused queue with nothing ready does not say « lancez-la »', async () => {
    await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: true, attempts: [att({ launched: true })] }),
      cbOp: () => json(200, { changed: 1 }) })
    await openQueue()
    await vi.advanceTimersByTimeAsync(600)
    button('Vider la file').click()
    await flush()
    expect(text()).toContain('Retirer l’appel à venir de votre file ?')
    expect(text()).not.toContain('L’appel en cours continue.')
    expect(document.activeElement?.textContent).toBe('Non') // the safe answer has the focus
    button('Non').click()
    await vi.advanceTimersByTimeAsync(600)
    button('Suspendre').click()
    await flush()
    expect(text()).toContain('File suspendue : les appels attendent.')
    expect(text()).not.toContain('l’appel en cours se termine')
  })

  it('r1 #5: a suspended call in progress with nothing to come: « File en pause : aucun appel à lancer. », no « Lancer »', async () => {
    await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: false, attempts: [att({ state: 'in_call', launched: false })] }) })
    await openQueue()
    expect(text()).toContain('File en pause : aucun appel à lancer.')
    expect(text()).not.toContain('lancez-la')
    expect(button('Lancer')).toBeUndefined()
  })

  it('r1 #6 #7: a nameless client is « Client sans nom »; ↑ / ↓ / « Annuler » name their client for a screen reader', async () => {
    await open({ me: ME, list: () => json(200, page([item(1, { callbackNumber: true, displayName: ' ' }), item(2, { callbackNumber: true })])),
      cbList: () => json(200, { available: true, running: false, attempts: paused.slice(0, 2) }) })
    await openQueue()
    expect(queueRows()).toEqual(['Client sans nom', 'Client 2'])
    expect(byLabel('Monter Client 2')).toBeTruthy()
    expect(byLabel('Descendre Client sans nom')).toBeTruthy()
    expect(byLabel('Annuler Client 2')).toBeTruthy()
  })

  it('Codex r1 #4: a command\'s late 200 never rewrites a newer read (a call added meanwhile is not shown cancelled)', async () => {
    let cleared = false
    let release
    const before = [att({ launched: false })]
    const after = [att({ state: 'cancelled', closeReason: 'withdrawn' }), att({ attemptId: 'att-5', threadId: 'thr-2', launched: true, position: 2 })]
    await open({ me: ME, list: LIST, cbList: () => json(200, cleared ? { available: true, running: true, attempts: after } : { available: true, running: false, attempts: before }),
      cbOp: () => { cleared = true; return new Promise((r) => { release = () => r(json(200, { changed: 1 })) }) } })
    await openQueue()
    await vi.advanceTimersByTimeAsync(57800)
    await press(() => button('Vider la file'))
    await press(() => view().querySelector('.confirm button.danger'))
    await vi.advanceTimersByTimeAsync(1500) // the scheduled read lands first: her colleague's panel added and launched a call
    release()
    await flush()
    expect(queueRows()).toEqual(['Client 2'])
    expect(text()).toContain('File en cours')
  })

  it('Codex r1 #8: callbacks switched off — her queue still shows and can be suspended or cleared, never launched', async () => {
    const attempts = [att({ launched: true }), att({ attemptId: 'att-2', threadId: 'thr-2', position: 2 })]
    const { s } = await open({ me: ME, list: LIST, cbList: () => json(200, { available: false, reason: 'switch_off', running: true, attempts }),
      cbOp: () => json(200, { changed: 1 }) })
    expect(text()).toContain('Les rappels ne sont pas activés pour cet agent.')
    expect(text()).toContain('Ma file (2) — en pause')
    expect(button('Ajouter à ma file')).toBeUndefined()
    await openQueue()
    expect(queueRows()).toEqual(['Client 1', 'Client 2'])
    expect(text()).toContain('Les rappels ne sont pas activés pour cet agent.')
    expect(text()).not.toContain('File en cours')
    expect(button('Lancer')).toBeUndefined()
    expect(button('Vider la file')).toBeTruthy()
    await press(() => button('Suspendre'))
    expect(new URL(s.calls('cbOp')[0][0]).pathname).toBe('/api/callbacks/suspend')
  })

  it('r1 #8: a refused move says the server\'s sentence', async () => {
    await open({ me: ME, list: LIST, cbList: () => json(200, { available: true, running: false, attempts: paused.slice(0, 2) }),
      cbMove: () => json(402, { error: 'Abonnement inactif', code: 'subscription_inactive' }) })
    await openQueue()
    await vi.advanceTimersByTimeAsync(600)
    byLabel('Descendre Client 1').click()
    await flush()
    expect(text()).toContain('Abonnement inactif')
  })
})

// 0.5.0 (design 2026-12-14 rappels-mission v0.4 §1, §4; plan T11): the mission she sets at « Ajouter à ma file »
describe('callbacks 0.5.0 — the mission at the add', () => {
  const ME = () => json(200, { user: { firstName: 'Anne', callbackName: null } })
  const att = (o = {}) => ({ attemptId: 'att-1', threadId: 'thr-1', requestKey: 'conv-1/1', state: 'queued', outcome: null, endedAt: null, mine: true,
    closeReason: null, launched: false, position: 1, ...o })
  const LIST = () => json(200, page([item(1, { callbackNumber: true }), item(2, { callbackNumber: true })]))
  const li = (n) => items().find((x) => x.querySelector('.name').textContent === `Client ${n}`)
  const addOf = (n) => () => button('Ajouter à ma file', li(n))
  const sent = (s) => s.calls('cbAdd').map(([, init]) => JSON.parse(init.body))
  const field = (sel) => addForm().querySelector(sel)
  const text = () => view().textContent
  const openQueue = async () => { button(text().match(/Ma file \(\d+\)/)[0]).click(); await flush() }

  it('the form: « Compléter la demande » preselected among the four goals (0.5.1: « Autre » gone), its expected result, no message field', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await openAddForm(addOf(1))
    expect(addForm()).not.toBeNull()
    expect(view().querySelector('h2').textContent).toBe('Ajouter à ma file')
    expect(view().querySelector('p.name').textContent).toBe('Client 1')
    expect(items()).toHaveLength(0) // the form replaces the list until « Ajouter » or « Annuler »
    expect(field('select').value).toBe('complete')
    expect([...field('select').options].map((o) => [o.value, o.textContent])).toEqual([
      ['complete', 'Compléter la demande'], ['answer', 'Répondre à sa question'], ['confirm', 'Confirmer / préciser sa réservation'],
      ['follow_up', 'Prendre des nouvelles / relancer']])
    expect(field('p.expected').textContent).toBe('Résultat attendu : Les éléments obligatoires obtenus, ou ce que le client a refusé')
    // 0.5.1 (design 2026-12-15 rappels-message-lu §2.1): « Compléter » takes no message — the field, its counter and its help hidden
    expect(field('label.note').hidden).toBe(true)
    expect(field('p.counter').hidden).toBe(true)
    expect(field('p.help').hidden).toBe(true)
    // no native maxlength: it counts UTF-16 units and would cut a valid message with emoji (Codex lot 2 r1 #8)
    expect(field('textarea').hasAttribute('maxlength')).toBe(false)
    expect(button('Ajouter', addForm()).disabled).toBe(false)
    expect(sent(s)).toEqual([])
    await vi.advanceTimersByTimeAsync(600)
    button('Ajouter', addForm()).click()
    await flush()
    expect(sent(s)).toEqual([{ botId: 'bot-1', requestKey: 'conv-1/1', prepare: true }]) // the default: no `mission` key
    expect(addForm()).toBeNull()
    expect(text()).toContain('Rappel de Client 1 ajouté à votre file.')
  })

  // code review r1 F9: happy-dom applies no CSS, so the tests above read the `hidden` property only; in Chrome `label { display:
  // grid }` overrides the browser's own `[hidden]` — without this rule the message field shows under « Compléter » again
  it('the stylesheet keeps `[hidden]` hidden whatever an element\'s display rule', () => {
    const css = readFileSync(new NodeURL('../extension/sidepanel.css', import.meta.url), 'utf8')
    expect(css).toMatch(/^\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/m)
  })

  it('« Répondre à sa question »: the message is required — « Ajouter » stays off until it is typed; the counter follows; {goal, note} is sent', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await openAddForm(addOf(1))
    await chooseMission({ goal: 'answer' })
    expect(field('p.expected').textContent).toBe('Résultat attendu : La réponse transmise, ou la question restée ouverte')
    // 0.5.1: the field is her message to the client, read word for word; the help says the language, no link, the transcript
    expect(field('label.note').hidden).toBe(false)
    expect(field('label.note').textContent).toBe('Votre message au client (lu mot pour mot)')
    expect(field('p.help').hidden).toBe(false)
    expect(field('p.help').textContent).toBe('Écrivez-le dans la langue de sa demande ; pas de lien (il ne serait pas lu) ; ce message apparaît dans le compte rendu de l’appel.')
    expect(field('p.counter').textContent).toBe('0 / 300')
    expect(field('textarea').getAttribute('aria-required')).toBe('true')
    expect(button('Ajouter', addForm()).disabled).toBe(true)
    await chooseMission({ note: '  \n ' })
    expect(button('Ajouter', addForm()).disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    button('Ajouter', addForm()).click()
    await flush()
    expect(sent(s)).toEqual([])
    await chooseMission({ note: 'Le parking est gratuit.' })
    expect(field('p.counter').textContent).toBe('23 / 300')
    expect(button('Ajouter', addForm()).disabled).toBe(false)
    button('Ajouter', addForm()).click()
    await flush()
    expect(sent(s)).toEqual([{ botId: 'bot-1', requestKey: 'conv-1/1', prepare: true, mission: { goal: 'answer', note: 'Le parking est gratuit.' } }])
  })

  // Codex lot 2 r1 #8: the bound is 300 CODE POINTS (the counter, the validation and the server); an emoji is two UTF-16 units
  it('a message of 300 code points with emoji is counted 300 / 300 and sent whole; one more turns « Ajouter » off', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await openAddForm(addOf(1))
    const note = '🙂'.repeat(20) + 'a'.repeat(280)
    expect(note.length).toBe(320) // UTF-16 units: a native maxlength of 300 would have cut it
    await chooseMission({ goal: 'answer', note: `${note}b` })
    expect(field('p.counter').textContent).toBe('301 / 300')
    expect(button('Ajouter', addForm()).disabled).toBe(true)
    await chooseMission({ note })
    expect(field('p.counter').textContent).toBe('300 / 300')
    expect(button('Ajouter', addForm()).disabled).toBe(false)
    await vi.advanceTimersByTimeAsync(600)
    button('Ajouter', addForm()).click()
    await flush()
    expect(sent(s)).toEqual([{ botId: 'bot-1', requestKey: 'conv-1/1', prepare: true, mission: { goal: 'answer', note } }])
  })

  it('0.5.1: « Confirmer » and « Prendre des nouvelles » require the message too; back to « Compléter », the text typed is never sent', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await openAddForm(addOf(1))
    for (const goal of ['confirm', 'follow_up']) {
      await chooseMission({ goal })
      expect(field('label.note').textContent, goal).toBe('Votre message au client (lu mot pour mot)')
      expect(field('textarea').getAttribute('aria-required'), goal).toBe('true')
      expect(button('Ajouter', addForm()).disabled, goal).toBe(true)
    }
    await chooseMission({ note: 'Vous arrivez bien le 20 ?' })
    expect(button('Ajouter', addForm()).disabled).toBe(false)
    await chooseMission({ goal: 'complete' })
    expect(field('label.note').hidden).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    button('Ajouter', addForm()).click()
    await flush()
    expect(sent(s)).toEqual([{ botId: 'bot-1', requestKey: 'conv-1/1', prepare: true }])
  })

  it('« Annuler » closes the form: nothing is sent, the list is back with its button', async () => {
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await openAddForm(addOf(1))
    await chooseMission({ goal: 'answer', note: 'Oui, le petit-déjeuner est servi dès 7 h.' })
    button('Annuler', addForm()).click()
    await flush()
    expect(addForm()).toBeNull()
    expect(sent(s)).toEqual([])
    expect(names()).toEqual(['Client 1', 'Client 2'])
    expect(button('Ajouter à ma file', li(1))).toBeTruthy()
  })

  it('a refused mission (400 invalid_mission): the form stays with what she typed and a French error that never repeats the note', async () => {
    const note = 'La chambre 12 est disponible au lieu de la 14.'
    const { s } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST, cbAdd: () => json(400, { reason: 'invalid_mission' }) })
    await addToQueue(addOf(1), { goal: 'answer', note })
    expect(sent(s)).toHaveLength(1)
    expect(addForm()).not.toBeNull()
    expect(field('select').value).toBe('answer')
    expect(field('textarea').value).toBe(note)
    const alert = field('p.error')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toBe('Message refusé : 300 caractères au plus, sans caractère spécial. Le rappel n’a pas été ajouté.')
    expect(text()).not.toContain('chambre 12') // the note is only in the field's value, never written as text
    expect(button('Ajouter', addForm()).disabled).toBe(false)
    expect(button('Annuler', addForm()).disabled).toBe(false)
  })

  it('a row selected in the sheet, or a minute passing, while the form is open changes nothing: no lookup, no read, the text kept', async () => {
    const { s, port } = await open({ me: ME, cbList: () => json(200, { available: true, attempts: [] }), list: LIST })
    await openAddForm(addOf(1))
    await chooseMission({ goal: 'follow_up', note: 'Demander des nouvelles' })
    const listReads = s.calls('list').length
    port.push(sel('A9'))
    await vi.advanceTimersByTimeAsync(70000)
    expect(s.calls('lookup')).toHaveLength(0)
    expect(s.calls('list')).toHaveLength(listReads)
    expect(field('select').value).toBe('follow_up')
    expect(field('textarea').value).toBe('Demander des nouvelles')
    button('Annuler', addForm()).click()
    await flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.calls('list').length).toBeGreaterThan(listReads) // back on the list, the overdue read runs
  })

  it('« Ma file » says each queued call’s goal (none, or one it does not know ⇒ « Compléter la demande »)', async () => {
    const attempts = [att({ goal: 'answer' }), att({ attemptId: 'att-2', threadId: 'thr-2', position: 2 }), att({ attemptId: 'att-3', threadId: 'thr-3', position: 3, goal: 'sing' })]
    await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts }), list: LIST })
    await openQueue()
    expect([...view().querySelectorAll('ol.queue li')].map((x) => [x.querySelector('.name').textContent, x.querySelector('.goal').textContent])).toEqual([
      ['Client 1', 'Répondre à sa question'], ['Client 2', 'Compléter la demande'], ['Client', 'Compléter la demande']])
  })

  it('a call just added says the goal she chose in « Ma file » at once', async () => {
    await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: [] }), list: LIST, cbAdd: () => json(201, { attemptId: 'att-7' }) })
    await addToQueue(addOf(2), { goal: 'follow_up', note: 'Tout s’est bien passé ?' })
    await openQueue()
    const row = view().querySelector('ol.queue li')
    expect(row.querySelector('.name').textContent).toBe('Client 2')
    expect(row.querySelector('.goal').textContent).toBe('Prendre des nouvelles / relancer')
  })

  it('« Terminés aujourd’hui »: « Compte rendu non transmis au registre » under a call whose report the register refused (raw answer, through the decoder)', async () => {
    const ended = (o = {}) => ({ attemptId: 'att-5', requestKey: 'conv-2/1', endedAt: T0, outcome: 'reached', closeReason: null, ...o })
    const history = [ended({ reportFailed: true, goal: 'answer' }), ended({ attemptId: 'att-6', requestKey: 'conv-1/1', reportFailed: 'true' }),
      ended({ attemptId: 'att-4', requestKey: 'conv-404/1' })] // the last one from an older server: neither field
    await open({ me: ME, cbList: () => json(200, { available: true, running: false, attempts: [], nextDial: null, history }), list: LIST })
    await openQueue()
    const done = [...view().querySelectorAll('ol.history li')]
    expect(done.map((x) => x.querySelector('.report-failed')?.textContent ?? null)).toEqual(['Compte rendu non transmis au registre', null, null])
    expect(done[0].textContent).toBe(`Client 2Raccroché à ${T.when(T0)} — jointCompte rendu non transmis au registre`)
    expect(done[1].textContent).toBe(`Client 1Raccroché à ${T.when(T0)} — joint`)
  })
})
