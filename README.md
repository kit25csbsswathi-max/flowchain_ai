# FlowChain AI — Predictive Green Corridor for Emergency Vehicles

> **Simulation Notice:** FlowChain AI is a **browser-based traffic simulation**. All intersections, vehicles, congestion metrics, forecasts, MAE values, and A/B benchmark comparisons are generated deterministically inside the simulation engine from a repeatable random seed. No real-world sensors, YOLO vision models, LSTM neural networks, or SUMO binaries are used or claimed.

## Overview

FlowChain AI demonstrates how predicting road congestion **5–10 simulated minutes ahead** and coordinating **moving green-wave signal preemption** can reduce emergency vehicle travel time, full stops, and intersection waiting time across an 8×8 two-way city grid.

## Key Features

- **Deterministic 8×8 Traffic Simulation:** 64 intersections (`A1`–`H8`), 112 two-way corridors (224 directed lanes), 2 ambulance bases (`B1`, `B2`), and 2 hospitals (`H1`, `H2`). Powered by a Mulberry32 seeded PRNG (`src/simulation/rng.ts`) for repeatable runs.
- **Realistic Queuing & Signals:** Regular vehicles spawn continuously according to `low`, `medium`, or `peak` density, keep safe headways, queue at red lights, and navigate smoothly through green → yellow → all-red → red signal cycles.
- **Interactive Incidents:** Click any road segment on the live map to cycle `normal → slowed → blocked → normal`. Affected ambulances reroute immediately and log the exact reason.
- **Forecasting Module (5 & 10 min):** Records directed road vehicle counts every **10 simulated seconds**. Predicts `+1m`, `+5m`, and `+10m` congestion using a **Moving Average + Damped Linear Trend** model (`src/prediction/forecaster.ts`) and computes genuine **MAE (Mean Absolute Error)** against future actual observations as simulated time progresses.
- **Congestion-Aware A\* Routing:** Computes travel-time-optimal emergency paths blending current occupancy, predicted `+5m` / `+10m` congestion, and active road incidents (`src/routing/astar.ts`). Reroutes every 5 simulated seconds and immediately on incidents.
- **Priority Green-Wave Preemption:** Supports `critical`, `urgent`, and `standard` priorities (`src/signals/priority.ts`). Higher priority wins intersection conflicts; ties go to the earlier predicted arrival. Preemption lead time scales with the red-light queue length ahead so regular traffic clears before arrival, then restores the normal signal cycle after passage.
- **Same-Seed A/B Analytics:** Runs the exact same traffic seed twice on the Node.js backend (`POST /api/benchmark`) — once **without** the green corridor and once **with** predictive routing and preemption — reporting exact travel time, stops, waiting time, distance, and preemption counts.

## Architecture

```
src/
  simulation/
    types.ts          # Shared TypeScript interfaces across engine, server, and UI
    rng.ts            # Deterministic Mulberry32 seeded PRNG
    network.ts        # 8x8 two-way grid, corridors, directed edges, bases, hospitals
    engine.ts         # Headless traffic simulation loop, queuing, events, preemption
    comparison.ts     # Same-seed A/B benchmark runner
  prediction/
    forecaster.ts     # Pluggable TrafficForecaster interface + MovingAverageTrendForecaster
  routing/
    astar.ts          # A* emergency pathfinding with current + predicted congestion cost
  signals/
    priority.ts       # Priority ranking, conflict resolution, queue-clear lead time, cycle logic
  components/
    TrafficMap.tsx    # High-DPI responsive HTML5 Canvas map with clickable incidents
    ControlPanels.tsx # Dispatch, Hospital, Forecast MAE, and Recent Events panels
    AnalyticsView.tsx # Same-seed A/B runner, SVG charts, trend trace, saved runs
    EventLogView.tsx  # Searchable and category-filterable event log
  App.tsx             # Main dashboard shell and animation loop
server.ts             # Express backend + Vite middleware + /api/benchmark & /api/runs persistence
tests/
  routing-and-priority.test.ts  # Unit tests for A*, priority conflicts, forecaster, determinism
```

## Algorithms

1. **Moving Average + Damped Linear Trend (`src/prediction/forecaster.ts`):**
   - Uses a sliding window of the last 12 snapshots (2 simulated minutes at 10s intervals).
   - Fits an ordinary least-squares slope over the window and applies exponential damping ($\phi = 0.92$) to extrapolate `+6` (1m), `+30` (5m), and `+60` (10m) steps without runaway overshoot.
   - Scores every stored prediction against the actual count when that simulated target time arrives to compute true `1m MAE`, `+5m MAE`, and `+10m MAE`.
2. **A\* Travel-Time Routing (`src/routing/astar.ts`):**
   - Edge weight uses a smooth BPR-style congestion slowdown over a weighted blend of current occupancy and forecasted `+5m` / `+10m` counts (plus incident slowdown/blockage and estimated signal wait).
   - Heuristic is Manhattan distance divided by max ambulance speed (admissible).
3. **Priority Conflict Resolution (`src/signals/priority.ts`):**
   - Compares competing requests at an intersection by priority rank (`critical: 3 > urgent: 2 > standard: 1`), then earlier predicted arrival (`etaSeconds`), then deterministic ambulance ID tie-break.
   - Preemption lead time equals `baseLead + min(12, queueAhead * 1.8)` seconds so queued vehicles clear prior to ambulance arrival.

## Setup & Commands

```bash
npm install
npm run dev      # Starts Express + Vite dev server on http://localhost:3000
npm test         # Runs unit tests for A* routing, priority conflicts, forecasting, and determinism
npm run lint     # Type-checks the TypeScript codebase
npm run build    # Builds the production frontend bundle
```

## API Endpoints

- `GET /api/health` — Backend status check.
- `GET /api/runs` — Retrieve persisted same-seed A/B benchmark comparisons.
- `POST /api/benchmark` — Run a fresh deterministic same-seed A/B comparison on the server and persist the result to `data/runs.json`.
- `DELETE /api/runs/:id` — Remove a saved benchmark result.

## Limitations

- Single-lane capacity per direction on a uniform synthetic 8×8 grid rather than real GIS road geometry.
- Simple car-following and turning demand model rather than calibrated origin-destination commuter matrices.
- Forecasts use classical Moving Average + Damped Linear Trend rather than a trained sequence model, so sudden unannounced incidents cause short-term error spikes until new snapshots accumulate.
- Benchmark persistence uses a local JSON file (`data/runs.json`), suited for single-instance demos rather than multi-tenant production traffic.

## Future Scope

- **Swappable ML Forecaster:** Implement the `TrafficForecaster` interface with an LSTM, GRU, or Temporal Fusion Transformer trained on multi-day traffic series without altering routing, preemption, or dashboard components.
- **External Map Integration:** Map directed edges onto real city road networks and live incident feeds.
- **Multi-Agency Coordination:** Support fire apparatus and police escort preemption alongside EMS vehicles.
- **Adaptive Signal Optimization:** Combine green-wave preemption with Webster/max-pressure background cycle tuning to minimize disruption to cross-street traffic.
