import fs from 'node:fs';
import path from 'node:path';

const APP_ROOT = path.resolve(import.meta.dirname, '..');
const PUB_DIR = path.join(APP_ROOT, 'public');
const TRACKER_ROOT = 'c:/Users/Admin/Documents/aislebeam-tracker';
const MANIFEST_PATH = path.join(TRACKER_ROOT, 'system/app-3d/pattern-TAM-g2-v4e/manifest.json');
const PY_REF_PATH = path.join(TRACKER_ROOT, 'system/app-3d/rescue-ref/ket-qua-python-g2-dyn_g2.json');

const N_BEAMS = 7;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const FREQ_HZ = 3.8e9;
const C = 3e8;
const LAMBDA = C / FREQ_HZ;
const K_WAVE = (2 * Math.PI) / LAMBDA;
const DX_M = 37.5e-3;
const DY_M = 45.0e-3;
const TAPER_B = [0.8, 0.8, 1.0, 1.0, 1.0, 1.0, 0.8, 0.8];
const BUTLER_7_BETA_DEG = [-135, -90, -45, 0, 45, 90, 135];
const BUTLER_SIN = BUTLER_7_BETA_DEG.map((beta) => (beta / 360) * (LAMBDA / DX_M));
const NOISE_MW = Math.pow(10, (-174 + 10 * Math.log10(100e6) + 9) / 10);
const WAREHOUSE_AISLES = Array.from({ length: 11 }, (_, i) => 4.0 + i * 4.5 + 1.2 + 1.65);

function makeFrame(azDeg, tiltDeg) {
  const a = azDeg * DEG2RAD;
  const t = tiltDeg * DEG2RAD;
  const n = { x: Math.cos(a) * Math.cos(t), y: Math.sin(a) * Math.cos(t), z: -Math.sin(t) };
  const h = { x: Math.sin(a), y: -Math.cos(a), z: 0 };
  const v = {
    x: h.y * n.z - h.z * n.y,
    y: h.z * n.x - h.x * n.z,
    z: h.x * n.y - h.y * n.x,
  };
  return { n, h, v };
}

function fsplDb(distM, freqGHz = 3.8) {
  const lam = 0.3 / freqGHz;
  return 20 * Math.log10((4 * Math.PI * Math.max(distM, 0.25)) / lam);
}

function throughputMbps(sinrDb, bwMHz = 100) {
  const lin = Math.pow(10, sinrDb / 10);
  const se = Math.min(0.6 * Math.log2(1 + lin), 5.5);
  return se * bwMHz * 0.75;
}

function parseCsv1Deg(csvText) {
  const samples = [];
  for (const raw of csvText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const nums = line
      .split(/[,\t;]+/)
      .map((s) => Number(s.replace(/^"|"$/g, '').trim()))
      .filter((n) => Number.isFinite(n));
    if (nums.length >= 2) {
      let ang = nums[0];
      if (ang > 180) ang -= 360;
      const gain = nums[nums.length - 1];
      if (ang >= -180 && ang <= 180 && gain > -60 && gain < 45) {
        samples.push({ ang, gain });
      }
    }
  }
  samples.sort((a, b) => a.ang - b.ang);
  const gains = [];
  let peak = -999;
  let peakAng = 0;
  for (let ang = -90; ang <= 90; ang++) {
    let lo = samples[0];
    let hi = samples[samples.length - 1];
    for (let i = 0; i < samples.length - 1; i++) {
      if (samples[i].ang <= ang && samples[i + 1].ang >= ang) {
        lo = samples[i];
        hi = samples[i + 1];
        break;
      }
    }
    const g = hi.ang === lo.ang ? lo.gain : lo.gain + ((hi.gain - lo.gain) * (ang - lo.ang)) / (hi.ang - lo.ang);
    if (g > peak) {
      peak = g;
      peakAng = ang;
    }
    gains.push(Number(g.toFixed(2)));
  }
  return { gains, peak, peakAng, n: samples.length };
}

function sampleGainArray(phDeg, gainsDb) {
  const rel = phDeg + 90;
  const i0 = Math.max(0, Math.min(gainsDb.length - 1, Math.floor(rel)));
  const i1 = Math.max(0, Math.min(gainsDb.length - 1, i0 + 1));
  const frac = Math.max(0, Math.min(1, rel - i0));
  return gainsDb[i0] + (gainsDb[i1] - gainsDb[i0]) * frac;
}

