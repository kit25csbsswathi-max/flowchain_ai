import React, { useMemo, useState } from 'react';
import { BarChart3, Play, Trash2 } from 'lucide-react';
import { PRIORITY_LABELS } from '../signals/priority.ts';
import type {
  BenchmarkResult,
  DensityMode,
  PriorityLevel,
  RoadHistoryPoint,
  SimulationSnapshot,
} from '../simulation/types.ts';
import { formatSimClock } from './ControlPanels.tsx';

interface AnalyticsViewProps {
  snapshot: SimulationSnapshot;
  selectedEdgeId: string | null;
  edgeHistory: RoadHistoryPoint[];
  savedRuns: BenchmarkResult[];
  activeBenchmark: BenchmarkResult | null;
  runningBenchmark: boolean;
  onRunBenchmark: (params: {
    seed: number;
    density: DensityMode;
    baseId: string;
    hospitalId: string;
    priority: PriorityLevel;
    withIncident: boolean;
  }) => void;
  onSelectBenchmark: (run: BenchmarkResult) => void;
  onDeleteBenchmark: (id: string) => void;
  onSelectEdge: (edgeId: string) => void;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  snapshot,
  selectedEdgeId,
  edgeHistory,
  savedRuns,
  activeBenchmark,
  runningBenchmark,
  onRunBenchmark,
  onSelectBenchmark,
  onDeleteBenchmark,
  onSelectEdge,
}) => {
  const bases = snapshot.facilities.filter((f) => f.kind === 'base');
  const hospitals = snapshot.facilities.filter((f) => f.kind === 'hospital');

  const [seed, setSeed] = useState(snapshot.config.seed);
  const [density, setDensity] = useState<DensityMode>(snapshot.config.density);
  const [baseId, setBaseId] = useState(bases[0]?.id ?? 'base-west');
  const [hospitalId, setHospitalId] = useState(hospitals[0]?.id ?? 'hosp-north');
  const [priority, setPriority] = useState<PriorityLevel>('critical');
  const [withIncident, setWithIncident] = useState(false);

  const selectedEdgeLabel = useMemo(() => {
    const match = snapshot.topPredictedEdges.find((e) => e.edgeId === selectedEdgeId);
    if (match) return match.label;
    return selectedEdgeId ?? 'Select a road';
  }, [selectedEdgeId, snapshot.topPredictedEdges]);

  const selectedForecast = selectedEdgeId ? snapshot.forecasts[selectedEdgeId] : null;

  // Build SVG coordinates for the live actual vs predicted trend chart
  const trendChart = useMemo(() => {
    if (edgeHistory.length === 0) return null;
    const width = 560;
    const height = 170;
    const padL = 32;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const maxCap = 10;

    const minT = edgeHistory[0].simTime;
    const maxT = Math.max(minT + 60, edgeHistory[edgeHistory.length - 1].simTime);
    const spanT = Math.max(1, maxT - minT);

    const xOf = (t: number) => padL + ((t - minT) / spanT) * plotW;
    const yOf = (v: number) => padT + plotH - (Math.max(0, Math.min(maxCap, v)) / maxCap) * plotH;

    const actualPath = edgeHistory
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xOf(pt.simTime).toFixed(1)} ${yOf(pt.actual).toFixed(1)}`)
      .join(' ');

    const predPoints = edgeHistory.filter((pt) => pt.predicted1m !== null && pt.predicted1m !== undefined);
    const predPath = predPoints
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xOf(pt.simTime).toFixed(1)} ${yOf(pt.predicted1m ?? 0).toFixed(1)}`)
      .join(' ');

    return { width, height, padL, padR, padT, padB, plotW, plotH, maxCap, minT, maxT, actualPath, predPath, predCount: predPoints.length };
  }, [edgeHistory]);

  const benchMaxTravel = activeBenchmark
    ? Math.max(
        1,
        activeBenchmark.withoutCorridor.travelTimeS,
        activeBenchmark.withCorridor.travelTimeS,
      )
    : 1;
  const benchMaxWait = activeBenchmark
    ? Math.max(
        1,
        activeBenchmark.withoutCorridor.waitingTimeS,
        activeBenchmark.withCorridor.waitingTimeS,
      )
    : 1;
  const benchMaxStops = activeBenchmark
    ? Math.max(1, activeBenchmark.withoutCorridor.stops, activeBenchmark.withCorridor.stops)
    : 1;

  return (
    <div className="mx-auto max-w-[1440px] space-y-8 px-4 py-6 sm:px-6">
      {/* Section 1: Same-Seed A/B Comparison */}
      <section className="rounded-lg border border-[#1E2B42] bg-[#0F1624] p-5 sm:p-6">
        <div className="flex flex-col gap-3 border-b border-[#1E2B42] pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-lg font-semibold text-[#E6EDF7]">
              Same-seed green corridor comparison
            </h1>
            <p className="mt-1 text-xs text-[#8B9BB5]">
              Runs the exact same traffic seed twice on the server (120s warmup + dispatch):
              standard fixed-cycle signals vs predictive A* routing and green-wave preemption.
            </p>
          </div>
          <span className="font-mono text-xs text-[#8B9BB5]">
            Simulation benchmark · no hardcoded values
          </span>
        </div>

        {/* Benchmark Controls */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onRunBenchmark({ seed, density, baseId, hospitalId, priority, withIncident });
          }}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <label className="block">
            <span className="mb-1 block text-xs text-[#8B9BB5]">Seed</span>
            <input
              type="number"
              min={1}
              max={999999}
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value) || 42019)}
              className="w-full rounded-md border border-[#1E2B42] bg-[#090E1A] px-2.5 py-2 font-mono text-xs text-[#E6EDF7] tabular-nums focus:border-[#38BDF8] focus:outline-none"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-[#8B9BB5]">Density</span>
            <select
              value={density}
              onChange={(e) => setDensity(e.target.value as DensityMode)}
              className="w-full rounded-md border border-[#1E2B42] bg-[#090E1A] px-2.5 py-2 text-xs text-[#E6EDF7] focus:border-[#38BDF8] focus:outline-none"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="peak">Peak</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-[#8B9BB5]">Base</span>
            <select
              value={baseId}
              onChange={(e) => setBaseId(e.target.value)}
              className="w-full rounded-md border border-[#1E2B42] bg-[#090E1A] px-2.5 py-2 text-xs text-[#E6EDF7] focus:border-[#38BDF8] focus:outline-none"
            >
              {bases.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.shortCode} · {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-[#8B9BB5]">Hospital</span>
            <select
              value={hospitalId}
              onChange={(e) => setHospitalId(e.target.value)}
              className="w-full rounded-md border border-[#1E2B42] bg-[#090E1A] px-2.5 py-2 text-xs text-[#E6EDF7] focus:border-[#38BDF8] focus:outline-none"
            >
              {hospitals.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.shortCode} · {h.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-[#8B9BB5]">Priority</span>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as PriorityLevel)}
              className="w-full rounded-md border border-[#1E2B42] bg-[#090E1A] px-2.5 py-2 text-xs text-[#E6EDF7] focus:border-[#38BDF8] focus:outline-none"
            >
              <option value="critical">Critical</option>
              <option value="urgent">Urgent</option>
              <option value="standard">Standard</option>
            </select>
          </label>
          <div className="flex flex-col justify-end">
            <button
              type="submit"
              disabled={runningBenchmark}
              className="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#06101F] transition-colors hover:bg-[#7DD3FC] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              {runningBenchmark ? 'Running...' : 'Run A/B Comparison'}
            </button>
          </div>
        </form>

        <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs text-[#8B9BB5]">
          <input
            type="checkbox"
            checked={withIncident}
            onChange={(e) => setWithIncident(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-[#1E2B42] bg-[#090E1A] accent-[#38BDF8]"
          />
          Include midtown road blockage (D4–D5) during both runs to test rerouting
        </label>

        {activeBenchmark ? (
          <div className="mt-6 border-t border-[#1E2B42] pt-5">
            {/* Summary Delta Strip */}
            <div className="grid grid-cols-2 gap-4 border-b border-[#1E2B42] pb-5 sm:grid-cols-4">
              <div>
                <div className="text-xs text-[#8B9BB5]">Travel time delta</div>
                <div className="mt-1 font-mono text-2xl font-semibold text-[#38BDF8] tabular-nums">
                  {activeBenchmark.timeSavedS >= 0 ? '−' : '+'}
                  {Math.abs(activeBenchmark.timeSavedS).toFixed(1)}s
                </div>
                <div className="mt-0.5 font-mono text-xs text-[#8B9BB5] tabular-nums">
                  {activeBenchmark.timeSavedPct >= 0
                    ? `${activeBenchmark.timeSavedPct.toFixed(1)}% faster`
                    : `${Math.abs(activeBenchmark.timeSavedPct).toFixed(1)}% slower`}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#8B9BB5]">Waiting time saved</div>
                <div className="mt-1 font-mono text-2xl font-semibold text-[#E6EDF7] tabular-nums">
                  {activeBenchmark.waitingSavedS >= 0 ? '−' : '+'}
                  {Math.abs(activeBenchmark.waitingSavedS).toFixed(1)}s
                </div>
                <div className="mt-0.5 font-mono text-xs text-[#8B9BB5] tabular-nums">
                  {activeBenchmark.withoutCorridor.waitingTimeS.toFixed(1)}s →{' '}
                  {activeBenchmark.withCorridor.waitingTimeS.toFixed(1)}s
                </div>
              </div>
              <div>
                <div className="text-xs text-[#8B9BB5]">Stops reduced</div>
                <div className="mt-1 font-mono text-2xl font-semibold text-[#E6EDF7] tabular-nums">
                  {activeBenchmark.stopsReduced >= 0 ? '−' : '+'}
                  {Math.abs(activeBenchmark.stopsReduced)}
                </div>
                <div className="mt-0.5 font-mono text-xs text-[#8B9BB5] tabular-nums">
                  {activeBenchmark.withoutCorridor.stops} → {activeBenchmark.withCorridor.stops} stops
                </div>
              </div>
              <div>
                <div className="text-xs text-[#8B9BB5]">Preemptions used</div>
                <div className="mt-1 font-mono text-2xl font-semibold text-[#E6EDF7] tabular-nums">
                  {activeBenchmark.withCorridor.preemptions}
                </div>
                <div className="mt-0.5 font-mono text-xs text-[#8B9BB5] tabular-nums">
                  seed {activeBenchmark.seed} · {activeBenchmark.density}
                </div>
              </div>
            </div>

            {/* Side-by-Side Comparison Bars + Metrics Table */}
            <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="space-y-4">
                <div className="flex items-center gap-4 text-xs text-[#8B9BB5]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#475569]" />
                    Without corridor
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-[#38BDF8]" />
                    With predictive green corridor
                  </span>
                </div>

                {[
                  {
                    label: 'Travel time (seconds)',
                    a: activeBenchmark.withoutCorridor.travelTimeS,
                    b: activeBenchmark.withCorridor.travelTimeS,
                    max: benchMaxTravel,
                    unit: 's',
                  },
                  {
                    label: 'Waiting time (seconds)',
                    a: activeBenchmark.withoutCorridor.waitingTimeS,
                    b: activeBenchmark.withCorridor.waitingTimeS,
                    max: benchMaxWait,
                    unit: 's',
                  },
                  {
                    label: 'Stops',
                    a: activeBenchmark.withoutCorridor.stops,
                    b: activeBenchmark.withCorridor.stops,
                    max: benchMaxStops,
                    unit: '',
                  },
                ].map((metric) => (
                  <div key={metric.label} className="space-y-1.5">
                    <div className="text-xs font-medium text-[#E6EDF7]">{metric.label}</div>
                    <div className="flex items-center gap-3">
                      <div className="h-3.5 flex-1 overflow-hidden rounded-sm bg-[#090E1A]">
                        <div
                          className="h-full bg-[#475569]"
                          style={{ width: `${Math.max(2, (metric.a / metric.max) * 100)}%` }}
                        />
                      </div>
                      <span className="w-16 text-right font-mono text-xs text-[#8B9BB5] tabular-nums">
                        {metric.a}
                        {metric.unit}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="h-3.5 flex-1 overflow-hidden rounded-sm bg-[#090E1A]">
                        <div
                          className="h-full bg-[#38BDF8]"
                          style={{ width: `${Math.max(2, (metric.b / metric.max) * 100)}%` }}
                        />
                      </div>
                      <span className="w-16 text-right font-mono text-xs font-semibold text-[#38BDF8] tabular-nums">
                        {metric.b}
                        {metric.unit}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1E2B42] text-[#8B9BB5]">
                      <th className="py-2 font-medium">Metric</th>
                      <th className="py-2 text-right font-medium">Without corridor</th>
                      <th className="py-2 text-right font-medium">With corridor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2B42]/70 font-mono tabular-nums">
                    <tr>
                      <td className="py-2 font-sans text-[#E6EDF7]">Travel time</td>
                      <td className="py-2 text-right text-[#8B9BB5]">
                        {activeBenchmark.withoutCorridor.travelTimeS.toFixed(1)}s
                      </td>
                      <td className="py-2 text-right text-[#38BDF8]">
                        {activeBenchmark.withCorridor.travelTimeS.toFixed(1)}s
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 font-sans text-[#E6EDF7]">Waiting time</td>
                      <td className="py-2 text-right text-[#8B9BB5]">
                        {activeBenchmark.withoutCorridor.waitingTimeS.toFixed(1)}s
                      </td>
                      <td className="py-2 text-right text-[#E6EDF7]">
                        {activeBenchmark.withCorridor.waitingTimeS.toFixed(1)}s
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 font-sans text-[#E6EDF7]">Full stops</td>
                      <td className="py-2 text-right text-[#8B9BB5]">
                        {activeBenchmark.withoutCorridor.stops}
                      </td>
                      <td className="py-2 text-right text-[#E6EDF7]">
                        {activeBenchmark.withCorridor.stops}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 font-sans text-[#E6EDF7]">Distance traveled</td>
                      <td className="py-2 text-right text-[#8B9BB5]">
                        {activeBenchmark.withoutCorridor.distanceM}m
                      </td>
                      <td className="py-2 text-right text-[#E6EDF7]">
                        {activeBenchmark.withCorridor.distanceM}m
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 font-sans text-[#E6EDF7]">Preemptions</td>
                      <td className="py-2 text-right text-[#8B9BB5]">0</td>
                      <td className="py-2 text-right text-[#E6EDF7]">
                        {activeBenchmark.withCorridor.preemptions}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 font-sans text-[#E6EDF7]">Reroutes</td>
                      <td className="py-2 text-right text-[#8B9BB5]">
                        {activeBenchmark.withoutCorridor.reroutes}
                      </td>
                      <td className="py-2 text-right text-[#E6EDF7]">
                        {activeBenchmark.withCorridor.reroutes}
                      </td>
                    </tr>
                  </tbody>
                </table>
                {activeBenchmark.withIncident && activeBenchmark.incidentCorridorLabel && (
                  <p className="mt-2.5 text-[11px] text-[#FCD34D]">
                    Simulated blockage applied on corridor {activeBenchmark.incidentCorridorLabel}.
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-6 flex flex-col items-center justify-center rounded-md border border-dashed border-[#1E2B42] py-10 text-center">
            <BarChart3 className="h-6 w-6 text-[#6D7F9C]" aria-hidden="true" />
            <p className="mt-2 text-xs text-[#8B9BB5]">
              Run an A/B comparison to measure exact travel time, stops, and waiting time with and without the green corridor on the same seed.
            </p>
          </div>
        )}
      </section>

      {/* Section 2: Forecast Actual vs Predicted Trend Chart */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-[#1E2B42] bg-[#0F1624] p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF7]">
                Road vehicle forecast trace
              </h2>
              <p className="text-xs text-[#8B9BB5]">
                Actual 10s vehicle count vs prior 1m prediction for{' '}
                <span className="font-mono text-[#E6EDF7]">{selectedEdgeLabel}</span>.
              </p>
            </div>
            <select
              value={selectedEdgeId ?? ''}
              onChange={(e) => onSelectEdge(e.target.value)}
              className="rounded-md border border-[#1E2B42] bg-[#090E1A] px-2.5 py-1.5 font-mono text-xs text-[#E6EDF7] focus:border-[#38BDF8] focus:outline-none"
            >
              {snapshot.topPredictedEdges.map((edge) => (
                <option key={edge.edgeId} value={edge.edgeId}>
                  {edge.label}
                </option>
              ))}
            </select>
          </div>

          {trendChart ? (
            <>
              <svg
                viewBox={`0 0 ${trendChart.width} ${trendChart.height}`}
                className="w-full overflow-visible"
                role="img"
                aria-label="Actual versus predicted road vehicle count over simulated time"
              >
                {[0, 5, 10].map((val) => {
                  const y =
                    trendChart.padT +
                    trendChart.plotH -
                    (val / trendChart.maxCap) * trendChart.plotH;
                  return (
                    <g key={val}>
                      <line
                        x1={trendChart.padL}
                        x2={trendChart.width - trendChart.padR}
                        y1={y}
                        y2={y}
                        stroke="#1E2B42"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={trendChart.padL - 8}
                        y={y + 3}
                        textAnchor="end"
                        fill="#6D7F9C"
                        fontSize="10"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {val}
                      </text>
                    </g>
                  );
                })}
                <path
                  d={trendChart.actualPath}
                  fill="none"
                  stroke="#38BDF8"
                  strokeWidth="2"
                />
                {trendChart.predCount > 1 && (
                  <path
                    d={trendChart.predPath}
                    fill="none"
                    stroke="#F59E0B"
                    strokeWidth="1.75"
                    strokeDasharray="4 3"
                  />
                )}
                <text
                  x={trendChart.padL}
                  y={trendChart.height - 6}
                  fill="#6D7F9C"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {formatSimClock(trendChart.minT)}
                </text>
                <text
                  x={trendChart.width - trendChart.padR}
                  y={trendChart.height - 6}
                  textAnchor="end"
                  fill="#6D7F9C"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {formatSimClock(trendChart.maxT)}
                </text>
              </svg>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#8B9BB5]">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-0.5 w-4 bg-[#38BDF8]" />
                    Actual count
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-0.5 w-4 border-t border-dashed border-[#F59E0B]" />
                    Prior 1m prediction
                  </span>
                </div>
                {selectedForecast && (
                  <span className="font-mono text-[11px] tabular-nums">
                    +5m: {selectedForecast.plus5m.toFixed(1)} · +10m:{' '}
                    {selectedForecast.plus10m.toFixed(1)} · trend{' '}
                    {selectedForecast.trendPerMin >= 0 ? '+' : ''}
                    {selectedForecast.trendPerMin.toFixed(1)}/min
                  </span>
                )}
              </div>
            </>
          ) : (
            <p className="py-10 text-center text-xs text-[#8B9BB5]">
              Start the simulation to record 10-second road snapshots.
            </p>
          )}
        </div>

        {/* Saved Benchmark History */}
        <div className="rounded-lg border border-[#1E2B42] bg-[#0F1624] p-5 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#E6EDF7]">Saved comparison runs</h2>
            <span className="font-mono text-xs text-[#8B9BB5] tabular-nums">
              {savedRuns.length} stored
            </span>
          </div>

          {savedRuns.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#8B9BB5]">
              Completed A/B comparisons appear here and persist on the backend server.
            </p>
          ) : (
            <ul className="max-h-60 divide-y divide-[#1E2B42]/70 overflow-y-auto text-xs">
              {savedRuns.map((run) => {
                const isActive = activeBenchmark?.id === run.id;
                return (
                  <li key={run.id} className="flex items-center justify-between gap-2 py-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectBenchmark(run)}
                      className={`min-w-0 flex-1 text-left ${
                        isActive ? 'text-[#38BDF8]' : 'text-[#E6EDF7] hover:text-[#38BDF8]'
                      }`}
                    >
                      <div className="font-mono text-[11px] tabular-nums">
                        Seed {run.seed} · {run.density} · {PRIORITY_LABELS[run.priority]}
                        {run.withIncident ? ' · Incident' : ''}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#8B9BB5] tabular-nums">
                        {run.withoutCorridor.travelTimeS.toFixed(1)}s →{' '}
                        {run.withCorridor.travelTimeS.toFixed(1)}s (
                        {run.timeSavedS >= 0 ? '−' : '+'}
                        {Math.abs(run.timeSavedS).toFixed(1)}s)
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteBenchmark(run.id)}
                      className="rounded p-1.5 text-[#6D7F9C] transition-colors hover:bg-[#162033] hover:text-[#FDA4AF]"
                      aria-label={`Delete benchmark run ${run.seed}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* Section 3: Completed Live Ambulance Trips */}
      <section className="rounded-lg border border-[#1E2B42] bg-[#0F1624] p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#E6EDF7]">Completed live trips</h2>
          <span className="font-mono text-xs text-[#8B9BB5] tabular-nums">
            {snapshot.completedRuns.length} completed
          </span>
        </div>
        {snapshot.completedRuns.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#8B9BB5]">
            Dispatch an ambulance on the Live Grid tab to record actual trip telemetry here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2B42] text-[#8B9BB5]">
                  <th className="py-2 pr-4 font-medium">Unit</th>
                  <th className="py-2 pr-4 font-medium">Route</th>
                  <th className="py-2 pr-4 font-medium">Priority</th>
                  <th className="py-2 pr-4 font-medium">Mode</th>
                  <th className="py-2 pr-4 text-right font-medium">Travel time</th>
                  <th className="py-2 pr-4 text-right font-medium">Wait time</th>
                  <th className="py-2 pr-4 text-right font-medium">Stops</th>
                  <th className="py-2 text-right font-medium">Preemptions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2B42]/60 font-mono tabular-nums">
                {snapshot.completedRuns.map((run) => (
                  <tr key={`${run.ambulanceId}-${run.arrivedAt}`} className="hover:bg-[#162033]/50">
                    <td className="py-2 pr-4 text-[#E6EDF7]">{run.callSign}</td>
                    <td className="py-2 pr-4 font-sans text-[#8B9BB5]">
                      {run.baseName} → {run.hospitalName}
                    </td>
                    <td className="py-2 pr-4 font-sans text-[#E6EDF7]">
                      {PRIORITY_LABELS[run.priority]}
                    </td>
                    <td className="py-2 pr-4 font-sans text-[#8B9BB5]">
                      {run.corridorActive ? 'Green corridor' : 'Fixed cycle'}
                    </td>
                    <td className="py-2 pr-4 text-right text-[#38BDF8]">
                      {run.travelTimeS.toFixed(1)}s
                    </td>
                    <td className="py-2 pr-4 text-right text-[#E6EDF7]">
                      {run.waitingTimeS.toFixed(1)}s
                    </td>
                    <td className="py-2 pr-4 text-right text-[#E6EDF7]">{run.stops}</td>
                    <td className="py-2 text-right text-[#E6EDF7]">{run.preemptionsUsed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
