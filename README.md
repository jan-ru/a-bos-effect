# a-bos-effect

A learning port of [`finance-tools/a-bos`](https://github.com/jan-ru/finance-tools/tree/main/a-bos)
to TypeScript with [Effect](https://effect.website), then [Foldkit](https://foldkit.dev) and
[Alchemy](https://alchemy.run).

**The Python a-bos stays the real one.** This repo exists to learn the stack. The Python tests
are the spec: each module here ports one Python module and its tests, and passes when it gives
the same answers.

## Roadmap

| Phase | What | Learns |
|---|---|---|
| 1. Effect core | register ✅, workdays ✅, store ✅, assessments, resolutions, status, risks, CLI | Schema, tagged errors, services and Layers, `effect/sql` on SQLite, `effect/cli`, `@effect/vitest` |
| 2. Foldkit | a status/KCI and risk dashboard, with an Effect RPC or HttpApi backend | Model/update/Commands, Schemas shared by client and server |
| 3. Alchemy | deploy to Cloudflare (Workers + D1) | infrastructure as Effects |

Phase 3 uses **made-up data only**: client data never leaves `FT_DATA_DIR` (finance-tools ADR-088).
The PDF report (reportlab) is out of scope.

## Module map

| Here | Python original | Notes |
|---|---|---|
| `src/Workdays.ts` | `abos/workdays.py` | plain TypeScript: pure date arithmetic needs no Effect |
| `src/Errors.ts` | `abos/failures.py`, `errors.ConfigError` | `Schema.TaggedError` instead of `AppError` subclasses |
| `src/Register.ts` | `abos/register.py` | Schema decoding, `FileSystem` service, `PolicyRegister` service + Layer, `Option` for `None` |
| `src/Store.ts` | `abos/store.py` | `effect/sql` on `node:sqlite` via `@effect/sql-sqlite-node`; the store as a Layer that opens, prepares and closes the file; `SqlError` reasons mapped to `RecordRefused`/`StorageError`; `SqlSchema` decodes rows |

The store writes the same file the Python store does (same schema, rollback journal rather than WAL,
`recorded_at` in Python's `isoformat()` form), so Python's `read_rows` can read a store this port wrote.
On Node 22, `node:sqlite` prints an `ExperimentalWarning`; it is harmless.

`fixtures/register.toml` is a copy of `a-bos/policies/register.toml` at finance-tools `ae0f65e`.

## Commands

```bash
npm ci
npm run check      # tsc --noEmit, then vitest
npm test           # tests only
```

Versions are pinned exactly (`effect` 4.2.0): Foldkit is pre-1.0 and Alchemy v2 is in beta,
so upgrades are deliberate.
