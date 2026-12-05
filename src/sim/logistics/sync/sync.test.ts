import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG } from '../../data/catalog.ts';
import { Simulation } from '../../simulation.ts';
import { Ephemeris } from '../../world/ephemeris.ts';
import { createWorld } from '../createWorld.ts';
import { DEFAULT_SCENARIO } from '../data/scenario.ts';
import type { LogisticsWorld } from '../core/world.ts';
import { applyDelta, createDeltaWriter } from './delta.ts';
import { createEconomyServer, type EconomyPort, type FromEconomy } from './economy.ts';

/** An in-process stand-in for the worker: messages are structured-cloned and queued. */
function fakeWorker() {
  const queue: (() => void)[] = [];
  let terminated = false;
  const listeners = {
    message: [] as ((e: { data: FromEconomy }) => void)[],
    error: [] as ((e: { message?: string }) => void)[],
    messageerror: [] as (() => void)[],
  };
  const port: EconomyPort & { fail(message: string): void } = {
    addEventListener: ((type: 'message' | 'error' | 'messageerror', fn: never) => {
      listeners[type].push(fn);
    }) as EconomyPort['addEventListener'],
    fail: (message) => listeners.error.forEach((fn) => fn({ message })),
    postMessage: (msg) => {
      const copy = structuredClone(msg);
      queue.push(() => !terminated && handle(copy));
    },
    terminate: () => {
      terminated = true;
    },
  };
  const handle = createEconomyServer(
    (msg) => {
      const copy = structuredClone(msg);
      queue.push(() => {
        if (!terminated) for (const fn of listeners.message) fn({ data: copy });
      });
    },
    (fn) => queue.push(fn),
  );
  const pump = () => {
    while (queue.length) queue.shift()!();
  };
  return { port, pump, isTerminated: () => terminated };
}

/** JSON view of everything the UI reads. */
function view(w: LogisticsWorld) {
  const companies = [...w.companies.keys()];
  return {
    jd: w.jd,
    ships: [...w.ships.values()],
    settlements: [...w.settlements.values()],
    companies: [...w.companies.values()],
    contracts: [...w.contracts.values()],
    hash: w.events.hash(),
    recent: w.events.recent(200),
    perShip: [...w.ships.keys()].map((id) => w.events.forEntity(id, 20)),
    worth: companies.map((id) => w.stats!.series('companyNetWorth', id)),
    prices: w.stats!.series('price:food', 'mars-colony'),
    flows: [...w.stats!.flows],
    volume: w.stats!.tradeVolume365,
  };
}

