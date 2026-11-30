# Slatebox Architecture Diff

A GitHub Action that shows what each pull request changes in your architecture. It reads your code and config, and posts one comment with a Mermaid diagram of what changed:

- **Services and functions** added, removed or changed
- **Data stores** and **queues** (Postgres, Redis, Kafka, S3, SQS and more)
- **Ways in**: Kubernetes Ingresses, load balancers, API gateways
- **Connections** between them, with the protocol
- **Modules**, their new or dropped dependencies, and **endpoints** added or removed

The comment is edited in place on every push, so there is only ever one. When nothing in the architecture changes, it stays quiet.

It can also add a review check: when the architecture changes, a reviewer other than the author signs off that the diagram was reviewed, or says why no change is needed. That gives you a dated record of every architecture change and who reviewed it.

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

- it comes from someone with write access who is not the pull request's author, and not a bot;
- `no-change` gives a reason;
- it came after the diff last changed. A push that changes the architecture again needs a new sign-off. A push that leaves it the same keeps it.

To make it required, add **Slatebox architecture review** as a required status check in your branch protection rules. Pull requests with no architecture change pass on their own.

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
| `comment-on` | `changes` | `changes`: comment only when the architecture changes, then keep it current. `always`: comment on every pull request. `never`: job summary and outputs only. |
| `review-check` | `false` | Set the **Slatebox architecture review** status. Needs `statuses: write`. |
| `include` | | Only read paths matching these globs (one per line, or comma separated). |
| `exclude` | | Never read paths matching these globs. |
| `grouping-depth` | `2` | Folder levels that make a module (1 to 4). |
| `max-files` | `150` | Changed files read at the head commit. Each is one API call. Past this, files count by path only. |
| `include-drafts` | `false` | Read draft pull requests too. |
| `pull-request` | | With `workflow_dispatch`, the pull request to read. |
| `slatebox-token` | | A Slatebox API token, for the live slate. |
| `slatebox-url` | `https://app.slatebox.com` | Your Slatebox address, for a self-hosted install. |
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

On `pull_request`, GitHub gives a pull request from a fork a read-only token, so the action cannot comment. It still writes the diagram to the job summary.

To comment on fork pull requests too, run it on `pull_request_target`. That is safe here: the action reads files through the API and never checks out or runs the pull request's code. Do not add a checkout step of the pull request's head to the same job.

## How it works

1. It downloads the base commit once, as a tarball, and keeps only the files it reads.
2. It reads the files the pull request changes at the head commit.
3. It builds a model of each side (modules, services, connections, endpoints) and compares them.
4. It draws what changed, plus the services next to each change for context, in at most 40 nodes.

The extractors are the same ones Slatebox uses for its GitHub integration. They live in the [Slatebox repository](https://github.com/Slatebox/slatebox/tree/main/web/app/imports/api/common/architecture) under the MIT License, and are copied into `src/core` here (see `src/core/SOURCE`).

## Development

```sh
npm ci
npm test
npm run build   # writes dist/index.mjs, which the action runs; commit it
```

`scripts/sync-core.sh <slatebox checkout>` refreshes `src/core` from Slatebox.

## License

MIT. See [LICENSE](LICENSE).
