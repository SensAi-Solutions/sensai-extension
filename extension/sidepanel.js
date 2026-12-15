// The side panel (plans sensai-solutions/docs/plans/2026-12-10-registre-panneau-l1-l2-plan.md v0.4 §3.3 and
// 2026-12-10-panneau-liste-a-traiter-plan.md v0.3 lot 5, §7 n° 4, §8). Three states:
// - LIST, the home: « À traiter », the clients whose message was passed to the team and is not handled yet, read from
//   Sens Ai (never from the sheet), with « Ouvrir » and « Résoudre »;
// - DETAIL: a register row selected after the first one, « Demande Sens Ai — ligne N », « Ouvrir », and « Résoudre le fil… »
//   unless its state, read at the selection, says there is nothing to resolve (owner 12-11);
// - CONFIRM: « Résoudre » from the list or from a detail; at the final click the thread is read again and compared;
// - QUEUE (L3e, design 2026-12-13 v0.2 §3.1): her callback queue of the agent — « Lancer », « Suspendre », « Vider la file »,
//   ↑ / ↓ and « Annuler »; the clients are added from the list (« Ajouter à ma file »);
// - ADD (0.5.0, design 2026-12-14 rappels-mission v0.4 §4): « Ajouter à ma file » opens the form of her mission — the goal,
//   its expected result, her instruction — sent by « Ajouter »; « Annuler » goes back to the list. 0.5.1 (design 2026-12-15
//   rappels-message-lu v0.3 §2.1, §2.4): four goals (« Autre » gone); on « Répondre », « Confirmer » and « Prendre des
//   nouvelles » her message to the client, read word for word by the platform, is required; « Compléter » takes none.
// Text only (textContent), never parsed HTML. Every answer is shown only if its ticket is still current (lib/session.js).
import { parseNameBox } from './lib/selection.js'
import { createSession, maskIdentifier, decideResolve, mayResolve, unchanged, LIST_MIN_GAP_MS, LIST_POLL_MS } from './lib/session.js'
import { login, lookup, threadOf, resolveThread, registerBot, toHandle, conversationUrl, conversationOfKey, me, setCallbackName, callbacks, enqueueCallback, cancelCallback, queueCommand, moveCallback } from './lib/api.js'
import { normalizeCallbackName, spokenName, attemptOf, isOpen, myQueue, attemptLine, historyLine, FORM_GOALS, NOTE_MAX, noteRequired, missionOf, goalLabel, reportLine } from './lib/callbacks.js'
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
// the register reported by the bound tab, and what the panel shows of it
let ctx = null // `<spreadsheetId>#<gid>`; null until the port's first selection
let reg = null // { spreadsheetId, gid } of ctx
let halted = null // { text, cls } shown instead of the list (not a register, no inbox access): nothing is read
let mode = 'list' // 'list' | 'detail' | 'confirm' | 'queue' | 'add'
let confirmFrom = null // 'list' | 'detail' while mode is 'confirm'
let list = null // the last list read with this token: { ctx, botId, items, page, hasNext }
let listNote = null // { text, cls, outcome } under the list's title
let listStatus = null
// list reads: one shared minimum delay, one read at a time
let lastReadAt = -Infinity
let readTimer = null
let wanted = null // 'refresh' | 'more': asked (open, tab return, a button), run as soon as the delay allows
let reading = false
let rateBlocked = false // after a 429: no new attempt before the next scheduled read
let locatorBusy = false // one inbox locator read in flight
const resolvedAt = new Map() // threadId → time of its 200: a read begun before it never brings the client back
// callbacks L3d (plan 2026-12-11 §5): the agent's callbacks, read with page 1 of the list; who the calls name
let cb = null // { botId, available, reason, attempts, running, nextDial, history } of the last read (a failed read keeps this agent's last one)
let clearAsk = false // L3e: « Vider la file » asked — its confirmation is on screen
let meInfo = null // { firstName, callbackName } of the signed-in member, null while unknown
let meSeq = 0
let meAsked = false // read once per token, and only once a callbacks read says the button is on
let cbBusy = false // one callback write at a time
let cbChangedAt = -Infinity // a callback read begun before a write of this panel is not applied (the next one is)
let editingName = false // the name form is open: background reads do not re-render the list, callback writes are off
let nameSaving = false // one name write at a time, across the form's closing and reopening (Codex r1)
/** « Rappeler » ignores a click this soon after its row was drawn: a row the list moved under the cursor (Codex r1 #1). */
const CALLBACK_CLICK_ARM_MS = 500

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
  list = null
  rateBlocked = false
  resolvedAt.clear()
  cb = null
  meInfo = null
  meSeq += 1
  meAsked = false
  leaveRegister()
  if (!token) {
    disconnect()
    renderLogin(expiredNotice ? T.expired : '')
    expiredNotice = false
    return
  }
  signout.hidden = false
  await bindActiveTab()
}

/** The member's callback name and first name: once per token, the first time an agent's callbacks are on. */
async function loadMe() {
  meAsked = true
  const mine = ++meSeq
  const r = await me(fetch, token)
  if (mine !== meSeq) return
  if (r.kind === 'expired') return expire()
  meInfo = r.kind === 'ok' ? { firstName: r.firstName, callbackName: r.callbackName } : null
  if (r.kind !== 'ok') meAsked = false // asked again with the next callbacks read (review r1 #3)
  refreshList()
}

/** The list re-rendered when it is on screen — never over the name form (what is typed would go); the queue view too. */
function refreshList() {
  if (mode === 'list' && ctx !== null && !editingName) renderList()
  else if (mode === 'queue' && ctx !== null) renderQueue()
}
/** A view that reads in the background and shows the list's status line: the list, and the queue view. */
const reads = () => mode === 'list' || mode === 'queue'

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

/** No register on screen any more: no list read is asked or scheduled until the next one is reported. */
function leaveRegister() {
  clearTimeout(debounce)
  clearTimeout(readTimer)
  readTimer = null
  wanted = null
  ctx = null
  reg = null
  halted = null
  mode = 'list'
  confirmFrom = null
  listNote = null
  editingName = false
}

