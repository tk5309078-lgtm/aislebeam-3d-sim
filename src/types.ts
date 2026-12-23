export type MaterialId = 'rack' | 'concrete' | 'steel' | 'glass';

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  penetrationDb: number;
  reflectionDb: number;
  color: string;
}

export type ScenarioId = 'warehouse' | 'rescue' | 'factory' | 'port';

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
  x: number;
  y: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  rotZDeg: number;
  material: MaterialId;
  penetrationDb: number;
  reflectionDb: number;
  decorativeOnly?: boolean;
}

export type AntennaType = 'aislebeam' | 'ceiling' | 'macro';
export type TaperMode = 'taperB' | 'uniform';
export type PatternSource = 'tam_sau_il' | 'tam_truoc_il' | 'taperB' | 'uniform' | 'custom_csv';
export type RescuePolicyMode = 'base' | 'final';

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
  /** Active beam index (0..6) or -1 = auto */
  activeBeam: number;
}

export type HeatmapMetric = 'sinr' | 'sinr_base' | 'sinr_rescue' | 'rsrp' | 'throughput' | 'srv' | 'beam' | 'diff';

export interface HfssCsvEntry {
  id: string;
  name: string;
  valid: boolean;
  error?: string;
  sampleCount: number;
  peakGainDb: number;
  azStepDeg: number;
  gainsDb: number[];
}

export interface CustomHfssPattern {
  name: string;
  tag?: string;
  azStepDeg: number;
  azMinDeg: number;
  /** 1 file -> dịch góc sang 7 hướng; N files (7) -> ánh xạ 1–1 beamIdx -> beamGainsDb[beamIdx] */
  beamGainsDb: number[][];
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
  patternSource: PatternSource;
  circuitLossDb: number;
  maxBounces: number;
  outdoor: boolean;
  vehicleCount: number;
  useCustomPattern: boolean;
  customPattern: CustomHfssPattern | null;
  rescueMode: boolean;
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
  /** SINR nền 3 cell trần (dùng cho chế độ Kho cứu sóng) */
  sinrBase?: Float32Array;
  /** SINR tốt nhất sau cứu (cell j + beam tốt nhất) */
  sinrRescue?: Float32Array;
  /** Công suất tuyến tính (mW) của 3 cell trần: [cell * N + idx] */
  ceilPowers?: Float32Array;
  /** Công suất tuyến tính (mW) của 3 nút × 7 beam: [(node * 7 + beam) * N + idx] */
  beamPowers?: Float32Array;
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
