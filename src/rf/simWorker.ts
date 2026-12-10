/// <reference lib="webworker" />
import type {
  AntennaNode,
  PointInspectResult,
  RayPath,
  SceneBoxObject,
  SimParams,
  SimResult,
} from '../types';
import {
  BUTLER_ANGLES_DEG,
  fsplDb,
  gainAisleBeam,
  gainCeiling,
  makeFrame,
  throughputMbps,
  type AntennaFrame,
} from './pattern';

interface BoxAABB {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  penDb: number;
  refDb: number;
  isRack: boolean;
}

interface PlaneFace {
  axis: 0 | 2; // 0 = X plane (rack face), 2 = Z plane (floor)
  coord: number;
  normalSign: -1 | 1;
  lo1: number;
  hi1: number;
  lo2: number;
  hi2: number;
  refDb: number;
}

interface SimRequest {
  type: 'simulate';
  warehouse: { width: number; depth: number; height: number };
  objects: SceneBoxObject[];
  antennas: AntennaNode[];
  params: SimParams;
}

interface InspectRequest {
  type: 'inspect';
  x: number;
  y: number;
  warehouse: { width: number; depth: number; height: number };
  objects: SceneBoxObject[];
  antennas: AntennaNode[];
  params: SimParams;
}

type WorkerRequest = SimRequest | InspectRequest;

function toAABBs(objects: SceneBoxObject[], rackPenOverride: number): BoxAABB[] {
  return objects.map((o) => {
    const rad = (o.rotZDeg * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    const hx = (o.width * c + o.depth * s) / 2;
    const hy = (o.width * s + o.depth * c) / 2;
    return {
      x0: o.x - hx,
      x1: o.x + hx,
      y0: o.y - hy,
      y1: o.y + hy,
      z0: o.z,
      z1: o.z + o.height,
      penDb: o.kind === 'rack' ? rackPenOverride : o.penetrationDb,
      refDb: o.reflectionDb,
      isRack: o.kind === 'rack',
    };
  });
}

/** Tính tổng suy hao xuyên qua các hộp cắt bởi đoạn thẳng A -> B */
function segmentPenetrationLoss(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  boxes: BoxAABB[]
): { lossDb: number; count: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  let lossDb = 0;
  let count = 0;

  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    // Quick bounding reject
    if (ax < b.x0 && bx < b.x0) continue;
    if (ax > b.x1 && bx > b.x1) continue;
    if (ay < b.y0 && by < b.y0) continue;
    if (ay > b.y1 && by > b.y1) continue;
    if (az < b.z0 && bz < b.z0) continue;
    if (az > b.z1 && bz > b.z1) continue;

    let t0 = 0;
    let t1 = 1;

    // X slab
    if (Math.abs(dx) < 1e-9) {
      if (ax <= b.x0 || ax >= b.x1) continue;
    } else {
      const inv = 1 / dx;
      let ta = (b.x0 - ax) * inv;
      let tb = (b.x1 - ax) * inv;
      if (ta > tb) {
        const tmp = ta;
        ta = tb;
        tb = tmp;
      }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t1 - t0 <= 1e-3) continue;
    }

    // Y slab
    if (Math.abs(dy) < 1e-9) {
      if (ay <= b.y0 || ay >= b.y1) continue;
    } else {
      const inv = 1 / dy;
      let ta = (b.y0 - ay) * inv;
      let tb = (b.y1 - ay) * inv;
      if (ta > tb) {
        const tmp = ta;
        ta = tb;
        tb = tmp;
      }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t1 - t0 <= 1e-3) continue;
    }

    // Z slab
    if (Math.abs(dz) < 1e-9) {
      if (az <= b.z0 || az >= b.z1) continue;
    } else {
      const inv = 1 / dz;
      let ta = (b.z0 - az) * inv;
      let tb = (b.z1 - az) * inv;
      if (ta > tb) {
        const tmp = ta;
        ta = tb;
        tb = tmp;
      }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t1 - t0 <= 1e-3) continue;
    }

    if (t1 - t0 > 1e-3) {
      lossDb += b.penDb;
      count++;
    }
  }
  return { lossDb, count };
}

