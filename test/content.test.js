// @vitest-environment happy-dom
// The Google Sheets content script: it answers the panel's « check » with the selection read NOW (owner choice B).
import { it, expect, vi, beforeEach, afterEach } from 'vitest'

const SID = '1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g'
let connect
beforeEach(async () => {
  vi.useFakeTimers()
  window.happyDOM.setURL(`https://docs.google.com/spreadsheets/d/${SID}/edit#gid=7`)
  document.body.innerHTML = '<input id="t-name-box" value="A9">'
  vi.stubGlobal('chrome', { runtime: { id: 'ext-1', onConnect: { addListener: (f) => { connect = f } } } })
  vi.resetModules()
  await import('../extension/content.js')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function port(senderId = 'ext-1') {
  const msg = []
  const p = { name: 'registre', sender: { id: senderId }, posted: [], postMessage(m) { this.posted.push(m) }, disconnect() {},
    onMessage: { addListener: (f) => msg.push(f) }, onDisconnect: { addListener() {} }, send: (m) => msg.forEach((f) => f(m)) }
  connect(p)
  return p
}

it('a check is answered at once with the selection as it is NOW, before the 300 ms poll has seen the change', () => {
  const p = port()
  document.getElementById('t-name-box').value = 'B10' // the receptionist moved; no poll yet
  p.send({ type: 'check', id: 4 })
  expect(p.posted.at(-1)).toEqual({ type: 'checked', id: 4, spreadsheetId: SID, gid: 7, nameBox: 'B10' })
})

it('a check without a whole-number id, or on a port of another extension, gets no answer', () => {
  const p = port()
  const before = p.posted.length
  p.send({ type: 'check', id: '4' })
  expect(p.posted.length).toBe(before)
  const foreign = port('other-ext')
  foreign.send({ type: 'check', id: 5 })
  expect(foreign.posted).toEqual([])
})
