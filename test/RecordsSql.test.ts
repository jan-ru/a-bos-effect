/**
 * The records in one SQL database (D1, on a Worker), against the files: the
 * same records written to both give the same report. Made-up data only.
 */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Layer, Option, Path, type Scope } from "effect"
import { SqlClient } from "effect/sql"
import { fileURLToPath } from "node:url"
import * as Assessments from "../src/Assessments.js"
import * as Records from "../src/Records.js"
import * as Register from "../src/Register.js"
import * as Resolutions from "../src/Resolutions.js"
import * as Status from "../src/Status.js"
import * as Store from "../src/Store.js"

const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))
const KCI = "telco.tax-checks-on-time"
const LB_FILING = "telco.tax-filing-check.lb"
const LB_PAYMENT = "telco.tax-payment-check.lb"
const VPB_PAYMENT = "telco.tax-payment-check.vpb"
const DATABASE = "records.sqlite"

const at = (iso: string) => DateTime.makeUnsafe(iso)

const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** The three stores as one database with `Records.SCHEMA`, in `dir`, writable. */
const databaseStores = (dir: string) =>
  Layer.mergeAll(
    Store.storeLayer(Store.EvaluationStore, dir, DATABASE, Records.SCHEMA),
    Store.storeLayer(Assessments.AssessmentStore, dir, DATABASE, Records.SCHEMA),
    Store.storeLayer(Resolutions.ResolutionStore, dir, DATABASE, Records.SCHEMA)
  )

/** The three stores as the CLI writes them, in a client's `controls/`. */
const fileStores = (controls: string) =>
  Layer.mergeAll(Store.connect(controls), Assessments.connect(controls), Resolutions.connect(controls))

/** A plain writable client on the database, for what no store writes: the evidence hashes. */
const database = (dir: string) => Store.openStore(dir, DATABASE, Records.SCHEMA)

/** A passed run of `control` in `period`, recorded at `when`, with evidence `content`. */
const evaluation = (control: string, period: string, when: DateTime.Utc, content: string) => {
  const name = `evidence/${control}-${period}.png`
  return {
    name,
    content,
    append: Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      return yield* Store.append({
        entity: "TELCO",
        control,
        period,
        dueOn: DateTime.formatIsoDate(when),
        evaluatedOn: DateTime.formatIsoDate(when),
        result: "pass",
        evidencePath: name,
        evidenceSha256: yield* hashOf(fs, content),
        performedBy: "software-agent"
      }, when)
    })
  }
}

/** The SHA-256 of `content`, as `Store.sha256File` would give for a file holding it. */
const hashOf = (fs: FileSystem.FileSystem, content: string) =>
  Effect.gen(function*() {
    const file = yield* fs.makeTempFileScoped()
    yield* fs.writeFileString(file, content)
    return yield* Store.sha256File(file)
  })

const LATE = evaluation(LB_FILING, "2026-11", at("2026-12-30T09:00:00Z"), "late filing")
const ON_TIME = evaluation(LB_PAYMENT, "2026-11", at("2026-12-23T09:00:00Z"), "payment")

/**
 * The same made-up history, written to whichever stores are provided: a late
 * run and an on-time one, a VPB assessment with a corrected due date, and the
 * late run's breach resolved, then its note corrected.
 */
const history = Effect.gen(function*() {
  yield* LATE.append
  yield* ON_TIME.append
  const [first] = yield* Assessments.record({
    entity: "TELCO",
    control: VPB_PAYMENT,
    assessment: "VPB-2026-1",
    dueDates: ["2027-02-26", "2027-03-31"],
    receivedOn: "2027-01-15",
    recordedAt: at("2027-01-15T09:00:00Z")
  })
  if (first === undefined) return yield* Effect.die("no instalment recorded")
  yield* Assessments.correct({ supersedes: first, dueOn: "2027-03-05", recordedAt: at("2027-01-20T09:00:00Z") })
  const resolved = yield* Resolutions.record({
    entity: "TELCO",
    indicator: KCI,
    control: LB_FILING,
    period: "2026-11",
    resolvedBy: "managing-director",
    note: "portal down",
    recordedAt: at("2027-01-04T09:00:00Z")
  })
  yield* Resolutions.correct({ indicator: KCI, supersedes: resolved, note: "portal down all day", recordedAt: at("2027-01-06T09:00:00Z") })
})

/** A data root with TELCO's files, and a database, both holding `history`. */
const bothWritten = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const controls = path.join(root, "telco", "controls")
  yield* fs.makeDirectory(path.join(controls, "evidence"), { recursive: true })
  const dbDir = yield* fs.makeTempDirectoryScoped()

  yield* history.pipe(Effect.provide(fileStores(controls)))
  yield* history.pipe(Effect.provide(databaseStores(dbDir)))
  for (const e of [LATE, ON_TIME]) {
    yield* fs.writeFileString(path.join(controls, ...e.name.split("/")), e.content)
    yield* putEvidence(dbDir, e.name, yield* hashOf(fs, e.content))
  }
  return { root, controls, dbDir }
})

/** Record in the database that the evidence at `name` is kept with `sha256`. */
const putEvidence = (dbDir: string, name: string, sha256: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`INSERT OR REPLACE INTO evidence ${sql.insert({ entity: "TELCO", path: name, sha256 })}`
  }).pipe(Effect.provide(database(dbDir)))

