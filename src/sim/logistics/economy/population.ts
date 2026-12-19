import type { LogisticsWorld } from '../core/world.ts';
import { addDemand } from './markets.ts';
import { creditSettlement, external } from './money.ts';
import type { NeedTier, Settlement } from './types.ts';

const TIERS: NeedTier[] = ['survival', 'basic', 'comfort'];

/**
 * Consume needs, update satisfaction, grow or shrink population (no deaths: people leave),
 * expand housing, collect the Earth charter stipend.
 */
export function runPopulation(s: Settlement, world: LogisticsWorld, dtDays: number): void {
  if (s.isDeepMarket) return;
  const c = world.constants.population;
  const pop = s.population;
  // The charter stipend: per head, plus a share of the colony's output value (GDP).
  let gdpPerDay = 0;
  for (const g of world.config.goods) gdpPerDay += s.market[g.id].productionPerDay * g.basePrice;
  const stipend = (c.stipendPerCapitaPerDay * pop + c.stipendGdpFraction * gdpPerDay) * dtDays;
  external(world, 'stipend', stipend);
  creditSettlement(world, s, stipend);
  // Dividend: the charter takes a share of money a small colony cannot put to work (#127).
  const spare = s.treasury - s.committed - c.dividendFloorPerCapita * pop;
  if (spare > 0) {
    const dividend = spare * Math.min(1, (c.dividendRatePerYear * dtDays) / 365.25);
    external(world, 'dividend', -dividend);
    creditSettlement(world, s, -dividend);
  }
  if (pop <= 0) return;

  const k = Math.min(1, dtDays / c.satisfactionEmaDays);
  for (const tier of TIERS) {
    const needs = c.needsPerCapitaPerDay[tier];
    let fracMin = 1;
    let fracSum = 0;
    let n = 0;
    for (const [good, perCapita] of Object.entries(needs) as [
      keyof Settlement['market'],
      number,
    ][]) {
      const required = pop * perCapita * dtDays;
      if (required <= 0) continue;
      const e = s.market[good];
      const used = Math.min(e.stock, required);
      e.stock -= used;
      addDemand(s, good, required);
      const f = used / required;
      fracMin = Math.min(fracMin, f);
      fracSum += f;
      n++;
    }
    const fulfilled = tier === 'survival' ? fracMin : n > 0 ? fracSum / n : 1;
    s.satisfaction[tier] += (fulfilled - s.satisfaction[tier]) * k;
  }

  // Growth / emigration (per year → per tick).
  const { survival, basic, comfort } = s.satisfaction;
  let rate: number;
  if (survival < c.emigrationThreshold) {
    rate = (-c.maxEmigrationPerYear * (c.emigrationThreshold - survival)) / c.emigrationThreshold;
  } else {
    rate =
      c.maxGrowthPerYear *
      (c.baselineGrowthWeight + c.basicGrowthWeight * basic + c.comfortGrowthWeight * comfort);
  }
  let next = pop * (1 + (rate * dtDays) / 365.25);
  next = Math.min(Math.max(next, 0), Math.max(s.housingCapacity, 0));
  s.population = next;

  const milestone = Math.floor(next / 10_000);
  if (milestone > s.lastMilestone) {
    world.events.append(world.jd, {
      type: 'PopulationMilestone',
      settlementId: s.id,
      population: milestone * 10_000,
    });
  }
  s.lastMilestone = milestone;

  const short = survival < c.emigrationThreshold;
  if (short !== s.inShortage) {
    s.inShortage = short;
    world.events.append(world.jd, {
      type: short ? 'Shortage' : 'ShortageResolved',
      settlementId: s.id,
      tier: 'survival',
    });
  }

  // Housing expansion.
  const hb = c.housingBatch;
  if (s.housingCapacity > 0 && next / s.housingCapacity > hb.occupancyTrigger) {
    for (const i of hb.inputs) addDemand(s, i.good, (i.qty * dtDays) / c.housingDemandDays);
    if (hb.inputs.every((i) => s.market[i.good].stock >= i.qty)) {
      for (const i of hb.inputs) s.market[i.good].stock -= i.qty;
      // Life support for new districts is an investment like any other (#14).
      s.housingCapacity *= 1 + hb.capacityGainFraction;
      world.events.append(world.jd, {
        type: 'HousingExpanded',
        settlementId: s.id,
        capacity: Math.round(s.housingCapacity),
      });
    }
  }
}
