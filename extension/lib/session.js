// The panel's request discipline (plans 2026-12-10 registre §3.3 and « À traiter » §7 n° 4, §8 n° 1). Three counters:
// - GENERATION, bumped on any token change (login, logout, 401), tab change, navigation or port loss;
// - CONTEXT, bumped when the register on screen changes (another spreadsheet, or another tab `gid` of it);
// - SELECTION, bumped by each row change.
// A row's answer (lookup, detail, detail confirmation) is shown only while generation and selection are unchanged. A list
// read and a list confirmation carry generation and context only: a row change never voids them. A response obtained
// with A's token is never shown to B.
export const LOOKUPS_PER_MIN = 10
/** A selected row's state is read from the inbox at most this often (owner 12-11), on top of the list's 4 reads a minute
 *  (both share the hotel's 30 inbox reads a minute): 2 panels × (4 + 3) + 2 inbox tabs × 8 = 30, design « À traiter » §2.4. */
export const STATE_READS_PER_MIN = 3
/** One shared minimum delay between two list reads, whatever asks for them (open, tab return, timer, buttons). */
export const LIST_MIN_GAP_MS = 15000
/** The list is read again this often while it is on screen. */
export const LIST_POLL_MS = 60000

export function createSession({ now = Date.now } = {}) {
  let generation = 0
  let context = 0
  let selection = 0
  let stamps = []
  let stateStamps = []
  /** At most `max` per sliding minute, on `list`'s stamps; returns the stamps kept and whether one more is allowed. */
  const take = (list, max) => {
    const t = now()
    const kept = list.filter((s) => t - s < 60000)
    if (kept.length >= max) return [kept, false]
    kept.push(t)
    return [kept, true]
  }
  let shownRow = null
  return {
    /** The token changed: forget everything shown, cached or in flight — the next account starts clean. */
    reset() { generation += 1; selection += 1; stamps = []; stateStamps = []; shownRow = null },
    /** The tab, its page or the port changed: void what is in flight, but keep the account's lookup allowance
     *  (switching tabs must not refill it). No « not a register » memory: a register bound later is seen at the next
     *  read (plan « À traiter » §8 n° 4). */
    invalidate() { generation += 1; selection += 1; shownRow = null },
    /** The register on screen changed (spreadsheet or tab): void its list reads, its confirmations and its rows. */
    newContext() { context += 1; selection += 1; shownRow = null },
    /** A ticket for a request about the CURRENT selection (a row). */
    ticket() { selection += 1; return { generation, selection } },
    /** A ticket for a list read or a list confirmation: only a token, tab, port or register change voids it. */
    listTicket() { return { generation, context } },
    /** The row on screen or being looked up (`<spreadsheet>#<gid>#<row>`): moving within it asks nothing again, and
     *  an open confirmation stays. */
    showRow(key) { shownRow = key },
    sameRow(key) { return shownRow !== null && shownRow === key },
    forgetRow() { shownRow = null },
    isCurrent(t) { return t.generation === generation && t.selection === selection },
    isListCurrent(t) { return t.generation === generation && t.context === context },
    /** At most LOOKUPS_PER_MIN lookups per sliding minute from this panel. */
    allowLookup() {
      const [kept, ok] = take(stamps, LOOKUPS_PER_MIN)
      stamps = kept
      return ok
    },
    /** At most STATE_READS_PER_MIN reads of a selected row's state per sliding minute, apart from the lookups. */
    allowStateRead() {
      const [kept, ok] = take(stateStamps, STATE_READS_PER_MIN)
      stateStamps = kept
      return ok
    },
  }
}

/** « Résoudre » is offered when the runtime would accept it: a manager, an unassigned thread, or one's own (never canReply). */
export const mayResolve = (item) => item.canReassign === true || item.assignedToUserId == null || item.isMine === true

/** What the thread read when a detail's confirmation opens allows. It must be the register's agent's (else the row names
 *  no request of this register), it must hold a request not yet handled — decided on `unhandledCount`, never on `status`:
 *  a resolved thread with a request accepted after its resolution is resolved again — and the account must be allowed. */
export function decideResolve(item, req) {
  if (item.botId !== req.botId) return 'mismatch'
  if (item.requestKey === null || !(item.unhandledCount > 0)) return 'nothing'
  if (!mayResolve(item)) return 'not_yours'
  return 'confirm'
}

const defined = (t) => typeof t.threadId === 'string' && (t.assignedToUserId === null || typeof t.assignedToUserId === 'string') &&
  Number.isFinite(t.threadLastMsgAt) && typeof t.requestKey === 'string' && Number.isSafeInteger(t.unhandledCount) &&
  t.unhandledCount >= 1 && Number.isSafeInteger(t.messagesCount)

/** The final click's check: the thread read NOW is the thread shown, with the same assignee, last message, most recent
 *  unhandled request, number of unhandled requests and number of messages (two messages in the same second leave the
 *  last message time unchanged). Values must be defined: an older runtime without these fields never passes. */
export function unchanged(shown, now) {
  return defined(shown) && defined(now) &&
    shown.threadId === now.threadId &&
    shown.assignedToUserId === now.assignedToUserId &&
    shown.threadLastMsgAt === now.threadLastMsgAt &&
    shown.requestKey === now.requestKey &&
    shown.unhandledCount === now.unhandledCount &&
    shown.messagesCount === now.messagesCount
}

/** The client's strong identifier reduced to its last 2 characters (« …34 »), shown in the confirmation only. */
export function maskIdentifier(value) {
  if (typeof value !== 'string' || value.trim().length < 2) return ''
  return `…${value.trim().slice(-2)}`
}
