/* @vitest-environment happy-dom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary.tsx';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ErrorBoundary', () => {
  it('catches errors, recovers via Retry button, and resets on resetKey change', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    let shouldThrow = true;
    function Bomb({ name }: { name: string }) {
      if (shouldThrow) throw new Error('boom');
      return <p>{name}</p>;
    }

    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <ErrorBoundary label="ledger" resetKey="a">
            <Bomb name="ok" />
          </ErrorBoundary>,
        ),
      );
      expect(container.textContent).toContain('The ledger hit an error.');
      const retry = container.querySelector<HTMLButtonElement>('button')!;
      expect(retry.textContent).toBe('Retry');

      shouldThrow = false;
      act(() => retry.click());
      expect(container.textContent).toBe('ok');

      // Trip again and verify resetKey change clears the error without clicking Retry.
      shouldThrow = true;
      act(() =>
        root.render(
          <ErrorBoundary label="ledger" resetKey="b">
            <Bomb name="recovered" />
          </ErrorBoundary>,
        ),
      );
      expect(container.textContent).toContain('The ledger hit an error.');

      shouldThrow = false;
      act(() =>
        root.render(
          <ErrorBoundary label="ledger" resetKey="c">
            <Bomb name="recovered" />
          </ErrorBoundary>,
        ),
      );
      expect(container.textContent).toBe('recovered');
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
