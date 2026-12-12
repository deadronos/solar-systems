import { describe, expect, expectTypeOf, it } from 'vitest';
import { DEFAULT_CATALOG } from '../../data/catalog.ts';
import { Ephemeris } from '../../world/ephemeris.ts';
import { createWorld } from '../createWorld.ts';
import { DEFAULT_SCENARIO } from '../data/scenario.ts';
import type { Company, Contract, Settlement, Ship } from '../economy/types.ts';
import type { LogisticsView } from './view.ts';

const makeWorld = () => createWorld(DEFAULT_SCENARIO, new Ephemeris(DEFAULT_CATALOG));

describe('LogisticsView', () => {
  it('types every entity map as read-only', () => {
    const view: LogisticsView = makeWorld();
    expectTypeOf(view.ships).toEqualTypeOf<ReadonlyMap<string, Readonly<Ship>>>();
    expectTypeOf(view.settlements).toEqualTypeOf<ReadonlyMap<string, Readonly<Settlement>>>();
    expectTypeOf(view.companies).toEqualTypeOf<ReadonlyMap<string, Readonly<Company>>>();
    expectTypeOf(view.contracts).toEqualTypeOf<ReadonlyMap<string, Readonly<Contract>>>();
    expectTypeOf(view.stats?.flows).toEqualTypeOf<ReadonlyMap<string, number> | undefined>();
  });

  it('exposes queries but no mutation methods', () => {
    const view: LogisticsView = makeWorld();
    expectTypeOf(view).not.toHaveProperty('advanceTo');
    expectTypeOf(view).not.toHaveProperty('issue');
    expectTypeOf(view).not.toHaveProperty('restore');
    expectTypeOf(view).not.toHaveProperty('capture');
    expectTypeOf(view).not.toHaveProperty('setReplicaJd');
    expectTypeOf(view).not.toHaveProperty('addPhase');
    expectTypeOf(view).not.toHaveProperty('schedule');
    expectTypeOf(view).not.toHaveProperty('setController');
    expectTypeOf(view).not.toHaveProperty('rng');
    expectTypeOf(view.ships).not.toHaveProperty('set');
    expectTypeOf(view.ships).not.toHaveProperty('delete');
    expectTypeOf(view.events).not.toHaveProperty('append');
    expectTypeOf(view.events).not.toHaveProperty('ingest');
  });

  it('projects the live world instead of copying it', () => {
    const world = makeWorld();
    const view: LogisticsView = world;
    const shipId = [...view.ships.keys()][0]!;
    const before = view.jd;
    world.advanceTo(before + 1);
    expect(view.jd).toBeGreaterThan(before);
    expect(view.ships.get(shipId)?.id).toBe(world.ships.get(shipId)?.id);
    expect(view.events.recent(1)[0]?.seq).toBe(world.events.recent(1)[0]?.seq);
  });
});
