# Changelog

All notable changes to this action are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org). The floating `v1` tag always points at the newest
`v1.x.y` release.

## [Unreleased]

### Changed

- README and SECURITY: GitHub blocks `pull_request_target` in public repositories by default, so they
  lead with `pull_request`, say what it cannot do for a pull request from a fork, and say which
  policy allows the other event. On a fork pull request a sign-off is made with a comment, not a
  review. Every example is a whole workflow file.

## [1.0.1] - 2026-11-30

### Security

- `issue_comment` and `pull_request_review` events run in the base repository with its write token
  and secrets. The action now acts on them only when GitHub names the commenter a writer
  (`OWNER`, `MEMBER` or `COLLABORATOR`): an outsider's `/architecture` comment on a fork pull
  request makes no comment, no status and no Slatebox call.
- The action finds its comment only among `github-actions[bot]`'s comments (or `comment-author`'s),
  so another app's bot cannot plant a forged marker.
- The live slate is not drawn for a pull request from a fork unless `slate-on-forks` is set.

### Changed

- `review-check` with `comment-on: never` is refused: the review check keeps its state in the
  comment.
- A sign-off made before the diagram was posted (a fork's first run, or a comment that could not be
  written) is listed under "Not counted", with "sign off again now", instead of being dropped
  silently.

### Documentation

- README: "What this check proves" (a plain commit status, how to harden it, and why it is not a
  signed attestation), and how signed versions are made on the live slate in Slatebox.

## [1.0.0] - 2026-11-30

The first release.

### Added

- One comment on every pull request with a Mermaid diagram of what it changes in your
  architecture: services, data stores, queues, ways in, and the connections between them. Modules,
  dependencies and endpoints too. Edited in place on each push.
- Optional review check (`review-check: true`): the **Slatebox architecture review** status waits
  for a reviewer other than the author to comment `/architecture reviewed` or
  `/architecture no-change <why>`.
- Optional live slate (`slatebox-token`): the diagram drawn on a Slatebox slate your team can edit,
  updated on each push.
- Reads the repository through the API. No checkout, and it never runs your code.

[Unreleased]: https://github.com/Slatebox/architecture-action/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/Slatebox/architecture-action/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Slatebox/architecture-action/releases/tag/v1.0.0
