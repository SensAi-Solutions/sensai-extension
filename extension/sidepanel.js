// The side panel (plan sensai-solutions/docs/plans/2026-12-10-registre-panneau-l1-l2-plan.md v0.4 §3.3). Deliberately small:
// at a selection it RECOGNISES the row (one lookup, one Google read by Sens Ai's robot) and offers « Ouvrir la conversation »
// and « Résoudre le fil… » (or « déjà résolu »: the thread is read when the row is shown, and again at the click); the
// client's name is shown only in the click's confirmation. Text only (textContent), never parsed HTML. Every answer is
// shown only if its ticket is still current (token, tab and selection unchanged).
import { parseNameBox } from './lib/selection.js'
import { createSession, maskIdentifier, decideResolve } from './lib/session.js'
import { login, lookup, threadOf, resolveThread, conversationUrl } from './lib/api.js'
import { T } from './lib/texts.js'

const view = document.getElementById('view')
const signout = document.getElementById('signout')
const session = createSession()
const DEBOUNCE_MS = 600
const CHECK_TIMEOUT_MS = 1500
let token = null
let windowId = null
let tabId = null
let port = null
let debounce = null
let expiredNotice = false
let bindSeq = 0
let checkSeq = 0
let checkWaiter = null // the one « check » in flight: { id, finish }

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v
    else if (k === 'class') e.className = v
    else e.setAttribute(k, v)
  }
  for (const c of children) if (c !== null && c !== undefined) e.append(c)
  return e
}
const render = (...nodes) => view.replaceChildren(...nodes)
const message = (text, cls = 'muted') => render(el('p', { class: cls, text }))
const say = (node, text, cls) => { node.className = cls; node.textContent = text }

// --- sign-in and the token's life (chrome.storage.session: gone when the browser closes, unreadable by the page) -----

function renderLogin(notice) {
  signout.hidden = true
  const email = el('input', { type: 'email', autocomplete: 'username', required: '' })
  const password = el('input', { type: 'password', autocomplete: 'current-password', required: '' })
  const submit = el('button', { type: 'submit', class: 'primary', text: T.signIn })
  const err = el('p', { class: 'error', role: 'alert', text: notice || '' })
  const form = el('form', {}, el('p', { text: T.loginIntro }), el('label', {}, T.email, email), el('label', {}, T.password, password), submit, err)
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    submit.disabled = true
    err.textContent = ''
    const r = await login(fetch, email.value.trim(), password.value)
    password.value = ''
    submit.disabled = false
    // a late answer never overwrites another sign-in (or a sign-out) that happened meanwhile, in this or another panel:
    // stored only while THIS form is still the one on screen and the panel is still signed out (Codex extension r1 #1)
    if (!form.isConnected || token !== null) return
    if (r.kind === 'ok') await chrome.storage.session.set({ token: r.token })
    else err.textContent = r.kind === 'credentials' ? T.badCredentials : r.kind === 'rate' ? T.tooManyLogins : T.network
  })
  render(form)
  email.focus()
}

/** Every token change (sign-in, sign-out, 401 — in this panel or another one) resets every open panel. */
async function setToken(next) {
  token = typeof next === 'string' && next ? next : null
  session.reset()
  if (!token) {
    disconnect()
    renderLogin(expiredNotice ? T.expired : '')
    expiredNotice = false
    return
  }
  signout.hidden = false
  await bindActiveTab()
}

/** A 401: the token is dropped here only (never /auth/logout: it would also end the dashboard's sessions). */
function expire() {
  expiredNotice = true
  void chrome.storage.session.remove('token')
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && Object.hasOwn(changes, 'token')) void setToken(changes.token.newValue ?? null)
})
signout.addEventListener('click', () => { void chrome.storage.session.remove('token') })

// --- the panel follows the ACTIVE tab of its own window ------------------------------------------------------------

function disconnect() {
  clearTimeout(debounce)
  if (port) try { port.disconnect() } catch { /* already gone */ }
  port = null
}

