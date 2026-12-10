import { describe, it, expect } from 'vitest'
import { createSession, maskIdentifier, decideResolve, mayResolve, unchanged, LOOKUPS_PER_MIN } from '../extension/lib/session.js'

describe('session — no answer shown out of its generation or selection', () => {
  it('a newer selection makes an older ticket stale; a follow-up of the shown selection stays current', () => {
    const s = createSession()
    const a = s.ticket()
    const b = s.ticket()
    expect(s.isCurrent(a)).toBe(false)
    expect(s.isCurrent(b)).toBe(true)
  })

  it('the row already shown (or being looked up) is not looked up again; any reset forgets it', () => {
    const s = createSession()
    expect(s.sameRow('S#3#9')).toBe(false)
    s.showRow('S#3#9')
    expect(s.sameRow('S#3#9')).toBe(true)
    expect(s.sameRow('S#3#10')).toBe(false)
    s.invalidate()
    expect(s.sameRow('S#3#9')).toBe(false)
    s.showRow('S#3#9')
    s.reset()
    expect(s.sameRow('S#3#9')).toBe(false)
  })
  it('a tab / port change only voids the tickets: « not a register » and the lookup allowance stay (Codex relays r1 #1)', () => {
    const s = createSession({ now: () => 0 })
    const t = s.ticket()
    s.markNotRegister('S', 3)
    for (let i = 0; i < LOOKUPS_PER_MIN; i++) s.allowLookup()
    s.invalidate()
    expect(s.isCurrent(t)).toBe(false)
    expect(s.isNotRegister('S', 3)).toBe(true)
    expect(s.allowLookup()).toBe(false)
  })

  it('a reset (token change) voids every ticket and forgets « not a register »', () => {
    const s = createSession()
    const t = s.ticket()
    s.markNotRegister('S', 3)
    expect(s.isNotRegister('S', 3)).toBe(true)
    expect(s.isNotRegister('S', 4)).toBe(false)
    s.reset()
    expect(s.isCurrent(t)).toBe(false)
    expect(s.isNotRegister('S', 3)).toBe(false)
  })
  it('at most LOOKUPS_PER_MIN lookups per sliding minute', () => {
    let now = 0
    const s = createSession({ now: () => now })
    for (let i = 0; i < LOOKUPS_PER_MIN; i++) expect(s.allowLookup()).toBe(true)
    expect(s.allowLookup()).toBe(false)
    now = 60001
    expect(s.allowLookup()).toBe(true)
  })
})

describe('list tickets (plan §7 n° 4, §8 n° 1)', () => {
  it('a row change never voids a list ticket; a register change, a tab / port change or a token change does', () => {
    const s = createSession()
    const l = s.listTicket()
    s.ticket()
    s.forgetRow()
    expect(s.isListCurrent(l)).toBe(true)
    s.newContext()
    expect(s.isListCurrent(l)).toBe(false)
    const l2 = s.listTicket()
    s.invalidate()
    expect(s.isListCurrent(l2)).toBe(false)
    const l3 = s.listTicket()
    s.reset()
    expect(s.isListCurrent(l3)).toBe(false)
  })

  it('a register change voids the row tickets and the row memory too; « not a register » stays', () => {
    const s = createSession()
    const t = s.ticket()
    s.showRow('S#7#9')
    s.markNotRegister('S', 8)
    s.newContext()
    expect(s.isCurrent(t)).toBe(false)
    expect(s.sameRow('S#7#9')).toBe(false)
    expect(s.isNotRegister('S', 8)).toBe(true)
  })
})

