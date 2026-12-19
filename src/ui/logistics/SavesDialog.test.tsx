/* @vitest-environment happy-dom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SimulationProvider } from '../../render/SimulationContext.tsx';
import { Simulation } from '../../sim/index.ts';
import {
  DEFAULT_SCENARIO,
  createSaveFile,
  snapshotWorld,
  createWorld,
} from '../../sim/logistics/index.ts';
import { Ephemeris } from '../../sim/world/ephemeris.ts';
import { DEFAULT_CATALOG } from '../../sim/data/catalog.ts';
import { useSelectionStore } from '../../state/selectionStore.ts';
import { Hud } from '../Hud.tsx';
import { deleteSlot, listSaveSlots, loadFromSlot, saveToSlot } from './saveStorage.ts';

function memoryStorage(throwOnSet?: Error): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      if (throwOnSet) throw throwOnSet;
      map.set(k, v);
    },
  };
}

afterEach(() => {
  localStorage.clear();
  useSelectionStore.setState({
    selected: null,
    history: [],
    future: [],
    follow: false,
    companyFilter: null,
    hoveredShip: null,
  });
  vi.unstubAllGlobals();
});

describe('saveStorage', () => {
  it('saves, lists, loads and deletes slots in storage', () => {
    const storage = memoryStorage();
    const world = createWorld(DEFAULT_SCENARIO, new Ephemeris(DEFAULT_CATALOG));
    const save = createSaveFile(snapshotWorld(world), 'Alpha');

    expect(saveToSlot('slot-1', save, storage)).toEqual({ ok: true });
    const slots = listSaveSlots(storage);
    expect(slots[0]?.metadata?.name).toBe('Alpha');
    expect(slots[1]?.metadata).toBeNull();

    const loaded = loadFromSlot('slot-1', storage);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.save.metadata.seed).toBe(DEFAULT_SCENARIO.seed);

    expect(deleteSlot('slot-1', storage)).toEqual({ ok: true });
    expect(listSaveSlots(storage)[0]?.metadata).toBeNull();
  });

  it('reports storage quota errors and corrupt slots cleanly', () => {
    const quotaErr = new DOMException('Quota exceeded', 'QuotaExceededError');
    const full = memoryStorage(quotaErr);
    const world = createWorld(DEFAULT_SCENARIO, new Ephemeris(DEFAULT_CATALOG));
    const save = createSaveFile(snapshotWorld(world), 'Big');

    const res = saveToSlot('slot-1', save, full);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/storage is full/i);

    const corrupt = memoryStorage();
    corrupt.setItem('solar-systems:save:v1:slot-2', '{bad json');
    const slots = listSaveSlots(corrupt);
    expect(slots[1]?.metadata).toBeNull();
    expect(slots[1]?.error).toMatch(/not valid json/i);
  });
});

describe('SavesDialog via Hud TopBar', () => {
  it('saves to a slot, loads it back, starts a seeded world, and closes on Escape', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const sim = new Simulation({ scenario: DEFAULT_SCENARIO });
    const onLoadSnapshot = vi.fn();
    const onNewWorld = vi.fn();
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      await act(async () => {
        useSelectionStore.getState().select({ kind: 'body', id: 'earth' });
        root.render(
          <SimulationProvider sim={sim}>
            <Hud onLoadSnapshot={onLoadSnapshot} onNewWorld={onNewWorld} />
          </SimulationProvider>,
        );
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.topbar__action--saves')).not.toBeNull();
      });

      const savesBtn = container.querySelector<HTMLButtonElement>('.topbar__action--saves')!;
      expect(savesBtn).not.toBeNull();
      act(() => savesBtn.click());

      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();

      // Save to Slot 1.
      const saveSlot1 = document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Save to Slot 1"]',
      )!;
      await act(async () => {
        saveSlot1.click();
        await Promise.resolve();
      });
      expect(document.body.querySelector('[role="status"]')?.textContent).toMatch(/Slot 1/);

      // Start new world with invalid seed shows alert.
      const seedInput = document.body.querySelector<HTMLInputElement>('input[type="number"]')!;
      const newWorldBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === 'New world',
      )!;
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(seedInput, '12.5');
        seedInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => newWorldBtn.click());
      expect(document.body.querySelector('[role="alert"]')?.textContent).toMatch(/whole integer/i);
      expect(onNewWorld).not.toHaveBeenCalled();

      // Valid seed calls onNewWorld and closes dialog.
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(seedInput, '9001');
        seedInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => newWorldBtn.click());
      expect(onNewWorld).toHaveBeenCalledWith(9001);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Re-open, load Slot 1.
      act(() => savesBtn.click());
      const loadSlot1 = document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Load Slot 1"]',
      )!;
      act(() => loadSlot1.click());
      expect(onLoadSnapshot).toHaveBeenCalledTimes(1);
      expect(onLoadSnapshot.mock.calls[0]![0].config.seed).toBe(DEFAULT_SCENARIO.seed);

      // Re-open and press Escape — closes dialog without clearing HUD selection.
      act(() => savesBtn.click());
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(useSelectionStore.getState().selected).toEqual({ kind: 'body', id: 'earth' });
    } finally {
      act(() => root.unmount());
      container.remove();
      sim.dispose();
    }
  });
});
