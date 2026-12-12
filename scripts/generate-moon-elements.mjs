#!/usr/bin/env node
/**
 * Regenerate the J2000 elements of the major moons from JPL Horizons.
 *
 * Runtime stays offline: this is development tooling. It writes
 * `src/sim/data/moonElements.ts`, which is committed; nothing here ships.
 *
 *   node scripts/generate-moon-elements.mjs
 *
 * Horizons query, once per moon (target/center in `MOONS` below):
 *
 *   https://ssd.jpl.nasa.gov/api/horizons.api
 *     format=text  COMMAND='501'  CENTER='500@599'  EPHEM_TYPE='VECTORS'
 *     OBJ_DATA='NO'  MAKE_EPHEM='YES'  REF_PLANE='ECLIPTIC'  REF_SYSTEM='J2000'
 *     TIME_TYPE='TDB'  VEC_CORR='NONE'  OUT_UNITS='KM-S'  CAL_TYPE='GREGORIAN'
 *
 *   - VEC_TABLE='2', TLIST='2451545.0'                 → J2000 state for the elements
 *   - VEC_TABLE='2', START_TIME='2000-01-01', STEP_SIZE='30 d', STOP_TIME='2060-01-01'
 *                                                    → series for the secular rates
 *   - VEC_TABLE='1', TLIST=four epochs                → vectors to score the rate choice
 *
 * The J2000 state vector (position + velocity) is rotated from the J2000 ecliptic into the
 * parent's equator frame with the same `equatorialToEcliptic` the runtime uses, then converted
 * to osculating Kepler elements with μ = GM(parent) + GM(moon). Sidereal periods are inputs
 * (the catalog's), not taken from the Horizons table, whose `P` is anomalistic. Secular node
 * and apsis rates are least-squares slopes of the unwrapped osculating angles over the series;
 * a rate is kept only when propagating the runtime model with it lowers the worst residual
 * against Horizons. That is why Triton, which is near-circular and retrograde, gets none: its
 * periapsis is undefined, and a nodal rate makes the fit worse.
 */
import { writeFileSync } from 'node:fs';
import { PLANETS } from '../src/sim/data/planets.ts';
import { elementsAt } from '../src/sim/orbits/models.ts';
import { positionFromElements } from '../src/sim/orbits/kepler.ts';
import { equatorialToEcliptic, poleToEcliptic } from '../src/sim/orbits/frames.ts';
import { cross, distance, length, transform, vec3 } from '../src/sim/math/vec3.ts';

const HORIZONS = 'https://ssd.jpl.nasa.gov/api/horizons.api';
const J2000 = 2_451_545.0;
const DEG = Math.PI / 180;

/** Regression epochs (JD TDB): J2000, 2020-01-01, the 2040 scenario start, 2060-01-01. */
const EPOCHS = [
  ['J2000', 2_451_545.0],
  ['2020', 2_458_849.5],
  ['2040', 2_466_154.5],
  ['2060', 2_473_459.5],
];

/**
 * Catalog inputs, not Horizons outputs: GM (km³/s²) for the osculating conversion and the
 * existing sidereal period (days), kept from `moons.ts`/IAU. The current JPL table's `P` is
 * anomalistic and must not replace these.
 */
const MOONS = [
  { id: 'io', target: 501, parent: 'jupiter', center: 599, gm: 5_959.9, period: '1.769_137_786' },
  {
    id: 'europa',
    target: 502,
    parent: 'jupiter',
    center: 599,
    gm: 3_202.7,
    period: '3.551_181_041',
  },
  {
    id: 'ganymede',
    target: 503,
    parent: 'jupiter',
    center: 599,
    gm: 9_887.8,
    period: '7.154_552_96',
  },
  {
    id: 'callisto',
    target: 504,
    parent: 'jupiter',
    center: 599,
    gm: 7_179.3,
    period: '16.689_018_4',
  },
  { id: 'titan', target: 606, parent: 'saturn', center: 699, gm: 8_978.1, period: '15.945_448' },
  {
    id: 'triton',
    target: 801,
    parent: 'neptune',
    center: 899,
    gm: 1_420.6,
    period: '5.876_854_07',
  },
];

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/** Query the Horizons text API and return its body. */
async function horizons(params) {
  const query = new URLSearchParams({ format: 'text', ...params });
  const response = await fetch(`${HORIZONS}?${query}`);
  if (!response.ok) throw new Error(`Horizons ${response.status}: ${await response.text()}`);
  const text = await response.text();
  if (!text.includes('$$SOE')) throw new Error(`Horizons returned no ephemeris:\n${text}`);
  return text;
}

