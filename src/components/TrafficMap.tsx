import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getLightColorForAxis, PRIORITY_LABELS } from '../signals/priority.ts';
import type {
  ForecastViewMode,
  RoadCorridor,
  SimulationSnapshot,
} from '../simulation/types.ts';

interface TrafficMapProps {
  snapshot: SimulationSnapshot;
  forecastMode: ForecastViewMode;
  selectedEdgeId: string | null;
  onCorridorClick: (corridorId: string) => void;
  onEdgeSelect: (edgeId: string) => void;
}

interface HitResult {
  corridor: RoadCorridor;
  dist: number;
}

function congestionColor(ratio: number): string {
  if (ratio < 0.34) return '#22C55E';
  if (ratio < 0.66) return '#F59E0B';
  return '#EF4444';
}

function priorityColor(priority: string): string {
  if (priority === 'critical') return '#F43F5E';
  if (priority === 'urgent') return '#F59E0B';
  return '#38BDF8';
}

function lightHex(light: 'green' | 'yellow' | 'red'): string {
  if (light === 'green') return '#22C55E';
  if (light === 'yellow') return '#F59E0B';
  return '#EF4444';
}

export const TrafficMap: React.FC<TrafficMapProps> = ({
  snapshot,
  forecastMode,
  selectedEdgeId,
  onCorridorClick,
  onEdgeSelect,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 640, height: 640 });
  const [hoveredCorridorId, setHoveredCorridorId] = useState<string | null>(null);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);

  const nodeMap = useMemo(() => {
    const map = new Map(snapshot.nodes.map((n) => [n.id, n]));
    return map;
  }, [snapshot.nodes]);

  const edgeMap = useMemo(() => {
    const map = new Map(snapshot.edges.map((e) => [e.id, e]));
    return map;
  }, [snapshot.edges]);

  const corridorMap = useMemo(() => {
    const map = new Map(snapshot.corridors.map((c) => [c.id, c]));
    return map;
  }, [snapshot.corridors]);

  const facilityByNode = useMemo(() => {
    const map = new Map(snapshot.facilities.map((f) => [f.nodeId, f]));
    return map;
  }, [snapshot.facilities]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 120) {
          const clamped = Math.min(760, w);
          setSize({ width: w, height: Math.max(360, Math.min(640, clamped)) });
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => {
    const padX = 48;
    const padY = 44;
    const gridMaxX = 7 * 180;
    const gridMaxY = 7 * 180;
    const availW = Math.max(200, size.width - padX * 2);
    const availH = Math.max(200, size.height - padY * 2);
    const side = Math.min(availW, availH);
    const originX = (size.width - side) / 2;
    const originY = (size.height - side) / 2;
    const scaleX = side / gridMaxX;
    const scaleY = side / gridMaxY;
    const stepPx = side / 7;

    const toScreen = (mx: number, my: number) => ({
      x: originX + mx * scaleX,
      y: originY + my * scaleY,
    });

    return { originX, originY, side, scaleX, scaleY, stepPx, toScreen };
  }, [size]);

  const findCorridorAt = (px: number, py: number): HitResult | null => {
    let best: HitResult | null = null;
    const maxDist = Math.max(12, layout.stepPx * 0.24);

    for (const corridor of snapshot.corridors) {
      const a = nodeMap.get(corridor.nodeA);
      const b = nodeMap.get(corridor.nodeB);
      if (!a || !b) continue;
      const pa = layout.toScreen(a.x, a.y);
      const pb = layout.toScreen(b.x, b.y);

      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) continue;
      const t = Math.max(0.08, Math.min(0.92, ((px - pa.x) * dx + (py - pa.y) * dy) / lenSq));
      const cx = pa.x + t * dx;
      const cy = pa.y + t * dy;
      const dist = Math.hypot(px - cx, py - cy);
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { corridor, dist };
      }
    }
    return best;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background field
    ctx.fillStyle = '#090E1A';
    ctx.fillRect(0, 0, size.width, size.height);

    // Subtle city block backdrop plates
    ctx.fillStyle = '#0D1422';
    ctx.strokeStyle = '#151F33';
    ctx.lineWidth = 1;
    const blockInset = Math.max(10, layout.stepPx * 0.16);
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const bx = layout.originX + c * layout.stepPx + blockInset;
        const by = layout.originY + r * layout.stepPx + blockInset;
        const bw = layout.stepPx - blockInset * 2;
        const bh = layout.stepPx - blockInset * 2;
        if (bw > 6 && bh > 6) {
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, 4);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // 2. Grid coordinate labels (A-H rows, 1-8 cols)
    ctx.font = '500 11px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#6D7F9C';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const rowLetters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    for (let i = 0; i < 8; i++) {
      ctx.fillText(String(i + 1), layout.originX + i * layout.stepPx, layout.originY - 24);
      ctx.fillText(rowLetters[i], layout.originX - 28, layout.originY + i * layout.stepPx);
    }

    // Helper: pick displayed occupancy for forecast mode
    const getDisplayedRatio = (edgeId: string): number => {
      const edge = edgeMap.get(edgeId);
      const cap = edge?.capacity ?? 10;
      if (forecastMode === 'current') {
        return (snapshot.edgeCounts[edgeId] ?? 0) / cap;
      }
      const f = snapshot.forecasts[edgeId];
      if (!f) return (snapshot.edgeCounts[edgeId] ?? 0) / cap;
      const val = forecastMode === 'plus5m' ? f.plus5m : f.plus10m;
      return val / cap;
    };

    const roadWidth = Math.max(12, Math.min(22, layout.stepPx * 0.28));
    const laneOffset = roadWidth * 0.27;

    // 3. Road beds (two-way asphalt)
    for (const corridor of snapshot.corridors) {
      const a = nodeMap.get(corridor.nodeA);
      const b = nodeMap.get(corridor.nodeB);
      if (!a || !b) continue;
      const pa = layout.toScreen(a.x, a.y);
      const pb = layout.toScreen(b.x, b.y);

      const isHovered = hoveredCorridorId === corridor.id;
      const isSelected =
        selectedEdgeId === corridor.edgeAB || selectedEdgeId === corridor.edgeBA;

      ctx.strokeStyle = isHovered
        ? '#263957'
        : isSelected
          ? '#1E3250'
          : '#162033';
      ctx.lineWidth = roadWidth;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();

      // Subtle center dashed divider
      ctx.save();
      ctx.strokeStyle = '#2B3B55';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Directed congestion lane overlays
    for (const edge of snapshot.edges) {
      const from = nodeMap.get(edge.from);
      const to = nodeMap.get(edge.to);
      if (!from || !to) continue;
      const corridor = corridorMap.get(edge.corridorId);
      const pf = layout.toScreen(from.x, from.y);
      const pt = layout.toScreen(to.x, to.y);

      // Perpendicular lane shift (right-hand drive convention)
      const dx = pt.x - pf.x;
      const dy = pt.y - pf.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const ox = nx * laneOffset;
      const oy = ny * laneOffset;

      const trim = Math.max(8, roadWidth * 0.56);
      const ux = dx / len;
      const uy = dy / len;
      const sx = pf.x + ux * trim + ox;
      const sy = pf.y + uy * trim + oy;
      const ex = pt.x - ux * trim + ox;
      const ey = pt.y - uy * trim + oy;

      if (corridor?.incident === 'blocked') {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
        ctx.lineWidth = Math.max(3.5, roadWidth * 0.24);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      } else if (corridor?.incident === 'slowed') {
        ctx.save();
        ctx.strokeStyle = 'rgba(251, 146, 60, 0.88)';
        ctx.lineWidth = Math.max(3, roadWidth * 0.2);
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.restore();
      } else {
        const ratio = getDisplayedRatio(edge.id);
        ctx.strokeStyle = congestionColor(ratio);
        ctx.globalAlpha = ratio < 0.34 ? 0.58 : ratio < 0.66 ? 0.78 : 0.92;
        ctx.lineWidth = Math.max(2.6, roadWidth * 0.19);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // 5. Highlight active incident markers on corridor midpoints
    for (const corridor of snapshot.corridors) {
      if (corridor.incident === 'normal') continue;
      const a = nodeMap.get(corridor.nodeA);
      const b = nodeMap.get(corridor.nodeB);
      if (!a || !b) continue;
      const pa = layout.toScreen(a.x, a.y);
      const pb = layout.toScreen(b.x, b.y);
      const mx = (pa.x + pb.x) / 2;
      const my = (pa.y + pb.y) / 2;

      if (corridor.incident === 'blocked') {
        ctx.fillStyle = '#090E1A';
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mx, my, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(mx - 3.5, my - 3.5);
        ctx.lineTo(mx + 3.5, my + 3.5);
        ctx.moveTo(mx + 3.5, my - 3.5);
        ctx.lineTo(mx - 3.5, my + 3.5);
        ctx.stroke();
      } else if (corridor.incident === 'slowed') {
        ctx.fillStyle = '#090E1A';
        ctx.strokeStyle = '#FB923C';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(mx, my, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#FB923C';
        ctx.font = '700 9px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', mx, my + 0.5);
      }
    }

    // 6. Highlight active ambulance routes (green corridor wave)
    for (const amb of snapshot.ambulances) {
      if (amb.status !== 'en-route') continue;
      const pCol = priorityColor(amb.priority);

      ctx.save();
      // Wide corridor halo
      ctx.strokeStyle = amb.corridorActive ? 'rgba(56, 189, 248, 0.25)' : 'rgba(245, 158, 11, 0.16)';
      ctx.lineWidth = roadWidth * 0.9;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = amb.routeIndex; i < amb.routeEdges.length; i++) {
        const edge = edgeMap.get(amb.routeEdges[i]);
        if (!edge) continue;
        const from = nodeMap.get(edge.from);
        const to = nodeMap.get(edge.to);
        if (!from || !to) continue;
        const pf = layout.toScreen(from.x, from.y);
        const pt = layout.toScreen(to.x, to.y);
        if (i === amb.routeIndex) ctx.moveTo(pf.x, pf.y);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Animated crisp route line
      ctx.strokeStyle = amb.corridorActive ? '#38BDF8' : pCol;
      ctx.lineWidth = 2.8;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -(snapshot.simTime * 22);
      ctx.beginPath();
      for (let i = amb.routeIndex; i < amb.routeEdges.length; i++) {
        const edge = edgeMap.get(amb.routeEdges[i]);
        if (!edge) continue;
        const from = nodeMap.get(edge.from);
        const to = nodeMap.get(edge.to);
        if (!from || !to) continue;
        const pf = layout.toScreen(from.x, from.y);
        const pt = layout.toScreen(to.x, to.y);
        if (i === amb.routeIndex) ctx.moveTo(pf.x, pf.y);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 7. Regular vehicles queuing along two-way lanes
    for (const v of snapshot.vehicles) {
      const edge = edgeMap.get(v.edgeId);
      if (!edge) continue;
      const from = nodeMap.get(edge.from);
      const to = nodeMap.get(edge.to);
      if (!from || !to) continue;

      const t = Math.max(0, Math.min(1, v.progressM / edge.lengthM));
      const pf = layout.toScreen(from.x, from.y);
      const pt = layout.toScreen(to.x, to.y);
      const dx = pt.x - pf.x;
      const dy = pt.y - pf.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const vx = pf.x + dx * t + nx * laneOffset;
      const vy = pf.y + dy * t + ny * laneOffset;

      const angle = Math.atan2(dy, dx);
      ctx.save();
      ctx.translate(vx, vy);
      ctx.rotate(angle);
      ctx.fillStyle = v.stopped ? '#CBD5E1' : '#8BA0BC';
      ctx.fillRect(-3.4, -1.9, 6.8, 3.8);
      ctx.restore();
    }

    // 8. Intersection nodes & traffic signal heads
    for (const node of snapshot.nodes) {
      const p = layout.toScreen(node.x, node.y);
      const signal = snapshot.signals[node.id];
      const fac = facilityByNode.get(node.id);
      const isPreempted = Boolean(signal?.preemptedBy);

      // Intersection square
      const boxHalf = roadWidth * 0.5;
      ctx.fillStyle = '#0B1220';
      ctx.fillRect(p.x - boxHalf, p.y - boxHalf, boxHalf * 2, boxHalf * 2);

      // Green-wave preemption indicator ring
      if (isPreempted) {
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, boxHalf + 5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Draw actual NS and EW signal bars on edges of the intersection
      if (signal) {
        const nsCol = lightHex(getLightColorForAxis(signal, 'NS'));
        const ewCol = lightHex(getLightColorForAxis(signal, 'EW'));

        ctx.fillStyle = nsCol;
        ctx.fillRect(p.x - 3, p.y - boxHalf - 2.5, 6, 3);
        ctx.fillRect(p.x - 3, p.y + boxHalf - 0.5, 6, 3);

        ctx.fillStyle = ewCol;
        ctx.fillRect(p.x - boxHalf - 2.5, p.y - 3, 3, 6);
        ctx.fillRect(p.x + boxHalf - 0.5, p.y - 3, 3, 6);
      }

      // Facility badges (Hospital H1/H2 or Ambulance Base B1/B2)
      if (fac) {
        const isHosp = fac.kind === 'hospital';
        ctx.fillStyle = isHosp ? '#1D4ED8' : '#0F766E';
        ctx.strokeStyle = isHosp ? '#93C5FD' : '#5EEAD4';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(p.x - 13, p.y - 13, 26, 26, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#F8FAFC';
        ctx.font = '700 10px "Outfit", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fac.shortCode, p.x, p.y + 0.5);
      } else {
        // Subtle intersection dot
        ctx.fillStyle = isPreempted ? '#38BDF8' : '#334155';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 9. Active ambulances
    for (const amb of snapshot.ambulances) {
      if (amb.status !== 'en-route') continue;
      let ax = 0;
      let ay = 0;
      let angle = 0;

      if (amb.edgeId) {
        const edge = edgeMap.get(amb.edgeId);
        if (edge) {
          const from = nodeMap.get(edge.from);
          const to = nodeMap.get(edge.to);
          if (from && to) {
            const pf = layout.toScreen(from.x, from.y);
            const pt = layout.toScreen(to.x, to.y);
            const t = Math.max(0, Math.min(1, amb.progressM / edge.lengthM));
            const dx = pt.x - pf.x;
            const dy = pt.y - pf.y;
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;
            ax = pf.x + dx * t + nx * laneOffset * 0.7;
            ay = pf.y + dy * t + ny * laneOffset * 0.7;
            angle = Math.atan2(dy, dx);
          }
        }
      } else {
        const n = nodeMap.get(amb.currentNodeId);
        if (n) {
          const p = layout.toScreen(n.x, n.y);
          ax = p.x;
          ay = p.y;
        }
      }

      const pCol = priorityColor(amb.priority);

      // Subtle beacon halo synced to simulation time
      const pulse = 0.5 + 0.5 * Math.sin(snapshot.simTime * 8);
      ctx.save();
      ctx.strokeStyle = pCol;
      ctx.globalAlpha = 0.25 + pulse * 0.35;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ax, ay, 11 + pulse * 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Ambulance body
      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(angle);
      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = pCol;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-9, -5.5, 18, 11, 2.5);
      ctx.fill();
      ctx.stroke();

      // Priority stripe
      ctx.fillStyle = pCol;
      ctx.fillRect(-2, -4.5, 4, 9);
      ctx.restore();

      // Callsign label
      ctx.fillStyle = '#090E1A';
      ctx.fillRect(ax - 22, ay - 24, 44, 13);
      ctx.strokeStyle = pCol;
      ctx.lineWidth = 1;
      ctx.strokeRect(ax - 22, ay - 24, 44, 13);
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '600 9px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(amb.callSign, ax, ay - 17.5);
    }

    // 10. Hover outline ring hint
    if (hoveredCorridorId) {
      const corridor = corridorMap.get(hoveredCorridorId);
      if (corridor) {
        const a = nodeMap.get(corridor.nodeA);
        const b = nodeMap.get(corridor.nodeB);
        if (a && b) {
          const pa = layout.toScreen(a.x, a.y);
          const pb = layout.toScreen(b.x, b.y);
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y);
          ctx.lineTo(pb.x, pb.y);
          ctx.stroke();
        }
      }
    }
  }, [
    snapshot,
    forecastMode,
    size,
    layout,
    hoveredCorridorId,
    selectedEdgeId,
    nodeMap,
    edgeMap,
    corridorMap,
    facilityByNode,
  ]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findCorridorAt(x, y);
    if (hit) {
      setHoveredCorridorId(hit.corridor.id);
      setPointerPos({ x, y });
    } else {
      setHoveredCorridorId(null);
      setPointerPos(null);
    }
  };

  const handleMouseLeave = () => {
    setHoveredCorridorId(null);
    setPointerPos(null);
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findCorridorAt(x, y);
    if (!hit) return;
    onEdgeSelect(hit.corridor.edgeAB);
    onCorridorClick(hit.corridor.id);
  };

  const hoveredCorridor = hoveredCorridorId ? corridorMap.get(hoveredCorridorId) : null;
  const hoverTooltip = useMemo(() => {
    if (!hoveredCorridor) return null;
    const a = nodeMap.get(hoveredCorridor.nodeA)?.label ?? '';
    const b = nodeMap.get(hoveredCorridor.nodeB)?.label ?? '';
    const abCount = snapshot.edgeCounts[hoveredCorridor.edgeAB] ?? 0;
    const baCount = snapshot.edgeCounts[hoveredCorridor.edgeBA] ?? 0;
    const abF = snapshot.forecasts[hoveredCorridor.edgeAB];
    const baF = snapshot.forecasts[hoveredCorridor.edgeBA];
    const cap = edgeMap.get(hoveredCorridor.edgeAB)?.capacity ?? 10;
    const plus5 = ((abF?.plus5m ?? abCount) + (baF?.plus5m ?? baCount)).toFixed(1);
    const plus10 = ((abF?.plus10m ?? abCount) + (baF?.plus10m ?? baCount)).toFixed(1);
    const nextAction =
      hoveredCorridor.incident === 'normal'
        ? 'Click to slow road'
        : hoveredCorridor.incident === 'slowed'
          ? 'Click to block road'
          : 'Click to clear incident';
    return {
      label: `${a}–${b}`,
      status: hoveredCorridor.incident,
      current: abCount + baCount,
      totalCap: cap * 2,
      plus5,
      plus10,
      nextAction,
    };
  }, [hoveredCorridor, nodeMap, snapshot.edgeCounts, snapshot.forecasts, edgeMap]);

  const activeAmbs = snapshot.ambulances.filter((a) => a.status === 'en-route');

  return (
    <div ref={containerRef} className="relative w-full select-none">
      <canvas
        ref={canvasRef}
        style={{ width: size.width, height: size.height }}
        className={`block w-full rounded-lg border border-[#1E2B42] bg-[#090E1A] ${
          hoveredCorridorId ? 'cursor-pointer' : 'cursor-default'
        }`}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        aria-label="8 by 8 traffic simulation grid. Click any road segment to slow, block, or clear it."
      />

      {hoverTooltip && pointerPos && (
        <div
          className="pointer-events-none absolute z-20 rounded-md border border-[#2B3D5B] bg-[#0F1624]/95 px-3 py-2 text-xs text-[#E6EDF7] shadow-lg"
          style={{
            left: Math.min(size.width - 196, Math.max(12, pointerPos.x + 14)),
            top: Math.max(12, pointerPos.y - 78),
            width: 184,
          }}
        >
          <div className="flex items-center justify-between font-medium">
            <span>Corridor {hoverTooltip.label}</span>
            <span className="font-mono text-[11px] uppercase text-[#8B9BB5]">
              {hoverTooltip.status}
            </span>
          </div>
          <div className="mt-1 space-y-0.5 font-mono text-[11px] text-[#8B9BB5] tabular-nums">
            <div className="flex justify-between">
              <span>Current</span>
              <span className="text-[#E6EDF7]">
                {hoverTooltip.current}/{hoverTooltip.totalCap} veh
              </span>
            </div>
            <div className="flex justify-between">
              <span>+5m pred</span>
              <span className="text-[#E6EDF7]">{hoverTooltip.plus5}</span>
            </div>
            <div className="flex justify-between">
              <span>+10m pred</span>
              <span className="text-[#E6EDF7]">{hoverTooltip.plus10}</span>
            </div>
          </div>
          <div className="mt-1.5 border-t border-[#1E2B42] pt-1 text-[11px] text-[#38BDF8]">
            {hoverTooltip.nextAction}
          </div>
        </div>
      )}

      {activeAmbs.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#8B9BB5]">
          {activeAmbs.map((amb) => {
            const hosp = snapshot.facilities.find((f) => f.id === amb.hospitalId);
            return (
              <span key={amb.id} className="inline-flex items-center gap-1.5 tabular-nums">
                <span className="font-mono font-medium text-[#E6EDF7]">{amb.callSign}</span>
                <span>·</span>
                <span>{PRIORITY_LABELS[amb.priority]}</span>
                <span>·</span>
                <span>{hosp?.shortCode}</span>
                <span>·</span>
                <span className="font-mono text-[#38BDF8]">ETA {amb.etaSeconds.toFixed(0)}s</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
};