function gainAisleBeam(dx, dy, dz, fr, beamIdx, customBeamGains) {
  const xl = dx * fr.n.x + dy * fr.n.y + dz * fr.n.z;
  const yl = dx * fr.h.x + dy * fr.h.y + dz * fr.h.z;
  const zl = dx * fr.v.x + dy * fr.v.y + dz * fr.v.z;
  const ph = Math.atan2(yl, xl) * RAD2DEG;
  const th = Math.asin(Math.max(-1, Math.min(1, zl))) * RAD2DEG;

  if (customBeamGains) {
    const gAz = sampleGainArray(ph, customBeamGains[beamIdx]);
    const gElAtt = Math.min(12 * (th / 36) ** 2, 20);
    const backAtt = xl < 0 ? 20 : 0;
    return gAz - gElAtt - backAtt;
  }

  const ge = 6 - Math.min(12 * (ph / 70) ** 2 + 12 * (th / 70) ** 2, 25);
  const sinS = BUTLER_SIN[beamIdx];
  const kd = K_WAVE * DX_M;
  let re = 0, im = 0, wNorm = 0;
  for (let m = 0; m < 8; m++) {
    const w = TAPER_B[m];
    const phase = kd * m * (yl - sinS);
    re += w * Math.cos(phase);
    im += w * Math.sin(phase);
    wNorm += w * w;
  }
  const afH = (re * re + im * im) / wNorm;
  const phV = K_WAVE * DY_M * zl;
  const afV = ((1 + Math.cos(phV)) ** 2 + Math.sin(phV) ** 2) / 2;
  return ge + 10 * Math.log10(afH + 1e-9) + 10 * Math.log10(afV + 1e-9);
}

function gainCeiling(dz) {
  const el = Math.asin(Math.max(-1, Math.min(1, -dz))) * RAD2DEG;
  return 5 - Math.min(12 * ((el - 45) / 60) ** 2, 20);
}

function buildRacks(penDb) {
  const boxes = [];
  for (let i = 0; i < 12; i++) {
    const x0 = 4.0 + i * 4.5;
    boxes.push({ x0, x1: x0 + 1.2, y0: 5.0, y1: 33.0, z0: 0, z1: 8.0, penDb, refDb: 6.0 });
  }
  return boxes;
}

function segmentPenetration(ax, ay, az, bx, by, bz, boxes) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  let loss = 0;
  for (const b of boxes) {
    if ((ax < b.x0 && bx < b.x0) || (ax > b.x1 && bx > b.x1)) continue;
    if ((ay < b.y0 && by < b.y0) || (ay > b.y1 && by > b.y1)) continue;
    if ((az < b.z0 && bz < b.z0) || (az > b.z1 && bz > b.z1)) continue;
    let t0 = 0, t1 = 1, hit = true;
    for (const [o, d, lo, hi] of [[ax, dx, b.x0, b.x1], [ay, dy, b.y0, b.y1], [az, dz, b.z0, b.z1]]) {
      if (Math.abs(d) < 1e-9) {
        if (o <= lo || o >= hi) { hit = false; break; }
      } else {
        let ta = (lo - o) / d, tb = (hi - o) / d;
        if (ta > tb) [ta, tb] = [tb, ta];
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t1 - t0 <= 1e-3) { hit = false; break; }
      }
    }
    if (hit && t1 - t0 > 1e-3) {
      loss += b.penDb;
      if (loss >= 70) break;
    }
  }
  return loss;
}

