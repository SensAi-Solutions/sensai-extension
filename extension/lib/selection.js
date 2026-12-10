// What the Google Sheets Name Box (#t-name-box) says is selected. The grid is a canvas: the Name Box is the only DOM
// source for the selection. Values seen (L0-a, 2026-12-10): "C9", "A9:K9", "9:9" (whole row), "B3:D7", "A:A".
const CELL = /^\$?[A-Z]{1,3}\$?(\d{1,6})$/
const RANGE = /^\$?[A-Z]{1,3}\$?(\d{1,6}):\$?[A-Z]{1,3}\$?(\d{1,6})$/
const ROWS = /^(\d{1,6}):(\d{1,6})$/
export const MAX_ROW = 100000

const rowKind = (row) => {
  if (!Number.isSafeInteger(row) || row < 1 || row > MAX_ROW) return { kind: 'none' }
  return row === 1 ? { kind: 'header' } : { kind: 'row', row }
}

/** `{kind: 'row', row}` (one register row, ≥ 2), `header` (row 1), `multi` (several rows), `none` (anything else). */
export function parseNameBox(value) {
  if (typeof value !== 'string') return { kind: 'none' }
  const v = value.trim().toUpperCase()
  let m = v.match(CELL)
  if (m) return rowKind(Number(m[1]))
  m = v.match(RANGE) || v.match(ROWS)
  if (m) return m[1] === m[2] ? rowKind(Number(m[1])) : { kind: 'multi' }
  return { kind: 'none' }
}

// content.js (a classic script) repeats these two patterns verbatim — a test pins that they match.
export const SPREADSHEET_PATH_RE = /^\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,100})(?:\/|$)/
export const GID_RE = /[#?&]gid=(\d{1,10})(?:&|$)/

/** The spreadsheet id of a Google Sheets URL path (a multi-account `/u/N/` path too), or null. */
export function spreadsheetIdOf(pathname) {
  const m = typeof pathname === 'string' ? pathname.match(SPREADSHEET_PATH_RE) : null
  return m ? m[1] : null
}

/** The tab (gid) of a Google Sheets URL, from its hash or query; null when absent. */
export function gidOf(hash, search) {
  const m = `${hash || ''}&${search || ''}`.match(GID_RE)
  if (!m) return null
  const n = Number(m[1])
  return Number.isSafeInteger(n) && n <= 2147483647 ? n : null
}
