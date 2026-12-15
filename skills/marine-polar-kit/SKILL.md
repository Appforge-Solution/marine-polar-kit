---
name: marine-polar-kit
description: Parse sailing polar files (ORC .pol, Expedition, CSV), interpolate boat speed, solve upwind/downwind VMG and tack-or-gybe decisions, convert true and apparent wind, solve tidal set-and-drift triangles, and plan motor-sailing passages with fuel and ETA using the TypeScript library or JSON CLI.
---

# Marine polar kit

Install `@appforge-solution/marine-polar-kit` and import named ESM exports. Use `npx marine-polar-kit --help` for the CLI. Full documentation is in the [README](https://github.com/Appforge-Solution/marine-polar-kit/blob/main/README.md).

1. Load polars with `parsePolar(text)`. Format detection is automatic; pass `{ format }` only to override it. Surface `PolarParseError.line` to the user. When no polar is supplied, use `CRUISING_MONOHULL_45` or `CRUISING_CATAMARAN_45` and say the numbers are generic demo data.
2. Get boat speed with `interpolateBoatSpeed(polar, twsKt, twaDeg)`. Signed or wrapped TWA is fine. Use `outOfRange: "zero"` for conservative estimates outside the table and `seaStateFactor` (0..1) for rough water.
3. Use `solveOptimalVmg` for beat and run angles. For a specific course, use `evaluateLegHeading` with `legDistanceNm` and `tackPenaltySec`, so manoeuvre losses count. Report the board headings as laylines.
4. Keep conventions explicit. TWD is where the wind comes from. Current set is where the water flows to. Signed angles are positive to starboard. Bearings are degrees true.
5. For current, call `solveCurrentTriangle`. Always check `achievable` before reading `courseToSteerDeg`, and explain `cross-current` and `head-current` failures.
6. For passages, call `planPassage` with one conditions entry per leg. Highlight `feasible: false` legs, `motor` legs, `fuelReserveExceeded` and `fuelExhausted`. `feasible` is false when fuel runs out; `geometricallyFeasible` says whether wind, current and engine speed alone allow the route. On tacking and gybing legs, give each board's heading, time share and `durationHours`; they already include the current. Long legs use their initial great-circle bearing, so suggest splitting ocean crossings into shorter legs.
7. State units, assumptions and missing inputs. Results are planning estimates only. Defer to official charts, tidal data, forecasts and the skipper's judgement.
