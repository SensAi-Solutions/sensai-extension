// The panel's request discipline (plan 2026-12-10 registre §3.3): every request carries the GENERATION it was started
// under — bumped on any token change (login, logout, 401), tab change, navigation or port loss — and the selection
// COUNTER; an answer is shown only when both are still current. A response obtained with A's token is never shown to B.
export const LOOKUPS_PER_MIN = 10

export function createSession({ now = Date.now } = {}) {
  let generation = 0
  let selection = 0
  let notRegisters = new Set()
  let stamps = []
  return {
    /** The token changed: forget everything shown, cached or in flight — the next account starts clean. */
    reset() { generation += 1; selection += 1; notRegisters = new Set(); stamps = [] },
    /** The tab, its page or the port changed: void what is in flight, but keep the account's « not a register » memory
     *  and its lookup allowance (switching tabs must not re-query rejected sheets nor refill the allowance). */
    invalidate() { generation += 1; selection += 1 },
    /** A ticket for a request about the CURRENT selection. */
    ticket() { selection += 1; return { generation, selection } },
    /** A ticket for a follow-up of the shown selection (the resolve flow): no new selection. */
    follow() { return { generation, selection } },
    isCurrent(t) { return t.generation === generation && t.selection === selection },
    /** « Not a register » is remembered per (spreadsheet, tab) for the session of the signed-in account. */
    markNotRegister(spreadsheetId, gid) { notRegisters.add(`${spreadsheetId}#${gid}`) },
    isNotRegister(spreadsheetId, gid) { return notRegisters.has(`${spreadsheetId}#${gid}`) },
    /** At most LOOKUPS_PER_MIN lookups per sliding minute from this panel. */
    allowLookup() {
      const t = now()
      stamps = stamps.filter((s) => t - s < 60000)
      if (stamps.length >= LOOKUPS_PER_MIN) return false
      stamps.push(t)
      return true
    },
  }
}

/** The client's strong identifier reduced to its last 2 characters (« …34 »), shown in the confirmation only. */
export function maskIdentifier(value) {
  if (typeof value !== 'string' || value.trim().length < 2) return ''
  return `…${value.trim().slice(-2)}`
}
