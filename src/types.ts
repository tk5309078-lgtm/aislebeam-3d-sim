export type MaterialId = 'rack' | 'concrete' | 'steel' | 'glass';

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  penetrationDb: number;
  reflectionDb: number;
  color: string;
}

export type SceneObjKind = 'rack' | 'wall' | 'column' | 'machine';

export interface SceneBoxObject {
  id: string;
  name: string;
  kind: SceneObjKind;
  /** Center X in physics coords (0..60 m) */
  x: number;
  /** Center Y in physics coords (0..40 m) */
  y: number;
  /** Bottom Z in physics coords (0..10 m) */
  z: number;
  /** Size along X (m) */
  width: number;
  /** Size along Y (m) */
  depth: number;
  /** Size along Z (m) */
  height: number;
  /** Rotation around vertical Z axis in degrees */
  rotZDeg: number;
  material: MaterialId;
  penetrationDb: number;
  reflectionDb: number;
}

export type AntennaType = 'aislebeam' | 'ceiling';
export type TaperMode = 'taperB' | 'uniform';

export interface AntennaNode {
  id: string;
  name: string;
  type: AntennaType;
  enabled: boolean;
  /** Position in physics coords (m) */
  x: number;
  y: number;
  z: number;
  /** Azimuth in degrees (90 = +Y along aisles) */
  azimuthDeg: number;
  /** Downtilt in degrees (25° for AisleBeam) */
  downtiltDeg: number;
  /** Transmit power (dBm) before circuit loss */
  txPowerDbm: number;
  /** Active beam index (0..7) for visualization or manual override; -1 = all/auto */
  activeBeam: number;
}

export type HeatmapMetric = 'sinr' | 'rsrp' | 'throughput' | 'srv' | 'beam';

export interface SimParams {
  freqGHz: number;
  bandwidthMHz: number;
  noiseFigureDb: number;
  rackPenetrationDb: number;
  rackReflectionDb: number;
  floorReflectionDb: number;
  ueHeightM: number;
  gridStepM: number;
  taperMode: TaperMode;
  circuitLossDb: number;
  maxBounces: number;
}

export interface RayPath {
  points: [number, number, number][]; // physics (x, y, z)
  rxPowerDbm: number;
  nPen: number;
  nRackRef: number;
  nFloorRef: number;
  nodeId: string;
  beamIdx: number;
}

export interface PointInspectResult {
  x: number;
  y: number;
  z: number;
  rsrpDbm: number;
  sinrDb: number;
  throughputMbps: number;
  servingNodeId: string;
  servingBeamIdx: number;
  servingBeamDeg: number;
  rays: RayPath[];
}

export interface SimKpi {
  covSinr10Pct: number;
  sinrP5Db: number;
  sinrMedDb: number;
  tputP5SingleMbps: number;
  tputP5Agv30Mbps: number;
  agv30PctGe5Mbps: number;
  computeMs: number;
  modeLabel: string;
}

export interface SimResult {
  nx: number;
  ny: number;
  step: number;
  width: number;
  depth: number;
  inRack: Uint8Array;
  aisleMask: Uint8Array;
  rsrp: Float32Array;
  sinr: Float32Array;
  throughput: Float32Array;
  srvNode: Int16Array;
  srvBeam: Int16Array;
  /** Per-node per-beam linear power (mW) flattened: nodeIdx -> Float32Array(nBeams * nx * ny) */
  nodeIds: string[];
  nodeBeamCounts: number[];
  kpi: SimKpi;
}

export interface ProjectState {
  version: number;
  name: string;
  warehouse: { width: number; depth: number; height: number };
  objects: SceneBoxObject[];
  antennas: AntennaNode[];
  simParams: SimParams;
  activeAntennaMode: 'aislebeam' | 'ceiling' | 'both';
}
