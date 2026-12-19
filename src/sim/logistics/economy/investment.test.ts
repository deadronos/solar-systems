import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG } from '../../data/catalog.ts';
import { Ephemeris } from '../../world/ephemeris.ts';
import type { LogisticsEvent } from '../core/events.ts';
import { START_JD } from '../core/time.ts';
import { createWorld } from '../createWorld.ts';
import { DEFAULT_SCENARIO } from '../data/scenario.ts';
import { SETTLEMENTS } from '../data/settlements.ts';
import { outputValue } from './investment.ts';
import { industrialStockLimit, recordOfftake, updateMarket } from './markets.ts';
import { runProduction } from './production.ts';
import { ledgerTotal, moneySupply } from './money.ts';
import type { ScenarioConfig, SettlementDef } from './types.ts';

const eph = new Ephemeris(DEFAULT_CATALOG);
const C = DEFAULT_SCENARIO.constants;
const earth = SETTLEMENTS.find((s) => s.isDeepMarket)!;

/** A mining colony with plenty of idle workers, money and build materials in stock. */
const colony = (over: Partial<SettlementDef> = {}): SettlementDef => ({
  id: 'col',
  name: 'Colony',
  description: '',
  site: { bodyId: 'mars', kind: 'surface' },
  population: 10_000,
  housingCapacity: 20_000,
  facilities: [{ recipeId: 'mine_ore', maxRatePerDay: 100 }],
  initialStock: { water: 1e6, oxygen: 1e6, food: 1e6, machinery: 10_000, steel: 100_000 },
  treasury: 500_000_000,
  isShipyard: false,
  isDeepMarket: false,
  deposits: ['mine_ore'],
  ...over,
});

const scenario = (s: SettlementDef): ScenarioConfig => ({
  ...DEFAULT_SCENARIO,
  settlements: [earth, s],
  companies: [],
});

function record(w: ReturnType<typeof createWorld>): LogisticsEvent[] {
  const log: LogisticsEvent[] = [];
  w.events.subscribe((e) => log.push(e));
  return log;
}

