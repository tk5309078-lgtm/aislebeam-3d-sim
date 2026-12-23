import type { MaterialId, MaterialSpec, SimParams } from './types';

export const N_BEAMS = 7;

export const WAREHOUSE = {
  width: 60.0,
  depth: 40.0,
  height: 10.0,
  outdoor: false,
};

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  rack: {
    id: 'rack',
    name: 'Kệ chứa hàng (12 dB)',
    penetrationDb: 12,
    reflectionDb: 6,
    color: '#64748b',
  },
  concrete: {
    id: 'concrete',
    name: 'Bê tông (18 dB)',
    penetrationDb: 18,
    reflectionDb: 8,
    color: '#475569',
  },
  steel: {
    id: 'steel',
    name: 'Thép / Container (35 dB)',
    penetrationDb: 35,
    reflectionDb: 3,
    color: '#334155',
  },
  glass: {
    id: 'glass',
    name: 'Kính công nghiệp (4 dB)',
    penetrationDb: 4,
    reflectionDb: 10,
    color: '#38bdf8',
  },
};

/** Thông số mảng 2×8 7 beam B (A9 + C1 + Butler v4e; B7 nối tải 50 Ω) */
export const ARRAY_SPEC = {
  freqHz: 3.8e9,
  c: 3e8,
  nx: 8,
  ny: 2,
  nBeams: N_BEAMS,
  dxM: 37.5e-3,
  dyM: 45.0e-3,
  taperB: [0.8, 0.8, 1.0, 1.0, 1.0, 1.0, 0.8, 0.8] as readonly number[],
  taperUniform: [1, 1, 1, 1, 1, 1, 1, 1] as readonly number[],
  /** Hao mạch lý thuyết: đều v7 = 4.5 dB, taper B = 5.4 dB */
  circuitLossUniformDb: 4.5,
  circuitLossTaperBDb: 5.4,
  /** Hao ngoài Butler (cáp, chia 1->2, SP8T) dùng cho pattern thật sau-IL (đã gồm C1+Butler+SMA) */
  externalLossOutsideButlerDb: 2.7,
  /** Hao tổng ước tính khi dùng pattern trước-IL (Butler ~3.3 dB + ngoài Butler 2.7 dB) */
  lossBeforeButlerDb: 6.0,
  /** Thứ tự cổng Butler v4e đo 19/12 cho beam 0..6 (B7 nối tải 50 Ω) */
  butlerPorts: ['B2', 'B6', 'B4', 'B8', 'B1', 'B5', 'B3'] as readonly string[],
  /** Đỉnh thực tế từ manifest.json (pattern tạm TAM-g2-v4e) */
  tamPeakAnglesDeg: [-49, -31, -15, 0, 15, 31, 48] as readonly number[],
};

export const DEFAULT_SIM_PARAMS: SimParams = {
  freqGHz: 3.8,
  bandwidthMHz: 100,
  noiseFigureDb: 9.0,
  rackPenetrationDb: 12.0,
  rackReflectionDb: 6.0,
  floorReflectionDb: 8.0,
  ueHeightM: 0.5,
  gridStepM: 0.5,
  taperMode: 'taperB',
  patternSource: 'tam_sau_il',
  circuitLossDb: ARRAY_SPEC.externalLossOutsideButlerDb,
  maxBounces: 2,
  outdoor: false,
  vehicleCount: 30,
  useCustomPattern: true,
  customPattern: null,
  rescueMode: false,
};

export function physToThree(x: number, y: number, z: number): [number, number, number] {
  return [x, z, y];
}

export function threeToPhys(x3: number, y3: number, z3: number): [number, number, number] {
  return [x3, z3, y3];
}
