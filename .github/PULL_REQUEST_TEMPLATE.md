<!--
Thanks for contributing! A few things that help this land quickly (CONTRIBUTING.md has more):
- The title is a Conventional Commit: fix(review-check): ..., feat: ..., docs: ...
- Rebase on main rather than merging main in.
- Extractor changes (src/core) belong in Slatebox/slatebox, not here.
- Security fixes go through a private advisory first (SECURITY.md), not a public pull request.
- A maintainer takes a first look, usually within a week. CI on a first pull request runs once a
  maintainer approves it.
-->

## What and why

<!-- What changes, for whom, and why. Link the issue: "Fixes #123". -->

## How it was tested

<!-- The tests you ran, and what you checked by hand. A screenshot of the comment for anything people see. -->

## Checklist

- [ ] The title follows Conventional Commits (`type(scope): summary`); a breaking change says so with `!`.
- [ ] Every commit is signed off (`git commit -s`) under the [Developer Certificate of Origin](https://developercertificate.org).
- [ ] `npm test` passes; new behavior has a test.
- [ ] `npm run build` was run and the rebuilt `dist/` is committed.
- [ ] `src/core` is unchanged (extractor changes go to Slatebox/slatebox).
- [ ] The README and the `[Unreleased]` notes in CHANGELOG.md are updated if people will notice the change.
- [ ] No keys, tokens or personal data are included.