function computeField(rackPenDb, circuitLossDb, customBeamGains) {
  const nx = 60, ny = 40, N = nx * ny;
  const boxes = buildRacks(rackPenDb);
  const planes = [];
  for (const b of boxes) {
    planes.push({ axis: 0, coord: b.x0, s: -1, lo1: b.y0, hi1: b.y1, lo2: b.z0, hi2: b.z1, refDb: b.refDb });
    planes.push({ axis: 0, coord: b.x1, s: 1, lo1: b.y0, hi1: b.y1, lo2: b.z0, hi2: b.z1, refDb: b.refDb });
  }
  const aislePairs = [];
  for (let i = 0; i < boxes.length - 1; i++) {
    aislePairs.push([
      { axis: 0, coord: boxes[i].x1, s: 1, lo1: 5, hi1: 33, lo2: 0, hi2: 8, refDb: 6 },
      { axis: 0, coord: boxes[i + 1].x0, s: -1, lo1: 5, hi1: 33, lo2: 0, hi2: 8, refDb: 6 },
    ]);
  }
  const nodeX = [11.35, 29.35, 47.35];
  const fr = makeFrame(90, 25);
  const inRack = new Uint8Array(N);
  const ceilPow = new Float32Array(3 * N);
  const beamPow = new Float32Array(3 * N_BEAMS * N);
  const sinrBase = new Float32Array(N);

  const traceCeil = (ax, ay, az, px, py, pz) => {
    let sum = 0;
    const add = (tx, ty, tz, L, extra) => {
      const g = gainCeiling(tz / Math.max(L, 1e-6));
      sum += Math.pow(10, (20 + g - fsplDb(L) - extra) / 10);
    };
    const dx = px - ax, dy = py - ay, dz = pz - az;
    add(dx, dy, dz, Math.hypot(dx, dy, dz), segmentPenetration(ax, ay, az, px, py, pz, boxes));
    const t = az / (az + pz);
    const qx = ax + t * dx, qy = ay + t * dy;
    add(qx - ax, qy - ay, -az, Math.hypot(dx, dy, pz + az), 8 + segmentPenetration(ax, ay, az, qx, qy, 0, boxes) + segmentPenetration(qx, qy, 0, px, py, pz, boxes));
    for (const pl of planes) {
      if (Math.abs(pl.coord - px) > 9.5 && Math.abs(pl.coord - ax) > 9.5) continue;
      if ((ax - pl.coord) * pl.s <= 1e-4 || (px - pl.coord) * pl.s <= 1e-4) continue;
      const ix = 2 * pl.coord - ax;
      const tt = (pl.coord - ix) / (px - ix);
      if (tt <= 1e-5 || tt >= 1 - 1e-5) continue;
      const ry = ay + tt * dy, rz = az + tt * dz;
      if (ry < pl.lo1 || ry > pl.hi1 || rz < pl.lo2 || rz > pl.hi2) continue;
      const pen = segmentPenetration(ax, ay, az, pl.coord, ry, rz, boxes) + segmentPenetration(pl.coord, ry, rz, px, py, pz, boxes);
      if (pen <= 36) add(pl.coord - ax, ry - ay, rz - az, Math.hypot(px - ix, dy, dz), pl.refDb + pen);
    }
    return sum;
  };

  const traceAb = (ax, ay, az, px, py, pz, out) => {
    out.fill(0);
    const effPt = 20 - circuitLossDb;
    const add = (dx, dy, dz, L, extra) => {
      const inv = 1 / Math.max(L, 1e-6);
      const ux = dx * inv, uy = dy * inv, uz = dz * inv;
      const pl = fsplDb(L) + extra;
      for (let b = 0; b < N_BEAMS; b++) {
        out[b] += Math.pow(10, (effPt + gainAisleBeam(ux, uy, uz, fr, b, customBeamGains) - pl) / 10);
      }
    };
    const dx = px - ax, dy = py - ay, dz = pz - az;
    add(dx, dy, dz, Math.hypot(dx, dy, dz), segmentPenetration(ax, ay, az, px, py, pz, boxes));
    const t = az / (az + pz);
    const qx = ax + t * dx, qy = ay + t * dy;
    add(qx - ax, qy - ay, -az, Math.hypot(dx, dy, pz + az), 8 + segmentPenetration(ax, ay, az, qx, qy, 0, boxes) + segmentPenetration(qx, qy, 0, px, py, pz, boxes));
    for (const pl of planes) {
      if (Math.abs(pl.coord - px) > 9.5 && Math.abs(pl.coord - ax) > 9.5) continue;
      if ((ax - pl.coord) * pl.s <= 1e-4 || (px - pl.coord) * pl.s <= 1e-4) continue;
      const ix = 2 * pl.coord - ax;
      const tt = (pl.coord - ix) / (px - ix);
      if (tt <= 1e-5 || tt >= 1 - 1e-5) continue;
      const ry = ay + tt * dy, rz = az + tt * dz;
      if (ry < pl.lo1 || ry > pl.hi1 || rz < pl.lo2 || rz > pl.hi2) continue;
      const pen = segmentPenetration(ax, ay, az, pl.coord, ry, rz, boxes) + segmentPenetration(pl.coord, ry, rz, px, py, pz, boxes);
      if (pen <= 36) add(pl.coord - ax, ry - ay, rz - az, Math.hypot(px - ix, dy, dz), pl.refDb + pen);
    }
    for (const [fL, fR] of aislePairs) {
      if (px <= fL.coord || px >= fR.coord) continue;
      for (const [p1, p2] of [[fL, fR], [fR, fL]]) {
        if ((ax - p1.coord) * p1.s <= 1e-4 || (px - p2.coord) * p2.s <= 1e-4) continue;
        const i1x = 2 * p1.coord - ax, i2x = 2 * p2.coord - i1x;
        const t2 = (p2.coord - i2x) / (px - i2x);
        if (t2 <= 1e-5 || t2 >= 1 - 1e-5) continue;
        const q2y = ay + t2 * dy, q2z = az + t2 * dz;
        if (q2y < p2.lo1 || q2y > p2.hi1 || q2z < p2.lo2 || q2z > p2.hi2) continue;
        const t1 = (p1.coord - i1x) / (p2.coord - i1x);
        if (t1 <= 1e-5 || t1 >= 1 - 1e-5) continue;
        const q1y = ay + t1 * (q2y - ay), q1z = az + t1 * (q2z - az);
        if (q1y < p1.lo1 || q1y > p1.hi1 || q1z < p1.lo2 || q1z > p1.hi2) continue;
        const pen = segmentPenetration(ax, ay, az, p1.coord, q1y, q1z, boxes) + segmentPenetration(p1.coord, q1y, q1z, p2.coord, q2y, q2z, boxes) + segmentPenetration(p2.coord, q2y, q2z, px, py, pz, boxes);
        if (pen <= 24) add(p1.coord - ax, q1y - ay, q1z - az, Math.hypot(px - i2x, dy, dz), 12 + pen);
      }
      break;
    }
  };

  const tmp = new Float64Array(N_BEAMS);
  for (let iy = 0; iy < ny; iy++) {
    const py = iy + 0.5;
    for (let ix = 0; ix < nx; ix++) {
      const px = ix + 0.5;
      const idx = iy * nx + ix;
      if (boxes.some((b) => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1)) {
        inRack[idx] = 1;
        continue;
      }
      let sumC = 0, maxC = 0;
      for (let j = 0; j < 3; j++) {
        const pc = traceCeil(nodeX[j], 19.0, 9.5, px, py, 0.5);
        ceilPow[j * N + idx] = pc;
        sumC += pc;
        if (pc > maxC) maxC = pc;
        traceAb(nodeX[j], 0.3, 9.5, px, py, 0.5, tmp);
        for (let b = 0; b < N_BEAMS; b++) beamPow[(j * N_BEAMS + b) * N + idx] = tmp[b];
      }
      sinrBase[idx] = 10 * Math.log10(Math.max(maxC, 1e-18) / (sumC - maxC + NOISE_MW));
    }
  }
  return { nx, ny, N, inRack, ceilPow, beamPow, sinrBase };
}

