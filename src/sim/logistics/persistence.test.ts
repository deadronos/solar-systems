import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG } from '../data/catalog.ts';
import { Ephemeris } from '../world/ephemeris.ts';
import { START_JD } from './core/time.ts';
import { createWorld, restoreWorld, snapshotWorld } from './createWorld.ts';
import { DEFAULT_SCENARIO, withSeed } from './data/scenario.ts';
import {
  SAVE_FORMAT,
  SAVE_VERSION,
  createSaveFile,
  parseSaveFile,
  serializeSaveFile,
} from './persistence.ts';

const eph = () => new Ephemeris(DEFAULT_CATALOG);

describe('persistence save format', () => {
  it(
    'round-trips a mid-run world through JSON and continues with identical events and state',
    {
      timeout: 60_000,
    },
    () => {
      const scenario = withSeed(DEFAULT_SCENARIO, 7777);
      const original = createWorld(scenario, eph(), { controllers: true });
      original.advanceTo(START_JD + 365);

      const save = createSaveFile(
        snapshotWorld(original),
        'Year 1 checkpoint',
        '2026-12-19T12:00:00Z',
      );
      expect(save.format).toBe(SAVE_FORMAT);
      expect(save.version).toBe(SAVE_VERSION);
      expect(save.metadata.seed).toBe(7777);
      expect(save.metadata.jd).toBe(original.jd);
      expect(save.metadata.name).toBe('Year 1 checkpoint');
      expect(save.metadata.ships).toBe(original.ships.size);
      expect(save.metadata.companies).toBe(original.companies.size);
      expect(save.metadata.settlements).toBe(original.settlements.size);

      const json = serializeSaveFile(save);
      const parsed = parseSaveFile(json);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const restored = restoreWorld(parsed.save.snapshot, eph());
      expect(restored.events.hash()).toBe(original.events.hash());

      original.advanceTo(START_JD + 730);
      restored.advanceTo(START_JD + 730);

      expect(restored.events.hash()).toBe(original.events.hash());
      expect(restored.events.recent(30)).toEqual(original.events.recent(30));
      expect(restored.settlements).toEqual(original.settlements);
      expect(restored.ships).toEqual(original.ships);
      expect(restored.companies).toEqual(original.companies);
      expect(restored.contracts).toEqual(original.contracts);
      expect(restored.stats?.delta(new Map())).toEqual(original.stats?.delta(new Map()));
    },
  );

  it('rejects empty, invalid JSON, wrong format, and incompatible versions', () => {
    const world = createWorld(DEFAULT_SCENARIO, eph());
    const valid = createSaveFile(snapshotWorld(world), 'test');

    expect(parseSaveFile('')).toEqual({
      ok: false,
      error: 'Invalid save file: file is empty.',
    });
    expect(parseSaveFile('{not json')).toEqual({
      ok: false,
      error: 'Invalid save file: not valid JSON.',
    });
    expect(parseSaveFile('[]')).toEqual({
      ok: false,
      error: 'Invalid save file: expected a JSON object.',
    });
    expect(parseSaveFile({ ...valid, format: 'other-app' })).toEqual({
      ok: false,
      error: 'Incompatible save file: unrecognized format.',
    });
    expect(parseSaveFile({ ...valid, version: 99 })).toEqual({
      ok: false,
      error: 'Incompatible save version: expected 1, got 99.',
    });
    expect(parseSaveFile({ ...valid, snapshot: { ...valid.snapshot, version: 2 } })).toEqual({
      ok: false,
      error: 'Incompatible snapshot version: expected 1, got 2.',
    });
  });

  it('rejects corrupt nested fields cleanly', () => {
    const world = createWorld(DEFAULT_SCENARIO, eph());
    const valid = createSaveFile(snapshotWorld(world), 'test');

    const badSeed = structuredClone(valid);
    badSeed.snapshot.config.seed = 12.5;
    expect(parseSaveFile(badSeed).ok).toBe(false);

    const badTreasury = structuredClone(valid);
    (badTreasury.snapshot.world.settlements[0]![1] as { treasury: unknown }).treasury = 'lots';
    expect(parseSaveFile(badTreasury)).toEqual({
      ok: false,
      error: 'Corrupt save: invalid settlements table.',
    });

    const missingStats = structuredClone(valid) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    delete missingStats.snapshot!.stats;
    expect(parseSaveFile(missingStats)).toEqual({
      ok: false,
      error: 'Corrupt save: missing stats state.',
    });

    const badRunner = structuredClone(valid);
    badRunner.snapshot.controllerRunner = { pending: 'nope' as never, brains: [] };
    expect(parseSaveFile(badRunner)).toEqual({
      ok: false,
      error: 'Corrupt save: invalid pending controller wakeups.',
    });

    const badLedger = structuredClone(valid);
    badLedger.snapshot.world.ledger = { stipend: Number.NaN } as never;
    expect(parseSaveFile(badLedger).ok).toBe(false);
  });

  it('validates seeds in withSeed and defaults empty save names', () => {
    const world = createWorld(DEFAULT_SCENARIO, eph());
    const save = createSaveFile(snapshotWorld(world), '   ');
    expect(save.metadata.name).toBe(`Seed ${DEFAULT_SCENARIO.seed}`);

    expect(withSeed(DEFAULT_SCENARIO, 42).seed).toBe(42);
    expect(() => withSeed(DEFAULT_SCENARIO, Number.NaN)).toThrow(/integer/i);
    expect(() => withSeed(DEFAULT_SCENARIO, 3.14)).toThrow(/integer/i);
  });
});
