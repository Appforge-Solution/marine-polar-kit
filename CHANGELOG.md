# Changelog

## 1.0.0

- Parse ORC/standard `.pol` matrices, Expedition rows and CSV polar tables with strict, bounded validation.
- Interpolate boat speed bilinearly with symmetric TWA folding, a calm anchor, `clamp`/`zero` out-of-range modes and a sea-state factor.
- Solve optimal upwind and downwind VMG between table rows, and compare direct, tacking and gybing courses with manoeuvre penalties.
- Convert true and apparent wind, solve set-and-drift current triangles with leeway, and compose SOG/COG.
- Plan multi-leg passages with great-circle legs, sail/tack/gybe/motor selection, fuel burn, reserve warnings and ETAs.
- Solve current-corrected direct headings with a bracketed, residual-verified root search, and split tacking/gybing boards from their ground velocities so the ground track follows the course; pick the fastest option after current correction.
- Treat fuel exhaustion as infeasible (`feasible: false`, with `geometricallyFeasible` for the fuel-free answer), keep set-and-drift exact when STW equals drift, bound inputs so outputs stay finite, and never throw on unrepresentable ETAs.
- Reject garbage matrix headers, empty Expedition fields, positive speeds at 0 kt TWS and non-overlapping adjacent curves; report line numbers for axis and speed errors; measure the 1 MB limit in UTF-8 bytes.
- Refine every local VMG peak, keep in-range angles exact, use the exact curve's TWA span at a curve's own TWS, and return a canonical 0° for cancelled wind or ground vectors.
- Ship generic 45 ft cruising monohull and catamaran demo polars, an ESM library with declarations, and a JSON CLI.