async function bindActiveTab() {
  disconnect()
  session.invalidate()
  if (!token) return // signed out: the sign-in form stays as it is (typed e-mail, « session expirée » notice)
  message(T.openSheet) // nothing of the previous tab stays clickable while the new one is found
  const mine = ++bindSeq
  const [tab] = await chrome.tabs.query({ active: true, windowId })
  if (mine !== bindSeq || !token) return // a newer bind (or a sign-out) took over meanwhile
  disconnect()
  tabId = tab?.id ?? null
  if (tabId === null) return
  let p
  try { p = chrome.tabs.connect(tabId, { name: 'registre' }) } catch { return }
  port = p
  p.onMessage.addListener((m) => {
    if (port !== p) return
    if (m?.type === 'checked') { if (checkWaiter && m.id === checkWaiter.id) checkWaiter.finish(m) } else onSelection(m)
  })
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError // a tab without a register: no content script answers
    if (port !== p) return
    port = null
    session.invalidate()
    message(T.openSheet)
  })
  try { p.postMessage({ type: 'current' }) } catch { /* the disconnect handler shows the message */ }
}

chrome.tabs.onActivated.addListener((info) => { if (info.windowId === windowId) void bindActiveTab() })
// a navigation of the bound tab: only when its port is gone (« complete » also fires for frames loading inside Sheets)
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && info.status === 'complete' && port === null) void bindActiveTab() })

// --- a selection: one lookup, the row recognised or not ------------------------------------------------------------

const rowKey = (m, sel) => (sel.kind === 'row' ? `${m.spreadsheetId}#${m.gid}#${sel.row}` : null)

function onSelection(m) {
  if (!m || m.type !== 'selection') return
  // moving within the row already shown asks nothing again (each lookup is a Google read) and keeps a confirmation open
  const key = rowKey(m, parseNameBox(m.nameBox))
  if (key && session.sameRow(key)) return
  session.forgetRow() // another row (A → B → A within the debounce must look A up again)
  render() // the previous row's actions go at once: never a click on row 9 while row 10 is selected (Codex r1 #3)
  clearTimeout(debounce)
  const ticket = session.ticket() // a newer selection voids every older answer at once
  debounce = setTimeout(() => { void handle(m, ticket) }, DEBOUNCE_MS)
}

async function handle(m, ticket) {
  if (!session.isCurrent(ticket)) return
  if (!token) return renderLogin('')
  if (typeof m.spreadsheetId !== 'string' || !Number.isSafeInteger(m.gid)) return message(T.openSheet)
  if (session.isNotRegister(m.spreadsheetId, m.gid)) return message(T.notRegister)
  const sel = parseNameBox(m.nameBox)
  session.forgetRow()
  if (sel.kind === 'multi') return message(T.oneRow)
  if (sel.kind !== 'row') return message(T.pickRow)
  if (!session.allowLookup()) return message(T.tooMany, 'error')
  session.showRow(rowKey(m, sel))
  message(T.looking)
  const r = await lookup(fetch, token, { spreadsheetId: m.spreadsheetId, gid: m.gid, row: sel.row })
  if (!session.isCurrent(ticket)) return
  if (r.kind === 'ok') return showRequest(ticket, { row: sel.row, key: rowKey(m, sel), botId: r.botId, conversationId: r.conversationId })
  if (r.kind === 'not_a_request') return message(T.noRequest)
  session.forgetRow() // a failed lookup can be asked again by coming back to the row
  if (r.kind === 'not_a_register') { session.markNotRegister(m.spreadsheetId, m.gid); return message(T.notRegister) }
  if (r.kind === 'unreachable') return message(T.unreachable, 'error')
  if (r.kind === 'rate') return message(T.tooMany, 'error')
  if (r.kind === 'forbidden') return message(T.noAccess, 'error')
  if (r.kind === 'expired') return expire()
  return message(T.network, 'error')
}

/** The thread is read as soon as the row is recognised (owner D8, 12-10): a resolved thread offers no button, a thread of
 *  another agent is no request of this register. The read brings the client's name too, but it is neither shown nor kept
 *  here: it is shown at « Résoudre le fil… » only, from the click's own read. A read that fails leaves the button. */
async function showRequest(ticket, req) {
  const t = await threadOf(fetch, token, req.conversationId)
  if (!session.isCurrent(ticket)) return
  if (t.kind === 'expired') return expire()
  const decision = t.kind === 'ok' ? decideResolve(t.item, req) : null
  if (decision === 'mismatch') return message(T.noRequest) // a thread of another agent: not a request of this register
  if (decision === 'already_resolved') {
    const open = el('a', { class: 'button secondary', href: conversationUrl(req.conversationId), target: '_blank', rel: 'noopener noreferrer', text: T.openConversation })
    return render(el('h2', { text: T.request(req.row) }), el('div', { class: 'actions' }, open), el('p', { class: 'muted', role: 'status', text: T.alreadyResolved }))
  }
  renderRequest(ticket, req)
}

