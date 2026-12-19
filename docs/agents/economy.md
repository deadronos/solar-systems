# Logistics economy

The economy's world model, tick loop, determinism rules, markets, contracts and money. Read
this before changing anything in `src/sim/logistics/{core,economy,data}` or `createWorld.ts`.

**Source of truth:** `src/sim/logistics/core/{world,scheduler,actions,events,commands,time}.ts`,
`src/sim/logistics/createWorld.ts`, `src/sim/logistics/economy/*.ts` (money: `money.ts`),
`src/sim/logistics/data/*.ts`.

Related: [navigation.md](navigation.md) (trip planning), [controllers.md](controllers.md)
(company AI and the command seam), [threading.md](threading.md) (worker mirroring).

## World model

`LogisticsWorld` owns plain-data entity maps: `settlements`, `companies`, `ships`,
`contracts`, plus static `goods`, `recipes`, `shipClasses` and `personalities` from the
`ScenarioConfig`. Entities are **plain objects**, because they cross `postMessage` by structured
clone. Ids are deterministic (`world.nextId('ship')` → `ship-12`).

The scenario (`data/scenario.ts` → `DEFAULT_SCENARIO`) is pure data: 2040 start, 14 goods,
recipes, 9 settlements (Earth Exchange is the **deep market**: unlimited stock and money,
outside the economy's ledger, with prices that move only with recent trade), 8 ship classes across 5 engine tiers, personalities and starting companies.

Scenario balance settings live in `ScenarioConfig.constants`, grouped into `markets`,
`population`, `industry`, `contracts`, `ships`, `companies`, `ai` and `nav`. Defaults are defined in
`data/economyConstants.ts`. To sweep a setting, copy the scenario, its `constants` object, and
the section being changed. For example, a scenario with a lower contract size cap uses:

```ts
const scenario = {
  ...DEFAULT_SCENARIO,
  constants: {
    ...DEFAULT_SCENARIO.constants,
    contracts: { ...DEFAULT_SCENARIO.constants.contracts, maxContractQtyT: 200 },
  },
};
```

Both economy backends read the same plain-data config. The tick cadence, contract
pruning, numerical tolerances and cache limits remain implementation constants.

## Tick loop (never change the order casually)

Fixed **6-hour ticks** (`TICK_DAYS = 0.25`), never skipped or resized. `advanceTo(jd)`:

1. Run scheduled actions due before the tick's end, in (jd, insertion) order (`Scheduler`, a
   binary heap). Scheduled events use the action’s exact due JD. The clock used by tick phases
   continues to advance in six-hour steps.
2. Advance the clock, then run the phases installed by `createWorld`, in this order:
   **population → production → investment → markets → contracts → ships → companies → stats → controllers**.

Daily work (contract generation, stats samples, periodic controller wake-ups) is gated on
`tick % ticksPerDay === 0`, computed from `(jd − startJd) / TICK_DAYS`.

## Determinism rules

The same seed must produce the identical event log, and `events.hash()` checks it.

- Iterate entity maps in **sorted id order** (`sortedIds(map)`), never in raw insertion order,
  when the order affects outcomes. `sortedIds` reuses its last (frozen) array while the key set
  is unchanged, so never mutate the result.
- Randomness only from `world.rng('stream-name')`: independent named streams, so adding a stream
  doesn't perturb the others.
- Read planet positions only via `ephemeris.positionAt(id, jd)` at explicit dates, never the
  render-updated `position()`.
- Schedule future work with `world.schedule(jd, action)`; don't keep timers in phases.
- No wall clock, no `Math.random`. Floats are fine; evaluation order must be stable.

## Snapshots

Use `snapshotWorld(world)` between ticks to capture a detached versioned data object. After a
JSON round trip, `restoreWorld(snapshot, ephemeris)` resumes a standard `createWorld` economy
using the same ephemeris catalog. The snapshot includes the scenario, entity tables, ID
counters, named RNG states, scheduled actions, event hash and histories, stats and AI state.
In the snapshot, `treasury: null` represents the unlimited deep-market treasury.
`restoreWorld` fills balance settings missing from an older snapshot's config with defaults.

