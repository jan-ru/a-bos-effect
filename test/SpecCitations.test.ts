/**
 * The specs in spec/ cite the tests that prove each statement, by vitest's full name
 * (`file > describe > test`). These tests keep the citations true: a test renamed, moved to
 * another describe or deleted fails the build here, instead of leaving the spec stale.
 *
 * The names are read from the test files' source, not from a vitest run: a test's name is
 * the string literal it is called with, nested in the describes whose bodies contain it. Read
 * that way, every name in test/ and web/ matches `vitest list`, `.each` templates included. The
 * one exception is this file, whose own tests hold test source in strings: do not cite it.
 */
import { describe, expect, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const SPEC = `${ROOT}spec/`

/** A call that names a group or a test: `describe(`, `it(`, `it.effect(`, `test.each(cases)(` and so on. */
const CALL = /\b(describe|it|test)((?:\.\w+)*)\(/g

/** The string literal the name is, at `at` after any spaces; vitest reports a `.each` name unexpanded. */
const NAME = /\s*(["'])((?:\\.|(?!\1).)*)\1/y

/** Where the call whose `(` opens at `open` closes, skipping strings and comments. */
const closeOf = (source: string, open: number): number => {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const c = source[i]!
    if (c === "/" && source[i + 1] === "/") {
      i = source.indexOf("\n", i)
      if (i === -1) return source.length
    } else if (c === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i) + 1
    } else if (c === "\"" || c === "'" || c === "`") {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === "\\") i++
    } else if (c === "(") {
      depth++
    } else if (c === ")" && --depth === 0) {
      return i
    }
  }
  return source.length
}

/** The same text with its comments blanked, so a call written in a comment is not read as one. */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\/|(?<![:"'`\\])\/\/[^\n]*/g, (m) => " ".repeat(m.length))

/** Every test's full name in `source`, as vitest reports it: its describes and its own, joined by ` > `. */
export const testNames = (source: string): ReadonlyArray<string> => {
  const text = withoutComments(source)
  const groups: Array<{ readonly name: string; readonly end: number }> = []
  const names: Array<string> = []
  for (const m of text.matchAll(CALL)) {
    const start = m.index
    let open = start + m[0].length - 1
    // `it.each(cases)("name", ...)`: the name is the first argument of the second call.
    if (m[2]!.endsWith(".each")) {
      open = closeOf(text, open) + 1
      if (text[open] !== "(") continue
    }
    NAME.lastIndex = open + 1
    const literal = NAME.exec(text)
    if (literal === null) continue
    while (groups.length > 0 && groups.at(-1)!.end < start) groups.pop()
    const name = literal[2]!.replace(/\\(.)/g, "$1")
    if (m[1] === "describe") {
      groups.push({ name, end: closeOf(text, open) })
    } else {
      names.push([...groups.map((g) => g.name), name].join(" > "))
    }
  }
  return names
}

/** A statement: a top-level `- ` bullet with its indented continuation lines, and the line it starts on. */
export const statements = (markdown: string): ReadonlyArray<{ readonly line: number; readonly text: string }> => {
  const found: Array<{ line: number; text: string }> = []
  let current: { line: number; text: string } | undefined
  markdown.split("\n").forEach((line, i) => {
    if (line.startsWith("- ")) {
      current = { line: i + 1, text: line }
      found.push(current)
    } else if (current !== undefined && /^\s+\S/.test(line)) {
      current.text += `\n${line}`
    } else {
      current = undefined
    }
  })
  return found
}

/** The tests a statement cites: each `file > ... > test` in backticks. */
export const citations = (statement: string): ReadonlyArray<{ readonly file: string; readonly name: string }> =>
  [...statement.matchAll(/`((?:test|web)\/[^`\s]+\.test\.ts) > ([^`]+)`/g)].map((m) => ({ file: m[1]!, name: m[2]! }))

const specs = readdirSync(SPEC).filter((f) => f.endsWith(".md") && f !== "README.md")

const namesOf = new Map<string, ReadonlySet<string> | undefined>()
const namesIn = (file: string): ReadonlySet<string> | undefined => {
  if (!namesOf.has(file)) {
    let source: string | undefined
    try {
      source = readFileSync(ROOT + file, "utf8")
    } catch {
      source = undefined
    }
    namesOf.set(file, source === undefined ? undefined : new Set(testNames(source)))
  }
  return namesOf.get(file)
}

describe("the specs' citations", () => {
  it("finds the specs and their citations", () => {
    // A check aimed at an empty directory passes forever.
    expect(specs.length).toBeGreaterThan(0)
    const cited = specs.flatMap((f) => statements(readFileSync(SPEC + f, "utf8")).flatMap((s) => citations(s.text)))
    expect(cited.length).toBeGreaterThan(0)
  })

  it.each(specs)("%s: every statement cites a test or says untested", (spec) => {
    const bare = statements(readFileSync(SPEC + spec, "utf8"))
      .filter((s) => citations(s.text).length === 0 && !s.text.includes("`untested`"))
      .map((s) => `${spec}:${s.line}`)
    expect(bare).toEqual([])
  })

  it.each(specs)("%s: every cited test exists under that name", (spec) => {
    const missing = statements(readFileSync(SPEC + spec, "utf8")).flatMap((s) =>
      citations(s.text)
        .filter((c) => !(namesIn(c.file)?.has(c.name) ?? false))
        .map((c) => `${spec}:${s.line}: ${c.file} > ${c.name}`)
    )
    expect(missing).toEqual([])
  })
})

describe("reading test names", () => {
  it("nests a test in the describes whose bodies hold it, and only those", () => {
    const source = [
      `describe("outer", () => {`,
      `  describe("inner (with parens)", () => {`,
      `    it.effect("the Worker's \\"test\\"", () => Effect.void)`,
      `  })`,
      `  it("after inner", () => { f(")") })`,
      `})`,
      `it.live("top level", () => {})`
    ].join("\n")
    expect(testNames(source)).toEqual([
      `outer > inner (with parens) > the Worker's "test"`,
      "outer > after inner",
      "top level"
    ])
  })

  it("reads an each's name, unexpanded, from its second call", () => {
    const source = `describe("d", () => {\n  it.effect.each([["a", f(1)]])("case %s", ([x]) => x)\n})`
    expect(testNames(source)).toEqual(["d > case %s"])
  })

  it("ignores a call written in a comment", () => {
    expect(testNames(`// it("commented out")\n/* describe("no") */\nit("real", () => {})`)).toEqual(["real"])
  })

  it("keeps a URL in a string, which is not a comment", () => {
    expect(testNames(`describe("a", () => { get("http://x/y"); it("b", () => {}) })`)).toEqual(["a > b"])
  })
})

describe("reading a spec", () => {
  it("joins a bullet's indented lines and ends it at any other line", () => {
    const found = statements("# Title\n\n- one\n  `test/a.test.ts > x`\n- two `untested`\n\nprose\n  indented")
    expect(found).toEqual([
      { line: 3, text: "- one\n  `test/a.test.ts > x`" },
      { line: 5, text: "- two `untested`" }
    ])
    expect(citations(found[0]!.text)).toEqual([{ file: "test/a.test.ts", name: "x" }])
    expect(citations(found[1]!.text)).toEqual([])
  })
})
