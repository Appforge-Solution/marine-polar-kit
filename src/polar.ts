import { assertFinite, normalizeTwa } from "./angles.js"

/** One true-wind-speed curve of a polar diagram. TWA values are strictly increasing within `[0, 180]`. */
export interface PolarCurve {
  readonly twsKt: number
  readonly twaDeg: readonly number[]
  readonly boatSpeedKt: readonly number[]
}

/** A validated polar diagram: curves sorted by strictly increasing true wind speed. */
export interface Polar {
  readonly name?: string
  readonly format?: PolarFormat
  readonly curves: readonly PolarCurve[]
}

/** Text formats understood by {@link parsePolar}. */
export type PolarFormat = "orc" | "expedition" | "csv"

/** Matrix input for {@link createPolar}: `speedsKt[twaIndex][twsIndex]`. */
export interface PolarTable {
  readonly name?: string
  readonly twsKt: readonly number[]
  readonly twaDeg: readonly number[]
  readonly speedsKt: readonly (readonly number[])[]
}

export interface ParsePolarOptions {
  /** Force a format instead of auto-detecting it. */
  readonly format?: PolarFormat
  /** Optional display name stored on the polar. */
  readonly name?: string
}

/** Behaviour outside the table: hold the nearest edge value, or return zero. */
export type OutOfRangeMode = "clamp" | "zero"

export interface InterpolateOptions {
  /** Default `clamp`. Applies to TWA outside a curve and TWS above the highest curve. */
  readonly outOfRange?: OutOfRangeMode
  /** Multiplier in `[0, 1]` for sea-state degradation, for example `0.9` in a rough swell. Default `1`. */
  readonly seaStateFactor?: number
}

/** Size and value limits enforced by the parser and {@link createPolar}. */
export const POLAR_LIMITS = Object.freeze({
  /** Maximum polar text size in UTF-8 bytes (1 MB). */
  maxInputBytes: 1_000_000,
  /** @deprecated Alias of `maxInputBytes`; the limit is measured in UTF-8 bytes. */
  maxInputChars: 1_000_000,
  maxCurves: 100,
  maxAnglesPerCurve: 361,
  maxTwsKt: 150,
  maxBoatSpeedKt: 100,
})

/** Tolerance in degrees for treating a TWA as sitting exactly on a curve's first or last table angle. */
export const TWA_EDGE_EPS_DEG = 1e-9

/** Raised for malformed polar text. `line` is 1-based and refers to the original input. */
export class PolarParseError extends Error {
  readonly line: number | null

  constructor(message: string, line: number | null = null) {
    super(line === null ? message : `Line ${line}: ${message}`)
    this.name = "PolarParseError"
    this.line = line
  }
}

interface SourceLine {
  readonly text: string
  readonly line: number
}

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
/**
 * Accepted matrix header labels: `TWA`, `TWS`, `TWA/TWS`, `TWA\\TWS`, `twa_tws`, `TWS|TWA`, ... Two-part labels
 * must name both axes once: `TWA/TWA` and `TWS/TWS` are rejected.
 */
const HEADER_LABEL_PATTERN = /^(?:twa(?:\s*[\\/|_-]\s*tws)?|tws(?:\s*[\\/|_-]\s*twa)?)$/i
/** Largest number of data rows any supported layout can hold (matrix: header + one row per TWA). */
const MAX_DATA_LINES = Math.max(POLAR_LIMITS.maxAnglesPerCurve + 1, POLAR_LIMITS.maxCurves)

function parseNumber(raw: string, line: number, what: string, decimalComma: boolean): number {
  const token = decimalComma ? raw.trim().replace(",", ".") : raw.trim()
  if (!NUMBER_PATTERN.test(token)) throw new PolarParseError(`invalid ${what} "${raw.trim()}"`, line)
  const value = Number(token)
  if (!Number.isFinite(value)) throw new PolarParseError(`${what} is not finite`, line)
  return value
}

