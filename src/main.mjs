// The action: on a pull request, the architecture diff as one comment (edited in place on each
// push), the job summary and outputs; with a Slatebox token, a live slate; with review-check on,
// a commit status that needs a reviewer other than the author. On a comment or a review, only
// the review is read again (unless the pull request moved on since the last diff).
//
// A comment or review event runs in the base repository with its write token and secrets, so it
// runs only for someone GitHub says can write there (author_association OWNER, MEMBER or
// COLLABORATOR): anyone else's /architecture comment does nothing. The live slate is never drawn
// for a pull request from a fork unless slate-on-forks is set (its names would land on the token
// owner's account).
import { readFileSync } from 'node:fs'
import { architectureChanged, fingerprint, pullDiff } from './diff.mjs'
import { findComment, readMarker, renderComment, renderNoChange, replaceReview } from './comment.mjs'
import { parseCommand, reviewState, statusFor } from './review.mjs'
import { impactMermaid, systemMermaid } from './core/architecture/impact.mjs'

const PULL_EVENTS = new Set(['pull_request', 'pull_request_target'])
const COMMENT_ON = new Set(['changes', 'always', 'never'])
// GitHub's word for someone who may write to the repository (only writers can sign off anyway).
export const WRITER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])
export const NEVER_WITH_REVIEW = 'review-check keeps its state in the comment; use comment-on changes or always.'
const fromWriter = (who) => WRITER_ASSOCIATIONS.has(`${who?.author_association ?? ''}`.toUpperCase())

/** The pull request an event is about, or { skip } saying why there is nothing to do. */
export function pullOf(eventName, event, runner) {
  if (PULL_EVENTS.has(eventName)) return { number: event.pull_request?.number, reviewOnly: false }
  if (eventName === 'issue_comment') {
    if (!event.issue?.pull_request) return { skip: 'The comment is on an issue, not a pull request.' }
    if (!parseCommand(event.comment?.body)) return { skip: 'The comment is not an /architecture command.' }
    if (!fromWriter(event.comment)) return { skip: 'The comment is from someone without write access to this repository: nothing to do.' }
    return { number: event.issue.number, reviewOnly: true, trigger: event.comment }
  }
  if (eventName === 'pull_request_review') {
    if (!fromWriter(event.review)) return { skip: 'The review is from someone without write access to this repository: nothing to do.' }
    if (!parseCommand(event.review?.body)) return { number: event.pull_request?.number, reviewOnly: true, quiet: true }
    return { number: event.pull_request?.number, reviewOnly: true, trigger: event.review }
  }
  if (eventName === 'workflow_dispatch') {
    const n = Number(runner.input('pull-request'))
    return Number.isInteger(n) && n > 0 ? { number: n, reviewOnly: false } : { skip: 'Give the pull-request input to run by hand.' }
  }
  return { skip: `The action runs on pull_request, issue_comment and pull_request_review events, not ${eventName}.` }
}

const nowIso = (now) => new Date(now()).toISOString()