async function bindActiveTab() {
  disconnect()
  session.invalidate()
  leaveRegister()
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
    leaveRegister()
    message(T.openSheet)
  })
  try { p.postMessage({ type: 'current' }) } catch { /* the disconnect handler shows the message */ }
}

chrome.tabs.onActivated.addListener((info) => { if (info.windowId === windowId) void bindActiveTab() })
// a navigation of the bound tab: only when its port is gone (« complete » also fires for frames loading inside Sheets)
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && info.status === 'complete' && port === null) void bindActiveTab() })

// --- a selection: the register first, then its rows ----------------------------------------------------------------

const rowKey = (m, sel) => (sel.kind === 'row' ? `${m.spreadsheetId}#${m.gid}#${sel.row}` : null)
const registerOf = (m) => (typeof m.spreadsheetId === 'string' && Number.isSafeInteger(m.gid) ? `${m.spreadsheetId}#${m.gid}` : null)

function onSelection(m) {
  if (!m || m.type !== 'selection') return
  const sel = parseNameBox(m.nameBox)
  const here = registerOf(m)
  // another register (spreadsheet or tab) is handled BEFORE any rule that ignores a selection (plan §8 n° 1)
  if (here === null || here !== ctx) return enterRegister(m, here, sel)
  if (halted) return
  if (mode === 'confirm' && confirmFrom === 'list') return // a list confirmation ignores row changes (plan §7 n° 4)
  if (mode === 'queue' || mode === 'add') return // the queue view and the add form ignore row changes: they are left by a button
  // moving within the row already taken in asks nothing again (each lookup is a Google read)
  const key = rowKey(m, sel)
  if (key && session.sameRow(key)) return
  session.forgetRow() // another row (A → B → A within the debounce must look A up again)
  // a detail's actions go at once: never a click on row 9 while row 10 is selected (Codex r1 #3); the list stays
  if (mode !== 'list') { mode = 'detail'; render() }
  clearTimeout(debounce)
  const ticket = session.ticket() // a newer selection voids every older row answer at once
  debounce = setTimeout(() => { void handle(m, ticket) }, DEBOUNCE_MS)
}

/** The bound tab reports a register (its first selection, or another tab of the spreadsheet): the list of this register,
 *  without leaving it for the row selected at arrival (plan §7 n° 4: the context and the row are compared, not a flag). */
function enterRegister(m, here, sel) {
  session.newContext() // voids the previous register's list reads, its confirmation and its rows (plan §8 n° 1)
  leaveRegister()
  if (here === null) return message(T.openSheet)
  ctx = here
  reg = { spreadsheetId: m.spreadsheetId, gid: m.gid }
  session.showRow(rowKey(m, sel))
  // the last list of this register (same token) is shown at once, then read again when the delay allows (plan §7 n° 4)
  if (!(list && list.ctx === ctx)) listNote = { text: T.looking, cls: 'muted' }
  renderList()
  requestRead('refresh')
}

async function handle(m, ticket) {
  if (!session.isCurrent(ticket)) return
  if (!token) return renderLogin('')
  const sel = parseNameBox(m.nameBox)
  const inList = mode === 'list'
  // in the list, only a request leaves it: any other outcome keeps the list on screen (plan §7 n° 4)
  const tell = (text, cls = 'muted') => (inList ? note(text, cls, true) : rowMessage(text, cls))
  if (sel.kind !== 'row') return inList ? undefined : rowMessage(sel.kind === 'multi' ? T.oneRow : T.pickRow)
  if (!session.allowLookup()) return tell(T.tooMany, 'error')
  session.showRow(rowKey(m, sel))
  if (!inList) message(T.looking)
  const r = await lookup(fetch, token, { spreadsheetId: m.spreadsheetId, gid: m.gid, row: sel.row })
  if (!session.isCurrent(ticket)) return
  if (r.kind === 'ok') return showDetail(ticket, { row: sel.row, key: rowKey(m, sel), botId: r.botId, conversationId: r.conversationId }, tell)
  if (r.kind === 'expired') return expire()
  if (r.kind === 'not_a_request') return tell(T.noRequest)
  session.forgetRow() // a failed lookup can be asked again by coming back to the row
  if (r.kind === 'not_a_register') return tell(T.notRegister)
  if (r.kind === 'unreachable') return tell(T.unreachable, 'error')
  if (r.kind === 'rate') return tell(T.tooMany, 'error')
  if (r.kind === 'forbidden') return tell(T.noAccess, 'error')
  return tell(T.network, 'error')
}

// --- the list « À traiter » ------------------------------------------------------------------------------------------

/** A line under the list's title. An OUTCOME (a resolve's result, a row's lookup) stays until the receptionist acts
 *  again; a TRANSIENT line (recherche, actualisation, non actualisée) is what a background read replaces. */
function note(text, cls = 'muted', outcome = false) {
  listNote = text ? { text, cls, outcome } : null
  if (reads() && listStatus?.isConnected) say(listStatus, text ?? '', cls)
}

/** A background read's own line. Over a retained outcome both are shown, and the outcome stays stored: the next
 *  successful read shows it alone again. */
function readNote(text, cls) {
  if (!listNote?.outcome) return note(text, cls)
  if (reads() && listStatus?.isConnected) say(listStatus, `${listNote.text} ${text}`, cls)
}

function renderList() {
  listStatus = null
  if (halted) return message(halted.text, halted.cls)
  const shown = list && list.ctx === ctx ? list : null
  const status = el('p', { role: 'status', class: listNote?.cls ?? 'muted', text: listNote?.text ?? '' })
  listStatus = status
  const refresh = el('button', { type: 'button', class: 'secondary', text: T.refresh })
  refresh.addEventListener('click', () => requestRead('refresh', true))
  let more = null
  if (shown?.hasNext) {
    more = el('button', { type: 'button', class: 'secondary', text: T.more })
    more.addEventListener('click', () => requestRead('more', true))
  }
  let body = null
  const c = cbFor(shown)
  if (shown) body = shown.items.length ? el('ul', { class: 'items' }, ...shown.items.map((it) => itemNode(it, c))) : el('p', { class: 'muted', text: T.nothing })
  render(el('h2', { text: shown ? T.toHandleCount(shown.items.length, shown.hasNext) : T.toHandle }), status, callbackHead(c), body,
    el('div', { class: 'actions' }, refresh, more))
}

