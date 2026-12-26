import type {
  DirectedEdge,
  Facility,
  GridNode,
  RoadCorridor,
  SignalAxis,
} from './types.ts';

export const GRID_SIZE = 8;
export const BLOCK_LENGTH_M = 180;
export const VEHICLE_BASE_SPEED_MPS = 12.5; // ~45 km/h
export const AMBULANCE_BASE_SPEED_MPS = 18.5; // ~67 km/h
export const EDGE_CAPACITY = 10; // vehicles per directed lane segment
export const SLOWED_SPEED_FACTOR = 0.42;
export const ROW_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

export function nodeIdFor(row: number, col: number): string {
  return `r${row}c${col}`;
}

export function nodeLabelFor(row: number, col: number): string {
  return `${ROW_LETTERS[row] ?? row}${col + 1}`;
}

export function corridorIdFor(nodeA: string, nodeB: string): string {
  return nodeA < nodeB ? `${nodeA}__${nodeB}` : `${nodeB}__${nodeA}`;
}

export function edgeIdFor(from: string, to: string): string {
  return `${from}->${to}`;
}

export interface GridNetwork {
  size: number;
  nodes: GridNode[];
  nodeMap: Map<string, GridNode>;
  corridors: RoadCorridor[];
  corridorMap: Map<string, RoadCorridor>;
  edges: DirectedEdge[];
  edgeMap: Map<string, DirectedEdge>;
  outgoing: Map<string, DirectedEdge[]>;
  incoming: Map<string, DirectedEdge[]>;
  facilities: Facility[];
  facilityMap: Map<string, Facility>;
  perimeterNodes: string[];
}

export function createGridNetwork(size: number = GRID_SIZE): GridNetwork {
  const facilities: Facility[] = [
    {
      id: 'base-west',
      name: 'West EMS Base',
      shortCode: 'B1',
      kind: 'base',
      nodeId: nodeIdFor(1, 1),
    },
    {
      id: 'base-south',
      name: 'South EMS Base',
      shortCode: 'B2',
      kind: 'base',
      nodeId: nodeIdFor(6, 1),
    },
    {
      id: 'hosp-north',
      name: 'North General Hospital',
      shortCode: 'H1',
      kind: 'hospital',
      nodeId: nodeIdFor(1, 6),
    },
    {
      id: 'hosp-east',
      name: 'East Trauma Center',
      shortCode: 'H2',
      kind: 'hospital',
      nodeId: nodeIdFor(6, 6),
    },
  ];

  const facilityByNode = new Map<string, Facility>();
  const facilityMap = new Map<string, Facility>();
  for (const fac of facilities) {
    facilityByNode.set(fac.nodeId, fac);
    facilityMap.set(fac.id, fac);
  }

  const nodes: GridNode[] = [];
  const nodeMap = new Map<string, GridNode>();
  const outgoing = new Map<string, DirectedEdge[]>();
  const incoming = new Map<string, DirectedEdge[]>();
  const perimeterNodes: string[] = [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const id = nodeIdFor(r, c);
      const fac = facilityByNode.get(id);
      const node: GridNode = {
        id,
        row: r,
        col: c,
        label: nodeLabelFor(r, c),
        x: c * BLOCK_LENGTH_M,
        y: r * BLOCK_LENGTH_M,
        kind: fac ? fac.kind : 'intersection',
        facilityId: fac?.id,
        facilityName: fac?.name,
      };
      nodes.push(node);
      nodeMap.set(id, node);
      outgoing.set(id, []);
      incoming.set(id, []);

      if (r === 0 || r === size - 1 || c === 0 || c === size - 1) {
        perimeterNodes.push(id);
      }
    }
  }

  const corridors: RoadCorridor[] = [];
  const corridorMap = new Map<string, RoadCorridor>();
  const edges: DirectedEdge[] = [];
  const edgeMap = new Map<string, DirectedEdge>();

  const addTwoWay = (
    nodeA: string,
    nodeB: string,
    axis: SignalAxis,
  ) => {
    const cId = corridorIdFor(nodeA, nodeB);
    const abId = edgeIdFor(nodeA, nodeB);
    const baId = edgeIdFor(nodeB, nodeA);

    const edgeAB: DirectedEdge = {
      id: abId,
      corridorId: cId,
      from: nodeA,
      to: nodeB,
      axis,
      dir: 1,
      lengthM: BLOCK_LENGTH_M,
      baseSpeedMps: VEHICLE_BASE_SPEED_MPS,
      capacity: EDGE_CAPACITY,
    };

    const edgeBA: DirectedEdge = {
      id: baId,
      corridorId: cId,
      from: nodeB,
      to: nodeA,
      axis,
      dir: -1,
      lengthM: BLOCK_LENGTH_M,
      baseSpeedMps: VEHICLE_BASE_SPEED_MPS,
      capacity: EDGE_CAPACITY,
    };

    const corridor: RoadCorridor = {
      id: cId,
      nodeA,
      nodeB,
      axis,
      edgeAB: abId,
      edgeBA: baId,
      incident: 'normal',
      incidentSince: null,
    };

    corridors.push(corridor);
    corridorMap.set(cId, corridor);

    edges.push(edgeAB, edgeBA);
    edgeMap.set(abId, edgeAB);
    edgeMap.set(baId, edgeBA);

    outgoing.get(nodeA)!.push(edgeAB);
    incoming.get(nodeB)!.push(edgeAB);
    outgoing.get(nodeB)!.push(edgeBA);
    incoming.get(nodeA)!.push(edgeBA);
  };

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (c < size - 1) {
        addTwoWay(nodeIdFor(r, c), nodeIdFor(r, c + 1), 'EW');
      }
      if (r < size - 1) {
        addTwoWay(nodeIdFor(r, c), nodeIdFor(r + 1, c), 'NS');
      }
    }
  }

  return {
    size,
    nodes,
    nodeMap,
    corridors,
    corridorMap,
    edges,
    edgeMap,
    outgoing,
    incoming,
    facilities,
    facilityMap,
    perimeterNodes,
  };
}

export function formatEdgeLabel(network: GridNetwork, edgeId: string): string {
  const edge = network.edgeMap.get(edgeId);
  if (!edge) return edgeId;
  const from = network.nodeMap.get(edge.from)?.label ?? edge.from;
  const to = network.nodeMap.get(edge.to)?.label ?? edge.to;
  return `${from} → ${to}`;
}

export function formatCorridorLabel(network: GridNetwork, corridorId: string): string {
  const corridor = network.corridorMap.get(corridorId);
  if (!corridor) return corridorId;
  const a = network.nodeMap.get(corridor.nodeA)?.label ?? corridor.nodeA;
  const b = network.nodeMap.get(corridor.nodeB)?.label ?? corridor.nodeB;
  return `${a}–${b}`;
}