/** UTF-8 byte length without allocating an encoded copy. Stops counting once `limit` is exceeded. */
function utf8ByteLength(text: string, limit: number): number {
  let bytes = 0
  for (let i = 0; i < text.length && bytes <= limit; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

/**
 * Splits the input into trimmed, non-comment lines with their 1-based numbers. Scans line by line and
 * stops as soon as the data-row limit is exceeded, so oversized input never becomes a huge array.
 */
function sourceLines(text: string): SourceLine[] {
  if (typeof text !== "string") throw new PolarParseError("polar input must be a string")
  if (text.length > POLAR_LIMITS.maxInputBytes || utf8ByteLength(text, POLAR_LIMITS.maxInputBytes) > POLAR_LIMITS.maxInputBytes) {
    throw new PolarParseError(`polar input exceeds ${POLAR_LIMITS.maxInputBytes} bytes`)
  }
  const out: SourceLine[] = []
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  let lineNumber = 1
  while (start <= text.length) {
    let end = start
    while (end < text.length && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) end++
    const trimmed = text.slice(start, end).trim()
    if (trimmed !== "" && !trimmed.startsWith("!") && !trimmed.startsWith("#")) {
      if (out.length >= MAX_DATA_LINES) throw new PolarParseError(`polar input has too many rows (more than ${MAX_DATA_LINES})`, lineNumber)
      out.push({ text: trimmed, line: lineNumber })
    }
    if (end >= text.length) break
    end += text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1
    start = end
    lineNumber++
  }
  if (out.length === 0) throw new PolarParseError("polar input contains no data")
  return out
}

/**
 * Splits `text` on `delimiter`, trimming cells. Throws once more than `maxCells` cells would be
 * produced (trailing empty cells excluded), before materialising an oversized array.
 */
function splitBounded(
  text: string,
  delimiter: string | RegExp,
  maxCells: number,
  line: number,
  tooMany?: string,
  keepTrailingEmpty = false,
): string[] {
  const cells: string[] = []
  let pendingEmpty = 0
  const push = (cell: string) => {
    const trimmed = cell.trim()
    if (trimmed === "") {
      pendingEmpty++
      return
    }
    if (cells.length + pendingEmpty + 1 > maxCells) throw new PolarParseError(tooMany ?? `row has more than ${maxCells} cells`, line)
    for (; pendingEmpty > 0; pendingEmpty--) cells.push("")
    cells.push(trimmed)
  }
  if (typeof delimiter === "string") {
    let start = 0
    for (let index = text.indexOf(delimiter); index !== -1; index = text.indexOf(delimiter, start)) {
      push(text.slice(start, index))
      start = index + delimiter.length
    }
    push(text.slice(start))
  } else {
    const pattern = new RegExp(delimiter.source, "g")
    let start = 0
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      if (match[0] === "") {
        pattern.lastIndex++
        continue
      }
      push(text.slice(start, match.index))
      start = match.index + match[0].length
    }
    push(text.slice(start))
  }
  // Leading empties are real (missing) cells. Trailing ones come from a trailing delimiter and are dropped,
  // unless the caller asked to keep them (it has already stripped the single permitted trailing delimiter).
  if (keepTrailingEmpty && pendingEmpty > 0) {
    if (cells.length + pendingEmpty > maxCells) throw new PolarParseError(tooMany ?? `row has more than ${maxCells} cells`, line)
    for (; pendingEmpty > 0; pendingEmpty--) cells.push("")
  }
  return cells
}

function startsWithNumber(text: string): boolean {
  return /^[+-]?(?:\d|\.\d)/.test(text)
}

function detectFormat(lines: readonly SourceLine[]): PolarFormat {
  const first = lines[0]!.text
  if (startsWithNumber(first)) return "expedition"
  const firstCell = first.split(/[;\t,\s]/, 1)[0] ?? ""
  if (!/^[a-z]/i.test(firstCell)) throw new PolarParseError(`unrecognised polar header "${firstCell}"`, lines[0]!.line)
  if (!first.includes(";") && !first.includes("\t") && first.includes(",")) return "csv"
  return "orc"
}

/** Validates one TWS value parsed from a header or an Expedition row. */
function checkTws(tws: number, previous: number, line: number): void {
  if (tws < 0 || tws > POLAR_LIMITS.maxTwsKt) throw new PolarParseError(`TWS ${tws} kt is outside 0..${POLAR_LIMITS.maxTwsKt}`, line)
  if (tws <= previous) throw new PolarParseError(`TWS values must strictly increase (${previous} then ${tws})`, line)
}

/** Validates one TWA/boat-speed table cell pair. */
function checkPoint(twa: number, previousTwa: number, speed: number, tws: number, line: number): void {
  if (twa < 0 || twa > 180) throw new PolarParseError(`TWA ${twa}° is outside 0..180`, line)
  if (twa <= previousTwa) throw new PolarParseError(`TWA values must strictly increase (${previousTwa}° then ${twa}°)`, line)
  if (speed < 0) throw new PolarParseError(`boat speed ${speed} kt is negative`, line)
  if (speed > POLAR_LIMITS.maxBoatSpeedKt) throw new PolarParseError(`boat speed ${speed} kt exceeds ${POLAR_LIMITS.maxBoatSpeedKt}`, line)
  if (tws === 0 && speed > 0) throw new PolarParseError(`boat speed ${speed} kt at 0 kt TWS is impossible; a 0 kt column must be all zeros`, line)
}

function parseMatrix(lines: readonly SourceLine[], format: "orc" | "csv"): PolarTable {
  const header = lines[0]!
  let delimiter: string | RegExp
  if (format === "csv") delimiter = ","
  else if (header.text.includes(";")) delimiter = ";"
  else if (header.text.includes("\t")) delimiter = "\t"
  else delimiter = /\s+/
  const decimalComma = delimiter === ";" || delimiter === "\t"
  const headerCells = splitBounded(header.text, delimiter, POLAR_LIMITS.maxCurves + 1, header.line, `more than ${POLAR_LIMITS.maxCurves} TWS columns`)
  if (!HEADER_LABEL_PATTERN.test(headerCells[0] ?? "")) {
    throw new PolarParseError(`header must start with a TWA/TWS label such as "twa/tws", found "${headerCells[0] ?? ""}"`, header.line)
  }
  if (headerCells.length < 2) throw new PolarParseError("header must list at least one TWS column", header.line)
  const twsKt: number[] = []
  for (const cell of headerCells.slice(1)) {
    if (cell === "") throw new PolarParseError("header has an empty TWS cell", header.line)
    const tws = parseNumber(cell, header.line, "TWS", decimalComma)
    checkTws(tws, twsKt[twsKt.length - 1] ?? -Infinity, header.line)
    twsKt.push(tws)
  }
  const twaDeg: number[] = []
  const speedsKt: number[][] = []
  for (const row of lines.slice(1)) {
    if (twaDeg.length >= POLAR_LIMITS.maxAnglesPerCurve) {
      throw new PolarParseError(`more than ${POLAR_LIMITS.maxAnglesPerCurve} TWA rows`, row.line)
    }
    const cells = splitBounded(row.text, delimiter, twsKt.length + 1, row.line)
    if (cells.length !== twsKt.length + 1) {
      throw new PolarParseError(`expected ${twsKt.length + 1} cells, found ${cells.length}`, row.line)
    }
    const twa = parseNumber(cells[0]!, row.line, "TWA", decimalComma)
    const speeds = cells.slice(1).map((cell) => parseNumber(cell, row.line, "boat speed", decimalComma))
    speeds.forEach((speed, column) => checkPoint(twa, twaDeg[twaDeg.length - 1] ?? -Infinity, speed, twsKt[column]!, row.line))
    twaDeg.push(twa)
    speedsKt.push(speeds)
  }
  if (twaDeg.length === 0) throw new PolarParseError("polar table has no TWA rows", header.line)
  return { twsKt, twaDeg, speedsKt }
}

function expeditionDelimiter(text: string): { pattern: RegExp; trailing: RegExp | null } {
  if (text.includes(";")) return { pattern: /\s*;\s*/, trailing: /\s*;$/ }
  if (text.includes(",")) return { pattern: /\s*,\s*/, trailing: /\s*,$/ }
  return { pattern: /\s+/, trailing: null }
}

function parseExpedition(lines: readonly SourceLine[]): PolarCurve[] {
  if (lines.length > POLAR_LIMITS.maxCurves) {
    throw new PolarParseError(`more than ${POLAR_LIMITS.maxCurves} TWS rows`, lines[POLAR_LIMITS.maxCurves]!.line)
  }
  let previousTws = -Infinity
  let previousCurve: PolarCurve | null = null
  let previousLine = 0
  return lines.map(({ text, line }) => {
    // Exactly one trailing delimiter is tolerated (spreadsheet exports); any further one is an empty field.
    const { pattern, trailing } = expeditionDelimiter(text)
    const body = trailing ? text.replace(trailing, "") : text
    const cells = splitBounded(body, pattern, 1 + 2 * POLAR_LIMITS.maxAnglesPerCurve, line, undefined, true)
    const empty = cells.indexOf("")
    if (empty !== -1) throw new PolarParseError(`empty field at position ${empty + 1}`, line)
    if (cells.length < 3 || cells.length % 2 === 0) {
      throw new PolarParseError("expected TWS followed by TWA/boat-speed pairs", line)
    }
    const twsKt = parseNumber(cells[0]!, line, "TWS", false)
    checkTws(twsKt, previousTws, line)
    const twaDeg: number[] = []
    const boatSpeedKt: number[] = []
    for (let i = 1; i < cells.length; i += 2) {
      const twa = parseNumber(cells[i]!, line, "TWA", false)
      const speed = parseNumber(cells[i + 1]!, line, "boat speed", false)
      checkPoint(twa, twaDeg[twaDeg.length - 1] ?? -Infinity, speed, twsKt, line)
      twaDeg.push(twa)
      boatSpeedKt.push(speed)
    }
    const curve = { twsKt, twaDeg, boatSpeedKt }
    if (previousCurve) {
      const overlap = curveOverlapError(previousCurve, curve)
      if (overlap) throw new PolarParseError(`${overlap} (rows ${previousLine} and ${line})`, line)
    }
    previousTws = twsKt
    previousCurve = curve
    previousLine = line
    return curve
  })
}

function validateCurve(curve: PolarCurve): void {
  assertFinite(curve.twsKt, "TWS")
  if (curve.twsKt < 0 || curve.twsKt > POLAR_LIMITS.maxTwsKt) {
    throw new RangeError(`TWS ${curve.twsKt} kt is outside 0..${POLAR_LIMITS.maxTwsKt}`)
  }
  if (curve.twaDeg.length === 0) throw new RangeError(`TWS ${curve.twsKt} kt has no TWA values`)
  if (curve.twaDeg.length !== curve.boatSpeedKt.length) throw new RangeError("TWA and boat speed counts differ")
  if (curve.twaDeg.length > POLAR_LIMITS.maxAnglesPerCurve) {
    throw new RangeError(`more than ${POLAR_LIMITS.maxAnglesPerCurve} TWA values`)
  }
  let previous = -Infinity
  for (let i = 0; i < curve.twaDeg.length; i++) {
    const twa = assertFinite(curve.twaDeg[i]!, "TWA")
    const speed = assertFinite(curve.boatSpeedKt[i]!, "boat speed")
    if (twa < 0 || twa > 180) throw new RangeError(`TWA ${twa}° is outside 0..180`)
    if (twa <= previous) throw new RangeError(`TWA values must strictly increase (${previous}° then ${twa}°)`)
    if (speed < 0) throw new RangeError(`boat speed ${speed} kt is negative`)
    if (speed > POLAR_LIMITS.maxBoatSpeedKt) throw new RangeError(`boat speed ${speed} kt exceeds ${POLAR_LIMITS.maxBoatSpeedKt}`)
    if (curve.twsKt === 0 && speed > 0) {
      throw new RangeError(`boat speed ${speed} kt at 0 kt TWS is impossible; a 0 kt curve must be all zeros`)
    }
    previous = twa
  }
}

/** Adjacent TWS curves must share at least one TWA, or interpolation between them has no common domain. */
function curveOverlapError(lower: PolarCurve, upper: PolarCurve): string | null {
  const min = Math.max(lower.twaDeg[0]!, upper.twaDeg[0]!)
  const max = Math.min(lower.twaDeg[lower.twaDeg.length - 1]!, upper.twaDeg[upper.twaDeg.length - 1]!)
  return min > max ? `TWS ${lower.twsKt} kt and ${upper.twsKt} kt curves share no TWA range` : null
}

function finalizePolar(curves: readonly PolarCurve[], name: string | undefined, format: PolarFormat | undefined): Polar {
  if (curves.length === 0) throw new RangeError("polar must contain at least one TWS curve")
  if (curves.length > POLAR_LIMITS.maxCurves) throw new RangeError(`more than ${POLAR_LIMITS.maxCurves} TWS curves`)
  let previous = -Infinity
  let previousCurve: PolarCurve | null = null
  const frozen = curves.map((curve) => {
    validateCurve(curve)
    if (curve.twsKt <= previous) throw new RangeError(`TWS values must strictly increase (${previous} then ${curve.twsKt})`)
    if (previousCurve) {
      const overlap = curveOverlapError(previousCurve, curve)
      if (overlap) throw new RangeError(overlap)
    }
    previous = curve.twsKt
    previousCurve = curve
    return Object.freeze({
      twsKt: curve.twsKt,
      twaDeg: Object.freeze([...curve.twaDeg]),
      boatSpeedKt: Object.freeze([...curve.boatSpeedKt]),
    })
  })
  const polar: { name?: string; format?: PolarFormat; curves: readonly PolarCurve[] } = { curves: Object.freeze(frozen) }
  if (name !== undefined) polar.name = name
  if (format !== undefined) polar.format = format
  return Object.freeze(polar)
}

/** Builds a validated polar from a TWA × TWS matrix (`speedsKt[twaIndex][twsIndex]`). */
export function createPolar(table: PolarTable): Polar {
  if (table.speedsKt.length !== table.twaDeg.length) throw new RangeError("speedsKt needs one row per TWA value")
  const curves = table.twsKt.map((twsKt, column) => ({
    twsKt,
    twaDeg: table.twaDeg,
    boatSpeedKt: table.speedsKt.map((row, rowIndex) => {
      if (row.length !== table.twsKt.length) throw new RangeError(`speedsKt row ${rowIndex} needs ${table.twsKt.length} values`)
      return row[column]!
    }),
  }))
  return finalizePolar(curves, table.name, undefined)
}

/** Builds a validated polar from per-TWS curves, as produced by Expedition-style data. */
export function createPolarFromCurves(curves: readonly PolarCurve[], name?: string): Polar {
  return finalizePolar(curves, name, undefined)
}

/**
 * Parses an ORC/standard `.pol` matrix (semicolon, tab or whitespace), an Expedition
 * `TWS TWA BSP TWA BSP ...` file or a comma-separated TWA × TWS table.
 * Lines starting with `!` or `#` are comments. Semicolon and tab matrices accept decimal commas.
 */
export function parsePolar(text: string, options: ParsePolarOptions = {}): Polar {
  const lines = sourceLines(text)
  const format = options.format ?? detectFormat(lines)
  try {
    if (format === "expedition") return finalizePolar(parseExpedition(lines), options.name, format)
    if (format !== "orc" && format !== "csv") throw new PolarParseError(`unsupported format "${String(format)}"`)
    const table = parseMatrix(lines, format)
    const curves = table.twsKt.map((twsKt, column) => ({
      twsKt,
      twaDeg: table.twaDeg,
      boatSpeedKt: table.speedsKt.map((row) => row[column]!),
    }))
    return finalizePolar(curves, options.name, format)
  } catch (error) {
    if (error instanceof PolarParseError) throw error
    throw new PolarParseError((error as Error).message)
  }
}

/** Serializes a polar as a matrix when every curve shares the same TWA values. */
export function formatPolar(polar: Polar, format: "orc" | "csv" = "orc"): string {
  const first = polar.curves[0]
  if (!first) throw new RangeError("polar has no curves")
  const sameAngles = polar.curves.every(
    (curve) => curve.twaDeg.length === first.twaDeg.length && curve.twaDeg.every((twa, i) => twa === first.twaDeg[i]),
  )
  if (!sameAngles) throw new RangeError("curves use different TWA values; matrix output needs a shared TWA grid")
  const sep = format === "csv" ? "," : ";"
  const rows = [["twa/tws", ...polar.curves.map((curve) => String(curve.twsKt))].join(sep)]
  first.twaDeg.forEach((twa, i) => {
    rows.push([String(twa), ...polar.curves.map((curve) => String(curve.boatSpeedKt[i]))].join(sep))
  })
  return rows.join("\n") + "\n"
}

/** Linear interpolation of one curve at a folded TWA, honouring the out-of-range mode. */
export function curveSpeedAt(curve: PolarCurve, twaDeg: number, mode: OutOfRangeMode = "clamp"): number {
  const angles = curve.twaDeg
  const speeds = curve.boatSpeedKt
  const last = angles.length - 1
  // A TWA within TWA_EDGE_EPS_DEG of a table edge is on the edge: wrapped inputs such as 400.4° carry ULP noise.
  if (twaDeg <= angles[0]!) return twaDeg < angles[0]! - TWA_EDGE_EPS_DEG && mode === "zero" ? 0 : speeds[0]!
  if (twaDeg >= angles[last]!) return twaDeg > angles[last]! + TWA_EDGE_EPS_DEG && mode === "zero" ? 0 : speeds[last]!
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (angles[mid]! <= twaDeg) lo = mid
    else hi = mid
  }
  const a0 = angles[lo]!
  const a1 = angles[hi]!
  const t = (twaDeg - a0) / (a1 - a0)
  return speeds[lo]! + (speeds[hi]! - speeds[lo]!) * t
}