// --- callbacks (L3d) --------------------------------------------------------------------------------------------------

const cbFor = (shown) => (shown && cb && cb.botId === shown.botId ? cb : null)

/** Under the title: why the button is off (once), or who the calls name; and « Ma file (n) », which opens her queue — also
 *  while the callbacks are off: her calls launched before stay hers to suspend or clear (Codex r1 #8). */
function callbackHead(c) {
  if (!c) return null
  const q = myQueue(c.attempts)
  const n = q.queued.length + (q.live ? 1 : 0)
  // 0.4.1: reachable with an empty queue too — her calls ended today are read there (design 2026-12-14 §2.3)
  const b = el('button', { type: 'button', class: 'link', text: T.myQueueButton(n) })
  if (editingName) b.disabled = true
  b.addEventListener('click', openQueue)
  const queue = n > 0 ? el('p', { class: 'meta' }, b, ' — ', c.available && c.running ? T.queueRunShort : T.queuePauseShort) : el('p', { class: 'meta' }, b)
  if (!c.available) return el('div', { class: 'callbacks' }, el('p', { class: 'muted', text: T.callbackOff[c.reason] ?? T.callbackOff.other }), queue)
  return el('div', { class: 'callbacks' }, nameLine(), queue)
}

// --- her queue (L3e) -----------------------------------------------------------------------------------------------------

function openQueue() {
  if (mode !== 'list' || editingName) return
  clearTimeout(debounce)
  session.forgetRow()
  session.ticket() // a row lookup in flight never moves the queue view to a detail
  mode = 'queue'
  clearAsk = false
  renderQueue()
  arm()
}

/** A call's client, from the list « À traiter » (by thread): a nameless one is « Client sans nom », as in the list; a client
 *  beyond the loaded page is « Client ». */
function nameOf(a) {
  const it = list?.items.find((i) => i.threadId === a.threadId)
  return it ? it.displayName?.trim() || T.noName : T.client
}

/** The same, for an ended call of « Ma file » (it carries its request, not its thread). */
function nameOfKey(requestKey) {
  const it = list?.items.find((i) => i.requestKey === requestKey)
  return it ? it.displayName?.trim() || T.noName : T.client
}

function renderQueue() {
  listStatus = null
  const status = el('p', { role: 'status', class: listNote?.cls ?? 'muted', text: listNote?.text ?? '' })
  listStatus = status
  const c = cbFor(list && list.ctx === ctx ? list : null)
  if (!c) return render(el('h2', { text: T.queueTitle }), status, backButton())
  const q = myQueue(c.attempts)
  if (!q.queued.length) clearAsk = false // a question about calls that are gone never comes back by itself (review r1 #4)
  // each render re-arms its buttons: a double click, or a click aimed at a row the re-render moved, lands on nothing (r1 #1)
  const armedAt = Date.now() + CALLBACK_CLICK_ARM_MS
  const btn = (text, cls, onClick, o = {}) => {
    const b = el('button', { type: 'button', class: cls, text, ...(o.label ? { 'aria-label': o.label, title: o.label } : {}) })
    if (cbBusy || o.off) b.disabled = true
    b.addEventListener('click', () => { if (Date.now() >= armedAt) onClick() })
    return b
  }
  const nodes = [el('h2', { text: T.queueTitle }), status]
  if (!q.live && !q.queued.length) nodes.push(el('p', { class: 'muted', text: T.queueEmpty }))
  // the callbacks off: nothing leaves — said instead of « en cours » / « lancez-la » (Codex r1 #8)
  else if (!c.available) nodes.push(el('p', { class: 'muted', text: T.callbackOff[c.reason] ?? T.callbackOff.other }))
  else nodes.push(el('p', { class: 'meta', text: c.running ? T.queueRunning : q.ready ? T.queuePaused : T.queueStopped }))
  if (q.live) nodes.push(el('p', { class: 'live', text: T.queueInCall(nameOf(q.live)) })) // never a button: it cannot be stopped
  // 0.4.1: the server's estimate, as it wrote it (« vers » — the admission still decides); null = nothing launched
  if (c.available && c.nextDial) nodes.push(el('p', { class: 'meta next-dial', text: c.nextDial.label }))
  if (q.queued.length) {
    nodes.push(el('ol', { class: 'items queue' }, ...q.queued.map((a, i) => {
      const name = nameOf(a)
      return el('li', { class: 'item' },
        el('div', { class: 'name', text: name }),
        el('div', { class: 'meta goal', text: goalLabel(a.goal) }), // 0.5.0: the goal she set at the add
        el('div', { class: 'actions' },
          btn('↑', 'secondary', () => { void move(a.attemptId, 'up') }, { label: T.moveUp(name), off: i === 0 }),
          btn('↓', 'secondary', () => { void move(a.attemptId, 'down') }, { label: T.moveDown(name), off: i === q.queued.length - 1 }),
          btn(T.cancelCall, 'secondary', () => { void withdraw(a.attemptId) }, { label: T.cancelCallOf(name) })))
    })))
  }
  const actions = []
  if (q.ready > 0 && c.available) actions.push(btn(T.launch, 'primary', () => { void command('launch') }))
  if (c.running) actions.push(btn(T.suspend, 'secondary', () => { void command('suspend') }))
  if (q.queued.length && !clearAsk) actions.push(btn(T.clearQueue, 'danger', () => { clearAsk = true; renderQueue() }))
  if (actions.length) nodes.push(el('div', { class: 'actions' }, ...actions))
  let no = null
  if (clearAsk && q.queued.length) {
    no = btn(T.clearNo, 'secondary', () => { clearAsk = false; renderQueue() })
    nodes.push(el('div', { class: 'confirm' }, el('p', { text: T.clearConfirm(q.queued.length, q.live !== null) }), el('div', { class: 'actions' },
      btn(T.clearYes, 'danger', () => { clearAsk = false; void command('clear') }), no)))
  }
  // 0.4.1: her calls ended today — read only, never a button (nothing left to launch, move or cancel)
  if (c.history?.length) {
    nodes.push(el('h3', { text: T.queueHistoryTitle }), el('ol', { class: 'items history' }, ...c.history.map((h) =>
      el('li', { class: 'item' }, el('div', { class: 'name', text: nameOfKey(h.requestKey) }), el('div', { class: 'meta', text: historyLine(h) }),
        // 0.5.0 (design 2026-12-14 rappels-mission §0 #7): the register refused this call's report
        reportLine(h) ? el('div', { class: 'meta report-failed', text: reportLine(h) }) : null))))
  }
  nodes.push(backButton())
  render(...nodes)
  no?.focus() // the safe answer has the focus, as in the resolve confirmation
}

