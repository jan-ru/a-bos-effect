# a-bos-effect

A learning port of [`finance-tools/a-bos`](https://github.com/jan-ru/finance-tools/tree/main/a-bos)
to TypeScript with [Effect](https://effect.website), then [Effect UI](https://ui.effect.website) ([GitHub](https://github.com/Effect-TS/ui)) and
[Alchemy](https://alchemy.run).

**The Python a-bos stays the real one.** This repo exists to learn the stack. The Python tests
are the spec: each module here ports one Python module and its tests, and passes when it gives
the same answers.

## Roadmap

| Phase | What | Learns |
|---|---|---|
| 1. Effect core | register ✅, workdays ✅, store ✅, assessments ✅, resolutions ✅, status ✅, risks ✅, view ✅, CLI ✅ | Schema, tagged errors, services and Layers, `effect/sql` on SQLite, `effect/cli`, `@effect/vitest` |
| 2. Effect UI | API ✅ (`abos serve`, `GET /api/status`), status dashboard ✅, risks (`GET /api/risks` and the risk table) ✅, routing (`/`, `/risks`, the date in the URL) ✅ | `HttpApi`, Model/update/Commands, queries, `Route` and `Router`, Schemas shared by client and server |
| 3. Alchemy | the records behind a service ✅, the records in one SQL database ✅, then deploy to Cloudflare (Workers + D1) | infrastructure as Effects; one domain on two platforms |

Phase 3 uses **made-up data only**: client data never leaves `FT_DATA_DIR` (finance-tools ADR-088).
The PDF report (reportlab) is out of scope.

## Module map

| Here | Python original | Notes |
|---|---|---|
| `src/Workdays.ts` | `abos/workdays.py` | plain TypeScript: pure date arithmetic needs no Effect |
| `src/Errors.ts` | `abos/failures.py`, `errors.ConfigError` | `Schema.TaggedError` instead of `AppError` subclasses |
| `src/Register.ts` | `abos/register.py` | Schema decoding, `FileSystem` service, `PolicyRegister` service + Layer, `Option` for `None` |
| `src/Store.ts` | `abos/store.py` | `effect/sql` on `node:sqlite` via `@effect/sql-sqlite-node`; `connect` is a Layer providing `EvaluationStore`, a `SqlClient` under its own tag; `SqlError.reason` maps to `RecordRefused` or `StorageError`, so no `SqlError` leaves the module; rows decoded with `SqlSchema` into `DateTime.Utc` and `Option` |
| `src/Assessments.ts` | `abos/assessments.py` | a second store, `AssessmentStore`, built by the same `Store.storeLayer`; a command can hold both stores at once |
| `src/Resolutions.ts` | `abos/resolutions.py` | the third store, `ResolutionStore`; a correction replaces the note and keeps the breach and when it ended |
| `src/Status.ts` | `abos/status.py` | runs, states and verdicts are plain functions over plain data, as in Python; only gathering a report is an Effect, reading through `Records` |
| `src/Records.ts` | (none) | what a report reads about an entity (its three stores, and whether its evidence holds) as a service; `files` reads them under `FT_DATA_DIR`, for the CLI and `abos serve`, and `sql` reads every entity's from one SQL database (`Records.SCHEMA`: the three stores' tables and an `evidence` table of hashes), for D1 on a Worker |
| `src/Risks.ts` | `abos/risks.py` | plain functions over the loaded register, which now also decodes risks, risk assessments and scales; Python reads them from the parsed TOML |
| `src/View.ts` | `abos/view.py` | the report as text, and as JSON data keeping Python's snake_case keys, with `Option` as `null` |
| `src/StatusData.ts` | (none) | the snapshot's JSON and the risks' as `Schema`s: `View.asData` and `View.risksData` return them, the API sends them, the dashboard decodes them |
| `src/Settings.ts` | `app_config` | `FT_DATA_DIR`, the register and today's date, shared by the CLI and the server |
| `src/Api.ts`, `src/Server.ts` | (none) | an `HttpApi` with two read-only endpoints, `GET /api/status?as_of=` and `GET /api/risks?as_of=` (each risk's gross and net rating, and whether that day's KCIs support the net rating; Python shows these only in its PDF), and its Node server. A "no" is `200` with `ok: false`; settings that cannot be read are `503` with the message only |
| `web/` | (none) | the dashboard, built with `effect/ui`: `App.ts` holds the route (`routes.ts`: `/` and `/risks`, the date as `?as_of=`), with the navigation and the date in its header; `StatusPage.ts` and `RisksPage.ts` each read their endpoint through a query and `HttpApiClient`, so the browser decodes with the server's Schemas. Built by Vite into `dist/web`, which `abos serve` serves at `/` and at any other page path |
| `src/Cli.ts`, `src/bin.ts` | `abos/cli.py`, `errors`, `app_config.cli_boundary` | `effect/cli` commands; `main` is the one boundary and returns the exit code (ADR-077). Settings come from the `ConfigProvider`, the time from the `Clock`, output from the `Console`, so tests provide them instead of monkeypatching. `FT_DATA_DIR` is required; `ABOS_REGISTER` defaults to the fixture register |

`fixtures/register.toml` is a copy of `a-bos/policies/register.toml` at finance-tools `ae0f65e`.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm check         # tsc --noEmit, oxlint, then vitest
pnpm lint          # oxlint, type-aware (.oxlintrc.json)
pnpm test          # tests only
pnpm audit         # known vulnerabilities in the locked dependencies
pnpm build         # compile src/ to dist/, and the dashboard to dist/web
pnpm dev:web       # the dashboard with reloading; /api goes to an abos serve on 8787

FT_DATA_DIR=/path/to/data pnpm abos controls status --format json
FT_DATA_DIR=/path/to/data pnpm abos serve      # the dashboard at http://127.0.0.1:8787/
                                               # the API at /api/status?as_of=2026-12-29
                                               # and /api/risks?as_of=2026-12-29
```

`abos serve` listens on `127.0.0.1` unless `--host` says otherwise, and warns when it does: the
snapshot is built from client data, which stays on this machine (finance-tools ADR-088). It
answers only requests whose `Host` is its own address (`127.0.0.1`, `localhost` or `[::1]`, or the
`--host` given, with its port), so a web page that points its own domain at `127.0.0.1` (DNS
rebinding) gets `403`. The API is read-only; recording stays with the CLI.

The package manager is pnpm, pinned in `package.json`'s `packageManager` field.

CI audits the dependencies (moderate and above fail the build), then runs `pnpm check`. The linter
is [oxlint](https://oxc.rs): its type-aware rules run on `oxlint-tsgolint`, which is built on the
TypeScript 7 compiler this repo uses; typescript-eslint supports TypeScript only up to 6.0.

Versions are pinned exactly (`effect` 4.2.0): Effect UI ships inside it as `effect/ui`, marked
unstable, and Alchemy v2 is in beta, so upgrades are deliberate.

## Developing the dashboard

Two terminals: the API, then the page with reloading and the Effect UI DevTools.

```bash
FT_DATA_DIR=/path/to/made-up-data pnpm abos serve   # the API on 8787
pnpm dev:web                                        # the page on http://localhost:5173/
```

Under `pnpm dev:web` only, `@effect/ui-devtools` adds an inspector overlay to the page (the
message log, the state after each message, time travel) and an MCP server at
`http://127.0.0.1:4774/mcp`, which `.mcp.json` points Claude Code at. The production build has
neither; `web/build.test.ts` checks that.

**Use made-up data while the inspector is connected.** The log holds what the page loaded, the
snapshot built from `FT_DATA_DIR`, and an agent reading it over MCP sends it off this machine,
which finance-tools ADR-088 rules out for client data. The MCP server listens on this machine
only and has no password, like Vite's dev server; it sends no messages into the app (`dispatch`
is off).

## License and security

MIT, see [LICENSE.md](LICENSE.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).