/** Rows of `{ jd, r, v }` from a VECTORS response; `v` is null for VEC_TABLE='1'. */
function parseVectors(text) {
  const rows = [];
  const hasVelocity = text.includes('VX=');
  let jd = Number.NaN;
  let r = null;
  for (const line of text.split('\n')) {
    const epoch = line.match(/^([\d.]+) = A\.D\./);
    if (epoch) jd = Number(epoch[1]);
    const position = line.match(/X =\s*([-\d.E+]+) Y =\s*([-\d.E+]+) Z =\s*([-\d.E+]+)/);
    if (position && !line.includes('VX')) {
      r = vec3(Number(position[1]), Number(position[2]), Number(position[3]));
    }
    const velocity = line.match(/VX=\s*([-\d.E+]+) VY=\s*([-\d.E+]+) VZ=\s*([-\d.E+]+)/);
    if (velocity && r) {
      rows.push({ jd, r, v: vec3(Number(velocity[1]), Number(velocity[2]), Number(velocity[3])) });
      r = null;
    } else if (r && !hasVelocity) {
      rows.push({ jd, r, v: null });
      r = null;
    }
  }
  return rows;
}

/** out = Mᵀ·v: a vector from the ecliptic into the equator frame whose columns are M. */
function intoEquatorFrame(m, v) {
  return vec3(
    m[0] * v.x + m[3] * v.y + m[6] * v.z,
    m[1] * v.x + m[4] * v.y + m[7] * v.z,
    m[2] * v.x + m[5] * v.y + m[8] * v.z,
  );
}

/** Osculating Kepler elements from a relative state vector (km, km/s), μ in km³/s². */
function elementsFromState(r, v, mu) {
  const rn = length(r);
  const h = cross(vec3(), r, v);
  const hn = length(h);
  const n = cross(vec3(), vec3(0, 0, 1), h);
  const nn = length(n);
  const eVec = vec3(
    ((dot(v, v) - mu / rn) * r.x - dot(r, v) * v.x) / mu,
    ((dot(v, v) - mu / rn) * r.y - dot(r, v) * v.y) / mu,
    ((dot(v, v) - mu / rn) * r.z - dot(r, v) * v.z) / mu,
  );
  const e = length(eVec);
  const a = -mu / (2 * (dot(v, v) / 2 - mu / rn));
  const i = Math.acos(Math.max(-1, Math.min(1, h.z / hn)));
  const Omega = Math.atan2(n.y, n.x);
  const varpi = Math.atan2(eVec.y, eVec.x);
  const nHat = nn > 0 ? vec3(n.x / nn, n.y / nn, n.z / nn) : vec3(1, 0, 0);
  const eHat = e > 0 ? vec3(eVec.x / e, eVec.y / e, eVec.z / e) : nHat;
  let omega = Math.acos(Math.max(-1, Math.min(1, dot(nHat, eHat))));
  if (eHat.z < 0) omega = 2 * Math.PI - omega;
  const rHat = vec3(r.x / rn, r.y / rn, r.z / rn);
  let nu = Math.acos(Math.max(-1, Math.min(1, dot(eHat, rHat))));
  if (dot(r, v) < 0) nu = 2 * Math.PI - nu;
  const E =
    2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  return { a, e, i, Omega, omega, M: E - e * Math.sin(E), varpi };
}

/** Unwrap an angle series (radians) so successive samples differ by less than π. */
function unwrap(angles) {
  const out = [angles[0]];
  for (let k = 1; k < angles.length; k++) {
    let delta = angles[k] - out[k - 1];
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;
    out.push(out[k - 1] + delta);
  }
  return out;
}

/** Least-squares slope of y against x. */
function slope(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let num = 0;
  let den = 0;
  for (let k = 0; k < n; k++) {
    num += (xs[k] - mx) * (ys[k] - my);
    den += (xs[k] - mx) ** 2;
  }
  return num / den;
}

