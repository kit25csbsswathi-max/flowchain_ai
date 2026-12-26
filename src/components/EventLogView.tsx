import React, { useMemo, useState } from 'react';
import type { EventCategory, SimulationEvent } from '../simulation/types.ts';
import { formatSimClock } from './ControlPanels.tsx';

interface EventLogViewProps {
  events: SimulationEvent[];
}

const CATEGORIES: Array<{ value: EventCategory | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'dispatch', label: 'Dispatch' },
  { value: 'reroute', label: 'Reroutes' },
  { value: 'signal', label: 'Signals' },
  { value: 'incident', label: 'Incidents' },
  { value: 'arrival', label: 'Arrivals' },
  { value: 'forecast', label: 'Forecast' },
];

export const EventLogView: React.FC<EventLogViewProps> = ({ events }) => {
  const [filter, setFilter] = useState<EventCategory | 'all'>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((ev) => {
      if (filter !== 'all' && ev.category !== filter) return false;
      if (!q) return true;
      return (
        ev.title.toLowerCase().includes(q) || ev.detail.toLowerCase().includes(q)
      );
    });
  }, [events, filter, query]);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
      <div className="rounded-lg border border-[#1E2B42] bg-[#0F1624] p-5 sm:p-6">
        <div className="flex flex-col gap-3 border-b border-[#1E2B42] pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-lg font-semibold text-[#E6EDF7]">Simulation event log</h1>
            <p className="mt-0.5 text-xs text-[#8B9BB5]">
              Chronological record of dispatches, reroutes, signal preemptions, priority conflict resolutions, and road incidents.
            </p>
          </div>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by road or callsign"
            className="w-full rounded-md border border-[#1E2B42] bg-[#090E1A] px-3 py-2 text-xs text-[#E6EDF7] placeholder-[#6D7F9C] focus:border-[#38BDF8] focus:outline-none sm:w-64"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-1 rounded-md border border-[#1E2B42] bg-[#090E1A] p-1">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.value}
              type="button"
              onClick={() => setFilter(cat.value)}
              className={`whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === cat.value
                  ? 'bg-[#162033] text-[#E6EDF7]'
                  : 'text-[#8B9BB5] hover:text-[#E6EDF7]'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="mt-4 overflow-x-auto">
          {filtered.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#8B9BB5]">
              No matching events recorded yet.
            </p>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2B42] text-[#8B9BB5]">
                  <th className="w-20 py-2 pr-4 font-medium">Sim time</th>
                  <th className="w-24 py-2 pr-4 font-medium">Category</th>
                  <th className="w-60 py-2 pr-4 font-medium">Event</th>
                  <th className="py-2 font-medium">Reason / detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2B42]/60">
                {filtered.map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#162033]/50">
                    <td className="py-2.5 pr-4 font-mono text-[#8B9BB5] tabular-nums">
                      {formatSimClock(ev.simTime)}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-[11px] uppercase text-[#8B9BB5]">
                      {ev.category}
                    </td>
                    <td
                      className={`py-2.5 pr-4 font-medium ${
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
                    </td>
                    <td className="py-2.5 text-[#8B9BB5]">{ev.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
