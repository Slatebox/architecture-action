# Slatebox Architecture Diff

[![Test](https://github.com/Slatebox/architecture-action/actions/workflows/test.yml/badge.svg)](https://github.com/Slatebox/architecture-action/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Slatebox/architecture-action)](https://github.com/Slatebox/architecture-action/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Slatebox/architecture-action/badge)](https://scorecard.dev/viewer/?uri=github.com/Slatebox/architecture-action)

A GitHub Action that shows what each pull request changes in your architecture. It reads your code and config, and posts one comment with a Mermaid diagram of what changed:

- **Services and functions** added, removed or changed
- **Data stores** and **queues** (Postgres, Redis, Kafka, S3, SQS and more)
- **Ways in**: Kubernetes Ingresses, load balancers, API gateways
- **Connections** between them, with the protocol
- **Modules**, their new or dropped dependencies, and **endpoints** added or removed

The comment is edited in place on every push, so there is only ever one. When nothing in the architecture changes, it stays quiet.

It can also add a review check: when the architecture changes, a reviewer other than the author signs off that the diagram was reviewed, or says why no change is needed. That gives you a dated sign-off on the pull request (see [What this check proves](#what-this-check-proves)).

Free and open source (MIT). No account needed.

## Usage

```yaml
# .github/workflows/architecture.yml
name: Architecture diff
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write

jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: Slatebox/architecture-action@v1
```

No checkout step is needed. The action reads the repository through the GitHub API. It never runs your code.

### With the review check

```yaml
name: Architecture diff
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  issue_comment:
    types: [created, edited]
  pull_request_review:
    types: [submitted]

permissions:
  contents: read
  pull-requests: write
  statuses: write

jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: Slatebox/architecture-action@v1
        with:
          review-check: true
```

When a pull request changes the architecture, the commit status **Slatebox architecture review** waits. A reviewer signs off with a comment (or a review) whose first line is one of these:

```
/architecture reviewed
/architecture no-change <why no diagram change is needed>
```

The sign-off counts only when:

- it comes from someone with write access who is not the pull request's author, and not a bot (a comment or review from anyone GitHub does not name a writer, `OWNER`, `MEMBER` or `COLLABORATOR`, does not even start a run);
- `no-change` gives a reason;
- it came after the diff last changed. A push that changes the architecture again needs a new sign-off. A push that leaves it the same keeps it.
- it came after the diagram was posted. A sign-off made before the action could comment (a fork's first run, or a comment that could not be written) is listed as not counted, and is made again.

The review check keeps its state in the comment, so it needs `comment-on` set to `changes` or `always`.

You can add **Slatebox architecture review** as a required status check in your branch protection rules. Read [What this check proves](#what-this-check-proves) first. Pull requests with no architecture change pass on their own.

## What this check proves

The review check records sign-offs. It does not stop someone with write access who wants to get around it:

- The status is a plain commit status, known only by its name. Anyone with write access, the pull request's author too, can set **Slatebox architecture review** to success themselves through the API.
- On a pull request from a branch of the same repository, its author can change the workflow in that branch, or add one that sets the same status.
- The record is the bot's comment, which repository admins can edit.

To make it harder to get around:

- Run it on `pull_request_target`, so the workflow comes from the base branch, not the pull request.
- Protect `.github/workflows/` with a `CODEOWNERS` entry, and turn on **Require review from Code Owners** in your branch protection rules.
- Limit who has write access.

It is not a signed attestation. A sign-off here is a dated sign-off on the pull request. For a signed record of a diagram, a person opens the live slate in Slatebox and chooses **Mark as reviewed** (free for everyone): Slatebox keeps who signed it off, when, their note and the SHA-256 of the version, with a public check page. The action does not make signed versions itself: a signed version is a person's review in Slatebox, and an API token cannot make one.


### With a live slate

With a [Slatebox](https://slatebox.com) API token, the diagram is also drawn on a slate your team can edit together. The comment links to it, and later pushes update the same slate. Notes people add there stay.

```yaml
      - uses: Slatebox/architecture-action@v1
        with:
          slatebox-token: ${{ secrets.SLATEBOX_TOKEN }}
```

Make a token in Slatebox under **Profile › Developer access** with the `slates:write` scope, and save it as a repository secret. For a self-hosted Slatebox, also set `slatebox-url`.

## What it reads

| Source | What becomes part of the diagram |
|---|---|
| `docker-compose*.yml` | Services, their images, `depends_on`, links, and connection strings in the environment |
| Kubernetes manifests | Deployments, StatefulSets, Jobs, Services, Ingresses, and env values that name a Service |
| Helm `Chart.yaml` | The chart and the charts it depends on (templates are not rendered) |
| Terraform (`*.tf`) | Functions, services, data stores, queues and load balancers, joined by reference |
| `serverless.yml`, AWS SAM `template.yaml` | Functions, the queues, topics and streams that start them, and their http routes |
| OpenAPI, GraphQL, proto, route files | Endpoints |
| JS/TS, Python, Go, Java, Rust, Ruby | Modules and the imports between them |
| `CODEOWNERS`, workspaces, `tsconfig` paths, `go.mod`, `Cargo.toml` | How files group into modules, and who owns them |

Only paths and names are read into the diagram, never file contents. Tests, vendored code and build output are left out.

Terraform is read at the resource level. Networks, security groups, IAM and encryption keys are not drawn.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `github-token` | `${{ github.token }}` | Reads the repository and writes the comment. |
| `comment-on` | `changes` | `changes`: comment only when the architecture changes, then keep it current. `always`: comment on every pull request. `never`: job summary and outputs only. Not with `review-check`: review-check keeps its state in the comment; use comment-on changes or always. |
| `review-check` | `false` | Set the **Slatebox architecture review** status. Needs `statuses: write` and a comment (`comment-on` `changes` or `always`). |
| `include` | | Only read paths matching these globs (one per line, or comma separated). |
| `exclude` | | Never read paths matching these globs. |
| `grouping-depth` | `2` | Folder levels that make a module (1 to 4). |
| `max-files` | `150` | Changed files read at the head commit. Each is one API call. Past this, files count by path only. |
| `include-drafts` | `false` | Read draft pull requests too. |
| `pull-request` | | With `workflow_dispatch`, the pull request to read. |
| `slatebox-token` | | A Slatebox API token, for the live slate. |
| `slatebox-url` | `https://app.slatebox.com` | Your Slatebox address, for a self-hosted install. |
| `slate-on-forks` | `false` | Also draw the live slate for pull requests from forks. Off by default: their names would land on the token owner's Slatebox account. |
| `comment-author` | | The login that writes the comment, when `github-token` is a person's token. |

## Outputs

| Output | What it holds |
|---|---|
| `changed` | `true` when the architecture changed |
| `fingerprint` | A hash of what changed. A sign-off covers exactly this. |
| `services-added`, `services-removed`, `services-changed` | Counts across services, data stores, queues and ways in |
| `connections-added`, `connections-removed` | Counts of connections |
| `mermaid` | The diagram's Mermaid source |
| `comment-url` | The comment's address |
| `slate-url` | The live slate's address |
| `review-state` | `not-needed`, `needed` or `done` |

## Pull requests from forks

On `pull_request`, GitHub gives a pull request from a fork a read-only token, so that run cannot comment. It still writes the diagram to the job summary.

The `issue_comment` and `pull_request_review` events run in your repository with a write token and its secrets. So the action acts on a comment or review only from someone GitHub names a writer (`OWNER`, `MEMBER` or `COLLABORATOR`). Anyone else's `/architecture` comment does nothing. When a writer signs off on a fork pull request, that run posts the diagram, and the sign-off is listed as not counted because it came before the diagram: they sign off again.

The live slate is not drawn for a pull request from a fork, unless you set `slate-on-forks: true`.

To comment on fork pull requests from the first push, run it on `pull_request_target`. That is safe here: the action reads files through the API and never checks out or runs the pull request's code. Do not add a checkout step of the pull request's head to the same job.

## How it works

1. It downloads the base commit once, as a tarball, and keeps only the files it reads.
2. It reads the files the pull request changes at the head commit.
3. It builds a model of each side (modules, services, connections, endpoints) and compares them.
4. It draws what changed, plus the services next to each change for context, in at most 40 nodes.

The extractors are the same ones Slatebox uses for its GitHub integration. They live in the [Slatebox repository](https://github.com/Slatebox/slatebox/tree/main/web/app/imports/api/common/architecture) under the MIT License, and are copied into `src/core` here (see `src/core/SOURCE`).

## Versioning

Releases follow [Semantic Versioning](https://semver.org) and are listed in [CHANGELOG.md](CHANGELOG.md) and on the [releases page](https://github.com/Slatebox/architecture-action/releases).

- `@v1` moves to each new `v1.x.y` release, so you get fixes without editing your workflow. A breaking change would come as `v2`.
- `@v1.0.1` (a full version) or a commit SHA never moves. Pin one of these if your workflows must not change under you, and watch the releases for security fixes. Dependabot's `github-actions` updates keep a pinned version current.

## Development

```sh
npm ci
npm test
npm run build   # writes dist/index.mjs, which the action runs; commit it
```

`scripts/sync-core.sh <slatebox checkout>` refreshes `src/core` from Slatebox. Changes to what the diagram reads are made in Slatebox, not in `src/core` here.

## Contributing and help

- Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and how pull requests land, and the [Code of Conduct](CODE_OF_CONDUCT.md).
- Questions go to [Slatebox support](https://support.slatebox.com), the Discussions on the main Slatebox repository; bugs to [issues](https://github.com/Slatebox/architecture-action/issues/new/choose). See [SUPPORT.md](SUPPORT.md).
- Security problems: a [private report](https://github.com/Slatebox/architecture-action/security/advisories/new), never a public issue. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
