import { createRng, type Rng } from '../../belts/random.ts';
import type { Ephemeris } from '../../world/ephemeris.ts';
import { ECONOMY_CONSTANTS } from '../data/economyConstants.ts';
import { GOODS } from '../data/goods.ts';
import {
  GOOD_IDS,
  type Company,
  type Contract,
  type Good,
  type GoodId,
  type MarketEntry,
  type Personality,
  type Recipe,
  type ScenarioConfig,
  type Settlement,
  type SettlementDef,
  type Ship,
  type ShipClass,
} from '../economy/types.ts';
import { EventLog, type EventLogState } from './events.ts';
import { emptyLedger, type Ledger } from '../economy/money.ts';
import { dispatchAction, type ScheduledAction } from './actions.ts';
import type { CompanyController } from '../controllers/types.ts';
import type { StatsRecorder } from '../economy/stats.ts';
import { NavContext, type NavState } from '../navigation/planner.ts';
import { applyCommands, type Command } from './commands.ts';
import { Scheduler, type SchedulerState } from './scheduler.ts';
import { JD_EPSILON, TICK_DAYS } from './time.ts';
import type { LogisticsView } from './view.ts';

export type Phase<W> = (world: W, dtDays: number) => void;
export { sortedIds } from './sortedIds.ts';

type SettlementState = Omit<Settlement, 'treasury'> & { treasury: number | null };

export interface WorldState {
  jd: number;
  ids: [string, number][];
  rngs: [string, number][];
  scheduler: SchedulerState<ScheduledAction>;
  events: EventLogState;
  nav: NavState | null;
  settlements: [string, SettlementState][];
  companies: [string, Company][];
  ships: [string, Ship][];
  contracts: [string, Contract][];
  /** Absent in snapshots from before the money ledger (#11). */
  ledger?: Ledger;
}

function hashName(name: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16_777_619);
  return h >>> 0;
}

/**
 * Deterministic world clock: a fixed tick loop plus an exact-time scheduler.
 * Feature modules register phases in a fixed order; state lives in stores.
 */
export class LogisticsWorld implements LogisticsView {
  readonly config: ScenarioConfig;
  readonly goods = new Map<GoodId, Good>();
  readonly recipes = new Map<string, Recipe>();
  readonly shipClasses = new Map<string, ShipClass>();
  readonly personalities = new Map<string, Personality>();
  readonly settlements = new Map<string, Settlement>();
  readonly companies = new Map<string, Company>();
  readonly ships = new Map<string, Ship>();
  readonly contracts = new Map<string, Contract>();
  /** Decision makers per company (AI brain by default; a player controller later). */
  readonly controllers = new Map<string, CompanyController>();
  /** Observer for charts and trade flows (installed by createWorld). */
  stats: StatsRecorder | null = null;
  /** Money that has entered or left the economy, by source (see `economy/money.ts`). */
  ledger: Ledger = emptyLedger();
  #ids = new Map<string, number>();
  #nav: NavContext | null = null;
  readonly ephemeris: Ephemeris;
  readonly events = new EventLog();
  #jd: number;
  #replica = false;
  #phases: { name: string; fn: Phase<LogisticsWorld> }[] = [];
  #scheduler = new Scheduler<ScheduledAction>();
  readonly #dispatch: typeof dispatchAction;
  #rngs = new Map<string, Rng>();

  constructor(config: ScenarioConfig, ephemeris: Ephemeris, dispatch = dispatchAction) {
    this.#dispatch = dispatch;
    this.config = config;
    this.ephemeris = ephemeris;
    this.#jd = config.startJd;
    for (const g of config.goods) this.goods.set(g.id, g);
    for (const r of config.recipes) this.recipes.set(r.id, r);
    for (const c of config.shipClasses) this.shipClasses.set(c.id, c);
    for (const p of config.personalities) this.personalities.set(p.id, p);
    for (const def of config.settlements) this.settlements.set(def.id, createSettlement(def, this));
    for (const def of config.companies) {
      const company: Company = {
        id: def.id,
        name: def.name,
        color: def.color,
        personalityId: def.personalityId,
        cash: def.cash,
        shipIds: [],
        status: 'active',
        distressSinceJd: null,
        foundedJd: config.startJd,
        stats: { revenue: 0, costs: 0, tradesCompleted: 0, contractsCompleted: 0 },
      };
      this.companies.set(company.id, company);
      for (const s of def.ships) this.addShip(company, s.classId, s.siteId, s.name, 'docked');
    }
  }

