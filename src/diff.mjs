// A pull request's architecture diff: the base read once from its tarball, the head as the base
// with the pull request's changed files read again at the head commit, both built into models
// and compared. No checkout, no code run: paths and names only.
import { createHash } from 'node:crypto'
import { buildModel, diffModels } from './core/architecture/model.mjs'
import { factsAt, headFacts } from './core/architecture/scan.mjs'
import { architectureDiff } from './core/architecture/impact.mjs'

/** → { base, head, delta, diff, files, read, unread, skipped } */
export async function pullDiff(github, repo, pr, { config = {}, maxFiles = 150, files: given = null } = {}) {
  const files = given ?? (await github.pullFiles(repo, pr.number))
  const base = await factsAt(github, repo, pr.base.sha, { config })
  const head = await headFacts(github, repo, base, files, pr.head.sha, { config, maxFiles })
  const baseModel = buildModel({ repo, sha: pr.base.sha, facts: base.facts, context: base.context, config })
  const headModel = buildModel({ repo, sha: pr.head.sha, facts: head.facts, context: head.context, config })
  const delta = diffModels(baseModel, headModel)
  const diff = architectureDiff(baseModel, headModel, delta, files.flatMap((f) => [f.path, f.previous].filter(Boolean)))
  return { baseModel, headModel, delta, diff, files, read: head.read, unread: head.unread, skipped: base.skipped || [] }
}

/** What the diff says, as one stable hash: a review covers exactly this. */
export function fingerprint(diff) {
  const shape = {
    services: diff.system.services.filter((s) => s.change !== 'kept').map((s) => [s.key, s.change, s.was ?? null]),
    edges: diff.system.edges.filter((e) => e.change !== 'kept').map((e) => [e.from, e.to, e.protocol, e.change]),
    modules: diff.modules.modules.filter((m) => m.kind === 'added' || m.kind === 'removed').map((m) => [m.key, m.kind]),
    moduleEdges: diff.modules.edges.filter((e) => e.change !== 'kept').map((e) => [e.from, e.to, e.change]),
    endpoints: [...diff.modules.endpoints.added.map((e) => ['+', e.key]), ...diff.modules.endpoints.removed.map((e) => ['-', e.key])],
  }
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 16)
}

/** Whether anything a reviewer would sign off on changed (touched modules alone do not count). */
export function architectureChanged(diff) {
  const c = diff.modules.counts
  return !diff.system.empty || c.added > 0 || c.removed > 0 || c.newEdges > 0 || c.droppedEdges > 0 || c.endpointsAdded > 0 || c.endpointsRemoved > 0
}
