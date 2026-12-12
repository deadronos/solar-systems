import type { Ephemeris } from '../../world/ephemeris.ts';
import type {
  Company,
  Contract,
  Good,
  GoodId,
  Personality,
  Recipe,
  ScenarioConfig,
  Settlement,
  Ship,
  ShipClass,
} from '../economy/types.ts';
import type { EventLog } from './events.ts';

/** The read side of the event log: queries and the determinism hash, no appends. */
export type EventLogView = Pick<EventLog, 'forEntity' | 'hash' | 'recent'>;

/** One chart sample (see `StatsRecorder.series`). */
export interface SampleView {
  readonly jd: number;
  readonly v: number;
}

/** The read side of the stats recorder: charts and rolling trade flows, no sampling. */
export interface StatsView {
  /** `${from}>${to}|${companyId}` → decayed tonnage over the last year. */
  readonly flows: ReadonlyMap<string, number>;
  /** Tonnes sold/delivered over the last 365 days. */
  readonly tradeVolume365: number;
  series(key: string, id: string): readonly SampleView[];
}

/**
 * Typed read-only projection of the logistics world for render and HUD code. It exposes the
 * live entity maps as `ReadonlyMap`s and only the query methods, so an external reader cannot
 * mutate authoritative or replica state by accident. `LogisticsWorld` implements it
 * structurally; mutation stays with the economy internals (commands, phases, deltas).
 *
 * The maps and entities are live: the economy replaces or mutates them in place, so readers
 * must not cache values across frames and must treat everything reachable here as read-only.
 */
export interface LogisticsView {
  /** Economy time (Julian date). */
  readonly jd: number;
  readonly constants: ScenarioConfig['constants'];
  readonly ephemeris: Ephemeris;
  readonly goods: ReadonlyMap<GoodId, Good>;
  readonly recipes: ReadonlyMap<string, Recipe>;
  readonly shipClasses: ReadonlyMap<string, ShipClass>;
  readonly personalities: ReadonlyMap<string, Personality>;
  readonly settlements: ReadonlyMap<string, Readonly<Settlement>>;
  readonly companies: ReadonlyMap<string, Readonly<Company>>;
  readonly ships: ReadonlyMap<string, Readonly<Ship>>;
  readonly contracts: ReadonlyMap<string, Readonly<Contract>>;
  readonly events: EventLogView;
  readonly stats: StatsView | null;
  shipClassOf(ship: Readonly<Ship>): ShipClass;
}
