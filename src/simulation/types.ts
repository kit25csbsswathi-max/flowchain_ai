export type DensityMode = 'low' | 'medium' | 'peak';
export type SimulationSpeed = 1 | 2 | 5;
export type PriorityLevel = 'critical' | 'urgent' | 'standard';
export type SignalAxis = 'NS' | 'EW';
export type LightColor = 'green' | 'yellow' | 'red';
export type IncidentStatus = 'normal' | 'slowed' | 'blocked';
export type ForecastViewMode = 'current' | 'plus5m' | 'plus10m';

export type EventCategory =
  | 'dispatch'
  | 'reroute'
  | 'signal'
  | 'incident'
  | 'arrival'
  | 'forecast';

export interface GridNode {
  id: string;
  row: number;
  col: number;
  label: string;
  x: number; // meters
  y: number; // meters
  kind: 'intersection' | 'hospital' | 'base';
  facilityId?: string;
  facilityName?: string;
}

export interface DirectedEdge {
  id: string;
  corridorId: string;
  from: string;
  to: string;
  axis: SignalAxis;
  dir: 1 | -1; // +1 = east/south, -1 = west/north
  lengthM: number;
  baseSpeedMps: number;
  capacity: number;
}

export interface RoadCorridor {
  id: string;
  nodeA: string;
  nodeB: string;
  axis: SignalAxis;
  edgeAB: string;
  edgeBA: string;
  incident: IncidentStatus;
  incidentSince: number | null;
}

export interface Facility {
  id: string;
  name: string;
  shortCode: string;
  kind: 'hospital' | 'base';
  nodeId: string;
}

export interface SignalState {
  nodeId: string;
  activeAxis: SignalAxis;
  phase: 'green' | 'yellow' | 'all-red';
  phaseElapsed: number;
  cycleOffset: number;
  greenDuration: number;
  yellowDuration: number;
  allRedDuration: number;
  preemptedBy: string | null;
  preemptedAxis: SignalAxis | null;
  preemptedPriority: PriorityLevel | null;
  preemptReason: string | null;
  preemptStartedAt: number | null;
}

export interface PreemptionRequest {
  ambulanceId: string;
  nodeId: string;
  axis: SignalAxis;
  priority: PriorityLevel;
  etaSeconds: number;
  queueAhead: number;
  distM: number;
}

export interface PreemptionDecision {
  winner: PreemptionRequest | null;
  conflictsResolved: Array<{
    winnerId: string;
    loserId: string;
    reason: string;
  }>;
}

export interface Vehicle {
  id: string;
  edgeId: string;
  progressM: number; // 0..lengthM
  speedMps: number;
  maxSpeedMps: number;
  waitingTime: number;
  stopped: boolean;
  nextEdgeId: string | null;
  color: string;
  turnsRemaining: number;
}

export interface Ambulance {
  id: string;
  callSign: string;
  baseId: string;
  hospitalId: string;
  priority: PriorityLevel;
  status: 'en-route' | 'arrived';
  dispatchTime: number;
  arrivalTime: number | null;
  currentNodeId: string;
  edgeId: string | null;
  progressM: number;
  speedMps: number;
  routeEdges: string[];
  routeNodes: string[];
  routeIndex: number;
  etaSeconds: number;
  lastRerouteTime: number;
  stops: number;
  waitingTime: number;
  isCurrentlyStopped: boolean;
  distanceTraveledM: number;
  preemptionsUsed: number;
  lastRerouteReason: string | null;
  corridorActive: boolean;
}

export interface SimulationEvent {
  id: string;
  simTime: number;
  category: EventCategory;
  title: string;
  detail: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  nodeId?: string;
  corridorId?: string;
  ambulanceId?: string;
}

export interface RoadForecast {
  edgeId: string;
  currentCount: number;
  plus5m: number;
  plus10m: number;
  trendPerMin: number;
  confidence: number; // 0..1 based on sample count
}

export interface ForecastAccuracy {
  sampleSnapshots: number;
  oneMinMae: number | null;
  oneMinSamples: number;
  fiveMinMae: number | null;
  fiveMinSamples: number;
  tenMinMae: number | null;
  tenMinSamples: number;
  nextSnapshotIn: number;
}

export interface RoadHistoryPoint {
  simTime: number;
  actual: number;
  predicted1m?: number | null;
  predicted5m?: number | null;
}

export interface CorridorMetrics {
  runLabel: string;
  travelTimeS: number;
  stops: number;
  waitingTimeS: number;
  distanceM: number;
  preemptions: number;
  reroutes: number;
  routeNodes: string[];
  arrived: boolean;
}

export interface BenchmarkResult {
  id: string;
  createdAt: string;
  seed: number;
  density: DensityMode;
  baseId: string;
  hospitalId: string;
  priority: PriorityLevel;
  withIncident: boolean;
  incidentCorridorLabel: string | null;
  withoutCorridor: CorridorMetrics;
  withCorridor: CorridorMetrics;
  timeSavedS: number;
  timeSavedPct: number;
  waitingSavedS: number;
  stopsReduced: number;
}

export interface SimulationConfig {
  seed: number;
  density: DensityMode;
  speed: SimulationSpeed;
  greenCorridorEnabled: boolean;
}

export interface SimulationSnapshot {
  simTime: number;
  running: boolean;
  config: SimulationConfig;
  nodes: GridNode[];
  corridors: RoadCorridor[];
  edges: DirectedEdge[];
  facilities: Facility[];
  signals: Record<string, SignalState>;
  vehicles: Vehicle[];
  ambulances: Ambulance[];
  edgeCounts: Record<string, number>;
  edgeQueues: Record<string, number>;
  forecasts: Record<string, RoadForecast>;
  accuracy: ForecastAccuracy;
  events: SimulationEvent[];
  activeConflictCount: number;
  completedRuns: Array<{
    ambulanceId: string;
    callSign: string;
    priority: PriorityLevel;
    baseName: string;
    hospitalName: string;
    corridorActive: boolean;
    travelTimeS: number;
    stops: number;
    waitingTimeS: number;
    preemptionsUsed: number;
    arrivedAt: number;
  }>;
  topPredictedEdges: Array<{
    edgeId: string;
    corridorId: string;
    label: string;
    current: number;
    plus5m: number;
    plus10m: number;
    capacity: number;
    trendPerMin: number;
  }>;
}