  /** State owned by the core, for the snapshot boundary in createWorld.ts. */
  capture(): WorldState {
    if (this.#replica) throw new Error('Cannot snapshot an economy replica');
    return {
      jd: this.#jd,
      ids: [...this.#ids],
      rngs: Array.from(this.#rngs, ([name, rng]) => [name, rng.state()]),
      scheduler: this.#scheduler.capture(),
      events: this.events.capture(),
      nav: this.#nav?.capture() ?? null,
      settlements: Array.from(this.settlements, ([id, settlement]) => [
        id,
        {
          ...settlement,
          treasury: settlement.treasury === Number.POSITIVE_INFINITY ? null : settlement.treasury,
        },
      ]),
      companies: [...this.companies],
      ships: [...this.ships],
      contracts: [...this.contracts],
      ledger: { ...this.ledger },
    };
  }

  /** Restore into a freshly wired authoritative world. The caller transfers state ownership. */
  restore(state: WorldState): void {
    this.#jd = state.jd;
    this.#ids = new Map(state.ids);
    this.#rngs = new Map(state.rngs.map(([name, seed]) => [name, createRng(seed)]));
    this.#scheduler.restore(state.scheduler);
    this.events.restore(state.events);
    if (state.nav) this.nav.restore(state.nav);
    this.settlements.clear();
    this.companies.clear();
    this.ships.clear();
    this.contracts.clear();
    for (const [id, settlement] of state.settlements) {
      this.settlements.set(id, {
        ...settlement,
        treasury: settlement.treasury ?? Number.POSITIVE_INFINITY,
      });
    }
    for (const [id, company] of state.companies) this.companies.set(id, company);
    for (const [id, contract] of state.contracts) this.contracts.set(id, contract);
    for (const [id, ship] of state.ships) {
      if (ship.cargoOrigin) {
        const contract = ship.contractId ? this.contracts.get(ship.contractId) : undefined;
        for (const good of GOOD_IDS) {
          const settlementId = ship.cargoOrigin[good];
          const reserved =
            contract?.kind === 'freight' && contract.status === 'loaded' && contract.good === good
              ? contract.qty
              : 0;
          const qty = (ship.cargo[good] ?? 0) - reserved;
          if (settlementId && qty > 0 && !ship.cargoProvenance?.[good])
            (ship.cargoProvenance ??= {})[good] = [{ settlementId, qty }];
        }
        delete ship.cargoOrigin;
      }
      this.ships.set(id, ship);
    }
    this.ledger = { ...emptyLedger(), ...state.ledger };
  }

  /** Deterministic sequential id with a prefix, e.g. `ship-12`. */
  nextId(prefix: string): string {
    const n = (this.#ids.get(prefix) ?? 0) + 1;
    this.#ids.set(prefix, n);
    return `${prefix}-${n}`;
  }

  addShip(
    company: Company,
    classId: string,
    siteId: string,
    name: string,
    state: 'docked' | 'building',
  ): Ship {
    const ship: Ship = {
      id: this.nextId('ship'),
      companyId: company.id,
      classId,
      name,
      state,
      siteId,
      plan: null,
      cargo: {},
      contractId: null,
      intent: state === 'building' ? 'Under construction' : 'Idle',
      pendingRemoval: false,
      busyDays: 0,
      stats: { trips: 0, revenue: 0, costs: 0 },
    };
    this.ships.set(ship.id, ship);
    company.shipIds.push(ship.id);
    return ship;
  }

  shipClassOf(ship: Readonly<Ship>): ShipClass {
    const c = this.shipClasses.get(ship.classId);
    if (!c) throw new Error(`Unknown ship class "${ship.classId}"`);
    return c;
  }

  /** Navigation context (lazily created; caches launch-window grids). */
  get nav(): NavContext {
    return (this.#nav ??= new NavContext(this.ephemeris, this.constants.nav));
  }

  setController(companyId: string, controller: CompanyController): void {
    this.controllers.set(companyId, controller);
  }

  /**
   * Apply commands from a company's controller in order; a ship's later commands are skipped
   * once one of its commands is rejected (see `applyCommands`). Returns per-command success.
   */
  issue(companyId: string, cmds: Command[]): boolean[] {
    return applyCommands(this, companyId, cmds);
  }

  get constants() {
    return this.config.constants;
  }

  get jd(): number {
    return this.#jd;
  }

  /**
   * Set the clock of a replica world that mirrors one running elsewhere (see
   * `logistics/sync`). Never call this on a world that is advanced with `advanceTo`.
   */
  setReplicaJd(jd: number): void {
    this.#replica = true;
    this.#jd = jd;
  }

  /** Named, independently seeded RNG stream (adding a stream never perturbs others). */
  rng(name: string): Rng {
    let r = this.#rngs.get(name);
    if (!r) {
      r = createRng((this.config.seed * 2_654_435_761) ^ hashName(name));
      this.#rngs.set(name, r);
    }
    return r;
  }

  get phaseCount(): number {
    return this.#phases.length;
  }

  addPhase(name: string, fn: Phase<LogisticsWorld>): void {
    this.#phases.push({ name, fn });
  }

  schedule(jd: number, action: ScheduledAction): void {
    this.#scheduler.schedule(jd, action);
  }

  /**
   * Advance by whole ticks up to `targetJd`, processing at most `maxTicks`.
   * Returns the number of ticks processed. Scheduled actions due before a tick's end run
   * (in time order) before that tick's phases.
   */
  advanceTo(targetJd: number, maxTicks = Number.POSITIVE_INFINITY): number {
    let ticks = 0;
    while (ticks < maxTicks && this.#jd + TICK_DAYS <= targetJd + JD_EPSILON) {
      const next = this.#jd + TICK_DAYS;
      for (
        let action = this.#scheduler.popDue(next);
        action;
        action = this.#scheduler.popDue(next)
      ) {
        this.#dispatch(this, action.item, action.jd);
      }
      this.#jd = next;
      for (const p of this.#phases) p.fn(this, TICK_DAYS);
      ticks++;
    }
    return ticks;
  }
}

function createSettlement(def: SettlementDef, world: LogisticsWorld): Settlement {
  const market = {} as Record<GoodId, MarketEntry>;
  for (const g of GOOD_IDS) {
    const base = world.goods.get(g)?.basePrice ?? 0;
    const factor = def.deepPriceFactors?.[g] ?? 1;
    // Every settlement starts with at least a year of survival supplies.
    const survivalNeed = world.constants.population.needsPerCapitaPerDay.survival[g] ?? 0;
    const stock = def.isDeepMarket
      ? world.constants.markets.deepMarketStock
      : Math.max(
          def.initialStock[g] ?? 0,
          def.population * survivalNeed * world.constants.population.initialReserveDays,
        );
    market[g] = {
      stock,
      targetStock: stock,
      price: base * factor,
      consumptionPerDay: 0,
      productionPerDay: 0,
      lastAnnouncedPrice: base * factor,
    };
  }
  return {
    ...def,
    // Earth's economy never runs out of money.
    treasury: def.isDeepMarket ? Number.POSITIVE_INFINITY : def.treasury,
    facilities: def.facilities.map((f) => ({ ...f })),
    market,
    flows: { demand: {}, supply: {} },
    satisfaction: { survival: 1, basic: 1, comfort: 1 },
    inShortage: false,
    orderEscalation: {},
    committed: 0,
    idleWorkers: 0,
    project: null,
    lastMilestone: Math.floor(def.population / 10_000),
  };
}

/** Empty scenario (no places, no companies) for core tests. */
export const minimalScenario = (seed: number, startJd = 2_466_154.5): ScenarioConfig => ({
  seed,
  startJd,
  goods: GOODS,
  recipes: [],
  settlements: [],
  shipClasses: [],
  personalities: [],
  companies: [],
  constants: ECONOMY_CONSTANTS,
});