/** Xây danh sách mặt phẳng phản xạ (mặt trái/phải kệ + sàn) */
function buildPlanes(boxes: BoxAABB[], w: number, d: number, floorRefDb: number): PlaneFace[] {
  const planes: PlaneFace[] = [];
  for (const b of boxes) {
    planes.push({
      axis: 0,
      coord: b.x0,
      normalSign: -1,
      lo1: b.y0,
      hi1: b.y1,
      lo2: b.z0,
      hi2: b.z1,
      refDb: b.refDb,
    });
    planes.push({
      axis: 0,
      coord: b.x1,
      normalSign: 1,
      lo1: b.y0,
      hi1: b.y1,
      lo2: b.z0,
      hi2: b.z1,
      refDb: b.refDb,
    });
  }
  planes.push({
    axis: 2,
    coord: 0,
    normalSign: 1,
    lo1: 0,
    hi1: w,
    lo2: 0,
    hi2: d,
    refDb: floorRefDb,
  });
  return planes;
}

/** Kiểm tra phản xạ ảnh bậc 1 trên 1 mặt phẳng */
function traceSingleReflection(
  tx: number,
  ty: number,
  tz: number,
  px: number,
  py: number,
  pz: number,
  pl: PlaneFace
): { qx: number; qy: number; qz: number; L: number } | null {
  if (pl.axis === 2) {
    // Floor z = 0
    if (tz <= 1e-5 || pz <= 1e-5) return null;
    const t = tz / (tz + pz);
    const qx = tx + t * (px - tx);
    const qy = ty + t * (py - ty);
    if (qx < pl.lo1 || qx > pl.hi1 || qy < pl.lo2 || qy > pl.hi2) return null;
    const dx = px - tx;
    const dy = py - ty;
    const dz = pz + tz;
    return { qx, qy, qz: 0, L: Math.hypot(dx, dy, dz) };
  }

  // X plane (rack face)
  const s = pl.normalSign;
  if ((tx - pl.coord) * s <= 1e-4 || (px - pl.coord) * s <= 1e-4) return null;
  const ix = 2 * pl.coord - tx;
  const t = (pl.coord - ix) / (px - ix);
  if (t <= 1e-5 || t >= 1 - 1e-5) return null;
  const qy = ty + t * (py - ty);
  const qz = tz + t * (pz - tz);
  if (qy < pl.lo1 || qy > pl.hi1 || qz < pl.lo2 || qz > pl.hi2) return null;
  const L = Math.hypot(px - ix, py - ty, pz - tz);
  return { qx: pl.coord, qy, qz, L };
}

/** Phản xạ bậc 2 giữa 2 mặt kệ đối diện trong cùng 1 lối đi (waveguide bounce) */
function traceDoubleAisleReflection(
  tx: number,
  ty: number,
  tz: number,
  px: number,
  py: number,
  pz: number,
  p1: PlaneFace,
  p2: PlaneFace
): { q1: [number, number, number]; q2: [number, number, number]; L: number } | null {
  if ((tx - p1.coord) * p1.normalSign <= 1e-4) return null;
  if ((px - p2.coord) * p2.normalSign <= 1e-4) return null;

  const i1x = 2 * p1.coord - tx;
  const i2x = 2 * p2.coord - i1x;
  const denom2 = px - i2x;
  if (Math.abs(denom2) < 1e-9) return null;
  const t2 = (p2.coord - i2x) / denom2;
  if (t2 <= 1e-5 || t2 >= 1 - 1e-5) return null;
  const q2y = ty + t2 * (py - ty);
  const q2z = tz + t2 * (pz - tz);
  if (q2y < p2.lo1 || q2y > p2.hi1 || q2z < p2.lo2 || q2z > p2.hi2) return null;

  const denom1 = p2.coord - i1x;
  if (Math.abs(denom1) < 1e-9) return null;
  const t1 = (p1.coord - i1x) / denom1;
  if (t1 <= 1e-5 || t1 >= 1 - 1e-5) return null;
  const q1y = ty + t1 * (q2y - ty);
  const q1z = tz + t1 * (q2z - tz);
  if (q1y < p1.lo1 || q1y > p1.hi1 || q1z < p1.lo2 || q1z > p1.hi2) return null;

  const L = Math.hypot(px - i2x, py - ty, pz - tz);
  return {
    q1: [p1.coord, q1y, q1z],
    q2: [p2.coord, q2y, q2z],
    L,
  };
}

