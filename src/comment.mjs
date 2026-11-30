// The one pull request comment: what changed in the running system (a Mermaid diagram GitHub
// draws, and a table by group), the modules and endpoints, the live slate, the review. Its first
// line is a hidden marker with the state the next run needs (the diff's fingerprint and since
// when, the slate, the diagram the slate was last drawn from).
import { impactMermaid, systemMermaid, GROUP_WORDS } from './core/architecture/impact.mjs'

export const MARKER = 'slatebox-architecture-action:v1'
const MARKER_RE = new RegExp(`^<!-- ${MARKER}:([A-Za-z0-9+/=]*) -->`)
const MAX_BODY = 60000

/** The state kept in a comment, or null when it is not ours. */
export function readMarker(body) {
  const m = `${body ?? ''}`.match(MARKER_RE)
  if (!m) return null
  try {
    return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'))
  } catch {
    return {}
  }
}
export const writeMarker = (state) => `<!-- ${MARKER}:${Buffer.from(JSON.stringify(state)).toString('base64')} -->`

/** Our comment among a pull request's comments (the first one with the marker, from a bot or the token's own user). */
export const findComment = (comments) => comments.find((c) => readMarker(c.body) !== null) ?? null

const SINGULAR = { ingress: 'way in', services: 'service', queues: 'queue', datastores: 'data store', external: 'outside service' }
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const code = (s) => `\`${`${s}`.replace(/`/g, "'")}\``
// A name as text in Markdown: nothing in it becomes a link, a mention or markup.
const plain = (s) => `${s ?? ''}`.replace(/[\\`*_{}[\]<>()#+!|~@]/g, (c) => `\\${c}`).replace(/\r?\n/g, ' ')

/** One line saying what changed. */
export function headline(diff) {
  const s = diff.system.counts
  const m = diff.modules.counts
  const parts = []
  if (s.added) parts.push(`${s.added} added`)
  if (s.changed) parts.push(`${s.changed} changed`)
  if (s.removed) parts.push(`${s.removed} removed`)
  const system = parts.length ? `${parts.join(', ')} in the running system` : null
  const lines = []
  if (s.edgesAdded) lines.push(plural(s.edgesAdded, 'new connection'))
  if (s.edgesRemoved) lines.push(plural(s.edgesRemoved, 'dropped connection'))
  if (s.edgesChanged) lines.push(plural(s.edgesChanged, 'changed connection'))
  const mods = []
  if (m.added) mods.push(plural(m.added, 'module') + ' added')
  if (m.removed) mods.push(plural(m.removed, 'module') + ' removed')
  if (m.newEdges) mods.push(plural(m.newEdges, 'new dependency', 'new dependencies'))
  if (m.droppedEdges) mods.push(plural(m.droppedEdges, 'dropped dependency', 'dropped dependencies'))
  const ends = m.endpointsAdded + m.endpointsRemoved
  if (ends) mods.push(plural(ends, 'endpoint change'))
  const all = [system, ...lines, ...mods].filter(Boolean)
  return all.length ? `${all.join(' · ')}.` : 'No architecture change.'
}

function systemTable(diff) {
  const rows = Object.entries(diff.system.counts.byGroup)
  if (!rows.length) return []
  const order = ['ingress', 'services', 'queues', 'datastores', 'external']
  rows.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
  const out = ['| | Added | Changed | Removed |', '|---|---:|---:|---:|']
  for (const [group, c] of rows) out.push(`| ${GROUP_WORDS[group]} | ${c.added} | ${c.changed} | ${c.removed} |`)
  return [...out, '']
}

function changeList(diff) {
  const out = []
  for (const s of diff.system.services.filter((x) => x.change !== 'kept')) {
    const was = s.was ? ` (was ${Object.entries(s.was).map(([k, v]) => `${k} ${code(v ?? 'none')}`).join(', ')})` : ''
    out.push(`- ${SINGULAR[s.group]} **${plain(s.name)}** ${s.change}${was}, from ${s.source}`)
  }
  const nameOf = new Map(diff.system.services.map((s) => [s.key, s.name]))
  for (const e of diff.system.edges.filter((x) => x.change !== 'kept'))
    out.push(`- connection ${plain(nameOf.get(e.from) ?? e.from)} → ${plain(nameOf.get(e.to) ?? e.to)}${e.protocol ? ` (${e.protocol})` : ''} ${e.change === 'added' ? 'added' : e.change === 'removed' ? 'removed' : `changed (was ${e.was?.protocol ?? 'none'})`}`)
  return out
}

/**
 * The comment's Markdown.
 * input: { diff, repo, pr, sha, review, reviewOn, slate: { url }|null, slateError, state (for the marker), notes: [warnings] }
 */
export function renderComment({ diff, sha, review = null, reviewOn = false, slate = null, slateError = null, state = {}, notes = [] }) {
  const lines = [writeMarker(state), '### Architecture diff', '', headline(diff), '']
  if (!diff.system.empty) {
    const { text, dropped } = systemMermaid(diff.system)
    lines.push('```mermaid', text, '```', '')
    if (dropped) lines.push(`_${plural(dropped, 'more service')} not drawn._`, '')
    lines.push(...systemTable(diff))
    const changes = changeList(diff)
    if (changes.length) lines.push('<details><summary>What changed</summary>', '', ...changes, '', '</details>', '')
  }
  const m = diff.modules
  if (m.modules.some((x) => x.kind !== 'blast') && (m.counts.added || m.counts.removed || m.counts.newEdges || m.counts.droppedEdges)) {
    const { text, dropped } = impactMermaid(m)
    lines.push(`<details${diff.system.empty ? ' open' : ''}><summary>Modules: ${m.counts.added} added, ${m.counts.touched} changed, ${m.counts.removed} removed</summary>`, '', '```mermaid', text, '```', '')
    if (dropped) lines.push(`_${plural(dropped, 'more module')} not drawn._`, '')
    lines.push('</details>', '')
  }
  const ends = [...m.endpoints.added.map((e) => ['added', e]), ...m.endpoints.removed.map((e) => ['removed', e])]
  if (ends.length) {
    lines.push(`<details><summary>Endpoints: ${m.endpoints.added.length} added, ${m.endpoints.removed.length} removed</summary>`, '')
    for (const [what, e] of ends.slice(0, 50)) lines.push(`- ${code(`${e.method} ${e.path}`)} ${what}${e.file ? ` in ${code(e.file)}` : ''}`)
    if (ends.length > 50) lines.push(`- and ${ends.length - 50} more`)
    lines.push('', '</details>', '')
  }
  if (slate?.url) lines.push(`[Open the live slate](${slate.url}) to talk it through and mark it up with your team.`, '')
  else if (slateError) lines.push(`_The live slate was not updated: ${plain(slateError)}_`, '')
  if (reviewOn) lines.push(renderReview(review), '')
  for (const n of notes) lines.push(`_${plain(n)}_`)
  if (notes.length) lines.push('')
  lines.push(`<sub>Drawn from code at ${code(`${sha}`.slice(0, 7))} by the [Slatebox architecture action](https://github.com/Slatebox/architecture-action). [Slatebox](https://slatebox.com) is a free, open source canvas for teams.</sub>`)
  let body = lines.join('\n')
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n\n_The rest did not fit in one comment._`
  return body
}

const REVIEW_START = '<!-- architecture-review -->'
const REVIEW_END = '<!-- /architecture-review -->'

/** The review block of the comment (between its own markers, so a review alone can replace it). */
export function renderReview(review) {
  const lines = [REVIEW_START]
  if (review?.state === 'done') {
    const r = review.review
    const what = r.verdict === 'no-change' ? 'No diagram change needed' : 'Diagram reviewed'
    lines.push(`**Architecture review:** ${what}, by ${plain(r.login)} ([comment](${r.url}))${r.note ? `: ${plain(r.note)}` : '.'}`)
  } else if (review?.state === 'needed') {
    lines.push('**Architecture review:** needed. A reviewer other than the author comments one of these:', '', '```', '/architecture reviewed', '/architecture no-change <why no diagram change is needed>', '```')
  } else lines.push('**Architecture review:** not needed.')
  const refused = review?.refused ?? []
  if (refused.length) lines.push('', ...refused.slice(0, 5).map((r) => `_Not counted (${r.why}): [comment](${r.url})._`))
  lines.push(REVIEW_END)
  return lines.join('\n')
}

/** The comment with its review block replaced, and its marker's state. Null when it has no block. */
export function replaceReview(body, review, state) {
  const at = body.indexOf(REVIEW_START)
  const end = body.indexOf(REVIEW_END)
  if (at < 0 || end < at) return null
  const next = body.slice(0, at) + renderReview(review) + body.slice(end + REVIEW_END.length)
  return next.replace(MARKER_RE, writeMarker(state))
}

/** The comment when the architecture no longer changes (a comment from an earlier push is kept, and says so). */
export function renderNoChange({ sha, state = {}, slate = null }) {
  return [
    writeMarker(state),
    '### Architecture diff',
    '',
    `No architecture change at ${code(`${sha}`.slice(0, 7))}.`,
    '',
    ...(slate?.url ? [`[Open the live slate](${slate.url}).`, ''] : []),
    '<sub>Drawn from code by the [Slatebox architecture action](https://github.com/Slatebox/architecture-action). [Slatebox](https://slatebox.com) is a free, open source canvas for teams.</sub>',
  ].join('\n')
}