export async function main({ runner, env = process.env, github, slatebox = null, now = Date.now, readEvent = (path) => JSON.parse(readFileSync(path, 'utf8')) }) {
  const repo = env.GITHUB_REPOSITORY
  const eventName = env.GITHUB_EVENT_NAME
  const event = env.GITHUB_EVENT_PATH ? readEvent(env.GITHUB_EVENT_PATH) : {}
  const target = pullOf(eventName, event, runner)
  if (target.skip) {
    runner.info(target.skip)
    return { skipped: target.skip }
  }
  const commentOn = runner.input('comment-on', 'changes')
  if (!COMMENT_ON.has(commentOn)) throw new Error(`comment-on must be changes, always or never, not "${commentOn}".`)
  const reviewOn = runner.bool('review-check', false)
  if (reviewOn && commentOn === 'never') throw new Error(NEVER_WITH_REVIEW)
  const slateOnForks = runner.bool('slate-on-forks', false)
  const config = {
    include: runner.list('include'),
    exclude: runner.list('exclude'),
    groupingDepth: Number(runner.input('grouping-depth', '2')),
    showExternal: false,
  }
  const maxFiles = Math.max(1, Math.min(1000, Number(runner.input('max-files', '150')) || 150))

  const pr = await github.pull(repo, target.number)
  if (pr.state !== 'open') {
    runner.info(`#${pr.number} is ${pr.merged ? 'merged' : 'closed'}: nothing to do.`)
    return { skipped: 'closed' }
  }
  const comments = await github.comments(repo, pr.number)
  const trusted = runner.input('comment-author', '')
  // Our comment: only from the workflow's own bot, or the login comment-author names (another
  // app's bot could carry a forged marker).
  const ours = findComment(comments.filter((c) => c.user?.login === 'github-actions[bot]' || (trusted && c.user?.login === trusted)))
  const kept = ours ? readMarker(ours.body) : null

  // Who signed off, read from the comments and reviews (never our own comment).
  const permissions = new Map()
  const permissionOf = async (login) => {
    if (!permissions.has(login)) permissions.set(login, await github.permission(repo, login).catch(() => 'none'))
    return permissions.get(login)
  }
  async function readReview(changed, since) {
    if (!reviewOn) return null
    const reviews = await github.reviews(repo, pr.number)
    const entries = [
      ...comments.filter((c) => c.id !== ours?.id).map((c) => ({ id: c.id, login: c.user?.login ?? '', type: c.user?.type, body: c.body, at: c.created_at, url: c.html_url })),
      ...reviews.map((r) => ({ id: r.id, login: r.user?.login ?? '', type: r.user?.type, body: r.body, at: r.submitted_at, url: r.html_url })),
    ]
    const state = await reviewState({ changed, entries, author: pr.user?.login ?? '', since, permissionOf })
    // A sign-off that came before the diagram was posted (no comment yet: a fork's first run, or a
    // comment that could not be written) is not counted, and says so, so it is made again.
    const early = target.trigger && !kept && parseCommand(target.trigger.body) && state.state !== 'done'
    if (early) state.refused = [{ login: target.trigger.user?.login ?? '', why: 'it came before the diagram was posted: sign off again now', url: target.trigger.html_url }, ...state.refused.filter((r) => r.url !== target.trigger.html_url)]
    return state
  }
  async function writeStatus(review, url) {
    if (!reviewOn || !review) return
    try {
      await github.setStatus(repo, pr.head.sha, statusFor(review, { targetUrl: url }))
    } catch (error) {
      runner.warning(`The review status was not set (${error.message}). Give the workflow "statuses: write".`)
    }
  }

  // A comment or a review on a pull request whose diff is current: only the review changes.
  if (target.reviewOnly && kept?.fingerprint && kept.headSha === pr.head.sha) {
    if (!reviewOn) {
      runner.info('review-check is off: nothing to record.')
      return { skipped: 'review-off' }
    }
    const review = await readReview(kept.changed, kept.since)
    const body = replaceReview(ours.body, review, kept)
    if (body && body !== ours.body) await github.updateComment(repo, ours.id, body).catch((error) => runner.warning(`The comment was not updated (${error.message}).`))
    await writeStatus(review, ours.html_url)
    runner.output('review-state', review.state)
    runner.info(`Review: ${review.state}.`)
    return { review }
  }
  if (target.quiet && !kept) return { skipped: 'not-a-command' }

  if (pr.draft && !runner.bool('include-drafts', false)) {
    runner.info(`#${pr.number} is a draft: skipped (set include-drafts to read drafts too).`)
    return { skipped: 'draft' }
  }

  const result = await pullDiff(github, repo, pr, { config, maxFiles })
  const { diff } = result
  const changed = architectureChanged(diff)
  const fp = fingerprint(diff)
  const since = kept?.fingerprint === fp && kept.since ? kept.since : nowIso(now)
  const notes = []
  if (result.unread.length) notes.push(`${result.unread.length} changed files past max-files were counted by path only.`)
  if (result.skipped.length) notes.push(`${result.skipped.length} files over 1 MB were not read.`)

  // The live slate: drawn when the architecture changed, and kept current once it exists.
  let slate = kept?.shareId ? { shareId: kept.shareId, url: kept.slateUrl } : null
  let slateMermaid = kept?.slateMermaid ?? null
  let slateError = null
  const fromFork = Boolean(pr.head?.repo?.full_name && pr.base?.repo?.full_name && pr.head.repo.full_name !== pr.base.repo.full_name)
  if (slatebox && fromFork && !slateOnForks) runner.info('A pull request from a fork: the live slate is not drawn (set slate-on-forks to draw it).')
  if (slatebox && (!fromFork || slateOnForks) && (changed || slate)) {
    const mermaid = changed ? (!diff.system.empty ? systemMermaid(diff.system).text : impactMermaid(diff.modules).text) : 'flowchart LR\n  none["No architecture change"]'
    if (mermaid !== slateMermaid || !slate) {
      try {
        const drawn = await slatebox.draw({ mermaid, name: `${repo}#${pr.number} ${pr.title ?? ''}`.slice(0, 200), shareId: slate?.shareId, base: slateMermaid, key: `${repo}#${pr.number}:${pr.head.sha}` })
        slate = { shareId: drawn.shareId, url: drawn.url }
        slateMermaid = mermaid
        runner.info(drawn.created ? `Drew a new slate: ${drawn.url}` : `Updated the slate: ${drawn.url}`)
      } catch (error) {
        slateError = error.status === 401 ? 'the Slatebox token was refused' : error.message
        runner.warning(`The live slate was not drawn: ${error.message}`)
      }
    }
  }

  const review = await readReview(changed, since)
  const state = { fingerprint: fp, since, changed, headSha: pr.head.sha, ...(slate && { shareId: slate.shareId, slateUrl: slate.url, slateMermaid }) }
  const body = changed || commentOn === 'always'
    ? renderComment({ diff, sha: pr.head.sha, review, reviewOn, slate, slateError, state, notes })
    : renderNoChange({ sha: pr.head.sha, state, slate })

  let commentUrl = ours?.html_url ?? null
  if (commentOn !== 'never' && (ours || changed || commentOn === 'always')) {
    try {
      if (ours) {
        if (ours.body !== body) await github.updateComment(repo, ours.id, body)
      } else commentUrl = (await github.createComment(repo, pr.number, body)).html_url
    } catch (error) {
      runner.warning(`The pull request comment was not written (${error.message}). Give the workflow "pull-requests: write"; a pull request from a fork gets a read-only token (see the README).`)
    }
  }
  await writeStatus(review, commentUrl)
  runner.summary(body.replace(/^<!--[^\n]*-->\n/, ''))
  const s = diff.system.counts
  runner.output('changed', changed ? 'true' : 'false')
  runner.output('fingerprint', fp)
  runner.output('services-added', s.added)
  runner.output('services-removed', s.removed)
  runner.output('services-changed', s.changed)
  runner.output('connections-added', s.edgesAdded)
  runner.output('connections-removed', s.edgesRemoved)
  runner.output('mermaid', diff.system.empty ? impactMermaid(diff.modules).text : systemMermaid(diff.system).text)
  runner.output('comment-url', commentUrl ?? '')
  runner.output('slate-url', slate?.url ?? '')
  runner.output('review-state', review?.state ?? '')
  runner.info(`#${pr.number}: ${changed ? 'architecture changed' : 'no architecture change'} (${result.files.length} files, ${result.read.length} read at the head).`)
  return { diff, changed, fingerprint: fp, body, review, slate }
}