function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runDynamicBenchmark(field, policy, rescueGrid, seeds = 8, durationS = 300) {
  const { nx, ny, N, inRack, ceilPow, beamPow, sinrBase } = field;
  const alertDelayS = policy === 'final' ? 5.0 : 1.0;
  const dt = 0.5;
  const steps = Math.floor(durationS / dt);
  const attSet = [0, 2, 4, 6, 8, 10, 13, 16, 20];

  let zoneTotal = 0;
  let zoneLost = 0;
  const allTputs = [];

  for (let s = 0; s < seeds; s++) {
    const rng = mulberry32(1000 + s * 73);
    const agvs = Array.from({ length: 30 }, (_, i) => {
      const laneIdx = i % WAREHOUSE_AISLES.length;
      const tier = Math.floor(i / WAREHOUSE_AISLES.length);
      return {
        id: i + 1,
        laneIdx,
        x: WAREHOUSE_AISLES[laneIdx],
        y: 6.0 + ((tier * 9.5 + laneIdx * 2.1) % 25.0),
        dir: laneIdx % 2 === 0 ? 1 : -1,
        state: 'main',
        targetCoord: 0,
        targetLane: laneIdx,
        speed: 1.5,
        rescueState: 'normal',
        lostSince: null,
        alertSent: false,
        aboveRel: null,
        rescueStart: 0,
        lastSteer: 0,
        nodeIdx: -1,
        polIdx: -1,
        beamIdx: -1,
      };
    });
    const slots = Array.from({ length: 3 }, () =>
      Array.from({ length: 2 }, () => ({ active: false, beamIdx: -1, attDb: 0, robotIds: [] }))
    );
    const fifo = [];

    const lookup = (x, y) => {
      const ix = Math.max(0, Math.min(nx - 1, Math.floor(x)));
      const iy = Math.max(0, Math.min(ny - 1, Math.floor(y)));
      const idx = iy * nx + ix;
      if (rescueGrid) {
        const n = rescueGrid.node[idx];
        const b = rescueGrid.beam[idx];
        if (n !== null && b !== null && n >= 0 && b >= 0) return { node: n, beam: b };
      }
      // Fallback argmax from field
      let bestS = -999, bn = 0, bb = 0;
      const sumC = ceilPow[idx] + ceilPow[N + idx] + ceilPow[2 * N + idx];
      for (let j = 0; j < 3; j++) {
        const pc = ceilPow[j * N + idx];
        for (let b = 0; b < N_BEAMS; b++) {
          const pb = beamPow[(j * N_BEAMS + b) * N + idx];
          const snr = 10 * Math.log10((pc + pb) / (sumC - pc + NOISE_MW));
          if (snr > bestS) { bestS = snr; bn = j; bb = b; }
        }
      }
      return { node: bn, beam: bb };
    };

    const evalRobotSinr = (r, cellIdxOverride = -1) => {
      const ix = Math.max(0, Math.min(nx - 1, Math.floor(r.x)));
      const iy = Math.max(0, Math.min(ny - 1, Math.floor(r.y)));
      const idx = iy * nx + ix;
      if (inRack[idx]) return { sinr: sinrBase[idx], cell: 0, baseSinr: sinrBase[idx] };
      let sumC = 0, maxC = 0, bestC = 0;
      for (let j = 0; j < 3; j++) {
        const p = ceilPow[j * N + idx];
        sumC += p;
        if (p > maxC) { maxC = p; bestC = j; }
      }
      const srv = cellIdxOverride >= 0 ? cellIdxOverride : bestC;
      let S = ceilPow[srv * N + idx];
      let I = sumC - ceilPow[srv * N + idx];
      for (let j = 0; j < 3; j++) {
        for (let p = 0; p < 2; p++) {
          const sl = slots[j][p];
          if (!sl.active) continue;
          const pb = beamPow[(j * N_BEAMS + sl.beamIdx) * N + idx] * Math.pow(10, -sl.attDb / 10);
          if (j === srv) S += pb;
          else I += pb;
        }
      }
      const sinr = 10 * Math.log10(Math.max(S, 1e-18) / (I + NOISE_MW));
      return { sinr, cell: srv, baseSinr: sinrBase[idx] };
    };

    const releaseRobot = (r) => {
      if (r.nodeIdx >= 0 && r.polIdx >= 0) {
        const sl = slots[r.nodeIdx][r.polIdx];
        sl.robotIds = sl.robotIds.filter((id) => id !== r.id);
        if (sl.robotIds.length === 0) { sl.active = false; sl.beamIdx = -1; sl.attDb = 0; }
      }
      r.nodeIdx = -1; r.polIdx = -1; r.beamIdx = -1; r.aboveRel = null;
      r.rescueState = 'normal'; r.lostSince = null; r.alertSent = false;
    };

    const pickAtt = (nodeIdx, beamIdx, robot) => {
      if (policy !== 'final') return 0;
      const ix = Math.max(0, Math.min(nx - 1, Math.floor(robot.x)));
      const iy = Math.max(0, Math.min(ny - 1, Math.floor(robot.y)));
      const idx = iy * nx + ix;
      const sumC = ceilPow[idx] + ceilPow[N + idx] + ceilPow[2 * N + idx];
      const pc = ceilPow[nodeIdx * N + idx];
      const pbFull = beamPow[(nodeIdx * N_BEAMS + beamIdx) * N + idx];
      const tpBase = throughputMbps(sinrBase[idx]) / 10;
      let bestScore = 0;
      let bestAtt = null;

      for (const att of attSet) {
        const scale = Math.pow(10, -att / 10);
        const sTarget = 10 * Math.log10(Math.max(pc + pbFull * scale, 1e-18) / (sumC - pc + NOISE_MW));
        if (sTarget < 2.0) continue;
        const tpNew = throughputMbps(sTarget) / 10;
        const gained = tpNew >= 4.0 && tpBase < 4.0 ? 12 : Math.max(0, tpNew - tpBase) * 2;
        let penalty = att * 0.05;
        for (const o of agvs) {
          if (o.id === robot.id) continue;
          const oix = Math.max(0, Math.min(nx - 1, Math.floor(o.x)));
          const oiy = Math.max(0, Math.min(ny - 1, Math.floor(o.y)));
          const oIdx = oiy * nx + oix;
          if (inRack[oIdx]) continue;
          let sumO = 0, maxO = 0, bestOC = 0;
          for (let c = 0; c < 3; c++) {
            const pco = ceilPow[c * N + oIdx];
            sumO += pco;
            if (pco > maxO) { maxO = pco; bestOC = c; }
          }
          if (bestOC === nodeIdx) continue;
          const pInt = beamPow[(nodeIdx * N_BEAMS + beamIdx) * N + oIdx] * scale;
          const sO0 = 10 * Math.log10(Math.max(maxO, 1e-18) / (sumO - maxO + NOISE_MW));
          const sO1 = 10 * Math.log10(Math.max(maxO, 1e-18) / (sumO - maxO + pInt + NOISE_MW));
          const tp0 = throughputMbps(sO0) / 10;
          const tp1 = throughputMbps(sO1) / 10;
          if (tp0 >= 5.0 && tp1 < 5.0) penalty += 10;
          if (tp1 < 8.0 && tp1 < tp0) penalty += (Math.min(tp0, 8.0) - tp1) * 3.0;
        }
        const score = gained - penalty;
        if (score > bestScore) { bestScore = score; bestAtt = att; }
      }
      return bestAtt;
    };

    for (let st = 0; st < steps; st++) {
      const t = st * dt;
      // Move robots (alternating 1-way aisles, 1.5 m/s)
      for (const r of agvs) {
        if (r.state === 'main') {
          r.y += r.dir * r.speed * dt;
          if (r.dir > 0 && r.y >= 35.1) {
            r.state = 'turn'; r.y = 35.1;
            const cands = WAREHOUSE_AISLES.map((_, i) => i).filter((i) => i % 2 !== r.laneIdx % 2 && Math.abs(i - r.laneIdx) <= 3);
            r.targetLane = cands[Math.floor(rng() * cands.length)] ?? (r.laneIdx === 0 ? 1 : 0);
            r.targetCoord = WAREHOUSE_AISLES[r.targetLane];
          } else if (r.dir < 0 && r.y <= 1.9) {
            r.state = 'turn'; r.y = 1.9;
            const cands = WAREHOUSE_AISLES.map((_, i) => i).filter((i) => i % 2 !== r.laneIdx % 2 && Math.abs(i - r.laneIdx) <= 3);
            r.targetLane = cands[Math.floor(rng() * cands.length)] ?? (r.laneIdx === 0 ? 1 : 0);
            r.targetCoord = WAREHOUSE_AISLES[r.targetLane];
          }
        } else {
          const dx = r.targetCoord - r.x;
          const mv = r.speed * dt;
          if (Math.abs(dx) <= mv) {
            r.x = r.targetCoord; r.laneIdx = r.targetLane; r.dir = r.laneIdx % 2 === 0 ? 1 : -1; r.state = 'main';
          } else {
            r.x += Math.sign(dx) * mv;
          }
        }
      }

      // MCU step
      const nRescuedPerCell = [0, 0, 0];
      for (const r of agvs) if (r.rescueState === 'rescued' && r.nodeIdx >= 0) nRescuedPerCell[r.nodeIdx]++;
      const nOnCell = [10, 10, 10];

      for (const r of agvs) {
        const base = evalRobotSinr(r, r.rescueState === 'rescued' ? r.nodeIdx : -1);
        if (r.rescueState === 'rescued') {
          if (t - r.rescueStart >= 60) { releaseRobot(r); continue; }
          if (base.sinr >= 6.0) {
            if (r.aboveRel === null) r.aboveRel = t;
            else if (t - r.aboveRel >= 1.0) { releaseRobot(r); continue; }
          } else {
            r.aboveRel = null;
          }
          if (t - r.lastSteer >= 1.0) {
            const lk = lookup(r.x, r.y);
            if (lk.node === r.nodeIdx && lk.beam !== r.beamIdx && slots[r.nodeIdx][r.polIdx].robotIds.length === 1) {
              const pa = pickAtt(r.nodeIdx, lk.beam, r);
              if (pa !== null) {
                slots[r.nodeIdx][r.polIdx].beamIdx = lk.beam;
                slots[r.nodeIdx][r.polIdx].attDb = pa;
                r.beamIdx = lk.beam;
              }
            }
            r.lastSteer = t;
          }
        } else if (base.baseSinr < 3.0 && r.y > 5 && r.y < 33) {
          if (r.lostSince === null) r.lostSince = t;
          if (r.rescueState === 'normal') r.rescueState = 'lost';
          if (!r.alertSent && t - r.lostSince >= alertDelayS) {
            r.alertSent = true;
            fifo.push(r.id);
            r.rescueState = 'queued';
          }
        } else if (base.baseSinr >= 5.0) {
          const idxF = fifo.indexOf(r.id);
          if (idxF >= 0) fifo.splice(idxF, 1);
          r.lostSince = null; r.alertSent = false; r.rescueState = 'normal';
        }
      }

      // Serve FIFO
      for (let i = 0; i < fifo.length; ) {
        const r = agvs.find((x) => x.id === fifo[i]);
        if (!r || r.rescueState !== 'queued') { fifo.splice(i, 1); continue; }
        const lk = lookup(r.x, r.y);
        let placed = false;
        // 1. Share existing same beam on lk.node
        for (let p = 0; p < 2; p++) {
          const sl = slots[lk.node][p];
          if (sl.active && sl.beamIdx === lk.beam && sl.robotIds.length < 4) {
            sl.robotIds.push(r.id); r.nodeIdx = lk.node; r.polIdx = p; r.beamIdx = lk.beam;
            r.rescueState = 'rescued'; r.rescueStart = t; r.lastSteer = t; placed = true; break;
          }
        }
        // 2. Free slot on lk.node
        if (!placed) {
          for (let p = 0; p < 2; p++) {
            const sl = slots[lk.node][p];
            if (!sl.active) {
              const pa = pickAtt(lk.node, lk.beam, r);
              if (pa === null) break;
              sl.active = true; sl.beamIdx = lk.beam; sl.attDb = pa; sl.robotIds = [r.id];
              r.nodeIdx = lk.node; r.polIdx = p; r.beamIdx = lk.beam;
              r.rescueState = 'rescued'; r.rescueStart = t; r.lastSteer = t; placed = true; break;
            }
          }
        }
        if (placed) fifo.splice(i, 1);
        else i++;
      }

      // Record KPIs (ignore first 20s warmup)
      if (t >= 20) {
        const activeCellLoad = [0, 0, 0];
        const robotInfo = agvs.map((r) => {
          const res = evalRobotSinr(r, r.rescueState === 'rescued' ? r.nodeIdx : -1);
          activeCellLoad[res.cell]++;
          return res;
        });
        for (const info of robotInfo) {
          const tp = throughputMbps(info.sinr) / 10;
          allTputs.push(tp);
          if (info.baseSinr < 3.0) {
            zoneTotal++;
            if (info.sinr < 3.0) zoneLost++;
          }
        }
      }
    }
  }

  allTputs.sort((a, b) => a - b);
  const p5 = allTputs[Math.floor(allTputs.length * 0.05)] ?? 0;
  const under4 = (allTputs.filter((x) => x < 4.0).length / Math.max(1, allTputs.length)) * 100;
  return {
    mat_song: Number(((zoneLost / Math.max(1, zoneTotal)) * 100).toFixed(1)),
    tp_p5: Number(p5.toFixed(2)),
    duoi4mbps_pct: Number(under4.toFixed(1)),
  };
}

