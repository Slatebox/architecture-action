# Contributing to Slatebox Architecture Diff

Thanks for helping. This action is free and open source (MIT), and it gets better with every bug
report, fix, new extractor and idea. This page covers how to set up, how to write a change, and how
changes land.

- [Code of Conduct](#code-of-conduct)
- [Ways to help](#ways-to-help)
- [The repository](#the-repository)
- [Development setup](#development-setup)
- [Pull requests](#pull-requests)
- [How pull requests land](#how-pull-requests-land)
- [Releases](#releases)
- [Licensing of contributions](#licensing-of-contributions)

## Code of Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report
unacceptable behavior through https://slatebox.com/contact/?topic=conduct.

## Ways to help

- **Questions and ideas** go to [Slatebox support](https://support.slatebox.com), the Discussions
  on the main Slatebox repository. See [SUPPORT.md](SUPPORT.md).
- **Bugs**: open an [issue](https://github.com/Slatebox/architecture-action/issues/new/choose) with
  the workflow file and a job log (tokens removed).
- **Security problems**: never in public. Use a
  [private report](https://github.com/Slatebox/architecture-action/security/advisories/new); see
  [SECURITY.md](SECURITY.md).
- **Code and docs**: issues labeled
  [`good first issue`](https://github.com/Slatebox/architecture-action/labels/good%20first%20issue)
  and [`help wanted`](https://github.com/Slatebox/architecture-action/labels/help%20wanted) are good
  places to start. For anything larger than a fix (a new input, a change to what the review check
  counts), open an issue first so we can agree on the shape before you spend time on it.

## The repository

| Path | What it is |
| --- | --- |
| `action.yml` | The action's manifest: inputs, outputs, `runs: node24` |
| `src/*.mjs` | The action: reading the pull request, the comment, the review check, the live slate |
| `src/core` | **Copied from [Slatebox/slatebox](https://github.com/Slatebox/slatebox/tree/main/web/app/imports/api/common/architecture)**: the extractors and the Mermaid renderer. `src/core/SOURCE` records the commit. |
| `dist/index.mjs` | The bundled action that GitHub runs. Built from `src/`, and committed. |
| `test/` | `node --test` suites, with a fake GitHub API and fixtures |
| `scripts/sync-core.sh` | Refreshes `src/core` from a Slatebox checkout |

**Do not edit `src/core` here.** A change to an extractor (a new file type, a fix in how Terraform or
Kubernetes is read) belongs in
[Slatebox/slatebox](https://github.com/Slatebox/slatebox/tree/main/web/app/imports/api/common/architecture),
where Slatebox's GitHub integration uses the same code. Once it lands there, a maintainer syncs it
here with `scripts/sync-core.sh`. A pull request here that edits `src/core` is moved upstream.

## Development setup

You need Node 24 (the version the action runs on) and Git.

```sh
git clone https://github.com/Slatebox/architecture-action.git
cd architecture-action
npm ci
npm test          # node --test test/*.test.mjs
npm run build     # writes dist/index.mjs
```

**Commit the rebuilt `dist/`.** GitHub runs `dist/index.mjs`, not `src/`. CI rebuilds it and fails
if the committed file differs (`npm run check-dist`).

To try the action on a pull request of your own, push your branch to your fork and use
`uses: <you>/architecture-action@<branch>` in a test repository's workflow.

A failing test is fixed in the code, or in the test only when the test itself is wrong. Never
loosen a test to make it pass.

## Sign your commits

Every commit in a pull request carries a `Signed-off-by` line with your name and the email of the
commit's author. It says you agree to the [Developer Certificate of Origin](https://developercertificate.org)
(DCO 1.1): that you wrote the change, or otherwise have the right to submit it under the project's
license. Git adds the line for you:

```sh
git commit -s -m "fix: ..."
git rebase --signoff main   # signs off commits you already made, then push with --force-with-lease
```

The `Sign-off (DCO)` check runs on each pull request. It is not a required check, but a maintainer
will ask for the sign-off before landing a change. There is no separate agreement (CLA) to sign.
Pull requests from Dependabot are exempt. This is the same rule as the
[Slatebox app repository](https://github.com/Slatebox/slatebox/blob/main/CONTRIBUTING.md#sign-your-commits).

## Pull requests

- Branch from the latest `main` and keep your branch rebased on it (no merge commits from `main`).
- Keep a pull request to one change. Small pull requests land faster.
- Write the title as a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/)
  (`fix(review-check): ...`, `feat: ...`, `docs: ...`); it becomes the commit subject.
- Fill in the template: what changes, why, and how you tested it. A screenshot of the comment helps
  for anything that changes what people see.
- Add a line under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md) when people will notice the change.
- CI runs the tests and the `dist/` check on every pull request, and the action draws the diagram
  of your pull request (from a fork, it is written to the job summary only). Fork pull requests from
  first-time contributors wait for a maintainer to approve the run.

We aim to reply to a new pull request or issue within a week. If you hear nothing after
that, a friendly ping on the pull request is welcome.

## How pull requests land

`main` has one history, and the maintainers keep it linear:

1. A maintainer reviews your pull request and reads its CI results.
2. To land it, the maintainer rebases your commits onto the current `main` (or squashes them into
   one with a Conventional Commit subject), keeping you as the author (`--author`, or a
   `Co-authored-by:` trailer when several people's work is combined), runs the tests and the
   `dist/` check again, and pushes `main`.
3. If your commits land unchanged, GitHub marks the pull request as merged. If they were rebased or
   squashed on the way, the maintainer closes the pull request with a thank-you and a link to the
   commit that landed.

The merge button is not used, so `main` never gets merge commits.

## Releases

A maintainer moves the `[Unreleased]` notes in [CHANGELOG.md](CHANGELOG.md) under a new version,
sets `version` in `package.json`, and pushes a `vX.Y.Z` tag. The
[Release workflow](.github/workflows/release.yml) checks that `dist/` matches the source, creates
the GitHub Release from that changelog section and moves the major tag (`v1`) to the new release.
See [Versioning](README.md#versioning).

## Licensing of contributions

Everything in this repository is under the [MIT License](LICENSE).

- You contribute under the MIT license, the same license the project uses ("inbound = outbound",
  as GitHub's Terms of Service, section D.6, also provide). You keep your copyright.
- `src/core` comes from the MIT-licensed part of Slatebox/slatebox, and contributions to it are made
  there, under that repository's terms.

**DCO sign-off, no CLA.** Your `Signed-off-by` line ([Sign your commits](#sign-your-commits))
certifies, under the Developer Certificate of Origin, that you have the right to submit the change
under these terms, the same as in the
[Slatebox app repository](https://github.com/Slatebox/slatebox/blob/main/CONTRIBUTING.md#licensing-of-contributions).
There is no separate contributor license agreement.
