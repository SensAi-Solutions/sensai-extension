import { describe, it, expect } from 'vitest'
import { createSession, maskIdentifier, LOOKUPS_PER_MIN } from '../extension/lib/session.js'

describe('session — no answer shown out of its generation or selection', () => {
  it('a newer selection makes an older ticket stale; a follow-up of the shown selection stays current', () => {
    const s = createSession()
    const a = s.ticket()
    const b = s.ticket()
    expect(s.isCurrent(a)).toBe(false)
    expect(s.isCurrent(b)).toBe(true)
    const f = s.follow()
    expect(s.isCurrent(f)).toBe(true)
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

describe('maskIdentifier', () => {
  it('keeps the last 2 characters only', () => {
    expect(maskIdentifier('+33612345678')).toBe('…78')
    expect(maskIdentifier('jean@x.fr')).toBe('…fr')
    expect(maskIdentifier(null)).toBe('')
    expect(maskIdentifier('a')).toBe('')
  })
})
