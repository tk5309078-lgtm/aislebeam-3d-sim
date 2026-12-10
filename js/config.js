/**
 * Thông số hình học & RF chuẩn theo Report v7 (ref/sim/rt.py & sim7.py)
 *
 * Quy ước hệ toạ độ:
 * - Vật lý (rt.py / sim7.py): X = 0..60 m (ngang tường), Y = 0..40 m (dọc lối đi), Z = 0..10 m (cao)
 * - Three.js (Y-up):          x_3d = X,  y_3d = Z,  z_3d = Y
 */

export const WAREHOUSE = {
  width: 60.0,   // X: 0..60 m
  depth: 40.0,   // Y: 0..40 m
  height: 10.0,  // Z: 0..10 m
};

export const RACKS = {
  count: 12,
  xStart: 4.0,
  xStep: 4.5,    // x0 = 4, 8.5, 13, ..., 53.5 m
  width: 1.2,    // 1.2 m theo X
  yStart: 5.0,
  yEnd: 33.0,    // dài 28 m theo Y
  height: 8.0,   // cao 8 m theo Z
  aisleWidth: 3.3, // 4.5 - 1.2 = 3.3 m (11 lối đi)
};

export const NODE_X = [11.35, 29.35, 47.35];

export const AISLEBEAM_NODES = NODE_X.map((x, idx) => ({
  id: `AB-${idx + 1}`,
  x,
  y: 0.3,
  z: 9.5,
  azDeg: 90,     // hướng dọc +Y (từ tường y=0 nhìn sâu vào lối đi)
  tiltDeg: 25,   // chúc xuống 25°
}));

export const CEILING_NODES = NODE_X.map((x, idx) => ({
  id: `SC-${idx + 1}`,
  x,
  y: 19.0,       // giữa chiều dài dãy kệ (5..33 m)
  z: 9.5,
}));

// Thông số RF chuẩn bị cho Giai đoạn 2–3 (Butler 8×8, taper B)
export const RF_PARAMS = {
  freqGHz: 3.8,
  beamAnglesDeg: [-67.1, -41.1, -23.2, -7.6, 7.6, 23.2, 41.1, 67.1],
  taperB: [0.8, 0.8, 1.0, 1.0, 1.0, 1.0, 0.8, 0.8],
  agvCount: 30,
  agvSpeedMps: 2.0,
  agvAntennaHeight: 0.5,
};

/** Chuyển toạ độ vật lý (x, y, z) sang toạ độ Three.js (X, Z, Y) */
export function physToThree(x, y, z) {
  return { x, y: z, z: y };
}
