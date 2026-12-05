/**
 * The failures a-bos expects, as tagged errors.
 *
 * Python raises `ConfigError` and `RecordRefusedError` (subclasses of `AppError`
 * with keyword context). Here each is a `Schema.TaggedError`: the `_tag` lets a
 * caller match it with `Effect.catchTag`, and the error type shows in the
 * signature of every effect that can fail with it.
 */
import { Schema } from "effect"

/**
 * The configuration is wrong: the policy register cannot be read or does not
 * have the expected shape, or a setting such as `FT_DATA_DIR` is missing.
 * Exit 7, the CLI contract's configuration error (ADR-077 §2).
 */
export class ConfigError extends Schema.TaggedError<ConfigError>()("ConfigError", {
  message: Schema.String,
  /** The file at fault, when there is one. */
  path: Schema.optionalKey(Schema.String),
  /** What went wrong underneath (the I/O error, the TOML parse error, the schema issue), as Python's `raise ... from exc` keeps it. */
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/**
 * A request the register or the store refuses: fix the input and run again.
 * Exit 4, the CLI contract's input error (ADR-077 §2).
 */
export class RecordRefused extends Schema.TaggedError<RecordRefused>()("RecordRefused", {
  message: Schema.String,
  control: Schema.optionalKey(Schema.String),
  indicator: Schema.optionalKey(Schema.String),
  period: Schema.optionalKey(Schema.String),
  /** The number on the tax assessment the request named. */
  assessment: Schema.optionalKey(Schema.String),
  /** A directory the request named. */
  path: Schema.optionalKey(Schema.String),
  /** The evidence file the request named. */
  evidence: Schema.optionalKey(Schema.String),
  /** The evaluation row the request named, or the one it corrects. */
  id: Schema.optionalKey(Schema.Number),
  /** The control and period of the row a correction names. */
  corrects: Schema.optionalKey(Schema.String),
  /** The constraint failure underneath, when the database refused the write. */
  cause: Schema.optionalKey(Schema.Defect())
}) {}

/**
 * The store misbehaves in a way no input caused: a file that will not open, a
 * row of the wrong shape, foreign keys that will not turn on. Not a user error:
 * a bug or a broken environment. Python's `errors.StorageError`.
 */
export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  message: Schema.String,
  path: Schema.optionalKey(Schema.String),
  /** The `SqlError` or `SchemaError` underneath. */
  cause: Schema.optionalKey(Schema.Defect())
}) {}
