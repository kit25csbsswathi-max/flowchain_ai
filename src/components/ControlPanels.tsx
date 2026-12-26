import React, { useState } from 'react';
import { Ambulance, AlertTriangle, Navigation, Radio } from 'lucide-react';
import { PRIORITY_LABELS } from '../signals/priority.ts';
import type { PriorityLevel, SimulationSnapshot } from '../simulation/types.ts';

export function formatSimClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface DispatchPanelProps {
  snapshot: SimulationSnapshot;
  onDispatch: (baseId: string, hospitalId: string, priority: PriorityLevel) => void;
}

export const DispatchPanel: React.FC<DispatchPanelProps> = ({
  snapshot,
  onDispatch,
}) => {
  const bases = snapshot.facilities.filter((f) => f.kind === 'base');
  const hospitals = snapshot.facilities.filter((f) => f.kind === 'hospital');

  const [baseId, setBaseId] = useState(bases[0]?.id ?? 'base-west');
  const [hospitalId, setHospitalId] = useState(hospitals[0]?.id ?? 'hosp-north');
  const [priority, setPriority] = useState<PriorityLevel>('critical');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onDispatch(baseId, hospitalId, priority);
  };

  return (
    <section className="border-b border-[#1E2B42] pb-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#E6EDF7]">Dispatch ambulance</h2>
        <span className="font-mono text-xs text-[#8B9BB5] tabular-nums">
          {snapshot.ambulances.filter((a) => a.status === 'en-route').length} active
        </span>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5">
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
        </div>

        <div>
          <span className="mb-1 block text-xs text-[#8B9BB5]">Priority</span>
          <div className="grid grid-cols-3 gap-1 rounded-md border border-[#1E2B42] bg-[#090E1A] p-1">
            {(['critical', 'urgent', 'standard'] as PriorityLevel[]).map((level) => {
              const active = priority === level;
              const activeCls =
                level === 'critical'
                  ? 'bg-[#F43F5E]/20 text-[#FDA4AF]'
                  : level === 'urgent'
                    ? 'bg-[#F59E0B]/20 text-[#FCD34D]'
                    : 'bg-[#38BDF8]/20 text-[#7DD3FC]';
              return (
                <button
                  key={level}
                  type="button"
                  onClick={() => setPriority(level)}
                  className={`whitespace-nowrap rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                    active ? activeCls : 'text-[#8B9BB5] hover:text-[#E6EDF7]'
                  }`}
                >
                  {PRIORITY_LABELS[level]}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          className="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#06101F] transition-colors hover:bg-[#7DD3FC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
        >
          <Ambulance className="h-3.5 w-3.5" aria-hidden="true" />
          Dispatch Ambulance
        </button>
      </form>
    </section>
  );
};

interface HospitalPanelProps {
  snapshot: SimulationSnapshot;
}

export const HospitalPanel: React.FC<HospitalPanelProps> = ({ snapshot }) => {
  const hospitals = snapshot.facilities.filter((f) => f.kind === 'hospital');
  const enRoute = snapshot.ambulances.filter((a) => a.status === 'en-route');
  const blockedCount = snapshot.corridors.filter((c) => c.incident === 'blocked').length;
  const slowedCount = snapshot.corridors.filter((c) => c.incident === 'slowed').length;

  return (
    <section className="border-b border-[#1E2B42] py-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#E6EDF7]">Hospitals & incoming</h2>
        <span className="font-mono text-xs text-[#8B9BB5] tabular-nums">
          {snapshot.activeConflictCount > 0
            ? `${snapshot.activeConflictCount} conflict`
            : `${Object.values(snapshot.signals).filter((s) => s.preemptedBy).length} preempted`}
        </span>
      </div>

      {(blockedCount > 0 || slowedCount > 0) && (
        <div className="mb-3 flex items-center gap-2 text-xs text-[#FCD34D]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {blockedCount > 0 ? `${blockedCount} blocked` : ''}
            {blockedCount > 0 && slowedCount > 0 ? ' · ' : ''}
            {slowedCount > 0 ? `${slowedCount} slowed` : ''} road incident
            {blockedCount + slowedCount === 1 ? '' : 's'} active
          </span>
        </div>
      )}

      <div className="space-y-3">
        {hospitals.map((hosp) => {
          const incoming = enRoute
            .filter((a) => a.hospitalId === hosp.id)
            .sort((a, b) => a.etaSeconds - b.etaSeconds);
          return (
            <div key={hosp.id} className="border-t border-[#1E2B42]/70 pt-2.5 first:border-t-0 first:pt-0">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#E6EDF7]">
                  {hosp.shortCode} · {hosp.name}
                </span>
                <span className="font-mono text-[#8B9BB5] tabular-nums">
                  {incoming.length} incoming
                </span>
              </div>
              {incoming.length === 0 ? (
                <p className="mt-1 text-xs text-[#6D7F9C]">No ambulances en route.</p>
              ) : (
                <ul className="mt-1.5 space-y-1.5">
                  {incoming.map((amb) => (
                    <li key={amb.id} className="text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[#E6EDF7]">
                          <span className="font-mono font-medium">{amb.callSign}</span>
                          <span className="mx-1.5 text-[#6D7F9C]">·</span>
                          <span
                            className={
                              amb.priority === 'critical'
                                ? 'text-[#FDA4AF]'
                                : amb.priority === 'urgent'
                                  ? 'text-[#FCD34D]'
                                  : 'text-[#7DD3FC]'
                            }
                          >
                            {PRIORITY_LABELS[amb.priority]}
                          </span>
                        </span>
                        <span className="font-mono font-semibold text-[#38BDF8] tabular-nums">
                          {amb.etaSeconds.toFixed(0)}s ETA
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] text-[#8B9BB5] tabular-nums">
                        <span>
                          {amb.stops} stops · wait {amb.waitingTime.toFixed(0)}s
                        </span>
                        <span>
                          {amb.corridorActive ? 'Green wave' : 'Fixed cycle'}
                        </span>
                      </div>
                      {amb.lastRerouteReason && (
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#FCD34D]">
                          <Navigation className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{amb.lastRerouteReason}</span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};

interface ForecastPanelProps {
  snapshot: SimulationSnapshot;
  selectedEdgeId: string | null;
  onSelectEdge: (edgeId: string) => void;
}

export const ForecastPanel: React.FC<ForecastPanelProps> = ({
  snapshot,
  selectedEdgeId,
  onSelectEdge,
}) => {
  const { accuracy } = snapshot;

  return (
    <section className="border-b border-[#1E2B42] py-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#E6EDF7]">Forecast & MAE</h2>
        <span className="font-mono text-[11px] text-[#8B9BB5] tabular-nums">
          {accuracy.sampleSnapshots} snapshots · next {accuracy.nextSnapshotIn.toFixed(0)}s
        </span>
      </div>

      <p className="mb-3 text-xs text-[#8B9BB5]">
        Moving average + damped trend on 10s vehicle counts.
      </p>

      <div className="grid grid-cols-3 gap-2 border-y border-[#1E2B42] py-2.5 font-mono tabular-nums">
        <div>
          <div className="text-[11px] text-[#8B9BB5]">1m MAE</div>
          <div className="mt-0.5 text-sm font-semibold text-[#E6EDF7]">
            {accuracy.oneMinMae !== null ? `${accuracy.oneMinMae.toFixed(2)}` : '—'}
          </div>
          <div className="text-[10px] text-[#6D7F9C]">
            {accuracy.oneMinSamples > 0
              ? `${accuracy.oneMinSamples} checks`
              : `at 01:00`}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#8B9BB5]">+5m MAE</div>
          <div className="mt-0.5 text-sm font-semibold text-[#E6EDF7]">
            {accuracy.fiveMinMae !== null ? `${accuracy.fiveMinMae.toFixed(2)}` : '—'}
          </div>
          <div className="text-[10px] text-[#6D7F9C]">
            {accuracy.fiveMinSamples > 0
              ? `${accuracy.fiveMinSamples} checks`
              : `at 05:00`}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#8B9BB5]">+10m MAE</div>
          <div className="mt-0.5 text-sm font-semibold text-[#E6EDF7]">
            {accuracy.tenMinMae !== null ? `${accuracy.tenMinMae.toFixed(2)}` : '—'}
          </div>
          <div className="text-[10px] text-[#6D7F9C]">
            {accuracy.tenMinSamples > 0
              ? `${accuracy.tenMinSamples} checks`
              : `at 10:00`}
          </div>
        </div>
      </div>

      <div className="mt-3">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#8B9BB5]">
          <span>Highest predicted load (+5m)</span>
          <span className="font-mono">now / +5m / +10m</span>
        </div>
        <ul className="divide-y divide-[#1E2B42]/60 text-xs">
          {snapshot.topPredictedEdges.slice(0, 4).map((item) => {
            const active = selectedEdgeId === item.edgeId;
            return (
              <li key={item.edgeId}>
                <button
                  type="button"
                  onClick={() => onSelectEdge(item.edgeId)}
                  className={`flex w-full items-center justify-between py-1.5 text-left transition-colors hover:text-[#38BDF8] ${
                    active ? 'text-[#38BDF8]' : 'text-[#E6EDF7]'
                  }`}
                >
                  <span className="font-mono text-[11px]">{item.label}</span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {item.current} / {item.plus5m.toFixed(1)} / {item.plus10m.toFixed(1)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
};

interface RecentEventsPanelProps {
  snapshot: SimulationSnapshot;
  onViewAll: () => void;
}

export const RecentEventsPanel: React.FC<RecentEventsPanelProps> = ({
  snapshot,
  onViewAll,
}) => {
  return (
    <section className="pt-5">
      <div className="mb-2.5 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#E6EDF7]">Recent events</h2>
        <button
          type="button"
          onClick={onViewAll}
          className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-[#38BDF8] hover:text-[#7DD3FC]"
        >
          <Radio className="h-3 w-3" aria-hidden="true" />
          Full log
        </button>
      </div>

      <ul className="max-h-52 space-y-2 overflow-y-auto pr-1 text-xs">
        {snapshot.events.slice(0, 8).map((ev) => (
          <li key={ev.id} className="border-b border-[#1E2B42]/60 pb-2 last:border-b-0">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`truncate font-medium ${
                  ev.severity === 'critical'
                    ? 'text-[#FDA4AF]'
                    : ev.severity === 'warning'
                      ? 'text-[#FCD34D]'
                      : ev.severity === 'success'
                        ? 'text-[#86EFAC]'
                        : 'text-[#E6EDF7]'
                }`}
              >
                {ev.title}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-[#6D7F9C] tabular-nums">
                {formatSimClock(ev.simTime)}
              </span>
            </div>
            <p className="mt-0.5 line-clamp-2 text-[11px] text-[#8B9BB5]">{ev.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
};
