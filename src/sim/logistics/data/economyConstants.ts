import type { EconomyConstants } from '../economy/types.ts';

/** Default balance settings for the standard scenario. */
export const ECONOMY_CONSTANTS: EconomyConstants = {
  markets: {
    elasticity: 1,
    priceClampMin: 0.25,
    priceClampMax: 4,
    spread: 0.08,
    /** Days of consumption targeted in normal market stock. */
    bufferDays: 120,
    deepMarketStock: 1_000_000_000,
    /** Settlements stop buying above this multiple of target stock. */
    maxStockMultiple: 3,
    /** Days of output producers keep before stock counts as surplus. */
    producerBufferDays: 15,
    /** Deep market: net tonnes sold that move its price as far as 2× target stock would. */
    deepMarketDepthT: 20_000,
    /** Deep market: days for a trade's price impact to fade. */
    deepMarketRecoveryDays: 90,
    /** Deep market price clamps, as multiples of its reference price. */
    deepPriceClampMin: 0.5,
    deepPriceClampMax: 2,
    /** Earth charter bounty to the origin colony, as a share of base price per tonne sold to Earth. */
    earthExportBounty: 0.2,
    /** Time constant (days) over which a posted price follows the stock curve. */
    priceInertiaDays: 10,
  },
  population: {
    /** Smoothing window for need satisfaction and market flow estimates. */
    satisfactionEmaDays: 30,
    emigrationThreshold: 0.9,
    maxGrowthPerYear: 0.04,
    maxEmigrationPerYear: 0.15,
    workforceFraction: 0.5,
    stipendPerCapitaPerDay: 5,
    /** Extra stipend as a share of the colony's daily output value at base prices. */
    stipendGdpFraction: 0.05,
    /** Treasury per head a colony keeps free of the Earth charter's dividend (credits). */
    dividendFloorPerCapita: 100_000,
    /** Share per year of treasury above that floor the charter takes as a dividend. */
    dividendRatePerYear: 0.5,
    /** Minimum starting stock expressed as days of survival demand. */
    initialReserveDays: 365,
    /** Days over which to spread demand for housing materials. */
    housingDemandDays: 60,
    baselineGrowthWeight: 0.25,
    basicGrowthWeight: 0.4,
    comfortGrowthWeight: 0.35,
    needsPerCapitaPerDay: {
      survival: { water: 0.004, oxygen: 0.0009, food: 0.0015 },
      basic: { medicine: 0.000_005, consumer_goods: 0.0002 },
      comfort: { electronics: 0.000_04 },
    },
    housingBatch: {
      inputs: [
        { good: 'habitat_modules', qty: 40 },
        { good: 'steel', qty: 80 },
        { good: 'machinery', qty: 8 },
      ],
      capacityGainFraction: 0.1,
      occupancyTrigger: 0.85,
    },
  },
  contracts: {
    contractPremium: 0.25,
    /** Post when stock plus inbound falls below this fraction of desired stock. */
    postThreshold: 0.5,
    /** Maximum share of available treasury committed to one survival order. */
    maxTreasuryFraction: 0.5,
    minDeadlineDays: 120,
    deadlineTripMultiple: 3,
    escalationStep: 1.5,
    escalationCap: 8,
    freightFeeMarkup: 1.5,
    /** Floor on estimated haul cost, so short hops are worth a ship. */
    minHaulCost: 50_000,
    /** Share of target stock a source must keep for itself. */
    sourceReserveFraction: 0.5,
    /** Cap on tonnes in a single posted contract. */
    maxContractQtyT: 800,
    /** Lead time assumed when no supplier can be routed. */
    defaultLeadDays: 365,
    shortagePremiumFactor: 2,
    /** Maximum share of funds beyond the survival reserve committed to one non-survival order. */
    nonSurvivalTreasuryFraction: 0.15,
    /** Days of survival imports to reserve at the maximum market price. */
    survivalTreasuryReserveDays: 365,
    /** Share of the reward charged for abandonment or expiry after acceptance. */
    penaltyFraction: 0.1,
    /** A producer posts a sell order for stock above this multiple of its target stock. */
    sellOrderStockMultiple: 2,
    /** Discount on the local ask that a sell order offers carriers. */
    sellOrderDiscount: 0.15,
    /** Smallest sell order worth posting (tonnes). */
    minSellOrderT: 50,
    /** A sell order is posted only if resale beats goods plus haul by this share of the cost. */
    sellOrderMinMargin: 0.15,
  },
  industry: {
    /** Days between a settlement's investment reviews. */
    reviewDays: 30,
    /** Capacity an expansion adds, as a share of the facility's current capacity. */
    expansionFraction: 0.1,
    /** Workforce a new facility is sized for (fewer if fewer are idle). */
    newFacilityWorkers: 100,
    /** Build kit per worker of added capacity (tonnes). */
    kitPerWorker: [
      { good: 'machinery', qty: 1 },
      { good: 'steel', qty: 4 },
    ],
    /** Days over which kit demand is spread, so imports are ordered steadily. */
    kitDemandDays: 60,
    /** A project whose kit hasn't arrived after this many days is dropped. */
    projectTimeoutDays: 730,
    /** Longest acceptable payback of the kit cost from the added margin. */
    maxPaybackDays: 1_095,
    /** Value of output nobody uses locally, as a share of Earth's price (hauling costs). */
    exportNetback: 0.6,
    /** Smoothing period for observed outbound sales and shipments. */
    offtakeMemoryDays: 120,
    /** Outbound stock buffer in full orders, even before the first sale. */
    exportBufferOrders: 4,
    /** Survival production below this multiple of consumption makes life support urgent. */
    survivalMargin: 1.05,
    /** Expand only facilities that run at least this share of capacity. */
    minUtilisation: 0.85,
    /** Machinery each employed worker wears out per day (tonnes). */
    maintenancePerWorkerDay: 0.000_2,
    /** Capacity lost per year by a facility with no maintenance machinery at all. */
    wearPerYear: 0.05,
    /** Facilities never wear below this many batches per day. */
    minRatePerDay: 0.1,
    /** Days of the people's survival needs that industry may not use as inputs. */
    survivalInputReserveDays: 60,
    /** Consecutive idle days before a non-life-support facility is demolished. */
    retireIdleDays: 365,
    /** Utilisation below which a facility counts as idle for retirement. */
    retireUtilisation: 0.05,
    /** Share of a demolished facility's build kit recovered as salvage stock. */
    salvageFraction: 0.5,
  },
  ships: {
    dockingFee: 5_000,
    /** Share of a new ship's price paid to the shipyard settlement; the rest buys Earth-made parts. */
    shipyardShare: 0.5,
    /** Multiplier on base fuel price for emergency refuelling. */
    emergencyFuelFactor: 3,
    /** Share of the ship list price recovered by resale. */
    resaleFraction: 0.6,
  },
  companies: {
    bankruptcyGraceDays: 90,
    entrantDelayDays: 180,
    entrantSeedCash: 300_000_000,
  },
  ai: {
    idleRetryDays: 5,
    jobRetryDays: 2,
    minLoadFraction: 0.05,
    /** Days of upkeep the AI reserves in cash. */
    reserveDays: 30,
    fleetReviewDays: 30,
    /** Trip duration at which the AI applies its full risk discount. */
    riskHorizonDays: 365,
    buyPriceLimitFactor: 1.05,
    preferredGoodWeight: 1.25,
    outerRegionWeight: 1.3,
    beltRegionWeight: 1.2,
    innerRegionWeight: 1.2,
    contractBiasScale: 0.5,
    repositionMarginWeight: 0.7,
    lowCashThresholdFraction: 0.1,
    lowUtilisationThreshold: 0.4,
    shipPurchaseCashFraction: 0.5,
    /** Personality `competitionWeight` when a personality doesn't set one. */
    defaultCompetitionWeight: 0.5,
  },
  nav: {
    /** Hold duration for ascent or descent. */
    surfaceLegDays: 0.25,
    sameBodyDays: 0.5,
    /** Surface ascent/descent delta-v as a multiple of surface circular speed. */
    surfaceDvFactor: 1.2,
    /** Local transfer parking radius as a multiple of body radius. */
    lowOrbitFactor: 1.05,
    /**
     * Fuel price (credits/t) the planner assumes when it weighs a launch window's upkeep days
     * against its propellant (the real price is only known at the departure port).
     */
    planningFuelPrice: 1_000,
    /** Bodies whose atmosphere lets interplanetary arrivals aerobrake (#20). */
    aerobrakeBodies: ['earth', 'mars', 'venus', 'titan'],
    /** Δv (km/s) an aerobraked arrival still needs: trim burns and the landing. */
    aerobrakeKmS: 0.5,
    /** Torch paths bend around a sphere of this radius (AU) about the Sun (inside Mercury). */
    torchSunKeepOutAU: 0.3,
  },
};
