#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs"
import {
  apparentToTrueWind,
  interpolateBoatSpeed,
  parsePolar,
  planPassage,
  POLAR_LIMITS,
  POLAR_PRESETS,
  solveCurrentTriangle,
  solveOptimalVmg,
  trueToApparentWind,
  type OutOfRangeMode,
  type PassageInput,
  type Polar,
} from "./index.js"

const usage = [
  "marine-polar-kit vmg --polar FILE|builtin:monohull-45|builtin:catamaran-45 --tws KT [--sea-state F]",
  "marine-polar-kit speed --polar FILE --tws KT --twa DEG [--out-of-range clamp|zero] [--sea-state F]",
  "marine-polar-kit wind --tws KT --twa DEG --bsp KT        (true -> apparent)",
  "marine-polar-kit wind --aws KT --awa DEG --bsp KT        (apparent -> true)",
  "marine-polar-kit current --cog DEG --stw KT --set DEG --drift KT [--leeway DEG]",
  "marine-polar-kit passage --polar FILE --plan PLAN.json",
  "",
  "All commands print JSON to stdout. Planning aid only: not for navigation.",
].join("\n")

const MAX_PLAN_BYTES = 2_000_000
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/

function readBounded(path: string, maxBytes: number): string {
  const stats = statSync(path)
  if (!stats.isFile()) throw new Error(`${path} is not a file`)
  if (stats.size > maxBytes) throw new Error(`${path} exceeds ${maxBytes} bytes`)
  return readFileSync(path, "utf8")
}

function loadPolar(source: string): Polar {
  if (source.startsWith("builtin:")) {
    const name = source.slice("builtin:".length)
    const preset = (POLAR_PRESETS as Readonly<Record<string, Polar>>)[name]
    if (!preset || !Object.hasOwn(POLAR_PRESETS, name)) throw new Error(`Unknown built-in polar "${name}"`)
    return preset
  }
  return parsePolar(readBounded(source, POLAR_LIMITS.maxInputBytes))
}

function run(command: string, args: string[]): unknown {
  const flags = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!
    const value = args[i + 1]
    if (!key.startsWith("--") || value === undefined || value === "" || flags.has(key)) throw new Error(`Invalid or duplicate flag ${key}`)
    flags.set(key, value)
  }
  const take = (key: string): string => {
    const value = flags.get(key)
    if (value === undefined) throw new Error(`Missing ${key}`)
    flags.delete(key)
    return value
  }
  const number = (key: string): number => {
    const value = take(key)
    if (!NUMBER.test(value)) throw new Error(`Invalid number for ${key}`)
    return Number(value)
  }
  const optionalNumber = (key: string): number | undefined => (flags.has(key) ? number(key) : undefined)
  const interpolation = () => {
    const options: { outOfRange?: OutOfRangeMode; seaStateFactor?: number } = {}
    const seaState = optionalNumber("--sea-state")
    if (seaState !== undefined) options.seaStateFactor = seaState
    if (flags.has("--out-of-range")) {
      const mode = take("--out-of-range")
      if (mode !== "clamp" && mode !== "zero") throw new Error("--out-of-range must be clamp or zero")
      options.outOfRange = mode
    }
    return options
  }

  let result: unknown
  switch (command) {
    case "vmg": {
      const polar = loadPolar(take("--polar"))
      result = solveOptimalVmg(polar, number("--tws"), interpolation())
      break
    }
    case "speed": {
      const polar = loadPolar(take("--polar"))
      const twsKt = number("--tws")
      const twaDeg = number("--twa")
      result = { twsKt, twaDeg, boatSpeedKt: interpolateBoatSpeed(polar, twsKt, twaDeg, interpolation()) }
      break
    }
    case "wind":
      if (flags.has("--aws")) {
        result = apparentToTrueWind({ awsKt: number("--aws"), awaDeg: number("--awa"), boatSpeedKt: number("--bsp") })
      } else {
        result = trueToApparentWind({ twsKt: number("--tws"), twaDeg: number("--twa"), boatSpeedKt: number("--bsp") })
      }
      break
    case "current": {
      const leeway = optionalNumber("--leeway")
      result = solveCurrentTriangle({
        courseOverGroundDeg: number("--cog"),
        speedThroughWaterKt: number("--stw"),
        currentSetDeg: number("--set"),
        currentDriftKt: number("--drift"),
        ...(leeway === undefined ? {} : { leewayDeg: leeway }),
      })
      break
    }
    case "passage": {
      const polar = loadPolar(take("--polar"))
      const plan = JSON.parse(readBounded(take("--plan"), MAX_PLAN_BYTES)) as Omit<PassageInput, "polar">
      if (typeof plan !== "object" || plan === null || !Array.isArray(plan.waypoints) || !Array.isArray(plan.legs)) {
        throw new Error("Plan JSON needs waypoints and legs arrays")
      }
      result = planPassage({ ...plan, polar })
      break
    }
    default:
      throw new Error(`Unknown command "${command}"`)
  }
  if (flags.size > 0) throw new Error(`Unexpected flag ${[...flags.keys()].join(", ")}`)
  return result
}

const [command, ...args] = process.argv.slice(2)
try {
  if (!command || command === "--help" || command === "-h") console.log(usage)
  else console.log(JSON.stringify(run(command, args), null, 2))
} catch (error) {
  console.error(`marine-polar-kit: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