/** PRNG cố định cho Monte Carlo */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: Float32Array | number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Tính công suất thu tuyến tính (mW) cho từng beam của 1 anten tại 1 điểm P */
function computePointPowers(
  ant: AntennaNode,
  frame: AntennaFrame | null,
  px: number,
  py: number,
  pz: number,
  boxes: BoxAABB[],
  rackPlanes: PlaneFace[],
  floorPlane: PlaneFace,
  aislePairs: [PlaneFace, PlaneFace][],
  params: SimParams,
  outBeamPow: Float64Array,
  collectRays?: RayPath[]
): void {
  const nBeams = ant.type === 'aislebeam' ? 8 : 1;
  outBeamPow.fill(0);
  const effPt = ant.type === 'aislebeam' ? ant.txPowerDbm - params.circuitLossDb : ant.txPowerDbm;

  const addPath = (
    dirX: number,
    dirY: number,
    dirZ: number,
    L: number,
    extraLossDb: number,
    pts?: [number, number, number][],
    nPen = 0,
    nRackRef = 0,
    nFloorRef = 0
  ) => {
    const invL = 1 / Math.max(L, 1e-6);
    const ux = dirX * invL;
    const uy = dirY * invL;
    const uz = dirZ * invL;
    const pathLoss = fsplDb(L, params.freqGHz) + extraLossDb;

    if (ant.type === 'ceiling') {
      const g = gainCeiling(uz);
      const rxDbm = effPt + g - pathLoss;
      outBeamPow[0] += Math.pow(10, rxDbm / 10);
      if (collectRays && pts) {
        collectRays.push({
          points: pts,
          rxPowerDbm: rxDbm,
          nPen,
          nRackRef,
          nFloorRef,
          nodeId: ant.id,
          beamIdx: 0,
        });
      }
    } else if (frame) {
      let bestDbm = -999;
      let bestB = 0;
      for (let b = 0; b < 8; b++) {
        const g = gainAisleBeam(ux, uy, uz, frame, b, params.taperMode);
        const rxDbm = effPt + g - pathLoss;
        outBeamPow[b] += Math.pow(10, rxDbm / 10);
        if (rxDbm > bestDbm) {
          bestDbm = rxDbm;
          bestB = b;
        }
      }
      if (collectRays && pts) {
        collectRays.push({
          points: pts,
          rxPowerDbm: bestDbm,
          nPen,
          nRackRef,
          nFloorRef,
          nodeId: ant.id,
          beamIdx: bestB,
        });
      }
    }
  };

  // 1. Tia trực tiếp
  const ddx = px - ant.x;
  const ddy = py - ant.y;
  const ddz = pz - ant.z;
  const distDirect = Math.hypot(ddx, ddy, ddz);
  const pen0 = segmentPenetrationLoss(ant.x, ant.y, ant.z, px, py, pz, boxes);
  addPath(
    ddx,
    ddy,
    ddz,
    distDirect,
    pen0.lossDb,
    collectRays ? [[ant.x, ant.y, ant.z], [px, py, pz]] : undefined,
    pen0.count,
    0,
    0
  );

  if (params.maxBounces >= 1) {
    // 2. Phản xạ sàn bậc 1
    const fl = traceSingleReflection(ant.x, ant.y, ant.z, px, py, pz, floorPlane);
    if (fl) {
      const p1 = segmentPenetrationLoss(ant.x, ant.y, ant.z, fl.qx, fl.qy, fl.qz, boxes);
      const p2 = segmentPenetrationLoss(fl.qx, fl.qy, fl.qz, px, py, pz, boxes);
      const d1x = fl.qx - ant.x;
      const d1y = fl.qy - ant.y;
      const d1z = fl.qz - ant.z;
      const l1 = Math.hypot(d1x, d1y, d1z);
      addPath(
        d1x,
        d1y,
        d1z,
        fl.L,
        floorPlane.refDb + p1.lossDb + p2.lossDb,
        collectRays ? [[ant.x, ant.y, ant.z], [fl.qx, fl.qy, fl.qz], [px, py, pz]] : undefined,
        p1.count + p2.count,
        0,
        1
      );
      void l1;
    }

    // 3. Phản xạ bậc 1 trên các mặt kệ lân cận (chỉ xét mặt kệ gần X của điểm P trong phạm vi 9 m để tối ưu tốc độ)
    for (let i = 0; i < rackPlanes.length; i++) {
      const pl = rackPlanes[i];
      if (Math.abs(pl.coord - px) > 9.5 && Math.abs(pl.coord - ant.x) > 9.5) continue;
      const hit = traceSingleReflection(ant.x, ant.y, ant.z, px, py, pz, pl);
      if (!hit) continue;
      const p1 = segmentPenetrationLoss(ant.x, ant.y, ant.z, hit.qx, hit.qy, hit.qz, boxes);
      const p2 = segmentPenetrationLoss(hit.qx, hit.qy, hit.qz, px, py, pz, boxes);
      const totalPen = p1.lossDb + p2.lossDb;
      if (totalPen > 36) continue;
      addPath(
        hit.qx - ant.x,
        hit.qy - ant.y,
        hit.qz - ant.z,
        hit.L,
        pl.refDb + totalPen,
        collectRays ? [[ant.x, ant.y, ant.z], [hit.qx, hit.qy, hit.qz], [px, py, pz]] : undefined,
        p1.count + p2.count,
        1,
        0
      );
    }
  }

  // 4. Phản xạ bậc 2 trong cùng lối đi (waveguide bounce giữa 2 mặt kệ đối diện)
  if (params.maxBounces >= 2) {
    for (let a = 0; a < aislePairs.length; a++) {
      const [leftFace, rightFace] = aislePairs[a];
      // Chỉ tính cho điểm P nằm trong lối đi này
      if (px <= leftFace.coord || px >= rightFace.coord) continue;
      for (const [f1, f2] of [
        [leftFace, rightFace],
        [rightFace, leftFace],
      ] as [PlaneFace, PlaneFace][]) {
        const hit2 = traceDoubleAisleReflection(ant.x, ant.y, ant.z, px, py, pz, f1, f2);
        if (!hit2) continue;
        const p1 = segmentPenetrationLoss(ant.x, ant.y, ant.z, hit2.q1[0], hit2.q1[1], hit2.q1[2], boxes);
        const p2 = segmentPenetrationLoss(hit2.q1[0], hit2.q1[1], hit2.q1[2], hit2.q2[0], hit2.q2[1], hit2.q2[2], boxes);
        const p3 = segmentPenetrationLoss(hit2.q2[0], hit2.q2[1], hit2.q2[2], px, py, pz, boxes);
        const totalPen = p1.lossDb + p2.lossDb + p3.lossDb;
        if (totalPen > 24) continue;
        addPath(
          hit2.q1[0] - ant.x,
          hit2.q1[1] - ant.y,
          hit2.q1[2] - ant.z,
          hit2.L,
          f1.refDb + f2.refDb + totalPen,
          collectRays ? [[ant.x, ant.y, ant.z], hit2.q1, hit2.q2, [px, py, pz]] : undefined,
          p1.count + p2.count + p3.count,
          2,
          0
        );
      }
      break;
    }
  }

  void nBeams;
}