describe('investment', () => {
  it('picks a project at review time and builds it when the kit is in stock', () => {
    const w = createWorld(scenario(colony()), eph);
    const log = record(w);
    const s = w.settlements.get('col')!;
    const facilities0 = s.facilities.length;
    const capacity0 = s.facilities[0]!.maxRatePerDay;
    w.advanceTo(START_JD + C.industry.reviewDays + 1);
    const decision = log.find((e) => e.type === 'InvestmentDecision');
    const built = log.find((e) => e.type === 'FacilityBuilt');
    expect(decision).toBeDefined();
    expect(built).toBeDefined();
    if (decision?.type !== 'InvestmentDecision' || built?.type !== 'FacilityBuilt') return;
    expect(built.recipeId).toBe(decision.recipeId);
    expect(decision.reason.length).toBeGreaterThan(0);
    // Either a new facility or more capacity for the existing one.
    const grew =
      s.facilities.length > facilities0 || s.facilities[0]!.maxRatePerDay > capacity0 + 1e-9;
    expect(grew).toBe(true);
    expect(s.project).toBeNull();
  });

  it('expands short life support with workers taken from industry', () => {
    // Food is short (12,000 people need 18 t/day; oxygen is made nowhere), water is plentiful
    // locally, and the mine employs every spare worker.
    const w = createWorld(
      scenario(
        colony({
          population: 12_000,
          facilities: [
            { recipeId: 'grow_food', maxRatePerDay: 12 },
            { recipeId: 'harvest_ice', maxRatePerDay: 400 },
            { recipeId: 'melt_ice', maxRatePerDay: 400 },
            { recipeId: 'mine_ore', maxRatePerDay: 20_000 },
          ],
          deposits: ['mine_ore', 'harvest_ice'],
        }),
      ),
      eph,
    );
    const log = record(w);
    const s = w.settlements.get('col')!;
    // A standing buyer clears each batch so the mine stays staffed.
    w.addPhase('ore buyer', () => {
      recordOfftake(w, s, 'ore', s.market.ore.stock);
      s.market.ore.stock = 0;
    });
    w.advanceTo(START_JD + 3 * C.industry.reviewDays + 1);
    expect(w.settlements.get('col')!.idleWorkers ?? 0).toBeLessThan(1);
    const urgent = log.filter(
      (e) => e.type === 'InvestmentDecision' && e.reason.startsWith('life support'),
    );
    expect(urgent.length).toBeGreaterThan(0);
  });

  it('waits for an imported kit, and drops the project after the timeout', () => {
    const w = createWorld(
      scenario(colony({ initialStock: { water: 1e6, oxygen: 1e6, food: 1e6 } })),
      eph,
    );
    const log = record(w);
    w.advanceTo(START_JD + C.industry.reviewDays + 1);
    const s = w.settlements.get('col')!;
    expect(s.project).not.toBeNull();
    // Kit demand drives imports like any other consumption.
    expect(s.market.machinery.consumptionPerDay).toBeGreaterThan(0);
    s.market.machinery.stock = 0;
    s.market.steel.stock = 0;
    const started = s.project!.startedJd;
    // Nobody delivers (no companies, no neighbour), so the project eventually lapses.
    w.advanceTo(started + C.industry.projectTimeoutDays + 1);
    expect(log.some((e) => e.type === 'InvestmentAbandoned')).toBe(true);
  });

  it('builds extraction only on deposits the site has', () => {
    const w = createWorld(scenario(colony({ deposits: [] })), eph);
    const log = record(w);
    w.advanceTo(START_JD + 365);
    const extraction = new Set(
      [...w.recipes.values()].filter((r) => r.inputs.length === 0).map((r) => r.id),
    );
    const built = log.filter((e) => e.type === 'FacilityBuilt' && e.isNew);
    expect(built.length).toBeGreaterThan(0);
    for (const e of built) {
      if (e.type === 'FacilityBuilt') expect(extraction.has(e.recipeId)).toBe(false);
    }
  });
});

