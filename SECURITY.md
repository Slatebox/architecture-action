# Security policy

## Reporting a vulnerability

Please report security problems privately. Do not open a public issue, discussion or pull request
for them.

- **Preferred:** a private report through GitHub:
  [Report a vulnerability](https://github.com/Slatebox/architecture-action/security/advisories/new).
  Only the maintainers see it, and we can work on the fix with you in a private fork.
- **Or:** the contact form at https://slatebox.com/contact, starting the message with "Security".

Say what you found, how to reproduce it, and what it lets someone do. This action runs in other
people's repositories with `pull-requests: write` (and `statuses: write` with the review check), so
we are especially interested in anything that lets someone who is not a writer on a repository
make it comment, set a status, reach a Slatebox token or run code.

## What happens next

- We aim to acknowledge a report within 3 business days and to tell you within 10 business days
  whether we can reproduce it and how we plan to fix it.
- We keep you posted while we fix it, and agree on a disclosure date with you. We ask for up to 90
  days before details are made public.
- Fixes ship as a new patch release, and the floating `v1` tag moves to it. We publish a GitHub
  security advisory, request a CVE where one applies, and credit you unless you would rather we
  didn't.

## Supported versions

| Version | Supported |
| --- | --- |
| `v1` (the floating tag) and the newest `v1.x.y` release | Yes |
| Older `v1.x.y` releases | No: move to the newest `v1.x.y`, or use `v1` |
| Anything before `v1.0.0` | No |

If you pin a full version or a commit SHA (recommended for security-sensitive workflows), watch the
repository's releases so you pick up fixes.

## Using the action safely

- Run the action on `pull_request`. A pull request from a fork then gets a read-only token and no
  secrets. [Pull requests from forks](README.md#pull-requests-from-forks) says what you lose there.
- GitHub blocks `pull_request_target` in public repositories by default, until an
  [Actions policy](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution)
  allows it. If you allow it, it is safe with this action only because the action reads files
  through the API and never checks out or runs the pull request's code. Do not add a checkout of
  the pull request's head to the same job.
- Keep `slatebox-token` in a repository secret, and leave `slate-on-forks` off unless you want
  names from fork pull requests on the token owner's Slatebox account.

## Testing rules

Only test against your own repositories, and your own Slatebox account or a Slatebox you run
yourself. Do not read or change other people's data, and do not degrade the service for others.
Research done in good faith within these rules is welcome, and we will not pursue it.
