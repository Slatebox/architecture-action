// The live slate (optional, with a Slatebox token): the diagram drawn as real notes and lines on
// a slate the team can edit together, through Slatebox's public API (POST /api/v1/slates/mermaid).
// The first run makes a new private slate of the token's owner; later runs read the new diagram
// onto the same slate (sync), so notes people added there stay.

export class SlateboxError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function createSlatebox({ token, url = 'https://app.slatebox.com', fetchImpl = globalThis.fetch, userAgent = 'slatebox-architecture-action' } = {}) {
  const base = `${url}`.replace(/\/$/, '')
  async function call(body, key) {
    const res = await fetchImpl(`${base}/api/v1/slates/mermaid`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json', 'user-agent': userAgent, ...(key && { 'idempotency-key': key }) },
      body: JSON.stringify(body),
    })
    let json = null
    try {
      json = await res.json()
    } catch {}
    const problem = json?.error && typeof json.error === 'object' ? json.error : json
    if (!res.ok) throw new SlateboxError(res.status, problem?.code ?? 'error', problem?.message ?? `Slatebox answered ${res.status}.`)
    return json
  }
  return {
    /** → { shareId, url, created: boolean } */
    async draw({ mermaid, name, shareId = null, base = null, key = null }) {
      if (shareId) {
        try {
          const out = await call({ mermaid, shareId, sync: true, ...(base && { base }) }, key && `${key}:sync`)
          return { shareId: out.shareId, url: out.url, created: false }
        } catch (error) {
          // The slate is gone (deleted, or the token lost access): a new one.
          if (error.status !== 404 && error.status !== 403) throw error
        }
      }
      const out = await call({ mermaid, name }, key && `${key}:new`)
      return { shareId: out.shareId, url: out.url, created: true }
    },
  }
}