function buildAislePairs(boxes: BoxAABB[]): [PlaneFace, PlaneFace][] {
  const racks = boxes.filter((b) => b.isRack).sort((a, b) => a.x0 - b.x0);
  const pairs: [PlaneFace, PlaneFace][] = [];
  for (let i = 0; i < racks.length - 1; i++) {
    const rA = racks[i];
    const rB = racks[i + 1];
    if (rB.x0 - rA.x1 > 0.5 && rB.x0 - rA.x1 < 8.0) {
      const fRight: PlaneFace = {
        axis: 0,
        coord: rA.x1,
        normalSign: 1,
        lo1: rA.y0,
        hi1: rA.y1,
        lo2: rA.z0,
        hi2: rA.z1,
        refDb: rA.refDb,
      };
      const fLeft: PlaneFace = {
        axis: 0,
        coord: rB.x0,
        normalSign: -1,
        lo1: rB.y0,
        hi1: rB.y1,
        lo2: rB.z0,
        hi2: rB.z1,
        refDb: rB.refDb,
      };
      pairs.push([fRight, fLeft]);
    }
  }
  return pairs;
}

function runSimulation(req: SimRequest): SimResult {
  const t0 = performance.now();
  const { warehouse, objects, params } = req;
  const activeAnts = req.antennas.filter((a) => a.enabled);
  const step = params.gridStepM;
  const nx = Math.floor(warehouse.width / step);
  const ny = Math.floor(warehouse.depth / step);
  const N = nx * ny;

  const boxes = toAABBs(objects, params.rackPenetrationDb);
  const allPlanes = buildPlanes(boxes, warehouse.width, warehouse.depth, params.floorReflectionDb);
  const floorPlane = allPlanes[allPlanes.length - 1];
  const rackPlanes = allPlanes.slice(0, allPlanes.length - 1);
  const aislePairs = buildAislePairs(boxes);

  const inRack = new Uint8Array(N);
  const aisleMask = new Uint8Array(N);

  for (let iy = 0; iy < ny; iy++) {
    const py = (iy + 0.5) * step;
    for (let ix = 0; ix < nx; ix++) {
      const px = (ix + 0.5) * step;
      const idx = iy * nx + ix;
      let inside = 0;
      for (let b = 0; b < boxes.length; b++) {
        const bx = boxes[b];
        if (px >= bx.x0 && px <= bx.x1 && py >= bx.y0 && py <= bx.y1 && params.ueHeightM <= bx.z1) {
          inside = 1;
          break;
        }
      }
      inRack[idx] = inside;
      if (!inside && py > 5 && py < 33) {
        aisleMask[idx] = 1;
      }
    }
  }

  const noiseDbm = -174 + 10 * Math.log10(params.bandwidthMHz * 1e6) + params.noiseFigureDb;
  const noiseMw = Math.pow(10, noiseDbm / 10);

  const nNodes = activeAnts.length;
  const nodeIds = activeAnts.map((a) => a.id);
  const nodeBeamCounts = activeAnts.map((a) => (a.type === 'aislebeam' ? 8 : 1));
  const frames = activeAnts.map((a) =>
    a.type === 'aislebeam' ? makeFrame(a.azimuthDeg, a.downtiltDeg) : null
  );

  // Store per-node beam powers: nodePowers[j][b * N + idx]
  const nodePowers: Float32Array[] = activeAnts.map((a) =>
    new Float32Array((a.type === 'aislebeam' ? 8 : 1) * N)
  );
  const bestNodePow = activeAnts.map(() => new Float32Array(N));
  const bestNodeBeam = activeAnts.map(() => new Int16Array(N));

  const tmpPow = new Float64Array(8);

  for (let j = 0; j < nNodes; j++) {
    const ant = activeAnts[j];
    const fr = frames[j];
    const nB = nodeBeamCounts[j];
    const buf = nodePowers[j];
    const bPow = bestNodePow[j];
    const bIdx = bestNodeBeam[j];

    for (let iy = 0; iy < ny; iy++) {
      const py = (iy + 0.5) * step;
      for (let ix = 0; ix < nx; ix++) {
        const idx = iy * nx + ix;
        if (inRack[idx]) continue;
        const px = (ix + 0.5) * step;
        computePointPowers(
          ant,
          fr,
          px,
          py,
          params.ueHeightM,
          boxes,
          rackPlanes,
          floorPlane,
          aislePairs,
          params,
          tmpPow
        );

        let maxP = 0;
        let maxB = 0;
        for (let b = 0; b < nB; b++) {
          const p = tmpPow[b];
          buf[b * N + idx] = p;
          if (p > maxP) {
            maxP = p;
            maxB = b;
          }
        }
        bPow[idx] = maxP;
        bIdx[idx] = maxB;
      }
    }
  }

  const rsrp = new Float32Array(N);
  const sinr = new Float32Array(N);
  const throughput = new Float32Array(N);
  const srvNode = new Int16Array(N);
  const srvBeam = new Int16Array(N);
  srvNode.fill(-1);
  srvBeam.fill(-1);

  if (nNodes === 0) {
    return {
      nx,
      ny,
      step,
      width: warehouse.width,
      depth: warehouse.depth,
      inRack,
      aisleMask,
      rsrp,
      sinr,
      throughput,
      srvNode,
      srvBeam,
      nodeIds,
      nodeBeamCounts,
      kpi: {
        covSinr10Pct: 0,
        sinrP5Db: 0,
        sinrMedDb: 0,
        tputP5SingleMbps: 0,
        tputP5Agv30Mbps: 0,
        agv30PctGe5Mbps: 0,
        computeMs: Math.round(performance.now() - t0),
        modeLabel: 'Chưa bật anten',
      },
    };
  }

  // Determine serving node & beam at every grid point
  for (let idx = 0; idx < N; idx++) {
    if (inRack[idx]) continue;
    let bestS = -1;
    let bestJ = 0;
    for (let j = 0; j < nNodes; j++) {
      const p = bestNodePow[j][idx];
      if (p > bestS) {
        bestS = p;
        bestJ = j;
      }
    }
    srvNode[idx] = bestJ;
    srvBeam[idx] = bestNodeBeam[bestJ][idx];
    rsrp[idx] = 10 * Math.log10(Math.max(bestS, 1e-18));
  }

  // Interference calculation matching ref/sim/sim7.py (beam_cov & omni_sinr)
  const rng = mulberry32(42);
  const nodeInterfDraws: number[][] = [];
  for (let j = 0; j < nNodes; j++) {
    if (activeAnts[j].type === 'aislebeam') {
      const area: number[] = [];
      for (let idx = 0; idx < N; idx++) {
        if (aisleMask[idx] && srvNode[idx] === j) area.push(idx);
      }
      const draws: number[] = [];
      const nDraws = Math.min(40, area.length);
      for (let k = 0; k < nDraws; k++) {
        draws.push(area[Math.floor(rng() * area.length)]);
      }
      nodeInterfDraws.push(draws);
    } else {
      nodeInterfDraws.push([]);
    }
  }

  const aisleIndices: number[] = [];
  for (let idx = 0; idx < N; idx++) {
    if (inRack[idx]) continue;
    const jSrv = srvNode[idx];
    const S = bestNodePow[jSrv][idx];
    let I = 0;

    for (let j = 0; j < nNodes; j++) {
      if (j === jSrv) continue;
      if (activeAnts[j].type === 'ceiling') {
        I += bestNodePow[j][idx];
      } else {
        const draws = nodeInterfDraws[j];
        if (draws.length > 0) {
          let sumI = 0;
          const buf = nodePowers[j];
          const bMap = bestNodeBeam[j];
          for (let d = 0; d < draws.length; d++) {
            const bOther = bMap[draws[d]];
            sumI += buf[bOther * N + idx];
          }
          I += sumI / draws.length;
        }
      }
    }

    const sinrDb = 10 * Math.log10(Math.max(S, 1e-18) / (I + noiseMw));
    sinr[idx] = sinrDb;
    throughput[idx] = throughputMbps(sinrDb, params.bandwidthMHz);
    if (aisleMask[idx]) aisleIndices.push(idx);
  }

  // KPI trên diện tích lối đi
  const aisleSinr = new Float32Array(aisleIndices.length);
  const aisleTput = new Float32Array(aisleIndices.length);
  let cntGt10 = 0;
  for (let i = 0; i < aisleIndices.length; i++) {
    const s = sinr[aisleIndices[i]];
    aisleSinr[i] = s;
    aisleTput[i] = throughput[aisleIndices[i]];
    if (s > 10) cntGt10++;
  }
  aisleSinr.sort();
  aisleTput.sort();

  const covSinr10Pct = aisleIndices.length ? (cntGt10 / aisleIndices.length) * 100 : 0;
  const sinrP5Db = percentile(aisleSinr, 5);
  const sinrMedDb = percentile(aisleSinr, 50);
  const tputP5SingleMbps = percentile(aisleTput, 5);

  // Monte Carlo 30 AGV (60 vòng, chia tài nguyên theo số AGV cùng nút như sim6.py)
  const agvTputs: number[] = [];
  if (aisleIndices.length >= 30) {
    const mcRng = mulberry32(7);
    const nTrials = 60;
    const nAgv = 30;
    const nodeCounts = new Int32Array(nNodes);
    const agvPts = new Int32Array(nAgv);

    for (let tr = 0; tr < nTrials; tr++) {
      nodeCounts.fill(0);
      for (let a = 0; a < nAgv; a++) {
        const pt = aisleIndices[Math.floor(mcRng() * aisleIndices.length)];
        agvPts[a] = pt;
        nodeCounts[srvNode[pt]]++;
      }
      for (let a = 0; a < nAgv; a++) {
        const pt = agvPts[a];
        const jSrv = srvNode[pt];
        const share = Math.max(1, nodeCounts[jSrv]);
        agvTputs.push(throughput[pt] / share);
      }
    }
    agvTputs.sort((a, b) => a - b);
  }

  const tputP5Agv30Mbps = percentile(agvTputs, 5);
  const agv30PctGe5Mbps = agvTputs.length
    ? (agvTputs.filter((v) => v >= 5).length / agvTputs.length) * 100
    : 0;

  const hasAB = activeAnts.some((a) => a.type === 'aislebeam');
  const hasSC = activeAnts.some((a) => a.type === 'ceiling');
  const modeLabel =
    hasAB && hasSC
      ? `Hỗn hợp (${nNodes} nút)`
      : hasAB
        ? `${nNodes} AisleBeam (${params.taperMode === 'taperB' ? 'Taper B' : 'Đều v7'})`
        : `${nNodes} Cell trần`;

  return {
    nx,
    ny,
    step,
    width: warehouse.width,
    depth: warehouse.depth,
    inRack,
    aisleMask,
    rsrp,
    sinr,
    throughput,
    srvNode,
    srvBeam,
    nodeIds,
    nodeBeamCounts,
    kpi: {
      covSinr10Pct,
      sinrP5Db,
      sinrMedDb,
      tputP5SingleMbps,
      tputP5Agv30Mbps,
      agv30PctGe5Mbps,
      computeMs: Math.round(performance.now() - t0),
      modeLabel,
    },
  };
}

