import {
  MovingAverageTrendForecaster,
  SNAPSHOT_INTERVAL_S,
  type TrafficForecaster,
} from '../prediction/forecaster.ts';
import { findOptimalRoute } from '../routing/astar.ts';
import {
  advanceNormalSignal,
  applyPreemption,
  computePreemptionLeadTime,
  getLightColorForAxis,
  PRIORITY_LABELS,
  resolvePreemptionConflicts,
  restoreNormalCycle,
} from '../signals/priority.ts';
import {
  AMBULANCE_BASE_SPEED_MPS,
  createGridNetwork,
  formatCorridorLabel,
  formatEdgeLabel,
  SLOWED_SPEED_FACTOR,
  VEHICLE_BASE_SPEED_MPS,
  type GridNetwork,
} from './network.ts';
import { normalizeSeed, SeededRng } from './rng.ts';
import type {
  Ambulance,
  DensityMode,
  DirectedEdge,
  EventCategory,
  IncidentStatus,
  PreemptionRequest,
  PriorityLevel,
  RoadHistoryPoint,
  SignalState,
  SimulationConfig,
  SimulationEvent,
  SimulationSnapshot,
  SimulationSpeed,
  Vehicle,
} from './types.ts';

const DENSITY_PROFILES: Record<
  DensityMode,
  {
    initialVehicles: number;
    targetVehicles: number;
    spawnRatePerSec: number;
    greenDuration: number;
  }
> = {
  low: {
    initialVehicles: 65,
    targetVehicles: 95,
    spawnRatePerSec: 1.9,
    greenDuration: 16,
  },
  medium: {
    initialVehicles: 145,
    targetVehicles: 210,
    spawnRatePerSec: 3.6,
    greenDuration: 18,
  },
  peak: {
    initialVehicles: 245,
    targetVehicles: 340,
    spawnRatePerSec: 5.8,
    greenDuration: 20,
  },
};

const VEHICLE_COLORS = [
  '#64748B',
  '#7C8FA8',
  '#94A3B8',
  '#526680',
  '#6B7E96',
  '#A2B1C6',
];

const VEHICLE_MIN_GAP_M = 15.5;
const STOP_LINE_OFFSET_M = 11;
const REROUTE_INTERVAL_S = 5.0;
const MAX_EVENTS = 160;
const SUBSTEP_DT = 0.25;

export class TrafficSimulationEngine {
  public readonly network: GridNetwork;
  public readonly forecaster: TrafficForecaster;

  private rng: SeededRng;
  private config: SimulationConfig;
  private simTime = 0;
  private running = false;
  private accumulator = 0;
  private spawnCredits = 0;
  private vehicleSeq = 1;
  private ambulanceSeq = 1;
  private eventSeq = 1;

  private signals = new Map<string, SignalState>();
  private vehicles: Vehicle[] = [];
  private ambulances: Ambulance[] = [];
  private events: SimulationEvent[] = [];
  private edgeCapacities: Record<string, number> = {};
  private edgeCounts: Record<string, number> = {};
  private edgeQueues: Record<string, number> = {};
  private lastConflictKeys = new Set<string>();
  private activeConflictCount = 0;
  private completedRuns: SimulationSnapshot['completedRuns'] = [];
  private totalReroutesByAmbulance = new Map<string, number>();

  constructor(
    initialConfig?: Partial<SimulationConfig>,
    forecaster?: TrafficForecaster,
  ) {
    this.network = createGridNetwork();
    this.forecaster = forecaster ?? new MovingAverageTrendForecaster();
    this.config = {
      seed: normalizeSeed(initialConfig?.seed ?? 42019),
      density: initialConfig?.density ?? 'medium',
      speed: initialConfig?.speed ?? 1,
      greenCorridorEnabled: initialConfig?.greenCorridorEnabled ?? true,
    };
    this.rng = new SeededRng(this.config.seed);

    for (const edge of this.network.edges) {
      this.edgeCapacities[edge.id] = edge.capacity;
      this.edgeCounts[edge.id] = 0;
      this.edgeQueues[edge.id] = 0;
    }

    this.reset(this.config);
  }

