import { describe, expect, it } from 'vitest';
import { AU_KM, DAYS_PER_JULIAN_CENTURY, J2000, SECONDS_PER_DAY } from './constants.ts';
import { cross, DEG, distance, length, sub, vec3, type Vec3 } from './math/vec3.ts';

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
import { elementsAt } from './orbits/models.ts';
import { positionFromElements, solveKepler, wrapPi } from './orbits/kepler.ts';
import { Simulation } from './simulation.ts';
import { SimClock } from './time/clock.ts';
import { dateToJd, jdToDate } from './time/julian.ts';

describe('solveKepler', () => {
  it('satisfies M = E − e sin E across eccentricities', () => {
    for (const e of [0, 0.0167, 0.2, 0.6, 0.9, 0.99]) {
      for (let M = -3; M <= 3; M += 0.37) {
        const E = solveKepler(M, e);
        expect(E - e * Math.sin(E)).toBeCloseTo(M, 10);
      }
    }
  });
});

describe('julian dates', () => {
  it('maps J2000 to 2000-01-01T12:00Z and back', () => {
    expect(jdToDate(J2000).toISOString()).toBe('2000-01-01T12:00:00.000Z');
    expect(dateToJd(new Date('2000-01-01T12:00:00Z'))).toBe(J2000);
  });
});

