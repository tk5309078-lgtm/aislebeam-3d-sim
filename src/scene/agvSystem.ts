import * as THREE from 'three';
import { physToThree } from '../config';
import { BUTLER_ANGLES_DEG } from '../rf/pattern';
import type { AntennaNode, SimResult } from '../types';
import type { AntennaVisualManager } from './antennaVisuals';

interface AgvAgent {
  id: number;
  aisleIdx: number;
  x: number;
  y: number;
  dirY: 1 | -1; // +1 chạy về y=36.5, -1 chạy về y=2.5
  state: 'aisle' | 'corridor';
  targetX: number;
  targetAisle: number;
  speed: number;
  mesh: THREE.Group;
  ledMat: THREE.MeshBasicMaterial;
  sinrDb: number;
  tputMbps: number;
  srvNodeIdx: number;
  srvBeamIdx: number;
}

export interface AgvLiveStats {
  activeLinks: number;
  pctGe5Mbps: number;
  avgSinrDb: number;
  slotIndex: number;
  scheduledText: string;
}

const AISLE_CENTERS = Array.from({ length: 11 }, (_, i) => 4.0 + i * 4.5 + 1.2 + 1.65);

export class AgvSystem {
  public readonly root = new THREE.Group();
  private readonly linkGroup = new THREE.Group();
  private readonly agvs: AgvAgent[] = [];
  private visible = true;
  private slotTimer = 0;
  private slotIndex = 0;
  private rrCursor = new Map<string, number>();

