# Orbits, ephemeris, units and frames

The orrery layer: how body positions are computed, the units and frames involved, and how to add
bodies or belts. Read this before touching `src/sim/{orbits,data,belts,world,time,math}` or any
code that converts positions for rendering.

**Source of truth:** `src/sim/orbits/{kepler,models,frames}.ts`, `src/sim/world/ephemeris.ts`,
`src/sim/data/*.ts`, `src/sim/belts/*.ts`, `src/sim/time/*.ts`, `src/sim/constants.ts`,
`src/render/coords.ts`.

## Units and frames

| Quantity | Unit / frame                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------- |
| Position | km, **heliocentric, J2000 ecliptic** (z = ecliptic north)                                            |
| Velocity | km/s (`helioStateAt`, Lambert); per-day rates inside orbit models                                    |
| Time     | **Julian date** (`jd`, days, float64). `J2000 = 2451545.0`. UTC stands in for TDB.                   |
| Angles   | Radians in code. Data files and model inputs are degrees (`iDeg`, `OmegaDeg`), converted with `DEG`. |
| Scene    | 1 unit = 1,000,000 km (`UNITS_PER_KM`); three.js is y-up: ecliptic (x, y, z) → scene (x, z, −y)      |

Always convert through `src/render/coords.ts` (`relativeToScene`, `eclipticToScene`,
`eclipticDirToScene`). Never hand-roll the axis swap.

**Parent-equator x-axis.** The equator frame used by `orbitFrame: 'parentEquator'` is built by
`equatorialToEcliptic`: z is the IAU pole and **x is the ascending node of the parent's equator on
the J2000 ecliptic**. That is not IAU's node on the ICRF equator, which `iauNode` uses for the
prime-meridian angle `W`; the two x-axes differ by a constant rotation about the pole (≈ +20.4°
for Jupiter, −40.0° for Saturn, −24.5° for Neptune). Rotate Horizons `BODY EQUATOR` vectors into
this frame before importing elements, and keep `W0Deg` on the IAU node.

**Precision rule:** compute in float64 heliocentric km, subtract the floating origin (still
float64), then scale to float32 scene units. GPU code receives only small, origin- or
epoch-relative values (see `BeltPoints` epoch rebasing and `TrajectoryLayer` anchors in
[rendering.md](rendering.md)).

## Orbit models (`OrbitModel`)

- `jplApprox`: Standish "Keplerian Elements for Approximate Positions of the Major Planets",
  Tables 2a/2b (valid **3000 BC–3000 AD**), used throughout for the planets and Pluto.
  Table 2a supplies the secular rates per Julian century. Table 2b adds mean anomaly
  corrections for Jupiter through Pluto.
