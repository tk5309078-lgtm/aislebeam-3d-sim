import * as THREE from 'three';
import { physToThree } from '../config';
import { BUTLER_ANGLES_DEG } from '../rf/pattern';
import type { AntennaNode, ScenarioId, SimResult } from '../types';
import type { AntennaVisualManager } from './antennaVisuals';

interface VehicleAgent {
  id: number;
  laneIdx: number;
  x: number;
  y: number;
  dir: 1 | -1;
  state: 'main' | 'turn';
  targetCoord: number;
  targetLane: number;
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

const WAREHOUSE_AISLES = Array.from({ length: 11 }, (_, i) => 4.0 + i * 4.5 + 1.2 + 1.65);
const FACTORY_LANES_Y = [4.0, 24.0, 44.0]; // lối đi chính phân xưởng theo X
const PORT_LANES_Y = [22.0, 65.5, 106.5, 152.0]; // lối xe container 25 m theo X

export class AgvSystem {
  public readonly root = new THREE.Group();
  private readonly linkGroup = new THREE.Group();
  private readonly vehicles: VehicleAgent[] = [];
  private visible = true;
  private slotTimer = 0;
  private slotIndex = 0;
  private rrCursor = new Map<string, number>();
  private scenario: ScenarioId = 'warehouse';
  private ueHeight = 0.5;

  constructor(scene: THREE.Scene) {
    this.root.name = 'AgvSystem';
    this.linkGroup.name = 'AgvLinks';
    this.root.add(this.linkGroup);
    scene.add(this.root);
    this.configure('warehouse', 30, 0.5);
  }

