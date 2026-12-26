import type {
  ForecastAccuracy,
  RoadForecast,
  RoadHistoryPoint,
} from '../simulation/types.ts';

export const SNAPSHOT_INTERVAL_S = 10;
export const STEPS_1M = 6;   // 60s / 10s
export const STEPS_5M = 30;  // 300s / 10s
export const STEPS_10M = 60; // 600s / 10s

/**
 * Pluggable forecasting interface.
 * Replace MovingAverageTrendForecaster with an LSTM/ONNX/HTTP adapter later
 * without changing routing, signal preemption, or dashboard components.
 */
export interface TrafficForecaster {
  readonly modelName: string;
  readonly snapshotIntervalS: number;
  reset(): void;
  recordSnapshot(
    simTime: number,
    edgeCounts: Record<string, number>,
    edgeCapacities: Record<string, number>,
  ): void;
  getForecast(edgeId: string): RoadForecast | null;
  getAllForecasts(): Record<string, RoadForecast>;
  getAccuracy(simTime: number): ForecastAccuracy;
  getEdgeHistory(edgeId: string): RoadHistoryPoint[];
}

interface PendingPrediction {
  edgeId: string;
  predicted: number;
  horizon: '1m' | '5m' | '10m';
}

interface ErrorAccumulator {
  sumAbsError: number;
  count: number;
}

/**
 * Moving Average + Damped Linear Trend forecaster.
 * - Uses the last `windowSize` 10-second road snapshots.
 * - Fits an ordinary least-squares slope over the window.
 * - Extrapolates with exponential damping to avoid unrealistic linear overshoot
 *   at the +5m (30 steps) and +10m (60 steps) horizons, clamped to [0, capacity].
 */
export class MovingAverageTrendForecaster implements TrafficForecaster {
  public readonly modelName = 'Moving Average + Damped Trend';
  public readonly snapshotIntervalS = SNAPSHOT_INTERVAL_S;

  private readonly windowSize: number;
  private readonly dampingFactor: number;
  private readonly maxHistoryPerEdge: number;

  private history = new Map<string, RoadHistoryPoint[]>();
  private forecasts = new Map<string, RoadForecast>();
  private pendingByTargetStep = new Map<number, PendingPrediction[]>();
  private lastSnapshotStep = -1;
  private snapshotCount = 0;

  private errors: Record<'1m' | '5m' | '10m', ErrorAccumulator> = {
    '1m': { sumAbsError: 0, count: 0 },
    '5m': { sumAbsError: 0, count: 0 },
    '10m': { sumAbsError: 0, count: 0 },
  };

  constructor(options?: {
    windowSize?: number;
    dampingFactor?: number;
    maxHistoryPerEdge?: number;
  }) {
    this.windowSize = options?.windowSize ?? 12; // 2 minutes of 10s samples
    this.dampingFactor = options?.dampingFactor ?? 0.92;
    this.maxHistoryPerEdge = options?.maxHistoryPerEdge ?? 90; // 15 minutes
  }

  reset(): void {
    this.history.clear();
    this.forecasts.clear();
    this.pendingByTargetStep.clear();
    this.lastSnapshotStep = -1;
    this.snapshotCount = 0;
    this.errors = {
      '1m': { sumAbsError: 0, count: 0 },
      '5m': { sumAbsError: 0, count: 0 },
      '10m': { sumAbsError: 0, count: 0 },
    };
  }

  private dampedSum(steps: number): number {
    // sum_{k=1..steps} phi^k = phi * (1 - phi^steps) / (1 - phi)
    const phi = this.dampingFactor;
    if (Math.abs(1 - phi) < 1e-6) return steps;
    return (phi * (1 - Math.pow(phi, steps))) / (1 - phi);
  }

  private computePrediction(
    points: RoadHistoryPoint[],
    capacity: number,
  ): {
    mean: number;
    slopePerStep: number;
    plus1m: number;
    plus5m: number;
    plus10m: number;
    confidence: number;
  } {
    const slice = points.slice(-this.windowSize);
    const n = slice.length;
    if (n === 0) {
      return {
        mean: 0,
        slopePerStep: 0,
        plus1m: 0,
        plus5m: 0,
        plus10m: 0,
        confidence: 0,
      };
    }

    let sumY = 0;
    for (let i = 0; i < n; i++) {
      sumY += slice[i].actual;
    }
    const mean = sumY / n;

    // Linear regression slope (vehicles per 10s step)
    let slopePerStep = 0;
    if (n >= 2) {
      const meanX = (n - 1) / 2;
      let num = 0;
      let den = 0;
      for (let i = 0; i < n; i++) {
        const dx = i - meanX;
        num += dx * (slice[i].actual - mean);
        den += dx * dx;
      }
      if (den > 0) {
        slopePerStep = num / den;
      }
    }

    // Clamp extreme single-burst slopes
    const maxSlope = capacity * 0.12;
    const clampedSlope = Math.max(-maxSlope, Math.min(maxSlope, slopePerStep));

    // Anchor slightly toward recent mean + latest reading for responsive tracking
    const latest = slice[n - 1].actual;
    const level = 0.65 * mean + 0.35 * latest;

    const clamp = (v: number) => Math.max(0, Math.min(capacity, v));

    return {
      mean,
      slopePerStep: clampedSlope,
      plus1m: clamp(level + clampedSlope * this.dampedSum(STEPS_1M)),
      plus5m: clamp(level + clampedSlope * this.dampedSum(STEPS_5M)),
      plus10m: clamp(level + clampedSlope * this.dampedSum(STEPS_10M)),
      confidence: Math.min(1, n / this.windowSize),
    };
  }