describe('maintenance and the life-support reserve', () => {
  it('facilities wear without maintenance machinery and hold with it', () => {
    const w = createWorld(scenario(colony()), eph);
    const s = w.settlements.get('col')!;
    const f = s.facilities[0]!;
    const rate0 = f.maxRatePerDay;
    for (let i = 0; i < 1461; i++) {
      s.market.ore.stock = 0;
      runProduction(s, w, 0.25);
    }
    expect(f.maxRatePerDay).toBe(rate0);
    s.market.machinery.stock = 0;
    for (let i = 0; i < 1461; i++) {
      s.market.machinery.stock = 0;
      s.market.ore.stock = 0;
      runProduction(s, w, 0.25);
    }
    // Wear compounds tick by tick: about e^−wearPerYear after a year.
    expect(f.maxRatePerDay).toBeCloseTo(rate0 * Math.exp(-C.industry.wearPerYear), 1);
  });

  it('industry never draws on the stock life support needs', () => {
    const w = createWorld(
      scenario(
        colony({
          facilities: [{ recipeId: 'water_fuel', maxRatePerDay: 1_000 }],
          initialStock: { oxygen: 1e6, food: 1e6, machinery: 1e4 },
        }),
      ),
      eph,
    );
    const s = w.settlements.get('col')!;
    const reserve =
      s.population *
      (C.population.needsPerCapitaPerDay.survival.water ?? 0) *
      C.industry.survivalInputReserveDays;
    s.market.water.stock = reserve + 10;
    // Made locally, so industry may use it (see the surplus test in economy.test.ts).
    s.market.water.productionPerDay = 1e4;
    const fuel0 = s.market.fuel.stock;
    runProduction(s, w, 0.25);
    expect(s.market.water.stock).toBeCloseTo(reserve, 6);
    expect(s.market.fuel.stock - fuel0).toBeCloseTo(10 / 1.1, 6);
    runProduction(s, w, 0.25);
    expect(s.market.water.stock).toBeCloseTo(reserve, 6);
  });

  describe('output value', () => {
    /** Colony short of fuel: it uses 2 t/day, makes none, and its local price is high. */
    const shortOfFuel = () => {
      const w = createWorld(scenario(colony({ facilities: [] })), eph);
      const s = w.settlements.get('col')!;
      const e = s.market.fuel;
      e.consumptionPerDay = 2;
      e.productionPerDay = 0;
      e.price = 5_000;
      const netback =
        w.settlements.get('earth-exchange')!.market.fuel.price * C.industry.exportNetback;
      return { w, s, netback };
    };

    it('values local use and bounded outbound demand, leaving excess output unvalued', () => {
      const { w, s, netback } = shortOfFuel();
      expect(outputValue(w, s, 'fuel', 1)).toBeCloseTo(5_000, 6);
      const pilot = C.contracts.maxContractQtyT / C.industry.reviewDays;
      expect(outputValue(w, s, 'fuel', 200)).toBeCloseTo((2 * 5_000 + pilot * netback) / 200, 6);
      recordOfftake(w, s, 'fuel', 40 * C.industry.offtakeMemoryDays);
      expect(outputValue(w, s, 'fuel', 200)).toBeCloseTo((2 * 5_000 + 40 * netback) / 200, 6);
      updateMarket(s, w, 0.25);
      expect(s.market.fuel.offtakePerDay).toBeCloseTo(
        40 * (1 - 0.25 / C.industry.offtakeMemoryDays),
      );
    });

    it('allocates observed demand to idle capacity before valuing a second plant', () => {
      const { w, s, netback } = shortOfFuel();
      s.facilities.push({ recipeId: 'water_fuel', maxRatePerDay: 40 });
      s.market.fuel.offtakePerDay = 40;
      expect(outputValue(w, s, 'fuel', 50)).toBeCloseTo((2 * netback) / 50, 6);
      s.market.fuel.stock = industrialStockLimit(w, s.market.fuel) + 1;
      expect(outputValue(w, s, 'fuel', 50)).toBe(0);
    });

    it('throttles industrial production at the stock limit and resumes when stock leaves', () => {
      const w = createWorld(scenario(colony()), eph);
      const s = w.settlements.get('col')!;
      const e = s.market.ore;
      const limit = industrialStockLimit(w, e);
      e.stock = limit - 2;
      runProduction(s, w, 0.25);
      expect(e.stock).toBeCloseTo(limit);
      runProduction(s, w, 0.25);
      expect(e.stock).toBeCloseTo(limit);
      e.stock -= 30;
      runProduction(s, w, 0.25);
      expect(e.stock).toBeGreaterThan(limit - 30);
      expect(e.stock).toBeLessThanOrEqual(limit);
    });
  });

  it('expands upstream harvest_ice for urgent food -> water -> ice even with zero idle workers', () => {
    const w = createWorld(
      scenario(
        colony({
          population: 12_000,
          deposits: ['mine_ore', 'harvest_ice'],
          facilities: [
            { recipeId: 'harvest_ice', maxRatePerDay: 10 },
            { recipeId: 'melt_ice', maxRatePerDay: 10 },
            { recipeId: 'grow_food', maxRatePerDay: 12 },
            { recipeId: 'mine_ore', maxRatePerDay: 20_000 },
          ],
        }),
      ),
      eph,
    );
    const log = record(w);
    const s = w.settlements.get('col')!;
    w.addPhase('ore buyer', () => {
      recordOfftake(w, s, 'ore', s.market.ore.stock);
      s.market.ore.stock = 0;
    });
    w.advanceTo(START_JD + 3 * C.industry.reviewDays + 1);
    expect(s.idleWorkers ?? 0).toBeLessThan(1);
    const started = log.find(
      (e) => e.type === 'InvestmentDecision' && e.recipeId === 'harvest_ice',
    );
    expect(started).toBeDefined();
  });
});

