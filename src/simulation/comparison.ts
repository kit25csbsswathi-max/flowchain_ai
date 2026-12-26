import { TrafficSimulationEngine } from './engine.ts';
import { corridorIdFor, formatCorridorLabel, nodeIdFor } from './network.ts';
import { normalizeSeed } from './rng.ts';
import type {
  BenchmarkResult,
  CorridorMetrics,
  DensityMode,
  PriorityLevel,
} from './types.ts';

export interface BenchmarkParams {
  seed: number;
  density: DensityMode;
  baseId: string;
  hospitalId: string;
  priority: PriorityLevel;
  withIncident?: boolean;
}

function runSingleScenario(
  params: BenchmarkParams,
  greenCorridorEnabled: boolean,
): { metrics: CorridorMetrics; incidentLabel: string | null } {
  const seed = normalizeSeed(params.seed);
  const engine = new TrafficSimulationEngine({
    seed,
    density: params.density,
    speed: 1,
    greenCorridorEnabled,
  });

  // Warm up traffic for 120 simulated seconds so queues, signals, and
  // the Moving Average + Trend forecaster have authentic live history.
  const warmupDt = 0.5;
  for (let t = 0; t < 120; t += warmupDt) {
    engine.step(warmupDt);
  }

  let incidentLabel: string | null = null;
  if (params.withIncident) {
    // Block a central midtown east-west corridor likely along the ambulance path
    const corridorId = corridorIdFor(nodeIdFor(3, 3), nodeIdFor(3, 4));
    engine.toggleCorridorIncident(corridorId, 'blocked');
    incidentLabel = formatCorridorLabel(engine.network, corridorId);
  }

  const amb = engine.dispatchAmbulance(
    params.baseId,
    params.hospitalId,
    params.priority,
  );
  if (!amb) {
    return {
      incidentLabel,
      metrics: {
        runLabel: greenCorridorEnabled ? 'With Green Corridor' : 'Without Green Corridor',
        travelTimeS: 0,
        stops: 0,
        waitingTimeS: 0,
        distanceM: 0,
        preemptions: 0,
        reroutes: 0,
        routeNodes: [],
        arrived: false,
      },
    };
  }

  const dispatchTime = amb.dispatchTime;
  const maxSimSeconds = 360;
  const dt = 0.25;

  let elapsed = 0;
  while (amb.status === 'en-route' && elapsed < maxSimSeconds) {
    engine.step(dt);
    elapsed += dt;
  }

  const travelTimeS =
    amb.arrivalTime !== null
      ? Number((amb.arrivalTime - dispatchTime).toFixed(1))
      : Number(elapsed.toFixed(1));

  return {
    incidentLabel,
    metrics: {
      runLabel: greenCorridorEnabled ? 'With Green Corridor' : 'Without Green Corridor',
      travelTimeS,
      stops: amb.stops,
      waitingTimeS: Number(amb.waitingTime.toFixed(1)),
      distanceM: Math.round(amb.distanceTraveledM),
      preemptions: amb.preemptionsUsed,
      reroutes: engine.getRerouteCount(amb.id),
      routeNodes: [...amb.routeNodes],
      arrived: amb.status === 'arrived',
    },
  };
}

/**
 * Executes an identical same-seed A/B comparison:
 *  1) Without Green Corridor (standard signal cycles, current-congestion A* routing)
 *  2) With Predictive Green Corridor (forecast A* routing + green-wave preemption)
 */
export function runSameSeedComparison(params: BenchmarkParams): BenchmarkResult {
  const without = runSingleScenario(params, false);
  const withCorridor = runSingleScenario(params, true);

  const timeSavedS = Number(
    (without.metrics.travelTimeS - withCorridor.metrics.travelTimeS).toFixed(1),
  );
  const timeSavedPct =
    without.metrics.travelTimeS > 0
      ? Number(((timeSavedS / without.metrics.travelTimeS) * 100).toFixed(1))
      : 0;

  return {
    id: `bench-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    createdAt: new Date().toISOString(),
    seed: normalizeSeed(params.seed),
    density: params.density,
    baseId: params.baseId,
    hospitalId: params.hospitalId,
    priority: params.priority,
    withIncident: Boolean(params.withIncident),
    incidentCorridorLabel: withCorridor.incidentLabel ?? without.incidentLabel,
    withoutCorridor: without.metrics,
    withCorridor: withCorridor.metrics,
    timeSavedS,
    timeSavedPct,
    waitingSavedS: Number(
      (without.metrics.waitingTimeS - withCorridor.metrics.waitingTimeS).toFixed(1),
    ),
    stopsReduced: without.metrics.stops - withCorridor.metrics.stops,
  };
}
