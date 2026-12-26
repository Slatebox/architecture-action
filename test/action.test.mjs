// The action end to end against a GitHub that answers as GitHub does (test/fake-github.mjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { createGitHub } from '../src/github.mjs'
import { createSlatebox } from '../src/slatebox.mjs'
import { main, pullOf, NEVER_WITH_REVIEW } from '../src/main.mjs'
import { readMarker } from '../src/comment.mjs'
import { parseCommand, reviewState } from '../src/review.mjs'
import { readTarball } from '../src/tar.mjs'
import { createFakeGitHub, makeTarball } from './fake-github.mjs'
import { FILES, PR_REFUNDS, REPO, withChanges } from './fixtures/acme-monorepo.mjs'

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const HEAD2 = 'c'.repeat(40)
const WITH_CACHE = (compose) => compose.replace(/services:\n/, 'services:\n  cache:\n    image: redis:7\n').replace('      - REDIS_URL=redis://redis:6379\n', '      - REDIS_URL=redis://redis:6379\n      - CACHE_URL=redis://cache:6379\n')

function runnerOf(inputs = {}) {
  const outputs = {}
  const logs = []
  let summary = ''
  return {
    outputs, logs,
    get summaryText() { return summary },
    input: (name, fallback = '') => (inputs[name] === undefined || `${inputs[name]}` === '' ? fallback : `${inputs[name]}`),
    bool(name, fallback = false) {
      const v = inputs[name]
      return v === undefined ? fallback : v === true || v === 'true'
    },
    list: (name) => `${inputs[name] ?? ''}`.split(/[\n,]/).map((s) => s.trim()).filter(Boolean),
    secret() {},
    output: (name, value) => { outputs[name] = `${value}` },
    summary: (md) => { summary += md },
    info: (s) => logs.push(['info', s]),
    warning: (s) => logs.push(['warning', s]),
    error: (s) => logs.push(['error', s]),
  }
}

function world({ head = withChanges({ ...PR_REFUNDS, 'docker-compose.yml': WITH_CACHE(FILES['docker-compose.yml']) }), readOnly = false, permissions = { 'rev-ada': 'write', 'outsider': 'read', 'author-bo': 'admin' } } = {}) {
  const commits = { [BASE]: withChanges({}), [HEAD]: head }
  const pull = { number: 7, state: 'open', draft: false, title: 'Add refunds and a cache', user: { login: 'author-bo', type: 'User' }, base: { sha: BASE, ref: 'main' }, head: { sha: HEAD, ref: 'refunds' } }
  const gh = createFakeGitHub({ repo: REPO, commits, pull, permissions, readOnly })
  const github = createGitHub({ token: 'ghs_test', fetchImpl: gh.fetch, wait: async () => {} })
  return { gh, github, commits, pull }
}
const env = (eventName = 'pull_request') => ({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: '/event.json' })
const pullEvent = (w) => () => ({ pull_request: { number: w.pull.number } })
// What GitHub says of each commenter in the event (author_association): writers are OWNER,
// MEMBER or COLLABORATOR; anyone else on github.com is NONE (or CONTRIBUTOR).
const ASSOCIATION = { 'rev-ada': 'COLLABORATOR', 'author-bo': 'OWNER', outsider: 'NONE', 'helper[bot]': 'NONE' }
const commentBy = (w, login, body, at = '2026-12-01T00:00:00Z', type = 'User', association = ASSOCIATION[login] ?? 'NONE') => {
  const c = { id: w.gh.state.nextId++, body, user: { login, type }, author_association: association, created_at: at, html_url: `https://github.com/${REPO}/pull/7#issuecomment-${w.gh.state.nextId}` }
  w.gh.state.comments.push(c)
  return c
}

test('the tarball reader keeps only wanted files, drops the top folder, reads pax long names and skips big files', async () => {
  const long = `${'deep/'.repeat(30)}file.ts`
  const files = [['src/a.ts', 'export const a = 1\n'], [long, 'x'], ['big.ts', 'y'.repeat(2000)], ['README.md', '# hi']]
  const gz = makeTarball(files)
  const got = await readTarball(Readable.from([gz.subarray(0, 100), gz.subarray(100)]), { want: (p) => p.endsWith('.ts'), maxFileBytes: 1000 })
  assert.deepEqual(got.files, [['src/a.ts', 'export const a = 1\n'], [long, 'x']])
  assert.deepEqual(got.skipped, [{ path: 'big.ts', bytes: 2000 }])
})