/** Position (ecliptic km) of the runtime mean-elements model at `jd`. */
function modelPosition(moon, elements, rates, jd, frame) {
  const orbit = {
    kind: 'meanElements',
    epochJd: J2000,
    aKm: elements.a,
    e: elements.e,
    iDeg: elements.i / DEG,
    OmegaDeg: elements.Omega / DEG,
    omegaDeg: elements.omega / DEG,
    M0Deg: elements.M / DEG,
    periodDays: Number(moon.period.replaceAll('_', '')),
    ...rates,
  };
  return transform(vec3(), frame, positionFromElements(elementsAt(orbit, jd), vec3()));
}

function pole(parentId) {
  const planet = PLANETS.find((p) => p.id === parentId);
  if (!planet?.rotation || !('poleRaDeg' in planet.rotation)) {
    throw new Error(`No IAU pole for "${parentId}"`);
  }
  return poleToEcliptic(planet.rotation.poleRaDeg, planet.rotation.poleDecDeg);
}

const frames = new Map(MOONS.map((m) => [m.parent, equatorialToEcliptic(pole(m.parent))]));
const parentGm = new Map(
  MOONS.map((m) => [m.parent, PLANETS.find((p) => p.id === m.parent)?.gm ?? 0]),
);

const results = [];
for (const moon of MOONS) {
  const frame = frames.get(moon.parent);
  const mu = parentGm.get(moon.parent) + moon.gm;
  const common = {
    COMMAND: `'${moon.target}'`,
    CENTER: `'500@${moon.center}'`,
    EPHEM_TYPE: `'VECTORS'`,
    OBJ_DATA: `'NO'`,
    MAKE_EPHEM: `'YES'`,
    REF_PLANE: `'ECLIPTIC'`,
    REF_SYSTEM: `'J2000'`,
    TIME_TYPE: `'TDB'`,
    VEC_CORR: `'NONE'`,
    OUT_UNITS: `'KM-S'`,
    CAL_TYPE: `'GREGORIAN'`,
  };

  console.log(`${moon.id}: querying Horizons…`);
  // Sequential on purpose: one query at a time is friendlier to the Horizons API.
  // eslint-disable-next-line no-await-in-loop
  const stateText = await horizons({
    ...common,
    TLIST: `'${J2000}'`,
    TLIST_TYPE: `'JD'`,
    VEC_TABLE: `'2'`,
  });
  const state = parseVectors(stateText)[0];
  const elements = elementsFromState(
    intoEquatorFrame(frame, state.r),
    intoEquatorFrame(frame, state.v),
    mu,
  );

  // eslint-disable-next-line no-await-in-loop
  const seriesText = await horizons({
    ...common,
    START_TIME: `'2000-01-01'`,
    STOP_TIME: `'2060-01-01'`,
    STEP_SIZE: `'30 d'`,
    VEC_TABLE: `'2'`,
  });
  const series = parseVectors(seriesText).map((row) => ({
    jd: row.jd,
    r: row.r,
    el: elementsFromState(intoEquatorFrame(frame, row.r), intoEquatorFrame(frame, row.v), mu),
  }));
  const ts = series.map((row) => row.jd - series[0].jd);
  const nodeDot = slope(ts, unwrap(series.map((row) => row.el.Omega)));
  const varpiDot = slope(ts, unwrap(series.map((row) => row.el.varpi)));
  const fit = { OmegaRateDegPerDay: nodeDot / DEG, omegaRateDegPerDay: (varpiDot - nodeDot) / DEG };

  // eslint-disable-next-line no-await-in-loop
  const epochText = await horizons({
    ...common,
    TLIST: EPOCHS.map(([, jd]) => `'${jd}'`).join(' '),
    TLIST_TYPE: `'JD'`,
    VEC_TABLE: `'1'`,
  });
  const epochVectors = parseVectors(epochText).map((row) => row.r);

  const candidates = [
    ['none', {}],
    ['node', { OmegaRateDegPerDay: fit.OmegaRateDegPerDay }],
    ['apsis', { omegaRateDegPerDay: fit.omegaRateDegPerDay }],
    ['both', fit],
  ].map(([name, rates]) => {
    const residuals = EPOCHS.map(([, jd], k) =>
      Math.hypot(
        ...['x', 'y', 'z'].map(
          (axis) => modelPosition(moon, elements, rates, jd, frame)[axis] - epochVectors[k][axis],
        ),
      ),
    );
    return { name, rates, worst: Math.max(...residuals), residuals };
  });
  const best = candidates.reduce((a, b) => (b.worst < a.worst ? b : a));
  const none = candidates[0];
  const chosen = best.worst < none.worst * 0.95 ? best : none;

  results.push({ moon, elements, rates: chosen.rates, epochVectors });
  const seriesWorst = Math.max(
    ...series.map((row) =>
      distance(modelPosition(moon, elements, chosen.rates, row.jd, frame), row.r),
    ),
  );
  console.log(
    `${moon.id}: periods ${EPOCHS.map(([name], k) => `${name} ${none.residuals[k].toFixed(0)}`).join(' ')}` +
      ` → ${chosen.name} ${EPOCHS.map(([name], k) => `${name} ${chosen.residuals[k].toFixed(0)}`).join(' ')}` +
      ` (rates Ω̇=${chosen.rates.OmegaRateDegPerDay?.toFixed(6) ?? '–'} ω̇=${chosen.rates.omegaRateDegPerDay?.toFixed(6) ?? '–'} deg/day)` +
      `, series max ${seriesWorst.toFixed(0)} km`,
  );
}