  public configure(scenario: ScenarioId, count: number, ueHeight: number): void {
    this.scenario = scenario;
    this.ueHeight = ueHeight;
    this.slotIndex = 0;
    this.rrCursor.clear();

    for (const v of this.vehicles) this.root.remove(v.mesh);
    this.vehicles.length = 0;

    const isPort = scenario === 'port';
    const chassisMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.6 });
    const topMat = new THREE.MeshStandardMaterial({
      color: isPort ? 0xe11d48 : scenario === 'factory' ? 0x0284c7 : 0xf59e0b,
      roughness: 0.45,
      metalness: 0.25,
    });
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.8 });

    for (let i = 0; i < count; i++) {
      const g = new THREE.Group();
      const ledMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });

      if (isPort) {
        // Xe đầu kéo container (cabin cao ~2.6 m, anten 1.8 m)
        const trailer = new THREE.Mesh(new THREE.BoxGeometry(9.5, 1.5, 2.5), chassisMat);
        trailer.position.set(-1.5, 0.85, 0);
        const cab = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 2.5), topMat);
        cab.position.set(4.5, 1.4, 0);
        const led = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 10), ledMat);
        led.position.set(4.5, 3.3, 0);
        g.add(trailer, cab, led);
      } else {
        // AGV / AMR
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.32, 1.35), chassisMat);
        base.position.y = 0.18;
        const deck = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.14, 1.15), topMat);
        deck.position.y = 0.41;
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.25, 8), mastMat);
        mast.position.y = 0.55;
        const led = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 10), ledMat);
        led.position.y = 0.74;
        g.add(base, deck, mast, led);
      }

      let x = 10;
      let y = 10;
      let laneIdx = 0;
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;

      if (scenario === 'warehouse') {
        laneIdx = i % WAREHOUSE_AISLES.length;
        x = WAREHOUSE_AISLES[laneIdx];
        y = 6.0 + ((i * 7.3) % 26.0);
      } else if (scenario === 'factory') {
        laneIdx = i % FACTORY_LANES_Y.length;
        y = FACTORY_LANES_Y[laneIdx];
        x = 6.0 + ((i * 11.7) % 84.0);
      } else {
        laneIdx = i % PORT_LANES_Y.length;
        y = PORT_LANES_Y[laneIdx];
        x = 20.0 + ((i * 29.0) % 260.0);
      }

      const [tx, ty, tz] = physToThree(x, y, 0);
      g.position.set(tx, ty, tz);
      this.root.add(g);

      this.vehicles.push({
        id: i + 1,
        laneIdx,
        x,
        y,
        dir,
        state: 'main',
        targetCoord: scenario === 'warehouse' ? x : y,
        targetLane: laneIdx,
        speed: isPort ? 5.5 + (i % 4) * 0.8 : 1.7 + (i % 5) * 0.15,
        mesh: g,
        ledMat,
        sinrDb: 15,
        tputMbps: 10,
        srvNodeIdx: 0,
        srvBeamIdx: 0,
      });
    }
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

    for (const v of this.vehicles) {
      if (effDt > 0) {
        const step = v.speed * effDt;
        if (this.scenario === 'warehouse') {
          if (v.state === 'main') {
            v.y += v.dir * step;
            if (v.y >= 36.2 || v.y <= 2.6) {
              v.y = v.y >= 36.2 ? 36.2 : 2.6;
              v.state = 'turn';
              const delta = Math.floor(Math.random() * 5) - 2;
              v.targetLane = Math.max(0, Math.min(WAREHOUSE_AISLES.length - 1, v.laneIdx + (delta || 1)));
              v.targetCoord = WAREHOUSE_AISLES[v.targetLane];
            }
            v.mesh.rotation.y = v.dir > 0 ? 0 : Math.PI;
          } else {
            const dx = v.targetCoord - v.x;
            if (Math.abs(dx) <= step) {
              v.x = v.targetCoord;
              v.laneIdx = v.targetLane;
              v.dir = v.y > 20 ? -1 : 1;
              v.state = 'main';
            } else {
              v.x += Math.sign(dx) * step;
              v.mesh.rotation.y = dx > 0 ? Math.PI / 2 : -Math.PI / 2;
            }
          }
        } else {
          // Phân xưởng & Cảng: chạy dọc theo X trên các lối chính, đổi lối ở 2 đầu
          const maxX = this.scenario === 'port' ? 286 : 91;
          const minX = this.scenario === 'port' ? 14 : 5;
          const lanes = this.scenario === 'port' ? PORT_LANES_Y : FACTORY_LANES_Y;

          if (v.state === 'main') {
            v.x += v.dir * step;
            if (v.x >= maxX || v.x <= minX) {
              v.x = v.x >= maxX ? maxX : minX;
              v.state = 'turn';
              v.targetLane = (v.laneIdx + 1 + Math.floor(Math.random() * (lanes.length - 1))) % lanes.length;
              v.targetCoord = lanes[v.targetLane];
            }
            v.mesh.rotation.y = v.dir > 0 ? 0 : Math.PI;
          } else {
            const dy = v.targetCoord - v.y;
            if (Math.abs(dy) <= step) {
              v.y = v.targetCoord;
              v.laneIdx = v.targetLane;
              v.dir = v.x > (minX + maxX) / 2 ? -1 : 1;
              v.state = 'main';
            } else {
              v.y += Math.sign(dy) * step;
              v.mesh.rotation.y = dy > 0 ? -Math.PI / 2 : Math.PI / 2;
            }
          }
        }
        const [tx, ty, tz] = physToThree(v.x, v.y, 0);
        v.mesh.position.set(tx, ty, tz);
      }

      if (simResult) {
        const ix = Math.max(0, Math.min(simResult.nx - 1, Math.floor(v.x / simResult.step)));
        const iy = Math.max(0, Math.min(simResult.ny - 1, Math.floor(v.y / simResult.step)));
        const idx = iy * simResult.nx + ix;
        v.sinrDb = simResult.sinr[idx];
        v.srvNodeIdx = simResult.srvNode[idx];
        v.srvBeamIdx = simResult.srvBeam[idx];
        v.tputMbps = simResult.throughput[idx];
      }
    }

    const enabledAnts = antennas.filter((a) => a.enabled);
    const nodeLoad = new Int32Array(Math.max(1, enabledAnts.length));
    for (const v of this.vehicles) {
      if (v.srvNodeIdx >= 0 && v.srvNodeIdx < nodeLoad.length) nodeLoad[v.srvNodeIdx]++;
    }

    let ge5 = 0;
    let sumSinr = 0;
    for (const v of this.vehicles) {
      const share = v.srvNodeIdx >= 0 ? Math.max(1, nodeLoad[v.srvNodeIdx]) : 10;
      if (v.tputMbps / share >= 5) ge5++;
      sumSinr += v.sinrDb;

      if (v.sinrDb >= 10) v.ledMat.color.setHex(0x22c55e);
      else if (v.sinrDb >= 3) v.ledMat.color.setHex(0xfacc15);
      else v.ledMat.color.setHex(0xef4444);
    }

    this.slotTimer += effDt;
    const stepSlot = this.slotTimer >= 0.45;
    if (stepSlot) {
      this.slotTimer = 0;
      this.slotIndex++;
    }

    while (this.linkGroup.children.length) this.linkGroup.remove(this.linkGroup.children[0]);

    const schedLabels: string[] = [];
    let activeLinks = 0;

    for (let j = 0; j < enabledAnts.length; j++) {
      const ant = enabledAnts[j];
      const served = this.vehicles.filter((v) => v.srvNodeIdx === j);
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
      const [ux, uy, uz] = physToThree(target.x, target.y, this.ueHeight + 0.3);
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

      const tag = this.scenario === 'port' ? 'Xe' : this.scenario === 'factory' ? 'AMR' : 'AGV';
      if (ant.type === 'aislebeam') {
        const deg = (BUTLER_ANGLES_DEG[target.srvBeamIdx] ?? 0).toFixed(1);
        schedLabels.push(`${ant.id}→${tag}#${target.id} (B${target.srvBeamIdx + 1}:${deg}°)`);
      } else {
        schedLabels.push(`${ant.id}→${tag}#${target.id}`);
      }
    }

    return {
      activeLinks,
      pctGe5Mbps: this.vehicles.length ? (ge5 / this.vehicles.length) * 100 : 0,
      avgSinrDb: this.vehicles.length ? sumSinr / this.vehicles.length : 0,
      slotIndex: this.slotIndex,
      scheduledText: schedLabels.join(' · ') || '-',
    };
  }
}
