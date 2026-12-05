# Security policy

`a-bos-effect` is a learning project: a TypeScript/Effect port of `finance-tools/a-bos`. It is not
deployed for real use, and there are no versioned releases. Fixes go to `main` only.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub instead: go to the repository's
[Security tab](https://github.com/jan-ru/a-bos-effect/security) and choose
**Report a vulnerability**
([GitHub docs](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).

Include what you found, where (file, commit or dependency), and how to reproduce it if you can.
This is a one-person spare-time project, so replies are best effort; expect an acknowledgement
within about a week.

## In scope

- Code in this repository (`src/`, `test/`, CI workflows).
- Dependencies pinned in `package.json` / `pnpm-lock.yaml`, where the problem affects how this
  repository uses them. Problems in a dependency itself belong with that project.

## Client data

This repository must **never** contain real client data. Fixtures and anything deployed (phase 3,
Alchemy) use made-up data only; real data stays in `FT_DATA_DIR` in `finance-tools` (ADR-088).

If you find anything in this repository or its history that looks like real client or personal
data, report it privately as above rather than in an issue or pull request, so it can be removed
without spreading it further.