describe('Ephemeris', () => {
  const sim = new Simulation({ startJd: J2000 });
  const eph = sim.ephemeris;
  const au = (id: string) => {
    const p = eph.position(id);
    return { x: p.x / AU_KM, y: p.y / AU_KM, z: p.z / AU_KM };
  };

  it('places Earth near its known J2000 heliocentric position', () => {
    // JPL Horizons EMB at J2000: x ≈ −0.1771, y ≈ 0.9672 AU.
    const e = au('earth');
    expect(e.x).toBeCloseTo(-0.177, 2);
    expect(e.y).toBeCloseTo(0.967, 2);
    expect(Math.abs(e.z)).toBeLessThan(1e-3);
  });

  it('places Jupiter near its known J2000 heliocentric position', () => {
    // JPL Horizons: (4.001, 2.939, −0.102) AU.
    const j = au('jupiter');
    expect(distance(j, { x: 4.001, y: 2.939, z: -0.102 })).toBeLessThan(0.05);
  });

  it('applies the long-range mean anomaly correction to Jupiter', () => {
    const orbit = eph.get('jupiter').orbit!;
    const jd = J2000 + DAYS_PER_JULIAN_CENTURY;
    // Standish Tables 2a and 2b, evaluated at T = 1.
    const correction =
      -0.00012452 + 0.0606406 * Math.cos(38.35125 * DEG) - 0.35635438 * Math.sin(38.35125 * DEG);
    const meanLongitude = 34.33479152 + 3034.90371757;
    const perihelion = 14.27495244 + 0.18199196;
    expect(elementsAt(orbit, jd).M).toBeCloseTo(
      (meanLongitude - perihelion + correction) * DEG,
      10,
    );
  });

  // JPL Horizons geometric vectors, Sun center (500@10), J2000 ecliptic, JD 2488069.5 TDB.
  it.each([
    ['earth', -23_551_897, 145_213_160, -32_559, 40_000],
    ['mars', 91_203_206, 206_557_598, 2_112_857, 150_000],
    ['jupiter', -803_903_147, -135_906_851, 18_533_339, 2_000_000],
    ['saturn', -1_369_282_077, -460_610_820, 62_567_810, 8_000_000],
    ['neptune', -4_347_198_940, 1_231_964_350, 74_827_976, 10_000_000],
    ['pluto', 5_935_341_284, 3_725_700_243, -2_115_792_370, 12_000_000],
  ])('places %s near its Horizons position in 2100', (id, x, y, z, toleranceKm) => {
    const position = eph.positionAt(id, 2_488_069.5, vec3());
    expect(distance(position, vec3(x, y, z))).toBeLessThan(toleranceKm);
  });

  // JPL Horizons geometric vectors, Moon (301) relative to Earth's centre (500@399).
  // J2000 ecliptic, km, TDB. The 2040 sample is the default scenario start.
  it.each([
    [J2000, -291_608, -274_980, 36_271],
    [2_458_849.5, 390_186, -98_341, -34_450],
    [2_466_154.5, -174_441, 364_285, 25_296],
    [2_473_459.5, -155_876, -356_584, -12_448],
  ])('places the Moon near its Earth-relative Horizons position at JD %s', (jd, x, y, z) => {
    const moon = eph.positionAt('moon', jd, vec3());
    const earth = eph.positionAt('earth', jd, vec3());
    const relative = sub(vec3(), moon, earth);
    expect(distance(relative, vec3(x, y, z))).toBeLessThan(10_000);
  });

  // JPL Horizons geometric vectors, parent-relative, J2000 ecliptic, km, TDB. Targets/centres:
  // Io 501, Europa 502, Ganymede 503, Callisto 504 → 500@599; Titan 606 → 500@699;
  // Triton 801 → 500@899. Query and provenance: scripts/generate-moon-elements.mjs.
  // The budget covers the worst residual over 2000–2060 in a 30-day Horizons sample with
  // headroom. Triton is a documented line item: its near-polar, retrograde plane precesses
  // around Neptune's pole and the model has no inclination rate (docs/agents/orbits.md).
  const MAJOR_MOON_BUDGET_KM: Record<string, number> = {
    io: 1_500,
    europa: 3_500,
    ganymede: 6_000,
    callisto: 7_000,
    titan: 4_500,
    triton: 100_000,
  };
  it.each([
    ['io', J2000, 399_714, 129_267, 10_663],
    ['io', 2_458_849.5, 335_831, -254_694, -4_388],
    ['io', 2_466_154.5, 414_014, 71_815, 8_314],
    ['io', 2_473_459.5, 228_077, 352_385, 15_851],
    ['europa', J2000, -561_244, -356_013, -17_954],
    ['europa', 2_458_849.5, -665_065, -41_867, -15_804],
    ['europa', 2_466_154.5, -595_799, -295_739, -16_051],
    ['europa', 2_473_459.5, -433_834, -503_548, -20_724],
    ['ganymede', J2000, -821_345, -685_389, -34_558],
    ['ganymede', 2_458_849.5, -972_572, -450_279, -30_248],
    ['ganymede', 2_466_154.5, -878_763, -614_459, -37_374],
    ['ganymede', 2_473_459.5, -756_320, -760_889, -39_199],
    ['callisto', J2000, 325_080, 1_852_260, 64_755],
    ['callisto', 2_458_849.5, 1_526_149, -1_084_743, -13_685],
    ['callisto', 2_466_154.5, -1_420_301, -1_253_944, -57_598],
    ['callisto', 2_473_459.5, -920_639, 1_640_938, 37_331],
    ['titan', J2000, -946_803, 766_868, -302_960],
    ['titan', 2_458_849.5, -1_237_874, 216_169, 11_778],
    ['titan', 2_466_154.5, -1_024_974, -587_091, 405_144],
    ['titan', 2_473_459.5, -249_147, -1_062_484, 570_803],
    ['triton', J2000, -205_696, 124_062, 261_001],
    ['triton', 2_458_849.5, -280_072, -7_609, 217_569],
    ['triton', 2_466_154.5, -259_764, 9_504, 241_390],
    ['triton', 2_473_459.5, -240_861, 31_182, 258_557],
  ])('places %s near its Horizons position at JD %s', (id, jd, x, y, z) => {
    const parent = eph.positionAt(eph.get(id).parentId!, jd, vec3());
    const relative = sub(vec3(), eph.positionAt(id, jd, vec3()), parent);
    expect(distance(relative, vec3(x, y, z))).toBeLessThan(MAJOR_MOON_BUDGET_KM[id]!);
  });

  it.each([
    ['earth', 'moon', 4_000, 5_300],
    ['pluto', 'charon', 2_000, 2_300],
  ])('offsets %s from its barycenter with %s', (primary, partner, minKm, maxKm) => {
    const jd = J2000 + 1_234.5;
    const p = eph.positionAt(primary, jd, vec3());
    const m = eph.positionAt(partner, jd, vec3());
    const gmP = eph.get(primary).gm!;
    const gmM = eph.get(partner).gm!;
    // The mass-weighted centre is exactly the barycenter the orbit elements describe.
    const bary = vec3(
      (gmP * p.x + gmM * m.x) / (gmP + gmM),
      (gmP * p.y + gmM * m.y) / (gmP + gmM),
      (gmP * p.z + gmM * m.z) / (gmP + gmM),
    );
    const orbit = positionFromElements(elementsAt(eph.get(primary).orbit!, jd), vec3());
    expect(distance(bary, orbit)).toBeLessThan(1e-3);
    expect(distance(p, orbit)).toBeGreaterThan(minKm);
    expect(distance(p, orbit)).toBeLessThan(maxKm);
  });

  const meridian = (id: string, jd: number) => {
    const o = eph.orientation(id, jd)!;
    const nn = cross(vec3(), o.pole, o.node);
    const c = Math.cos(o.angle);
    const s = Math.sin(o.angle);
    return vec3(c * o.node.x + s * nn.x, c * o.node.y + s * nn.y, c * o.node.z + s * nn.z);
  };
  const angleDeg = (a: Vec3, b: Vec3) =>
    Math.acos(Math.min(1, dot(a, b) / (length(a) * length(b)))) / DEG;

  it.each([
    ['moon', 30],
    ['io', 1],
    ['titan', 1],
  ])('turns synchronous %s to face its parent', (id, maxDeg) => {
    for (const jd of [J2000, J2000 + 3.3, J2000 + 1_000.7]) {
      const toParent = eph.positionAt(eph.get(id).parentId!, jd, vec3());
      const self = eph.positionAt(id, jd, vec3());
      const d = vec3(toParent.x - self.x, toParent.y - self.y, toParent.z - self.z);
      const m = meridian(id, jd);
      // The meridian is the parent direction projected on the equator: off by the latitude only.
      const pole = eph.orientation(id, jd)!.pole;
      expect(Math.abs(angleDeg(m, d) - Math.abs(90 - angleDeg(pole, d)))).toBeLessThan(1e-6);
      expect(angleDeg(m, d)).toBeLessThan(maxDeg);
    }
  });

  it("measures Earth's prime meridian from the IAU node (Greenwich faces the Sun at noon UT)", () => {
    const toSun = eph.positionAt('earth', J2000, vec3());
    toSun.x = -toSun.x;
    toSun.y = -toSun.y;
    toSun.z = -toSun.z;
    // Compare hour angles: project the Sun direction onto the equator (it sits at −23° dec).
    const pole = eph.orientation('earth', J2000)!.pole;
    const k = dot(toSun, pole);
    const onEquator = vec3(toSun.x - k * pole.x, toSun.y - k * pole.y, toSun.z - k * pole.z);
    expect(angleDeg(meridian('earth', J2000), onEquator)).toBeLessThan(2);
  });

  it('keeps moons at their semi-major axis from the parent', () => {
    const rel = length(eph.localPosition('moon'));
    expect(rel).toBeGreaterThan(356_000);
    expect(rel).toBeLessThan(407_000);
    const titanRel = length(eph.localPosition('titan'));
    expect(titanRel / eph.semiMajorAxisKm('titan')).toBeCloseTo(1, 1);
  });

  // The Moon keeps its secular approximation (documented residuals in docs/agents/orbits.md);
  // the major moons have no a/e rates, so their local radius stays on the same ellipse.
  it.each(['moon', 'io', 'europa', 'ganymede', 'callisto', 'titan', 'triton'])(
    'keeps %s within its a(1−e)…a(1+e) envelope',
    (id) => {
      const orbit = eph.get(id).orbit!;
      for (const jd of [J2000, 2_458_849.5, 2_466_154.5, 2_473_459.5]) {
        const el = elementsAt(orbit, jd);
        eph.update(jd);
        const r = length(eph.localPosition(id));
        expect(r).toBeGreaterThan(el.a * (1 - el.e) - 1);
        expect(r).toBeLessThan(el.a * (1 + el.e) + 1);
      }
    },
  );

  // Sidereal periods are inputs: the Horizons table's P is anomalistic (Io 1.762732 d), so a
  // stale copy would drift by ~9 minutes per orbit.
  it.each([
    ['io', 1.769_137_786],
    ['europa', 3.551_181_041],
    ['ganymede', 7.154_552_96],
    ['callisto', 16.689_018_4],
    ['titan', 15.945_448],
    ['triton', 5.876_854_07],
  ])('keeps %s on its sidereal period', (id, days) => {
    expect(eph.orbitalPeriodDays(id)).toBeCloseTo(days, 9);
  });

  // Mean longitude advances one revolution per sidereal period even when node/apsis precess.
  it.each(['io', 'titan', 'moon'])('advances %s mean longitude by 360° per period', (id) => {
    const orbit = eph.get(id).orbit!;
    const period = eph.orbitalPeriodDays(id)!;
    const lambda = (jd: number) => {
      const el = elementsAt(orbit, jd);
      return el.M + el.omega + el.Omega;
    };
    expect(wrapPi(lambda(J2000 + period) - lambda(J2000))).toBeCloseTo(0, 8);
  });

  // Only moons without secular rates return to the same point after one sidereal period:
  // with rates the orbit orientation has moved on (that is the point of the rates).
  it('returns to the same relative position after one orbital period', () => {
    const period = eph.orbitalPeriodDays('triton')!;
    eph.update(J2000);
    const a = { ...eph.localPosition('triton') };
    eph.update(J2000 + period);
    expect(distance(a, eph.localPosition('triton'))).toBeLessThan(1);
  });
});

describe('SimClock', () => {
  it('advances by rate and respects pause', () => {
    const clock = new SimClock(J2000, SECONDS_PER_DAY);
    clock.tick(0.1);
    expect(clock.jd).toBeCloseTo(J2000 + 0.1, 10);
    clock.setPaused(true);
    clock.tick(0.1);
    expect(clock.jd).toBeCloseTo(J2000 + 0.1, 10);
  });
});