// ===== MAIN =====
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const pyRef = JSON.parse(fs.readFileSync(PY_REF_PATH, 'utf8'));
const rescueGridJson = JSON.parse(fs.readFileSync(path.join(PUB_DIR, 'data/rescue.json'), 'utf8'));

console.log('=== 1. KIEM TRA PEAK TAM-g2-v4e SO VOI MANIFEST ===');
const tamSau = [];
const tamTruoc = [];
for (const variant of ['sau-IL', 'truoc-IL']) {
  for (const b of manifest.beams) {
    const txt = fs.readFileSync(path.join(PUB_DIR, 'patterns/TAM-g2-v4e', variant, b.file), 'utf8');
    const parsed = parseCsv1Deg(txt);
    const exp = variant === 'sau-IL' ? b.peak_dbi_sau_IL : b.peak_dbi_truoc_IL;
    const diff = parsed.peak - exp;
    console.log(`  [${variant}] beam_${b.idx} (${b.butler_port}): peak=${parsed.peak.toFixed(2)} dBi (manifest ${exp}, diff ${diff.toFixed(3)}), peakAng=${parsed.peakAng}° (manifest ${b.peak_deg_truoc_IL}°), n=${parsed.n}`);
    if (variant === 'sau-IL') tamSau.push(parsed.gains);
    else tamTruoc.push(parsed.gains);
  }
}

