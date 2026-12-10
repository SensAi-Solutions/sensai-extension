import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseNameBox, spreadsheetIdOf, gidOf, SPREADSHEET_PATH_RE, GID_RE } from '../extension/lib/selection.js'

describe('parseNameBox', () => {
  it('one cell, one row range, a whole row ⇒ that row', () => {
    expect(parseNameBox('C9')).toEqual({ kind: 'row', row: 9 })
    expect(parseNameBox('a9:k9')).toEqual({ kind: 'row', row: 9 })
    expect(parseNameBox('9:9')).toEqual({ kind: 'row', row: 9 })
    expect(parseNameBox(' $B$12 ')).toEqual({ kind: 'row', row: 12 })
  })
  it('row 1 is the header; several rows are refused; a column or a name is nothing', () => {
    expect(parseNameBox('A1')).toEqual({ kind: 'header' })
    expect(parseNameBox('B3:D7')).toEqual({ kind: 'multi' })
    expect(parseNameBox('3:7')).toEqual({ kind: 'multi' })
    for (const v of ['A:A', 'Registre', '', null, 'A0', 'A100001', "'Feuille 1'!A2"]) expect(parseNameBox(v)).toEqual({ kind: 'none' })
  })
})

describe('spreadsheetIdOf / gidOf', () => {
  it('reads the id of a sheets URL and its tab', () => {
    expect(spreadsheetIdOf('/spreadsheets/d/1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g/edit')).toBe('1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g')
    expect(spreadsheetIdOf('/document/d/1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g/edit')).toBeNull()
    expect(spreadsheetIdOf('/spreadsheets/d/short/edit')).toBeNull()
    expect(spreadsheetIdOf('/spreadsheets/u/1/d/1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g/edit')).toBe('1goPwePEA3x0Q4goQXTzrdUb5o5vA6NnzkfzHdjAIC-g')
    expect(gidOf('#gid=42', '')).toBe(42)
    expect(gidOf('', '?gid=0&fvid=3')).toBe(0)
    expect(gidOf('#gid=abc', '')).toBeNull()
    expect(gidOf('', '')).toBeNull()
    expect(gidOf('#gid=9999999999', '')).toBeNull()
  })

  it('content.js (a classic script) carries the SAME patterns as the library', () => {
    const src = readFileSync(join(import.meta.dirname, '../extension/content.js'), 'utf8')
    expect(src).toContain(SPREADSHEET_PATH_RE.source)
    expect(src).toContain(GID_RE.source)
    expect(src).toContain('2147483647')
  })
})