  reset(nextConfig?: Partial<SimulationConfig>): void {
    if (nextConfig) {
      this.config = {
        seed: normalizeSeed(nextConfig.seed ?? this.config.seed),
        density: nextConfig.density ?? this.config.density,
        speed: nextConfig.speed ?? this.config.speed,
        greenCorridorEnabled:
          nextConfig.greenCorridorEnabled ?? this.config.greenCorridorEnabled,
      };
    }

    this.rng = new SeededRng(this.config.seed);
    this.simTime = 0;
    this.accumulator = 0;
    this.spawnCredits = 0;
    this.vehicleSeq = 1;
    this.ambulanceSeq = 1;
    this.eventSeq = 1;
    this.vehicles = [];
    this.ambulances = [];
    this.events = [];
    this.lastConflictKeys.clear();
    this.activeConflictCount = 0;
    this.completedRuns = [];
    this.totalReroutesByAmbulance.clear();

    // Clear all incidents
    for (const corridor of this.network.corridors) {
      corridor.incident = 'normal';
      corridor.incidentSince = null;
    }

    // Initialize signals with deterministic offset so intersections form realistic waves
    const profile = DENSITY_PROFILES[this.config.density];
    this.signals.clear();
    for (const node of this.network.nodes) {
      const greenDuration = profile.greenDuration;
      const yellowDuration = 3;
      const allRedDuration = 1;
      const totalCycle = (greenDuration + yellowDuration + allRedDuration) * 2;
      const offset = ((node.row * 7 + node.col * 11) + this.rng.int(0, 12)) % totalCycle;

      const signal: SignalState = {
        nodeId: node.id,
        activeAxis: 'NS',
        phase: 'green',
        phaseElapsed: 0,
        cycleOffset: offset,
        greenDuration,
        yellowDuration,
        allRedDuration,
        preemptedBy: null,
        preemptedAxis: null,
        preemptedPriority: null,
        preemptReason: null,
        preemptStartedAt: null,
      };
      advanceNormalSignal(signal, offset);
      this.signals.set(node.id, signal);
    }

    // Seed initial vehicles across the network
    this.seedInitialTraffic(profile.initialVehicles);
    this.recomputeEdgeStats();

    // Reset forecaster and take t=0 snapshot immediately
    this.forecaster.reset();
    this.forecaster.recordSnapshot(0, this.edgeCounts, this.edgeCapacities);

    this.logEvent(
      'forecast',
      'Simulation initialized',
      `Seed ${this.config.seed} · ${this.config.density.toUpperCase()} density · ${this.vehicles.length} vehicles spawned · Forecast model: ${this.forecaster.modelName}.`,
      'info',
    );
  }

