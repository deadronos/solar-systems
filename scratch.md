# Next steps

Working notes on which open issues to tackle next (as of 2026-12-05, `v0.7.0`). Not a design doc.

## Wave 1: High-priority bugs

Start here — each is a self-contained correctness, resource-leak, or UX bug with clear regression tests.

- **#94 ShipLayer GPU leak & StrictMode disposal** (`bug`, `visuals`, `performance`): lazily initialize `ShipLayer` buffers (matching `TrajectoryLayer`) and null the ref on cleanup so resizes stop leaking GPU objects and `<StrictMode>` doesn't render disposed buffers.
- **#95 AI controller command & routing edge cases** (`bug`, `economy`): fix orphaned `BuyCargo` when `#dispatch` fails, `#sellOrRoute` dropping cargo when `bid === 0` with `demandRoom >= held`, and `#contractStep` attempting to deliver unloaded freight when holding leftover cargo.
- **#96 3-link urgent life-support chain (`food ← water ← ice`) at full employment** (`bug`, `economy`): exempt `upstream` outputs from the `idleWorkers` clamp in `investment.ts`.
- **#97 Freight contract pre-cap** (`bug`, `economy`): stop pre-capping `qty` by delivery `unitReward` before checking cheaper freight affordability in `contracts.ts`.
- **#99 Lambert solver & universal propagator numerical stability** (`bug`, `physics`): reject `NaN` from `cosh`/`sinh` overflow during bracketing, verify convergence (`Math.abs(f) < tol`), check `v2` against `MAX_SPEED_KM_S`, widen Stumpff Taylor threshold to `|z| < 1e-2`, and early-return `r0` at `dtSeconds === 0` in `propagateUniversal`.
- **#101 Worker clock snap-back & `WorkerEconomy` lifecycle** (`bug`, `code-quality`): prevent `clock.jd` snapping backward and drifting while paused on speed downshift; add `#disposed` guard, `messageerror` listener, and clean sync-fallback error handling.
- **#103 Keyboard shortcut modifier guards** (`bug`, `accessibility`, `visuals`): ignore `Ctrl`/`Cmd`/`Alt` combos in `TopBar` and `TimeControls`, add `defaultPrevented`/`textarea`/`isContentEditable` guards in `TopBar`, and handle uppercase `R`/`N`.
- **#104 `ErrorBoundary` coverage & recovery** (`bug`, `visuals`, `code-quality`): add a Retry button to `ErrorBoundary` (so `Ledgers`/`EventFeed` aren't permanently stuck) and wrap remaining HUD regions and the 3D scene.

## Wave 2: Secondary bugs, rendering & HUD polish

- **#98 Economy accounting, command validation & stats edge cases** (`bug`, `economy`, `code-quality`): reject `NaN` price limits, add `1e-9` FP tolerance to `SellCargo` reserved check, include `shipId` on rejected contract commands, stamp `entrant.foundedJd` with `eventJd`, initialize deep-market `consumptionPerDay = 1`, and clean up `StatsRecorder.#lastDeparture` / `tradeVolume365` drift.
- **#100 Trip planner edge cases** (`bug`, `physics`): fix `localTransfer` 1.05× retry duration mismatch & collinear divergence (coordinate with #64), torch midpoint jump, orbital aerobraking fee on tiers 3–5, and `PorkchopCache.cells` lower bound.
- **#102 3D rendering glitches & GLSL hazards** (`bug`, `visuals`): call `camera.updateMatrixWorld()` in `CameraRig`, avoid 1-frame black segments on `TrajectoryLayer.grow()`, fix `TradeFlowLayer` 1 s mount/filter lag, clamp `pow(0.0, y)` bases, and mitigate outer-system `OrbitPath` float32 jitter.
- **#105 HUD polling, selection state & a11y/mobile gaps** (`bug`, `accessibility`, `visuals`): sync `usePolled` immediately on dep change, pause polling when `clock.paused`, switch `TopBar` to `useClockState`, fix dead-entity Follow / `select(null)` / company-contract Follow state, add missing ARIA labels, add `viewport-fit=cover`, and expose mobile orrery `BodyPicker`.

## Wave 3: Performance, cleanup & docs

- **#106 Hot-path allocations, tooling & dead code** (`enhancement`, `performance`, `code-quality`): memoize `CompanyView.ships()`/`openContracts()`, hoist Earth texture `Color`, drop unused `ParticleOrbits` arrays (~950 KB), reuse `placeLabel` in `Body.tsx`, narrow `BodyPicker` selector, include `playwright.config.ts` & `e2e/` in `tsc -b`, and remove dead `scratchVec` / duplicate CSS blocks.
- **#107 Sync `docs/agents/` & `README.md` with `v0.7.0`** (`documentation`): update drifted sections in `economy.md`, `navigation.md`, `orbits.md`, `threading.md`, `rendering.md`, `ui.md`, `workflow.md`, `testing.md`, and `README.md`.

## Existing open issues & umbrellas

- **#59** Expose a read-only logistics view (`enhancement`, `code-quality`; part of **#56**).
- **#62** Validate satellite positions (`explore`, `physics`; part of **#60**).
- **#64** Reconcile local transfer fuel budgets with the plotted path (`explore`, `physics`; part of **#60** — overlaps with `localTransfer` in #100).
- Open umbrellas: **#56** (sim correctness), **#60** (orbital fidelity), **#65** (economy integrity), **#70** (sim throughput).

## Suggested sequencing

1. **Quick, high-impact fixes first:** #94 (GPU leak/StrictMode) + #103 (browser shortcut hijacking) + #104 (`ErrorBoundary` recovery).
2. **Economy & AI correctness batch:** #95, #96, #97, #98 (re-run 20-year soaks after #95–#97 to confirm balance stays green).
3. **Physics & worker reliability batch:** #99, #100 (coordinating with #64), #101.
4. **Visuals, HUD & cleanup batch:** #102, #105, #106, finishing with #107 so docs reflect all landed fixes.