function renderRequest(ticket, req) {
  const open = el('a', { class: 'button secondary', href: conversationUrl(req.conversationId), target: '_blank', rel: 'noopener noreferrer', text: T.openConversation })
  const resolve = el('button', { type: 'button', class: 'primary', text: T.resolve })
  const status = el('p', { role: 'status' })
  resolve.addEventListener('click', () => { void startResolve(ticket, req, resolve, status) })
  render(el('h2', { text: T.request(req.row) }), el('div', { class: 'actions' }, open, resolve), status)
}

// --- « Résoudre le fil… »: the thread read at the click, a named confirmation, then the runtime's resolve ------------

/** The sheet's selection as it is NOW, asked through the port (owner choice B, Codex extension r1 #2); null when the
 *  sheet does not answer in time. The decision rests on the answer's own state (read by the content script when it
 *  handles the check) and on the ticket, never on message order. */
function selectionNow() {
  const p = port
  if (!p) return Promise.resolve(null)
  return new Promise((done) => {
    const id = ++checkSeq
    const finish = (s) => { if (checkWaiter?.id === id) checkWaiter = null; clearTimeout(timer); done(s) }
    const timer = setTimeout(() => finish(null), CHECK_TIMEOUT_MS)
    checkWaiter = { id, finish }
    try { p.postMessage({ type: 'check', id }) } catch { finish(null) }
  })
}

async function startResolve(ticket, req, button, status) {
  if (!session.isCurrent(ticket)) return
  button.disabled = true
  say(status, T.looking, 'muted')
  const r = await threadOf(fetch, token, req.conversationId)
  if (!session.isCurrent(ticket)) return
  button.disabled = false
  if (r.kind === 'expired') return expire()
  if (r.kind === 'rate') return say(status, T.tooMany, 'error')
  if (r.kind === 'gone') return say(status, T.gone, 'error')
  if (r.kind !== 'ok') return say(status, T.network, 'error')
  const decision = decideResolve(r.item, req)
  if (decision === 'mismatch') return say(status, T.noRequest, 'error')
  if (decision === 'already_resolved') return say(status, T.alreadyResolved, 'muted')
  confirmResolve(ticket, req, r.item)
}

function confirmResolve(ticket, req, item) {
  const name = item.displayName && item.displayName.trim() ? item.displayName.trim().slice(0, 80) : T.thisClient
  // the inbox names a client known only by its e-mail / phone with that identifier: its masked end would repeat it
  const mask = item.displayName?.trim() === item.strongIdentifier?.trim() ? '' : maskIdentifier(item.strongIdentifier)
  const yes = el('button', { type: 'button', class: 'danger', text: T.yes })
  const no = el('button', { type: 'button', class: 'secondary', text: T.no })
  const status = el('p', { role: 'status' })
  const retry = (text) => { yes.disabled = false; no.disabled = false; yes.textContent = T.yes; say(status, text, 'error') }
  no.addEventListener('click', () => { if (session.isCurrent(ticket)) renderRequest(ticket, req) })
  yes.addEventListener('click', async () => {
    if (!session.isCurrent(ticket)) return
    yes.disabled = true
    no.disabled = true
    yes.textContent = T.resolving
    // the row selected NOW must still be the row shown: a change the poll has not seen yet resolves nothing
    const now = await selectionNow()
    if (!session.isCurrent(ticket)) return
    if (!now || rowKey(now, parseNameBox(now.nameBox)) !== req.key) return retry(T.selectionChanged)
    // the button carries the thread and the agent of the request SHOWN (never re-read at the click)
    const r = await resolveThread(fetch, token, item.botId, item.threadId)
    if (!session.isCurrent(ticket)) return
    if (r.kind === 'expired') return expire()
    if (r.kind === 'ok') return render(el('h2', { text: T.request(req.row) }), el('p', { class: 'ok', role: 'status', text: T.resolved }))
    retry(r.kind === 'refused' && r.message ? r.message : T.resolveFailed)
  })
  render(el('h2', { text: T.request(req.row) }), el('p', { text: T.confirm(name, mask) }),
    el('div', { class: 'actions' }, yes, no), status)
  no.focus()
}

// --- start ---------------------------------------------------------------------------------------------------------
windowId = (await chrome.windows.getCurrent()).id
const stored = await chrome.storage.session.get('token')
await setToken(stored.token ?? null)