/** The TELCO report as of `asOf` from `records`, without its location, which differs by kind. */
const reportFrom = <E>(records: Layer.Layer<Records.Records, E>, asOf: string) =>
  Effect.gen(function*() {
    const register = yield* Register.load(REGISTER)
    const [report] = yield* Status.report(register, asOf).pipe(Effect.provide(records))
    if (report === undefined) return yield* Effect.die("the register has no entity")
    return { report: { ...report, store: Option.isSome(report.store) }, location: report.store }
  })

/** The database's records, read through a client that returns camelCase names, as the files' reader does. */
const sqlRecords = (dbDir: string, path: Path.Path) =>
  Records.sql("D1 abos").pipe(Layer.provide(Store.openReadOnly(path.join(dbDir, DATABASE))))

describe("the records in one database", () => {
  it.effect("give the report the files give, day by day", () =>
    node(Effect.gen(function*() {
      const path = yield* Path.Path
      const { root, dbDir } = yield* bothWritten
      const fromFiles = Records.at(root).pipe(Layer.provide(NodeServices.layer))
      for (const day of ["2026-12-22", "2026-12-31", "2027-01-04", "2027-01-05", "2027-01-20", "2027-03-31"]) {
        const files = yield* reportFrom(fromFiles, day)
        const sql = yield* reportFrom(sqlRecords(dbDir, path), day)
        expect({ day, report: sql.report }).toEqual({ day, report: files.report })
      }
      // What the history shows, so the comparison is not of two empty reports.
      const { report, location } = yield* reportFrom(sqlRecords(dbDir, path), "2027-01-20")
      expect(location).toEqual(Option.some("D1 abos"))
      const kci = report.indicators.find((i) => i.id === KCI)
      const resolution = kci?.breaches.find((b) => b.control === LB_FILING)?.resolution
      expect(Option.map(resolution ?? Option.none(), (r) => r.note)).toEqual(Option.some("portal down all day"))
      expect(report.runs.find((s) => s.run.control === VPB_PAYMENT)?.run.dueBy).toBeDefined()
    })))

  it.effect("report evidence missing or changed, as the files do", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, controls, dbDir } = yield* bothWritten
      // The late run's evidence edited, the on-time run's gone: on disk, and in the database.
      yield* fs.writeFileString(path.join(controls, ...LATE.name.split("/")), "edited")
      yield* putEvidence(dbDir, LATE.name, yield* hashOf(fs, "edited"))
      yield* fs.remove(path.join(controls, ...ON_TIME.name.split("/")))
      yield* Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`DELETE FROM evidence WHERE path = ${ON_TIME.name}`
      }).pipe(Effect.provide(database(dbDir)))

      const files = yield* reportFrom(Records.at(root).pipe(Layer.provide(NodeServices.layer)), "2027-01-20")
      const sql = yield* reportFrom(sqlRecords(dbDir, path), "2027-01-20")
      expect(sql.report.evidence).toEqual([
        `row 1: evidence ${LATE.name} has changed`,
        `row 2: evidence ${ON_TIME.name} is missing`
      ])
      expect(sql.report.evidence).toEqual(files.report.evidence)
    })))

  it.effect("keep each entity's records to itself", () =>
    node(Effect.gen(function*() {
      const path = yield* Path.Path
      const { dbDir } = yield* bothWritten
      yield* Store.append({
        entity: "OTHER",
        control: "other.check",
        period: "2026-11",
        dueOn: "2026-12-01",
        evaluatedOn: "2026-12-01",
        result: "fail",
        evidencePath: "evidence/other.png",
        evidenceSha256: "0".repeat(64),
        performedBy: "software-agent"
      }, at("2026-12-01T09:00:00Z")).pipe(Effect.provide(databaseStores(dbDir)))

      yield* Effect.gen(function*() {
        const records = yield* Records.Records
        const telco = yield* records.evaluations("TELCO")
        expect(Option.map(telco, (e) => e.rows.map((r) => r.control))).toEqual(Option.some([LB_FILING, LB_PAYMENT]))
        const other = yield* records.evaluations("OTHER")
        expect(Option.map(other, (e) => e.rows.map((r) => r.control))).toEqual(Option.some(["other.check"]))
        expect(yield* records.evaluations("NOBODY")).toEqual(Option.none())
        expect(yield* records.dueDates("OTHER", "2027-12-31")).toEqual([])
        expect(yield* records.resolutions("OTHER", "2027-12-31")).toEqual([])
      }).pipe(Effect.provide(sqlRecords(dbDir, path)))
    })))

  it.effect("are append-only, every table, in one database", () =>
    node(Effect.gen(function*() {
      const { dbDir } = yield* bothWritten
      const refused = (statement: string) =>
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          return yield* sql.unsafe(statement).pipe(Effect.flip, Effect.map((e) => String(e.reason.cause)))
        }).pipe(Effect.provide(database(dbDir)))
      expect(yield* refused("UPDATE evaluation SET note = 'x'")).toContain("evaluations are append-only")
      expect(yield* refused("DELETE FROM evaluation")).toContain("evaluations are append-only")
      expect(yield* refused("UPDATE due_date SET due_on = '2027-01-01'")).toContain("assessment due dates are append-only")
      expect(yield* refused("DELETE FROM due_date")).toContain("assessment due dates are append-only")
      expect(yield* refused("UPDATE resolution SET note = 'x'")).toContain("resolutions are append-only")
      expect(yield* refused("DELETE FROM resolution")).toContain("resolutions are append-only")
    })))
})
