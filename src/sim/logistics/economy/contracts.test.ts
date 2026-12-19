import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG } from '../../data/catalog.ts';
import { Ephemeris } from '../../world/ephemeris.ts';
import { START_JD } from '../core/time.ts';
import { createWorld, restoreWorld, snapshotWorld } from '../createWorld.ts';
import { DEFAULT_SCENARIO } from '../data/scenario.ts';
import { SETTLEMENTS } from '../data/settlements.ts';
import { expireContract, lifeSupportShare } from './contracts.ts';
import { ledgerTotal, moneySupply } from './money.ts';
import { availableFunds, outstanding } from './treasury.ts';
import type { CompanyDef, ScenarioConfig, SettlementDef } from './types.ts';

const eph = new Ephemeris(DEFAULT_CATALOG);
const earth = SETTLEMENTS.find((s) => s.isDeepMarket)!;

const colony = (over: Partial<SettlementDef> = {}): SettlementDef => ({
  id: 'col',
  name: 'Colony',
  description: '',
  site: { bodyId: 'mars', kind: 'surface' },
  population: 10_000,
  housingCapacity: 11_000,
  facilities: [],
  initialStock: { water: 1e5, oxygen: 1e5 },
  treasury: 500_000_000,
  isShipyard: false,
  isDeepMarket: false,
  ...over,
});

const scenario = (settlements: SettlementDef[], companies: CompanyDef[] = []): ScenarioConfig => ({
  ...DEFAULT_SCENARIO,
  settlements,
  companies,
});

/** Colonies start with a year of survival stock; tests empty the food store. */
const starve = (w: ReturnType<typeof createWorld>, id = 'col') => {
  w.settlements.get(id)!.market.food.stock = 0;
  return w;
};

/** Sum owed on a settlement's live contracts (what `committed` must equal). */
const promised = (w: ReturnType<typeof createWorld>, id = 'col') =>
  [...w.contracts.values()]
    .filter((c) => c.settlementId === id && c.status !== 'completed' && c.status !== 'expired')
    .reduce((a, c) => a + outstanding(c), 0);

const open = (w: ReturnType<typeof createWorld>, good: string) =>
  [...w.contracts.values()].filter((c) => c.good === good && c.status === 'open');

