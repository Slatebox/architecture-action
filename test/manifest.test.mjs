// action.yml says what the code reads and writes: every input the code reads is declared, and
// every output it sets; descriptions are quoted (a colon in a plain one breaks the manifest).
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

const manifest = readFileSync(new URL('../action.yml', import.meta.url), 'utf8')
const source = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n')
const section = (name) => manifest.split(new RegExp(`^${name}:\\n`, 'm'))[1].split(/^\S/m)[0]
const keys = (text) => [...text.matchAll(/^  ([a-z-]+):$/gm)].map((m) => m[1])

test('inputs and outputs match the code', () => {
  const inputs = new Set(keys(section('inputs')))
  const read = new Set([...source.matchAll(/runner\.(?:input|bool|list)\('([a-z-]+)'/g)].map((m) => m[1]))
  for (const name of read) assert.ok(inputs.has(name), `input ${name} is not in action.yml`)
  for (const name of inputs) assert.ok(read.has(name), `input ${name} is never read`)
  const outputs = new Set(keys(section('outputs')))
  const set = new Set([...source.matchAll(/runner\.output\('([a-z-]+)'/g)].map((m) => m[1]))
  assert.deepEqual([...set].sort(), [...outputs].sort())
})

test('the manifest: node24, the bundle, branding, every description quoted', () => {
  assert.match(manifest, /^runs:\n  using: node24\n  main: dist\/index\.mjs$/m)
  assert.match(manifest, /^branding:\n  icon: layers\n  color: blue$/m)
  for (const line of manifest.split('\n').filter((l) => /^\s*description:/.test(l))) assert.match(line, /description: '.*'$/, line)
})
