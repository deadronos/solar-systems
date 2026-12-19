import { useCallback, useState } from 'react';
import {
  LabelOverlay,
  LogisticsOverlay,
  SimulationProvider,
  SolarSystemScene,
} from '../render/index.ts';
import {
  DEFAULT_SCENARIO,
  withFleetSize,
  withSeed,
  type WorldSnapshot,
} from '../sim/logistics/index.ts';
import { Simulation } from '../sim/index.ts';
import { resetForNewWorld } from '../state/actions.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { Hud } from '../ui/Hud.tsx';

function readLaunchOptions() {
  const params = new URLSearchParams(location.search);
  // `?fleet=300` starts with ~300 ships, for rendering and sync benchmarks.
  const fleet = Number(params.get('fleet'));
  const rawSeed = params.get('seed');
  const parsedSeed = rawSeed !== null && rawSeed.trim() !== '' ? Number(rawSeed) : Number.NaN;
  const seed = Number.isSafeInteger(parsedSeed) ? parsedSeed : DEFAULT_SCENARIO.seed;
  // The economy runs in a Web Worker (main-thread fallback); `?economy=inline` forces it here.
  const economy: 'inline' | 'worker' = params.get('economy') === 'inline' ? 'inline' : 'worker';
  return { fleet, seed, economy };
}

function scenarioFor(fleet: number, seed: number) {
  const base = fleet > 0 ? withFleetSize(DEFAULT_SCENARIO, fleet) : DEFAULT_SCENARIO;
  return seed === base.seed ? base : withSeed(base, seed);
}

export function App() {
  const [launch] = useState(readLaunchOptions);
  const [sim, setSim] = useState(
    () =>
      new Simulation({
        scenario: scenarioFor(launch.fleet, launch.seed),
        rate: 86_400,
        economy: launch.economy,
      }),
  );

  const handleLoadSnapshot = useCallback(
    (snapshot: WorldSnapshot) => {
      const next = new Simulation({
        snapshot,
        rate: sim.clock.rate,
        economy: launch.economy,
      });
      resetForNewWorld();
      setSim(next);
    },
    [launch.economy, sim],
  );

  const handleNewWorld = useCallback(
    (seed: number) => {
      const next = new Simulation({
        scenario: scenarioFor(launch.fleet, seed),
        rate: sim.clock.rate,
        economy: launch.economy,
      });
      resetForNewWorld();
      setSim(next);
    },
    [launch.economy, launch.fleet, sim],
  );

  return (
    <SimulationProvider sim={sim}>
      <div className="app">
        <ErrorBoundary label="3D view">
          <SolarSystemScene />
          <LabelOverlay />
          <LogisticsOverlay />
        </ErrorBoundary>
        <Hud onLoadSnapshot={handleLoadSnapshot} onNewWorld={handleNewWorld} />
      </div>
    </SimulationProvider>
  );
}