describe('contracts', () => {
  it('raises an untaken survival order as the local price climbs, within its budget', () => {
    const w = starve(createWorld(scenario([colony()]), eph));
    w.advanceTo(START_JD + 1);
    const order = open(w, 'food')[0]!;
    const { reward, unitReward } = order;
    expect(unitReward).toBeGreaterThan(0);
    // No carriers: the order stays open while the empty store drives the price up.
    w.advanceTo(START_JD + 20);
    expect(order.status).toBe('open');
    expect(order.reward).toBeGreaterThan(reward * 1.1);
    expect(order.unitReward).toBeGreaterThan(unitReward!);
    expect(order.reward - reward).toBeCloseTo((order.unitReward! - unitReward!) * order.qty, 3);
    expect(w.settlements.get('col')!.committed).toBeCloseTo(promised(w), 3);
  });

  it('a shortage posts one order per good per day until the shortfall is covered', () => {
    const w = starve(createWorld(scenario([colony()]), eph));
    w.advanceTo(START_JD + 1);
    expect(open(w, 'food')).toHaveLength(1);
    expect(open(w, 'food')[0]!.kind).toBe('delivery');
    expect(open(w, 'food')[0]!.qty).toBeLessThanOrEqual(800);
    w.advanceTo(START_JD + 3);
    expect(open(w, 'food')).toHaveLength(3);
    w.advanceTo(START_JD + 40);
    const covered = open(w, 'food').reduce((a, c) => a + c.qty, 0);
    w.advanceTo(START_JD + 45);
    expect(open(w, 'food').reduce((a, c) => a + c.qty, 0)).toBe(covered);
  });

  it('posts an affordable partial food order when the full delivered quote exceeds the budget', () => {
    const config = scenario([earth, colony({ treasury: 400_000 })]);
    config.constants = {
      ...config.constants,
      contracts: { ...config.constants.contracts, freightFeeMarkup: 0.1 },
    };
    const w = starve(createWorld(config, eph));
    const buyer = w.settlements.get('col')!;
    w.advanceTo(START_JD + 1);

    expect(open(w, 'food')).toHaveLength(1);
    const order = open(w, 'food')[0]!;
    expect(order.qty).toBeGreaterThan(0);
    expect(order.qty).toBeLessThan(w.constants.contracts.maxContractQtyT);
    expect(outstanding(order)).toBeLessThanOrEqual(
      buyer.treasury * w.constants.contracts.maxTreasuryFraction,
    );
    expect(buyer.committed).toBeCloseTo(promised(w), 3);
  });

  it('chooses freight from a cheap nearby source, reserving goods and funds until loading', () => {
    const farm = colony({
      id: 'farm',
      name: 'Farm',
      site: { bodyId: 'phobos', kind: 'surface' },
      population: 100,
      facilities: [{ recipeId: 'grow_food', maxRatePerDay: 50 }],
      initialStock: { water: 1e6, oxygen: 1e5, food: 50_000 },
    });
    const company: CompanyDef = {
      id: 't',
      name: 'T',
      color: '#fff',
      personalityId: 'bulk',
      cash: 1e9,
      ships: [{ classId: 'chem-hauler', siteId: 'farm', name: 'x' }],
    };
    const w = starve(createWorld(scenario([earth, colony(), farm], [company]), eph));
    const buyer = w.settlements.get('col')!;
    const pickup = w.settlements.get('farm')!;
    const farmFood0 = pickup.market.food.stock;
    w.advanceTo(START_JD + 1);
    const c = open(w, 'food')[0]!;
    expect(c.kind).toBe('freight');
    expect(c.pickupSettlementId).toBe('farm');
    // Goods are reserved at the pickup; the buyer's escrow and fee are committed, not paid.
    expect(pickup.market.food.stock).toBeLessThan(farmFood0);
    expect(buyer.committed).toBeCloseTo(promised(w), 3);
    expect(buyer.committed).toBeGreaterThanOrEqual(c.escrowCost + c.reward);
    const committed = buyer.committed;
    const buyerCash = buyer.treasury;
    const pickupCash = pickup.treasury;
    const ship = [...w.ships.values()][0]!;
    expect(
      w.issue('t', [
        { type: 'AcceptContract', contractId: c.id, shipId: ship.id },
        { type: 'LoadContractCargo', contractId: c.id },
      ]),
    ).toEqual([true, true]);
    // Loading pays the pickup from the buyer; only the fee stays committed.
    expect(buyer.treasury).toBeCloseTo(buyerCash - c.escrowCost, 3);
    expect(pickup.treasury).toBeCloseTo(pickupCash + c.escrowCost, 3);
    expect(buyer.committed).toBeCloseTo(committed - c.escrowCost, 3);
    expect(buyer.committed).toBeCloseTo(promised(w), 3);
  });

  it('reserves loaded freight through spot sales, snapshot restore and late delivery', () => {
    const farm = colony({
      id: 'farm',
      site: { bodyId: 'phobos', kind: 'surface' },
      population: 100,
      facilities: [{ recipeId: 'grow_food', maxRatePerDay: 50 }],
      initialStock: { water: 1e6, oxygen: 1e5, food: 50_000 },
    });
    const carrier: CompanyDef = {
      id: 't',
      name: 'Carrier',
      color: '#fff',
      personalityId: 'bulk',
      cash: 1e9,
      ships: [{ classId: 'chem-hauler', siteId: 'farm', name: 'Hauler' }],
    };
    const w = starve(createWorld(scenario([earth, colony(), farm], [carrier]), eph));
    w.advanceTo(START_JD + 1);
    const freight = open(w, 'food')[0]!;
    const { id: shipId } = [...w.ships.values()][0]!;
    expect(freight.kind).toBe('freight');
    expect(
      w.issue(carrier.id, [
        { type: 'BuyCargo', shipId, good: 'food', qty: 100, maxPrice: Infinity },
        { type: 'AcceptContract', contractId: freight.id, shipId },
        { type: 'LoadContractCargo', contractId: freight.id },
      ]),
    ).toEqual([true, true, true]);

    // Restore a legacy snapshot whose last-origin tag covers only the carrier's own cargo.
    const snapshot = snapshotWorld(w);
    const savedShip = snapshot.world.ships[0]![1];
    delete savedShip.cargoProvenance;
    savedShip.cargoOrigin = { food: farm.id };
    const restored = restoreWorld(JSON.parse(JSON.stringify(snapshot)), eph);
    const ship = restored.ships.get(shipId)!;
    const pickup = restored.settlements.get(farm.id)!;
    const buyer = restored.settlements.get('col')!;
    const company = restored.companies.get(carrier.id)!;
    pickup.market.food.stock = 0; // Give the pickup room to buy the spot cargo.
    const sell = (qty: number) =>
      restored.issue(carrier.id, [{ type: 'SellCargo', shipId, good: 'food', qty, minPrice: 0 }]);
    const cash = company.cash;
    expect(sell(101)).toEqual([false]);
    expect(restored.events.recent(1)[0]).toMatchObject({
      type: 'CommandRejected',
      reason: 'cargo-reserved',
    });
    expect(ship.cargo.food).toBe(freight.qty + 100);
    expect(pickup.market.food.stock).toBe(0);
    expect(company.cash).toBe(cash);
    expect(sell(90)).toEqual([true]);

    expireContract(restored, freight.id);
    expect(restored.contracts.get(freight.id)).toMatchObject({ status: 'loaded', late: true });
    expect(sell(11)).toEqual([false]);
    expect(sell(5)).toEqual([true]);
    expect(ship.cargo.food).toBe(freight.qty + 5);

    expect(
      restored.issue(carrier.id, [{ type: 'PlanAndDispatch', shipId, toSiteId: buyer.id }]),
    ).toEqual([true]);
    restored.advanceTo(ship.plan!.arriveJd + 0.25);
    const buyerStock = buyer.market.food.stock;
    expect(
      restored.issue(carrier.id, [{ type: 'DeliverContract', contractId: freight.id }]),
    ).toEqual([true]);
    expect(buyer.market.food.stock).toBe(buyerStock + freight.qty);
    expect(ship.cargo.food).toBe(5);
    expect(ship.cargoProvenance?.food?.[0]?.qty).toBeCloseTo(5, 9);
    expect(ship.contractId).toBeNull();
    expect(restored.contracts.get(freight.id)?.status).toBe('completed');
  });

  it('never commits more than the treasury holds and keeps committed funds in reserve', () => {
    // Short of several goods at once, with little money: every order competes for it.
    const w = createWorld(scenario([earth, colony({ treasury: 30_000_000 })]), eph);
    const col = w.settlements.get('col')!;
    for (const g of ['food', 'medicine', 'consumer_goods', 'electronics'] as const) {
      col.market[g].stock = 0;
    }
    w.advanceTo(START_JD + 20);
    const live = [...w.contracts.values()].filter(
      (c) => c.settlementId === 'col' && c.status === 'open',
    );
    expect(live.length).toBeGreaterThan(1);
    expect(col.committed).toBeCloseTo(promised(w), 3);
    expect(col.committed).toBeLessThanOrEqual(col.treasury + 1e-6);
    // The settlement won't buy from traders with money promised to its orders.
    expect(availableFunds(col)).toBeCloseTo(col.treasury - col.committed, 3);
  });

  it('expiry releases the promise and returns reserved freight goods', () => {
    const farm = colony({
      id: 'farm',
      name: 'Farm',
      site: { bodyId: 'phobos', kind: 'surface' },
      population: 100,
      facilities: [{ recipeId: 'grow_food', maxRatePerDay: 50 }],
      initialStock: { water: 1e6, oxygen: 1e5, food: 50_000 },
    });
    const w = starve(createWorld(scenario([earth, colony(), farm]), eph));
    w.advanceTo(START_JD + 1);
    const c = open(w, 'food')[0]!;
    const buyer = w.settlements.get('col')!;
    const pickup = w.settlements.get('farm')!;
    const cash = { buyer: buyer.treasury, pickup: pickup.treasury };
    const reserved = pickup.market.food.stock;
    const committed = buyer.committed;
    // Expire it now (other orders may post meanwhile if we advanced time).
    expireContract(w, c.id);
    expect(c.status).toBe('expired');
    expect(buyer.committed).toBeCloseTo(committed - outstanding({ ...c, status: 'open' }), 3);
    expect(pickup.market.food.stock).toBeCloseTo(reserved + c.qty, 6);
    expect(buyer.treasury).toBe(cash.buyer);
    expect(pickup.treasury).toBe(cash.pickup);
  });

  it('buys directly from a same-body neighbour without a ship', () => {
    const station = colony({
      id: 'station',
      name: 'Station',
      site: { bodyId: 'earth', kind: 'orbit' },
    });
    const w = starve(createWorld(scenario([earth, station]), eph), 'station');
    w.advanceTo(START_JD + 1);
    expect(w.settlements.get('station')!.market.food.stock).toBeGreaterThan(0);
    expect(w.events.recent(100).some((e) => e.type === 'LocalShuttle')).toBe(true);
  });

  it('a broke settlement posts nothing', () => {
    const cfg = scenario([colony({ treasury: 0 })]);
    const w = createWorld(
      {
        ...cfg,
        constants: {
          ...cfg.constants,
          population: { ...cfg.constants.population, stipendPerCapitaPerDay: 0 },
        },
      },
      eph,
    );
    w.advanceTo(START_JD + 1);
    expect([...w.contracts.values()]).toHaveLength(0);
  });

  it('expired accepted contracts emit an event and penalise the carrier', () => {
    const company: CompanyDef = {
      id: 't',
      name: 'T',
      color: '#fff',
      personalityId: 'bulk',
      cash: 1e9,
      ships: [{ classId: 'chem-tug', siteId: 'col', name: 'x' }],
    };
    const w = starve(createWorld(scenario([colony()], [company]), eph));
    w.advanceTo(START_JD + 1);
    const c = open(w, 'food')[0]!;
    const ship = [...w.ships.values()][0]!;
    expect(w.issue('t', [{ type: 'AcceptContract', contractId: c.id, shipId: ship.id }])).toEqual([
      true,
    ]);
    const cash = w.companies.get('t')!.cash;
    w.advanceTo(c.deadlineJd + 1);
    expect(c.status).toBe('expired');
    expect(ship.contractId).toBeNull();
    const ev = w.events.forEntity(c.id, 10).find((e) => e.type === 'ContractExpired');
    expect(ev && ev.type === 'ContractExpired' && ev.penalty).toBeGreaterThan(0);
    expect(w.companies.get('t')!.cash).toBeLessThan(cash);
  });

  it('DeliverContract completes and pays the reward', () => {
    const company: CompanyDef = {
      id: 't',
      name: 'T',
      color: '#fff',
      personalityId: 'bulk',
      cash: 1e9,
      ships: [{ classId: 'chem-tug', siteId: 'col', name: 'x' }],
    };
    const w = starve(createWorld(scenario([colony()], [company]), eph));
    w.advanceTo(START_JD + 1);
    const c = open(w, 'food')[0]!;
    const ship = [...w.ships.values()][0]!;
    ship.cargo.food = c.qty;
    const cash = w.companies.get('t')!.cash;
    const col = w.settlements.get('col')!;
    const committed = col.committed;
    const treasury = col.treasury;
    expect(
      w.issue('t', [
        { type: 'AcceptContract', contractId: c.id, shipId: ship.id },
        { type: 'DeliverContract', contractId: c.id },
      ]),
    ).toEqual([true, true]);
    expect(c.status).toBe('completed');
    expect(w.companies.get('t')!.cash).toBeCloseTo(cash + c.reward, 3);
    expect(col.committed).toBeCloseTo(committed - c.reward, 3);
    expect(col.treasury).toBeCloseTo(treasury - c.reward, 3);
  });

  it('a station sells its surplus straight to the deep market below it', () => {
    const station = colony({
      id: 'station',
      name: 'Station',
      site: { bodyId: 'earth', kind: 'orbit' },
    });
    const w = createWorld(scenario([earth, station]), eph);
    const s = w.settlements.get('station')!;
    const e = s.market.fuel;
    e.productionPerDay = 50;
    e.stock = 100_000;
    const supply0 = moneySupply(w);
    const treasury0 = s.treasury;
    w.advanceTo(START_JD + 1);
    const sale = w.events
      .recent(500)
      .find(
        (x) => x.type === 'LocalShuttle' && x.pickupSettlementId === 'station' && x.good === 'fuel',
      );
    expect(sale).toBeDefined();
    if (sale?.type !== 'LocalShuttle') return;
    expect(sale.settlementId).toBe('earth-exchange');
    expect(e.stock).toBeLessThanOrEqual(100_000 - sale.qty + 1e-6);
    expect(s.treasury).toBeGreaterThan(treasury0);
    expect(moneySupply(w) - supply0).toBeCloseTo(ledgerTotal(w.ledger), 3);
    // No sell order for goods already sold.
    expect(
      open(w, 'fuel').filter((c) => c.kind === 'export' && c.settlementId === 'station'),
    ).toHaveLength(0);
  });

  it("gives only the population's share of a survival good the life-support budget", () => {
    const w = createWorld(scenario([colony()]), eph);
    const s = w.settlements.get('col')!;
    const perCapita = w.constants.population.needsPerCapitaPerDay.survival.water ?? 0;
    const people = s.population * perCapita;
    s.market.water.consumptionPerDay = people;
    expect(lifeSupportShare(w, s, 'water')).toBeCloseTo(1, 6);
    // Industry now uses three times what the people drink.
    s.market.water.consumptionPerDay = 4 * people;
    expect(lifeSupportShare(w, s, 'water')).toBeCloseTo(0.25, 6);
  });

  it('posts an affordable freight contract even when budget is below delivery unitReward', () => {
    const farm = colony({
      id: 'farm',
      name: 'Farm',
      site: { bodyId: 'phobos', kind: 'surface' },
      population: 100,
      facilities: [{ recipeId: 'grow_food', maxRatePerDay: 50 }],
      initialStock: { water: 1e6, oxygen: 1e5, food: 50_000 },
    });
    const buyer = colony({
      site: { bodyId: 'mars', kind: 'orbit' },
      population: 10_000,
      treasury: 400_000,
    });
    const w = starve(
      createWorld(
        {
          ...scenario([earth, buyer, farm]),
          constants: {
            ...DEFAULT_SCENARIO.constants,
            contracts: { ...DEFAULT_SCENARIO.constants.contracts, contractPremium: 100 },
            ships: { ...DEFAULT_SCENARIO.constants.ships, dockingFee: 0 },
          },
        },
        eph,
      ),
    );
    const col = w.settlements.get('col')!;
    w.advanceTo(START_JD + 1);
    const freight = open(w, 'food').find((c) => c.kind === 'freight' && c.settlementId === 'col');
    expect(freight).toBeDefined();
    expect(freight!.qty).toBeGreaterThanOrEqual(1);
    expect(freight!.escrowCost + freight!.reward).toBeLessThanOrEqual(col.treasury + 1e-6);
  });

  it('reprices untaken non-survival delivery orders as local price rises and pauses in shortage', () => {
    const w = createWorld(scenario([colony({ treasury: 500_000_000 })]), eph);
    const col = w.settlements.get('col')!;
    col.market.electronics.stock = 0;
    col.market.electronics.price = w.goods.get('electronics')!.basePrice * 0.5;
    w.advanceTo(START_JD + 1);
    const order = open(w, 'electronics').find((c) => c.kind === 'delivery')!;
    expect(order).toBeDefined();
    const reward0 = order.reward;
    const unit0 = order.unitReward!;

    // Local price climbs while the order remains open (no carriers).
    w.advanceTo(START_JD + 15);
    expect(order.status).toBe('open');
    expect(order.reward).toBeGreaterThan(reward0 * 1.1);
    expect(order.unitReward).toBeGreaterThan(unit0);
    expect(col.committed).toBeCloseTo(promised(w), 3);
    expect(w.events.forEntity(order.id, 20).some((e) => e.type === 'ContractRepriced')).toBe(true);

    // During a survival shortage, non-survival orders stop repricing.
    col.market.food.stock = 0;
    col.satisfaction.survival = 0.5;
    col.inShortage = true;
    const pausedReward = order.reward;
    col.market.electronics.price = w.goods.get('electronics')!.basePrice * 4;
    w.advanceTo(START_JD + 50);
    expect(order.reward).toBe(pausedReward);
    expect(col.committed).toBeCloseTo(promised(w), 3);
  });

  it('bumps haul fees on stale non-survival delivery and freight orders up to the cap', () => {
    // Delivery with a flat local price (already at the cap) still gets periodic fee bumps.
    const w = createWorld(scenario([colony({ treasury: 1_000_000_000 })]), eph);
    const col = w.settlements.get('col')!;
    col.market.electronics.stock = 0;
    col.market.electronics.price = w.goods.get('electronics')!.basePrice * 4;
    w.advanceTo(START_JD + 1);
    const order = open(w, 'electronics').find((c) => c.kind === 'delivery')!;
    expect(order).toBeDefined();
    const reward0 = order.reward;
    const unit0 = order.unitReward!;

    // No bump before 30 days.
    w.advanceTo(START_JD + 25);
    expect(order.reward).toBe(reward0);

    // Keep stock empty so price stays flat at clamp max; haul fee bumps every 30 days.
    w.advanceTo(START_JD + 32);
    expect(order.reward).toBeGreaterThan(reward0);
    expect(order.unitReward).toBe(unit0);
    expect(order.repriceCount).toBe(1);
    expect(col.committed).toBeCloseTo(promised(w), 3);

    // Advance past 3 intervals (capped at 3 bumps).
    w.advanceTo(START_JD + 115);
    expect(order.status).toBe('open');
    expect(order.repriceCount).toBe(3);
    expect(col.committed).toBeCloseTo(promised(w), 3);

    // Freight order also bumps its fee after 30 days without altering escrowCost.
    const farm = colony({
      id: 'farm',
      site: { bodyId: 'phobos', kind: 'surface' },
      population: 100,
      facilities: [{ recipeId: 'make_electronics', maxRatePerDay: 50 }],
      initialStock: { rare_metals: 1e5, steel: 1e5, electronics: 10_000 },
    });
    const wf = createWorld(scenario([earth, colony({ treasury: 1_000_000_000 }), farm]), eph);
    const buyer = wf.settlements.get('col')!;
    buyer.market.electronics.stock = 0;
    wf.advanceTo(START_JD + 1);
    const freight = open(wf, 'electronics').find((c) => c.kind === 'freight')!;
    expect(freight).toBeDefined();
    const fReward0 = freight.reward;
    const fEscrow0 = freight.escrowCost;
    wf.advanceTo(START_JD + 32);
    expect(freight.reward).toBeCloseTo(fReward0 * 1.25, 3);
    expect(freight.escrowCost).toBe(fEscrow0);
    expect(freight.repriceCount).toBe(1);
    expect(buyer.committed).toBeCloseTo(promised(wf), 3);
  });

  it('marks down stale sell orders periodically down to the price floor', () => {
    const sellerDef = colony({
      id: 'seller',
      facilities: [{ recipeId: 'make_fuel', maxRatePerDay: 10 }],
      initialStock: { water: 1e5, oxygen: 1e5, food: 1e5, ice: 1e5, fuel: 20_000 },
    });
    const base = scenario([earth, sellerDef]);
    const w = createWorld(
      {
        ...base,
        constants: {
          ...base.constants,
          contracts: { ...base.constants.contracts, sellOrderMinMargin: -1 },
        },
      },
      eph,
    );
    const seller = w.settlements.get('seller')!;
    w.advanceTo(START_JD + 1);
    const order = open(w, 'fuel').find((c) => c.kind === 'export')!;
    expect(order).toBeDefined();
    const price0 = order.escrowCost;
    const floor =
      w.goods.get('fuel')!.basePrice * w.constants.markets.priceClampMin * 0.5 * order.qty;

    w.advanceTo(START_JD + 25);
    expect(order.escrowCost).toBe(price0);

    w.advanceTo(START_JD + 32);
    expect(order.escrowCost).toBeLessThan(price0);
    expect(order.escrowCost).toBeGreaterThanOrEqual(floor - 1e-6);
    expect(order.repriceCount).toBe(1);
    expect(seller.committed).toBeCloseTo(promised(w, 'seller'), 3);
    expect(w.events.forEntity(order.id, 10).some((e) => e.type === 'ContractRepriced')).toBe(true);

    w.advanceTo(START_JD + 110);
    expect(order.repriceCount).toBe(3);
    expect(order.escrowCost).toBeGreaterThanOrEqual(floor - 1e-6);
    expect(seller.committed).toBeCloseTo(promised(w, 'seller'), 3);
  });

  it('posts a sell order only for goods a carrier could resell at a profit after hauling', () => {
    const outpost = (good: 'water' | 'electronics') =>
      colony({
        id: 'outpost',
        site: { bodyId: 'ceres', kind: 'surface' },
        population: 100,
        facilities: [],
        initialStock: { water: 1e5, oxygen: 1e5, food: 1e5, [good]: 1e6 },
      });
    const sellOrders = (good: 'water' | 'electronics') => {
      const w = createWorld(scenario([earth, outpost(good)]), eph);
      const e = w.settlements.get('outpost')!.market[good];
      e.productionPerDay = 100;
      e.consumptionPerDay = 1;
      e.targetStock = 1_000;
      w.advanceTo(START_JD + 1);
      return open(w, good).filter((c) => c.kind === 'export' && c.settlementId === 'outpost');
    };
    // Haulage from Ceres to Earth dwarfs what a tonne of water is worth; electronics pay.
    expect(sellOrders('water')).toHaveLength(0);
    expect(sellOrders('electronics')).toHaveLength(1);
  });
});
