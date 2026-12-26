// Every workflow in the README runs as written: a whole file, on events GitHub starts by default
// and the action handles, with inputs action.yml has and the permissions they need.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const examples = [...read('README.md').matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((m) => m[1])
const inputs = new Set([...read('action.yml').split(/^inputs:\n/m)[1].split(/^\S/m)[0].matchAll(/^  ([a-z-]+):$/gm)].map((m) => m[1]))
/** The lines under a top-level key, up to the next one. */
const under = (text, key) => (text.split(new RegExp(`^${key}:\\n`, 'm'))[1] ?? '').split(/^\S/m)[0]
const names = (text) => [...text.matchAll(/^  ([a-z_-]+):/gm)].map((m) => m[1])

test('every workflow in the README runs as written', () => {
  assert.ok(examples.length >= 3, `${examples.length} examples found`)
  for (const text of examples) {
    const events = names(under(text, 'on'))
    assert.ok(events.includes('pull_request'), `runs on pull_request:\n${text}`)
    assert.ok(events.every((name) => ['pull_request', 'issue_comment', 'pull_request_review'].includes(name)), `events: ${events}`)
    const allowed = under(text, 'permissions')
    assert.match(allowed, /^  contents: read$/m)
    assert.match(allowed, /^  pull-requests: write$/m)
    assert.match(under(text, 'jobs'), /^    runs-on: .+\n    steps:\n      - uses: Slatebox\/architecture-action@v1$/m)
    for (const [, name] of (text.split(/^        with:\n/m)[1] ?? '').matchAll(/^          ([a-z-]+):/gm)) assert.ok(inputs.has(name), `input ${name} is not in action.yml`)
    if (/^          review-check: true$/m.test(text)) {
      assert.match(allowed, /^  statuses: write$/m)
      assert.ok(events.includes('issue_comment') && events.includes('pull_request_review'), 'sign-offs start a run')
    }
  }
})
