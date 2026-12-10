import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// The panel shows data from Sens Ai (a client's name): text only, never parsed HTML (plan 2026-12-10 §3.3).
const DIR = join(import.meta.dirname, '../extension')
const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)])

describe('no raw HTML sink in the extension', () => {
  it.each(files(DIR).filter((f) => f.endsWith('.js')))('%s', (f) => {
    const src = readFileSync(f, 'utf8')
    expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|eval\(|new Function/)
  })
})