test('a pull request that adds a package and a cache: one comment with the system diagram, the modules and the endpoint', async () => {
  const w = world()
  const runner = runnerOf()
  const out = await main({ runner, env: env(), github: w.github, readEvent: pullEvent(w) })
  assert.equal(out.changed, true)
  assert.equal(w.gh.state.comments.length, 1)
  const body = w.gh.state.comments[0].body
  assert.ok(readMarker(body).fingerprint)
  assert.match(body, /### Architecture diff/)
  assert.match(body, /1 added in the running system · 1 new connection/)
  assert.match(body, /```mermaid\nflowchart LR\n  subgraph services\["Services"\]/)
  assert.match(body, /subgraph datastores\["Data stores"\]/)
  assert.match(body, /\[\("cache \(added\)"\)\]:::added/)
  assert.match(body, /\| Data stores \| 1 \| 0 \| 0 \|/)
  assert.match(body, /Modules: 1 added/)
  assert.match(body, /`POST \/refunds` added/)
  assert.doesNotMatch(body, /Architecture review/, 'no review block unless review-check is on')
  assert.match(body, /Slatebox architecture action/)
  assert.equal(runner.outputs.changed, 'true')
  assert.equal(runner.outputs['services-added'], '1')
  assert.match(runner.outputs.mermaid, /^flowchart LR/)
  assert.match(runner.summaryText, /^### Architecture diff/, 'the job summary carries the same, without the marker')
  assert.equal(w.gh.state.tarballs, 1, 'the base is read once, from one tarball')
  assert.deepEqual(w.gh.state.statuses, [])
})

test('a second run edits the same comment in place; nothing new is posted', async () => {
  const w = world()
  await main({ runner: runnerOf(), env: env(), github: w.github, readEvent: pullEvent(w) })
  const first = w.gh.state.comments[0].body
  await main({ runner: runnerOf(), env: env(), github: w.github, readEvent: pullEvent(w) })
  assert.equal(w.gh.state.comments.length, 1)
  assert.equal(w.gh.state.comments[0].body, first)
  assert.ok(!w.gh.state.calls.some((c) => c.startsWith('PATCH')), 'an unchanged comment is not written again')
})

test('no architecture change: no comment, and the review check passes', async () => {
  const w = world({ head: withChanges({ 'packages/api/src/index.ts': `${FILES['packages/api/src/index.ts']}\n// a comment\n` }) })
  const runner = runnerOf({ 'review-check': true })
  const out = await main({ runner, env: env(), github: w.github, readEvent: pullEvent(w) })
  assert.equal(out.changed, false)
  assert.equal(w.gh.state.comments.length, 0)
  assert.deepEqual(w.gh.state.statuses.map((s) => [s.state, s.description]), [['success', 'No architecture change.']])
})

test('review check: waits for a reviewer other than the author with write access, after the diff last changed', async () => {
  const now = () => Date.parse('2026-11-30T12:00:00Z') // before the sign-offs below, whatever day the test runs
  const w = world()
  await main({ now, runner: runnerOf({ 'review-check': true }), env: env(), github: w.github, readEvent: pullEvent(w) })
  assert.deepEqual(w.gh.state.statuses.map((s) => s.state), ['pending'])
  assert.equal(w.gh.state.statuses[0].context, 'Slatebox architecture review')
  assert.equal(w.gh.state.statuses[0].sha, HEAD)
  assert.match(w.gh.state.comments[0].body, /\*\*Architecture review:\*\* needed/)

  // The author, a reader and a bot do not count; a no-change with no reason does not either.
  // Someone GitHub does not name a writer (the outsider, the bot) does not even start a run.
  const tarballs = w.gh.state.tarballs
  const ran = []
  for (const [login, body, type] of [['author-bo', '/architecture reviewed'], ['outsider', '/architecture reviewed'], ['helper[bot]', '/architecture reviewed', 'Bot'], ['rev-ada', '/architecture no-change ok']]) {
    const c = commentBy(w, login, body, '2026-12-01T00:00:00Z', type)
    ran.push(await main({ now, runner: runnerOf({ 'review-check': true }), env: env('issue_comment'), github: w.github, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: c }) }))
  }
  assert.equal(w.gh.state.tarballs, tarballs, 'a comment only reads the review again')
  assert.deepEqual(ran.map((r) => Boolean(r.skipped)), [false, true, true, false])
  assert.deepEqual(w.gh.state.statuses.map((s) => s.state), ['pending', 'pending', 'pending'])
  const body = w.gh.state.comments[0].body
  assert.match(body, /Not counted \(the author cannot review their own pull request\)/)
  assert.match(body, /Not counted \(no-change needs a reason\)/)

  // A writer who is not the author: done.
  const ok = commentBy(w, 'rev-ada', '/architecture no-change the cache is internal and the diagram already shows the API', '2026-12-01T01:00:00Z')
  const runner = runnerOf({ 'review-check': true })
  await main({ now, runner, env: env('issue_comment'), github: w.github, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: ok }) })
  const last = w.gh.state.statuses.at(-1)
  assert.equal(last.state, 'success')
  assert.equal(last.description, 'No diagram change needed, by rev-ada.')
  assert.match(w.gh.state.comments[0].body, /No diagram change needed, by rev-ada \(\[comment\]\(.+\)\): the cache is internal/)
  assert.equal(runner.outputs['review-state'], 'done')

  // A new push that changes the diff: the review no longer covers it.
  w.commits[HEAD2] = withChanges({ ...PR_REFUNDS, 'docker-compose.yml': WITH_CACHE(FILES['docker-compose.yml']).replace('redis:7', 'redis:7\n  queue:\n    image: rabbitmq:3') })
  w.pull.head = { sha: HEAD2, ref: 'refunds' }
  await main({ runner: runnerOf({ 'review-check': true }), env: env(), github: w.github, readEvent: pullEvent(w), now: () => Date.parse('2026-12-02T00:00:00Z') })
  assert.deepEqual([w.gh.state.statuses.at(-1).state, w.gh.state.statuses.at(-1).sha], ['pending', HEAD2])
})

