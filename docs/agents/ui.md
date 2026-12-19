# UI (DOM HUD) and app state

The HUD panels, how they read the simulation, and the zustand stores. Read this before changing
`src/ui/**` or `src/state/**`.

**Source of truth:** `src/ui/Hud.tsx`, `src/ui/hooks.ts`, `src/ui/logistics/common.tsx`, `src/ui/logistics/format.ts`,
`src/sim/logistics/format.ts`,
`src/ui/logistics/inspectors/*.tsx`, `src/state/*.ts`, `src/index.css`.

## Layout

`Hud` lays out regions: top (`TopBar`, including "Watch shipment", "Overview", and "Saves" actions),
left, right (`Inspector` / `InfoPanel` and `LayerToggles`), and bottom (`TimeControls`,
a collapsible `?` shortcuts popover, and `EventFeed`).

The `Saves` button opens `SavesDialog` (rendered via portal to `document.body` so `.topbar`'s
`backdrop-filter` does not clip it): 5 browser `localStorage` save slots, JSON file import/export
using the versioned save envelope (`sim/logistics/persistence.ts`), and a seed picker for starting
a new world (defaulting to seed `2040`). Storage failures (`QuotaExceededError`, corrupt slots,
incompatible save versions, invalid seeds) surface inline with `role="alert"`. Loading a save or
starting a new seeded world calls `resetForNewWorld()` and replaces the `Simulation` in `App`.

- **Economy mode** (`sim.logistics !== null`): `Ledgers` on the left and `Inspector` on the
  right. `TopBar`, `Ledgers`, `Inspector`, and `EventFeed` are lazy-loaded via `React.lazy` so
  orrery-mode first paint omits their chunks. `LayerToggles` surfaces the four economy overlays directly and collapses the map/orrery
  layers behind a `Map layers` disclosure. At widths up to 760 px, a compact row opens Ledgers,
  Details, Layers, or Activity. The panels share one scrollable drawer position, start closed,
  and open one at a time. Time controls remain visible and the exposed map still receives pointer
  input.
- **Orrery mode:** `BodyPicker` and `InfoPanel`.
- Each independent region is wrapped in `<ErrorBoundary label="…">`. Pass `resetKey` when the
  subject changes, e.g. the inspector resets on selection change.

## Reading the simulation

The sim mutates in place every frame, so the UI **polls** instead of subscribing. `useWorld()`
returns the `LogisticsView` read interface, never the mutable world:

- `useClockState(clock)` covers discrete clock state (rate, paused) through
  `useSyncExternalStore`, and re-renders only on change.
- `usePolled(read, hz)` re-reads a value at a fixed rate. Wrap `read` in `useCallback`,
  because it's an effect dependency.
- `usePolledKeyed(read, key, hz)` (`render/logistics/usePolled.ts`) re-renders only when
  `key(value)` changes. Use it when the value is a fresh object each time, which is the case for
  everything coming from the worker replica (see [threading.md](threading.md)).
- `useTick(hz)` (`ui/logistics/common.tsx`) re-renders a panel at a fixed rate (default 4 Hz) so
  it can read the live world directly while rendering. Ledgers and inspectors use it.

Never write to the sim from the UI except through its public control API (`clock.setRate`,
`clock.togglePaused`, `clock.setJd`). In economy mode, the UI hides reverse time and
"Now" and caps the rate presets at `MAX_RATE_SECONDS_PER_SECOND`.

## State (zustand)

- `useViewStore`: `focusId` (the floating origin), `layers` (orbits, moon orbits [off by
  default], labels, belts, stars), `minPixelRadius`.
- `useSelectionStore`:
  - `selected` (`EntityRef { kind, id }`), with back/forward history capped at 50;
  - `follow`, `companyFilter` and map `overlays` (`ships` and `allTrajectories` on by default;
    `tradeFlows` and `shortages` off);
  - `hoveredShip`: the ship under the pointer in the scene, set by `ShipLayer` on pointer
    moves when it changes (it shows that ship's label).
- Cross-store actions live in `state/actions.ts`. For example, `focusBody` clears follow, sets
  focus and selects; `followNextShipment` selects and follows the next active shipment (cycling
  through ships in flight, or scheduled departures if none are in flight yet); `toggleFollowShip`
  toggles follow for a specific ship (used by the in-flight-first `Ships` ledger); `resetOverview`
  returns to Sun focus with nothing selected or followed. Inspector buttons and keyboard shortcuts
  use `navigateSelectionHistory` to restore body focus and clear follow when history lands on a
  body. Other history entries preserve the current camera settings. Use these actions rather than
  poking two stores from a component.
- Stores hold UI state only. Never copy simulation entities into them; store ids.

## Entities and formatting

- `EntityLink refTo={{ kind, id }}` renders a clickable name: click selects, double-click
  selects and follows. `nameOf(world, id)` resolves any id to a display name.
- **Inspectors must tolerate missing entities.** Ships and contracts disappear, so render a
  "no longer exists" note; a test covers this.
- The HUD and AI intent text share `fmtMoney` (₡ and k/M/B) and `fmtTonnes` from
  `sim/logistics/format.ts`. The HUD also uses `ui/logistics/format.ts` for `fmtDays`,
  `fmtGood` and `describeEvent`, and `ui/format.ts` for dates, rates and presets.
  - `describeEvent` must cover every event type; the switch is exhaustive.
  - Use typographic minus `−` for negatives, as the helpers do.

## Keyboard

`TimeControls` and `TopBar` register `window` keydown handlers. Both ignore OS/browser modifier
combos (`Ctrl`/`Cmd`/`Alt`, except `Alt+←/→`), interactive/editable controls, and handled events:

- Space pauses or resumes outside interactive controls. `[` / `,` and `]` / `.` change speed.
  `R` reverses and `N` jumps to now (orrery mode only).
- Esc clears the selection; `F` toggles follow; `H` resets to the Sun overview; Alt+←/→ goes back
  and forward.

Update the shortcut list in `Hud.tsx` and the README controls table when shortcuts change.

Ledger tabs use Left/Right to switch views and Home/End to jump to the first/last view.
Space and Enter activate the focused tab using native button behavior.
