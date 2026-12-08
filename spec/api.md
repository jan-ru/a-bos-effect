# The HTTP API, `abos serve` and the Worker: what they do now

`AbosApi` (`src/Api.ts`) is two read-only endpoints. Its handlers (`src/Handlers.ts`) run on Node as
`abos serve` (`src/Server.ts`) and on Cloudflare as the Worker (`worker/`). None of it has a Python
original, so this page, not a-bos's tests, is its spec ([README](README.md)). Present tense,
rewritten in place when the behaviour changes.

## `GET /api/status?as_of=`

- The answer is the controls snapshot, with `ok: true` when every KCI is met and its evidence holds.
  `test/Server.test.ts > GET /api/status > answers a yes with ok, the KCI met`
- A "no" is still `200`: `ok: false`, with the snapshot's data kept.
  `test/Server.test.ts > GET /api/status > answers a no with ok false and keeps its data, still 200`
- The data is what `abos controls status --format json` gives for the same day, and `ok` is true
  exactly when that command exits 0.
  `test/Server.test.ts > GET /api/status > gives the data abos controls status --format json gives`

## `GET /api/risks?as_of=`

- Every risk of every entity, in register order, with its gross and net rating and the controls that
  treat it; a risk no control treats is net "as gross".
  `test/Server.test.ts > GET /api/risks > rates every risk in register order, all supported while the KCI is met`
- A net rating is `unsupported` exactly for the risks treated by the controls of a KCI breached that
  day. `test/Server.test.ts > GET /api/risks > marks the net rating unsupported for the risks a breached KCI's controls treat`

## What both endpoints share

- Without `as_of` the day is today in Amsterdam (23:30 UTC on 28 December is the 29th).
  `test/Server.test.ts > GET /api/status > is as of today in Amsterdam when no date is given`,
  `test/Server.test.ts > GET /api/risks > is as of today in Amsterdam when no date is given`
- A date that does not exist is refused with `400`.
  `test/Server.test.ts > GET /api/status > refuses a date that does not exist with 400`,
  `test/Server.test.ts > GET /api/risks > refuses a date that does not exist with 400`
- Settings or a register that cannot be read answer `503` with `{_tag: "Unavailable", message}`: the
  message only, never a path. `test/Server.test.ts > GET /api/status > answers missing settings with 503 and the message only`,
  `test/Server.test.ts > GET /api/risks > answers missing settings with 503 and the message only`
- Any other failure answers `500` with none of its text.
  `test/Server.test.ts > GET /api/status > answers an unexpected failure with 500 and none of its text`

## `abos serve`

- It listens on `127.0.0.1` by default and serves the API until interrupted.
  `test/Server.test.ts > listens on this machine only by default`,
  `test/CliServe.test.ts > serves GET /api/status until interrupted`
- A `--host` beyond this machine is served with a `serving_beyond_this_machine` warning, logged
  before anything is opened. `test/CliServe.test.ts > warns when told to listen beyond this machine`
- A port outside 0-65535 is a usage error (exit 2); a port in use is a configuration error (exit 7)
  naming the address. `test/CliServe.test.ts > refuses a port out of range as a usage error`,
  `test/CliServe.test.ts > reports a port in use as a configuration error, exit 7`
- A request whose `Host` is not one of the loopback names (`127.0.0.1`, `localhost`, `[::1]`) or the
  configured host, each with the port it listens on, is refused with `403` and no data, the
  dashboard's page included. This is the defence against DNS rebinding; no CORS headers are sent.
  `test/Server.test.ts > the Host check (DNS rebinding) > refuses a request naming another host with 403, and sends no data`,
  `test/Server.test.ts > the Host check (DNS rebinding) > refuses another host even on the right port`,
  `test/Server.test.ts > the Host check (DNS rebinding) > answers localhost on its own port`,
  `test/Server.test.ts > the Host check (DNS rebinding) > allows the loopback names and the configured host, with the port`,
  `test/Server.test.ts > GET /api/risks > refuses another Host with 403`,
  `test/Server.test.ts > the dashboard's files > refuses the page to another Host too`
- The built dashboard is served beside the API, `/` being its `index.html`. A path that is not a
  file, such as `/risks`, also gets `index.html` and the page routes it; a missing file that is not a
  page (`/main.js`) stays `404`.
  `test/Server.test.ts > the dashboard's files > serves the page at / beside the API`,
  `test/Server.test.ts > the dashboard's files > serves the page at the dashboard's other paths, which the page routes`
- The register is reread on every request: an edit shows on the next one, and a register removed
  while serving answers `503`. `test/Server.test.ts > the register > is reread on every request, so an edit shows on the next one`

## The Worker

- Its D1 database is created by migrations whose statements are `Records.SCHEMA`, then filled from
  the made-up `seed.sql`; seeding twice changes nothing.
  `test/Worker.test.ts > the Worker's files > migrate to Records.SCHEMA`,
  `test/Worker.test.ts > the Worker's API over the made-up seed > serves the risks, and seeding twice changes nothing`
- It ships the register this port ships (`fixtures/register.toml`), as text generated by
  `pnpm worker:register`. `test/Worker.test.ts > the Worker's files > ship the register this port ships`
- Over the seed it answers as `abos serve` does: yes on 6 December 2026 (November's wage-tax return
  on time, the evidence as recorded), no on 29 January 2027 (December's returns due and unrecorded),
  and the risks. `test/Worker.test.ts > the Worker's API over the made-up seed > says yes today: November's wage-tax return on time, the evidence as recorded`,
  `test/Worker.test.ts > the Worker's API over the made-up seed > says no once December's returns fall due unrecorded`,
  `test/Worker.test.ts > the Worker's API over the made-up seed > serves the risks, and seeding twice changes nothing`
- It is deployed only by hand: the deploy workflow's only trigger is `workflow_dispatch`.
  `test/Worker.test.ts > the Worker's files > deploy only when started by hand`
- `GET /api/*` reaches the Worker, and every endpoint of the API is under `/api/`; every other path
  is the built dashboard, from where `pnpm build` writes it, with `index.html` for a page path.
  Cloudflare applies this routing, so the tests check the Worker's configuration, not a request.
  `test/Worker.test.ts > the Worker's routing > sends /api/* to the Worker and every other path to the dashboard, a page path to index.html`,
  `test/Worker.test.ts > the Worker's routing > serves the dashboard from where pnpm build writes it`,
  `test/Worker.test.ts > the Worker's routing > has every endpoint of the API under /api/, so each reaches the Worker`,
  `test/Worker.test.ts > the Worker's routing > is the routing the Worker deploys with`
- Cloudflare Access lets in only `ABOS_ALLOWED_EMAIL`, after a one-time code. Without it set, or
  with it blank, the policy allows only an address at a reserved `.example` domain, which no one
  receives mail at, so no one gets in. `worker/Access.ts` holds the policy; the Worker deploys
  with it. `test/Worker.test.ts > the Worker's Access policy > lets in only ABOS_ALLOWED_EMAIL`,
  `test/Worker.test.ts > the Worker's Access policy > lets no one in without ABOS_ALLOWED_EMAIL, rather than everyone`,
  `test/Worker.test.ts > the Worker's Access policy > lets no one in when ABOS_ALLOWED_EMAIL is blank`,
  `test/Worker.test.ts > the Worker's Access policy > is the policy the Worker deploys with`
