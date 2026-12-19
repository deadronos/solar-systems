import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useSimulation } from '../../render/index.ts';
import {
  DEFAULT_SCENARIO,
  createSaveFile,
  parseSaveFile,
  type WorldSnapshot,
} from '../../sim/logistics/index.ts';
import { formatJdDate } from '../format.ts';
import {
  deleteSlot,
  downloadSaveFile,
  listSaveSlots,
  loadFromSlot,
  saveToSlot,
  type SaveSlotId,
  type SaveSlotSummary,
} from './saveStorage.ts';

export interface SavesDialogProps {
  onClose: () => void;
  onLoadSnapshot: (snapshot: WorldSnapshot) => void;
  onNewWorld: (seed: number) => void;
}

function formatSavedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

/** Modal dialog for save slots (localStorage), JSON import/export, and seeded new worlds. */
export function SavesDialog({ onClose, onLoadSnapshot, onNewWorld }: SavesDialogProps) {
  const sim = useSimulation();
  const titleId = useId();
  const nameInputId = useId();
  const seedInputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const [slots, setSlots] = useState<SaveSlotSummary[]>(() => listSaveSlots());
  const [saveName, setSaveName] = useState('');
  const [seedText, setSeedText] = useState(() => String(sim.seed ?? DEFAULT_SCENARIO.seed));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const refreshSlots = () => setSlots(listSaveSlots());

  const captureSave = async () => {
    const snapshot = await sim.snapshot();
    const defaultName = `${formatJdDate(snapshot.world.jd).date} (seed ${snapshot.config.seed})`;
    return createSaveFile(snapshot, saveName.trim() || defaultName);
  };

  const handleSaveSlot = async (slot: SaveSlotSummary) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const save = await captureSave();
      const result = saveToSlot(slot.id, save);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      refreshSlots();
      setSaveName('');
      setStatus(`Saved "${save.metadata.name}" to ${slot.label}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture world state.');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadSlot = (slot: SaveSlotSummary) => {
    setError(null);
    setStatus(null);
    const parsed = loadFromSlot(slot.id);
    if (!parsed.ok) {
      setError(parsed.error);
      refreshSlots();
      return;
    }
    try {
      onLoadSnapshot(parsed.save.snapshot);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load save.');
    }
  };

  const handleExportSlot = (slot: SaveSlotSummary) => {
    setError(null);
    setStatus(null);
    const parsed = loadFromSlot(slot.id);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    downloadSaveFile(parsed.save);
    setStatus(`Exported ${slot.label}.`);
  };

  const handleDeleteSlot = (slotId: SaveSlotId, label: string) => {
    setError(null);
    setStatus(null);
    const res = deleteSlot(slotId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    refreshSlots();
    setStatus(`Deleted ${label}.`);
  };

  const handleExportCurrent = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const save = await captureSave();
      downloadSaveFile(save);
      setStatus(`Exported "${save.metadata.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export world state.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const text = await file.text();
      const parsed = parseSaveFile(text);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      onLoadSnapshot(parsed.save.snapshot);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read save file.');
    } finally {
      setBusy(false);
    }
  };

  const handleRandomSeed = () => {
    setError(null);
    const next = Math.floor(Math.random() * 999_999) + 1;
    setSeedText(String(next));
  };

  const handleNewWorld = () => {
    setError(null);
    setStatus(null);
    const trimmed = seedText.trim();
    const parsed = Number(trimmed);
    if (trimmed.length === 0 || !Number.isSafeInteger(parsed)) {
      setError('Seed must be a whole integer.');
      return;
    }
    try {
      onNewWorld(parsed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start new world.');
    }
  };

  const currentSeed = sim.seed ?? DEFAULT_SCENARIO.seed;

  return createPortal(
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="panel saves-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="saves-dialog__header">
          <div>
            <h2 id={titleId}>Saves &amp; World</h2>
            <p className="muted saves-dialog__subtitle">
              {formatJdDate(sim.clock.jd).date} · Seed {currentSeed}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="saves-dialog__close"
            onClick={onClose}
            aria-label="Close saves dialog"
          >
            ×
          </button>
        </header>

        {error && (
          <div className="saves-dialog__alert" role="alert">
            {error}
          </div>
        )}
        {status && (
          <div className="saves-dialog__status" role="status" aria-live="polite">
            {status}
          </div>
        )}

        <section className="saves-dialog__section" aria-label="Browser save slots">
          <div className="saves-dialog__section-head">
            <h3>Save slots</h3>
            <label htmlFor={nameInputId} className="sr-only">
              Save label
            </label>
            <input
              id={nameInputId}
              type="text"
              className="saves-dialog__input"
              placeholder="Optional save name"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              maxLength={60}
            />
          </div>
          <ul className="saves-slots">
            {slots.map((slot) => (
              <li key={slot.id} className="saves-slot">
                <div className="saves-slot__info">
                  <div className="saves-slot__title">
                    <span className="saves-slot__label">{slot.label}</span>{' '}
                    {slot.metadata ? (
                      <strong>{slot.metadata.name}</strong>
                    ) : slot.error ? (
                      <span className="down">Corrupt save</span>
                    ) : (
                      <span className="muted">Empty</span>
                    )}
                  </div>
                  {slot.metadata && (
                    <div className="muted saves-slot__meta">
                      {formatJdDate(slot.metadata.jd).date} · seed {slot.metadata.seed} ·{' '}
                      {slot.metadata.ships} ships · {formatSavedAt(slot.metadata.savedAt)}
                    </div>
                  )}
                  {slot.error && <div className="down saves-slot__meta">{slot.error}</div>}
                </div>
                <div className="saves-slot__actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveSlot(slot)}
                    aria-label={slot.metadata ? `Overwrite ${slot.label}` : `Save to ${slot.label}`}
                  >
                    {slot.metadata ? 'Overwrite' : 'Save'}
                  </button>
                  <button
                    type="button"
                    disabled={busy || (!slot.metadata && !slot.error)}
                    onClick={() => handleLoadSlot(slot)}
                    aria-label={`Load ${slot.label}`}
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    disabled={busy || !slot.metadata}
                    onClick={() => handleExportSlot(slot)}
                    aria-label={`Export ${slot.label}`}
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    disabled={busy || (!slot.metadata && !slot.error)}
                    onClick={() => handleDeleteSlot(slot.id, slot.label)}
                    aria-label={`Delete ${slot.label}`}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="saves-dialog__section" aria-label="Import and export JSON save file">
          <h3>File</h3>
          <div className="saves-dialog__row">
            <button type="button" disabled={busy} onClick={() => void handleExportCurrent()}>
              {busy ? 'Saving…' : 'Export JSON'}
            </button>
            <button type="button" disabled={busy} onClick={() => fileInputRef.current?.click()}>
              Import JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              aria-label="Import save JSON file"
              onChange={(e) => void handleImportFile(e)}
            />
          </div>
        </section>

        <section className="saves-dialog__section" aria-label="New world with custom seed">
          <h3>New world</h3>
          <div className="saves-dialog__row">
            <label htmlFor={seedInputId} className="muted">
              Seed
            </label>
            <input
              id={seedInputId}
              type="number"
              step={1}
              className="saves-dialog__input saves-dialog__seed"
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
            />
            <button type="button" disabled={busy} onClick={handleRandomSeed}>
              Random
            </button>
            <button
              type="button"
              className="topbar__action"
              disabled={busy}
              onClick={handleNewWorld}
            >
              New world
            </button>
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}
