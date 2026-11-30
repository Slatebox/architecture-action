# Governance

Slatebox Architecture Diff is an open-source project led by its maintainers at Slatebox LLC, and
follows the [governance of Slatebox](https://github.com/Slatebox/slatebox/blob/main/GOVERNANCE.md).
This page covers what is specific to this repository.

## Maintainers

| Maintainer | Areas |
| --- | --- |
| Tim Heckel ([@TimHeckel](https://github.com/TimHeckel)) | Everything; project lead |

Maintainers review and land changes, triage issues, cut releases and enforce the
[Code of Conduct](CODE_OF_CONDUCT.md). [CODEOWNERS](.github/CODEOWNERS) lists who reviews which
paths. Contributors who make sustained, high-quality contributions may be invited to become
maintainers.

## Decisions

Decisions are made in the open, in issues and pull requests, by lazy consensus: a proposal that
draws no objection from a maintainer goes ahead. Larger changes (a new input, a change to what the
review check counts, a breaking change) start as an issue before the code. When consensus is not
reached, the project lead decides and writes down why.

## How changes land

`main` is the only long-lived branch, and the floating `v1` tag that users run is moved only by a
release. A maintainer lands accepted changes by rebasing them onto `main` and pushing (see
[How pull requests land](CONTRIBUTING.md#how-pull-requests-land)). There is no merge queue and no
required review; CI results on pull requests are read by the maintainer before landing.

The extractors in `src/core` are copied from [Slatebox/slatebox](https://github.com/Slatebox/slatebox)
and are changed there, not here.

## Releases

Releases follow [Semantic Versioning](https://semver.org). A maintainer pushes a `vX.Y.Z` tag;
the [Release workflow](.github/workflows/release.yml) checks the build, creates the GitHub Release
from [CHANGELOG.md](CHANGELOG.md) and moves the major tag (`v1`) to it.

## Security

Vulnerabilities are handled privately, as described in [SECURITY.md](SECURITY.md).
