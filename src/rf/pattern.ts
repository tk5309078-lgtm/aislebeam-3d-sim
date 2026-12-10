import { ARRAY_SPEC } from '../config';
import type { CustomHfssPattern, TaperMode } from '../types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AntennaFrame {
  n: Vec3;
  h: Vec3;
  v: Vec3;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export const LAMBDA = ARRAY_SPEC.c / ARRAY_SPEC.freqHz;
export const K_WAVE = (2 * Math.PI) / LAMBDA;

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
  const v: Vec3 = {
    x: n.y * h.z - n.z * h.y,
    y: n.z * h.x - n.x * h.z,
    z: n.x * h.y - n.y * h.x,
  };
  return { n, h, v };
}

/** Nội suy gain (dBi) từ bảng CSV HFSS đã nạp */
function sampleCustomGain(phDeg: number, pat: CustomHfssPattern): number {
  const rel = (phDeg - pat.azMinDeg) / pat.azStepDeg;
  const i0 = Math.max(0, Math.min(pat.gainsDb.length - 1, Math.floor(rel)));
  const i1 = Math.max(0, Math.min(pat.gainsDb.length - 1, i0 + 1));
  const frac = Math.max(0, Math.min(1, rel - i0));
  return pat.gainsDb[i0] + (pat.gainsDb[i1] - pat.gainsDb[i0]) * frac;
}

/** Gain anten mảng 2×8 AisleBeam (dBi) – hỗ trợ Taper B, Đều v7, hoặc CSV HFSS */
export function gainAisleBeam(
  dx: number,
  dy: number,
  dz: number,
  fr: AntennaFrame,
  beamIdx: number,
  taperMode: TaperMode,
  customPattern?: CustomHfssPattern | null
): number {
  const xl = dx * fr.n.x + dy * fr.n.y + dz * fr.n.z;
  const yl = dx * fr.h.x + dy * fr.h.y + dz * fr.h.z;
  const zl = dx * fr.v.x + dy * fr.v.y + dz * fr.v.z;

  const ph = Math.atan2(yl, xl) * RAD2DEG;
  const th = Math.asin(Math.max(-1, Math.min(1, zl))) * RAD2DEG;

  if (customPattern && customPattern.gainsDb.length > 2) {
    // Dịch góc theo hướng beam Butler đang bật
    const beamDeg = BUTLER_ANGLES_DEG[beamIdx] ?? 0;
    const gAz = sampleCustomGain(ph - beamDeg, customPattern);
    const gElAtt = Math.min(12 * (th / 55) ** 2, 20);
    return gAz - gElAtt;
  }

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

  const phV = K_WAVE * ARRAY_SPEC.dyM * zl;
  const reV = 1 + Math.cos(phV);
  const imV = Math.sin(phV);
  const afV = (reV * reV + imV * imV) / 2;

  return ge + 10 * Math.log10(afH + 1e-9) + 10 * Math.log10(afV + 1e-9);
}

/** Gain small cell gắn trần (ref/sim/ana.py: g_ceil) */
export function gainCeiling(dz: number): number {
  const el = Math.asin(Math.max(-1, Math.min(1, -dz))) * RAD2DEG;
  return 5 - Math.min(12 * ((el - 45) / 60) ** 2, 20);
}

/** Gain trạm Macro 120° cho kịch bản Cảng ngoài trời (3GPP sector 14 dBi) */
export function gainMacro(dx: number, dy: number, dz: number, fr: AntennaFrame): number {
  const xl = dx * fr.n.x + dy * fr.n.y + dz * fr.n.z;
  const yl = dx * fr.h.x + dy * fr.h.y + dz * fr.h.z;
  const zl = dx * fr.v.x + dy * fr.v.y + dz * fr.v.z;
  const ph = Math.atan2(yl, xl) * RAD2DEG;
  const th = Math.asin(Math.max(-1, Math.min(1, zl))) * RAD2DEG;
  return 14 - Math.min(12 * (ph / 65) ** 2 + 12 * (th / 15) ** 2, 25);
}

export function fsplDb(distM: number, freqGHz = 3.8): number {
  const lam = 0.3 / freqGHz;
  const d = Math.max(distM, 0.25);
  return 20 * Math.log10((4 * Math.PI * d) / lam);
}

export function throughputMbps(sinrDb: number, bandwidthMHz = 100): number {
  const lin = Math.pow(10, sinrDb / 10);
  const se = Math.min(0.6 * Math.log2(1 + lin), 5.5);
  return se * bandwidthMHz * 0.75;
}

/**
 * Đọc file CSV pattern xuất từ HFSS:
 * Hỗ trợ dạng (Theta/Phi [deg], Gain [dBi]) hoặc (Theta, Phi, Gain).
 * Quy chuẩn về mảng 37 mẫu góc azimuth -90°..+90° (bước 5°).
 */
export function parseHfssPatternCsv(csvText: string, fileName: string): CustomHfssPattern {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const samples: { ang: number; gain: number }[] = [];

  for (const line of lines) {
    const parts = line.split(/[,\t;]+/).map((s) => Number(s.trim()));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[parts.length - 1])) {
      let ang = parts[0];
      if (ang > 180) ang -= 360;
      const gain = parts[parts.length - 1];
      if (ang >= -95 && ang <= 95 && gain > -50 && gain < 40) {
        samples.push({ ang, gain });
      }
    }
  }

  if (samples.length < 3) {
    throw new Error('CSV không đủ dữ liệu góc/gain (cần ít nhất 3 dòng số dạng góc, gain_dBi).');
  }
  samples.sort((a, b) => a.ang - b.ang);

  const azMinDeg = -90;
  const azStepDeg = 5;
  const gainsDb: number[] = [];
  for (let ang = -90; ang <= 90; ang += azStepDeg) {
    // Nội suy tuyến tính từ mẫu gần nhất
    let lo = samples[0];
    let hi = samples[samples.length - 1];
    for (let i = 0; i < samples.length - 1; i++) {
      if (samples[i].ang <= ang && samples[i + 1].ang >= ang) {
        lo = samples[i];
        hi = samples[i + 1];
        break;
      }
    }
    const g =
      hi.ang === lo.ang
        ? lo.gain
        : lo.gain + ((hi.gain - lo.gain) * (ang - lo.ang)) / (hi.ang - lo.ang);
    gainsDb.push(Number(g.toFixed(2)));
  }

  return { name: fileName, azMinDeg, azStepDeg, gainsDb };
}
