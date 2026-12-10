import { ARRAY_SPEC } from '../config';
import type { TaperMode } from '../types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AntennaFrame {
  n: Vec3; // boresight
  h: Vec3; // horizontal array axis
  v: Vec3; // vertical axis
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export const LAMBDA = ARRAY_SPEC.c / ARRAY_SPEC.freqHz;
export const K_WAVE = (2 * Math.PI) / LAMBDA;

/**
 * 8 hướng sin(theta_scan) của ma trận Butler 8×8 giống hệt ref/sim/sim7.py:
 * BT_SIN = [s*(2*i-1)*pi/8/(k*DH) for i in (1,2,3,4) for s in (1,-1)]
 * Sắp xếp tăng dần góc: -67.1°, -41.1°, -23.2°, -7.6°, +7.6°, +23.2°, +41.1°, +67.1°
 */
export const BUTLER_SIN: readonly number[] = (() => {
  const vals: number[] = [];
  for (let i = 1; i <= 4; i++) {
    const s = ((2 * i - 1) * Math.PI) / 8 / (K_WAVE * ARRAY_SPEC.dxM);
    vals.push(-s, s);
  }
  vals.sort((a, b) => a - b);
  return vals;
})();

export const BUTLER_ANGLES_DEG: readonly number[] = BUTLER_SIN.map(
  (s) => Math.asin(Math.max(-1, Math.min(1, s))) * RAD2DEG
);

/** Hệ trục cục bộ anten theo ref/sim/ana.py: frame(az, tilt) */
export function makeFrame(azDeg: number, tiltDeg: number): AntennaFrame {
  const a = azDeg * DEG2RAD;
  const t = tiltDeg * DEG2RAD;
  const n: Vec3 = {
    x: Math.cos(a) * Math.cos(t),
    y: Math.sin(a) * Math.cos(t),
    z: -Math.sin(t),
  };
  const h: Vec3 = {
    x: -Math.sin(a),
    y: Math.cos(a),
    z: 0,
  };
  // v = cross(n, h)
  const v: Vec3 = {
    x: n.y * h.z - n.z * h.y,
    y: n.z * h.x - n.x * h.z,
    z: n.x * h.y - n.y * h.x,
  };
  return { n, h, v };
}

/** Gain anten mảng 2×8 AisleBeam (dBi) theo ref/sim/sim7.py + hỗ trợ taper B */
export function gainAisleBeam(
  dx: number,
  dy: number,
  dz: number,
  fr: AntennaFrame,
  beamIdx: number,
  taperMode: TaperMode
): number {
  const xl = dx * fr.n.x + dy * fr.n.y + dz * fr.n.z;
  const yl = dx * fr.h.x + dy * fr.h.y + dz * fr.h.z;
  const zl = dx * fr.v.x + dy * fr.v.y + dz * fr.v.z;

  const ph = Math.atan2(yl, xl) * RAD2DEG;
  const th = Math.asin(Math.max(-1, Math.min(1, zl))) * RAD2DEG;

  const ge = 6 - Math.min(12 * (ph / 70) ** 2 + 12 * (th / 70) ** 2, 25);

  const weights = taperMode === 'taperB' ? ARRAY_SPEC.taperB : ARRAY_SPEC.taperUniform;
  const sinS = BUTLER_SIN[beamIdx] ?? 0;
  const kd = K_WAVE * ARRAY_SPEC.dxM;

  let re = 0;
  let im = 0;
  let wNorm = 0;
  for (let m = 0; m < ARRAY_SPEC.nx; m++) {
    const w = weights[m];
    const phase = kd * m * (yl - sinS);
    re += w * Math.cos(phase);
    im += w * Math.sin(phase);
    wNorm += w * w;
  }
  const afH = (re * re + im * im) / wNorm;

  // 2 phần tử theo phương đứng (dv = 45 mm)
  const phV = K_WAVE * ARRAY_SPEC.dyM * zl;
  const reV = 1 + Math.cos(phV);
  const imV = Math.sin(phV);
  const afV = (reV * reV + imV * imV) / 2;

  return ge + 10 * Math.log10(afH + 1e-9) + 10 * Math.log10(afV + 1e-9);
}

/** Gain small cell gắn trần theo ref/sim/ana.py: g_ceil(d) */
export function gainCeiling(dz: number): number {
  const el = Math.asin(Math.max(-1, Math.min(1, -dz))) * RAD2DEG;
  return 5 - Math.min(12 * ((el - 45) / 60) ** 2, 20);
}

/** Suy hao không gian tự do FSPL (dB) */
export function fsplDb(distM: number, freqGHz = 3.8): number {
  const lam = 0.3 / freqGHz;
  const d = Math.max(distM, 0.25);
  return 20 * Math.log10((4 * Math.PI * d) / lam);
}

/** Công thức thông lượng (Mbps) theo ref/sim/sim7.py: min(0.6*log2(1+SINR), 5.5) * BW * 0.75 */
export function throughputMbps(sinrDb: number, bandwidthMHz = 100): number {
  const lin = Math.pow(10, sinrDb / 10);
  const se = Math.min(0.6 * Math.log2(1 + lin), 5.5);
  return se * bandwidthMHz * 0.75;
}
