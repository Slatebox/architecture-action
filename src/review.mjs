// The review check (opt-in): when a pull request changes the architecture, a person other than
// its author records that the diagram was reviewed, or why no diagram change is needed. They do
// it with a comment (or a review) whose first line is one of:
//   /architecture reviewed [note]
//   /architecture no-change <why>
// It counts only from someone with write access to the repository who is not the author and not
// a bot, and only if it came after the diff last changed (a new push that changes the diff needs
// a new review).

export const STATUS_CONTEXT = 'Slatebox architecture review'
const COMMAND = /^\s*\/architecture\s+(reviewed|no[- ]change)\b[ \t:,-]*(.*)$/im
const WRITERS = new Set(['admin', 'maintain', 'write'])
export const MIN_REASON = 10

/** A comment's command, or null. → { verdict: 'reviewed'|'no-change', note } */
export function parseCommand(body) {
  const first = `${body ?? ''}`.split(/\r?\n/).find((line) => line.trim()) ?? ''
  const m = first.match(COMMAND)
  if (!m) return null
  return { verdict: m[1].toLowerCase().startsWith('no') ? 'no-change' : 'reviewed', note: m[2].trim().slice(0, 500) }
}

/**
 * The review state of a pull request.
 * entries: [{ id, login, type, body, at (ISO), url }] (comments and reviews together)
 * → { state: 'not-needed'|'needed'|'done', review?: { login, verdict, note, at, url }, refused: [{ login, why, url }] }
 */
export async function reviewState({ changed, entries, author, since, permissionOf }) {
  if (!changed) return { state: 'not-needed', refused: [] }
  const refused = []
  const sinceMs = since ? Date.parse(since) : 0
  const ordered = [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  for (const e of ordered) {
    const command = parseCommand(e.body)
    if (!command) continue
    if (Date.parse(e.at) < sinceMs) continue
    const why =
      e.type === 'Bot' || /\[bot\]$/.test(e.login) ? 'a bot cannot review'
      : e.login.toLowerCase() === `${author}`.toLowerCase() ? 'the author cannot review their own pull request'
      : command.verdict === 'no-change' && command.note.length < MIN_REASON ? 'no-change needs a reason'
      : !WRITERS.has(await permissionOf(e.login)) ? 'only people with write access can review'
      : null
    if (why) {
      refused.push({ login: e.login, why, url: e.url })
      continue
    }
    return { state: 'done', review: { login: e.login, verdict: command.verdict, note: command.note, at: e.at, url: e.url }, refused }
  }
  return { state: 'needed', refused }
}

/** The commit status for a state. */
export function statusFor(review, { targetUrl } = {}) {
  const base = { context: STATUS_CONTEXT, ...(targetUrl && { target_url: targetUrl }) }
  if (review.state === 'not-needed') return { ...base, state: 'success', description: 'No architecture change.' }
  if (review.state === 'done') {
    const what = review.review.verdict === 'no-change' ? 'No diagram change needed' : 'Diagram reviewed'
    return { ...base, state: 'success', description: `${what}, by ${review.review.login}.`.slice(0, 140) }
  }
  return { ...base, state: 'pending', description: 'Architecture changed: waiting for a reviewer other than the author.' }
}
