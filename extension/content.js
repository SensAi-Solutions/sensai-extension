// Google Sheets tab: reports the spreadsheet, the tab (gid) and the Name Box (#t-name-box) to the side panel — ONLY while
// a panel holds a port to this tab (closed panel ⇒ nothing is read). It never reads a cell: the grid is a canvas, and
// the request behind a row is read by Sens Ai's robot. A classic script (content scripts cannot be modules): the URL
// parsing is duplicated from lib/selection.js, whose tests pin it.
let port = null
let timer = null
let last = ''

function state() {
  const sid = (location.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,100})(?:\/|$)/) || [])[1] || null
  const g = `${location.hash}&${location.search}`.match(/[#?&]gid=(\d{1,10})(?:&|$)/)
  const gid = g && Number(g[1]) <= 2147483647 ? Number(g[1]) : null
  const box = document.getElementById('t-name-box')
  return { spreadsheetId: sid, gid, nameBox: box && typeof box.value === 'string' ? box.value.slice(0, 64) : null }
}

function tick() {
  if (!port) return
  const s = state()
  const key = JSON.stringify(s)
  if (key === last) return
  last = key
  try { port.postMessage({ type: 'selection', ...s }) } catch { stop() }
}

function stop() {
  if (timer) clearInterval(timer)
  timer = null
  port = null
}

chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'registre' || p.sender?.id !== chrome.runtime.id) return
  if (port) try { port.disconnect() } catch { /* already gone */ }
  stop()
  port = p
  last = ''
  timer = setInterval(tick, 300)
  p.onMessage.addListener((m) => {
    if (port !== p || !m) return
    if (m.type === 'current') { last = ''; tick() }
    // « Résoudre » asks for the selection as it is NOW: the 300 ms poll may not have seen a row change yet (owner choice B)
    else if (m.type === 'check' && Number.isSafeInteger(m.id)) try { p.postMessage({ type: 'checked', id: m.id, ...state() }) } catch { stop() }
  })
  p.onDisconnect.addListener(() => { if (port === p) stop() })
  tick()
})
