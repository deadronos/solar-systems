import type { WorldSnapshot } from './createWorld.ts';

export const SAVE_FORMAT = 'solar-systems-save' as const;
export const SAVE_VERSION = 1 as const;
const SUPPORTED_SNAPSHOT_VERSION = 1;

export interface SaveMetadata {
  name: string;
  /** ISO-8601 timestamp when the save was created. */
  savedAt: string;
  seed: number;
  jd: number;
  ships: number;
  companies: number;
  settlements: number;
}

export interface SaveFile {
  format: typeof SAVE_FORMAT;
  version: typeof SAVE_VERSION;
  metadata: SaveMetadata;
  snapshot: WorldSnapshot;
}

export type ParseSaveResult = { ok: true; save: SaveFile } | { ok: false; error: string };

/** Wrap a detached `WorldSnapshot` in a versioned save-file envelope with display metadata. */
export function createSaveFile(
  snapshot: WorldSnapshot,
  name: string,
  savedAt = new Date().toISOString(),
): SaveFile {
  const cleanName = name.trim() || `Seed ${snapshot.config.seed}`;
  return {
    format: SAVE_FORMAT,
    version: SAVE_VERSION,
    metadata: {
      name: cleanName,
      savedAt,
      seed: snapshot.config.seed,
      jd: snapshot.world.jd,
      ships: snapshot.world.ships.length,
      companies: snapshot.world.companies.length,
      settlements: snapshot.world.settlements.length,
    },
    snapshot: structuredClone(snapshot),
  };
}

/** Serialize a save file into compact JSON. */
export function serializeSaveFile(save: SaveFile): string {
  return JSON.stringify(save);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

function isPairArray(v: unknown, checkValue: (item: unknown) => boolean): boolean {
  if (!Array.isArray(v)) return false;
  for (const entry of v) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    if (typeof entry[0] !== 'string' || !checkValue(entry[1])) return false;
  }
  return true;
}

function validateConfig(config: unknown): string | null {
  if (!isRecord(config)) return 'Corrupt save: missing scenario config.';
  if (!isFiniteNumber(config.seed) || !Number.isSafeInteger(config.seed)) {
    return 'Corrupt save: invalid scenario seed.';
  }
  if (!isFiniteNumber(config.startJd)) return 'Corrupt save: invalid scenario start date.';
  for (const key of [
    'goods',
    'recipes',
    'settlements',
    'shipClasses',
    'personalities',
    'companies',
  ] as const) {
    if (!Array.isArray(config[key])) return `Corrupt save: missing scenario "${key}" table.`;
  }
  if (!isRecord(config.constants)) return 'Corrupt save: missing scenario constants.';
  for (const [section, value] of Object.entries(config.constants)) {
    if (!isRecord(value)) return `Corrupt save: invalid constants section "${section}".`;
  }
  return null;
}

function validateWorld(world: unknown): string | null {
  if (!isRecord(world)) return 'Corrupt save: missing world state.';
  if (!isFiniteNumber(world.jd)) return 'Corrupt save: invalid world date.';
  if (!isPairArray(world.ids, isFiniteNumber)) return 'Corrupt save: invalid ID counter table.';
  if (!isPairArray(world.rngs, isFiniteNumber)) return 'Corrupt save: invalid RNG state table.';
  if (!isRecord(world.scheduler) || !Array.isArray(world.scheduler.heap)) {
    return 'Corrupt save: invalid scheduler state.';
  }
  if (!isFiniteNumber(world.scheduler.nextSeq)) {
    return 'Corrupt save: invalid scheduler sequence counter.';
  }
  if (!isRecord(world.events)) return 'Corrupt save: missing event log.';
  if (!isNonNegInt(world.events.count) || !isFiniteNumber(world.events.hash)) {
    return 'Corrupt save: invalid event log counters.';
  }
  if (!Array.isArray(world.events.ring)) return 'Corrupt save: invalid event ring buffer.';
  if (!isPairArray(world.events.byEntity, Array.isArray)) {
    return 'Corrupt save: invalid per-entity event history.';
  }
  if (world.events.retired !== undefined && !isPairArray(world.events.retired, isFiniteNumber)) {
    return 'Corrupt save: invalid retired event index.';
  }
  if (world.nav !== null && !isRecord(world.nav)) {
    return 'Corrupt save: invalid navigation cache.';
  }
  if (
    !isPairArray(
      world.settlements,
      (s) => isRecord(s) && (s.treasury === null || isFiniteNumber(s.treasury)),
    )
  ) {
    return 'Corrupt save: invalid settlements table.';
  }
  if (!isPairArray(world.companies, isRecord)) return 'Corrupt save: invalid companies table.';
  if (!isPairArray(world.ships, isRecord)) return 'Corrupt save: invalid ships table.';
  if (!isPairArray(world.contracts, isRecord)) return 'Corrupt save: invalid contracts table.';
  if (world.ledger !== undefined) {
    if (!isRecord(world.ledger)) return 'Corrupt save: invalid money ledger.';
    for (const [k, v] of Object.entries(world.ledger)) {
      if (!isFiniteNumber(v)) return `Corrupt save: invalid ledger entry "${k}".`;
    }
  }
  return null;
}

