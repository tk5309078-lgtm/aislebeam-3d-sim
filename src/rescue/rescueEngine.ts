import { ARRAY_SPEC, N_BEAMS } from '../config';
import { throughputMbps } from '../rf/pattern';
import type { RescuePolicyMode, SimResult } from '../types';

export type RobotRescueState = 'normal' | 'lost' | 'queued' | 'rescued';

export interface RescueConfig {
  policy: RescuePolicyMode;
  /** Trễ từ lúc mất sóng tới lúc sinh cảnh báo (s) — mặc định 1.0 s (Mức 1), FINAL dùng 5.0 s */
  alertDelayS: number;
  /** Độ cũ tối đa của vị trí (x, y) từ tracker giả định (s) */
  maxPosAgeS: number;
  /** Giả lập mất tracker > 5 s -> nhả toàn bộ beam về nghỉ */
  trackerLost: boolean;
}

export interface RescueGridData {
  nx: number;
  ny: number;
  step: number;
  node: number[];
  beam: number[];
}

export interface RobotRescueSnapshot {
  id: number;
  state: RobotRescueState;
  sinrBaseDb: number;
  sinrEffDb: number;
  tputMbps: number;
  nodeIdx: number; // -1 nếu không có beam cứu
  beamIdx: number;
  attDb: number;
}

export interface RescueNodeStatus {
  nodeIdx: number;
  activeSlots: { pol: number; beamIdx: number; butlerPort: string; robotCount: number; attDb: number }[];
}

export interface RescueStepStats {
  simTimeS: number;
  robots: RobotRescueSnapshot[];
  nodes: RescueNodeStatus[];
  fifoCount: number;
  counts: { normal: number; lost: number; queued: number; rescued: number };
  /** % thời gian SINR < 3 dB của robot nằm trong vùng mất sóng nền sau cứu */
  lostTimePct: number;
  p5TputMbps: number;
  pctUnder4Mbps: number;
  /** Các beam đang bật theo từng node (dùng để bật/tắt 3D beam lobes) */
  nodeActiveBeams: number[][];
}

interface BeamSlot {
  active: boolean;
  beamIdx: number;
  attDb: number;
  robotIds: number[];
}

interface RobotTracker {
  id: number;
  state: RobotRescueState;
  lostSinceS: number | null;
  alertSent: boolean;
  aboveRelSinceS: number | null;
  rescueStartS: number;
  lastSteerS: number;
  triedBeam2: boolean;
  nodeIdx: number;
  polIdx: number;
  beamIdx: number;
  history: { t: number; x: number; y: number }[];
}

const K_BEAMS_PER_NODE = 2; // dual-pol
const MAX_ROBOTS_PER_BEAM = 4;
const NUM_NODES = 3;
const SINR_LOST_DB = 3.0;
const SINR_RELEASE_DB = 6.0;
const RELEASE_HOLD_S = 1.0;
const RESCUE_TIMEOUT_S = 60.0;
const MIN_ETA_EXIT_S = 3.0;
const MAX_STALE_POS_S = 3.0;
const FINAL_ATT_SET = [0, 2, 4, 6, 8, 10, 13, 16, 20];
const NOISE_MW = Math.pow(10, (-174 + 10 * Math.log10(100e6) + 9) / 10);

export class RescueEngine {
  private grid: RescueGridData | null = null;
  private config: RescueConfig = {
    policy: 'base',
    alertDelayS: 1.0,
    maxPosAgeS: 1.0,
    trackerLost: false,
  };
  private simTimeS = 0;
  private slots: BeamSlot[][] = [];
  private robots = new Map<number, RobotTracker>();
  private fifo: { id: number; x: number; y: number; enqueuedS: number }[] = [];

  // Thống kê tích luỹ phục vụ KPI cứu sóng thời gian thực
  private zoneSamples = 0;
  private zoneStillLost = 0;
  private tputSamples: number[] = [];

  constructor() {
    this.reset();
    void this.loadGrid();
  }