describe('economy worker', () => {
  it(
    'mirrors a scenario with custom balance settings identically to running it inline',
    { timeout: 60_000 },
    () => {
      const fake = fakeWorker();
      const defaults = DEFAULT_SCENARIO.constants;
      const scenario = {
        ...DEFAULT_SCENARIO,
        constants: {
          ...defaults,
          contracts: { ...defaults.contracts, maxContractQtyT: 200 },
        },
      };
      const sim = new Simulation({
        scenario,
        economy: 'worker',
        spawnWorker: () => fake.port,
        rate: 2_629_800, // a month per second
      });
      expect(sim.economyMode).toBe('worker');
      for (let frame = 0; frame < 600; frame++) {
        sim.step(1 / 30);
        fake.pump();
      }
      sim.step(0); // apply the last results
      const replica = sim.logistics!;
      expect(replica.jd).toBeGreaterThan(DEFAULT_SCENARIO.startJd + 300);

      const reference = createWorld(scenario, new Ephemeris(DEFAULT_CATALOG), {
        controllers: true,
      });
      reference.advanceTo(replica.jd);
      expect(view(replica)).toEqual(view(reference));
      const arrivals = replica.events.recent(200, (event) => event.type === 'ShipArrived');
      expect(arrivals.some(({ jd }) => (jd - scenario.startJd) % 0.25 !== 0)).toBe(true);
      expect(replica.events.recent(1, (e) => e.type === 'ShipIntentChanged')).toHaveLength(1);
      const posted = [...replica.contracts.values()];
      expect(posted.length).toBeGreaterThan(0);
      expect(posted.every((contract) => contract.qty <= 200)).toBe(true);
    },
  );

  it('starts the worker on the first step, not on construction', () => {
    let spawned = 0;
    const fake = fakeWorker();
    const sim = new Simulation({
      scenario: DEFAULT_SCENARIO,
      economy: 'worker',
      spawnWorker: () => (spawned++, fake.port),
    });
    expect(spawned).toBe(0);
    sim.step(0.01);
    expect(spawned).toBe(1);
    sim.dispose();
    expect(fake.isTerminated()).toBe(true);
  });

  it('falls back to the main thread when the worker cannot start', () => {
    const sim = new Simulation({
      scenario: DEFAULT_SCENARIO,
      economy: 'worker',
      spawnWorker: () => {
        throw new Error('no workers here');
      },
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (let i = 0; i < 4; i++) sim.step(0.25); // 1 day/s: a full day of ticks
    } finally {
      console.warn = warn;
    }
    expect(sim.economyMode).toBe('inline');
    expect(sim.logistics!.jd).toBeGreaterThan(DEFAULT_SCENARIO.startJd);
  });

  it('applies the last queued delta and freezes time after a worker failure', () => {
    const fake = fakeWorker();
    const sim = new Simulation({
      scenario: DEFAULT_SCENARIO,
      economy: 'worker',
      spawnWorker: () => fake.port,
      rate: 31_557_600,
    });
    sim.step(0.1);
    fake.pump();
    const lastTarget = sim.clock.jd;
    fake.port.fail('boom');
    sim.step(0.1);
    expect(sim.economyMode).toBe('worker');
    expect(sim.economyError).toBe('boom');
    const expectedDay =
      DEFAULT_SCENARIO.startJd + Math.floor((lastTarget - DEFAULT_SCENARIO.startJd) * 4) / 4;
    expect(sim.logistics!.jd).toBe(expectedDay);
    expect(sim.clock.jd).toBe(expectedDay);
    expect(sim.clock.paused).toBe(true);
    expect(sim.lagDays).toBe(0);
    sim.clock.setPaused(false);
    sim.step(0.25);
    expect(sim.clock.jd).toBe(expectedDay);
    expect(sim.clock.paused).toBe(true);
  });
  it('does not snap the clock backward when reducing speed while the worker lags', () => {
    const fake = fakeWorker();
    const sim = new Simulation({
      scenario: DEFAULT_SCENARIO,
      rate: 31_557_600, // 1 yr/s
      economy: 'worker',
      spawnWorker: () => fake.port,
    });
    // Advance clock well ahead of eco.jd without pumping the worker.
    sim.step(0.1);
    const aheadJd = sim.clock.jd;
    expect(aheadJd - sim.logistics!.jd).toBeGreaterThan(2);

    // Slow down to 1 day/s: clock must hold rather than snapping backward.
    sim.clock.setRate(86_400);
    sim.step(0.1);
    expect(sim.clock.jd).toBeGreaterThanOrEqual(aheadJd);
    sim.dispose();
  });

  it('does not respawn the worker when stepped after dispose', () => {
    let spawns = 0;
    const sim = new Simulation({
      scenario: DEFAULT_SCENARIO,
      rate: 86_400,
      economy: 'worker',
      spawnWorker: () => {
        spawns++;
        return fakeWorker().port;
      },
    });
    sim.step(0.1);
    expect(spawns).toBe(1);
    sim.dispose();
    sim.step(0.1);
    expect(spawns).toBe(1);
  });
});

describe('world deltas', () => {
  const setup = () => {
    const eph = new Ephemeris(DEFAULT_CATALOG);
    const world = createWorld(DEFAULT_SCENARIO, eph, { controllers: true });
    const replica = createWorld(DEFAULT_SCENARIO, eph, { controllers: false });
    const write = createDeltaWriter(world);
    const sync = () => {
      const d = structuredClone(write());
      applyDelta(replica, d);
      return d;
    };
    sync();
    return { world, replica, sync };
  };

  it('sends only changed entities and keeps the identity of the rest', () => {
    const { world, replica, sync } = setup();
    const before = new Map(replica.settlements);
    const [first, second] = [...world.settlements.values()];
    first!.lastMilestone += 1;
    const d = sync();
    expect(d.settlements.changed.map((s) => s.id)).toEqual([first!.id]);
    expect(d.settlements.ids).toBeNull();
    expect(d.ships.changed).toHaveLength(0);
    expect(replica.settlements.get(first!.id)).not.toBe(before.get(first!.id));
    expect(replica.settlements.get(first!.id)!.lastMilestone).toBe(first!.lastMilestone);
    expect(replica.settlements.get(second!.id)).toBe(before.get(second!.id));
  });

  it('keeps the replica plan across counter updates and handles plan-only changes', () => {
    const { world, replica, sync } = setup();
    const ship = [...world.ships.values()].find((s) => s.classId === 'torch-courier')!;
    expect(
      world.issue(ship.companyId, [
        { type: 'PlanAndDispatch', shipId: ship.id, toSiteId: 'mars-colony' },
      ]),
    ).toEqual([true]);
    sync();
    const original = replica.ships.get(ship.id)!;
    const plan = original.plan;
    expect(plan).toEqual(ship.plan);
    expect(plan).not.toBeNull();

    ship.busyDays += 0.25;
    const counters = sync();
    expect(counters.ships.changed.map(({ id }) => id)).toEqual([ship.id]);
    expect(replica.ships.get(ship.id)?.busyDays).toBe(ship.busyDays);
    expect(replica.ships.get(ship.id)?.plan).toBe(plan);

    ship.plan = { ...ship.plan!, arriveJd: ship.plan!.arriveJd + 0.25 };
    expect(sync().ships.changed).toHaveLength(0);
    expect(replica.ships.get(ship.id)?.plan).toEqual(ship.plan);
    expect(replica.ships.get(ship.id)?.plan).not.toBe(plan);

    ship.plan = null;
    expect(sync().ships.changed).toHaveLength(0);
    expect(replica.ships.get(ship.id)?.plan).toBeNull();
  });

  it('mirrors removals, additions and reordering', () => {
    const { world, replica, sync } = setup();
    const [a, b] = [...world.settlements.values()];
    world.settlements.delete(a!.id);
    world.settlements.delete(b!.id);
    world.settlements.set(b!.id, b!); // re-added: now last
    const d = sync();
    expect(d.settlements.changed).toHaveLength(0);
    expect([...replica.settlements.keys()]).toEqual([...world.settlements.keys()]);
  });

  it('tells NaN, Infinity and null apart', () => {
    const { world, replica, sync } = setup();
    const s = [...world.settlements.values()][0]!;
    s.committed = Number.POSITIVE_INFINITY;
    sync();
    s.committed = Number.NaN;
    expect(sync().settlements.changed).toHaveLength(1);
    expect(replica.settlements.get(s.id)!.committed).toBeNaN();
  });
});
