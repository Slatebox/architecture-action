// A GitHub that answers the action's REST calls as GitHub does, over fetch, for tests.
import { gzipSync } from 'node:zlib'

/** A .tar.gz of files (under one top folder, as GitHub's tarballs are); long paths use pax headers. */
export function makeTarball(files, top = 'acme-platform-abc1234') {
  const blocks = []
  const header = (name, size, type = '0') => {
    const h = Buffer.alloc(512)
    h.write(name.slice(0, 100), 0, 'utf8')
    h.write('0000644\0', 100)
    h.write('0000000\0', 108)
    h.write('0000000\0', 116)
    h.write(size.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148)
    h.write(type, 156)
    h.write('ustar\0', 257)
    h.write('00', 263)
    let sum = 0
    for (const b of h) sum += b
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    return h
  }
  const pad = (buf) => Buffer.concat([buf, Buffer.alloc((512 - (buf.length % 512)) % 512)])
  // a pax global header first, as GitHub writes one (the commit id)
  const g = Buffer.from('52 comment=abc1234abc1234abc1234abc1234abc1234abc1\n')
  blocks.push(header('pax_global_header', g.length, 'g'), pad(g))
  blocks.push(header(`${top}/`, 0, '5'))
  for (const [path, text] of files) {
    const body = Buffer.from(text, 'utf8')
    const full = `${top}/${path}`
    if (Buffer.byteLength(full) > 100) {
      const record = (s) => {
        let len = s.length + 3
        for (;;) {
          const line = `${len} ${s}\n`
          if (Buffer.byteLength(line) === len) return line
          len = Buffer.byteLength(line)
        }
      }
      const pax = Buffer.from(record(`path=${full}`))
      blocks.push(header('PaxHeader', pax.length, 'x'), pad(pax))
    }
    blocks.push(header(full, body.length), pad(body))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

const json = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/**
 * repo: 'owner/name'; commits: { [sha]: Map<path, text> }; pull: { number, base, head, user, ... }.
 * → { fetch, state: { comments, statuses, calls } }
 */
export function createFakeGitHub({ repo, commits, pull, permissions = {}, reviews = [], comments = [], users = {}, readOnly = false }) {
  const state = { comments: comments.map((c) => ({ ...c })), statuses: [], calls: [], nextId: 1000, tarballs: 0 }
  const prefix = `https://api.github.com/repos/${repo}`
  const now = () => new Date(Date.parse('2026-11-30T12:00:00Z') + state.calls.length * 1000).toISOString()
  async function fetch(url, init = {}) {
    const method = init.method || 'GET'
    const u = new URL(url)
    state.calls.push(`${method} ${u.pathname}`)
    if (!init.headers?.authorization?.startsWith('Bearer ')) return json(401, { message: 'Requires authentication' })
    const path = `${u.origin}${u.pathname}`
    if (!path.startsWith(prefix)) return json(404, { message: 'Not Found' })
    const rest = path.slice(prefix.length)
    const page = Number(u.searchParams.get('page') || 1)
    const per = Number(u.searchParams.get('per_page') || 30)
    const paged = (list) => json(200, list.slice((page - 1) * per, page * per))
    let m
    if (method === 'GET' && (m = rest.match(/^\/pulls\/(\d+)$/))) return Number(m[1]) === pull.number ? json(200, pull) : json(404, { message: 'Not Found' })
    if (method === 'GET' && rest === `/pulls/${pull.number}/files`) {
      const base = commits[pull.base.sha]
      const head = commits[pull.head.sha]
      const files = []
      for (const [p, text] of head) if (!base.has(p)) files.push({ filename: p, status: 'added' })
        else if (base.get(p) !== text) files.push({ filename: p, status: 'modified' })
      for (const p of base.keys()) if (!head.has(p)) files.push({ filename: p, status: 'removed' })
      return paged(files)
    }
    if (method === 'GET' && (m = rest.match(/^\/contents\/(.+)$/))) {
      const file = m[1].split('/').map(decodeURIComponent).join('/')
      const text = commits[u.searchParams.get('ref')]?.get(file)
      return text === undefined ? json(404, { message: 'Not Found' }) : new Response(text, { status: 200, headers: { 'content-length': `${Buffer.byteLength(text)}` } })
    }
    if (method === 'GET' && (m = rest.match(/^\/tarball\/(.+)$/))) {
      state.tarballs += 1
      const files = commits[decodeURIComponent(m[1])]
      return files ? new Response(makeTarball([...files]), { status: 200 }) : json(404, { message: 'Not Found' })
    }
    if (method === 'GET' && rest === `/issues/${pull.number}/comments`) return paged(state.comments)
    if (method === 'GET' && rest === `/pulls/${pull.number}/reviews`) return paged(reviews)
    if (method === 'POST' && rest === `/issues/${pull.number}/comments`) {
      if (readOnly) return json(403, { message: 'Resource not accessible by integration' })
      const c = { id: state.nextId++, body: JSON.parse(init.body).body, user: { login: 'github-actions[bot]', type: 'Bot' }, created_at: now(), html_url: `https://github.com/${repo}/pull/${pull.number}#issuecomment-${state.nextId}` }
      state.comments.push(c)
      return json(201, c)
    }
    if (method === 'PATCH' && (m = rest.match(/^\/issues\/comments\/(\d+)$/))) {
      if (readOnly) return json(403, { message: 'Resource not accessible by integration' })
      const c = state.comments.find((x) => x.id === Number(m[1]))
      if (!c) return json(404, { message: 'Not Found' })
      c.body = JSON.parse(init.body).body
      return json(200, c)
    }
    if (method === 'POST' && (m = rest.match(/^\/statuses\/(\w+)$/))) {
      if (readOnly) return json(403, { message: 'Resource not accessible by integration' })
      state.statuses.push({ sha: m[1], ...JSON.parse(init.body) })
      return json(201, {})
    }
    if (method === 'GET' && (m = rest.match(/^\/collaborators\/([^/]+)\/permission$/))) {
      const login = decodeURIComponent(m[1])
      return permissions[login] ? json(200, { permission: permissions[login], user: users[login] ?? { login } }) : json(404, { message: 'Not Found' })
    }
    return json(404, { message: `Not Found: ${method} ${rest}` })
  }
  return { fetch, state }
}