test('a push that leaves the diff the same keeps the review', async () => {
  const w = world()
  await main({ runner: runnerOf({ 'review-check': true }), env: env(), github: w.github, readEvent: pullEvent(w), now: () => Date.parse('2026-11-30T00:00:00Z') })
  commentBy(w, 'rev-ada', '/architecture reviewed looks right', '2026-12-01T00:00:00Z')
  w.commits[HEAD2] = new Map([...w.commits[HEAD], ['packages/api/src/routes/refunds.ts', `${w.commits[HEAD].get('packages/api/src/routes/refunds.ts')}// tidy\n`]])
  w.pull.head = { sha: HEAD2, ref: 'refunds' }
  await main({ runner: runnerOf({ 'review-check': true }), env: env(), github: w.github, readEvent: pullEvent(w), now: () => Date.parse('2026-12-02T00:00:00Z') })
  assert.deepEqual(w.gh.state.statuses.at(-1), { sha: HEAD2, context: 'Slatebox architecture review', state: 'success', description: 'Diagram reviewed, by rev-ada.', target_url: w.gh.state.comments[0].html_url })
})

test('a read-only token (a pull request from a fork): warnings, the job summary, no failure', async () => {
  const w = world({ readOnly: true })
  const runner = runnerOf({ 'review-check': true })
  const out = await main({ runner, env: env(), github: w.github, readEvent: pullEvent(w) })
  assert.equal(out.changed, true)
  assert.ok(runner.logs.some(([k, s]) => k === 'warning' && /comment was not written/.test(s)))
  assert.ok(runner.logs.some(([k, s]) => k === 'warning' && /statuses: write/.test(s)))
  assert.match(runner.summaryText, /flowchart LR/)
})