describe('facility retirement (#128)', () => {
  it('demolishes an unprofitable idle facility, salvages build kit, and releases workers', () => {
    const w = createWorld(
      scenario(
        colony({
          facilities: [{ recipeId: 'smelt_steel', maxRatePerDay: 50 }],
          initialStock: { water: 1e6, oxygen: 1e6, food: 1e6, steel: 0, machinery: 0 },
          deposits: [],
        }),
      ),
      eph,
    );
    const log = record(w);
    const supply0 = moneySupply(w);
    const s = w.settlements.get('col')!;
    const recipe = w.recipes.get('smelt_steel')!;
    // Keep ore at zero so the steel mill stays idle; zero steel/machinery prevents new builds.
    const days = C.industry.retireIdleDays + C.industry.reviewDays;
    for (let d = 0; d < days; d++) {
      s.market.ore.stock = 0;
      w.advanceTo(START_JD + d + 1);
    }
    const retired = log.find((e) => e.type === 'FacilityRetired' && e.recipeId === 'smelt_steel');
    expect(retired).toBeDefined();
    expect(s.facilities.some((f) => f.recipeId === 'smelt_steel')).toBe(false);
    if (retired?.type !== 'FacilityRetired') return;
    expect(retired.salvageValue).toBeGreaterThan(0);
    const workers = retired.ratePerDay * recipe.workersPerUnitPerDay;
    const expectedSteel = Math.floor(
      C.industry.kitPerWorker.find((k) => k.good === 'steel')!.qty *
        workers *
        C.industry.salvageFraction,
    );
    const expectedMach = Math.floor(
      C.industry.kitPerWorker.find((k) => k.good === 'machinery')!.qty *
        workers *
        C.industry.salvageFraction,
    );
    expect(s.market.steel.stock).toBeCloseTo(expectedSteel, 5);
    expect(s.market.machinery.stock).toBeCloseTo(expectedMach, 5);
    expect(s.idleWorkers ?? 0).toBeCloseTo(s.population * C.population.workforceFraction, 0);
    expect(moneySupply(w) - supply0).toBeCloseTo(ledgerTotal(w.ledger), 0);
  });

  it('resets idle tracking when a facility resumes running', () => {
    const w = createWorld(
      scenario(
        colony({
          facilities: [{ recipeId: 'smelt_steel', maxRatePerDay: 10 }],
          initialStock: { water: 1e6, oxygen: 1e6, food: 1e6, ore: 0, fuel: 1000, machinery: 1e4 },
          deposits: [],
        }),
      ),
      eph,
    );
    const s = w.settlements.get('col')!;
    const f = s.facilities[0]!;
    f.utilisation = 0;
    f.idleDays = C.industry.retireIdleDays - 1;
    s.market.ore.stock = 100;
    s.market.ore.price = 10;
    s.market.fuel.price = 10;
    s.market.steel.price = 10_000;
    s.market.steel.stock = 0;
    runProduction(s, w, 0.25);
    expect(f.idleDays).toBe(0);
  });

  it('protects life-support facilities and their local upstream inputs from retirement', () => {
    const w = createWorld(
      scenario(
        colony({
          facilities: [
            { recipeId: 'harvest_ice', maxRatePerDay: 10 },
            { recipeId: 'melt_ice', maxRatePerDay: 10 },
            { recipeId: 'grow_food', maxRatePerDay: 10 },
            { recipeId: 'make_fuel', maxRatePerDay: 10 },
          ],
          initialStock: { water: 1e6, oxygen: 1e6, food: 1e6, ice: 1e6, fuel: 1e6, machinery: 1e4 },
          deposits: [],
        }),
      ),
      eph,
    );
    const log = record(w);
    const s = w.settlements.get('col')!;
    for (const f of s.facilities) {
      f.utilisation = 0;
      f.idleDays = C.industry.retireIdleDays + 10;
    }
    w.advanceTo(START_JD + C.industry.reviewDays);
    expect(s.facilities.map((f) => f.recipeId).toSorted()).toEqual([
      'grow_food',
      'harvest_ice',
      'melt_ice',
    ]);
    expect(log.filter((e) => e.type === 'FacilityRetired').map((e) => e.recipeId)).toEqual([
      'make_fuel',
    ]);
  });
});