  public async loadGrid(): Promise<void> {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}data/rescue.json`);
      if (!res.ok) return;
      const d = await res.json();
      if (d?.grid?.node && d?.grid?.beam) {
        this.grid = {
          nx: d.grid.nx,
          ny: d.grid.ny,
          step: d.grid.step,
          node: d.grid.node,
          beam: d.grid.beam,
        };
      }
    } catch {
      // Fallback: tra trực tiếp từ SimResult nếu chưa tải được rescue.json
    }
  }

  public setConfig(partial: Partial<RescueConfig>): void {
    this.config = { ...this.config, ...partial };
    if (partial.trackerLost === true) {
      this.releaseAllToIdle();
    }
  }

  public getConfig(): RescueConfig {
    return { ...this.config };
  }

  public reset(): void {
    this.simTimeS = 0;
    this.slots = Array.from({ length: NUM_NODES }, () =>
      Array.from({ length: K_BEAMS_PER_NODE }, () => ({
        active: false,
        beamIdx: -1,
        attDb: 0,
        robotIds: [],
      }))
    );
    this.robots.clear();
    this.fifo = [];
    this.zoneSamples = 0;
    this.zoneStillLost = 0;
    this.tputSamples = [];
  }

  private getRobot(id: number): RobotTracker {
    let r = this.robots.get(id);
    if (!r) {
      r = {
        id,
        state: 'normal',
        lostSinceS: null,
        alertSent: false,
        aboveRelSinceS: null,
        rescueStartS: 0,
        lastSteerS: 0,
        triedBeam2: false,
        nodeIdx: -1,
        polIdx: -1,
        beamIdx: -1,
        history: [],
      };
      this.robots.set(id, r);
    }
    return r;
  }

  private sampleGridIdx(sim: SimResult, x: number, y: number): number {
    const ix = Math.max(0, Math.min(sim.nx - 1, Math.floor(x / sim.step)));
    const iy = Math.max(0, Math.min(sim.ny - 1, Math.floor(y / sim.step)));
    return iy * sim.nx + ix;
  }

  private lookupTable(sim: SimResult, x: number, y: number): { node: number; beam: number } | null {
    if (this.grid) {
      const ix = Math.floor(x / this.grid.step);
      const iy = Math.floor(y / this.grid.step);
      if (ix >= 0 && ix < this.grid.nx && iy >= 0 && iy < this.grid.ny) {
        const gIdx = iy * this.grid.nx + ix;
        const n = this.grid.node[gIdx];
        const b = this.grid.beam[gIdx];
        if (n !== null && b !== null && n >= 0 && b >= 0 && n < NUM_NODES && b < N_BEAMS) {
          return { node: n, beam: b };
        }
        return null;
      }
    }
    const idx = this.sampleGridIdx(sim, x, y);
    if (sim.inRack[idx]) return null;
    const n = sim.srvNode[idx];
    const b = sim.srvBeam[idx];
    if (n >= 0 && n < NUM_NODES && b >= 0 && b < N_BEAMS) return { node: n, beam: b };
    return null;
  }

  private releaseAllToIdle(): void {
    for (let n = 0; n < NUM_NODES; n++) {
      for (let p = 0; p < K_BEAMS_PER_NODE; p++) {
        this.slots[n][p].active = false;
        this.slots[n][p].beamIdx = -1;
        this.slots[n][p].attDb = 0;
        this.slots[n][p].robotIds = [];
      }
    }
    this.fifo = [];
    for (const r of this.robots.values()) {
      if (r.state === 'rescued' || r.state === 'queued') {
        r.state = 'lost';
        r.alertSent = false;
        r.nodeIdx = -1;
        r.polIdx = -1;
        r.beamIdx = -1;
        r.triedBeam2 = false;
      }
    }
  }

  private releaseRobot(r: RobotTracker): void {
    this.fifo = this.fifo.filter((item) => item.id !== r.id);
    if (r.nodeIdx >= 0 && r.polIdx >= 0) {
      const sl = this.slots[r.nodeIdx][r.polIdx];
      sl.robotIds = sl.robotIds.filter((id) => id !== r.id);
      if (sl.robotIds.length === 0) {
        sl.active = false;
        sl.beamIdx = -1;
        sl.attDb = 0;
      }
    }
    r.nodeIdx = -1;
    r.polIdx = -1;
    r.beamIdx = -1;
    r.triedBeam2 = false;
    r.aboveRelSinceS = null;
    r.alertSent = false;
    r.lostSinceS = null;
    r.state = 'normal';
  }

  /** Đánh giá chính sách FINAL (Mức 2) giống tools/rescue-spec/dyn_mcu_policy.py */
  private pickAttFinal(
    sim: SimResult,
    robotIdx: number,
    node: number,
    beam: number,
    otherRobotIdxs: number[]
  ): number | null {
    if (!sim.ceilPowers || !sim.beamPowers) return 0;
    const N = sim.nx * sim.ny;
    const pCellJ = sim.ceilPowers[node * N + robotIdx];
    let sumCell = 0;
    for (let c = 0; c < NUM_NODES; c++) sumCell += sim.ceilPowers[c * N + robotIdx];
    const iOtherCells = sumCell - pCellJ;
    const pBeamFull = sim.beamPowers[(node * N_BEAMS + beam) * N + robotIdx];

    const tpBase = throughputMbps(sim.sinrBase?.[robotIdx] ?? 0, 100) / 10;
    let bestScore = 0;
    let bestAtt: number | null = null;

    for (const att of FINAL_ATT_SET) {
      const scale = Math.pow(10, -att / 10);
      const sTarget = 10 * Math.log10(Math.max(pCellJ + pBeamFull * scale, 1e-18) / (iOtherCells + NOISE_MW));
      if (sTarget < 2.0) continue; // tgt_db = 2.0 dB
      const tpNew = throughputMbps(sTarget, 100) / 10;
      const gained = tpNew >= 4.0 && tpBase < 4.0 ? 12 : Math.max(0, tpNew - tpBase) * 2;

      let penalty = att * 0.05; // att_w
      for (const oIdx of otherRobotIdxs) {
        let sumO = 0;
        let maxO = 0;
        let bestOC = 0;
        for (let c = 0; c < NUM_NODES; c++) {
          const pc = sim.ceilPowers[c * N + oIdx];
          sumO += pc;
          if (pc > maxO) {
            maxO = pc;
            bestOC = c;
          }
        }
        if (bestOC === node) continue;
        const pInterf = sim.beamPowers[(node * N_BEAMS + beam) * N + oIdx] * scale;
        const sO0 = 10 * Math.log10(Math.max(maxO, 1e-18) / (sumO - maxO + NOISE_MW));
        const sO1 = 10 * Math.log10(Math.max(maxO, 1e-18) / (sumO - maxO + pInterf + NOISE_MW));
        const tp0 = throughputMbps(sO0, 100) / 10;
        const tp1 = throughputMbps(sO1, 100) / 10;
        // harm_w = 10 if drops below 4 + 1 Mbps, soft_w = 30/Mbps below 8 Mbps
        if (tp0 >= 5.0 && tp1 < 5.0) penalty += 10;
        if (tp1 < 8.0 && tp1 < tp0) penalty += (Math.min(tp0, 8.0) - tp1) * 3.0;
      }

      const score = gained - penalty;
      if (score > bestScore) {
        bestScore = score;
        bestAtt = att;
      }
    }
    return bestAtt;
  }

  private tryAssignBeam(
    r: RobotTracker,
    prefNode: number,
    prefBeam: number,
    sim: SimResult,
    allPositions: { id: number; idx: number }[]
  ): boolean {
    // 1. Gộp vào beam đang bật trên nút chính (≤ 4 robot/beam)
    for (let p = 0; p < K_BEAMS_PER_NODE; p++) {
      const sl = this.slots[prefNode][p];
      if (sl.active && sl.beamIdx === prefBeam && sl.robotIds.length < MAX_ROBOTS_PER_BEAM) {
        sl.robotIds.push(r.id);
        r.nodeIdx = prefNode;
        r.polIdx = p;
        r.beamIdx = prefBeam;
        r.state = 'rescued';
        r.rescueStartS = this.simTimeS;
        r.lastSteerS = this.simTimeS;
        r.triedBeam2 = false;
        return true;
      }
    }

    // 2. Trên nút chính và dự phòng: gộp vào beam trùng trước khi mở khe rảnh mới
    const order = [prefNode, (prefNode + 1) % NUM_NODES, (prefNode + 2) % NUM_NODES];
    const myPos = allPositions.find((p) => p.id === r.id);
    const otherIdxs = allPositions.filter((p) => p.id !== r.id).map((p) => p.idx);

    for (const nd of order) {
      for (let p = 0; p < K_BEAMS_PER_NODE; p++) {
        const sl = this.slots[nd][p];
        if (sl.active && sl.beamIdx === prefBeam && sl.robotIds.length < MAX_ROBOTS_PER_BEAM) {
          sl.robotIds.push(r.id);
          r.nodeIdx = nd;
          r.polIdx = p;
          r.beamIdx = prefBeam;
          r.state = 'rescued';
          r.rescueStartS = this.simTimeS;
          r.lastSteerS = this.simTimeS;
          r.triedBeam2 = false;
          return true;
        }
      }
      for (let p = 0; p < K_BEAMS_PER_NODE; p++) {
        const sl = this.slots[nd][p];
        if (!sl.active) {
          let attDb = 0;
          if (this.config.policy === 'final' && myPos) {
            const picked = this.pickAttFinal(sim, myPos.idx, nd, prefBeam, otherIdxs);
            if (picked === null) return false; // lợi ròng <= 0 -> không bật
            attDb = picked;
          }
          sl.active = true;
          sl.beamIdx = prefBeam;
          sl.attDb = attDb;
          sl.robotIds = [r.id];
          r.nodeIdx = nd;
          r.polIdx = p;
          r.beamIdx = prefBeam;
          r.state = 'rescued';
          r.rescueStartS = this.simTimeS;
          r.lastSteerS = this.simTimeS;
          r.triedBeam2 = false;
          return true;
        }
      }
    }
    return false;
  }

  public step(
    dtSec: number,
    vehicles: { id: number; x: number; y: number; speed: number }[],
    sim: SimResult | null
  ): RescueStepStats {
    this.simTimeS += dtSec;
    const tNow = this.simTimeS;

    if (!sim || !sim.ceilPowers || !sim.beamPowers || !sim.sinrBase) {
      return {
        simTimeS: tNow,
        robots: vehicles.map((v) => ({
          id: v.id,
          state: 'normal',
          sinrBaseDb: 15,
          sinrEffDb: 15,
          tputMbps: 15,
          nodeIdx: -1,
          beamIdx: -1,
          attDb: 0,
        })),
        nodes: Array.from({ length: NUM_NODES }, (_, i) => ({ nodeIdx: i, activeSlots: [] })),
        fifoCount: 0,
        counts: { normal: vehicles.length, lost: 0, queued: 0, rescued: 0 },
        lostTimePct: 0,
        p5TputMbps: 0,
        pctUnder4Mbps: 0,
        nodeActiveBeams: [[], [], []],
      };
    }

    const N = sim.nx * sim.ny;
    const positions = vehicles.map((v) => ({ id: v.id, idx: this.sampleGridIdx(sim, v.x, v.y) }));
    const effAlertDelay = this.config.policy === 'final' ? Math.max(this.config.alertDelayS, 5.0) : this.config.alertDelayS;

    // 1. Ghi lịch sử vị trí (để tạo vị trí cũ 0..maxPosAgeS) & phát hiện mất sóng / hồi phục
    for (const v of vehicles) {
      const r = this.getRobot(v.id);
      if (r.history.length === 0 || tNow - r.history[r.history.length - 1].t >= 0.2) {
        r.history.push({ t: tNow, x: v.x, y: v.y });
        if (r.history.length > 30) r.history.shift();
      }

      const idx = this.sampleGridIdx(sim, v.x, v.y);
      const sBase = sim.sinrBase[idx];

      // Nếu mất tracker > 5 s: không nhận cảnh báo mới, giữ đã nhả hết
      if (this.config.trackerLost) {
        if (sBase < SINR_LOST_DB) r.state = 'lost';
        else r.state = 'normal';
        continue;
      }

      // Đang được cứu: kiểm tra điều kiện nhả (>= 6 dB giữ 1 s, hoặc timeout 60 s)
      if (r.state === 'rescued') {
        if (tNow - r.rescueStartS >= RESCUE_TIMEOUT_S) {
          this.releaseRobot(r);
          continue;
        }
        if (sBase >= SINR_RELEASE_DB) {
          if (r.aboveRelSinceS === null) r.aboveRelSinceS = tNow;
          else if (tNow - r.aboveRelSinceS >= RELEASE_HOLD_S) {
            this.releaseRobot(r);
            continue;
          }
        } else {
          r.aboveRelSinceS = null;
        }

        // Lái lại beam mỗi 1 Hz theo vị trí mới của robot
        if (tNow - r.lastSteerS >= 1.0 && r.nodeIdx >= 0 && r.polIdx >= 0) {
          r.lastSteerS = tNow;
          const sl = this.slots[r.nodeIdx][r.polIdx];
          if (sl.robotIds.length === 1) {
            const lut = this.lookupTable(sim, v.x, v.y);
            if (lut && lut.node === r.nodeIdx && lut.beam !== sl.beamIdx) {
              const otherPol = 1 - r.polIdx;
              const other = this.slots[r.nodeIdx][otherPol];
              if (other && other.active && other.beamIdx === lut.beam && other.robotIds.length < MAX_ROBOTS_PER_BEAM) {
                other.robotIds.push(r.id);
                sl.active = false;
                sl.beamIdx = -1;
                sl.attDb = 0;
                sl.robotIds = [];
                r.polIdx = otherPol;
                r.beamIdx = lut.beam;
              } else {
                sl.beamIdx = lut.beam;
                r.beamIdx = lut.beam;
              }
            }
          }
        }
        continue;
      }

      // Đang xếp hàng FIFO hoặc bình thường / mất sóng
      if (sBase < SINR_LOST_DB) {
        if (r.lostSinceS === null) r.lostSinceS = tNow;
        if (r.state === 'normal') r.state = 'lost';

        if (!r.alertSent && tNow - r.lostSinceS >= effAlertDelay) {
          r.alertSent = true;
          // Ước lượng thời gian ra vùng mất sóng (nếu ở hành lang ngang y<5 hoặc y>33 thì ~2 s < 3 s -> bỏ qua)
          const etaExitS = v.y < 5.5 || v.y > 32.5 ? 2.0 : 25.0;
          const posAgeS = Math.random() * this.config.maxPosAgeS;
          if (etaExitS < MIN_ETA_EXIT_S || posAgeS > MAX_STALE_POS_S) {
            continue;
          }
          const targetT = tNow - posAgeS;
          let sample = r.history[0] ?? { t: tNow, x: v.x, y: v.y };
          for (let i = r.history.length - 1; i >= 0; i--) {
            if (r.history[i].t <= targetT) {
              sample = r.history[i];
              break;
            }
          }
          const lut = this.lookupTable(sim, sample.x, sample.y);
          if (!lut) continue;
          const ok = this.tryAssignBeam(r, lut.node, lut.beam, sim, positions);
          if (!ok && this.config.policy === 'base') {
            r.state = 'queued';
            this.fifo.push({ id: r.id, x: sample.x, y: sample.y, enqueuedS: tNow });
          }
        }
      } else if (sBase >= 5.0) {
        // Hết mất sóng (>= 5 dB)
        if (r.state === 'queued' || r.state === 'lost') {
          this.releaseRobot(r);
        }
      }
    }

    // 2. Rút hàng đợi FIFO nếu còn khe beam rảnh
    if (!this.config.trackerLost && this.fifo.length > 0) {
      let guard = this.fifo.length;
      while (guard-- > 0 && this.fifo.length > 0) {
        const item = this.fifo.shift()!;
        const r = this.getRobot(item.id);
        if (r.state !== 'queued') continue;
        const lut = this.lookupTable(sim, item.x, item.y);
        if (!lut) {
          r.state = 'lost';
          continue;
        }
        if (!this.tryAssignBeam(r, lut.node, lut.beam, sim, positions)) {
          this.fifo.push(item);
          break;
        }
      }
    }

    // 3. Tính SINR thực tế sau cứu (gồm cả nhiễu liên cell và nhiễu beam của robot khác)
    const snapshots: RobotRescueSnapshot[] = [];
    const counts = { normal: 0, lost: 0, queued: 0, rescued: 0 };

    for (let vi = 0; vi < vehicles.length; vi++) {
      const v = vehicles[vi];
      const r = this.getRobot(v.id);
      const idx = positions[vi].idx;
      const sBase = sim.sinrBase[idx];

      // Cell nền tốt nhất
      let bestC = 0;
      let maxC = 0;
      let sumC = 0;
      for (let c = 0; c < NUM_NODES; c++) {
        const p = sim.ceilPowers[c * N + idx];
        sumC += p;
        if (p > maxC) {
          maxC = p;
          bestC = c;
        }
      }

      let sig = maxC;
      let interf = sumC - maxC;
      let myNode = -1;
      let myBeam = -1;
      let myAtt = 0;

      if (r.state === 'rescued' && r.nodeIdx >= 0 && r.polIdx >= 0) {
        myNode = r.nodeIdx;
        myBeam = r.beamIdx;
        myAtt = this.slots[myNode][r.polIdx].attDb;
        const pCellMy = sim.ceilPowers[myNode * N + idx];
        const pBeamMy = sim.beamPowers[(myNode * N_BEAMS + myBeam) * N + idx] * Math.pow(10, -myAtt / 10);
        sig = pCellMy + pBeamMy;
        interf = sumC - pCellMy;
        void bestC;
      }

      // Cộng nhiễu từ các beam đang bật của nút khác
      for (let n = 0; n < NUM_NODES; n++) {
        if (n === (myNode >= 0 ? myNode : bestC)) continue;
        for (let p = 0; p < K_BEAMS_PER_NODE; p++) {
          const sl = this.slots[n][p];
          if (sl.active && sl.beamIdx >= 0) {
            interf += sim.beamPowers[(n * N_BEAMS + sl.beamIdx) * N + idx] * Math.pow(10, -sl.attDb / 10);
          }
        }
      }

      const sinrEffDb = 10 * Math.log10(Math.max(sig, 1e-18) / (interf + NOISE_MW));

      // Bước (6) lưu đồ T-016: nếu đang cứu mà SINR < 3 dB -> thử beam hạng 2
      if (r.state === 'rescued' && sinrEffDb < SINR_LOST_DB && !r.triedBeam2 && r.nodeIdx >= 0 && r.polIdx >= 0) {
        const sl = this.slots[r.nodeIdx][r.polIdx];
        if (sl.robotIds.length === 1) {
          const bm2 = r.beamIdx + 1 < N_BEAMS ? r.beamIdx + 1 : r.beamIdx - 1;
          sl.beamIdx = bm2;
          r.beamIdx = bm2;
          r.triedBeam2 = true;
        } else {
          r.triedBeam2 = true;
        }
      }

      const tput = throughputMbps(sinrEffDb, 100) / 10; // chia 10 robot/cell như Python
      if (sBase < SINR_LOST_DB && v.y >= 5 && v.y <= 33) {
        this.zoneSamples++;
        if (sinrEffDb < SINR_LOST_DB) this.zoneStillLost++;
      }
      this.tputSamples.push(tput);
      if (this.tputSamples.length > 3600) this.tputSamples.shift();

      counts[r.state]++;
      snapshots.push({
        id: v.id,
        state: r.state,
        sinrBaseDb: sBase,
        sinrEffDb,
        tputMbps: tput,
        nodeIdx: myNode,
        beamIdx: myBeam,
        attDb: myAtt,
      });
    }

    const sortedTp = [...this.tputSamples].sort((a, b) => a - b);
    const p5TputMbps = sortedTp.length ? sortedTp[Math.floor(0.05 * (sortedTp.length - 1))] : 0;
    const pctUnder4Mbps = sortedTp.length
      ? (sortedTp.filter((v) => v < 4.0).length / sortedTp.length) * 100
      : 0;

    const nodes: RescueNodeStatus[] = this.slots.map((pols, nodeIdx) => ({
      nodeIdx,
      activeSlots: pols
        .map((sl, pol) => ({ sl, pol }))
        .filter(({ sl }) => sl.active && sl.beamIdx >= 0)
        .map(({ sl, pol }) => ({
          pol,
          beamIdx: sl.beamIdx,
          butlerPort: ARRAY_SPEC.butlerPorts[sl.beamIdx],
          robotCount: sl.robotIds.length,
          attDb: sl.attDb,
        })),
    }));

    const nodeActiveBeams = nodes.map((n) => n.activeSlots.map((s) => s.beamIdx));

    return {
      simTimeS: tNow,
      robots: snapshots,
      nodes,
      fifoCount: this.fifo.length,
      counts,
      lostTimePct: this.zoneSamples ? (this.zoneStillLost / this.zoneSamples) * 100 : 0,
      p5TputMbps,
      pctUnder4Mbps,
      nodeActiveBeams,
    };
  }
}
