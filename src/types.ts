export type MaterialId = 'rack' | 'concrete' | 'steel' | 'glass';

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  penetrationDb: number;
  reflectionDb: number;
  color: string;
}

export type ScenarioId = 'warehouse' | 'factory' | 'port';

export type SceneObjKind =
  | 'rack'
  | 'wall'
  | 'column'
  | 'machine'
  | 'robot_cell'
  | 'conveyor'
  | 'crane'
  | 'container'
  | 'light_pole'
  | 'rtg';

export interface SceneBoxObject {
  id: string;
  name: string;
  kind: SceneObjKind;
  /** Center X in physics coords (m) */
  x: number;
  /** Center Y in physics coords (m) */
  y: number;
  /** Bottom Z in physics coords (m) */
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
  /** Nếu true: chỉ vẽ trang trí trên cao (VD cầu trục/cẩu RTG), không tính chắn ở cao độ UE */
  decorativeOnly?: boolean;
}

export type AntennaType = 'aislebeam' | 'ceiling' | 'macro';
export type TaperMode = 'taperB' | 'uniform';

export interface AntennaNode {
  id: string;
  name: string;
  type: AntennaType;
  enabled: boolean;
  x: number;
  y: number;
  z: number;
  azimuthDeg: number;
  downtiltDeg: number;
  txPowerDbm: number;
  /** Active beam index (0..7) for visualization or manual override; -1 = auto */
  activeBeam: number;
}

export type HeatmapMetric = 'sinr' | 'rsrp' | 'throughput' | 'srv' | 'beam' | 'diff';

export interface CustomHfssPattern {
  name: string;
  /** Bảng gain (dBi) theo góc azimuth ph (-90..90, bước 5° -> 37 mẫu) */
  azStepDeg: number;
  azMinDeg: number;
  gainsDb: number[];
}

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
  outdoor: boolean;
  vehicleCount: number;
  useCustomPattern: boolean;
  customPattern: CustomHfssPattern | null;
}

export interface RayPath {
  points: [number, number, number][];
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
  vehicleCount: number;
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
  nodeIds: string[];
  nodeBeamCounts: number[];
  kpi: SimKpi;
}

export interface SavedSnapshot {
  label: string;
  result: SimResult;
}

export interface ProjectState {
  version: number;
  scenario: ScenarioId;
  name: string;
  warehouse: { width: number; depth: number; height: number; outdoor: boolean };
  objects: SceneBoxObject[];
  antennas: AntennaNode[];
  simParams: SimParams;
  activeAntennaMode: 'aislebeam' | 'baseline' | 'both';
}