  recordSnapshot(
    simTime: number,
    edgeCounts: Record<string, number>,
    edgeCapacities: Record<string, number>,
  ): void {
    const step = Math.floor(simTime / this.snapshotIntervalS);
    if (step <= this.lastSnapshotStep) {
      return;
    }
    this.lastSnapshotStep = step;
    this.snapshotCount += 1;

    // 1. Score any previously queued forecasts whose target step just arrived
    const due = this.pendingByTargetStep.get(step);
    if (due) {
      for (const pred of due) {
        const actual = edgeCounts[pred.edgeId] ?? 0;
        const absErr = Math.abs(actual - pred.predicted);
        const acc = this.errors[pred.horizon];
        acc.sumAbsError += absErr;
        acc.count += 1;
      }
      this.pendingByTargetStep.delete(step);
    }

    const matched1m = new Map<string, number>();
    const matched5m = new Map<string, number>();
    if (due) {
      for (const pred of due) {
        if (pred.horizon === '1m') matched1m.set(pred.edgeId, pred.predicted);
        if (pred.horizon === '5m') matched5m.set(pred.edgeId, pred.predicted);
      }
    }

    // 2. Append new actual observation and compute fresh +1m/+5m/+10m forecasts
    const queuePending = (
      targetStep: number,
      edgeId: string,
      predicted: number,
      horizon: '1m' | '5m' | '10m',
    ) => {
      let bucket = this.pendingByTargetStep.get(targetStep);
      if (!bucket) {
        bucket = [];
        this.pendingByTargetStep.set(targetStep, bucket);
      }
      bucket.push({ edgeId, predicted, horizon });
    };

    const recordedTime = step * this.snapshotIntervalS;
    for (const edgeId of Object.keys(edgeCounts)) {
      const actual = edgeCounts[edgeId] ?? 0;
      const capacity = edgeCapacities[edgeId] ?? 10;

      let hist = this.history.get(edgeId);
      if (!hist) {
        hist = [];
        this.history.set(edgeId, hist);
      }

      hist.push({
        simTime: recordedTime,
        actual,
        predicted1m: matched1m.get(edgeId) ?? null,
        predicted5m: matched5m.get(edgeId) ?? null,
      });

      if (hist.length > this.maxHistoryPerEdge) {
        hist.shift();
      }

      const pred = this.computePrediction(hist, capacity);
      this.forecasts.set(edgeId, {
        edgeId,
        currentCount: actual,
        plus5m: Number(pred.plus5m.toFixed(2)),
        plus10m: Number(pred.plus10m.toFixed(2)),
        trendPerMin: Number((pred.slopePerStep * 6).toFixed(2)),
        confidence: Number(pred.confidence.toFixed(2)),
      });

      queuePending(step + STEPS_1M, edgeId, pred.plus1m, '1m');
      queuePending(step + STEPS_5M, edgeId, pred.plus5m, '5m');
      queuePending(step + STEPS_10M, edgeId, pred.plus10m, '10m');
    }
  }

  getForecast(edgeId: string): RoadForecast | null {
    return this.forecasts.get(edgeId) ?? null;
  }

  getAllForecasts(): Record<string, RoadForecast> {
    const out: Record<string, RoadForecast> = {};
    for (const [edgeId, forecast] of this.forecasts.entries()) {
      out[edgeId] = forecast;
    }
    return out;
  }

  getAccuracy(simTime: number): ForecastAccuracy {
    const nextSnapshotAt = (this.lastSnapshotStep + 1) * this.snapshotIntervalS;
    return {
      sampleSnapshots: this.snapshotCount,
      oneMinMae:
        this.errors['1m'].count > 0
          ? Number((this.errors['1m'].sumAbsError / this.errors['1m'].count).toFixed(2))
          : null,
      oneMinSamples: this.errors['1m'].count,
      fiveMinMae:
        this.errors['5m'].count > 0
          ? Number((this.errors['5m'].sumAbsError / this.errors['5m'].count).toFixed(2))
          : null,
      fiveMinSamples: this.errors['5m'].count,
      tenMinMae:
        this.errors['10m'].count > 0
          ? Number((this.errors['10m'].sumAbsError / this.errors['10m'].count).toFixed(2))
          : null,
      tenMinSamples: this.errors['10m'].count,
      nextSnapshotIn: Math.max(0, Number((nextSnapshotAt - simTime).toFixed(1))),
    };
  }

  getEdgeHistory(edgeId: string): RoadHistoryPoint[] {
    return this.history.get(edgeId) ?? [];
  }
}
