# @appforge-solution/marine-polar-kit

[![CI](https://github.com/Appforge-Solution/marine-polar-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/Appforge-Solution/marine-polar-kit/actions/workflows/ci.yml)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)](tsconfig.json)
[![Node 22+ | Bun | Workers](https://img.shields.io/badge/runtime-Node%2022%2B%20%7C%20Bun%20%7C%20Workers-287a50)](package.json)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Sailing polar parsing, boat-speed interpolation, VMG optimisation, true/apparent wind, tidal set-and-drift and motor-sailing passage planning in one zero-runtime-dependency TypeScript package with a JSON CLI.

It runs on Node 22+, Bun, browsers and Cloudflare Workers. The library uses no Node APIs; only the CLI reads files.

> **Operational disclaimer.** This package is for planning, charter simulation and software analysis only. It does not replace certified marine navigation equipment, official hydrographic charts, tidal atlases, notices to mariners or the judgement of the skipper. Polar data, forecasts and current estimates are approximations; verify every passage against official sources.

- [Quickstart](#quickstart)
- [Polars](#polars)
- [VMG and laylines](#vmg-and-laylines)
- [Wind and current](#wind-and-current)
- [Passage planning](#passage-planning)
- [CLI](#cli)
- [Conventions](#conventions)

## Quickstart

```sh
npm install @appforge-solution/marine-polar-kit
```

```ts
import { CRUISING_MONOHULL_45, interpolateBoatSpeed, solveOptimalVmg } from "@appforge-solution/marine-polar-kit"

interpolateBoatSpeed(CRUISING_MONOHULL_45, 12, 60) // 7.3 kt
solveOptimalVmg(CRUISING_MONOHULL_45, 12).upwind
// { twaDeg: 42.51, boatSpeedKt: 6.25, vmgKt: 4.61 }
```

AI agents can install the bundled skill with `npx skills add Appforge-Solution/marine-polar-kit`. A compact API map for LLMs lives in [llms.txt](llms.txt).

## Polars

`parsePolar(text, { format?, name? })` auto-detects three formats.

| Format | Shape | Example |
| --- | --- | --- |
| `orc` | `.pol` matrix, semicolon, tab or whitespace. Semicolon and tab files accept decimal commas. | `twa/tws;6;8;10` then `52;5.12;6.04;6.62` |
| `expedition` | One row per TWS: `TWS TWA1 BSP1 TWA2 BSP2 ...`. Rows can use different TWA sets. | `10 40 5.6 52 6.62 90 7.18` |
| `csv` | Comma-separated TWA × TWS matrix. | `TWA\TWS,6,8` then `45,4.4,5.4` |

Lines starting with `!` or `#` are comments. Matrix headers must start with a TWA/TWS label (`twa/tws`, `TWA\TWS`, `TWA`, `tws_twa`, ...). The parser rejects non-finite numbers, empty fields, negative speeds, TWA outside `0..180`, non-increasing TWS or TWA, a `0` kt TWS column with any positive speed, adjacent TWS curves whose TWA spans do not overlap, ragged rows and oversized input (`POLAR_LIMITS`: 1 MB of UTF-8, 100 TWS curves, 361 angles; row and cell limits are enforced while scanning). Errors are `PolarParseError` with the 1-based `line` of the offending row.

```ts
import { parsePolar, interpolateBoatSpeed } from "@appforge-solution/marine-polar-kit"

const polar = parsePolar(await (await fetch("/polars/boat.pol")).text())
interpolateBoatSpeed(polar, 11, -55) // port tack, same as 55°
interpolateBoatSpeed(polar, 11, 305) // wraps to 55°
interpolateBoatSpeed(polar, 30, 90, { outOfRange: "zero" }) // 0 above the table
interpolateBoatSpeed(polar, 14, 120, { seaStateFactor: 0.9 }) // 10% rough-sea loss
```

Interpolation is bilinear on `(TWS, TWA)`. TWA folds onto `0..180`; angles already in range are used unchanged, and a wrapped angle within `1e-9°` of a table edge counts as on the edge. Between `0` kt and the lowest TWS curve, speed scales linearly to zero, so calms never borrow light-air speeds. Above the highest curve and outside a curve's TWA span, `outOfRange` chooses between holding the edge value (`clamp`, the default) and `zero`. `polarTwaRange(polar, tws)` is the exact curve's span at a curve's own TWS and the overlap of the two bracketing curves in between.

`createPolar({ twsKt, twaDeg, speedsKt })` builds a polar from a matrix, and `formatPolar(polar, "orc" | "csv")` writes one. `CRUISING_MONOHULL_45` and `CRUISING_CATAMARAN_45` are generic, synthetic demo polars. Use measured data for real decisions.

## VMG and laylines

`solveOptimalVmg(polar, twsKt)` maximises `bsp · cos(twa)` over `0..90°` and `bsp · cos(180° − twa)` over `90..180°`. It scans a 0.25° grid plus every table angle, then refines every local peak with golden-section search, so it finds optima between table rows even when another peak samples higher on the grid. It only searches angles the polar covers. Clamped values below the first beat angle cannot produce a false 0° optimum.

`evaluateLegHeading` checks a desired course against the no-go and gybe zones and compares sailing direct with two-board tacking or gybing.

```ts
import { CRUISING_MONOHULL_45, evaluateLegHeading } from "@appforge-solution/marine-polar-kit"

const leg = evaluateLegHeading({
  polar: CRUISING_MONOHULL_45,
  courseTrueDeg: 10,
  twdDeg: 0,
  twsKt: 12,
  legDistanceNm: 8,
  tackPenaltySec: 45,
})
leg.zone // "beat"
leg.recommendation // "tack"
leg.maneuver?.boards // two boards with heading, tack and share of distance (the laylines)
leg.maneuver?.vmcKt // effective speed along the course
```

The effective speed when tacking is `VMG / cos(α)`, where `α` is the course's angle off the wind. With `legDistanceNm`, the comparison uses time and adds `maneuverCount × tackPenaltySec`. With a short leg and a heavy penalty, a dead run can beat gybing.

## Wind and current

```ts
import { apparentToTrueWind, solveCurrentTriangle, computeSogCog, trueToApparentWind } from "@appforge-solution/marine-polar-kit"

trueToApparentWind({ twsKt: 14, twaDeg: 45, boatSpeedKt: 7.2 })
// { awsKt: 19.76, awaDeg: 30.07 }  (positive = starboard, negative = port)
apparentToTrueWind({ awsKt: 19.76, awaDeg: 30.07, boatSpeedKt: 7.2, headingTrueDeg: 100 })
// { twsKt: 14, twaDeg: 45, twdDeg: 145 }

solveCurrentTriangle({ courseOverGroundDeg: 90, speedThroughWaterKt: 6.5, currentSetDeg: 180, currentDriftKt: 1.8 })
// { achievable: true, courseToSteerDeg: 73.92, speedOverGroundKt: 6.25, driftCorrectionAngleDeg: -16.08, ... }

computeSogCog({ headingTrueDeg: 74, stwKt: 6.5, currentSetDeg: 180, currentDriftKt: 1.8, leewayDeg: 3 })
```

True and apparent wind round-trip to better than `1e-6`. When the resultant wind or ground velocity cancels (a dead run at wind speed, water and current exactly opposed) the speed is `0` and the angle is a canonical `0`. The set-and-drift solver satisfies `v_water + v_current = v_ground` exactly and stays exact when STW equals drift. It returns `{ achievable: false, reason: "cross-current" }` when the cross component of the current exceeds STW, and `reason: "head-current"` when the speed over ground is not above `CURRENT_RELATIVE_EPS × max(STW, drift)` (`1e-9`), so floating-point cancellation never passes for progress. `leewayDeg` (positive to starboard) shifts the course to steer. Speeds above `MAX_SPEED_KT` (1000 kt) are rejected so nothing overflows to `Infinity`.

## Passage planning

```ts
import { CRUISING_CATAMARAN_45, planPassage } from "@appforge-solution/marine-polar-kit"

const plan = planPassage({
  polar: CRUISING_CATAMARAN_45,
  departureTime: "2026-07-01T06:00:00Z",
  tackPenaltySec: 60,
  waypoints: [
    { lat: 43.5, lon: 16.4, name: "Harbour A" },
    { lat: 43.3, lon: 16.45, name: "Island B" },
    { lat: 43.17, lon: 16.44, name: "Bay C" },
  ],
  legs: [
    { twdDeg: 315, twsKt: 14, seaStateFactor: 0.95 },
    { twdDeg: 315, twsKt: 2.5, currentSetDeg: 90, currentDriftKt: 0.5 },
  ],
  engine: { cruiseSpeedKt: 6.5, fuelBurnLph: 4.5, motorThresholdBoatSpeedKt: 4, tankCapacityLiters: 200, reserveFraction: 0.2 },
})

plan.legs.map((leg) => leg.mode) // ["sail", "motor"]
plan.totalFuelLiters
plan.fuelReserveExceeded
plan.arrivalTime // ISO 8601
```

For each leg the planner computes great-circle distance and initial true bearing. It then compares three current-corrected ways to sail it and keeps the fastest, including the tack penalty:

- `sail`: one heading whose polar speed plus the current tracks exactly along the course. Headings within ±90° of the course are bracketed on a fine grid (including the no-go boundary) and each sign change of the cross-track ground velocity is bisected. A root is accepted only when its cross-track residual and its speed against the polar at the reported heading both verify, and its speed over ground is positive.
- `tack` / `gybe`: two boards at the optimal upwind or downwind VMG angle. The time split comes from each board's ground velocity (water track plus current), so the averaged ground track has zero cross-track component. Each board reports `distanceFraction` (share of time, and of distance through the water), `courseOverGroundDeg`, `speedOverGroundKt` and `durationHours`. Following the boards for those durations reaches the next waypoint.
- `motor`: when the sailing speed along the course falls below `motorThresholdBoatSpeedKt`, or no sailing option works.

It returns duration, ETA, fuel burned and fuel remaining. Legs that cannot be completed are marked `feasible: false` with a `note`, and the totals become `null`. A leg that would take more than 1,000,000 h over the ground counts as not achievable. `fuelReserveExceeded` flags fuel falling below `reserveFraction × tankCapacityLiters`. `fuelExhausted` flags a negative balance and makes the plan, and the leg that ran dry, `feasible: false`. `geometricallyFeasible` (plan and leg) ignores fuel. An ETA beyond the JavaScript `Date` range is `null` with a warning, and a `departureTime` outside that range is rejected. Engine inputs are bounded (`cruiseSpeedKt` ≤ 100 kt, `fuelBurnLph` ≤ 100,000 L/h, fuel ≤ 1e9 L, `tackPenaltySec` ≤ 86,400 s), so outputs are always finite.

Each leg is sailed on its initial great-circle bearing in constant conditions, and one manoeuvre is counted per tacking or gybing leg. Split long legs or ocean crossings into shorter legs with their own forecasts.

## CLI

Every command prints JSON to stdout. Errors go to stderr with exit code 1. `--polar` takes a file path or `builtin:monohull-45` / `builtin:catamaran-45`.

```sh
npx marine-polar-kit vmg --polar boat.pol --tws 14
npx marine-polar-kit speed --polar boat.pol --tws 12 --twa 60 [--out-of-range zero] [--sea-state 0.9]
npx marine-polar-kit wind --tws 14 --twa 45 --bsp 7.2          # true -> apparent
npx marine-polar-kit wind --aws 19.76 --awa 30.07 --bsp 7.2    # apparent -> true
npx marine-polar-kit current --cog 090 --stw 6.5 --set 180 --drift 1.8 [--leeway 3]
npx marine-polar-kit passage --polar builtin:catamaran-45 --plan plan.json
```

`plan.json` takes the same fields as `planPassage`, except `polar`.

## Conventions

| Quantity | Convention |
| --- | --- |
| Bearings, COG, heading | Degrees true, `0..360` |
| TWD | Direction the wind blows **from** |
| Current set | Direction the current flows **towards** (nautical convention) |
| TWA / AWA | Signed `(-180, 180]`, positive = starboard, negative = port |
| Leeway | Positive when the boat slides to starboard of its heading |
| Speeds, distance | Knots, nautical miles (Earth radius 6371.0088 km) |

## Companion packages

Other open-source maritime and yachting packages from AppForge:

- [yacht-apa-ledger](https://github.com/Appforge-Solution/yacht-apa-ledger): deterministic Advance Provisioning Allowance (APA) accounting and settlement for crewed charters.

Need this built into a production system? See AppForge's [yacht charter management software](https://appforge.hu/en/yacht-charter-management-software/).

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
```

Tests check the parsers against fixtures and the VMG solver against a 0.001° brute-force scan and a closed-form optimum. Wind and current are checked with randomised round-trips and vector identities. The passage tests cover fuel and reserve scenarios, and the CLI tests run the built binary.

See [llms.txt](llms.txt), the [security policy](SECURITY.md), the [changelog](CHANGELOG.md) and the [MIT license](LICENSE). Install the Agent Skill with `npx skills add Appforge-Solution/marine-polar-kit`.

Maintained by [AppForge Solution Kft.](https://appforge.hu) — custom enterprise ERP, maritime/yachting software, and production AI engineering in Budapest & the EU.
