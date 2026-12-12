import { describe, expect, it } from 'vitest';
import { distance, vec3 } from '../../sim/index.ts';
import {
  createWorld,
  DEFAULT_SCENARIO,
  evaluatePlan,
  type LogisticsWorld,
  type Ship,
} from '../../sim/logistics/index.ts';
import { Simulation } from '../../sim/simulation.ts';
import { focusBody, navigateSelectionHistory } from '../../state/actions.ts';
import { useViewStore } from '../../state/viewStore.ts';
import { useSelectionStore } from '../../state/selectionStore.ts';
import {
  cameraTarget,
  entityAnchorBody,
  resolveFocusPosition,
  shipAnchorBody,
  shipPosition,
  type FocusSim,
} from './focus.ts';

/**
 * A focus context backed by a local mutable world. `Simulation.logistics` is a read-only
 * view, so tests that set up ship state drive a world of their own with the sim's ephemeris.
 */
function focusContext(): { ctx: FocusSim; world: LogisticsWorld } {
  const sim = new Simulation({ scenario: DEFAULT_SCENARIO });
  const world = createWorld(DEFAULT_SCENARIO, sim.ephemeris, { controllers: false });
  return { ctx: { ephemeris: sim.ephemeris, clock: sim.clock, logistics: world }, world };
}

describe('resolveFocusPosition', () => {
  it('falls back to the given body for a removed ship', () => {
    const { ctx } = focusContext();
    const out = resolveFocusPosition(
      ctx,
      { kind: 'ship', id: 'ship-does-not-exist' },
      'sun',
      vec3(),
    );
    expect(out).toEqual(ctx.ephemeris.position('sun'));
  });

  it('follows a ship along its plan mid-flight', () => {
    const { ctx, world } = focusContext();
    const ship = [...world.ships.values()].find((s) => s.classId === 'torch-courier')!;
    const company = ship.companyId;
    expect(
      world.issue(company, [{ type: 'PlanAndDispatch', shipId: ship.id, toSiteId: 'mars-colony' }]),
    ).toEqual([true]);
    const mid = (ship.plan!.departJd + ship.plan!.arriveJd) / 2;
    const got = resolveFocusPosition(ctx, { kind: 'ship', id: ship.id }, 'sun', vec3(), mid);
    const want = evaluatePlan(ship.plan!, mid, ctx.ephemeris, vec3());
    expect(distance(got, want)).toBeLessThan(1e-6);
  });
});

describe('ships at a body', () => {
  /** Dispatch some ship whose launch window is still in the future. */
  function waitingShip(): { ctx: FocusSim; world: LogisticsWorld; ship: Ship } {
    const { ctx, world } = focusContext();
    for (const ship of world.ships.values()) {
      if (world.shipClassOf(ship).tier > 2 || ship.state !== 'docked') continue;
      for (const dest of ['mars-colony', 'ceres-colony']) {
        if (ship.siteId === dest) continue;
        const [ok] = world.issue(ship.companyId, [
          { type: 'PlanAndDispatch', shipId: ship.id, toSiteId: dest },
        ]);
        const state: string = ship.state; // mutated by the command
        if (ok && state === 'waiting' && ship.plan!.departJd > world.jd + 1) {
          return { ctx, world, ship };
        }
      }
    }
    throw new Error('no ship with a future launch window');
  }

  it('draws a ship waiting for its launch window at its port, not its departure point', () => {
    const { ctx, world, ship } = waitingShip();
    const body = world.settlements.get(ship.siteId!)!.site.bodyId;
    const got = shipPosition(ctx, ship, ctx.clock.jd, vec3())!;
    expect(distance(got, ctx.ephemeris.position(body))).toBeLessThan(1e-6);
    expect(entityAnchorBody(ctx, { kind: 'ship', id: ship.id })).toBe(body);
  });

  it('puts a ship at its destination once the clock passes its arrival', () => {
    const { ctx, world, ship } = waitingShip();
    const dest = world.settlements.get(ship.plan!.toSiteId)!.site.bodyId;
    const after = ship.plan!.arriveJd + 1;
    expect(shipAnchorBody(ctx, ship, after)).toBe(dest);
    expect(shipAnchorBody(ctx, ship, (ship.plan!.departJd + ship.plan!.arriveJd) / 2)).toBe(null);
  });

  it('centres the camera on the followed entity, else the focused body', () => {
    const ship = { kind: 'ship' as const, id: 'x' };
    expect(cameraTarget(true, ship, 'mars')).toBe(ship);
    expect(cameraTarget(false, ship, 'mars')).toEqual({ kind: 'body', id: 'mars' });
    expect(cameraTarget(true, null, 'mars')).toEqual({ kind: 'body', id: 'mars' });
  });
});

describe('selection history', () => {
  it('restores the camera focus on body entries while navigating mixed history', () => {
    const selection = useSelectionStore.getInitialState();
    const view = useViewStore.getInitialState();
    useSelectionStore.setState(selection);
    useViewStore.setState(view);
    try {
      focusBody('earth');
      focusBody('mars');
      navigateSelectionHistory('back');
      expect(useViewStore.getState().focusId).toBe('earth');
      navigateSelectionHistory('forward');
      expect(useViewStore.getState().focusId).toBe('mars');

      const ship = { kind: 'ship' as const, id: 'A' };
      selection.select(ship);
      selection.setFollow(true);
      navigateSelectionHistory('back');
      expect(useSelectionStore.getState()).toMatchObject({
        selected: { kind: 'body', id: 'mars' },
        follow: false,
      });
      expect(useViewStore.getState().focusId).toBe('mars');
      navigateSelectionHistory('forward');
      expect(useSelectionStore.getState().selected).toEqual(ship);
      expect(useViewStore.getState().focusId).toBe('mars');
    } finally {
      useSelectionStore.setState(selection);
      useViewStore.setState(view);
    }
  });

  it('behaves like browser back/forward', () => {
    const s = useSelectionStore.getState();
    const ref = (id: string) => ({ kind: 'ship' as const, id });
    s.select(ref('A'));
    s.select(ref('B'));
    s.select(ref('C'));
    useSelectionStore.getState().back();
    expect(useSelectionStore.getState().selected).toEqual(ref('B'));
    useSelectionStore.getState().forward();
    expect(useSelectionStore.getState().selected).toEqual(ref('C'));
    useSelectionStore.getState().back();
    useSelectionStore.getState().select(ref('D'));
    expect(useSelectionStore.getState().future).toEqual([]);
    useSelectionStore.getState().back();
    expect(useSelectionStore.getState().selected).toEqual(ref('B'));
  });
});