/** The server's « running » rule on the attempts as shown: a launched open callback of hers. */
const runningOf = (attempts) => attempts.some((a) => a.mine && a.launched && ['queued', 'dialing', 'in_call'].includes(a.state))

/** « Lancer » / « Suspendre » / « Vider la file »: one write at a time; the attempts as shown NOW are updated by id, then the
 *  list is read again (a refusal or an unknown outcome: the read says). */
async function command(op) {
  if (cbBusy || !cb || mode !== 'queue') return
  const t = session.listTicket()
  const botId = cb.botId
  const shown = cb // the optimism applies to the attempts it was asked on, never to a read that came in meanwhile (Codex r1 #4)
  const live = myQueue(cb.attempts).live !== null
  cbBusy = true
  renderQueue()
  let r
  try { r = await queueCommand(fetch, token, op, botId) } finally { cbBusy = false }
  if (!session.isListCurrent(t)) return refreshList()
  if (r.kind === 'expired') return expire()
  cbChangedAt = Date.now()
  if (r.kind === 'ok') {
    if (cb === shown && cb.botId === botId) {
      for (const a of cb.attempts.filter((x) => x.mine)) {
        if (op === 'launch' && a.state === 'queued') a.launched = true
        if (op === 'suspend' && ['queued', 'dialing', 'in_call'].includes(a.state)) a.launched = false
        if (op === 'clear' && a.state === 'queued') { a.state = 'cancelled'; a.closeReason = 'withdrawn' }
        if (op === 'clear' && (a.state === 'dialing' || a.state === 'in_call')) a.launched = false
      }
      cb.running = runningOf(cb.attempts)
    }
    cbOutcome(op === 'launch' ? T.launched : op === 'suspend' ? T.suspended(live) : T.cleared, 'ok')
  } else {
    cbOutcome(r.kind === 'rate' ? T.callbackRate : r.kind === 'refused' ? (r.message || T.queueFailed) : T.queueUnknown, 'error')
  }
  if (r.kind !== 'rate') requestRead('refresh')
  refreshList()
}

/** « ↑ / ↓ »: the two positions swapped as shown once the server says it moved; else the list read again. */
async function move(attemptId, direction) {
  if (cbBusy || !cb || mode !== 'queue') return
  const t = session.listTicket()
  const botId = cb.botId
  const shown = cb // the swap is relative: only on the attempts it was asked on (review r1 #2)
  cbBusy = true
  renderQueue()
  let r
  try { r = await moveCallback(fetch, token, attemptId, direction) } finally { cbBusy = false }
  if (!session.isListCurrent(t)) return refreshList()
  if (r.kind === 'expired') return expire()
  cbChangedAt = Date.now()
  if (r.kind === 'ok' && r.moved && cb !== shown) requestRead('refresh') // a read came in meanwhile: it may already show the move
  else if (r.kind === 'ok' && r.moved && cb?.botId === botId) {
    const q = myQueue(cb.attempts).queued
    const i = q.findIndex((a) => a.attemptId === attemptId)
    const j = direction === 'up' ? i - 1 : i + 1
    if (i >= 0 && q[j] && q[i].position !== null && q[j].position !== null) [q[i].position, q[j].position] = [q[j].position, q[i].position]
    else requestRead('refresh')
  } else if (r.kind !== 'ok' || !r.moved) {
    cbOutcome(r.kind === 'ok' ? T.moveRaced : r.kind === 'gone' ? T.callbackGone : r.kind === 'rate' ? T.callbackRate
      : r.kind === 'refused' ? (r.message || T.queueFailed) : T.queueUnknown, 'error')
    if (r.kind !== 'rate') requestRead('refresh')
  }
  refreshList()
}

function nameLine() {
  if (!meInfo) return null
  if (editingName) return nameForm()
  const who = spokenName(meInfo)
  const edit = el('button', { type: 'button', class: 'link', text: T.callbackEdit })
  edit.addEventListener('click', () => { editingName = true; renderList() })
  return el('p', { class: 'meta' }, who ? T.callbackAs(who) : T.callbackAsEstablishment, ' · ', edit)
}

/** Edited in place, checked with the server's own rule before it is sent (the server decides). */
function nameForm() {
  const input = el('input', { type: 'text', autocomplete: 'off', value: meInfo.callbackName ?? meInfo.firstName ?? '' })
  const save = el('button', { type: 'submit', class: 'primary', text: T.save })
  if (nameSaving) save.disabled = true
  const cancel = el('button', { type: 'button', class: 'secondary', text: T.no })
  const err = el('p', { class: 'error', role: 'alert' })
  const form = el('form', { class: 'name-form' }, el('label', {}, T.callbackNameLabel, input), el('div', { class: 'actions' }, save, cancel), err)
  cancel.addEventListener('click', () => { editingName = false; renderList() })
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const n = normalizeCallbackName(input.value)
    if (!n.ok) { err.textContent = T.callbackNameInvalid; return }
    if (nameSaving) return
    nameSaving = true
    save.disabled = true
    const asked = token
    let r
    try { r = await setCallbackName(fetch, token, n.value) } finally { nameSaving = false }
    if (token !== asked) return // another account: nothing of this one is shown
    if (r.kind === 'expired') return expire()
    // the member's own name, whatever the register on screen now (review r1 #3): kept even when the form is gone
    if (r.kind === 'ok') meInfo = { ...meInfo, callbackName: n.value }
    // an uncertain answer may have written: the name is read again (Codex r1)
    else if (r.kind !== 'invalid') void loadMe()
    if (!form.isConnected) return refreshList()
    save.disabled = false
    if (r.kind !== 'ok') { err.textContent = r.kind === 'invalid' ? (r.message || T.callbackNameInvalid) : T.network; return }
    editingName = false
    renderList()
  })
  return form
}