describe('decideResolve — what a detail does with the thread read when its confirmation opens', () => {
  const req = { botId: 'bot-1' }
  const it_ = (o) => ({ botId: 'bot-1', status: 'active', requestKey: 'c-1/1', unhandledCount: 1, assignedToUserId: null, isMine: false, canReassign: false, ...o })
  it('another agent\'s thread is no request of this register', () => {
    expect(decideResolve(it_({ botId: 'bot-2' }), req)).toBe('mismatch')
  })
  it('decides on the unhandled requests, never on status: a resolved thread with a new request is offered (plan §1 lot 5 n° 4)', () => {
    expect(decideResolve(it_({ status: 'resolved' }), req)).toBe('confirm')
    expect(decideResolve(it_({ status: 'active', unhandledCount: 0, requestKey: null }), req)).toBe('nothing')
    expect(decideResolve(it_({ unhandledCount: null }), req)).toBe('nothing') // an older runtime: nothing known to handle
    expect(decideResolve(it_({ requestKey: null }), req)).toBe('nothing')
  })
  it('a thread the account may not resolve is not offered', () => {
    expect(decideResolve(it_({ assignedToUserId: 'u-2' }), req)).toBe('not_yours')
    expect(decideResolve(it_({ assignedToUserId: 'u-2', isMine: true }), req)).toBe('confirm')
    expect(decideResolve(it_({ assignedToUserId: 'u-2', canReassign: true }), req)).toBe('confirm')
  })
})

describe('mayResolve — « Résoudre » is shown only when the runtime would accept it (design §7 n° 6)', () => {
  it('canReassign || unassigned || isMine, never canReply', () => {
    expect(mayResolve({ assignedToUserId: null, isMine: false, canReassign: false })).toBe(true)
    expect(mayResolve({ assignedToUserId: 'u-2', isMine: true, canReassign: false })).toBe(true)
    expect(mayResolve({ assignedToUserId: 'u-2', isMine: false, canReassign: true })).toBe(true)
    expect(mayResolve({ assignedToUserId: 'u-2', isMine: false, canReassign: false, canReply: true })).toBe(false)
  })
})

describe('unchanged — the six comparisons of the final click (plan §1 lot 5, §8 n° 2)', () => {
  const shown = { threadId: 't-1', assignedToUserId: null, threadLastMsgAt: 1765400000, requestKey: 'c-1/1', unhandledCount: 1, messagesCount: 4 }
  it('the same thread state ⇒ unchanged', () => {
    expect(unchanged(shown, { ...shown, status: 'resolved', displayName: 'x' })).toBe(true)
  })
  it.each([
    ['threadId', { threadId: 't-2' }], ['assignee', { assignedToUserId: 'u-2' }], ['threadLastMsgAt', { threadLastMsgAt: 1765400001 }],
    ['requestKey', { requestKey: 'c-1/2' }], ['unhandledCount', { unhandledCount: 2 }], ['messagesCount (same second)', { messagesCount: 5 }],
  ])('a different %s ⇒ changed', (_l, o) => {
    expect(unchanged(shown, { ...shown, ...o })).toBe(false)
  })
  it('values that are not defined never compare equal (an older runtime: null === null must not pass, H1)', () => {
    const none = { ...shown, requestKey: null, unhandledCount: null }
    expect(unchanged(none, none)).toBe(false)
    expect(unchanged({ ...shown, threadLastMsgAt: null }, { ...shown, threadLastMsgAt: null })).toBe(false)
    expect(unchanged({ ...shown, messagesCount: null }, { ...shown, messagesCount: null })).toBe(false)
    expect(unchanged({ ...shown, unhandledCount: 0 }, { ...shown, unhandledCount: 0 })).toBe(false)
    expect(unchanged({ ...shown, assignedToUserId: undefined }, { ...shown, assignedToUserId: undefined })).toBe(false)
  })
})

describe('maskIdentifier', () => {
  it('keeps the last 2 characters only', () => {
    expect(maskIdentifier('+33612345678')).toBe('…78')
    expect(maskIdentifier('jean@x.fr')).toBe('…fr')
    expect(maskIdentifier(null)).toBe('')
    expect(maskIdentifier('a')).toBe('')
  })
})