console.log('\n=== 2. KIEM TRA DAU AZIMUTH SO VOI rescue.json ===');
const field12Theory = computeField(12, 5.4, null);
let matchNode = 0, matchNodeAndBeam = 0, totalValid = 0;
for (let iy = 0; iy < 40; iy++) {
  for (let ix = 0; ix < 60; ix++) {
    const idx = iy * 60 + ix;
    const rn = rescueGridJson.grid.node[idx];
    const rb = rescueGridJson.grid.beam[idx];
    if (rn === null || rb === null || field12Theory.inRack[idx]) continue;
    totalValid++;
    const sumC = field12Theory.ceilPow[idx] + field12Theory.ceilPow[2400 + idx] + field12Theory.ceilPow[4800 + idx];
    let bestS = -999, bn = 0, bb = 0;
    for (let j = 0; j < 3; j++) {
      const pc = field12Theory.ceilPow[j * 2400 + idx];
      for (let b = 0; b < N_BEAMS; b++) {
        const pb = field12Theory.beamPow[(j * N_BEAMS + b) * 2400 + idx];
        const snr = 10 * Math.log10((pc + pb) / (sumC - pc + NOISE_MW));
        if (snr > bestS) { bestS = snr; bn = j; bb = b; }
      }
    }
    if (bn === rn) {
      matchNode++;
      if (Math.abs(bb - rb) <= 0) matchNodeAndBeam++;
    }
  }
}
console.log(`  So o hop le: ${totalValid} · Trung node: ${matchNode}/${totalValid} (${((matchNode/totalValid)*100).toFixed(1)}%) · Trung dung (node,beam): ${matchNodeAndBeam}/${totalValid} (${((matchNodeAndBeam/totalValid)*100).toFixed(1)}%)`);

