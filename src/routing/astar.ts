import {
  AMBULANCE_BASE_SPEED_MPS,
  SLOWED_SPEED_FACTOR,
  type GridNetwork,
} from '../simulation/network.ts';
import type { DirectedEdge, RoadForecast } from '../simulation/types.ts';

export interface RouteOptions {
  usePredictedCongestion: boolean;
  greenCorridorActive: boolean;
  edgeCounts: Record<string, number>;
  forecasts: Record<string, RoadForecast>;
  baseSpeedMps?: number;
}

export interface RouteResult {
  routeEdges: string[];
  routeNodes: string[];
  estimatedTimeS: number;
  reachable: boolean;
  avoidedSlowOrBlocked: boolean;
}

/**
 * Estimates travel time (seconds) for an emergency vehicle across a directed edge,
 * blending current vehicle density, predicted +5m / +10m congestion, and road incidents.
 */
export function estimateEdgeTravelTime(
  edge: DirectedEdge,
  network: GridNetwork,
  elapsedEtaS: number,
  options: RouteOptions,
): number {
  const corridor = network.corridorMap.get(edge.corridorId);
  if (corridor?.incident === 'blocked') {
    return Number.POSITIVE_INFINITY;
  }

  const baseSpeed = options.baseSpeedMps ?? AMBULANCE_BASE_SPEED_MPS;
  const incidentFactor =
    corridor?.incident === 'slowed' ? SLOWED_SPEED_FACTOR : 1.0;

  const currentCount = options.edgeCounts[edge.id] ?? 0;
  let effectiveCount = currentCount;

  if (options.usePredictedCongestion) {
    const forecast = options.forecasts[edge.id];
    if (forecast && forecast.confidence > 0) {
      // Blend current count toward +5m / +10m forecasts so emerging bottlenecks
      // trigger proactive rerouting before the ambulance arrives in gridlock.
      const horizonWeight5 = Math.min(0.7, 0.5 + (elapsedEtaS / 300) * 0.2);
      const horizonWeight10 =
        elapsedEtaS > 60 ? Math.min(0.25, ((elapsedEtaS - 60) / 420) * 0.25) : 0;
      const currentWeight = Math.max(0.15, 1 - horizonWeight5 - horizonWeight10);
      effectiveCount =
        currentCount * currentWeight +
        forecast.plus5m * horizonWeight5 +
        forecast.plus10m * horizonWeight10;
    }
  }

  // Smooth BPR-style congestion factor reflecting real urban queuing delay
  const ratio = Math.max(0, effectiveCount / Math.max(1, edge.capacity));
  const congestionSlowdown = 1 + 2.2 * Math.pow(ratio, 1.75);
  const freeFlowTime = edge.lengthM / (baseSpeed * incidentFactor);

  // Average intersection delay is sharply lower with predictive green-wave preemption
  const signalPenalty = options.greenCorridorActive
    ? 0.9 + ratio * 2.2
    : 5.5 + ratio * 5.0;

  return freeFlowTime * congestionSlowdown + signalPenalty;
}

/**
 * Computes the fastest path between two intersections using A*.
 * Heuristic: Manhattan distance / max emergency speed (admissible).
 */
export function findOptimalRoute(
  network: GridNetwork,
  startNodeId: string,
  goalNodeId: string,
  options: RouteOptions,
): RouteResult {
  if (startNodeId === goalNodeId) {
    return {
      routeEdges: [],
      routeNodes: [startNodeId],
      estimatedTimeS: 0,
      reachable: true,
      avoidedSlowOrBlocked: false,
    };
  }

  const startNode = network.nodeMap.get(startNodeId);
  const goalNode = network.nodeMap.get(goalNodeId);
  if (!startNode || !goalNode) {
    return {
      routeEdges: [],
      routeNodes: [],
      estimatedTimeS: Number.POSITIVE_INFINITY,
      reachable: false,
      avoidedSlowOrBlocked: false,
    };
  }

  const maxSpeed = options.baseSpeedMps ?? AMBULANCE_BASE_SPEED_MPS;
  const heuristic = (nodeId: string): number => {
    const n = network.nodeMap.get(nodeId);
    if (!n) return 0;
    const manhattan = Math.abs(n.x - goalNode.x) + Math.abs(n.y - goalNode.y);
    return manhattan / maxSpeed;
  };

  const openSet = new Set<string>([startNodeId]);
  const closedSet = new Set<string>();
  const cameFromNode = new Map<string, string>();
  const cameFromEdge = new Map<string, string>();

  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const fScore = new Map<string, number>([[startNodeId, heuristic(startNodeId)]]);

  let avoidedSlowOrBlocked = false;

  while (openSet.size > 0) {
    let current = '';
    let bestF = Number.POSITIVE_INFINITY;
    for (const id of openSet) {
      const score = fScore.get(id) ?? Number.POSITIVE_INFINITY;
      if (score < bestF) {
        bestF = score;
        current = id;
      }
    }

    if (current === goalNodeId) {
      const routeEdges: string[] = [];
      const routeNodes: string[] = [current];
      let trace = current;
      while (cameFromEdge.has(trace)) {
        const edgeId = cameFromEdge.get(trace)!;
        const prevNode = cameFromNode.get(trace)!;
        routeEdges.unshift(edgeId);
        routeNodes.unshift(prevNode);
        trace = prevNode;
      }
      return {
        routeEdges,
        routeNodes,
        estimatedTimeS: Number((gScore.get(goalNodeId) ?? 0).toFixed(1)),
        reachable: true,
        avoidedSlowOrBlocked,
      };
    }

    openSet.delete(current);
    closedSet.add(current);

    const neighbors = network.outgoing.get(current) ?? [];
    const currentG = gScore.get(current) ?? Number.POSITIVE_INFINITY;

    for (const edge of neighbors) {
      if (closedSet.has(edge.to)) continue;

      const corridor = network.corridorMap.get(edge.corridorId);
      if (corridor && corridor.incident !== 'normal') {
        avoidedSlowOrBlocked = true;
      }

      const cost = estimateEdgeTravelTime(edge, network, currentG, options);
      if (!Number.isFinite(cost)) {
        continue;
      }

      const tentativeG = currentG + cost;
      const existingG = gScore.get(edge.to) ?? Number.POSITIVE_INFINITY;
      if (tentativeG < existingG) {
        cameFromNode.set(edge.to, current);
        cameFromEdge.set(edge.to, edge.id);
        gScore.set(edge.to, tentativeG);
        fScore.set(edge.to, tentativeG + heuristic(edge.to));
        openSet.add(edge.to);
      }
    }
  }

  return {
    routeEdges: [],
    routeNodes: [],
    estimatedTimeS: Number.POSITIVE_INFINITY,
    reachable: false,
    avoidedSlowOrBlocked,
  };
}