- `meanElements`: elements at an epoch with uniform mean motion and optional nodal or apsidal
  precession (deg/day). Used for moons (see [Major-moon elements](#major-moon-elements)) and for
  small bodies via `heliocentric({ aAU, … })`, which derives the period from Kepler's third law.
  `periodDays` is the sidereal period and sets the rate of mean longitude `M + ω + Ω`. Subtract
  the rates of `ω` and `Ω` when advancing mean anomaly `M` relative to periapsis. `elementsAt`
  and `elementRates` use the same anomaly rate.
- `elementsAt(model, jd)` gives osculating `KeplerElements`. `elementRates(model, jd)` gives their
  time derivatives, which `Ephemeris.helioStateAt` uses for exact analytic velocities.
- `solveKepler` is Newton–Raphson, valid for all e < 1. There are no hyperbolic orbits in the
  catalog; `navigation/kepler2.ts` handles universal-variable propagation for ship arcs.

## Ephemeris

- `new Ephemeris(catalog)` sorts bodies topologically (parents first). `update(jd)` fills every
  body's `position` (heliocentric) and `local` (relative to parent) **in place**.
  `position(id)` returns that live object, so copy it if you need it later.
- Moons with `orbitFrame: 'parentEquator'` are rotated into the ecliptic by the parent's
  equator frame, which is built from its IAU pole (`poleToEcliptic`, `equatorialToEcliptic`).
  That's why Uranus's moons orbit on their side and Triton orbits retrograde.
- **Barycentric partners:** a body with `barycentricPartner` (Earth → Moon, Pluto → Charon)
  has elements for the pair's barycenter. The ephemeris offsets it by `−μ·r_partner`, with
  `μ = GM_partner / (GM + GM_partner)`, in `update`, `positionAt` and `helioStateAt` (velocity
  too). The partner's orbit stays relative to the body's centre, and both need `gm`.
- `positionAt(id, jd, out)` evaluates at an arbitrary date **without** touching cached state.
  The economy and planner use it, never `position()`, so the economy doesn't depend on the
  render clock.
- `orientation(id, jd)` gives the pole, the reference `node` and the prime-meridian angle,
  measured from `node` towards `pole × node`. `node` is IAU's ascending node of the equator on
  the ICRF equator (`iauNode`), so `W0Deg` keeps its IAU meaning (Greenwich faces the Sun at
  noon UT). `rotation: 'synchronous'` uses the parent's pole, and its angle points the prime
  meridian at the parent (the parent direction projected onto the equator), so libration
  follows from the orbit. `Body.tsx` builds the mesh basis from these vectors: texture
  longitude 0 sits on local +X. Synchronous moons inherit the parent's pole rather than their
  own, so the Moon's sub-Earth latitude swings by its ~28° inclination to Earth's equator.

## Catalog data (`BodyDefinition`)

Add a body by appending to `PLANETS`/`SUN` (`data/planets.ts`), `MINOR_BODIES` (use
`heliocentric({...})`) or `MOONS` (use the local `moon({ el: [a, e, i, ω, Ω, M0, period] })`
helper: frame `parentEquator`, synchronous rotation by default; the major moons spread
`HORIZONS_MOON_ELEMENTS` from the generated `data/moonElements.ts`). Optional styling goes in
`src/render/appearance.ts`; the sim catalog holds physical data only. `gm` (km³/s²) is
the single source of gravity for the trip planner. Every body a settlement sits on, and its
planet, must have one; `logistics/data/data.test.ts` checks this. A body without `gm` counts as
massless.

## Belts

`BeltDefinition { id, count, seed, sample(orbits, k, rng) }` in `belts/belts.ts`.
`sample` fills particle `k` from statistical element distributions (Kirkwood gaps, Hildas,
trojans, Kuiper belt, scattered disc). `ParticleOrbits` stores structure-of-arrays elements plus
precomputed P/Q basis vectors, so a position is `P·(cos E − e) + Q·sin E`. The renderer solves
Kepler on the GPU; `propagate()` is the CPU equivalent, used in tests. Belts are presentation
only. The economy never reads them.

## Major-moon elements

The Galileans, Titan and Triton (`io`, `europa`, `ganymede`, `callisto`, `titan`, `triton`) get
their J2000 elements from JPL Horizons, regenerated by:

```sh
node scripts/generate-moon-elements.mjs
```

which writes `src/sim/data/moonElements.ts` (committed; runtime never queries Horizons). The
query is J2000 ecliptic, geometric, TDB, km–s, `VEC_CORR='NONE'`, parent-centred
(`501/502/503/504 → 500@599`, `606 → 500@699`, `801 → 500@899`). The J2000 state vector is
rotated into the parent equator frame (x-axis convention above) with the same
`equatorialToEcliptic` the runtime uses, then converted to osculating elements with
μ = GM(parent) + GM(moon).

The generator also fits secular node/apsis rates from a 30-day Horizons series over 2000–2060
(least squares on the unwrapped osculating Ω and ϖ) and keeps a rate only when the propagated
model's worst residual at J2000/2020/2040/2060 improves by ≥5%. Triton gets none: it is
near-circular (its periapsis is undefined) and retrograde, and a nodal rate makes the fit worse.
The other moons keep their mean elements from the pre-2021 JPL SSD table, so their phases remain
approximate. Sidereal periods are catalog inputs and are never replaced by the JPL table's `P`
column, which is anomalistic.

**Accuracy budget.** The `sim.test.ts` regression asserts the parent-relative Horizons vectors
with these per-moon ceilings. The measured columns are the residuals at the four test epochs and
the worst over 2000–2060 in the 30-day sample; the ceiling is set from the latter with headroom.

| Moon     | J2000 (km) | 2020 (km) | 2040 (km) | 2060 (km) | Worst 2000–2060 (km) | Test ceiling (km) |
| -------- | ---------: | --------: | --------: | --------: | -------------------: | ----------------: |
| Io       |          0 |       718 |       466 |       281 |                1,180 |             1,500 |
| Europa   |          0 |       387 |       458 |       386 |                2,606 |             3,500 |
| Ganymede |          0 |     1,924 |     2,690 |     3,413 |                4,560 |             6,000 |
| Callisto |          0 |     3,094 |     2,450 |     3,500 |                5,293 |             7,000 |
| Titan    |          0 |     1,257 |       658 |     2,541 |                3,087 |             4,500 |
| Triton   |          0 |    20,848 |    35,994 |    44,083 |               76,831 |           100,000 |

J2000 is exact by construction. Triton's ceiling is 28% of its semi-major axis and is a
documented line item: its orbit plane precesses about Neptune's pole with a 687-year nodal
period and the model has a fixed inclination. The Galileans stay within ~0.4% of their
semi-major axes.

## Known simplifications (documented, not drift)

The Sun is fixed at the origin; there are no mutual perturbations; small bodies follow
two-body motion; UTC is used in place of TDB. Moons other than barycentric partners orbit their
planet's centre, not the pair's barycenter.
The full list for users is in the README's "Accuracy notes".

The Moon model remains a secular approximation. The table gives Euclidean residuals in km
against [JPL Horizons](https://ssd-api.jpl.nasa.gov/doc/horizons.html) geometric positions
(target `301`, center `500@399`, J2000 ecliptic, TDB) for the four epochs in the regression
test. These samples do not establish a maximum error between epochs.

| Epoch (JD TDB)                | Residual (km) |
| ----------------------------- | ------------: |
| J2000 (2451545.0)             |         4,432 |
| 2020-01-01 (2458849.5)        |         3,617 |
| 2040-01-01 (2466154.5, start) |         1,349 |
| 2060-01-01 (2473459.5)        |         4,864 |