/** An item's callback: its attempt's line, « Retirer » on her own queued one, « Rappeler » when none is open. */
function callbackRow(it, c) {
  if (!c || !c.available) return null
  const a = attemptOf(c.attempts, it.threadId)
  const nodes = []
  const line = a ? attemptLine(a) : null
  if (line) nodes.push(el('span', { class: 'meta', text: line }))
  // each of HER queued callbacks on this thread (two requests of one client merged into it keep their own — Codex r1 #2)
  for (const own of c.attempts.filter((x) => x.threadId === it.threadId && x.state === 'queued' && x.mine)) {
    const w = el('button', { type: 'button', class: 'secondary', text: T.withdraw })
    if (cbBusy || editingName) w.disabled = true
    w.addEventListener('click', () => { void withdraw(own.attemptId) })
    nodes.push(w)
  }
  if (!a || !isOpen(a)) {
    if (it.callbackNumber) {
      const b = el('button', { type: 'button', class: 'secondary', text: T.callBack })
      if (cbBusy || editingName) b.disabled = true
      const armedAt = Date.now() + CALLBACK_CLICK_ARM_MS
      b.addEventListener('click', () => { if (Date.now() >= armedAt) openAdd(it) })
      nodes.push(b)
    } else nodes.push(el('span', { class: 'meta', text: T.noNumber }))
  }
  return el('div', { class: 'actions callback' }, ...nodes)
}

/** A write's outcome, kept until the receptionist acts again. */
const cbOutcome = (text, cls) => note(text, cls, true) // in place too: the list is not re-rendered over the name form

/** « Ajouter à ma file » (0.5.0, design 2026-12-14 rappels-mission v0.4 §1, §4): the form of her mission replaces the list.
 *  Like the confirmation, it reads nothing in the background and ignores row changes: what she types stays. */
function openAdd(it) {
  if (cbBusy || editingName || !cb?.available || mode !== 'list') return
  clearTimeout(debounce)
  session.forgetRow()
  session.ticket() // a row lookup in flight never moves the form to a detail
  mode = 'add'
  renderAdd(it)
}

function renderAdd(it) {
  const name = it.displayName?.trim() || T.noName
  // 0.5.1 (design 2026-12-15 rappels-message-lu v0.3 §2.1): four goals, « Autre » gone
  const goal = el('select', {}, ...FORM_GOALS.map((g) => el('option', { value: g, text: T.goals[g] })))
  goal.value = 'complete'
  const expected = el('p', { class: 'meta expected' })
  const noteLabel = el('span')
  // no native maxlength: it counts UTF-16 units and cuts a valid message with emoji — the counter and `missionOf` bound
  // it in code points, as the server does (Codex lot 2 r1 #8)
  const note = el('textarea', { rows: '3' })
  const noteField = el('label', { class: 'note' }, noteLabel, note)
  const counter = el('p', { class: 'meta counter' })
  // 0.5.1 (§2.4): the language advice, no link, and the call's transcript keeps the message
  const help = el('p', { class: 'meta help', text: T.noteHelp })
  const add = el('button', { type: 'submit', class: 'primary', text: T.add })
  const cancel = el('button', { type: 'button', class: 'secondary', text: T.no })
  const err = el('p', { class: 'error', role: 'alert' })
  const form = el('form', { class: 'add-form' }, el('label', {}, T.goalLabel, goal), expected,
    noteField, counter, help, el('div', { class: 'actions' }, add, cancel), err)
  // the expected result, the message field (« Compléter » takes none: hidden) and whether « Ajouter » may be clicked follow the
  // goal and the text
  const sync = () => {
    const withMessage = noteRequired(goal.value)
    expected.textContent = T.expectedResult(T.goalResults[goal.value])
    noteLabel.textContent = T.noteLabel(goal.value)
    noteField.hidden = !withMessage
    counter.hidden = !withMessage
    help.hidden = !withMessage
    note.setAttribute('aria-required', String(withMessage))
    counter.textContent = T.noteCount([...note.value].length, NOTE_MAX)
    add.disabled = cbBusy || !missionOf(goal.value, note.value).ok
  }
  goal.addEventListener('change', sync)
  note.addEventListener('input', sync)
  cancel.addEventListener('click', () => { if (mode === 'add' && !cbBusy) toList() })
  // a double click on « Ajouter à ma file » never lands on « Ajouter » (Codex r1 #1)
  const armedAt = Date.now() + CALLBACK_CLICK_ARM_MS
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const m = missionOf(goal.value, note.value)
    if (Date.now() < armedAt || !m.ok) return
    void addCallback(it, m.mission, { form, add, cancel, err, sync })
  })
  sync()
  render(el('h2', { text: T.callBack }), el('p', { class: 'name', text: name }), form)
  goal.focus()
}

/** « Ajouter »: one write at a time. Back to the list with its outcome — except when nothing was written and her text is
 *  worth keeping (her mission refused, too many requests): the form stays. */
