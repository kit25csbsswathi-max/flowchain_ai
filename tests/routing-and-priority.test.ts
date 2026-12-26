import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MovingAverageTrendForecaster } from '../src/prediction/forecaster.ts';
import { findOptimalRoute } from '../src/routing/astar.ts';
import {
  computePreemptionLeadTime,
  resolvePreemptionConflicts,
} from '../src/signals/priority.ts';
import { runSameSeedComparison } from '../src/simulation/comparison.ts';
import {
  corridorIdFor,
  createGridNetwork,
  edgeIdFor,
  nodeIdFor,
} from '../src/simulation/network.ts';
import type { PreemptionRequest, RoadForecast } from '../src/simulation/types.ts';

describe('A* Routing', () => {
  it('finds a minimal Manhattan path on an uncongested grid', () => {
    const network = createGridNetwork();
    const start = nodeIdFor(1, 1);
    const goal = nodeIdFor(1, 6);

    const route = findOptimalRoute(network, start, goal, {
      usePredictedCongestion: false,
      greenCorridorActive: true,
      edgeCounts: {},
      forecasts: {},
    });

    assert.equal(route.reachable, true);
    assert.equal(route.routeEdges.length, 5);
    assert.equal(route.routeNodes[0], start);
    assert.equal(route.routeNodes[route.routeNodes.length - 1], goal);
  });

  it('reroutes completely around a blocked corridor', () => {
    const network = createGridNetwork();
    const blockedId = corridorIdFor(nodeIdFor(1, 3), nodeIdFor(1, 4));
    network.corridorMap.get(blockedId)!.incident = 'blocked';

    const route = findOptimalRoute(network, nodeIdFor(1, 1), nodeIdFor(1, 6), {
      usePredictedCongestion: true,
      greenCorridorActive: true,
      edgeCounts: {},
      forecasts: {},
    });

    assert.equal(route.reachable, true);
    for (const edgeId of route.routeEdges) {
      const edge = network.edgeMap.get(edgeId)!;
      assert.notEqual(
        edge.corridorId,
        blockedId,
        'Route must never traverse a blocked road',
      );
    }
  });

  it('returns unreachable when destination is completely isolated by blocks', () => {
    const network = createGridNetwork();
    const goal = nodeIdFor(0, 0);
    for (const edge of network.incoming.get(goal)!) {
      network.corridorMap.get(edge.corridorId)!.incident = 'blocked';
    }

    const route = findOptimalRoute(network, nodeIdFor(2, 2), goal, {
      usePredictedCongestion: false,
      greenCorridorActive: true,
      edgeCounts: {},
      forecasts: {},
    });

    assert.equal(route.reachable, false);
    assert.equal(route.routeEdges.length, 0);
  });

  it('avoids roads with high predicted congestion when predictive routing is enabled', () => {
    const network = createGridNetwork();
    const edgeCounts: Record<string, number> = {};
    const forecasts: Record<string, RoadForecast> = {};

    // Direct row-1 corridor looks empty right now, but forecast predicts heavy jam
    for (let c = 1; c < 6; c++) {
      const eId = edgeIdFor(nodeIdFor(1, c), nodeIdFor(1, c + 1));
      edgeCounts[eId] = 0;
      forecasts[eId] = {
        edgeId: eId,
        currentCount: 0,
        plus5m: 9.8,
        plus10m: 9.9,
        trendPerMin: 2.5,
        confidence: 1,
      };
    }

    const reactive = findOptimalRoute(network, nodeIdFor(1, 1), nodeIdFor(1, 6), {
      usePredictedCongestion: false,
      greenCorridorActive: false,
      edgeCounts,
      forecasts,
    });
    const predictive = findOptimalRoute(network, nodeIdFor(1, 1), nodeIdFor(1, 6), {
      usePredictedCongestion: true,
      greenCorridorActive: true,
      edgeCounts,
      forecasts,
    });

    assert.equal(reactive.routeEdges.length, 5);
    assert.ok(
      predictive.routeNodes.some((n) => !n.startsWith('r1')),
      'Predictive A* should bypass heavily forecasted row-1 corridor',
    );
  });
});

