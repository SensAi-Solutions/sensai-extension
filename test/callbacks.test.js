import { describe, it, expect } from 'vitest'
import { normalizeCallbackName, spokenName, attemptOf, isOpen, myQueue, attemptLine } from '../extension/lib/callbacks.js'

describe('normalizeCallbackName — the server rule (sensai-chatbot utils/person-name.ts)', () => {
  it('null keeps « not set »; empty is the establishment; a name is tidied', () => {
    expect(normalizeCallbackName(null)).toEqual({ ok: true, value: null })
    expect(normalizeCallbackName('   ')).toEqual({ ok: true, value: '' })
    expect(normalizeCallbackName('  Marie   Claire ')).toEqual({ ok: true, value: 'Marie Claire' })
    expect(normalizeCallbackName('Anne-Sophie d’Arc')).toEqual({ ok: true, value: 'Anne-Sophie d’Arc' })
  })
  it('refuses digits, a leading mark, controls, more than 30 letters, a non-string', () => {
    for (const v of ['M4rie', '-Anne', 'Anne‮', 'A'.repeat(31), 7, undefined]) expect(normalizeCallbackName(v)).toEqual({ ok: false })
    expect(normalizeCallbackName('A'.repeat(30)).ok).toBe(true)
  })
})

describe('spokenName — who the call says it comes from', () => {
  it('callback name first; not set ⇒ the first name if it passes the same rule; else null (the establishment)', () => {
    expect(spokenName({ callbackName: 'Marie', firstName: 'Anne' })).toBe('Marie')
    expect(spokenName({ callbackName: '', firstName: 'Anne' })).toBe(null)
    expect(spokenName({ callbackName: null, firstName: 'Anne' })).toBe('Anne')
    expect(spokenName({ callbackName: null, firstName: 'Anne 2' })).toBe(null)
    expect(spokenName({ callbackName: null, firstName: null })).toBe(null)
  })
  it('review r1 #2: format characters are removed first, as the server does (ZWNJ, soft hyphen, zero-width space)', () => {
    expect(spokenName({ callbackName: null, firstName: 'Mehr\u200cnaz' })).toBe('Mehrnaz')
    expect(spokenName({ callbackName: null, firstName: 'Zoé\u00ad' })).toBe('Zoé')
    expect(spokenName({ callbackName: 'Anne\u200b', firstName: null })).toBe('Anne')
  })
})

const a = (o) => ({ attemptId: 'a', threadId: 't1', state: 'queued', outcome: null, endedAt: null, mine: true, closeReason: null, ...o })

describe('attempts', () => {
  it('attemptOf takes the first attempt of the thread (the server lists open ones first)', () => {
    const list = [a({ attemptId: 'x', threadId: 't2' }), a({ attemptId: 'y' }), a({ attemptId: 'z', state: 'closed' })]
    expect(attemptOf(list, 't1').attemptId).toBe('y')
    expect(attemptOf(list, 't9')).toBe(null)
    expect(attemptOf(list, null)).toBe(null)
  })
  it('open = queued, dialing, in_call, ended (the result still to write); closed / cancelled / expired are not', () => {
    expect(['queued', 'dialing', 'in_call', 'ended'].map((state) => isOpen(a({ state })))).toEqual([true, true, true, true])
    expect(['closed', 'cancelled', 'expired'].map((state) => isOpen(a({ state })))).toEqual([false, false, false])
  })
  it('myQueue counts her own queued and in-progress callbacks only', () => {
    const list = [a({}), a({ state: 'queued', mine: false }), a({ state: 'dialing' }), a({ state: 'in_call', mine: false }), a({ state: 'closed' })]
    expect(myQueue(list)).toEqual({ queued: 1, inProgress: 1 })
  })
  it('attemptLine: queued, in progress, the outcome with its time, voicemail, not placed, withdrawn says nothing', () => {
    const at = (h, m) => Math.floor(new Date(2026, 11, 13, h, m).getTime() / 1000)
    const now = new Date(2026, 11, 13, 18, 0).getTime()
    expect(attemptLine(a({}), now)).toBe('En file')
    expect(attemptLine(a({ state: 'in_call' }), now)).toBe('Appel en cours')
    expect(attemptLine(a({ state: 'ended', outcome: 'reached', endedAt: at(10, 42) }), now)).toBe('Rappelé à 10:42 : Joint')
    expect(attemptLine(a({ state: 'closed', outcome: 'no_answer', closeReason: 'voicemail', endedAt: at(9, 5) }), now)).toBe('Rappelé à 09:05 : Messagerie')
    expect(attemptLine(a({ state: 'closed', outcome: 'failed', endedAt: at(9, 5) }), now)).toBe('Rappelé à 09:05 : Échec')
    expect(attemptLine(a({ state: 'expired' }), now)).toBe('Rappel non passé.')
    // review r1: a call that ended with no known outcome is « Inconnue », as in the register — never « non passé »
    expect(attemptLine(a({ state: 'closed', outcome: null, endedAt: at(9, 5) }), now)).toBe('Rappelé à 09:05 : Inconnue')
    expect(attemptLine(a({ state: 'cancelled', closeReason: 'withdrawn' }), now)).toBe(null)
  })
})
