# Specs: what the code does now

The Python a-bos's tests are the spec for every module ported from it (see the
[README](../README.md)). This directory holds the spec for what has **no Python original**: one
page per area, current state only, rewritten in place by the PR that changes the behaviour. Each
statement ends with the tests that prove it, as
`file::describe::test` (jan-ru/control-tower ADR-0016), or is marked `` `untested` ``. The convention is finance-tools'
[ADR-131](https://github.com/jan-ru/finance-tools/blob/main/docs/adr/workspace/0131-a-spec-describes-what-the-code-does-now.md).
jan-ru/control-tower's released checker enforces it in CI (its ADR-0038): a statement with neither
fails, and so does a citation whose test was renamed, moved to another `describe` or deleted. The
count of `untested` statements is held to `untested` in `features.toml` (0 when absent). Locally:
`python3 ../control-tower/scripts/features.py --root .`

| Area | Code |
|---|---|
| [The HTTP API, `abos serve` and the Worker](api.md) | `src/Api.ts`, `src/Handlers.ts`, `src/Server.ts`, `worker/` |
| [metrics.json, for control-tower](metrics.md) | `scripts/metrics.ts`, `.github/workflows/metrics.yml` |
