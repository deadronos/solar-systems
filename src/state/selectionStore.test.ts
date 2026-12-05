import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSelectionStore } from './selectionStore.ts';

afterEach(() => {
  useSelectionStore.setState({
    selected: null,
    history: [],
    future: [],
    follow: false,
    companyFilter: null,
    overlays: { tradeFlows: false, allTrajectories: true, shortages: false, ships: true },
    hoveredShip: null,
  });
});

describe('useSelectionStore', () => {
  it('treats select(null) when already null as a no-op', () => {
    const listener = vi.fn();
    const unsub = useSelectionStore.subscribe(listener);
    useSelectionStore.getState().select(null);
    expect(listener).not.toHaveBeenCalled();
    unsub();
  });

  it('disengages follow when selecting non-followable entities (company/contract)', () => {
    const s = useSelectionStore.getState();
    s.select({ kind: 'ship', id: 'ship-1' });
    s.setFollow(true);
    expect(useSelectionStore.getState().follow).toBe(true);

    useSelectionStore.getState().select({ kind: 'settlement', id: 'gateway' });
    expect(useSelectionStore.getState().follow).toBe(true);

    useSelectionStore.getState().select({ kind: 'company', id: 'co-1' });
    expect(useSelectionStore.getState().follow).toBe(false);
  });

  it('tracks back/forward history across selections', () => {
    const s = useSelectionStore.getState();
    s.select({ kind: 'body', id: 'earth' });
    s.select({ kind: 'body', id: 'mars' });
    useSelectionStore.getState().back();
    expect(useSelectionStore.getState().selected).toEqual({ kind: 'body', id: 'earth' });
    useSelectionStore.getState().forward();
    expect(useSelectionStore.getState().selected).toEqual({ kind: 'body', id: 'mars' });
  });
});