async function addCallback(it, mission, ui) {
  if (cbBusy || !cb || mode !== 'add') return
  const t = session.listTicket()
  const botId = cb.botId
  cbBusy = true
  ui.add.disabled = true
  ui.cancel.disabled = true
  ui.err.textContent = ''
  let r
  try { r = await enqueueCallback(fetch, token, botId, it.requestKey, mission) } finally { cbBusy = false }
  if (!session.isListCurrent(t)) return refreshList() // another register, tab or token: the list of that one is on screen
  if (r.kind === 'expired') return expire()
  cbChangedAt = Date.now()
  // still current ⇒ still this form: « Annuler » was off, and anything else that leaves it voids the list ticket
  if (r.kind === 'invalid_mission' || r.kind === 'rate') {
    ui.cancel.disabled = false
    ui.sync()
    // a closed sentence: the server's answer never carries her instruction back (it may hold personal data)
    ui.err.textContent = r.kind === 'rate' ? T.callbackRate : T.missionInvalid
    return
  }
  const name = it.displayName?.trim() || T.noName
  if (r.kind === 'ok') {
    // upserted by id: a read that already shows it adds no second one (Codex r1 #5)
    if (cb?.botId === botId && !cb.attempts.some((x) => x.attemptId === r.attemptId)) {
      // launched only while her queue runs (the server's rule, read in its INSERT); placed last of her queue
      const last = myQueue(cb.attempts).queued.reduce((m, a) => Math.max(m, a.position ?? 0), 0)
      cb.attempts.unshift({ attemptId: r.attemptId, threadId: it.threadId, state: 'queued', outcome: null, endedAt: null, mine: true,
        closeReason: null, launched: cb.running === true, position: last + 1, goal: mission?.goal ?? null, reportFailed: false })
    }
    // the client named: a click that landed on a row the list moved under the cursor is seen (review r1 #4); launched or
    // ready is the server's call (its queue may have stopped since the last read): the read says (L3e r1 #3)
    return toList({ text: T.callbackAdded(name), cls: 'ok' }, true)
  }
  if (r.kind === 'refused') return toList({ text: r.message || T.callbackFailed, cls: 'error' }, true)
  // may have been written: the list read again says (never a second POST by itself)
  toList({ text: T.callbackUnknown, cls: 'error' }, true)
}

async function withdraw(attemptId) {
  if (cbBusy || editingName || !reads()) return
  const t = session.listTicket()
  const asked = cb?.attempts.find((x) => x.attemptId === attemptId)
  const name = asked ? nameOf(asked) : T.client // the client named: a click on a row that moved is seen (L3e r1 #1)
  cbBusy = true
  refreshList()
  let r
  try { r = await cancelCallback(fetch, token, attemptId) } finally { cbBusy = false }
  if (!session.isListCurrent(t)) return refreshList()
  if (r.kind === 'expired') return expire()
  cbChangedAt = Date.now()
  if (r.kind === 'ok') {
    // the attempt as shown NOW: a read may have replaced the list while the DELETE waited (Codex r1 #5)
    const a = cb?.attempts.find((x) => x.attemptId === attemptId)
    if (a) { a.state = 'cancelled'; a.closeReason = 'withdrawn' }
    cbOutcome(T.callbackWithdrawn(name), 'ok')
  } else {
    cbOutcome(r.kind === 'gone' ? T.callbackGone : r.kind === 'rate' ? T.callbackRate : T.network, 'error')
    if (r.kind !== 'rate') requestRead('refresh')
  }
  refreshList()
}

/** A callbacks read: applied unless a write of this panel came after it began; a failure keeps this agent's last state. */
function applyCallbacks(c, botId, startedAt) {
  if (c.kind === 'ok') {
    // every field the views read is carried over here (Codex r2 #5: this is the second reconstruction of the answer)
    if (cbChangedAt < startedAt) {
      cb = { botId, available: c.available, reason: c.reason, attempts: c.attempts, running: c.running, nextDial: c.nextDial, history: c.history }
    }
    if (c.available && !meAsked) void loadMe()
  } else if (c.kind === 'forbidden' || cb?.botId !== botId) cb = null
}

function itemNode(it, c) {
  const meta = [it.lastUserAt !== null ? T.when(it.lastUserAt) : '', T.channel(it.channelsUsed)].filter(Boolean).join(' · ')
  const who = it.assignedToUserId === null ? null : it.isMine ? T.takenByYou : T.takenBy(it.assignedToName || T.someone)
  const open = el('a', { class: 'button secondary', href: conversationUrl(conversationOfKey(it.requestKey)), target: '_blank', rel: 'noopener noreferrer', text: T.open })
  let resolve = null
  if (mayResolve(it)) {
    resolve = el('button', { type: 'button', class: 'primary', text: T.resolveShort })
    resolve.addEventListener('click', () => { if (mode === 'list') openListConfirm(it) })
  }
  return el('li', { class: 'item' },
    el('div', { class: 'name', text: it.displayName?.trim() || T.noName }),
    meta ? el('div', { class: 'meta', text: meta }) : null,
    el('p', { class: 'summary', text: it.requestSummary || it.lastUserMessageExcerpt || '' }),
    who ? el('p', { class: 'meta', text: who }) : null,
    el('div', { class: 'actions' }, open, resolve),
    callbackRow(it, c))
}

/** Back to the list (« ← Retour », « Annuler », after a final click), read again at once when asked. */
function toList(noteArg = null, refresh = false) {
  clearTimeout(debounce)
  session.forgetRow() // « Retour » then the same row looks it up again (plan §7 n° 4)
  session.ticket() // and the detail's answers still in flight are void
  editingName = false // a name form opened before leaving the list never comes back with it (review r1 #1)
  mode = 'list'
  confirmFrom = null
  listNote = noteArg ? { ...noteArg, outcome: true } : null
  renderList()
  if (refresh) requestRead('refresh')
  else arm()
}

/** A list read is asked (open, tab return, a button): it runs once the shared delay allows. After a 429 nothing is asked
 *  before the next scheduled read, from any button (plan §1 lot 5). */
function requestRead(kind, byHand = false) {
  if (rateBlocked) {
    if (byHand) note(T.notRefreshedRate, 'error')
    return arm()
  }
  if (wanted !== 'refresh') wanted = kind // a refresh restarts at page 1: it wins over « Voir plus »
  if (byHand) note(T.refreshing, 'muted')
  arm()
}

/** The single list-read timer: the asked read once LIST_MIN_GAP_MS has passed since the last read began, else the next
 *  read in LIST_POLL_MS. Only while the list of a register is on screen, never while a read is in flight. */
