import { DEFAULT_SIM_PARAMS } from '../config';
import type { AntennaNode, ProjectState, ScenarioId, SceneBoxObject } from '../types';

/** 1. Mô hình Nhà kho 60×40×10 m (chuẩn report v7) */
function buildWarehouseProject(): ProjectState {
  const objects: SceneBoxObject[] = [];
  for (let i = 0; i < 12; i++) {
    const x0 = 4.0 + i * 4.5;
    objects.push({
      id: `rack-${i + 1}`,
      name: `Dãy kệ ${i + 1}`,
      kind: 'rack',
      x: Number((x0 + 0.6).toFixed(2)),
      y: 19.0,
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

  const nodeX = [11.35, 29.35, 47.35];
  const antennas: AntennaNode[] = [
    ...nodeX.map((x, idx): AntennaNode => ({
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
    })),
    ...nodeX.map((x, idx): AntennaNode => ({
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
    })),
  ];

  return {
    version: 2,
    scenario: 'warehouse',
    name: 'Nhà kho AisleBeam5G v7 (60×40×10 m)',
    warehouse: { width: 60, depth: 40, height: 10, outdoor: false },
    objects,
    antennas,
    simParams: {
      ...DEFAULT_SIM_PARAMS,
      ueHeightM: 0.5,
      gridStepM: 0.5,
      outdoor: false,
      vehicleCount: 30,
    },
    activeAntennaMode: 'aislebeam',
  };
}

/**
 * 2. Mô hình Phân xưởng 96×48×12 m (2 nhịp khung thép 24 m) theo docs/app-mo-phong-3D.md:
 * - Cột thép 0.4×0.4 m bước 6 m (dãy giữa y=24 m)
 * - 4 dây chuyền: máy CNC 3×2×2.5 m, robot hàn trong lồng 4×4×2.5 m, băng tải cao 1 m
 * - Cầu trục cao 9 m ở mỗi nhịp
 * - 6 dãy kệ vật tư 1×12×5 m, lối đi chính 4 m, 20 AMR
 * - 4 AisleBeam gắn cột giữa cao 7.5 m (thấp hơn cầu trục) vs 4 Small cell trần
 */
function buildFactoryProject(): ProjectState {
  const objects: SceneBoxObject[] = [];

  // Cột thép dãy giữa (y = 24 m, x = 6, 12, ..., 90 m)
  for (let x = 6; x <= 90; x += 6) {
    objects.push({
      id: `col-mid-${x}`,
      name: `Cột thép giữa x=${x}m`,
      kind: 'column',
      x,
      y: 24,
      z: 0,
      width: 0.4,
      depth: 0.4,
      height: 12,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 35,
      reflectionDb: 3,
    });
  }

  // 4 dây chuyền sản xuất (2 ở nhịp dưới y=8..18, 2 ở nhịp trên y=30..40)
  const lineYs = [9, 17, 31, 39];
  lineYs.forEach((ly, li) => {
    // 3 máy CNC 3×2×2.5 m
    for (let m = 0; m < 3; m++) {
      const mx = 12 + m * 10;
      objects.push({
        id: `cnc-${li + 1}-${m + 1}`,
        name: `Máy CNC L${li + 1}-${m + 1}`,
        kind: 'machine',
        x: mx,
        y: ly,
        z: 0,
        width: 3.0,
        depth: 2.0,
        height: 2.5,
        rotZDeg: 0,
        material: 'steel',
        penetrationDb: 32,
        reflectionDb: 4,
      });
    }
    // Robot hàn trong lồng 4×4×2.5 m
    objects.push({
      id: `robot-${li + 1}`,
      name: `Lồng Robot hàn L${li + 1}`,
      kind: 'robot_cell',
      x: 45,
      y: ly,
      z: 0,
      width: 4.0,
      depth: 4.0,
      height: 2.5,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 30,
      reflectionDb: 5,
    });
    // Băng tải dài 18 m, cao 1 m
    objects.push({
      id: `conv-${li + 1}`,
      name: `Băng tải L${li + 1}`,
      kind: 'conveyor',
      x: 60,
      y: ly,
      z: 0,
      width: 16.0,
      depth: 1.2,
      height: 1.0,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 18,
      reflectionDb: 6,
    });
  });

  // 6 dãy kệ vật tư 1×12×5 m ở phía đông xưởng (x = 74..92 m)
  for (let i = 0; i < 6; i++) {
    const rx = 74 + (i % 3) * 6.5;
    const ry = i < 3 ? 13 : 35;
    objects.push({
      id: `frack-${i + 1}`,
      name: `Kệ vật tư ${i + 1}`,
      kind: 'rack',
      x: rx,
      y: ry,
      z: 0,
      width: 1.0,
      depth: 12.0,
      height: 5.0,
      rotZDeg: 0,
      material: 'rack',
      penetrationDb: 12,
      reflectionDb: 6,
    });
  }

  // 2 cầu trục cao 9 m ở mỗi nhịp (chỉ hiển thị trên cao, không chắn ở z=0.5m)
  objects.push(
    {
      id: 'crane-1',
      name: 'Cầu trục nhịp Nam (cao 9 m)',
      kind: 'crane',
      x: 34,
      y: 12,
      z: 9.0,
      width: 1.6,
      depth: 22.8,
      height: 1.1,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 35,
      reflectionDb: 3,
      decorativeOnly: true,
    },
    {
      id: 'crane-2',
      name: 'Cầu trục nhịp Bắc (cao 9 m)',
      kind: 'crane',
      x: 58,
      y: 36,
      z: 9.0,
      width: 1.6,
      depth: 22.8,
      height: 1.1,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 35,
      reflectionDb: 3,
      decorativeOnly: true,
    }
  );

  // 4 AisleBeam gắn cột giữa (y = 24 m, cao 7.5 m < cầu trục 9 m), xen kẽ chiếu 2 nhịp
  const antennas: AntennaNode[] = [
    {
      id: 'AB-1',
      name: 'AisleBeam Cột 1 (Nhịp Nam)',
      type: 'aislebeam',
      enabled: true,
      x: 24,
      y: 23.5,
      z: 7.5,
      azimuthDeg: 270,
      downtiltDeg: 20,
      txPowerDbm: 20,
      activeBeam: -1,
    },
    {
      id: 'AB-2',
      name: 'AisleBeam Cột 2 (Nhịp Bắc)',
      type: 'aislebeam',
      enabled: true,
      x: 24,
      y: 24.5,
      z: 7.5,
      azimuthDeg: 90,
      downtiltDeg: 20,
      txPowerDbm: 20,
      activeBeam: -1,
    },
    {
      id: 'AB-3',
      name: 'AisleBeam Cột 3 (Nhịp Nam)',
      type: 'aislebeam',
      enabled: true,
      x: 72,
      y: 23.5,
      z: 7.5,
      azimuthDeg: 270,
      downtiltDeg: 20,
      txPowerDbm: 20,
      activeBeam: -1,
    },
    {
      id: 'AB-4',
      name: 'AisleBeam Cột 4 (Nhịp Bắc)',
      type: 'aislebeam',
      enabled: true,
      x: 72,
      y: 24.5,
      z: 7.5,
      azimuthDeg: 90,
      downtiltDeg: 20,
      txPowerDbm: 20,
      activeBeam: -1,
    },
    // 4 Small cell gắn trần (so sánh)
    ...[
      [24, 12],
      [24, 36],
      [72, 12],
      [72, 36],
    ].map(([x, y], i): AntennaNode => ({
      id: `SC-${i + 1}`,
      name: `Small Cell trần ${i + 1}`,
      type: 'ceiling',
      enabled: false,
      x,
      y,
      z: 11.2,
      azimuthDeg: 0,
      downtiltDeg: 90,
      txPowerDbm: 20,
      activeBeam: 0,
    })),
  ];

  return {
    version: 2,
    scenario: 'factory',
    name: 'Phân xưởng 96×48×12 m (2 nhịp thép, 20 AMR)',
    warehouse: { width: 96, depth: 48, height: 12, outdoor: false },
    objects,
    antennas,
    simParams: {
      ...DEFAULT_SIM_PARAMS,
      ueHeightM: 0.5,
      gridStepM: 0.75, // 128×64 = 8192 điểm -> < 3 s (chỉnh được 0.5 m)
      outdoor: false,
      vehicleCount: 20,
    },
    activeAntennaMode: 'aislebeam',
  };
}

/**
 * 3. Mô hình Cảng hàng hoá 300×200 m ngoài trời theo docs/app-mo-phong-3D.md:
 * - 6 block container (mỗi block 120×16 m, xếp 4–5 tầng cao 10.4–13 m, chắn ≥ 30 dB)
 * - Lối xe giữa các block rộng 25 m
 * - 6 cột đèn 30 m, 2 cẩu RTG cao 25 m, 20 xe đầu kéo (UE cao 1.8 m, lưới 2 m)
 * - AisleBeam trên cột đèn 30 m chiếu dọc lối xe vs 1 trạm Macro
 */
function buildPortProject(): ProjectState {
  const objects: SceneBoxObject[] = [];

  // 6 block container (2 cột X × 3 hàng Y), mỗi block 120×16 m, lối xe rộng 25 m giữa các hàng
  const blockXs = [80, 220];
  const blockYs = [38, 100, 162]; // khoảng cách tâm 62 m -> lối xe rộng ~46m / 25m tuỳ bố trí; đặt gọn 3 hàng cách nhau 41m (16+25)
  const tightYs = [45, 86, 127]; // 45+8=53 đến 86-8=78 -> lối xe đúng 25 m!
  void blockYs;

  let bIdx = 1;
  for (const bx of blockXs) {
    for (let r = 0; r < tightYs.length; r++) {
      const by = tightYs[r];
      const tiers = r === 1 ? 5 : 4; // 4–5 tầng container (2.59 m/tầng -> 10.4–13 m)
      objects.push({
        id: `cblock-${bIdx}`,
        name: `Block Container ${bIdx} (${tiers} tầng)`,
        kind: 'container',
        x: bx,
        y: by,
        z: 0,
        width: 120.0,
        depth: 16.0,
        height: Number((tiers * 2.59).toFixed(1)),
        rotZDeg: 0,
        material: 'steel',
        penetrationDb: 35,
        reflectionDb: 4,
      });
      bIdx++;
    }
  }

  // 6 cột đèn cao 30 m dọc lối xe
  const poleCoords: [number, number][] = [
    [15, 65.5],
    [150, 65.5],
    [285, 65.5],
    [15, 106.5],
    [150, 106.5],
    [285, 106.5],
  ];
  poleCoords.forEach(([px, py], i) => {
    objects.push({
      id: `pole-${i + 1}`,
      name: `Cột đèn 30 m #${i + 1}`,
      kind: 'light_pole',
      x: px,
      y: py,
      z: 0,
      width: 1.0,
      depth: 1.0,
      height: 30.0,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 30,
      reflectionDb: 5,
    });
  });

  // 2 cẩu RTG cao 25 m bắc qua block container
  objects.push(
    {
      id: 'rtg-1',
      name: 'Cẩu RTG #1 (25 m)',
      kind: 'rtg',
      x: 80,
      y: 86,
      z: 0,
      width: 6.0,
      depth: 22.0,
      height: 25.0,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 35,
      reflectionDb: 3,
      decorativeOnly: true,
    },
    {
      id: 'rtg-2',
      name: 'Cẩu RTG #2 (25 m)',
      kind: 'rtg',
      x: 220,
      y: 127,
      z: 0,
      width: 6.0,
      depth: 22.0,
      height: 25.0,
      rotZDeg: 0,
      material: 'steel',
      penetrationDb: 35,
      reflectionDb: 3,
      decorativeOnly: true,
    }
  );

  // 4 AisleBeam trên cột đèn 30 m chiếu dọc 4 lối xe (xen kẽ Đông/Tây, block container chắn nhiễu giữa các lối) vs 1 trạm Macro
  const antennas: AntennaNode[] = [
    {
      id: 'AB-1',
      name: 'AisleBeam Lối Nam (→ Đông)',
      type: 'aislebeam',
      enabled: true,
      x: 15,
      y: 22,
      z: 28.0,
      azimuthDeg: 0,
      downtiltDeg: 10,
      txPowerDbm: 28,
      activeBeam: -1,
    },
    {
      id: 'AB-2',
      name: 'AisleBeam Lối 25m #1 (→ Tây)',
      type: 'aislebeam',
      enabled: true,
      x: 285,
      y: 65.5,
      z: 28.0,
      azimuthDeg: 180,
      downtiltDeg: 10,
      txPowerDbm: 28,
      activeBeam: -1,
    },
    {
      id: 'AB-3',
      name: 'AisleBeam Lối 25m #2 (→ Đông)',
      type: 'aislebeam',
      enabled: true,
      x: 15,
      y: 106.5,
      z: 28.0,
      azimuthDeg: 0,
      downtiltDeg: 10,
      txPowerDbm: 28,
      activeBeam: -1,
    },
    {
      id: 'AB-4',
      name: 'AisleBeam Lối Bắc (→ Tây)',
      type: 'aislebeam',
      enabled: true,
      x: 285,
      y: 152,
      z: 28.0,
      azimuthDeg: 180,
      downtiltDeg: 10,
      txPowerDbm: 28,
      activeBeam: -1,
    },
    // 1 Trạm Macro trung tâm để so sánh
    {
      id: 'MACRO-1',
      name: 'Trạm Macro 30 m (So sánh)',
      type: 'macro',
      enabled: false,
      x: 150,
      y: 185,
      z: 30.0,
      azimuthDeg: 270,
      downtiltDeg: 12,
      txPowerDbm: 34,
      activeBeam: 0,
    },
  ];

  return {
    version: 2,
    scenario: 'port',
    name: 'Cảng hàng hoá 300×200 m (6 block container, 20 xe)',
    warehouse: { width: 300, depth: 200, height: 32, outdoor: true },
    objects,
    antennas,
    simParams: {
      ...DEFAULT_SIM_PARAMS,
      ueHeightM: 1.8,
      gridStepM: 2.0,
      outdoor: true,
      vehicleCount: 20,
      maxBounces: 1, // bãi cảng rộng, phản xạ bậc 1 trên mặt container & nền bê tông
    },
    activeAntennaMode: 'aislebeam',
  };
}

export function createScenarioProject(scenario: ScenarioId): ProjectState {
  if (scenario === 'factory') return buildFactoryProject();
  if (scenario === 'port') return buildPortProject();
  return buildWarehouseProject();
}
