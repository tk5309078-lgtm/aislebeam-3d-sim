import type {
  AntennaNode,
  MaterialId,
  MaterialSpec,
  ProjectState,
  SceneBoxObject,
  SimParams,
} from './types';

export const WAREHOUSE = {
  width: 60.0,
  depth: 40.0,
  height: 10.0,
};

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  rack: {
    id: 'rack',
    name: 'Kệ chứa hàng (v7)',
    penetrationDb: 12,
    reflectionDb: 6,
    color: '#64748b',
  },
  concrete: {
    id: 'concrete',
    name: 'Bê tông (sàn/tường)',
    penetrationDb: 18,
    reflectionDb: 8,
    color: '#475569',
  },
  steel: {
    id: 'steel',
    name: 'Thép / Container (chắn)',
    penetrationDb: 35,
    reflectionDb: 3,
    color: '#334155',
  },
  glass: {
    id: 'glass',
    name: 'Kính công nghiệp',
    penetrationDb: 4,
    reflectionDb: 10,
    color: '#38bdf8',
  },
};

// Thông số mảng 2×8 chuẩn theo data/antenna/antenna.json & ref/sim/sim7.py
export const ARRAY_SPEC = {
  freqHz: 3.8e9,
  c: 3e8,
  nx: 8,
  ny: 2,
  dxM: 37.5e-3,
  dyM: 45.0e-3,
  taperB: [0.8, 0.8, 1.0, 1.0, 1.0, 1.0, 0.8, 0.8] as readonly number[],
  taperUniform: [1, 1, 1, 1, 1, 1, 1, 1] as readonly number[],
  circuitLossUniformDb: 4.5,
  circuitLossTaperBDb: 5.4,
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
  circuitLossDb: 5.4,
  maxBounces: 2,
};

export const NODE_X = [11.35, 29.35, 47.35];

export function createDefaultRacks(): SceneBoxObject[] {
  const racks: SceneBoxObject[] = [];
  for (let i = 0; i < 12; i++) {
    const x0 = 4.0 + i * 4.5;
    racks.push({
      id: `rack-${i + 1}`,
      name: `Dãy kệ ${i + 1}`,
      kind: 'rack',
      x: Number((x0 + 0.6).toFixed(2)),
      y: 19.0, // y = 5..33 m
      z: 0,
      width: 1.2,
      depth: 28.0,
      height: 8.0,
      rotZDeg: 0,
      material: 'rack',
      penetrationDb: 12,
      reflectionDb: 6,
    });
  }
  return racks;
}

export function createDefaultAntennas(): AntennaNode[] {
  const ab: AntennaNode[] = NODE_X.map((x, idx) => ({
    id: `AB-${idx + 1}`,
    name: `AisleBeam ${idx + 1}`,
    type: 'aislebeam',
    enabled: true,
    x,
    y: 0.3,
    z: 9.5,
    azimuthDeg: 90,
    downtiltDeg: 25,
    txPowerDbm: 20,
    activeBeam: -1,
  }));

  const sc: AntennaNode[] = NODE_X.map((x, idx) => ({
    id: `SC-${idx + 1}`,
    name: `Small Cell trần ${idx + 1}`,
    type: 'ceiling',
    enabled: false,
    x,
    y: 19.0,
    z: 9.5,
    azimuthDeg: 0,
    downtiltDeg: 90,
    txPowerDbm: 20,
    activeBeam: 0,
  }));

  return [...ab, ...sc];
}

export function createDefaultProject(): ProjectState {
  return {
    version: 1,
    name: 'Nhà kho AisleBeam5G v7 (60×40×10 m)',
    warehouse: { ...WAREHOUSE },
    objects: createDefaultRacks(),
    antennas: createDefaultAntennas(),
    simParams: { ...DEFAULT_SIM_PARAMS },
    activeAntennaMode: 'aislebeam',
  };
}

/** Chuyển toạ độ vật lý (x, y, z) sang toạ độ Three.js (X, Z, Y) */
export function physToThree(x: number, y: number, z: number): [number, number, number] {
  return [x, z, y];
}

/** Chuyển toạ độ Three.js (x3, y3, z3) về toạ độ vật lý (x, y, z) */
export function threeToPhys(x3: number, y3: number, z3: number): [number, number, number] {
  return [x3, z3, y3];
}
