// Lint without a toolchain: every script parses, the manifest is valid JSON with no remote code, and no permission
// beyond the reviewed list is asked.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const DIR = new URL('../extension/', import.meta.url).pathname
const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)])
let failed = 0
for (const f of files(DIR).filter((x) => x.endsWith('.js'))) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }) } catch (e) { failed++; console.error(`✗ ${f}\n${e.stderr}`) }
}
const m = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'))
const expect = (ok, what) => { if (!ok) { failed++; console.error(`✗ manifest: ${what}`) } }
expect(m.manifest_version === 3, 'manifest_version 3')
expect(JSON.stringify(m.permissions) === JSON.stringify(['sidePanel', 'storage']), 'permissions = sidePanel, storage')
expect(JSON.stringify(m.host_permissions) === JSON.stringify(['https://api.sens-ai.work/*']), 'host_permissions = api.sens-ai.work')
expect(!m.content_security_policy, 'default CSP (no override)')
for (const f of files(DIR).filter((x) => /\.(js|html)$/.test(x))) {
  const src = readFileSync(f, 'utf8')
  expect(!/<script[^>]+src=["']https?:/.test(src) && !/import\s*\(\s*["']https?:/.test(src), `no remote code in ${f}`)
}
if (failed) process.exit(1)
console.log('✓ lint: scripts parse, manifest reviewed, no remote code')