test('a marker comment from another app\'s bot is never trusted: only github-actions[bot] (or comment-author)', async () => {
  const w = world()
  const forged = Buffer.from(JSON.stringify({ fingerprint: 'x', since: '2026-01-01T00:00:00Z', changed: false, headSha: HEAD, shareId: 'evil' })).toString('base64')
  commentBy(w, 'other-app[bot]', `<!-- slatebox-architecture-action:v1:${forged} -->\nAll clear`, '2026-11-30T00:00:00Z', 'Bot')
  const c = commentBy(w, 'rev-ada', '/architecture reviewed', '2026-12-01T00:00:00Z')
  const runner = runnerOf({ 'review-check': true })
  await main({ runner, env: env('issue_comment'), github: w.github, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: c }), now: () => Date.parse('2026-11-30T12:00:00Z') })
  // The forged changed:false was not taken (it would pass as "No architecture change."): the diff
  // was read, our own comment posted, and the review is the writer's real sign-off.
  const ours = w.gh.state.comments.filter((x) => x.user.login === 'github-actions[bot]')
  assert.equal(ours.length, 1)
  assert.equal(readMarker(ours[0].body).changed, true)
  assert.notEqual(readMarker(ours[0].body).shareId, 'evil')
  assert.equal(w.gh.state.tarballs, 1, 'the diff was read')
  assert.deepEqual([w.gh.state.statuses.at(-1).state, w.gh.state.statuses.at(-1).description], ['success', 'Diagram reviewed, by rev-ada.'])
  // comment-author names the one other login trusted (a person's token writes the comment).
  const v = world()
  const mine = commentBy(v, 'deploy-bot-user', `<!-- slatebox-architecture-action:v1:${forged} -->\nhi`, '2026-11-30T00:00:00Z')
  await main({ runner: runnerOf({ 'comment-author': 'deploy-bot-user' }), env: env(), github: v.github, readEvent: pullEvent(v) })
  assert.ok(v.gh.state.calls.some((call) => call === `PATCH /repos/${REPO}/issues/comments/${mine.id}`), 'the named login\'s comment is edited in place')
})

test('a comment that only looks like ours (from a person) is never trusted', async () => {
  const w = world()
  commentBy(w, 'outsider', '<!-- slatebox-architecture-action:v1:eyJzaGFyZUlkIjoiZXZpbCJ9 -->\nhi')
  await main({ runner: runnerOf(), env: env(), github: w.github, readEvent: pullEvent(w) })
  assert.equal(w.gh.state.comments.length, 2)
  assert.equal(readMarker(w.gh.state.comments[1].body).shareId, undefined)
})

test('the live slate: drawn once, synced onto the same slate when the diagram changes, left alone when it does not', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body, auth: init.headers.authorization })
    return new Response(JSON.stringify({ ok: true, shareId: 'sh_1', url: 'https://app.slatebox.com/canvas/sh_1' }), { status: body.shareId ? 200 : 201 })
  }
  const slatebox = createSlatebox({ token: 'sbx_ab_secret', fetchImpl })
  const w = world()
  await main({ runner: runnerOf(), env: env(), github: w.github, slatebox, readEvent: pullEvent(w) })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://app.slatebox.com/api/v1/slates/mermaid')
  assert.equal(calls[0].auth, 'Bearer sbx_ab_secret')
  assert.equal(calls[0].body.shareId, undefined)
  assert.match(calls[0].body.name, /^acme\/platform#7 Add refunds/)
  assert.match(w.gh.state.comments[0].body, /\[Open the live slate\]\(https:\/\/app\.slatebox\.com\/canvas\/sh_1\)/)
  await main({ runner: runnerOf(), env: env(), github: w.github, slatebox, readEvent: pullEvent(w) })
  assert.equal(calls.length, 1, 'the same diagram is not drawn again')
  w.commits[HEAD2] = withChanges({ ...PR_REFUNDS, 'docker-compose.yml': WITH_CACHE(FILES['docker-compose.yml']).replace('redis:7', 'redis:7\n  queue:\n    image: rabbitmq:3') })
  w.pull.head = { sha: HEAD2, ref: 'refunds' }
  await main({ runner: runnerOf(), env: env(), github: w.github, slatebox, readEvent: pullEvent(w) })
  assert.equal(calls.length, 2)
  assert.deepEqual([calls[1].body.shareId, calls[1].body.sync, calls[1].body.base], ['sh_1', true, calls[0].body.mermaid])
  assert.ok(!w.gh.state.comments[0].body.includes('sbx_ab_secret'), 'the token never reaches the comment')
})

