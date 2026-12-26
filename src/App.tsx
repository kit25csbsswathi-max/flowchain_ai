import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dices,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import {
  DispatchPanel,
  ForecastPanel,
  formatSimClock,
  HospitalPanel,
  RecentEventsPanel,
} from './components/ControlPanels.tsx';
import { EventLogView } from './components/EventLogView.tsx';
import { TrafficMap } from './components/TrafficMap.tsx';
import { runSameSeedComparison } from './simulation/comparison.ts';
import { TrafficSimulationEngine } from './simulation/engine.ts';
import { normalizeSeed } from './simulation/rng.ts';
import type {
  BenchmarkResult,
  DensityMode,
  ForecastViewMode,
  PriorityLevel,
  SimulationSnapshot,
  SimulationSpeed,
} from './simulation/types.ts';

type ActiveTab = 'live' | 'analytics' | 'log';

function createInitialEngine(seed = 42019, density: DensityMode = 'medium'): TrafficSimulationEngine {
  const engine = new TrafficSimulationEngine({
    seed,
    density,
    speed: 1,
    greenCorridorEnabled: true,
  });
  // Advance briefly so initial vehicles are flowing nicely & dispatch one live demo unit
  for (let i = 0; i < 40; i++) {
    engine.step(0.25);
  }
  engine.dispatchAmbulance('base-west', 'hosp-north', 'critical');
  engine.setRunning(true);
  return engine;
}

