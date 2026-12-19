import {
  parseSaveFile,
  serializeSaveFile,
  type ParseSaveResult,
  type SaveFile,
  type SaveMetadata,
} from '../../sim/logistics/index.ts';
import { formatJdDate } from '../format.ts';

export const SAVE_SLOT_IDS = ['slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5'] as const;
export type SaveSlotId = (typeof SAVE_SLOT_IDS)[number];

const INDEX_KEY = 'solar-systems:save-index:v1';
const slotKey = (slotId: string) => `solar-systems:save:v1:${slotId}`;

export interface SaveSlotSummary {
  id: SaveSlotId;
  label: string;
  metadata: SaveMetadata | null;
  error: string | null;
}

type SaveIndex = Partial<Record<SaveSlotId, SaveMetadata>>;

function resolveStorage(explicit?: Storage): Storage | null {
  if (explicit) return explicit;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readIndex(storage: Storage): SaveIndex {
  try {
    const raw = storage.getItem(INDEX_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return parsed as SaveIndex;
  } catch {
    return {};
  }
}

function writeIndex(storage: Storage, index: SaveIndex): void {
  storage.setItem(INDEX_KEY, JSON.stringify(index));
}

function storageErrorMessage(err: unknown): string {
  if (err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22)) {
    return 'Browser storage is full. Export a save to file or delete an older slot.';
  }
  if (err instanceof DOMException && err.name === 'SecurityError') {
    return 'Browser storage is blocked in this context.';
  }
  return err instanceof Error ? err.message : 'Unable to access browser storage.';
}

export function listSaveSlots(explicit?: Storage): SaveSlotSummary[] {
  const storage = resolveStorage(explicit);
  if (!storage) {
    return SAVE_SLOT_IDS.map((id, i) => ({
      id,
      label: `Slot ${i + 1}`,
      metadata: null,
      error: null,
    }));
  }
  const index = readIndex(storage);
  return SAVE_SLOT_IDS.map((id, i) => {
    const label = `Slot ${i + 1}`;
    let raw: string | null = null;
    try {
      raw = storage.getItem(slotKey(id));
    } catch (err) {
      return { id, label, metadata: null, error: storageErrorMessage(err) };
    }
    if (raw === null) return { id, label, metadata: null, error: null };
    const meta = index[id];
    if (
      meta &&
      typeof meta.name === 'string' &&
      typeof meta.savedAt === 'string' &&
      typeof meta.seed === 'number' &&
      typeof meta.jd === 'number'
    ) {
      return { id, label, metadata: meta, error: null };
    }
    const parsed = parseSaveFile(raw);
    if (!parsed.ok) return { id, label, metadata: null, error: parsed.error };
    return { id, label, metadata: parsed.save.metadata, error: null };
  });
}

export function saveToSlot(
  slotId: SaveSlotId,
  save: SaveFile,
  explicit?: Storage,
): { ok: true } | { ok: false; error: string } {
  const storage = resolveStorage(explicit);
  if (!storage) return { ok: false, error: 'Browser storage is unavailable.' };
  const key = slotKey(slotId);
  const previous = storage.getItem(key);
  const index = readIndex(storage);
  try {
    storage.setItem(key, serializeSaveFile(save));
    index[slotId] = save.metadata;
    writeIndex(storage, index);
    return { ok: true };
  } catch (err) {
    // Roll back partial write if updating the index failed.
    try {
      if (previous === null) storage.removeItem(key);
      else storage.setItem(key, previous);
    } catch {
      // Ignore rollback errors.
    }
    return { ok: false, error: storageErrorMessage(err) };
  }
}

export function loadFromSlot(slotId: SaveSlotId, explicit?: Storage): ParseSaveResult {
  const storage = resolveStorage(explicit);
  if (!storage) return { ok: false, error: 'Browser storage is unavailable.' };
  let raw: string | null;
  try {
    raw = storage.getItem(slotKey(slotId));
  } catch (err) {
    return { ok: false, error: storageErrorMessage(err) };
  }
  if (raw === null) return { ok: false, error: 'Save slot is empty.' };
  return parseSaveFile(raw);
}

export function deleteSlot(
  slotId: SaveSlotId,
  explicit?: Storage,
): { ok: true } | { ok: false; error: string } {
  const storage = resolveStorage(explicit);
  if (!storage) return { ok: false, error: 'Browser storage is unavailable.' };
  try {
    storage.removeItem(slotKey(slotId));
    const index = readIndex(storage);
    delete index[slotId];
    writeIndex(storage, index);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: storageErrorMessage(err) };
  }
}

export function saveFilename(metadata: SaveMetadata): string {
  const date = formatJdDate(metadata.jd).date.replaceAll(/[^0-9-]/g, '');
  return `solar-systems-${date || 'save'}-seed${metadata.seed}.json`;
}

export function downloadSaveFile(save: SaveFile): void {
  const json = serializeSaveFile(save);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = saveFilename(save.metadata);
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