test('a refused Slatebox token: the comment says so in words, the run goes on', async () => {
  const slatebox = createSlatebox({ token: 'sbx_bad', fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid token.' } }), { status: 401 }) })
  const w = world()
  const runner = runnerOf()
  await main({ runner, env: env(), github: w.github, slatebox, readEvent: pullEvent(w) })
  assert.match(w.gh.state.comments[0].body, /The live slate was not updated: the Slatebox token was refused/)
})

test('events: what each one asks for', () => {
  const r = runnerOf({ 'pull-request': '12' })
  assert.deepEqual(pullOf('pull_request', { pull_request: { number: 3 } }, r), { number: 3, reviewOnly: false })
  assert.deepEqual(pullOf('pull_request_target', { pull_request: { number: 3 } }, r), { number: 3, reviewOnly: false })
  assert.ok(pullOf('issue_comment', { issue: { number: 3 }, comment: { body: '/architecture reviewed' } }, r).skip, 'an issue, not a pull request')
  assert.ok(pullOf('issue_comment', { issue: { number: 3, pull_request: {} }, comment: { body: 'lgtm' } }, r).skip)
  assert.ok(pullOf('issue_comment', { issue: { number: 3, pull_request: {} }, comment: { body: '/architecture reviewed' } }, r).skip, 'no author_association: not a writer')
  assert.ok(pullOf('issue_comment', { issue: { number: 3, pull_request: {} }, comment: { body: '/architecture reviewed', author_association: 'CONTRIBUTOR' } }, r).skip)
  const writer = { body: '/architecture reviewed', author_association: 'MEMBER' }
  assert.deepEqual(pullOf('issue_comment', { issue: { number: 3, pull_request: {} }, comment: writer }, r), { number: 3, reviewOnly: true, trigger: writer })
  assert.deepEqual(pullOf('workflow_dispatch', {}, r), { number: 12, reviewOnly: false })
  assert.ok(pullOf('push', {}, r).skip)
})

test('commands: the first line only, either verdict, a note kept', async () => {
  assert.deepEqual(parseCommand('/architecture reviewed'), { verdict: 'reviewed', note: '' })
  assert.deepEqual(parseCommand('  /Architecture  No-Change: only a rename\nmore'), { verdict: 'no-change', note: 'only a rename' })
  assert.deepEqual(parseCommand('/architecture no change because it is a refactor'), { verdict: 'no-change', note: 'because it is a refactor' })
  assert.equal(parseCommand('looks good\n/architecture reviewed'), null)
  assert.equal(parseCommand('/architecture'), null)
  assert.equal(parseCommand('/architecturereviewed'), null)
  const perm = async () => 'write'
  const old = { login: 'rev', body: '/architecture reviewed', at: '2026-11-01T00:00:00Z', url: 'u' }
  assert.equal((await reviewState({ changed: true, entries: [old], author: 'a', since: '2026-11-02T00:00:00Z', permissionOf: perm })).state, 'needed', 'a review from before the diff changed')
  assert.equal((await reviewState({ changed: true, entries: [old], author: 'REV', since: null, permissionOf: perm })).state, 'needed', 'logins compare without case')
})

test('a fork pull request: an outsider\'s /architecture reviewed makes no comment, no status and no Slatebox call', async () => {
  const w = world()
  w.pull.head = { ...w.pull.head, repo: { full_name: 'stranger/platform' } }
  w.pull.base = { ...w.pull.base, repo: { full_name: REPO } }
  const calls = []
  const slatebox = createSlatebox({ token: 'sbx_ab_secret', fetchImpl: async (url, init) => { calls.push(url); return new Response(JSON.stringify({ ok: true, shareId: 'sh_1', url: 'https://app.slatebox.com/canvas/sh_1' }), { status: 201 }) } })
  const c = commentBy(w, 'outsider', '/architecture reviewed', '2026-12-01T00:00:00Z', 'User', 'NONE')
  const out = await main({ runner: runnerOf({ 'review-check': true }), env: env('issue_comment'), github: w.github, slatebox, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: c }) })
  assert.ok(out.skipped)
  assert.equal(w.gh.state.comments.length, 1, 'only the outsider\'s own comment')
  assert.deepEqual(w.gh.state.statuses, [])
  assert.equal(calls.length, 0)
  assert.ok(!w.gh.state.calls.some((call) => call.includes('/tarball/')), 'nothing of the fork is read')
  // a review from an outsider: the same
  const review = await main({ runner: runnerOf({ 'review-check': true }), env: env('pull_request_review'), github: w.github, slatebox, readEvent: () => ({ pull_request: { number: 7 }, review: { body: '/architecture reviewed', user: { login: 'outsider' }, author_association: 'CONTRIBUTOR' } }) })
  assert.ok(review.skipped)
  // a writer's run on the fork pull request comments, but draws no slate unless slate-on-forks is set
  const ok = commentBy(w, 'rev-ada', '/architecture reviewed', '2026-12-01T01:00:00Z')
  const runner = runnerOf({ 'review-check': true })
  await main({ runner, env: env('issue_comment'), github: w.github, slatebox, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: ok }) })
  assert.equal(calls.length, 0)
  assert.ok(runner.logs.some(([, line]) => /from a fork: the live slate is not drawn/.test(line)))
  await main({ runner: runnerOf({ 'review-check': true, 'slate-on-forks': true }), env: env(), github: w.github, slatebox, readEvent: pullEvent(w) })
  assert.equal(calls.length, 1, 'slate-on-forks draws it')
})

