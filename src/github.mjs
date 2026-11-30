// The GitHub REST calls the action makes, on the workflow's token. Reads: the pull request, its
// files, file contents at a commit, the base's tarball, comments and reviews, a person's
// permission. Writes: one comment (created once, then edited in place) and, when the review
// check is on, one commit status. Retries 5xx and rate limits a few times; never logs the token.
import { readTarball } from './tar.mjs'

export class GitHubError extends Error {
  constructor(status, message, path) {
    super(`GitHub answered ${status} for ${path}: ${message}`)
    this.status = status
    this.code = status === 404 ? 'not_found' : status === 403 ? 'forbidden' : 'github_error'
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function createGitHub({ token, apiUrl = 'https://api.github.com', fetchImpl = globalThis.fetch, userAgent = 'slatebox-architecture-action', retries = 3, wait = sleep } = {}) {
  const base = apiUrl.replace(/\/$/, '')
  async function request(method, path, { body, accept = 'application/vnd.github+json', raw = false, okMissing = false } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const res = await fetchImpl(path.startsWith('http') ? path : `${base}${path}`, {
        method,
        headers: {
          accept,
          'user-agent': userAgent,
          'x-github-api-version': '2022-11-28',
          ...(token && { authorization: `Bearer ${token}` }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'follow',
      })
      const limited = res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') || (res.status === 403 && /secondary rate limit/i.test(await peek(res)))
      if ((res.status >= 500 || limited) && attempt < retries) {
        const after = Number(res.headers.get('retry-after')) || 0
        await wait(Math.min(60000, after ? after * 1000 : 1000 * 2 ** attempt))
        continue
      }
      if (okMissing && res.status === 404) return null
      if (!res.ok) {
        let message = res.statusText
        try {
          message = (await res.json()).message || message
        } catch {}
        throw new GitHubError(res.status, message, path.replace(/\?.*$/, ''))
      }
      if (raw) return res
      if (res.status === 204) return null
      return res.json()
    }
  }
  // A 403 body read without consuming it for the caller.
  async function peek(res) {
    if (res.status !== 403) return ''
    try {
      return await res.clone().text()
    } catch {
      return ''
    }
  }
  async function paginate(path, { max = 3000 } = {}) {
    const out = []
    for (let page = 1; out.length < max; page += 1) {
      const sep = path.includes('?') ? '&' : '?'
      const list = await request('GET', `${path}${sep}per_page=100&page=${page}`)
      out.push(...list)
      if (list.length < 100) break
    }
    return out.slice(0, max)
  }
  const repoPath = (repo) => `/repos/${repo.split('/').map(encodeURIComponent).join('/')}`
  const filePath = (path) => path.split('/').map(encodeURIComponent).join('/')

  return {
    request,
    pull: (repo, number) => request('GET', `${repoPath(repo)}/pulls/${number}`),
    /** The pull request's changed files, as scan.mjs reads them: [{ path, previous, status }]. */
    async pullFiles(repo, number) {
      const list = await paginate(`${repoPath(repo)}/pulls/${number}/files`)
      return list.map((f) => ({ path: f.filename, previous: f.previous_filename ?? null, status: f.status === 'removed' ? 'removed' : f.status }))
    },
    /** A file's text at a commit, or null (missing, or over 1 MB). */
    async contents(repo, path, ref, { maxBytes = 1024 * 1024 } = {}) {
      const res = await request('GET', `${repoPath(repo)}/contents/${filePath(path)}?ref=${encodeURIComponent(ref)}`, { accept: 'application/vnd.github.raw+json', raw: true, okMissing: true })
      if (!res) return null
      const length = Number(res.headers.get('content-length'))
      if (length > maxBytes) {
        await res.body?.cancel?.()
        return null
      }
      const buf = Buffer.from(await res.arrayBuffer())
      return buf.length > maxBytes ? null : buf.toString('utf8')
    },
    /** The wanted files of a commit, from one tarball download. */
    async tarball(repo, ref, { want, maxBytes } = {}) {
      const res = await request('GET', `${repoPath(repo)}/tarball/${encodeURIComponent(ref)}`, { raw: true })
      return readTarball(res.body, { want, ...(maxBytes && { maxBytes }) })
    },
    compare: (repo, from, to) => request('GET', `${repoPath(repo)}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}`),
    comments: (repo, number) => paginate(`${repoPath(repo)}/issues/${number}/comments`, { max: 1000 }),
    reviews: (repo, number) => paginate(`${repoPath(repo)}/pulls/${number}/reviews`, { max: 1000 }),
    createComment: (repo, number, body) => request('POST', `${repoPath(repo)}/issues/${number}/comments`, { body: { body } }),
    updateComment: (repo, id, body) => request('PATCH', `${repoPath(repo)}/issues/comments/${id}`, { body: { body } }),
    setStatus: (repo, sha, status) => request('POST', `${repoPath(repo)}/statuses/${encodeURIComponent(sha)}`, { body: status }),
    async permission(repo, login) {
      const got = await request('GET', `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission`, { okMissing: true })
      return got?.permission ?? 'none'
    },
  }
}
