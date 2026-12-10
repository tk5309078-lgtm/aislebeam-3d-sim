import { ARRAY_SPEC } from '../config';
import type { CustomHfssPattern, HfssCsvEntry, TaperMode } from '../types';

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

function sampleGainArray(phDeg: number, gainsDb: number[], azMinDeg: number, azStepDeg: number): number {
  const rel = (phDeg - azMinDeg) / azStepDeg;
  const i0 = Math.max(0, Math.min(gainsDb.length - 1, Math.floor(rel)));
  const i1 = Math.max(0, Math.min(gainsDb.length - 1, i0 + 1));
  const frac = Math.max(0, Math.min(1, rel - i0));
  return gainsDb[i0] + (gainsDb[i1] - gainsDb[i0]) * frac;
}

/** Gain anten mảng 2×8 AisleBeam (dBi) – hỗ trợ Taper B, Đều v7, 1 file CSV hoặc nhóm 8 file CSV HFSS */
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

  if (customPattern && customPattern.beamGainsDb.length > 0) {
    const nFiles = customPattern.beamGainsDb.length;
    const gElAtt = Math.min(12 * (th / 55) ** 2, 20);
    if (nFiles === 1) {
      // 1 file CSV đơn: dịch góc sang 8 hướng Butler
      const beamDeg = BUTLER_ANGLES_DEG[beamIdx] ?? 0;
      const gAz = sampleGainArray(ph - beamDeg, customPattern.beamGainsDb[0], customPattern.azMinDeg, customPattern.azStepDeg);
      return gAz - gElAtt;
    }
    // Nhóm nhiều file CSV (quét beam thật): mỗi beam lấy trực tiếp bảng gain của file tương ứng
    const mappedIdx = Math.min(nFiles - 1, Math.floor((beamIdx * nFiles) / 8));
    const table = customPattern.beamGainsDb[mappedIdx];
    const gAz = sampleGainArray(ph, table, customPattern.azMinDeg, customPattern.azStepDeg);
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

export function gainCeiling(dz: number): number {
  const el = Math.asin(Math.max(-1, Math.min(1, -dz))) * RAD2DEG;
  return 5 - Math.min(12 * ((el - 45) / 60) ** 2, 20);
}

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
 * Đọc 1 file CSV xuất từ HFSS mà không bắt người dùng tự chỉnh sửa file.
 * Trả về HfssCsvEntry (kèm trạng thái valid/error để người dùng xem & xoá file lỗi).
 */
export function parseSingleHfssCsvEntry(csvText: string, fileName: string): HfssCsvEntry {
  const id = `csv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const samples: { ang: number; gain: number }[] = [];

  for (const line of lines) {
    const rawParts = line.split(/[,\t;]+/).map((s) => s.replace(/^"|"$/g, '').trim());
    const nums = rawParts.map((s) => Number(s)).filter((n) => Number.isFinite(n));
    if (nums.length >= 2) {
      let ang = nums[0];
      if (ang > 180) ang -= 360;
      const gain = nums[nums.length - 1];
      if (ang >= -180 && ang <= 180 && gain > -60 && gain < 45) {
        samples.push({ ang, gain });
      }
    }
  }

  if (samples.length < 3) {
    return {
      id,
      name: fileName,
      valid: false,
      error: 'Không tìm thấy đủ dòng số dạng (Góc [deg], Gain [dBi])',
      sampleCount: samples.length,
      peakGainDb: 0,
      gainsDb: [],
    };
  }

  samples.sort((a, b) => a.ang - b.ang);
  const azMinDeg = -90;
  const azStepDeg = 5;
  const gainsDb: number[] = [];
  let peak = -999;

  for (let ang = -90; ang <= 90; ang += azStepDeg) {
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
    const rounded = Number(g.toFixed(2));
    if (rounded > peak) peak = rounded;
    gainsDb.push(rounded);
  }

  return {
    id,
    name: fileName,
    valid: true,
    sampleCount: samples.length,
    peakGainDb: peak,
    gainsDb,
  };
}

/** Gộp các file CSV hợp lệ trong danh sách thành CustomHfssPattern (1 file hoặc nhóm 2–8 file quét beam) */
export function buildCustomPatternFromEntries(entries: HfssCsvEntry[]): CustomHfssPattern | null {
  const valid = entries.filter((e) => e.valid && e.gainsDb.length > 0).slice(0, 8);
  if (valid.length === 0) return null;
  return {
    name: valid.length === 1 ? valid[0].name : `${valid.length} file beam HFSS`,
    azMinDeg: -90,
    azStepDeg: 5,
    beamGainsDb: valid.map((e) => e.gainsDb),
  };
}