  private seedInitialTraffic(count: number): void {
    const edges = this.network.edges;
    const perEdgeCount = new Map<string, number>();

    for (let i = 0; i < count; i++) {
      // Weight midtown corridors slightly higher for authentic downtown rush patterns
      let chosen: DirectedEdge | null = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = this.rng.pick(edges);
        const existing = perEdgeCount.get(candidate.id) ?? 0;
        if (existing < candidate.capacity - 2) {
          const fromNode = this.network.nodeMap.get(candidate.from)!;
          const distCenter =
            Math.abs(fromNode.row - 3.5) + Math.abs(fromNode.col - 3.5);
          const acceptProb = distCenter <= 3.5 ? 0.92 : 0.45;
          if (this.rng.next() < acceptProb || attempt === 7) {
            chosen = candidate;
            break;
          }
        }
      }
      if (!chosen) continue;

      const existing = perEdgeCount.get(chosen.id) ?? 0;
      const maxPos = chosen.lengthM - 18 - existing * (VEHICLE_MIN_GAP_M + 2);
      const progressM = Math.max(12, this.rng.range(12, Math.max(16, maxPos)));
      perEdgeCount.set(chosen.id, existing + 1);

      const maxSpeed = VEHICLE_BASE_SPEED_MPS * this.rng.range(0.86, 1.08);
      this.vehicles.push({
        id: `v-${this.vehicleSeq++}`,
        edgeId: chosen.id,
        progressM,
        speedMps: maxSpeed * 0.65,
        maxSpeedMps: maxSpeed,
        waitingTime: 0,
        stopped: false,
        nextEdgeId: this.chooseNextEdge(chosen),
        color: this.rng.pick(VEHICLE_COLORS),
        turnsRemaining: this.rng.int(4, 14),
      });
    }
  }

  private logEvent(
    category: EventCategory,
    title: string,
    detail: string,
    severity: SimulationEvent['severity'],
    extra?: {
      nodeId?: string;
      corridorId?: string;
      ambulanceId?: string;
    },
  ): void {
    this.events.unshift({
      id: `evt-${this.eventSeq++}`,
      simTime: Number(this.simTime.toFixed(1)),
      category,
      title,
      detail,
      severity,
      ...extra,
    });
    if (this.events.length > MAX_EVENTS) {
      this.events.length = MAX_EVENTS;
    }
  }

  setRunning(running: boolean): void {
    this.running = running;
  }

  isRunning(): boolean {
    return this.running;
  }

  setSpeed(speed: SimulationSpeed): void {
    this.config.speed = speed;
  }

  setDensity(density: DensityMode): void {
    this.config.density = density;
    const profile = DENSITY_PROFILES[density];
    for (const signal of this.signals.values()) {
      signal.greenDuration = profile.greenDuration;
    }
    this.logEvent(
      'forecast',
      `Traffic density changed to ${density}`,
      `Target fleet adjusted to ${profile.targetVehicles} vehicles (spawn rate ${profile.spawnRatePerSec.toFixed(1)}/s).`,
      'info',
    );
  }

  setGreenCorridorEnabled(enabled: boolean): void {
    this.config.greenCorridorEnabled = enabled;
    if (!enabled) {
      for (const signal of this.signals.values()) {
        restoreNormalCycle(signal);
      }
      this.activeConflictCount = 0;
    }
    for (const amb of this.ambulances) {
      if (amb.status === 'en-route') {
        amb.corridorActive = enabled;
        this.rerouteAmbulance(
          amb,
          enabled
            ? 'Green corridor enabled — switched to predictive A* routing'
            : 'Green corridor disabled — switched to current-congestion routing',
          true,
        );
      }
    }
    this.logEvent(
      'signal',
      enabled ? 'Predictive green corridor enabled' : 'Predictive green corridor disabled',
      enabled
        ? 'Emergency vehicles now use predicted congestion A* routing and priority signal preemption.'
        : 'All intersections restored to fixed-cycle timing.',
      enabled ? 'success' : 'warning',
    );
  }

  /**
   * Cycles a road corridor incident state: normal -> slowed -> blocked -> normal.
   * Immediately reroutes affected ambulances and logs the reason.
   */
  toggleCorridorIncident(corridorId: string, explicitStatus?: IncidentStatus): IncidentStatus | null {
    const corridor = this.network.corridorMap.get(corridorId);
    if (!corridor) return null;

    const next: IncidentStatus =
      explicitStatus ??
      (corridor.incident === 'normal'
        ? 'slowed'
        : corridor.incident === 'slowed'
          ? 'blocked'
          : 'normal');

    if (next === corridor.incident) return next;

    corridor.incident = next;
    corridor.incidentSince = next === 'normal' ? null : this.simTime;

    const label = formatCorridorLabel(this.network, corridorId);
    if (next === 'slowed') {
      this.logEvent(
        'incident',
        `Road slowed: ${label}`,
        `Speed reduced to ${Math.round(SLOWED_SPEED_FACTOR * 100)}% due to simulated incident. Checking active ambulance routes.`,
        'warning',
        { corridorId },
      );
    } else if (next === 'blocked') {
      this.logEvent(
        'incident',
        `Road blocked: ${label}`,
        `Both directions closed on ${label}. Affected ambulances will reroute immediately.`,
        'critical',
        { corridorId },
      );
    } else {
      this.logEvent(
        'incident',
        `Road cleared: ${label}`,
        `${label} reopened to normal two-way traffic.`,
        'success',
        { corridorId },
      );
    }

    // Recompute affected ambulances immediately
    for (const amb of this.ambulances) {
      if (amb.status !== 'en-route') continue;
      const usesCorridor = amb.routeEdges.slice(amb.routeIndex).some((edgeId) => {
        const edge = this.network.edgeMap.get(edgeId);
        return edge?.corridorId === corridorId;
      });
      if (usesCorridor || next === 'normal') {
        const reason =
          next === 'blocked'
            ? `Incident closed ${label}`
            : next === 'slowed'
              ? `Incident slowed ${label}`
              : `Road ${label} reopened`;
        this.rerouteAmbulance(amb, reason, true);
      }
    }

    return next;
  }

  dispatchAmbulance(
    baseId: string,
    hospitalId: string,
    priority: PriorityLevel,
  ): Ambulance | null {
    const base = this.network.facilityMap.get(baseId);
    const hospital = this.network.facilityMap.get(hospitalId);
    if (!base || !hospital) return null;

    this.recomputeEdgeStats();
    const route = findOptimalRoute(this.network, base.nodeId, hospital.nodeId, {
      usePredictedCongestion: this.config.greenCorridorEnabled,
      greenCorridorActive: this.config.greenCorridorEnabled,
      edgeCounts: this.edgeCounts,
      forecasts: this.forecaster.getAllForecasts(),
      baseSpeedMps: AMBULANCE_BASE_SPEED_MPS,
    });

    if (!route.reachable || route.routeEdges.length === 0) {
      this.logEvent(
        'dispatch',
        `Dispatch blocked: ${base.shortCode} → ${hospital.shortCode}`,
        `No passable route exists due to active road closures.`,
        'critical',
      );
      return null;
    }

    const id = `amb-${this.ambulanceSeq}`;
    const callSign = `MED-${String(this.ambulanceSeq).padStart(2, '0')}`;
    this.ambulanceSeq += 1;

    const ambulance: Ambulance = {
      id,
      callSign,
      baseId,
      hospitalId,
      priority,
      status: 'en-route',
      dispatchTime: this.simTime,
      arrivalTime: null,
      currentNodeId: base.nodeId,
      edgeId: route.routeEdges[0],
      progressM: 0,
      speedMps: AMBULANCE_BASE_SPEED_MPS * 0.5,
      routeEdges: route.routeEdges,
      routeNodes: route.routeNodes,
      routeIndex: 0,
      etaSeconds: route.estimatedTimeS,
      lastRerouteTime: this.simTime,
      stops: 0,
      waitingTime: 0,
      isCurrentlyStopped: false,
      distanceTraveledM: 0,
      preemptionsUsed: 0,
      lastRerouteReason: null,
      corridorActive: this.config.greenCorridorEnabled,
    };

    this.ambulances.push(ambulance);
    this.totalReroutesByAmbulance.set(id, 0);

    this.logEvent(
      'dispatch',
      `${callSign} dispatched (${PRIORITY_LABELS[priority]})`,
      `${base.name} → ${hospital.name} · Initial ETA ${route.estimatedTimeS.toFixed(0)}s · ${route.routeEdges.length} segments · ${this.config.greenCorridorEnabled ? 'Predictive green corridor active' : 'Standard fixed-cycle signals'}.`,
      priority === 'critical' ? 'critical' : priority === 'urgent' ? 'warning' : 'info',
      { ambulanceId: id, nodeId: base.nodeId },
    );

    return ambulance;
  }

  getRerouteCount(ambulanceId: string): number {
    return this.totalReroutesByAmbulance.get(ambulanceId) ?? 0;
  }

  /**
   * Advances the simulation by real elapsed seconds scaled by configured speed.
   */
  tickRealSeconds(realDeltaS: number): void {
    if (!this.running) return;
    const clampedReal = Math.min(0.1, Math.max(0, realDeltaS));
    this.accumulator += clampedReal * this.config.speed;

    let steps = 0;
    while (this.accumulator >= SUBSTEP_DT && steps < 20) {
      this.step(SUBSTEP_DT);
      this.accumulator -= SUBSTEP_DT;
      steps += 1;
    }
  }

  /**
   * Advances simulation deterministically by `dt` simulated seconds.
   */
  step(dt: number): void {
    this.simTime += dt;

    // 1. Spawn new regular vehicles based on density & demand wave
    this.spawnVehicles(dt);

    // 2. Count occupancy & queues before signal preemption and movement
    this.recomputeEdgeStats();

    // 3. Record 10-second snapshot for forecasting & MAE scoring
    if (Math.floor(this.simTime / SNAPSHOT_INTERVAL_S) > Math.floor((this.simTime - dt) / SNAPSHOT_INTERVAL_S)) {
      this.forecaster.recordSnapshot(this.simTime, this.edgeCounts, this.edgeCapacities);
    }

    // 4. Periodically reroute active ambulances based on updated congestion/forecasts
    for (const amb of this.ambulances) {
      if (amb.status !== 'en-route') continue;
      if (this.simTime - amb.lastRerouteTime >= REROUTE_INTERVAL_S) {
        this.rerouteAmbulance(amb, 'Periodic congestion forecast check', false);
      }
    }

    // 5. Update traffic signals (normal cycle vs priority green-wave preemption)
    this.updateSignals(dt);

    // 6. Move regular vehicles with realistic car-following and red-light queues
    this.moveVehicles(dt);

    // 7. Move ambulances along their routes
    this.moveAmbulances(dt);

    // 8. Refresh counts for crisp snapshots
    this.recomputeEdgeStats();
  }

  private spawnVehicles(dt: number): void {
    const profile = DENSITY_PROFILES[this.config.density];
    // Mild sinusoidal demand wave so +5m/+10m forecasting sees genuine trends
    const demandWave = 0.8 + 0.35 * Math.sin((this.simTime / 180) * Math.PI * 2);
    const desiredTarget = profile.targetVehicles * demandWave;

    if (this.vehicles.length >= desiredTarget + 20) return;

    const rate =
      this.vehicles.length < desiredTarget
        ? profile.spawnRatePerSec * (1.15 * demandWave)
        : profile.spawnRatePerSec * 0.45;

    this.spawnCredits += rate * dt;

    while (this.spawnCredits >= 1) {
      this.spawnCredits -= 1;
      // Pick a perimeter node entering inward
      const spawnNodeId = this.rng.pick(this.network.perimeterNodes);
      const candidates = (this.network.outgoing.get(spawnNodeId) ?? []).filter(
        (edge) => {
          const corridor = this.network.corridorMap.get(edge.corridorId);
          return (
            corridor?.incident !== 'blocked' &&
            (this.edgeCounts[edge.id] ?? 0) < edge.capacity - 1
          );
        },
      );
      if (candidates.length === 0) continue;

      const edge = this.rng.pick(candidates);
      const maxSpeed = VEHICLE_BASE_SPEED_MPS * this.rng.range(0.85, 1.1);
      this.vehicles.push({
        id: `v-${this.vehicleSeq++}`,
        edgeId: edge.id,
        progressM: 2,
        speedMps: maxSpeed * 0.4,
        maxSpeedMps: maxSpeed,
        waitingTime: 0,
        stopped: false,
        nextEdgeId: this.chooseNextEdge(edge),
        color: this.rng.pick(VEHICLE_COLORS),
        turnsRemaining: this.rng.int(5, 16),
      });
    }
  }

  private chooseNextEdge(currentEdge: DirectedEdge): string | null {
    const outgoing = this.network.outgoing.get(currentEdge.to) ?? [];
    const passable = outgoing.filter((edge) => {
      const corridor = this.network.corridorMap.get(edge.corridorId);
      return corridor?.incident !== 'blocked';
    });
    if (passable.length === 0) return null;

    // Avoid immediate U-turn if alternatives exist
    const nonUturn = passable.filter((edge) => edge.to !== currentEdge.from);
    const pool = nonUturn.length > 0 ? nonUturn : passable;

    // Slight preference to go straight (~55%) and slight bias toward downtown core
    const straight = pool.find((edge) => edge.axis === currentEdge.axis);
    if (straight && this.rng.next() < 0.55) {
      return straight.id;
    }

    // Weight edges gently so midtown has realistic busier flow waves
    const wavePhase = Math.sin((this.simTime / 240) * Math.PI * 2);
    let totalWeight = 0;
    const weights = pool.map((edge) => {
      const toNode = this.network.nodeMap.get(edge.to)!;
      const distCenter =
        Math.abs(toNode.row - 3.5) + Math.abs(toNode.col - 3.5);
      let w = distCenter <= 3.5 ? 1.55 : 0.9;
      if (wavePhase > 0 && edge.axis === 'EW') w *= 1.3;
      if (wavePhase <= 0 && edge.axis === 'NS') w *= 1.3;
      totalWeight += w;
      return w;
    });

    let r = this.rng.next() * totalWeight;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) return pool[i].id;
    }
    return pool[0].id;
  }

  private recomputeEdgeStats(): void {
    for (const edge of this.network.edges) {
      this.edgeCounts[edge.id] = 0;
      this.edgeQueues[edge.id] = 0;
    }
    for (const v of this.vehicles) {
      this.edgeCounts[v.edgeId] = (this.edgeCounts[v.edgeId] ?? 0) + 1;
      if (v.stopped || v.speedMps < 1.2) {
        this.edgeQueues[v.edgeId] = (this.edgeQueues[v.edgeId] ?? 0) + 1;
      }
    }
  }

  private rerouteAmbulance(
    amb: Ambulance,
    reason: string,
    forceLog: boolean,
  ): void {
    const hospital = this.network.facilityMap.get(amb.hospitalId);
    if (!hospital) return;

    const currentEdge = amb.edgeId ? this.network.edgeMap.get(amb.edgeId) : null;
    // Start routing from the end of the current edge so ambulance never teleports backwards
    const startNodeId = currentEdge ? currentEdge.to : amb.currentNodeId;
    const remainingOldEdges = amb.routeEdges.slice(amb.routeIndex + (currentEdge ? 1 : 0));

    const route = findOptimalRoute(this.network, startNodeId, hospital.nodeId, {
      usePredictedCongestion: amb.corridorActive,
      greenCorridorActive: amb.corridorActive,
      edgeCounts: this.edgeCounts,
      forecasts: this.forecaster.getAllForecasts(),
      baseSpeedMps: AMBULANCE_BASE_SPEED_MPS,
    });

    amb.lastRerouteTime = this.simTime;

    if (!route.reachable) {
      if (forceLog) {
        this.logEvent(
          'reroute',
          `${amb.callSign}: No alternate route`,
          `${reason}. Remaining paths to ${hospital.name} are blocked.`,
          'critical',
          { ambulanceId: amb.id },
        );
      }
      return;
    }

    const remainingOldKey = remainingOldEdges.join('|');
    const newKey = route.routeEdges.join('|');

    const distLeftOnCurrent = currentEdge
      ? Math.max(0, currentEdge.lengthM - amb.progressM)
      : 0;
    const currentSpeed = currentEdge
      ? AMBULANCE_BASE_SPEED_MPS *
        (this.network.corridorMap.get(currentEdge.corridorId)?.incident === 'slowed'
          ? SLOWED_SPEED_FACTOR
          : 1)
      : AMBULANCE_BASE_SPEED_MPS;
    amb.etaSeconds = Number((distLeftOnCurrent / currentSpeed + route.estimatedTimeS).toFixed(1));

    if (currentEdge && remainingOldKey !== newKey && startNodeId !== hospital.nodeId) {
      amb.routeEdges = [currentEdge.id, ...route.routeEdges];
      amb.routeNodes = [currentEdge.from, ...route.routeNodes];
      amb.routeIndex = 0;

      const count = (this.totalReroutesByAmbulance.get(amb.id) ?? 0) + 1;
      this.totalReroutesByAmbulance.set(amb.id, count);
      const descriptiveReason = forceLog
        ? reason
        : amb.corridorActive
          ? 'Predicted congestion shift ahead'
          : 'Current traffic congestion reroute';
      amb.lastRerouteReason = descriptiveReason;

      this.logEvent(
        'reroute',
        `${amb.callSign} rerouted`,
        `${descriptiveReason} → Updated ETA ${amb.etaSeconds.toFixed(0)}s via ${route.routeNodes.slice(0, 4).map((id) => this.network.nodeMap.get(id)?.label ?? id).join('→')}${route.routeNodes.length > 4 ? '…' : ''}.`,
        forceLog ? 'warning' : 'info',
        { ambulanceId: amb.id },
      );
    }
  }

  private updateSignals(dt: number): void {
    // Collect preemption requests per node when green corridor is enabled
    const requestsByNode = new Map<string, PreemptionRequest[]>();

    if (this.config.greenCorridorEnabled) {
      for (const amb of this.ambulances) {
        if (amb.status !== 'en-route' || !amb.edgeId) continue;

        let cumulativeEta = 0;
        let cumulativeDist = 0;
        const maxLookaheadEdges = 2;

        for (
          let i = amb.routeIndex;
          i < Math.min(amb.routeEdges.length, amb.routeIndex + maxLookaheadEdges);
          i++
        ) {
          const edge = this.network.edgeMap.get(amb.routeEdges[i]);
          if (!edge) break;
          const distOnEdge =
            i === amb.routeIndex
              ? Math.max(0, edge.lengthM - amb.progressM)
              : edge.lengthM;
          const corridor = this.network.corridorMap.get(edge.corridorId);
          const effectiveSpeed =
            AMBULANCE_BASE_SPEED_MPS *
            (corridor?.incident === 'slowed' ? SLOWED_SPEED_FACTOR : 1);
          const queueAhead = this.edgeQueues[edge.id] ?? 0;

          cumulativeDist += distOnEdge;
          cumulativeEta += distOnEdge / effectiveSpeed + queueAhead * 0.9;

          const leadTime = computePreemptionLeadTime(queueAhead, 10);
          if (cumulativeEta <= leadTime) {
            const req: PreemptionRequest = {
              ambulanceId: amb.id,
              nodeId: edge.to,
              axis: edge.axis,
              priority: amb.priority,
              etaSeconds: Number(cumulativeEta.toFixed(2)),
              queueAhead,
              distM: Number(cumulativeDist.toFixed(1)),
            };
            let list = requestsByNode.get(edge.to);
            if (!list) {
              list = [];
              requestsByNode.set(edge.to, list);
            }
            list.push(req);
          }
        }
      }
    }

    const activeConflicts = new Set<string>();

    for (const signal of this.signals.values()) {
      const reqs = requestsByNode.get(signal.nodeId);
      if (reqs && reqs.length > 0 && this.config.greenCorridorEnabled) {
        const decision = resolvePreemptionConflicts(reqs);
        if (decision.winner) {
          const winnerAmb = this.ambulances.find(
            (a) => a.id === decision.winner!.ambulanceId,
          );
          const reason = `${winnerAmb?.callSign ?? decision.winner.ambulanceId} (${PRIORITY_LABELS[decision.winner.priority]}) · ETA ${decision.winner.etaSeconds.toFixed(1)}s`;
          const isNew = applyPreemption(
            signal,
            decision.winner,
            this.simTime,
            reason,
          );
          if (isNew && winnerAmb) {
            winnerAmb.preemptionsUsed += 1;
            const nodeLabel = this.network.nodeMap.get(signal.nodeId)?.label ?? signal.nodeId;
            this.logEvent(
              'signal',
              `Green wave at ${nodeLabel} (${decision.winner.axis})`,
              `Preempted for ${winnerAmb.callSign} (${PRIORITY_LABELS[winnerAmb.priority]}) · Clearing ${decision.winner.queueAhead} queued vehicle${decision.winner.queueAhead === 1 ? '' : 's'}.`,
              'info',
              { nodeId: signal.nodeId, ambulanceId: winnerAmb.id },
            );
          }

          for (const conflict of decision.conflictsResolved) {
            const key = `${signal.nodeId}:${conflict.winnerId}:${conflict.loserId}`;
            activeConflicts.add(key);
            if (!this.lastConflictKeys.has(key)) {
              const nodeLabel = this.network.nodeMap.get(signal.nodeId)?.label ?? signal.nodeId;
              const loserAmb = this.ambulances.find((a) => a.id === conflict.loserId);
              this.logEvent(
                'signal',
                `Priority conflict resolved at ${nodeLabel}`,
                `${winnerAmb?.callSign ?? conflict.winnerId} won over ${loserAmb?.callSign ?? conflict.loserId}: ${conflict.reason}.`,
                'warning',
                { nodeId: signal.nodeId, ambulanceId: conflict.winnerId },
              );
            }
          }
        }
      } else {
        if (signal.preemptedBy) {
          const prevAmb = signal.preemptedBy;
          const restored = restoreNormalCycle(signal);
          if (restored) {
            const nodeLabel = this.network.nodeMap.get(signal.nodeId)?.label ?? signal.nodeId;
            const amb = this.ambulances.find((a) => a.id === prevAmb);
            this.logEvent(
              'signal',
              `Signal restored at ${nodeLabel}`,
              `Normal cycle resumed after ${amb?.callSign ?? prevAmb} cleared intersection.`,
              'info',
              { nodeId: signal.nodeId },
            );
          }
        }
        advanceNormalSignal(signal, dt);
      }
    }

    this.lastConflictKeys = activeConflicts;
    this.activeConflictCount = activeConflicts.size;
  }

  private moveVehicles(dt: number): void {
    // Group vehicles by directed edge and sort front-to-back
    const byEdge = new Map<string, Vehicle[]>();
    for (const v of this.vehicles) {
      let arr = byEdge.get(v.edgeId);
      if (!arr) {
        arr = [];
        byEdge.set(v.edgeId, arr);
      }
      arr.push(v);
    }

    const toRemove = new Set<string>();

    for (const [edgeId, list] of byEdge.entries()) {
      const edge = this.network.edgeMap.get(edgeId);
      if (!edge) continue;

      const corridor = this.network.corridorMap.get(edge.corridorId);
      const signal = this.signals.get(edge.to)!;
      const light = getLightColorForAxis(signal, edge.axis);
      const speedLimitFactor =
        corridor?.incident === 'slowed'
          ? SLOWED_SPEED_FACTOR
          : corridor?.incident === 'blocked'
            ? 0
            : 1.0;

      list.sort((a, b) => b.progressM - a.progressM);

      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        let targetSpeed = v.maxSpeedMps * speedLimitFactor;

        // Car following headway
        if (i > 0) {
          const leader = list[i - 1];
          const gap = leader.progressM - v.progressM;
          if (gap < VEHICLE_MIN_GAP_M) {
            targetSpeed = 0;
          } else if (gap < VEHICLE_MIN_GAP_M + 14) {
            const scale = (gap - VEHICLE_MIN_GAP_M) / 14;
            targetSpeed = Math.min(targetSpeed, Math.max(0, leader.speedMps * 0.9 + scale * 3));
          }
        }

        // Red / yellow stop line
        const stopLine = edge.lengthM - STOP_LINE_OFFSET_M;
        const distToStop = stopLine - v.progressM;
        if (light !== 'green' && distToStop >= -2 && distToStop <= 28) {
          if (distToStop <= 2.5) {
            targetSpeed = 0;
          } else {
            targetSpeed = Math.min(targetSpeed, distToStop * 0.48);
          }
        }

        // Smooth acceleration / deceleration
        if (v.speedMps < targetSpeed) {
          v.speedMps = Math.min(targetSpeed, v.speedMps + 5.5 * dt);
        } else {
          v.speedMps = Math.max(targetSpeed, v.speedMps - 8.5 * dt);
        }

        v.progressM += v.speedMps * dt;
        v.stopped = v.speedMps < 0.7;
        if (v.stopped) {
          v.waitingTime += dt;
        }

        // Intersection transition
        if (v.progressM >= edge.lengthM) {
          const nextEdgeId =
            v.nextEdgeId &&
            this.network.corridorMap.get(
              this.network.edgeMap.get(v.nextEdgeId)?.corridorId ?? '',
            )?.incident !== 'blocked'
              ? v.nextEdgeId
              : this.chooseNextEdge(edge);

          if (!nextEdgeId || v.turnsRemaining <= 0) {
            toRemove.add(v.id);
            continue;
          }

          const nextEdge = this.network.edgeMap.get(nextEdgeId)!;
          if ((this.edgeCounts[nextEdgeId] ?? 0) >= nextEdge.capacity) {
            // Downstream edge is full — hold at stop line
            v.progressM = edge.lengthM - 1;
            v.speedMps = 0;
            v.stopped = true;
            continue;
          }

          v.edgeId = nextEdgeId;
          v.progressM = Math.max(0.5, v.progressM - edge.lengthM);
          v.turnsRemaining -= 1;
          v.nextEdgeId = this.chooseNextEdge(nextEdge);
          this.edgeCounts[edgeId] = Math.max(0, (this.edgeCounts[edgeId] ?? 1) - 1);
          this.edgeCounts[nextEdgeId] = (this.edgeCounts[nextEdgeId] ?? 0) + 1;
        }
      }
    }

    if (toRemove.size > 0) {
      this.vehicles = this.vehicles.filter((v) => !toRemove.has(v.id));
    }
  }

  private moveAmbulances(dt: number): void {
    for (const amb of this.ambulances) {
      if (amb.status !== 'en-route' || !amb.edgeId) continue;

      const edge = this.network.edgeMap.get(amb.edgeId);
      if (!edge) continue;

      const corridor = this.network.corridorMap.get(edge.corridorId);
      const signal = this.signals.get(edge.to)!;
      const light = getLightColorForAxis(signal, edge.axis);
      const queueCount = this.edgeQueues[edge.id] ?? 0;

      // Determine effective speed limit considering incident and remaining queue
      let targetSpeed = AMBULANCE_BASE_SPEED_MPS;
      if (corridor?.incident === 'slowed') {
        targetSpeed *= SLOWED_SPEED_FACTOR;
      } else if (corridor?.incident === 'blocked') {
        targetSpeed = 0;
        this.rerouteAmbulance(amb, `Blocked road ahead on ${formatEdgeLabel(this.network, edge.id)}`, true);
      }

      // Queue resistance: when green corridor is active and light is green,
      // cleared shoulder allows brisk passage. When light is red or corridor is off,
      // queued regular traffic holds the ambulance.
      const vehiclesAhead = this.vehicles.filter(
        (v) => v.edgeId === edge.id && v.progressM > amb.progressM + 2,
      );
      const closestAhead = vehiclesAhead.reduce(
        (min, v) => Math.min(min, v.progressM - amb.progressM),
        Number.POSITIVE_INFINITY,
      );

      if (light === 'red' && !amb.corridorActive) {
        const stopLine = edge.lengthM - STOP_LINE_OFFSET_M;
        const distToStop = stopLine - amb.progressM;
        if (distToStop >= -2 && distToStop <= 26) {
          targetSpeed = distToStop <= 3 ? 0 : Math.min(targetSpeed, distToStop * 0.45);
        }
      } else if (light === 'red' && amb.corridorActive) {
        // Brief safe pause only until preemption flips light to green
        const stopLine = edge.lengthM - STOP_LINE_OFFSET_M;
        const distToStop = stopLine - amb.progressM;
        if (distToStop >= -2 && distToStop <= 18) {
          targetSpeed = distToStop <= 2.5 ? 0 : Math.min(targetSpeed, 4.5);
        }
      }

      if (closestAhead < 24) {
        if (amb.corridorActive && light === 'green') {
          // Emergency corridor shoulder pass as queue flushes out
          targetSpeed = Math.min(targetSpeed, AMBULANCE_BASE_SPEED_MPS * 0.72);
        } else {
          // Blocked behind queued vehicles
          targetSpeed = closestAhead < 14 ? 0 : Math.min(targetSpeed, 4.0);
        }
      } else if (!amb.corridorActive && queueCount >= 3) {
        targetSpeed *= Math.max(0.45, 1 - queueCount * 0.08);
      }

      if (amb.speedMps < targetSpeed) {
        amb.speedMps = Math.min(targetSpeed, amb.speedMps + 7.5 * dt);
      } else {
        amb.speedMps = Math.max(targetSpeed, amb.speedMps - 10 * dt);
      }

      const deltaDist = amb.speedMps * dt;
      amb.progressM += deltaDist;
      amb.distanceTraveledM += deltaDist;

      const stoppedNow = amb.speedMps < 0.85;
      if (stoppedNow) {
        amb.waitingTime += dt;
        if (!amb.isCurrentlyStopped) {
          amb.stops += 1;
        }
      }
      amb.isCurrentlyStopped = stoppedNow;

      // Update live ETA
      let eta = Math.max(0, edge.lengthM - amb.progressM) / Math.max(4, amb.speedMps || AMBULANCE_BASE_SPEED_MPS * 0.6);
      for (let i = amb.routeIndex + 1; i < amb.routeEdges.length; i++) {
        const nextE = this.network.edgeMap.get(amb.routeEdges[i]);
        if (!nextE) continue;
        const c = this.network.corridorMap.get(nextE.corridorId);
        const factor = c?.incident === 'slowed' ? SLOWED_SPEED_FACTOR : 1;
        const q = this.edgeQueues[nextE.id] ?? 0;
        const sigDelay = amb.corridorActive ? 1.1 : 5.5 + q * 1.1;
        eta += nextE.lengthM / (AMBULANCE_BASE_SPEED_MPS * factor) + sigDelay;
      }
      amb.etaSeconds = Number(eta.toFixed(1));

      // Advance to next edge or arrive at hospital
      if (amb.progressM >= edge.lengthM) {
        amb.currentNodeId = edge.to;
        const hospital = this.network.facilityMap.get(amb.hospitalId);
        if (edge.to === hospital?.nodeId || amb.routeIndex >= amb.routeEdges.length - 1) {
          amb.status = 'arrived';
          amb.arrivalTime = this.simTime;
          amb.edgeId = null;
          amb.progressM = 0;
          amb.etaSeconds = 0;
          amb.speedMps = 0;
          amb.isCurrentlyStopped = false;

          const base = this.network.facilityMap.get(amb.baseId);
          const travelTimeS = Number((this.simTime - amb.dispatchTime).toFixed(1));
          this.completedRuns.unshift({
            ambulanceId: amb.id,
            callSign: amb.callSign,
            priority: amb.priority,
            baseName: base?.name ?? amb.baseId,
            hospitalName: hospital?.name ?? amb.hospitalId,
            corridorActive: amb.corridorActive,
            travelTimeS,
            stops: amb.stops,
            waitingTimeS: Number(amb.waitingTime.toFixed(1)),
            preemptionsUsed: amb.preemptionsUsed,
            arrivedAt: Number(this.simTime.toFixed(1)),
          });

          this.logEvent(
            'arrival',
            `${amb.callSign} arrived at ${hospital?.shortCode ?? 'Hospital'}`,
            `Travel time ${travelTimeS.toFixed(1)}s · ${amb.stops} stop${amb.stops === 1 ? '' : 's'} · Wait ${amb.waitingTime.toFixed(1)}s · ${amb.preemptionsUsed} green-wave preemption${amb.preemptionsUsed === 1 ? '' : 's'}.`,
            'success',
            { ambulanceId: amb.id, nodeId: edge.to },
          );
        } else {
          amb.routeIndex += 1;
          amb.progressM = Math.max(0, amb.progressM - edge.lengthM);
          amb.edgeId = amb.routeEdges[amb.routeIndex];
        }
      }
    }
  }

  getEdgeHistory(edgeId: string): RoadHistoryPoint[] {
    return this.forecaster.getEdgeHistory(edgeId);
  }

  getSnapshot(): SimulationSnapshot {
    const signalsObj: Record<string, SignalState> = {};
    for (const [id, sig] of this.signals.entries()) {
      signalsObj[id] = { ...sig };
    }

    const forecasts = this.forecaster.getAllForecasts();

    // Top 5 edges by predicted +5m load
    const topPredictedEdges = this.network.edges
      .map((edge) => {
        const f = forecasts[edge.id];
        return {
          edgeId: edge.id,
          corridorId: edge.corridorId,
          label: formatEdgeLabel(this.network, edge.id),
          current: this.edgeCounts[edge.id] ?? 0,
          plus5m: f?.plus5m ?? (this.edgeCounts[edge.id] ?? 0),
          plus10m: f?.plus10m ?? (this.edgeCounts[edge.id] ?? 0),
          capacity: edge.capacity,
          trendPerMin: f?.trendPerMin ?? 0,
        };
      })
      .sort((a, b) => b.plus5m - a.plus5m)
      .slice(0, 6);

    return {
      simTime: Number(this.simTime.toFixed(1)),
      running: this.running,
      config: { ...this.config },
      nodes: this.network.nodes,
      corridors: this.network.corridors.map((c) => ({ ...c })),
      edges: this.network.edges,
      facilities: this.network.facilities,
      signals: signalsObj,
      vehicles: this.vehicles.map((v) => ({ ...v })),
      ambulances: this.ambulances.map((a) => ({
        ...a,
        routeEdges: [...a.routeEdges],
        routeNodes: [...a.routeNodes],
      })),
      edgeCounts: { ...this.edgeCounts },
      edgeQueues: { ...this.edgeQueues },
      forecasts,
      accuracy: this.forecaster.getAccuracy(this.simTime),
      events: [...this.events],
      activeConflictCount: this.activeConflictCount,
      completedRuns: [...this.completedRuns],
      topPredictedEdges,
    };
  }
}