The snapshot API supports standard phase wiring with built-in AI or controllers disabled.
It rejects replica state, extra tick phases and custom controllers. External event listeners
are runtime wiring. Attach observers again after restoring, and keep their callbacks free of
world mutations for deterministic continuation.

For saving to disk or browser storage, `persistence.ts` wraps `WorldSnapshot` in a versioned
`SaveFile` envelope (`format: 'solar-systems-save'`, `version: 1`) with display metadata.
`parseSaveFile` validates JSON syntax, format, version, metadata, config, entity tables, scheduler,
event log, stats and controller state, returning `{ ok: false, error }` without throwing on corrupt
or incompatible saves. Use `withSeed(scenario, seed)` to create a scenario with another integer seed
(default `2040`). `Simulation.snapshot()` retrieves the authoritative snapshot from either inline or
worker mode.

## Events

Every state change appends a typed event (`core/events.ts` `EventPayload`) via
`world.events.append(world.jd, payload)`. The UI feed, controllers' wake-ups, stats and trade
flows all consume the same log. Events carry the ids they concern (`shipId`, `companyId`,
`settlementId`, `contractId`…), which drive per-entity indexing and click-through in the UI.
A new event type needs: a union member, a `describeEvent` case in `ui/logistics/format.ts`
(the switch is exhaustive) and, if it concerns new id fields, an update to `eventEntityIds`.

The log (`EventLog`) keeps the last 10,000 events and the last 200 per entity in circular
buffers. Per-entity histories of removed ships, completed or expired contracts and bankrupt
companies are dropped 90 days after their terminal event, on both the worker and the replica.
The running hash folds each event's fields directly (key order as built by the emitter, numbers
by their float64 bits), so the key order of a payload is part of the determinism contract.

`PriceChanged` is announced only when a price crosses into another band relative to the good's
base price (`cheap` below 0.7×, `scarce` above 1.5×, with a 15% hysteresis margin) and at most
once per 30 days per (settlement, good). Price history itself lives in the daily stats series.

## Commands: the only way companies act

Companies never mutate the world. Their controller returns `Command[]`, and
`world.issue(companyId, cmds)` validates and applies each one (`core/commands.ts`). A
rejection throws an internal `Rejection(reason)`, which becomes a `CommandRejected` event, and
the command returns `false`. Validation checks ownership, docking, cash, stock and capacity
**before** any mutation. Batch semantics are in [controllers.md](controllers.md).

## Markets, production, population