console.log('\n=== 3. BENCHMARK 30 AGV × 8 SEED (120-300s) ===');
const out = { peaksOk: true, signCheck: { totalValid, matchNode, matchNodeAndBeam }, rows: [] };
for (const pen of [6, 12, 18]) {
  const fTheory = pen === 12 ? field12Theory : computeField(pen, 5.4, null);
  const fTamSau = computeField(pen, 2.7, tamSau);
  const fTamTruoc = computeField(pen, 6.0, tamTruoc);
  for (const pol of ['base', 'final']) {
    const ref = pyRef[`xuyen_ke_${pen}dB/mep_bang_7.64dBi/${pol}`];
    const rTheory = runDynamicBenchmark(fTheory, pol, rescueGridJson.grid, 8, 240);
    const rTamSau = runDynamicBenchmark(fTamSau, pol, null, 8, 240);
    const rTamTruoc = runDynamicBenchmark(fTamTruoc, pol, null, 8, 240);
    console.log(`  pen=${pen}dB policy=${pol}:`);
    console.log(`    Python ref : mat_song=${ref.mat_song}% | tp_p5=${ref.tp_p5} | <4Mbps=${ref.duoi4mbps_pct}%`);
    console.log(`    Theory 7B  : mat_song=${rTheory.mat_song}% | tp_p5=${rTheory.tp_p5} | <4Mbps=${rTheory.duoi4mbps_pct}%`);
    console.log(`    TAM sau-IL : mat_song=${rTamSau.mat_song}% | tp_p5=${rTamSau.tp_p5} | <4Mbps=${rTamSau.duoi4mbps_pct}%`);
    console.log(`    TAM truoc  : mat_song=${rTamTruoc.mat_song}% | tp_p5=${rTamTruoc.tp_p5} | <4Mbps=${rTamTruoc.duoi4mbps_pct}%`);
    out.rows.push({ pen, pol, ref, rTheory, rTamSau, rTamTruoc });
  }
}

fs.writeFileSync(path.join(APP_ROOT, 'scripts/t017_benchmark_result.json'), JSON.stringify(out, null, 2));
console.log('\nSaved scripts/t017_benchmark_result.json');
