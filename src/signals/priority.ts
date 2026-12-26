import type {
  LightColor,
  PreemptionDecision,
  PreemptionRequest,
  PriorityLevel,
  SignalAxis,
  SignalState,
} from '../simulation/types.ts';

export const PRIORITY_RANK: Record<PriorityLevel, number> = {
  critical: 3,
  urgent: 2,
  standard: 1,
};

export const PRIORITY_LABELS: Record<PriorityLevel, string> = {
  critical: 'Critical',
  urgent: 'Urgent',
  standard: 'Standard',
};

/**
 * Compares two preemption requests for the same intersection.
 * Returns < 0 if `a` wins, > 0 if `b` wins.
 * Rules:
 *  1. Higher priority wins (critical > urgent > standard).
 *  2. Ties go to the earlier predicted arrival (lower etaSeconds).
 *  3. Exact ETA ties break deterministically by ambulanceId ascending.
 */
export function comparePreemptionRequests(
  a: PreemptionRequest,
  b: PreemptionRequest,
): number {
  const rankDiff = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
  if (rankDiff !== 0) return rankDiff;

  const etaDiff = a.etaSeconds - b.etaSeconds;
  if (Math.abs(etaDiff) > 0.05) return etaDiff;

  return a.ambulanceId.localeCompare(b.ambulanceId);
}

/**
 * Calculates how many seconds ahead of an ambulance's ETA the intersection should
 * turn green so queued regular vehicles clear out before arrival.
 */
export function computePreemptionLeadTime(
  queueAhead: number,
  baseLeadS: number = 9,
): number {
  const clearanceBonus = Math.min(12, Math.max(0, queueAhead) * 1.8);
  return baseLeadS + clearanceBonus;
}

/**
 * Resolves all active preemption requests at a single intersection.
 * Higher priority wins conflicts; ties go to the earlier arrival.
 */
export function resolvePreemptionConflicts(
  requests: PreemptionRequest[],
): PreemptionDecision {
  if (requests.length === 0) {
    return { winner: null, conflictsResolved: [] };
  }

  const sorted = [...requests].sort(comparePreemptionRequests);
  const winner = sorted[0];
  const conflictsResolved: PreemptionDecision['conflictsResolved'] = [];

  for (let i = 1; i < sorted.length; i++) {
    const loser = sorted[i];
    if (loser.axis !== winner.axis) {
      let reason = '';
      if (PRIORITY_RANK[winner.priority] > PRIORITY_RANK[loser.priority]) {
        reason = `${PRIORITY_LABELS[winner.priority]} priority outranks ${PRIORITY_LABELS[loser.priority]}`;
      } else if (Math.abs(winner.etaSeconds - loser.etaSeconds) > 0.05) {
        reason = `Equal ${PRIORITY_LABELS[winner.priority]} priority; earlier arrival (${winner.etaSeconds.toFixed(1)}s vs ${loser.etaSeconds.toFixed(1)}s)`;
      } else {
        reason = `Equal priority and arrival time; deterministic ID tie-break (${winner.ambulanceId})`;
      }
      conflictsResolved.push({
        winnerId: winner.ambulanceId,
        loserId: loser.ambulanceId,
        reason,
      });
    }
  }

  return { winner, conflictsResolved };
}

/**
 * Returns the current display/control light color for vehicles approaching on `axis`.
 */
export function getLightColorForAxis(
  signal: SignalState,
  axis: SignalAxis,
): LightColor {
  if (signal.phase === 'all-red') return 'red';
  if (signal.activeAxis !== axis) return 'red';
  return signal.phase === 'green' ? 'green' : 'yellow';
}

/**
 * Advances a normal (unpreempted) signal cycle through green -> yellow -> all-red -> switch axis.
 */
export function advanceNormalSignal(signal: SignalState, dt: number): void {
  signal.phaseElapsed += dt;

  if (signal.phase === 'green' && signal.phaseElapsed >= signal.greenDuration) {
    signal.phase = 'yellow';
    signal.phaseElapsed = 0;
  } else if (
    signal.phase === 'yellow' &&
    signal.phaseElapsed >= signal.yellowDuration
  ) {
    signal.phase = 'all-red';
    signal.phaseElapsed = 0;
  } else if (
    signal.phase === 'all-red' &&
    signal.phaseElapsed >= signal.allRedDuration
  ) {
    signal.activeAxis = signal.activeAxis === 'NS' ? 'EW' : 'NS';
    signal.phase = 'green';
    signal.phaseElapsed = 0;
  }
}

/**
 * Forces a safe transition to the winning ambulance's travel axis so the queue clears.
 * If the perpendicular axis is currently green, switches quickly via yellow before granting green.
 */
export function applyPreemption(
  signal: SignalState,
  winner: PreemptionRequest,
  simTime: number,
  reason: string,
): boolean {
  const newlyPreempted = signal.preemptedBy !== winner.ambulanceId || signal.preemptedAxis !== winner.axis;

  signal.preemptedBy = winner.ambulanceId;
  signal.preemptedAxis = winner.axis;
  signal.preemptedPriority = winner.priority;
  signal.preemptReason = reason;
  if (newlyPreempted) {
    signal.preemptStartedAt = simTime;
  }

  if (signal.activeAxis === winner.axis) {
    signal.phase = 'green';
    signal.phaseElapsed = Math.min(signal.phaseElapsed, signal.greenDuration * 0.4);
  } else if (signal.phase === 'green') {
    // Expedite yellow clearance for conflicting traffic
    signal.phase = 'yellow';
    signal.phaseElapsed = Math.max(signal.phaseElapsed, signal.yellowDuration * 0.5);
  } else if (signal.phase === 'yellow' && signal.phaseElapsed >= 1.2) {
    signal.activeAxis = winner.axis;
    signal.phase = 'green';
    signal.phaseElapsed = 0;
  } else if (signal.phase === 'all-red' && signal.phaseElapsed >= 0.4) {
    signal.activeAxis = winner.axis;
    signal.phase = 'green';
    signal.phaseElapsed = 0;
  }

  return newlyPreempted;
}

/**
 * Restores a previously preempted intersection back to its normal cycle timing.
 */
export function restoreNormalCycle(signal: SignalState): boolean {
  if (!signal.preemptedBy) return false;
  signal.preemptedBy = null;
  signal.preemptedAxis = null;
  signal.preemptedPriority = null;
  signal.preemptReason = null;
  signal.preemptStartedAt = null;
  signal.phase = 'green';
  signal.phaseElapsed = 0;
  return true;
}
