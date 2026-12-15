# Security policy

The current 1.x release line receives security fixes. Report vulnerabilities
privately through [GitHub security advisories](https://github.com/Appforge-Solution/marine-polar-kit/security/advisories/new).
If reporting is unavailable, contact [AppForge Solution Kft.](https://appforge.hu)
and request a private reporting channel. Include the affected version, runtime,
impact and a minimal reproduction using synthetic polar files and coordinates.
Remove private route data, vessel identifiers and customer information.

## Hardening

- The package has no runtime dependencies and makes no network requests.
- `parsePolar` treats input as untrusted. It rejects text over 1 MB, more than
  100 TWS curves or 361 angles, non-finite numbers, negative or implausible
  speeds and non-monotonic axes. Errors name the offending line.
- `planPassage` limits a route to 10 000 waypoints and validates every
  coordinate, speed, fuel and time input.
- The CLI reads only the files named on the command line, checks their size
  before reading and refuses prototype keys for built-in polar names.

## Operational disclaimer

This software is for planning, charter simulation and software analysis only.
Do not use it as a substitute for certified marine navigation equipment,
official hydrographic charts, tidal atlases, notices to mariners or the
judgement of the skipper. Results depend on polar accuracy, forecast quality and
simplified physics, such as constant conditions per leg and initial
great-circle bearings. Safety-of-life reports about wrong output are welcome
through the channel above. Never rely on this library alone at sea.