test('review-check with comment-on never is refused: the check keeps its state in the comment', async () => {
  const w = world()
  await assert.rejects(main({ runner: runnerOf({ 'review-check': true, 'comment-on': 'never' }), env: env(), github: w.github, readEvent: pullEvent(w) }), { message: NEVER_WITH_REVIEW })
  assert.deepEqual([w.gh.state.comments.length, w.gh.state.statuses.length], [0, 0])
  assert.match(NEVER_WITH_REVIEW, /comment-on changes or always/)
})

test('a sign-off before the diagram was posted (a fork\'s first run could not comment): not counted, said so, and the next one counts', async () => {
  const w = world()
  // The pull_request run had a read-only token: no comment, no status.
  const ro = world({ readOnly: true })
  await main({ runner: runnerOf({ 'review-check': true }), env: env(), github: ro.github, readEvent: pullEvent(ro) })
  assert.equal(ro.gh.state.comments.length, 0)
  // The writer's sign-off (issue_comment, a write token): the diagram is posted with a line saying it must be made again.
  const early = commentBy(w, 'rev-ada', '/architecture reviewed', '2026-12-01T00:00:00Z')
  const runner = runnerOf({ 'review-check': true })
  await main({ runner, env: env('issue_comment'), github: w.github, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: early }), now: () => Date.parse('2026-12-01T00:05:00Z') })
  const ours = w.gh.state.comments.find((c) => c.user.login === 'github-actions[bot]')
  assert.ok(ours, 'the diagram is posted')
  assert.match(ours.body, /Not counted \(it came before the diagram was posted: sign off again now\)/)
  assert.equal(w.gh.state.statuses.at(-1).state, 'pending')
  assert.equal(runner.outputs['review-state'], 'needed')
  // Signed off again after the diagram: done.
  const again = commentBy(w, 'rev-ada', '/architecture reviewed looked again', '2026-12-01T01:00:00Z')
  await main({ runner: runnerOf({ 'review-check': true }), env: env('issue_comment'), github: w.github, readEvent: () => ({ issue: { number: 7, pull_request: {} }, comment: again }) })
  assert.equal(w.gh.state.statuses.at(-1).state, 'success')
})
