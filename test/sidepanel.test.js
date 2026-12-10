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
          onDisconnect: { addListener: (f) => disc.push(f) }, push: (m) => msg.forEach((f) => f(m)) }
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
    port.push({ type: 'selection', spreadsheetId: sid, gid: 7, nameBox: 'C9' })
    await vi.advanceTimersByTimeAsync(600)
    expect(f).toHaveBeenCalledTimes(1)
    expect(view().querySelector('a')).not.toBeNull()
  })
})