/** Fixed-decimals number with `_` separators in the integer part and no trailing zeros. */
function number(value, digits) {
  const text = Math.abs(value)
    .toFixed(digits)
    .replace(/\.?0+$/, '');
  const [whole, fraction] = text.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '_');
  const sign = value < 0 ? '-' : '';
  return fraction === undefined ? sign + grouped : `${sign}${grouped}.${fraction}`;
}

const entries = results
  .map(({ moon, elements, rates }) => {
    const el = [
      number(elements.a, 1),
      number(elements.e, 7),
      number(elements.i / DEG, 6),
      number(elements.omega / DEG, 6),
      number(elements.Omega / DEG, 6),
      number(elements.M / DEG, 6),
      moon.period,
    ].join(', ');
    const rateLines = [
      rates.OmegaRateDegPerDay === undefined
        ? ''
        : `    OmegaRateDegPerDay: ${number(rates.OmegaRateDegPerDay, 9)},`,
      rates.omegaRateDegPerDay === undefined
        ? ''
        : `    omegaRateDegPerDay: ${number(rates.omegaRateDegPerDay, 9)},`,
    ]
      .filter(Boolean)
      .join('\n');
    return `  ${moon.id}: {\n    el: [${el}],${rateLines ? `\n${rateLines}` : ''}\n  },`;
  })
  .join('\n');

const output = `// Generated by scripts/generate-moon-elements.mjs from JPL Horizons. Do not edit by hand.
//
// J2000 osculating elements of the major moons, in each parent's equator frame: x is the
// ascending node of the parent's equator on the J2000 ecliptic, z is the IAU pole (see
// \`equatorialToEcliptic\` in \`src/sim/orbits/frames.ts\`). Epoch J2000, JD 2451545.0 TDB.
// \`el\` is [a (km), e, i (deg), ω (deg), Ω (deg), M0 (deg), sidereal period (days)].
// Rates are secular node/apsis rates (deg/day) fitted from Horizons, kept only where they
// lower the residual: Triton has none (near-circular and retrograde, so the apsis is
// undefined and the nodal rate makes the fit worse).

/** Elements and optional secular rates for one moon, at J2000. */
export interface GeneratedMoonElements {
  /** [a (km), e, i (deg), ω (deg), Ω (deg), M0 (deg), sidereal period (days)] */
  el: readonly [number, number, number, number, number, number, number];
  /** Secular nodal rate (deg/day). Negative = regression. */
  OmegaRateDegPerDay?: number;
  /** Secular rate of the argument of periapsis (deg/day). */
  omegaRateDegPerDay?: number;
}

export const HORIZONS_MOON_ELEMENTS = {
${entries}
} as const satisfies Record<string, GeneratedMoonElements>;
`;

writeFileSync(new URL('../src/sim/data/moonElements.ts', import.meta.url), output);
console.log(`\nWrote src/sim/data/moonElements.ts (${results.length} moons).`);
console.log('\nRegression rows for src/sim/sim.test.ts (JD TDB, parent-relative, km):');
for (const { moon, epochVectors } of results) {
  epochVectors.forEach((v, k) => {
    console.log(
      `    ['${moon.id}', ${EPOCHS[k][0]}, ${Math.round(v.x)}, ${Math.round(v.y)}, ${Math.round(v.z)}],`,
    );
  });
}
