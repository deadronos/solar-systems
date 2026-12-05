import { Group, PointsMaterial } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { disposeShipBatch, ensureShipBatch } from './ShipLayer.tsx';

describe('ShipLayer batch lifecycle', () => {
  it('lazily creates the batch, recreates after StrictMode cleanup, and disposes on grow', () => {
    const group = new Group();

    const first = ensureShipBatch(null, group, 10);
    expect(group.children).toEqual([first.points]);

    const firstGeoDispose = vi.spyOn(first.points.geometry, 'dispose');
    const firstMatDispose = vi.spyOn(first.points.material as PointsMaterial, 'dispose');

    // Simulates React StrictMode unmount cleanup.
    const cleared = disposeShipBatch(first);
    expect(cleared).toBeNull();
    expect(group.children).toEqual([]);
    expect(firstGeoDispose).toHaveBeenCalledTimes(1);
    expect(firstMatDispose).toHaveBeenCalledTimes(1);

    // Simulates next frame after StrictMode remount: creates a fresh, undisposed batch.
    const second = ensureShipBatch(cleared, group, 10);
    expect(second.points).not.toBe(first.points);
    expect(group.children).toEqual([second.points]);

    const secondGeoDispose = vi.spyOn(second.points.geometry, 'dispose');
    const secondMatDispose = vi.spyOn(second.points.material as PointsMaterial, 'dispose');

    // Growing past initial capacity (256) swaps in a larger batch and disposes the old one.
    const grown = ensureShipBatch(second, group, 300);
    expect(grown).toBe(second);
    expect(grown.points.geometry.attributes.position!.count).toBe(512);
    expect(group.children).toEqual([grown.points]);
    expect(secondGeoDispose).toHaveBeenCalledTimes(1);
    expect(secondMatDispose).toHaveBeenCalledTimes(1);

    disposeShipBatch(grown);
  });
});