function runInspect(req: InspectRequest): PointInspectResult {
  const { x, y, warehouse, objects, params } = req;
  const z = params.ueHeightM;
  const activeAnts = req.antennas.filter((a) => a.enabled);
  const boxes = toAABBs(objects, params.rackPenetrationDb);
  const allPlanes = buildPlanes(boxes, warehouse.width, warehouse.depth, params.floorReflectionDb);
  const floorPlane = allPlanes[allPlanes.length - 1];
  const rackPlanes = allPlanes.slice(0, allPlanes.length - 1);
  const aislePairs = buildAislePairs(boxes);

  const noiseDbm = -174 + 10 * Math.log10(params.bandwidthMHz * 1e6) + params.noiseFigureDb;
  const noiseMw = Math.pow(10, noiseDbm / 10);

  let bestS = 0;
  let bestNodeId = '-';
  let bestBeamIdx = 0;
  let totalOther = 0;
  const allRays: RayPath[] = [];
  const tmpPow = new Float64Array(8);

  const nodeBest: number[] = [];

  for (let j = 0; j < activeAnts.length; j++) {
    const ant = activeAnts[j];
    const fr = ant.type === 'aislebeam' ? makeFrame(ant.azimuthDeg, ant.downtiltDeg) : null;
    const rays: RayPath[] = [];
    computePointPowers(ant, fr, x, y, z, boxes, rackPlanes, floorPlane, aislePairs, params, tmpPow, rays);

    const nB = ant.type === 'aislebeam' ? 8 : 1;
    let maxP = 0;
    let maxB = 0;
    for (let b = 0; b < nB; b++) {
      if (tmpPow[b] > maxP) {
        maxP = tmpPow[b];
        maxB = b;
      }
    }
    nodeBest.push(maxP);
    if (maxP > bestS) {
      bestS = maxP;
      bestNodeId = ant.id;
      bestBeamIdx = maxB;
    }
    rays.sort((a, b) => b.rxPowerDbm - a.rxPowerDbm);
    allRays.push(...rays.slice(0, 6));
  }

  for (const p of nodeBest) totalOther += p;
  const I = Math.max(0, totalOther - bestS) * 0.35; // approx beam-averaged interference
  const rsrpDbm = 10 * Math.log10(Math.max(bestS, 1e-18));
  const sinrDb = 10 * Math.log10(Math.max(bestS, 1e-18) / (I + noiseMw));
  const tput = throughputMbps(sinrDb, params.bandwidthMHz);

  allRays.sort((a, b) => b.rxPowerDbm - a.rxPowerDbm);

  return {
    x,
    y,
    z,
    rsrpDbm,
    sinrDb,
    throughputMbps: tput,
    servingNodeId: bestNodeId,
    servingBeamIdx: bestBeamIdx,
    servingBeamDeg: BUTLER_ANGLES_DEG[bestBeamIdx] ?? 0,
    rays: allRays.slice(0, 10),
  };
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  if (req.type === 'simulate') {
    const res = runSimulation(req);
    self.postMessage({ type: 'simulate_done', result: res }, [
      res.inRack.buffer,
      res.aisleMask.buffer,
      res.rsrp.buffer,
      res.sinr.buffer,
      res.throughput.buffer,
      res.srvNode.buffer,
      res.srvBeam.buffer,
    ]);
  } else if (req.type === 'inspect') {
    const res = runInspect(req);
    self.postMessage({ type: 'inspect_done', result: res });
  }
};