/** Curves bracketing `twsKt` and the blend weight of the upper one. Below the lowest curve, weight scales towards calm. */
export function bracketCurves(polar: Polar, twsKt: number): { lower: PolarCurve; upper: PolarCurve; weight: number } {
  const curves = polar.curves
  const first = curves[0]!
  const last = curves[curves.length - 1]!
  if (twsKt <= first.twsKt) return { lower: first, upper: first, weight: 0 }
  if (twsKt >= last.twsKt) return { lower: last, upper: last, weight: 0 }
  let lo = 0
  let hi = curves.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (curves[mid]!.twsKt <= twsKt) lo = mid
    else hi = mid
  }
  const lower = curves[lo]!
  const upper = curves[hi]!
  return { lower, upper, weight: (twsKt - lower.twsKt) / (upper.twsKt - lower.twsKt) }
}

/**
 * TWA range covered by the curves used at `twsKt`. At an exact curve TWS (zero blend weight) this is that
 * curve's own span; between two curves it is the intersection of both spans. Never inverted.
 */
export function polarTwaRange(polar: Polar, twsKt: number): { minDeg: number; maxDeg: number } {
  const { lower, upper, weight } = bracketCurves(polar, twsKt)
  const span = (curve: PolarCurve) => ({ minDeg: curve.twaDeg[0]!, maxDeg: curve.twaDeg[curve.twaDeg.length - 1]! })
  if (weight === 0 || lower === upper) return span(lower)
  const minDeg = Math.max(lower.twaDeg[0]!, upper.twaDeg[0]!)
  const maxDeg = Math.min(lower.twaDeg[lower.twaDeg.length - 1]!, upper.twaDeg[upper.twaDeg.length - 1]!)
  // Validated polars always overlap; guard hand-built objects that bypassed createPolar.
  if (minDeg > maxDeg) return span(weight < 0.5 ? lower : upper)
  return { minDeg, maxDeg }
}