export default function App() {
  const engineRef = useRef<TrafficSimulationEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = createInitialEngine();
  }

  const [snapshot, setSnapshot] = useState<SimulationSnapshot>(() =>
    engineRef.current!.getSnapshot(),
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>('live');
  const [forecastMode, setForecastMode] = useState<ForecastViewMode>('current');
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(() => {
    const first = engineRef.current!.getSnapshot().topPredictedEdges[0];
    return first?.edgeId ?? null;
  });
  const [seedInput, setSeedInput] = useState<string>(
    String(engineRef.current.getSnapshot().config.seed),
  );

  // Saved server benchmarks & A/B state
  const [savedRuns, setSavedRuns] = useState<BenchmarkResult[]>([]);
  const [activeBenchmark, setActiveBenchmark] = useState<BenchmarkResult | null>(null);
  const [runningBenchmark, setRunningBenchmark] = useState(false);

  const syncSnapshot = useCallback(() => {
    const next = engineRef.current!.getSnapshot();
    setSnapshot(next);
    setSelectedEdgeId((prev) => prev ?? next.topPredictedEdges[0]?.edgeId ?? null);
  }, []);

  // Load persisted benchmark runs from backend
  useEffect(() => {
    let cancelled = false;
    fetch('/api/runs')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.runs)) {
          setSavedRuns(data.runs);
          if (data.runs.length > 0) {
            setActiveBenchmark(data.runs[0]);
          }
        }
      })
      .catch(() => {
        // Silently stay usable if backend persistence is temporarily unavailable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Fixed-rate simulation loop
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let lastUiSync = lastTime;

    const loop = (now: number) => {
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      const engine = engineRef.current!;
      if (engine.isRunning()) {
        engine.tickRealSeconds(dt);
        if (now - lastUiSync >= 65) {
          syncSnapshot();
          lastUiSync = now;
        }
      }
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [syncSnapshot]);

  const handleToggleRun = () => {
    const engine = engineRef.current!;
    engine.setRunning(!engine.isRunning());
    syncSnapshot();
  };

  const handleReset = () => {
    const engine = engineRef.current!;
    const cleanSeed = normalizeSeed(seedInput);
    setSeedInput(String(cleanSeed));
    engine.setRunning(false);
    engine.reset({
      seed: cleanSeed,
      density: snapshot.config.density,
      speed: snapshot.config.speed,
      greenCorridorEnabled: snapshot.config.greenCorridorEnabled,
    });
    engine.dispatchAmbulance('base-west', 'hosp-north', 'critical');
    syncSnapshot();
  };

  const handleShuffleSeed = () => {
    const newSeed = Math.floor(10000 + Math.random() * 89999);
    setSeedInput(String(newSeed));
    const engine = engineRef.current!;
    const wasRunning = engine.isRunning();
    engine.reset({
      seed: newSeed,
      density: snapshot.config.density,
      speed: snapshot.config.speed,
      greenCorridorEnabled: snapshot.config.greenCorridorEnabled,
    });
    engine.dispatchAmbulance('base-west', 'hosp-north', 'critical');
    engine.setRunning(wasRunning);
    syncSnapshot();
  };

  const handleSpeedChange = (speed: SimulationSpeed) => {
    engineRef.current!.setSpeed(speed);
    syncSnapshot();
  };

  const handleDensityChange = (density: DensityMode) => {
    engineRef.current!.setDensity(density);
    syncSnapshot();
  };

  const handleToggleCorridor = () => {
    engineRef.current!.setGreenCorridorEnabled(!snapshot.config.greenCorridorEnabled);
    syncSnapshot();
  };

  const handleDispatch = (
    baseId: string,
    hospitalId: string,
    priority: PriorityLevel,
  ) => {
    const engine = engineRef.current!;
    engine.dispatchAmbulance(baseId, hospitalId, priority);
    if (!engine.isRunning()) {
      engine.setRunning(true);
    }
    syncSnapshot();
  };

  const handleCorridorClick = (corridorId: string) => {
    engineRef.current!.toggleCorridorIncident(corridorId);
    syncSnapshot();
  };

  const handleRunBenchmark = async (params: {
    seed: number;
    density: DensityMode;
    baseId: string;
    hospitalId: string;
    priority: PriorityLevel;
    withIncident: boolean;
  }) => {
    setRunningBenchmark(true);
    try {
      const res = await fetch('/api/benchmark', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      if (res.ok) {
        const data = await res.json();
        const result: BenchmarkResult = data.result;
        setActiveBenchmark(result);
        setSavedRuns((prev) => [result, ...prev.filter((r) => r.id !== result.id)]);
      } else {
        const fallback = runSameSeedComparison(params);
        setActiveBenchmark(fallback);
        setSavedRuns((prev) => [fallback, ...prev]);
      }
    } catch {
      const fallback = runSameSeedComparison(params);
      setActiveBenchmark(fallback);
      setSavedRuns((prev) => [fallback, ...prev]);
    } finally {
      setRunningBenchmark(false);
    }
  };

  const handleDeleteBenchmark = async (id: string) => {
    setSavedRuns((prev) => {
      const next = prev.filter((r) => r.id !== id);
      if (activeBenchmark?.id === id) {
        setActiveBenchmark(next[0] ?? null);
      }
      return next;
    });
    try {
      await fetch(`/api/runs/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch {
      // Keep UI responsive
    }
  };

  const edgeHistory = selectedEdgeId
    ? engineRef.current!.getEdgeHistory(selectedEdgeId)
    : [];

  return (
    <div className="min-h-screen bg-[#090E1A] text-[#E6EDF7]">
      {/* Strict 3-zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[#1E2B42] bg-[#090E1A]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3 sm:px-6">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('live');
            }}
            className="whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-[#E6EDF7]"
          >
            FlowChain AI
          </a>

          <nav className="flex items-center gap-5 text-sm font-medium sm:gap-7" aria-label="Primary">
            {(
              [
                { id: 'live', label: 'Live Grid' },
                { id: 'analytics', label: 'Analytics' },
                { id: 'log', label: 'Event Log' },
              ] as Array<{ id: ActiveTab; label: string }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative whitespace-nowrap shrink-0 py-1 text-xs sm:text-sm transition-colors ${
                    active ? 'text-[#E6EDF7]' : 'text-[#8B9BB5] hover:text-[#E6EDF7]'
                  }`}
                >
                  {tab.label}
                  {active && (
                    <span className="absolute inset-x-0 -bottom-3 h-[2px] bg-[#38BDF8]" />
                  )}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleToggleRun}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#38BDF8] px-3.5 py-1.5 text-xs font-semibold text-[#06101F] transition-colors hover:bg-[#7DD3FC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
          >
            {snapshot.running ? (
              <>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Pause
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Start
              </>
            )}
          </button>
        </div>
      </header>

      {activeTab === 'live' && (
        <main className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6">
          {/* Simulation Control Toolbar */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2B42] pb-3.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#8B9BB5]">
              <span>Browser-based traffic simulation</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[#E6EDF7] tabular-nums">
                {formatSimClock(snapshot.simTime)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {snapshot.vehicles.length} vehicles
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* Density Selector */}
              <div
                className="flex items-center gap-0.5 rounded-md border border-[#1E2B42] bg-[#0F1624] p-0.5"
                role="group"
                aria-label="Traffic density"
              >
                {(['low', 'medium', 'peak'] as DensityMode[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handleDensityChange(d)}
                    className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                      snapshot.config.density === d
                        ? 'bg-[#1E2E47] text-[#E6EDF7]'
                        : 'text-[#8B9BB5] hover:text-[#E6EDF7]'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>

              {/* Speed Selector */}
              <div
                className="flex items-center gap-0.5 rounded-md border border-[#1E2B42] bg-[#0F1624] p-0.5 font-mono"
                role="group"
                aria-label="Simulation speed"
              >
                {([1, 2, 5] as SimulationSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => handleSpeedChange(spd)}
                    className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                      snapshot.config.speed === spd
                        ? 'bg-[#1E2E47] text-[#38BDF8]'
                        : 'text-[#8B9BB5] hover:text-[#E6EDF7]'
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>

              {/* Green Corridor Toggle */}
              <button
                type="button"
                onClick={handleToggleCorridor}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  snapshot.config.greenCorridorEnabled
                    ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                    : 'border-[#1E2B42] bg-[#0F1624] text-[#8B9BB5] hover:text-[#E6EDF7]'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Corridor {snapshot.config.greenCorridorEnabled ? 'On' : 'Off'}
              </button>

              {/* Seed Input + Randomize + Reset */}
              <div className="flex items-center gap-1 rounded-md border border-[#1E2B42] bg-[#0F1624] px-2 py-1">
                <span className="text-[11px] text-[#6D7F9C]">Seed</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={seedInput}
                  onChange={(e) => setSeedInput(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                  onBlur={handleReset}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleReset();
                  }}
                  aria-label="Simulation random seed"
                  className="w-16 bg-transparent font-mono text-xs text-[#E6EDF7] tabular-nums focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleShuffleSeed}
                  title="Generate new random seed"
                  aria-label="Randomize seed"
                  className="rounded p-1 text-[#8B9BB5] hover:bg-[#162033] hover:text-[#E6EDF7]"
                >
                  <Dices className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-[#1E2B42] bg-[#0F1624] px-2.5 py-1.5 text-xs font-medium text-[#E6EDF7] transition-colors hover:bg-[#162033]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset
              </button>
            </div>
          </div>

          {/* Primary Two-Zone Control Room Workspace */}
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            {/* Left Stage: Interactive 8x8 Traffic Grid Map */}
            <div className="space-y-3 lg:col-span-8">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="flex items-center gap-1 rounded-md border border-[#1E2B42] bg-[#0F1624] p-1"
                  role="group"
                  aria-label="Road congestion overlay mode"
                >
                  {(
                    [
                      { id: 'current', label: 'Current traffic' },
                      { id: 'plus5m', label: '+5m forecast' },
                      { id: 'plus10m', label: '+10m forecast' },
                    ] as Array<{ id: ForecastViewMode; label: string }>
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setForecastMode(mode.id)}
                      className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                        forecastMode === mode.id
                          ? 'bg-[#1E2E47] text-[#E6EDF7]'
                          : 'text-[#8B9BB5] hover:text-[#E6EDF7]'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-[#8B9BB5]">
                  Click any road to cycle: Normal → Slowed → Blocked
                </span>
              </div>

              <TrafficMap
                snapshot={snapshot}
                forecastMode={forecastMode}
                selectedEdgeId={selectedEdgeId}
                onCorridorClick={handleCorridorClick}
                onEdgeSelect={setSelectedEdgeId}
              />

              {/* Clear, colorblind-friendly Legend */}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[#1E2B42] pt-3 text-xs text-[#8B9BB5]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-4 rounded-xs bg-[#22C55E]" />
                  Free / Green signal
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-4 rounded-xs bg-[#F59E0B]" />
                  Moderate / Yellow
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-4 rounded-xs bg-[#EF4444]" />
                  Heavy / Red / Blocked (X)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-4 rounded-xs border border-dashed border-[#FB923C]" />
                  Slowed incident (!)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-4 rounded-xs bg-[#38BDF8]" />
                  Green corridor route
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block rounded bg-[#0F766E] px-1 font-mono text-[10px] font-bold text-[#F8FAFC]">
                    B1
                  </span>
                  Ambulance base
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block rounded bg-[#1D4ED8] px-1 font-mono text-[10px] font-bold text-[#F8FAFC]">
                    H1
                  </span>
                  Hospital
                </span>
              </div>
            </div>

            {/* Right Deck: Dispatch, Hospitals, Forecast MAE, Recent Events */}
            <aside className="rounded-lg border border-[#1E2B42] bg-[#0F1624] p-5 lg:col-span-4">
              <DispatchPanel snapshot={snapshot} onDispatch={handleDispatch} />
              <HospitalPanel snapshot={snapshot} />
              <ForecastPanel
                snapshot={snapshot}
                selectedEdgeId={selectedEdgeId}
                onSelectEdge={setSelectedEdgeId}
              />
              <RecentEventsPanel
                snapshot={snapshot}
                onViewAll={() => setActiveTab('log')}
              />
            </aside>
          </div>
        </main>
      )}

      {activeTab === 'analytics' && (
        <AnalyticsView
          snapshot={snapshot}
          selectedEdgeId={selectedEdgeId}
          edgeHistory={edgeHistory}
          savedRuns={savedRuns}
          activeBenchmark={activeBenchmark}
          runningBenchmark={runningBenchmark}
          onRunBenchmark={handleRunBenchmark}
          onSelectBenchmark={setActiveBenchmark}
          onDeleteBenchmark={handleDeleteBenchmark}
          onSelectEdge={setSelectedEdgeId}
        />
      )}

      {activeTab === 'log' && <EventLogView events={snapshot.events} />}

      <footer className="mt-6 border-t border-[#1E2B42]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-[#6D7F9C] sm:px-6">
          <span>
            FlowChain AI · Simulated 8×8 urban traffic grid using Moving Average + Damped Trend forecasting and A* routing.
          </span>
          <span>
            No external sensor or real-world dispatch feeds connected.
          </span>
        </div>
      </footer>
    </div>
  );
}