function arm() {
  clearTimeout(readTimer)
  readTimer = null
  if (!reads() || ctx === null || halted || reading) return
  const at = lastReadAt + (wanted ? LIST_MIN_GAP_MS : LIST_POLL_MS)
  readTimer = setTimeout(fire, Math.max(0, at - Date.now()))
}

function fire() {
  readTimer = null
  // a hidden panel reads nothing; it reads again when it is shown (the visibilitychange listener below)
  if (!reads() || ctx === null || halted || reading || document.hidden) return
  if (!wanted) rateBlocked = false // the scheduled read: the next attempt after a 429
  const kind = wanted ?? 'refresh'
  wanted = null
  void readList(kind)
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && reads() && ctx !== null && !halted) requestRead('refresh')
})

async function readList(kind) {
  const t = session.listTicket()
  const more = kind === 'more' && list?.ctx === ctx && list.hasNext ? list : null
  reading = true
  const startedAt = Date.now()
  lastReadAt = startedAt
  try {
    let botId = more?.botId
    if (!more) {
      // the register's agent is asked before every page 1: none is kept (plan §8 n° 4)
      const b = await registerBot(fetch, token, reg)
      if (!session.isListCurrent(t)) return
      if (b.kind !== 'ok') return listFailed(b)
      botId = b.botId
    }
    const page = more ? more.page + 1 : 1
    // page 1 reads the agent's callbacks beside it (one more request per read, in the relay's 30 / min per organisation)
    const [r, c] = await Promise.all([toHandle(fetch, token, botId, page), more ? null : callbacks(fetch, token, botId)])
    if (!session.isListCurrent(t)) return
    if (r.kind !== 'ok') return listFailed(r)
    if (c?.kind === 'expired') return expire()
    if (c) applyCallbacks(c, botId, startedAt)
    // the callbacks read failed (the list did not): said under the title; a 429 holds the reads like the list's (Codex r1 #6)
    const cbFailed = c && c.kind !== 'ok' && c.kind !== 'forbidden' && cb?.botId === botId
    // a client resolved while this read was in flight stays gone; what this read saw is not remembered any longer
    const items = r.items.filter((i) => !(resolvedAt.get(i.threadId) >= startedAt))
    for (const [id, at] of resolvedAt) if (at < startedAt) resolvedAt.delete(id)
    if (more) {
      const seen = new Set(more.items.map((i) => i.threadId)) // « Voir plus » never shows a client twice
      more.items.push(...items.filter((i) => !seen.has(i.threadId)))
      more.page = page
      more.hasNext = r.hasNext
    } else {
      list = { ctx, botId, items, page: 1, hasNext: r.hasNext }
    }
    if (!listNote?.outcome) listNote = null // an outcome stays until the receptionist acts again
    if (mode === 'list' && !editingName) renderList()
    else if (mode === 'queue') renderQueue()
    if (cbFailed) {
      if (c.kind === 'rate') { rateBlocked = true; wanted = null }
      readNote(c.kind === 'rate' ? T.cbNotRefreshedRate : T.cbNotRefreshed, 'error')
    }
  } finally {
    reading = false
    arm()
  }
}

function listFailed(r) {
  if (r.kind === 'expired') return expire()
  if (r.kind === 'not_a_register' || r.kind === 'forbidden') {
    // nothing more is read for this register until it is reported again (tab return): a register bound later is seen then
    halted = r.kind === 'not_a_register' ? { text: T.notRegister, cls: 'muted' } : { text: T.noAccess, cls: 'error' }
    if (list?.ctx === ctx) list = null
    if (reads()) { mode = 'list'; renderList() }
    return
  }
  if (r.kind === 'rate') {
    rateBlocked = true
    wanted = null
    return readNote(T.notRefreshedRate, 'error')
  }
  readNote(T.notRefreshed, 'error') // an older runtime's answer (no echo), a network failure, a timeout: the list stays
}

// --- a row's detail ----------------------------------------------------------------------------------------------------

function backButton() {
  const b = el('button', { type: 'button', class: 'link', text: T.back })
  b.addEventListener('click', () => toList())
  return b
}

/** A row's outcome other than a request, from a detail: said, with the way back to the list. */
function rowMessage(text, cls = 'muted') {
  mode = 'detail'
  render(el('p', { class: cls, text }), backButton())
}

/** A row's state is read at its selection (owner 12-11, the 0.1.2 « état d'emblée » back): a handled request, another
 *  agent's thread or another operator's offers no « Résoudre le fil… ». One read per recognised row, so as many as the
 *  lookups (LOOKUPS_PER_MIN), one locator at a time: when the locator is busy or the read fails, the detail says « État
 *  non vérifié. » and reads at the click (design « À traiter » §2.4). */
async function showDetail(ticket, req, tell) {
  if (locatorBusy) return renderDetail(ticket, req, T.notChecked)
  const r = await readThread(req.conversationId)
  if (!session.isCurrent(ticket)) return
  if (r.kind === 'expired') return expire()
  const decision = r.kind === 'ok' ? decideResolve(r.item, req) : null
  // a thread of another agent: not a request of this register; from the list, the list stays (plan §7 n° 4)
  if (decision === 'mismatch') return tell(T.noRequest)
  if (decision === 'nothing') return renderSettled(req, T.nothingToHandle)
  if (decision === 'not_yours') return renderSettled(req, T.notYours)
  renderDetail(ticket, req, decision === null ? T.notChecked : '')
}

/** A detail with nothing to resolve from here: « Ouvrir » and why. */
function renderSettled(req, text) {
  mode = 'detail'
  const open = el('a', { class: 'button secondary', href: conversationUrl(req.conversationId), target: '_blank', rel: 'noopener noreferrer', text: T.open })
  render(el('h2', { text: T.request(req.row) }), el('div', { class: 'actions' }, open), el('p', { class: 'muted', role: 'status', text }), backButton())
}

/** The detail that offers « Résoudre le fil… »: the thread is read again when it is clicked (plan §1 lot 5). `note` says
 *  when the state could not be checked at the selection. */