  constructor(scene: THREE.Scene, count = 30) {
    this.root.name = 'AgvSystem';
    this.linkGroup.name = 'AgvLinks';
    this.root.add(this.linkGroup);

    const chassisMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.6 });
    const topMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.2 });
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.8 });

    for (let i = 0; i < count; i++) {
      const aisleIdx = i % AISLE_CENTERS.length;
      const x = AISLE_CENTERS[aisleIdx];
      const y = 6.0 + ((i * 7.3) % 26.0);
      const dirY: 1 | -1 = i % 2 === 0 ? 1 : -1;

      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.32, 1.35), chassisMat);
      base.position.y = 0.18;
      base.castShadow = true;
      g.add(base);

      const deck = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.14, 1.15), topMat);
      deck.position.y = 0.41;
      g.add(deck);

      // Cột anten 5G cao 0.5 m
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.25, 8), mastMat);
      mast.position.y = 0.55;
      g.add(mast);

      const ledMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), ledMat);
      led.position.y = 0.72;
      g.add(led);

      const [tx, ty, tz] = physToThree(x, y, 0);
      g.position.set(tx, ty, tz);
      this.root.add(g);

      this.agvs.push({
        id: i + 1,
        aisleIdx,
        x,
        y,
        dirY,
        state: 'aisle',
        targetX: x,
        targetAisle: aisleIdx,
        speed: 1.7 + (i % 5) * 0.15, // ~2 m/s
        mesh: g,
        ledMat,
        sinrDb: 15,
        tputMbps: 10,
        srvNodeIdx: 0,
        srvBeamIdx: 0,
      });
    }

    scene.add(this.root);
  }

  public setVisible(v: boolean): void {
    this.visible = v;
    this.root.visible = v;
  }

  public update(
    dtSec: number,
    speedScale: number,
    paused: boolean,
    antennas: AntennaNode[],
    simResult: SimResult | null,
    antennaVisuals: AntennaVisualManager
  ): AgvLiveStats {
    if (!this.visible) {
      return { activeLinks: 0, pctGe5Mbps: 0, avgSinrDb: 0, slotIndex: this.slotIndex, scheduledText: '-' };
    }

    const effDt = paused ? 0 : dtSec * speedScale;

    // 1. Di chuyển 30 AGV dọc lối đi & rẽ ở hành lang đầu/cuối
    for (const agv of this.agvs) {
      if (effDt > 0) {
        const step = agv.speed * effDt;
        if (agv.state === 'aisle') {
          agv.y += agv.dirY * step;
          if (agv.y >= 36.2 || agv.y <= 2.6) {
            agv.y = agv.y >= 36.2 ? 36.2 : 2.6;
            agv.state = 'corridor';
            // Chọn lối đi ngẫu nhiên gần đó
            const delta = Math.floor(Math.random() * 5) - 2;
            const nextAisle = Math.max(0, Math.min(AISLE_CENTERS.length - 1, agv.aisleIdx + (delta === 0 ? 1 : delta)));
            agv.targetAisle = nextAisle;
            agv.targetX = AISLE_CENTERS[nextAisle];
          }
          agv.mesh.rotation.y = agv.dirY > 0 ? 0 : Math.PI;
        } else {
          const dx = agv.targetX - agv.x;
          if (Math.abs(dx) <= step) {
            agv.x = agv.targetX;
            agv.aisleIdx = agv.targetAisle;
            agv.dirY = agv.y > 20 ? -1 : 1;
            agv.state = 'aisle';
          } else {
            agv.x += Math.sign(dx) * step;
            agv.mesh.rotation.y = dx > 0 ? Math.PI / 2 : -Math.PI / 2;
          }
        }
        const [tx, ty, tz] = physToThree(agv.x, agv.y, 0);
        agv.mesh.position.set(tx, ty, tz);
      }

      // Tra cứu SINR / throughput / nút phục vụ / beam SSB mạnh nhất từ kết quả mô phỏng
      if (simResult) {
        const ix = Math.max(0, Math.min(simResult.nx - 1, Math.floor(agv.x / simResult.step)));
        const iy = Math.max(0, Math.min(simResult.ny - 1, Math.floor(agv.y / simResult.step)));
        const idx = iy * simResult.nx + ix;
        agv.sinrDb = simResult.sinr[idx];
        agv.srvNodeIdx = simResult.srvNode[idx];
        agv.srvBeamIdx = simResult.srvBeam[idx];
        agv.tputMbps = simResult.throughput[idx];
      }
    }

    // 2. Chia băng thông theo số AGV trên mỗi nút và tô màu đèn trạng thái AGV
    const enabledAnts = antennas.filter((a) => a.enabled);
    const nodeLoad = new Int32Array(Math.max(1, enabledAnts.length));
    for (const agv of this.agvs) {
      if (agv.srvNodeIdx >= 0 && agv.srvNodeIdx < nodeLoad.length) {
        nodeLoad[agv.srvNodeIdx]++;
      }
    }

    let ge5 = 0;
    let sumSinr = 0;
    for (const agv of this.agvs) {
      const share = agv.srvNodeIdx >= 0 ? Math.max(1, nodeLoad[agv.srvNodeIdx]) : 10;
      const perAgvMbps = agv.tputMbps / share;
      if (perAgvMbps >= 5) ge5++;
      sumSinr += agv.sinrDb;

      if (agv.sinrDb >= 10) agv.ledMat.color.setHex(0x22c55e); // xanh: tốt
      else if (agv.sinrDb >= 3) agv.ledMat.color.setHex(0xfacc15); // vàng: trung bình
      else agv.ledMat.color.setHex(0xef4444); // đỏ: yếu
    }

    // 3. Lập lịch theo slot (NCR Rel-18): mỗi slot mỗi nút chọn 1 AGV và bật đúng beam SSB mạnh nhất
    this.slotTimer += effDt;
    const slotPeriodSec = 0.45; // dễ quan sát ở 1x; ở 0.15x sẽ cực rõ từng bước đổi beam
    const stepSlot = this.slotTimer >= slotPeriodSec;
    if (stepSlot) {
      this.slotTimer = 0;
      this.slotIndex++;
    }

    // Vẽ tia nối anten ↔ AGV đang được lập lịch trong slot hiện tại
    while (this.linkGroup.children.length) {
      this.linkGroup.remove(this.linkGroup.children[0]);
    }

    const schedLabels: string[] = [];
    let activeLinks = 0;

    for (let j = 0; j < enabledAnts.length; j++) {
      const ant = enabledAnts[j];
      const served = this.agvs.filter((a) => a.srvNodeIdx === j);
      if (!served.length) continue;

      let cursor = this.rrCursor.get(ant.id) ?? 0;
      if (stepSlot) cursor = (cursor + 1) % served.length;
      else cursor = cursor % served.length;
      this.rrCursor.set(ant.id, cursor);

      const target = served[cursor];
      if (ant.type === 'aislebeam' && ant.activeBeam === -1) {
        antennaVisuals.highlightActiveBeam(ant.id, target.srvBeamIdx);
      }

      const [ax, ay, az] = physToThree(ant.x, ant.y, ant.z);
      const [ux, uy, uz] = physToThree(target.x, target.y, 0.72);
      const color = target.sinrDb >= 10 ? 0x22c55e : target.sinrDb >= 3 ? 0xfacc15 : 0xef4444;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(ax, ay, az),
          new THREE.Vector3(ux, uy, uz),
        ]),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.92 })
      );
      this.linkGroup.add(line);
      activeLinks++;

      if (ant.type === 'aislebeam') {
        const deg = (BUTLER_ANGLES_DEG[target.srvBeamIdx] ?? 0).toFixed(1);
        schedLabels.push(`${ant.id}→AGV#${target.id} (B${target.srvBeamIdx + 1}:${deg}°)`);
      } else {
        schedLabels.push(`${ant.id}→AGV#${target.id}`);
      }
    }

    return {
      activeLinks,
      pctGe5Mbps: (ge5 / this.agvs.length) * 100,
      avgSinrDb: sumSinr / this.agvs.length,
      slotIndex: this.slotIndex,
      scheduledText: schedLabels.join(' · ') || '-',
    };
  }
}