function validateSeaState(value: number): number {
  assertFinite(value, "seaStateFactor")
  if (value < 0 || value > 1) throw new RangeError("seaStateFactor must be within 0..1")
  return value
}

/**
 * Bilinear boat-speed interpolation on `(twsKt, twaDeg)`.
 *
 * TWA is folded symmetrically onto `0..180` (port negatives and values beyond 180° wrap).
 * Below the lowest TWS curve the speed scales linearly towards 0 kt at 0 kt TWS (calm anchor).
 * Above the highest curve and outside a curve's TWA span, `outOfRange` decides between holding the
 * edge value (`clamp`, default) and returning `0` (`zero`).
 */
export function interpolateBoatSpeed(polar: Polar, twsKt: number, twaDeg: number, options: InterpolateOptions = {}): number {
  assertFinite(twsKt, "twsKt")
  if (twsKt < 0) throw new RangeError("twsKt must not be negative")
  const mode = options.outOfRange ?? "clamp"
  if (mode !== "clamp" && mode !== "zero") throw new RangeError(`unknown outOfRange mode "${String(mode)}"`)
  const factor = validateSeaState(options.seaStateFactor ?? 1)
  const twa = normalizeTwa(twaDeg)
  const curves = polar.curves
  const first = curves[0]
  const last = curves[curves.length - 1]
  if (!first || !last) throw new RangeError("polar has no curves")
  let speed: number
  if (twsKt < first.twsKt) {
    speed = curveSpeedAt(first, twa, mode) * (twsKt / first.twsKt)
  } else if (twsKt > last.twsKt) {
    speed = mode === "zero" ? 0 : curveSpeedAt(last, twa, mode)
  } else {
    const { lower, upper, weight } = bracketCurves(polar, twsKt)
    const low = curveSpeedAt(lower, twa, mode)
    speed = weight === 0 ? low : low + (curveSpeedAt(upper, twa, mode) - low) * weight
  }
  return speed * factor
}