describe('Signal Priority Conflict Resolution', () => {
  it('awards green wave to higher priority regardless of arrival order', () => {
    const requests: PreemptionRequest[] = [
      {
        ambulanceId: 'amb-standard',
        nodeId: 'r3c3',
        axis: 'EW',
        priority: 'standard',
        etaSeconds: 2.1,
        queueAhead: 2,
        distM: 40,
      },
      {
        ambulanceId: 'amb-critical',
        nodeId: 'r3c3',
        axis: 'NS',
        priority: 'critical',
        etaSeconds: 7.4,
        queueAhead: 3,
        distM: 120,
      },
      {
        ambulanceId: 'amb-urgent',
        nodeId: 'r3c3',
        axis: 'EW',
        priority: 'urgent',
        etaSeconds: 4.0,
        queueAhead: 1,
        distM: 70,
      },
    ];

    const decision = resolvePreemptionConflicts(requests);
    assert.equal(decision.winner?.ambulanceId, 'amb-critical');
    assert.equal(decision.winner?.axis, 'NS');
    assert.equal(decision.conflictsResolved.length, 2);
  });

  it('breaks equal priority ties by earlier predicted arrival time', () => {
    const requests: PreemptionRequest[] = [
      {
        ambulanceId: 'amb-1',
        nodeId: 'r4c4',
        axis: 'NS',
        priority: 'urgent',
        etaSeconds: 6.5,
        queueAhead: 2,
        distM: 110,
      },
      {
        ambulanceId: 'amb-2',
        nodeId: 'r4c4',
        axis: 'EW',
        priority: 'urgent',
        etaSeconds: 3.2,
        queueAhead: 1,
        distM: 55,
      },
    ];

    const decision = resolvePreemptionConflicts(requests);
    assert.equal(decision.winner?.ambulanceId, 'amb-2');
    assert.ok(
      decision.conflictsResolved[0].reason.includes('earlier arrival'),
      'Conflict log should explain earlier arrival tie-break',
    );
  });

  it('scales preemption lead time upward for longer queues', () => {
    const emptyLead = computePreemptionLeadTime(0, 9);
    const queuedLead = computePreemptionLeadTime(5, 9);
    assert.ok(queuedLead > emptyLead);
    assert.equal(emptyLead, 9);
  });
});

describe('Moving Average + Trend Forecaster', () => {
  it('detects upward trend and records non-negative MAE once horizon arrives', () => {
    const forecaster = new MovingAverageTrendForecaster();
    const caps = { e1: 10 };

    // Feed 10 snapshots (0s..90s) with steady upward rise
    for (let s = 0; s <= 9; s++) {
      forecaster.recordSnapshot(s * 10, { e1: Math.min(10, 1 + s * 0.6) }, caps);
    }

    const f = forecaster.getForecast('e1');
    assert.ok(f !== null);
    assert.ok(f.trendPerMin > 0, 'Rising sequence must produce positive trend');
    assert.ok(f.plus5m >= f.currentCount, 'Forecast +5m should reflect rising demand');

    const acc = forecaster.getAccuracy(90);
    assert.equal(acc.oneMinSamples > 0, true);
    assert.ok(acc.oneMinMae !== null && acc.oneMinMae >= 0);
  });
});

describe('Deterministic Same-Seed Benchmark', () => {
  it('produces identical results for identical seeds', () => {
    const run1 = runSameSeedComparison({
      seed: 12345,
      density: 'medium',
      baseId: 'base-west',
      hospitalId: 'hosp-north',
      priority: 'critical',
    });
    const run2 = runSameSeedComparison({
      seed: 12345,
      density: 'medium',
      baseId: 'base-west',
      hospitalId: 'hosp-north',
      priority: 'critical',
    });

    assert.equal(run1.withCorridor.travelTimeS, run2.withCorridor.travelTimeS);
    assert.equal(run1.withoutCorridor.travelTimeS, run2.withoutCorridor.travelTimeS);
    assert.equal(run1.withCorridor.stops, run2.withCorridor.stops);
    assert.equal(run1.withoutCorridor.stops, run2.withoutCorridor.stops);
  });
});