function renderDetail(ticket, req, note = '') {
  mode = 'detail'
  const open = el('a', { class: 'button secondary', href: conversationUrl(req.conversationId), target: '_blank', rel: 'noopener noreferrer', text: T.open })
  const resolve = el('button', { type: 'button', class: 'primary', text: T.resolve })
  const status = el('p', { class: 'muted', role: 'status', text: note })
  resolve.addEventListener('click', () => { void openDetailConfirm(ticket, req, resolve, status) })
  render(el('h2', { text: T.request(req.row) }), el('div', { class: 'actions' }, open, resolve), status, backButton())
}

/** The inbox locator, one read at a time; every read ends within api.js's delay, so the next click is never held longer. */
async function readThread(conversationId) {
  if (locatorBusy) return { kind: 'busy' }
  locatorBusy = true
  try { return await threadOf(fetch, token, conversationId) } finally { locatorBusy = false }
}

/** « Résoudre le fil… »: the thread is read to name the client and to decide (design §7 n° 3). */
async function openDetailConfirm(ticket, req, button, status) {
  if (!session.isCurrent(ticket)) return
  button.disabled = true
  say(status, T.looking, 'muted')
  const r = await readThread(req.conversationId)
  if (!session.isCurrent(ticket)) return
  button.disabled = false
  if (r.kind === 'expired') return expire()
  if (r.kind === 'busy') return say(status, T.busy, 'error')
  if (r.kind === 'rate') return say(status, T.tooMany, 'error')
  if (r.kind === 'gone') return say(status, T.gone, 'error')
  if (r.kind !== 'ok') return say(status, T.network, 'error')
  const decision = decideResolve(r.item, req)
  if (decision === 'mismatch') return say(status, T.noRequest, 'error') // a thread of another agent: not a request of this register
  // nothing to resolve from here: the button goes, as at the selection (owner 12-11)
  if (decision === 'nothing') return renderSettled(req, T.nothingToHandle)
  if (decision === 'not_yours') return renderSettled(req, T.notYours)
  confirmResolve({ from: 'detail', ticket, req, shown: r.item, conversationId: req.conversationId })
}

// --- the confirmation and its final click -----------------------------------------------------------------------------

/** « Résoudre » on a list item: the confirmation names the client from the list, nothing is read before the final click. */
function openListConfirm(it) {
  // a lookup started before must not move to a detail mid-confirmation; moving within that row later looks it up again
  clearTimeout(debounce)
  session.forgetRow()
  session.ticket()
  confirmResolve({ from: 'list', ticket: session.listTicket(), shown: it, conversationId: conversationOfKey(it.requestKey) })
}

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

function drop(threadId) {
  if (list) list.items = list.items.filter((i) => i.threadId !== threadId)
}

function confirmResolve(c) {
  mode = 'confirm'
  confirmFrom = c.from
  // a list confirmation lives as long as its register, token and tab; a detail's as long as its row (lib/session.js)
  const current = () => (c.from === 'list' ? session.isListCurrent(c.ticket) : session.isCurrent(c.ticket))
  const shown = c.shown
  const name = shown.displayName && shown.displayName.trim() ? shown.displayName.trim().slice(0, 80) : T.thisClient
  // the inbox names a client known only by its e-mail / phone with that identifier: its masked end would repeat it
  const mask = shown.displayName?.trim() === shown.strongIdentifier?.trim() ? '' : maskIdentifier(shown.strongIdentifier)
  const yes = el('button', { type: 'button', class: 'danger', text: T.yes })
  const no = el('button', { type: 'button', class: 'secondary', text: T.no })
  const status = el('p', { role: 'status' })
  const retry = (text) => { yes.disabled = false; no.disabled = false; yes.textContent = T.yes; say(status, text, 'error') }
  no.addEventListener('click', () => {
    if (!current()) return
    if (c.from === 'list') toList()
    else renderDetail(c.ticket, c.req)
  })
  yes.addEventListener('click', async () => {
    if (!current()) return
    yes.disabled = true
    no.disabled = true
    yes.textContent = T.resolving
    if (c.from === 'detail') {
      // the row selected NOW must still be the row shown: a change the poll has not seen yet resolves nothing
      const now = await selectionNow()
      if (!current()) return
      if (!now || rowKey(now, parseNameBox(now.nameBox)) !== c.req.key) return retry(T.selectionChanged)
    }
    // the final click reads the thread again: any change since it was shown resolves nothing (plan §1 lot 5, §8 n° 2)
    const r = await readThread(c.conversationId)
    if (!current()) return
    if (r.kind === 'expired') return expire()
    if (r.kind === 'busy') return retry(T.busy)
    if (r.kind === 'rate') return retry(T.tooMany)
    if (r.kind === 'gone') return toList({ text: T.gone, cls: 'error' }, true)
    if (r.kind !== 'ok') return retry(T.network)
    if (!unchanged(shown, r.item)) return toList({ text: T.changedSince, cls: 'error' }, true)
    // the button carries the thread and the agent SHOWN, compared equal just now
    const w = await resolveThread(fetch, token, shown.botId, shown.threadId)
    if (!current()) return
    if (w.kind === 'expired') return expire()
    if (w.kind === 'ok') {
      resolvedAt.set(shown.threadId, Date.now())
      drop(shown.threadId) // the client leaves the list at once (plan §7 n° 4)
      if (c.from === 'list') return toList({ text: T.resolved, cls: 'ok' })
      mode = 'detail'
      return render(el('h2', { text: T.request(c.req.row) }), el('p', { class: 'ok', role: 'status', text: T.resolved }), backButton())
    }
    // a refusal wrote nothing; any other answer may have written: close, read again, never a second POST (plan §1 lot 5)
    if (w.kind === 'refused') return toList({ text: w.message || T.resolveFailed, cls: 'error' }, true)
    toList({ text: T.unknownOutcome, cls: 'error' }, true)
  })
  render(el('h2', { text: c.from === 'list' ? T.toHandle : T.request(c.req.row) }), el('p', { text: T.confirm(name, mask) }),
    el('div', { class: 'actions' }, yes, no), status)
  no.focus()
}

// --- start ---------------------------------------------------------------------------------------------------------
windowId = (await chrome.windows.getCurrent()).id
const stored = await chrome.storage.session.get('token')
await setToken(stored.token ?? null)