function validateStats(stats: unknown): string | null {
  if (!isRecord(stats)) return 'Corrupt save: missing stats state.';
  if (!isPairArray(stats.series, Array.isArray)) return 'Corrupt save: invalid stats series.';
  if (!isPairArray(stats.versions, isFiniteNumber)) return 'Corrupt save: invalid stats versions.';
  if (!isFiniteNumber(stats.todayVolume) || !isFiniteNumber(stats.tradeVolume365)) {
    return 'Corrupt save: invalid trade volume stats.';
  }
  if (!Array.isArray(stats.window) || !stats.window.every(isFiniteNumber)) {
    return 'Corrupt save: invalid trade volume window.';
  }
  if (!isPairArray(stats.flows, isFiniteNumber)) return 'Corrupt save: invalid trade flows.';
  if (!isPairArray(stats.lastDeparture, (v) => typeof v === 'string')) {
    return 'Corrupt save: invalid departure history.';
  }
  return null;
}

function validateMetadata(metadata: unknown): string | null {
  if (!isRecord(metadata)) return 'Corrupt save: missing metadata.';
  if (typeof metadata.name !== 'string') return 'Corrupt save: invalid save name.';
  if (typeof metadata.savedAt !== 'string') return 'Corrupt save: invalid save timestamp.';
  if (!isFiniteNumber(metadata.seed) || !isFiniteNumber(metadata.jd)) {
    return 'Corrupt save: invalid metadata seed or date.';
  }
  if (
    !isNonNegInt(metadata.ships) ||
    !isNonNegInt(metadata.companies) ||
    !isNonNegInt(metadata.settlements)
  ) {
    return 'Corrupt save: invalid metadata entity counts.';
  }
  return null;
}

/**
 * Parse and strictly validate a save JSON string or object.
 * Never throws: returns `{ ok: false, error }` with a human-readable reason for corrupt or
 * incompatible saves.
 */
export function parseSaveFile(raw: string | unknown): ParseSaveResult {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim().length === 0) {
      return { ok: false, error: 'Invalid save file: file is empty.' };
    }
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'Invalid save file: not valid JSON.' };
    }
  }
  if (!isRecord(data)) {
    return { ok: false, error: 'Invalid save file: expected a JSON object.' };
  }
  if (data.format !== SAVE_FORMAT) {
    return {
      ok: false,
      error: 'Incompatible save file: unrecognized format.',
    };
  }
  if (data.version !== SAVE_VERSION) {
    return {
      ok: false,
      error: `Incompatible save version: expected ${SAVE_VERSION}, got ${String(data.version)}.`,
    };
  }
  const metaErr = validateMetadata(data.metadata);
  if (metaErr) return { ok: false, error: metaErr };

  const snapshot = data.snapshot;
  if (!isRecord(snapshot)) return { ok: false, error: 'Corrupt save: missing world snapshot.' };
  if (snapshot.version !== SUPPORTED_SNAPSHOT_VERSION) {
    return {
      ok: false,
      error: `Incompatible snapshot version: expected ${SUPPORTED_SNAPSHOT_VERSION}, got ${String(snapshot.version)}.`,
    };
  }
  const configErr = validateConfig(snapshot.config);
  if (configErr) return { ok: false, error: configErr };
  const worldErr = validateWorld(snapshot.world);
  if (worldErr) return { ok: false, error: worldErr };
  const statsErr = validateStats(snapshot.stats);
  if (statsErr) return { ok: false, error: statsErr };

  const runner = snapshot.controllerRunner;
  if (runner !== null) {
    if (!isRecord(runner)) return { ok: false, error: 'Corrupt save: invalid controller state.' };
    if (!isPairArray(runner.pending, Array.isArray)) {
      return { ok: false, error: 'Corrupt save: invalid pending controller wakeups.' };
    }
    if (!isPairArray(runner.brains, isRecord)) {
      return { ok: false, error: 'Corrupt save: invalid AI state.' };
    }
  }

  return { ok: true, save: data as unknown as SaveFile };
}
