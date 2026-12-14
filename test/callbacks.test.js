import { describe, it, expect } from 'vitest'
import { normalizeCallbackName, spokenName, attemptOf, isOpen, myQueue, attemptLine, GOALS, NOTE_MAX, missionOf, noteRequired, goalLabel, reportLine } from '../extension/lib/callbacks.js'
import { T } from '../extension/lib/texts.js'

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
  it('L3e myQueue: her live call, her queued callbacks in the queue\'s order (position, then as listed), how many are ready', () => {
    const list = [a({ attemptId: 'q2', position: 2, launched: false }), a({ state: 'queued', mine: false, position: 1 }), a({ attemptId: 'live', state: 'dialing' }),
      a({ state: 'in_call', mine: false }), a({ state: 'closed' }), a({ attemptId: 'q1', position: 1, launched: true }), a({ attemptId: 'qn', position: null, launched: false })]
    const q = myQueue(list)
    expect(q.live.attemptId).toBe('live')
    expect(q.queued.map((x) => x.attemptId)).toEqual(['q1', 'q2', 'qn'])
    expect(q.ready).toBe(2)
    expect(myQueue([])).toEqual({ live: null, queued: [], ready: 0 })
  })
  it('attemptLine: queued, in progress, the outcome with its time, voicemail, not placed, withdrawn says nothing', () => {
    const at = (h, m) => Math.floor(new Date(2026, 11, 13, h, m).getTime() / 1000)
    const now = new Date(2026, 11, 13, 18, 0).getTime()
    expect(attemptLine(a({}), now)).toBe('Dans ma file')
    expect(attemptLine(a({ mine: false }), now)).toBe('Dans la file d’une collègue')
    // L3e option A: the person asked for someone during the callback
    expect(attemptLine(a({ state: 'closed', outcome: 'reached', closeReason: 'wants_human', endedAt: at(10, 42) }), now))
      .toBe('Rappelé à 10:42 : Joint — souhaite vous parler')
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

// 0.5.0 (design 2026-12-14 rappels-mission §1, §4): the mission she sets at « Ajouter à ma file »
describe('the mission at the add', () => {
  it('five goals, each with its French label and expected result; the instruction is bounded at 300', () => {
    expect(GOALS).toEqual(['complete', 'answer', 'confirm', 'follow_up', 'other'])
    expect(GOALS.map((g) => T.goals[g])).toEqual(['Compléter la demande', 'Répondre à sa question', 'Confirmer / préciser sa réservation',
      'Prendre des nouvelles / relancer', 'Autre'])
    expect(GOALS.map((g) => T.goalResults[g])).toEqual([
      'Les éléments obligatoires obtenus, ou ce que le client a refusé',
      'La réponse transmise, ou la question restée ouverte',
      'Ce que le client a confirmé ou corrigé, et ce que l’équipe doit vérifier',
      'La réponse du client et la suite qu’il souhaite',
      'Le résultat de la consigne, ou ce qui reste à faire',
    ])
    expect(NOTE_MAX).toBe(300)
  })
  it('the instruction is required for « Répondre » and « Autre » only; its label says what it is for', () => {
    expect(GOALS.filter(noteRequired)).toEqual(['answer', 'other'])
    expect(T.noteLabel('answer')).toBe('La réponse que l’agent transmettra de votre part')
    expect(T.noteLabel('other')).toBe('Consigne pour l’agent (obligatoire)')
    for (const g of ['complete', 'confirm', 'follow_up']) expect(T.noteLabel(g)).toBe('Consigne pour l’agent (facultatif)')
  })
  it('missionOf: the default (« complete », no instruction) is no mission at all; else {goal, note?}, the note trimmed, never empty', () => {
    expect(missionOf('complete', '')).toEqual({ ok: true, mission: undefined })
    expect(missionOf('complete', ' \n ')).toEqual({ ok: true, mission: undefined })
    expect(missionOf('complete', '  Arrivée tardive ')).toEqual({ ok: true, mission: { goal: 'complete', note: 'Arrivée tardive' } })
    expect(missionOf('confirm', '')).toEqual({ ok: true, mission: { goal: 'confirm' } })
    expect(missionOf('follow_up', '   ')).toEqual({ ok: true, mission: { goal: 'follow_up' } })
    expect(missionOf('answer', 'Le parking est gratuit.')).toEqual({ ok: true, mission: { goal: 'answer', note: 'Le parking est gratuit.' } })
  })
  it('missionOf: a required instruction missing, an unknown goal, an instruction over 300 characters are refused', () => {
    for (const [g, n] of [['answer', ''], ['answer', '  \n\t'], ['other', ''], ['sing', 'x'], [undefined, ''], ['other', 'é'.repeat(301)]]) {
      expect(missionOf(g, n)).toEqual({ ok: false })
    }
    expect(missionOf('other', '😀'.repeat(300)).ok).toBe(true) // 300 code points, as the server counts them
  })
  it('missionOf: a tab pasted from a spreadsheet becomes a space (the server refuses control characters)', () => {
    expect(missionOf('confirm', 'Chambre\t12\tdu 3 au 5')).toEqual({ ok: true, mission: { goal: 'confirm', note: 'Chambre 12 du 3 au 5' } })
  })
  it('goalLabel: a queued callback says its goal; none (an older server, or the default) is « Compléter la demande »', () => {
    expect(goalLabel('answer')).toBe('Répondre à sa question')
    expect(goalLabel(null)).toBe('Compléter la demande')
    expect(goalLabel(undefined)).toBe('Compléter la demande')
  })
  it('reportLine: « Compte rendu non transmis au registre » only when the register refused the report', () => {
    expect(reportLine({ reportFailed: true })).toBe('Compte rendu non transmis au registre')
    expect(reportLine({ reportFailed: false })).toBe(null)
    expect(reportLine({})).toBe(null)
  })
})
