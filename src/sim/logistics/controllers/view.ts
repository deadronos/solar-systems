import { AU_KM } from '../../constants.ts';
import { length, vec3 } from '../../math/vec3.ts';
import { cargoMass, fuelPricePerTonne } from '../core/commands.ts';
import { sortedIds } from '../core/sortedIds.ts';
import type { LogisticsWorld } from '../core/world.ts';
import { maxBuyQty, quoteBuy, quoteSell } from '../economy/markets.ts';
import { availableFunds } from '../economy/treasury.ts';
import type { GoodId, Settlement } from '../economy/types.ts';
import type { CompanyView, DeepReadonly } from './types.ts';

const scratch = vec3();

export function createCompanyView(world: LogisticsWorld, companyId: string): CompanyView {
  const company = world.companies.get(companyId);
  if (!company) throw new Error(`Unknown company "${companyId}"`);
  const personality = world.personalities.get(company.personalityId);
  if (!personality) throw new Error(`Unknown personality "${company.personalityId}"`);
  const c = world.constants;
  const snapshots = new WeakMap<object, object>();
  // Copy only values the controller reads and reuse nested copies across view queries.
  // Plain loops: this runs for every settlement, ship and contract a controller looks at.
  const snapshot = <T>(value: T): DeepReadonly<T> => {
    if (typeof value !== 'object' || value === null) return value as DeepReadonly<T>;
    const cached = snapshots.get(value);
    if (cached) return cached as DeepReadonly<T>;
    let copy: unknown[] | Record<string, unknown>;
    if (Array.isArray(value)) {
      copy = Array.from({ length: value.length });
      for (let i = 0; i < value.length; i++) copy[i] = snapshot(value[i]);
    } else {
      copy = {};
      const src = value as Record<string, unknown>;
      for (const key of Object.keys(src)) copy[key] = snapshot(src[key]);
    }
    const frozen = Object.freeze(copy);
    snapshots.set(value, frozen);
    return frozen as DeepReadonly<T>;
  };
  const site = (id: string) => {
    const s = world.settlements.get(id);
    if (!s) throw new Error(`Unknown settlement "${id}"`);
    return s;
  };
  let settlementsSorted: Settlement[] | null = null;
  let shipsCached: ReturnType<CompanyView['ships']> | null = null;
  let openContractsCached: ReturnType<CompanyView['openContracts']> | null = null;
  // Rivals' cargo bound for each settlement, built on first use (one pass over all ships).
  type ArrivalEntry = { arriveJd: number; qty: number };
  let inbound: Map<string, Partial<Record<GoodId, ArrivalEntry[]>>> | null = null;
  const buildInbound = () => {
    const m = new Map<string, Partial<Record<GoodId, ArrivalEntry[]>>>();
    for (const id of sortedIds(world.ships)) {
      const ship = world.ships.get(id)!;
      if (ship.companyId === companyId || !ship.plan) continue;
      if (ship.state !== 'in_transit' && ship.state !== 'waiting') continue;
      const to = ship.plan.toSiteId;
      const arriveJd = ship.plan.arriveJd;
      let row = m.get(to);
      for (const g of Object.keys(ship.cargo) as GoodId[]) {
        const q = ship.cargo[g] ?? 0;
        if (q <= 0) continue;
        row ??= {};
        (row[g] ??= []).push({ arriveJd, qty: q });
      }
      if (row) m.set(to, row);
    }
    return m;
  };
  // Rivals' accepted (not yet loaded) buy contracts: soft-booked inbound demand.
  let booked: Map<string, Partial<Record<GoodId, number>>> | null = null;
  const buildBooked = () => {
    const m = new Map<string, Partial<Record<GoodId, number>>>();
    for (const id of sortedIds(world.contracts)) {
      const ct = world.contracts.get(id)!;
      if (ct.status !== 'accepted' || ct.kind === 'export' || ct.companyId === companyId) continue;
      const ship = ct.shipId ? world.ships.get(ct.shipId) : undefined;
      const countedInInbound =
        ship &&
        (ship.state === 'in_transit' || ship.state === 'waiting') &&
        ship.plan?.toSiteId === ct.settlementId
          ? (ship.cargo[ct.good] ?? 0)
          : 0;
      const qty = Math.max(0, ct.qty - countedInInbound);
      if (qty <= 0) continue;
      let row = m.get(ct.settlementId);
      if (!row) m.set(ct.settlementId, (row = {}));
      row[ct.good] = (row[ct.good] ?? 0) + qty;
    }
    return m;
  };

  return {
    jd: world.jd,
    dockingFee: c.ships.dockingFee,
    ai: Object.freeze({ ...c.ai }),
    sourceReserveFraction: c.contracts.sourceReserveFraction,
    company: snapshot(company),
    personality: snapshot(personality),
    ships: () =>
      (shipsCached ??= Object.freeze(
        company.shipIds.flatMap((id) => {
          const ship = world.ships.get(id);
          return ship ? [snapshot(ship)] : [];
        }),
      )),
    settlements: () =>
      snapshot(
        (settlementsSorted ??= sortedIds(world.settlements).map((id) =>
          world.settlements.get(id)!,
        )),
      ),
    settlement: (id) => snapshot(world.settlements.get(id)),
    openContracts: () =>
      (openContractsCached ??= Object.freeze(
        sortedIds(world.contracts)
          .map((id) => world.contracts.get(id)!)
          .filter((x) => x.status === 'open')
          .map(snapshot),
      )),
    contract: (id) => snapshot(world.contracts.get(id)),
    shipClass: (id) => {
      const cls = world.shipClasses.get(id);
      if (!cls) throw new Error(`Unknown class "${id}"`);
      return snapshot(cls);
    },
    shipClasses: () => Object.freeze([...world.shipClasses.values()].map(snapshot)),
    market: (sid, good: GoodId) => snapshot(site(sid).market[good]),
    ask: (sid, good, qty = 0) => quoteBuy(world, site(sid), good, qty),
    bid: (sid, good, qty, incomingT = 0) => {
      const s = site(sid);
      return quoteSell(world, s, good, qty, availableFunds(s), s.isDeepMarket ? 0 : incomingT);
    },
    inbound: (sid, good, arriveJd) => {
      const entries = (inbound ??= buildInbound()).get(sid)?.[good];
      if (!entries) return 0;
      let total = 0;
      for (const e of entries) {
        if (arriveJd === undefined || e.arriveJd <= arriveJd) total += e.qty;
      }
      return total;
    },
    bookedInbound: (sid, good) => (booked ??= buildBooked()).get(sid)?.[good] ?? 0,
    demandRoom: (sid, good) => {
      const s = site(sid);
      return s.isDeepMarket ? Number.POSITIVE_INFINITY : maxBuyQty(s.market[good], c.markets);
    },
    estimateTrip: (shipId, fromId, toId, cargoT) => {
      const ship = world.ships.get(shipId);
      if (!ship || ship.companyId !== companyId) return null;
      const cls = world.shipClassOf(ship);
      // The view's copy of the ship: a decision sees one consistent state.
      const load = Math.min(cls.cargoT, cargoT ?? cargoMass(snapshot(ship)));
      return snapshot(world.nav.estimateCached(cls, site(fromId), site(toId), world.jd, load));
    },
    fuelPrice: (sid, qty) => fuelPricePerTonne(world, site(sid), qty),
    distanceFromSunAU: (sid) =>
      length(world.ephemeris.positionAt(site(sid).site.bodyId, world.jd, scratch)) / AU_KM,
  };
}
