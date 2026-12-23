import { ARRAY_SPEC, N_BEAMS } from '../config';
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

/**
 * 7 beam phương án B của nhóm (β = -135, -90, -45, 0, +45, +90, +135°; B7 β=180° nối tải 50 Ω):
 * sinθ = (β / 360) * λ / dx  -> góc hình học ±15.3°, ±31.8°, ±52.1°, 0°
 * Pattern thật HFSS TAM-g2-v4e có đỉnh: -49°, -31°, -15°, 0°, +15°, +31°, +48°
 */
export const BUTLER_7_BETA_DEG: readonly number[] = [-135, -90, -45, 0, 45, 90, 135];

export const BUTLER_SIN: readonly number[] = BUTLER_7_BETA_DEG.map(
  (beta) => (beta / 360) * (LAMBDA / ARRAY_SPEC.dxM)
);

export const BUTLER_ANGLES_DEG: readonly number[] = BUTLER_SIN.map(
  (s) => Math.asin(Math.max(-1, Math.min(1, s))) * RAD2DEG
);

export function getDisplayBeamAngleDeg(beamIdx: number, useRealTam: boolean): number {
  if (useRealTam) return ARRAY_SPEC.tamPeakAnglesDeg[beamIdx] ?? 0;
  return BUTLER_ANGLES_DEG[beamIdx] ?? 0;
}

export function makeFrame(azDeg: number, tiltDeg: number): AntennaFrame {
  const a = azDeg * DEG2RAD;
  const t = tiltDeg * DEG2RAD;
  const n: Vec3 = {
    x: Math.cos(a) * Math.cos(t),
    y: Math.sin(a) * Math.cos(t),
    z: -Math.sin(t),
  };
  const h: Vec3 = {
    x: Math.sin(a),
    y: -Math.cos(a),
    z: 0,
  };
  const v: Vec3 = {
    x: h.y * n.z - h.z * n.y,
    y: h.z * n.x - h.x * n.z,
    z: h.x * n.y - h.y * n.x,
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

/**
 * Gain anten mảng 2×8 AisleBeam (dBi) cho 7 beam (beamIdx 0..6):
 * - Pattern thật HFSS nhiều file (TAM-g2-v4e, 7 file bước 1°): ánh xạ 1–1 beamGainsDb[beamIdx].
 *   Elevation dùng công thức gần đúng (HPBW đứng thật ~36°; ghi chú chưa phải pattern 3D thật).
 * - Pattern lý thuyết 7 beam B: array factor taper B / đều × element pattern.
 */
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
    // Elevation chưa phải pattern thật (HPBW đứng mảng 2 phần tử ~36°)
    const gElAtt = Math.min(12 * (th / 36) ** 2, 20);
    // Mặt sau mảng (xl < 0) suy giảm front-to-back ~20 dB
    const backAtt = xl < 0 ? 20 : 0;

    if (nFiles === 1) {
      const beamDeg = BUTLER_ANGLES_DEG[beamIdx] ?? 0;
      const gAz = sampleGainArray(
        ph - beamDeg,
        customPattern.beamGainsDb[0],
        customPattern.azMinDeg,
        customPattern.azStepDeg
      );
      return gAz - gElAtt - backAtt;
    }

    // Ánh xạ 1–1 đúng theo beamIdx (0..6) — không dùng floor(beamIdx * nFiles / 8)
    const table = customPattern.beamGainsDb[Math.min(beamIdx, nFiles - 1)];
    const gAz = sampleGainArray(ph, table, customPattern.azMinDeg, customPattern.azStepDeg);
    return gAz - gElAtt - backAtt;
  }

  // Pattern lý thuyết 7 beam B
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
 * Đọc 1 file CSV pattern từ HFSS (bỏ qua dòng '#').
 * Giữ nguyên độ phân giải bước 1° (181 mẫu từ -90°..+90°), vẫn tương thích file bước 5° cũ.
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
      error: 'Không tìm thấy đủ dòng số dạng (angle_deg, gain_dbi)',
      sampleCount: samples.length,
      peakGainDb: 0,
      azStepDeg: 1,
      gainsDb: [],
    };
  }

  samples.sort((a, b) => a.ang - b.ang);

  const azMinDeg = -90;
  const azStepDeg = 1;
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
    azStepDeg,
    gainsDb,
  };
}

export function buildCustomPatternFromEntries(
  entries: HfssCsvEntry[],
  tag?: string
): CustomHfssPattern | null {
  const valid = entries.filter((e) => e.valid && e.gainsDb.length > 0).slice(0, N_BEAMS);
  if (valid.length === 0) return null;
  return {
    name: tag ?? (valid.length === 1 ? valid[0].name : `${valid.length} file beam HFSS`),
    tag,
    azMinDeg: -90,
    azStepDeg: valid[0].azStepDeg || 1,
    beamGainsDb: valid.map((e) => e.gainsDb),
  };
}

/** Nạp sẵn 7 file CSV pattern tạm TAM-g2-v4e từ public/patterns/TAM-g2-v4e/ */
export async function loadBuiltinTamPattern(
  variant: 'sau-IL' | 'truoc-IL'
): Promise<{ entries: HfssCsvEntry[]; pattern: CustomHfssPattern }> {
  const base = `${import.meta.env.BASE_URL}patterns/TAM-g2-v4e/${variant}`;
  const entries: HfssCsvEntry[] = [];
  for (let b = 0; b < N_BEAMS; b++) {
    const fname = `beam_${b}_TAM-g2-v4e.csv`;
    const res = await fetch(`${base}/${fname}`);
    if (!res.ok) throw new Error(`Không tải được ${fname} (HTTP ${res.status})`);
    const txt = await res.text();
    const entry = parseSingleHfssCsvEntry(txt, fname);
    if (!entry.valid) throw new Error(`File ${fname} không hợp lệ: ${entry.error}`);
    entries.push(entry);
  }
  const tag = variant === 'sau-IL' ? 'TAM-g2-v4e (sau-IL)' : 'TAM-g2-v4e (trước-IL)';
  const pattern = buildCustomPatternFromEntries(entries, tag)!;
  return { entries, pattern };
}