- **Market entry per good:** `stock`, `targetStock`, `price`, EMA `consumptionPerDay` and
  `productionPerDay`.
  - **Deep market:** stock stays unlimited, but `netSoldT` (net tonnes traders sold to it,
    decaying over `markets.deepMarketRecoveryDays`) moves its price:
    `deepPriceFor` = reference × ((depth + netSoldT)/depth)^−elasticity, clamped to
    [`deepPriceClampMin`, `deepPriceClampMax`]. Every trade with it calls `recordDeepTrade`.
  - **Curve:** `priceFor` = base × (stock/target)^−elasticity, clamped to [0.25, 4]× base by
    default (`deepPriceFor` for deep markets).
  - **Posted price** (`price`, #15) follows the curve with inertia: each tick it moves
    `dt / markets.priceInertiaDays` (10 days) of the way. Contracts, investment, the
    production gate, `PriceChanged` and the HUD use it, so one ship's cargo no longer swings
    them 4× overnight. `askPrice` / `bidPrice` are posted quotes (±spread/2).
  - **Trades** use `quoteBuy` / `quoteSell` (`BuyCargo`, `SellCargo`, fuel, local shuttles,
    sourcing, AI quotes): the curve averaged over the stock the order moves (slippage, integrated exactly), or the posted price if that is worse for the trader, ±spread/2. Taking the
    worse of the two means a lagging posted price is never a bargain after a rival has
    flooded or emptied the market. Settlements buy only if they consume the good and can pay
    from **available funds**, and only up to `markets.maxStockMultiple` × target stock (3× by
    default).
- **Production** (`production.ts`): life-support recipes get workers and inputs first.
  Output is limited by capacity, workers and input stock. Nominal input demand is recorded
  even when inputs are missing, so shortages show up as prices.
  - **Profitability gate:** a recipe that makes no survival good runs only while its
    outputs are worth at least its inputs. Inputs cost the local price, or the ask of a deep
    market on the same body if dearer (where the local shuttle buys). Outputs fetch the best
    of the local price, that deep market's bid and the Earth price × `industry.exportNetback`.
    A gated facility records no input demand, so it stops pulling imports. Without it, Gateway
    ran water → fuel on Earth water until its own buying pushed Earth's water price past what
    the fuel fetched, and bankrupted itself.
  - **Survival surplus:** industry may use a survival good only up to the local surplus:
    `productionPerDay` minus the people's needs and the inputs of local life support at
    capacity, shared across facilities in order. It never runs on imports, so a water → fuel
    plant can't turn a colony's water (and the food plants that need it) into an import.
  - **Life-support reserve:** other recipes may only use stock above
    `industry.survivalInputReserveDays` of the people's survival needs plus the inputs local
    life support uses at capacity (water → fuel, ice → fuel), and record demand only for what
    they use of those goods, so industry never drives survival imports.
  - **Maintenance:** employed workers wear out `industry.maintenancePerWorkerDay` of
    machinery. A shortfall wears every facility's capacity by up to `wearPerYear`
    (compounding per tick, floored at `minRatePerDay`).
  - Industrial output is limited by remaining warehouse headroom. The limit is the sell-order
    stock threshold plus the larger of `industry.exportBufferOrders` full orders or a buffer
    for observed outbound volume. This lets producers build stock before their first sale. Life support keeps priority and is
    exempt from the industrial limit.
  - Each facility keeps a rolling `utilisation` and consecutive `idleDays` (reset whenever
    utilisation or the current tick's rate reaches `industry.retireUtilisation`); `idleWorkers`
    records unemployment.
- **Population** (`population.ts`):
  - Consumes survival, basic and comfort needs, and updates satisfaction EMAs.
  - Grows, or emigrates below the survival threshold (people leave; nobody dies).
  - Expands housing from goods. Life support for the new districts is an investment (below).
  - Collects the Earth charter stipend: `stipendPerCapitaPerDay` per head plus
    `stipendGdpFraction` of the day's output value at base prices.

## Investment (`investment.ts`, #14)

Every `industry.reviewDays` (gated on the tick, like contract generation), a settlement with
no project and idle workers evaluates every recipe in sorted id order:

- **Expand** an existing facility running at ≥ `minUtilisation`, by `expansionFraction` (at
  least one worker's worth: 10% of a small water plant is less than one person's work).
- **Build** a new one sized for up to `newFacilityWorkers` idle workers. Processing recipes
  can be built anywhere; extraction recipes (no inputs) only on the site's `deposits`.
- **Margin per day** = added rate × (outputs − inputs) − maintenance. Output is worth the
  local price only for the share that fills the gap between local use and local supply
  (the larger of actual output and installed capacity, so an idle plant still counts); the
  remaining output earns Earth's price × `exportNetback` up to the outbound demand that
  installed capacity cannot already serve (`outputValue`). Outbound demand uses recent
  shipments with a floor of one full order per investment review period to support new
  producers. Excess inventory above the industrial stock limit makes marginal output worthless. Inputs that
  local output can't cover cost the import price (the dearer of local and Earth's).
- Actual spot purchases, freight and sell-order pickups, and local shuttles update
  `offtakePerDay`. Open orders and reserved stock do not count. The rate decays over
  `industry.offtakeMemoryDays`; snapshots without it start at zero.
- A **build kit** (`kitPerWorker` × added workers: machinery and steel) must be affordable
  from funds beyond the survival reserve and pay back within `maxPaybackDays`.
- **Urgent life support** (a survival output below `survivalMargin` × consumption) wins
  regardless of margin, but only if its inputs are produced locally. When an input is made
  locally but not enough (a farm short of local water), the facilities making that input
  become urgent instead, up to three links (food ← water ← ice).
- Urgent life support may be sized from 5% of the workforce even with no idle workers: it
  is staffed first, so it takes workers from industry. Anything else is sized from idle
  workers only. Without these two rules, Vesta's mines took every worker and its farms
  could never grow.

The chosen project (`settlement.project`) emits `InvestmentDecision` with a plain reason. Its
kit is added to demand over `kitDemandDays`, so the settlement imports it through ordinary
buy orders. When the kit is in stock it is consumed and `FacilityBuilt` fires. After
`projectTimeoutDays` without the kit, `InvestmentAbandoned`.

On each review day (`industry.reviewDays`), non-life-support facilities that have stayed below
`industry.retireUtilisation` for at least `industry.retireIdleDays` consecutive days are
demolished (`retireIdleFacilities`), emitting `FacilityRetired`. Facilities producing survival
goods or transitively supplying inputs to local survival-producing facilities are protected.
Demolition releases the facility's workers and returns `industry.salvageFraction` of its
`kitPerWorker` steel and machinery directly to stock (preserving money conservation).

## Contracts (orders) and settlement money

`generateContracts` runs daily. An order can be posted when projected stock plus inbound
falls below `contracts.postThreshold` times the desired level (half by default):

- **Local shuttle**: a same-body neighbour (e.g. Gateway ↔ Earth Exchange) sells directly. No
  ship is needed, and payment is immediate. It also runs outbound (`shuttleSurplus`): a
  producer on the same body as a deep market sells stock above `sellOrderStockMultiple` ×
  target straight to it at its bid, less both port fees, instead of posting a sell order.
  The event is the same `LocalShuttle`, with the deep market as `settlementId`.
- **Budget**: survival goods may use `maxTreasuryFraction` of available funds; other goods
  only what is left above the survival reserve, times `nonSurvivalTreasuryFraction`. For a
  survival good that industry also uses (water for electrolysis), only the population's
  share of consumption (`lifeSupportShare`) gets the survival budget, so a factory can't
  spend the money kept for food.
- Hauls are priced (fee, lead time, deadline) with the cheapest tier 1–2 class, from orbital
  geometry at the start of the current 7-day week, so pricing re-solves trips at most weekly.
- When a survival order's delivered cost exceeds its budget, the settlement retries at
  progressively smaller quantities. Each attempt quotes the goods and haulage at that load
  before reserving stock or committing funds.
- **Freight**: goods are _reserved_ at the cheapest source (stock removed). The buyer pays the
  escrow to the source **at loading** and pays the carrier's fee on delivery.
- **Delivery**: the carrier sources the goods anywhere; the buyer pays the reward on delivery.
- **Sell order** (`kind: 'export'`): a producer with stock above `sellOrderStockMultiple` ×
  target offers the excess (at most one live order per good, ≥ `minSellOrderT`) at
  `sellOrderDiscount` below its ask, **only if** some buyer with room and funds would pay
  carriers at least `sellOrderMinMargin` of their total cost (goods plus the cheapest tier 1–2
  haul) above the offer. Cheap bulk goods (water, ice, regolith) from far away fail this, so
  no order is posted that could only expire (#127). The goods are reserved. The carrier pays `escrowCost`
  on `LoadContractCargo`, which completes the order (`SellOrderFilled`) and makes the goods
  ordinary cargo. Sell orders are not inbound supply and owe nothing (`outstanding` = 0).
- **Repricing:** each day open (untaken) orders are adjusted so stale orders clear instead of
  expiring (#15, #129), emitting `ContractRepriced`:
  - Open **delivery** orders (survival and non-survival) whose goods value (`unitReward`: local
    price plus premium) has risen by more than 10% are raised to the current value, within
    `orderBudget` (non-survival orders pause while the settlement is in a survival shortage).
    Only the goods part moves; the haul part keeps its escalation.
  - Stale non-survival **delivery** and **freight** orders bump their haul fee by 1.25× every
    30 days while open (up to 3 times), within `orderBudget` and paused during shortages.
  - Stale **sell orders** (`export`) mark their price down by 20% every 30 days (also tracking
    a falling local ask, up to 3 times), floored at 0.5 × `priceClampMin` × base price.
- Unfilled buy orders expire and are reposted with fees raised by 1.5× per expiry (capped at 8× by default).
  Accepted contracts that expire, or are abandoned, fine the carrier `penaltyFraction` of the
  reward (of the price, for sell orders), paid to the settlement that posted the order.
  Loaded freight stays deliverable ("late"). The loaded contract reserves its quantity of
  the good in the ship's hold. The carrier can sell any surplus of that good on the spot
  market. Delivery unloads only the contract quantity. The reservation uses existing ship
  and contract state, including when restored from a snapshot.

**Treasury invariant** (`economy/treasury.ts`): every promise to a live contract is
`settlement.committed`, equal to the sum of `outstanding(c)` (reward, plus escrow until
loaded). Spending decisions use `availableFunds(s) = max(0, treasury − committed)`. Whenever
you add a payment path, `commit` it at posting and `release` it on payment or expiry. The soak
test enforces `treasury ≥ 0` and `committed == Σ outstanding`.

## Money conservation (#11)

Money inside the economy is company cash plus colony treasuries (`moneySupply`). Every
payment between them goes through `economy/money.ts` (`companyPays`, `creditSettlement`,
`buyShip`), so money only appears or disappears on a **ledger line** (`world.ledger`, kept in
snapshots): `stipend`, `charter` (export bounty), `earth` (trade with a deep market), `shipyard`
(the Earth-made share of new ships, and resale), `entrants` (seed capital) and `dividend` (the
charter's share of treasury above `population.dividendFloorPerCapita` per head, taken at
`dividendRatePerYear`; committed money is never touched). The dividend keeps a small colony that
exports to Earth from hoarding money it can't spend (#127). The soak test
checks `moneySupply − start == ledgerTotal(ledger)` at every step. Any new payment path must use
the helpers: paying a deep market directly would break the invariant.

Where money goes:

- Docking fees, fuel (emergency supply included) and exotic propellant go to the port.
- Ship upkeep is wages, paid to where the ship is, or the port it last left.
- Penalties go to the settlement that posted the order.
- A new ship pays `ships.shipyardShare` of its price to the yard; the rest leaves the economy.
- Selling to Earth earns each originating colony a charter bounty of
  `markets.earthExportBounty` × base price per tonne of its goods sold. Carrier-owned cargo
  tracks tonnes by origin. Partial sales and delivery orders draw proportionally from each
  origin, including bounty-free deep-market cargo. Reserved freight is accounted for separately.
  Older snapshots restore the last recorded origin for the carrier-owned tonnes already aboard.
- A bankrupt carrier's lost freight is charged to the company, which refunds the buyer.

## Companies

`companies.ts`: cash below 0 → `distress`. Still below 0 after `companies.bankruptcyGraceDays` →
`bankrupt`: accepted contracts reopen, loaded freight is lost and the buyer refunded, and
ships are removed (in-flight ones on arrival). A new entrant spawns `companies.entrantDelayDays`
later.
