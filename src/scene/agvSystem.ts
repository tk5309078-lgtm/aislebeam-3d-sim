import * as THREE from 'three';
import { ARRAY_SPEC, physToThree } from '../config';
import type { EvaluatedRobot } from '../iot/watchdog';
import type { RescueStepStats } from '../rescue/rescueEngine';
import { RescueEngine } from '../rescue/rescueEngine';
import { getDisplayBeamAngleDeg } from '../rf/pattern';
import type { AntennaNode, ScenarioId, SimResult } from '../types';
import type { AntennaVisualManager } from './antennaVisuals';

interface VehicleAgent {
  id: number;
  laneIdx: number;
  x: number;
  y: number;
  dir: 1 | -1; // warehouse: +1 = +Y, -1 = -Y; factory/port: +1 = +X, -1 = -X
  state: 'main' | 'turn';
  targetCoord: number;
  targetLane: number;
  speed: number;
  mesh: THREE.Group;
  ledMat: THREE.MeshBasicMaterial;
  haloMat: THREE.MeshBasicMaterial;
  haloMesh: THREE.Mesh;
  badgeSprite: THREE.Sprite;
  badgeCanvas: HTMLCanvasElement;
  badgeTex: THREE.CanvasTexture;
  lastBadgeText: string;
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
  activeBeams: Set<number>;
  rescueStats?: RescueStepStats;
}

const WAREHOUSE_AISLES = Array.from({ length: 11 }, (_, i) => 4.0 + i * 4.5 + 1.2 + 1.65);
// Hành lang đầu/cuối tách 2 làn 1 chiều để xe ngược chiều không bao giờ đối đầu
const WH_FRONT_POS_X = 1.9; // chạy sang +X (x tăng)
const WH_FRONT_NEG_X = 3.6; // chạy sang -X (x giảm)
const WH_BACK_POS_X = 35.1; // chạy sang +X
const WH_BACK_NEG_X = 37.0; // chạy sang -X

const FACTORY_LANES_Y = [4.0, 24.0, 44.0];
const PORT_LANES_Y = [22.0, 65.5, 106.5, 152.0];
const CONTAINER_COLORS = [0x0284c7, 0xdc2626, 0x0d9488, 0xea580c, 0x4f46e5, 0x16a34a];

function createRobotMesh(
  isFactory: boolean,
  ledMat: THREE.MeshBasicMaterial,
  shared: Record<string, THREE.Material>
): THREE.Group {
  const g = new THREE.Group();
  const wheelGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.11, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.12, 10);
  rimGeo.rotateZ(Math.PI / 2);

  for (const wx of [-0.46, 0.46]) {
    for (const wz of [-0.44, 0.44]) {
      const w = new THREE.Mesh(wheelGeo, shared.rubber);
      w.position.set(wx, 0.14, wz);
      const r = new THREE.Mesh(rimGeo, shared.rim);
      r.position.set(wx, 0.14, wz);
      g.add(w, r);
    }
  }

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.24, 1.38), shared.darkMetal);
  chassis.position.y = 0.24;
  chassis.castShadow = true;
  const shell = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.12, 1.32), shared.accentBody);
  shell.position.y = 0.4;
  shell.castShadow = true;
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.09, 0.08), shared.bumper);
  frontBumper.position.set(0, 0.19, 0.71);
  const rearBumper = frontBumper.clone();
  rearBumper.position.z = -0.71;
  g.add(chassis, shell, frontBumper, rearBumper);

  for (const lx of [-0.32, 0.32]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 0.04), shared.headlight);
    hl.position.set(lx, 0.34, 0.7);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.04), shared.taillight);
    tl.position.set(lx, 0.34, -0.7);
    g.add(hl, tl);
  }

  const lidar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.1, 12), shared.lidar);
  lidar.position.set(0, 0.49, 0.52);
  g.add(lidar);

  if (isFactory) {
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.26, 0.82), shared.binBlue);
    tray.position.set(0, 0.59, -0.05);
    tray.castShadow = true;
    g.add(tray);
  } else {
    const pallet = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.07, 0.88), shared.darkMetal);
    pallet.position.set(0, 0.49, -0.04);
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.44, 0.78), shared.cardboard);
    crate.position.set(0, 0.74, -0.04);
    crate.castShadow = true;
    g.add(pallet, crate);
  }

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.48, 8), shared.rim);
  mast.position.set(0.32, 0.68, -0.52);
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.14, 12), ledMat);
  beacon.position.set(0.32, 0.94, -0.52);
  g.add(mast, beacon);

  return g;
}

function createTruckMesh(
  idx: number,
  ledMat: THREE.MeshBasicMaterial,
  shared: Record<string, THREE.Material>
): THREE.Group {
  const g = new THREE.Group();
  const flatbed = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.45, 2.55), shared.darkMetal);
  flatbed.position.set(-1.4, 1.05, 0);
  flatbed.castShadow = true;
  const cMat = new THREE.MeshStandardMaterial({
    color: CONTAINER_COLORS[idx % CONTAINER_COLORS.length],
    roughness: 0.55,
    metalness: 0.35,
  });
  const container = new THREE.Mesh(new THREE.BoxGeometry(10.8, 2.55, 2.46), cMat);
  container.position.set(-1.8, 2.55, 0);
  container.castShadow = true;
  const cEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(10.85, 2.6, 2.5)),
    new THREE.LineBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.45 })
  );
  cEdges.position.copy(container.position);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.65, 2.5), shared.cabRed);
  cab.position.set(5.3, 2.15, 0);
  cab.castShadow = true;
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.45, 2.42), shared.cabRed);
  hood.position.set(7.15, 1.6, 0);
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.05, 2.2), shared.glass);
  windshield.position.set(6.72, 2.65, 0);
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.95, 1.5), shared.rim);
  grille.position.set(7.72, 1.55, 0);
  g.add(flatbed, container, cEdges, cab, hood, windshield, grille);

  for (const lz of [-0.92, 0.92]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.32, 0.4), shared.headlight);
    hl.position.set(7.72, 1.28, lz);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.3, 0.4), shared.taillight);
    tl.position.set(-7.52, 1.1, lz);
    g.add(hl, tl);
  }

  const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.38, 14);
  wheelGeo.rotateX(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.4, 10);
  rimGeo.rotateX(Math.PI / 2);
  for (const wx of [-6.2, -4.8, -3.4, 4.1, 6.7]) {
    for (const wz of [-1.2, 1.2]) {
      const w = new THREE.Mesh(wheelGeo, shared.rubber);
      w.position.set(wx, 0.55, wz);
      const r = new THREE.Mesh(rimGeo, shared.rim);
      r.position.set(wx, 0.55, wz);
      g.add(w, r);
    }
  }

  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 12), ledMat);
  beacon.position.set(5.3, 3.85, 0);
  g.add(beacon);
  return g;
}

export class AgvSystem {
  public readonly root = new THREE.Group();
  public readonly rescueEngine = new RescueEngine();
  private readonly linkGroup = new THREE.Group();
  private readonly vehicles: VehicleAgent[] = [];
  private visible = true;
  private slotTimer = 0;
  private slotIndex = 0;
  private pulsePhase = 0;
  private flashPhase = 0;
  private liveRobots: EvaluatedRobot[] = [];
  private liveIoTEnabled = false;
  private rrCursor = new Map<string, number>();
  private scenario: ScenarioId = 'warehouse';
  private ueHeight = 0.5;
  private readonly pulseGeo = new THREE.SphereGeometry(0.26, 10, 10);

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
    this.rescueEngine.reset();

    for (const v of this.vehicles) this.root.remove(v.mesh);
    this.vehicles.length = 0;

    const isPort = scenario === 'port';
    const isFactory = scenario === 'factory';
    const isWh = scenario === 'warehouse' || scenario === 'rescue';

    const shared = {
      darkMetal: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.65 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x090d16, roughness: 0.92, metalness: 0.05 }),
      rim: new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, metalness: 0.8 }),
      headlight: new THREE.MeshBasicMaterial({ color: 0xf8fafc }),
      taillight: new THREE.MeshBasicMaterial({ color: 0xef4444 }),
      bumper: new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45, metalness: 0.2 }),
      cardboard: new THREE.MeshStandardMaterial({ color: 0xb48a5a, roughness: 0.85, metalness: 0.05 }),
      binBlue: new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.45, metalness: 0.3 }),
      accentBody: new THREE.MeshStandardMaterial({
        color: isFactory ? 0x38bdf8 : 0xf97316,
        roughness: 0.38,
        metalness: 0.35,
      }),
      lidar: new THREE.MeshStandardMaterial({ color: 0x020617, roughness: 0.2, metalness: 0.85 }),
      glass: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.9 }),
      cabRed: new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.35, metalness: 0.4 }),
    };

    // Theo dõi số xe trong mỗi làn để xếp giãn cách ban đầu đều nhau (0 va chạm khi khởi tạo)
    const laneSlots = new Map<number, number>();

    for (let i = 0; i < count; i++) {
      const ledMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
      const g = isPort ? createTruckMesh(i, ledMat, shared) : createRobotMesh(isFactory, ledMat, shared);

      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x22c55e,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
      });
      const haloGeo = isPort ? new THREE.RingGeometry(4.5, 5.4, 28) : new THREE.RingGeometry(0.82, 1.04, 24);
      haloGeo.rotateX(-Math.PI / 2);
      const haloMesh = new THREE.Mesh(haloGeo, haloMat);
      haloMesh.position.y = 0.04;
      haloMesh.visible = false;
      g.add(haloMesh);

      const badgeCanvas = document.createElement('canvas');
      badgeCanvas.width = 256;
      badgeCanvas.height = 68;
      const badgeTex = new THREE.CanvasTexture(badgeCanvas);
      badgeTex.colorSpace = THREE.SRGBColorSpace;
      const badgeSprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: badgeTex, depthTest: false, transparent: true })
      );
      badgeSprite.position.set(0, isPort ? 5.2 : 1.75, 0);
      badgeSprite.scale.set(isPort ? 9.5 : 2.8, isPort ? 2.6 : 0.78, 1);
      badgeSprite.renderOrder = 30;
      badgeSprite.visible = false;
      g.add(badgeSprite);

      let x = 10;
      let y = 10;
      let laneIdx = 0;
      let dir: 1 | -1 = 1;

      if (isWh) {
        // Lối đi chẵn (0,2,4,6,8,10) đi lên +Y; lối lẻ (1,3,5,7,9) đi xuống -Y
        laneIdx = i % WAREHOUSE_AISLES.length;
        dir = laneIdx % 2 === 0 ? 1 : -1;
        x = WAREHOUSE_AISLES[laneIdx];
        const k = laneSlots.get(laneIdx) ?? 0;
        laneSlots.set(laneIdx, k + 1);
        y = 7.5 + k * 7.8; // cách nhau 7.8 m dọc lối đi (rộng rãi, 0 va chạm)
        if (y > 31) y = 7.5 + (k % 3) * 7.8;
      } else if (isFactory) {
        laneIdx = i % FACTORY_LANES_Y.length;
        dir = laneIdx % 2 === 0 ? 1 : -1;
        y = FACTORY_LANES_Y[laneIdx];
        const k = laneSlots.get(laneIdx) ?? 0;
        laneSlots.set(laneIdx, k + 1);
        x = 8.0 + k * 11.5;
      } else {
        laneIdx = i % PORT_LANES_Y.length;
        dir = laneIdx % 2 === 0 ? 1 : -1;
        y = PORT_LANES_Y[laneIdx];
        const k = laneSlots.get(laneIdx) ?? 0;
        laneSlots.set(laneIdx, k + 1);
        x = 24.0 + k * 48.0; // cách nhau 48 m cho xe container dài 15 m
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
        targetCoord: isWh ? x : y,
        targetLane: laneIdx,
        // Trong Kho cứu sóng dùng đúng 1.5 m/s theo spec; các mô hình khác ~1.6–2.0 m/s
        speed: isPort ? 5.5 + (i % 3) * 0.5 : scenario === 'rescue' ? 1.5 : 1.6 + (i % 3) * 0.15,
        mesh: g,
        ledMat,
        haloMat,
        haloMesh,
        badgeSprite,
        badgeCanvas,
        badgeTex,
        lastBadgeText: '',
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

  public setLiveTelemetry(enabled: boolean, robots: EvaluatedRobot[]): void {
    this.liveIoTEnabled = enabled;
    this.liveRobots = robots;
    if (!enabled && this.scenario !== 'rescue') {
      for (const v of this.vehicles) {
        v.haloMesh.visible = false;
        v.badgeSprite.visible = false;
      }
    }
  }

  private drawRobotBadge(v: VehicleAgent, title: string, line2: string, borderHex: string): void {
    const key = `${title}|${line2}|${borderHex}`;
    if (v.lastBadgeText === key) return;
    v.lastBadgeText = key;

    const ctx = v.badgeCanvas.getContext('2d')!;
    const W = v.badgeCanvas.width;
    const H = v.badgeCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.beginPath();
    ctx.roundRect(3, 3, W - 6, H - 6, 12);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = borderHex;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 22px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(title, W / 2, 27);
    ctx.fillStyle = borderHex;
    ctx.font = '700 20px ui-monospace, monospace';
    ctx.fillText(line2, W / 2, 54);
    v.badgeTex.needsUpdate = true;
  }

  public getFollowCamera(): { pos: THREE.Vector3; target: THREE.Vector3 } | null {
    const v = this.vehicles[0];
    if (!v) return null;
    const isPort = this.scenario === 'port';
    const [tx, ty, tz] = physToThree(v.x, v.y, isPort ? 2.5 : 0.8);
    const backDist = isPort ? 24 : 7.5;
    const upDist = isPort ? 11 : 4.2;
    const yaw = v.mesh.rotation.y;
    const fx = isPort ? Math.cos(-yaw) : Math.sin(yaw);
    const fz = isPort ? Math.sin(-yaw) : Math.cos(yaw);
    return {
      pos: new THREE.Vector3(tx - fx * backDist, ty + upDist, tz - fz * backDist),
      target: new THREE.Vector3(tx + fx * (isPort ? 12 : 4), ty + 0.6, tz + fz * (isPort ? 12 : 4)),
    };
  }

  /** Kiểm tra xe phía trước theo vector hướng (fx, fy); trả true nếu cần phanh tránh va chạm */
  private isBlockedAhead(v: VehicleAgent, fx: number, fy: number): boolean {
    const isPort = this.scenario === 'port';
    const safeAhead = isPort ? 18.5 : 2.5;
    const safeSide = isPort ? 3.2 : 1.05;

    for (let i = 0; i < this.vehicles.length; i++) {
      const o = this.vehicles[i];
      if (o.id === v.id) continue;
      const dx = o.x - v.x;
      const dy = o.y - v.y;
      const ahead = dx * fx + dy * fy;
      if (ahead <= 0.1 || ahead > safeAhead) continue;
      const side = Math.abs(-dx * fy + dy * fx);
      if (side < safeSide) {
        return true;
      }
    }
    return false;
  }

  public update(
    dtSec: number,
    speedScale: number,
    paused: boolean,
    antennas: AntennaNode[],
    simResult: SimResult | null,
    antennaVisuals: AntennaVisualManager,
    useRealTam = true
  ): AgvLiveStats {
    if (!this.visible) {
      return {
        activeLinks: 0,
        pctGe5Mbps: 0,
        avgSinrDb: 0,
        slotIndex: this.slotIndex,
        scheduledText: '-',
        activeBeams: new Set<number>(),
      };
    }

    const effDt = paused ? 0 : dtSec * speedScale;
    this.pulsePhase = (this.pulsePhase + effDt * 2.2) % 1;
    this.flashPhase += dtSec * 8.0;
    const isWh = this.scenario === 'warehouse' || this.scenario === 'rescue';
    const isPort = this.scenario === 'port';

    // 1. Di chuyển chống va chạm (làn 1 chiều xen kẽ + hành lang tách 2 làn + phanh giữ khoảng cách)
    for (const v of this.vehicles) {
      if (effDt > 0) {
        const step = v.speed * effDt;
        if (isWh) {
          if (v.state === 'main') {
            const fy = v.dir;
            if (!this.isBlockedAhead(v, 0, fy)) {
              v.y += v.dir * step;
            }
            const endPos = v.dir > 0 ? WH_BACK_POS_X : WH_FRONT_POS_X;
            if ((v.dir > 0 && v.y >= endPos) || (v.dir < 0 && v.y <= endPos)) {
              v.state = 'turn';
              // Chọn lối đi kế cận có chiều NGƯỢC LẠI (lẻ <-> chẵn) để giữ luồng 1 chiều khép kín
              const candidates = WAREHOUSE_AISLES.map((_, idx) => idx).filter(
                (idx) => idx % 2 !== v.laneIdx % 2 && Math.abs(idx - v.laneIdx) <= 3
              );
              const nextLane = candidates[Math.floor(Math.random() * candidates.length)] ?? (v.laneIdx === 0 ? 1 : 0);
              v.targetLane = nextLane;
              v.targetCoord = WAREHOUSE_AISLES[nextLane];
              const goPosX = v.targetCoord > v.x;
              // Tách làn riêng theo hướng X (không bao giờ chạy đối đầu!)
              if (v.dir > 0) v.y = goPosX ? WH_BACK_POS_X : WH_BACK_NEG_X;
              else v.y = goPosX ? WH_FRONT_POS_X : WH_FRONT_NEG_X;
            }
            v.mesh.rotation.y = v.dir > 0 ? 0 : Math.PI;
          } else {
            const dx = v.targetCoord - v.x;
            const fx = Math.sign(dx) || 1;
            if (!this.isBlockedAhead(v, fx, 0)) {
              if (Math.abs(dx) <= step) {
                v.x = v.targetCoord;
                v.laneIdx = v.targetLane;
                v.dir = v.laneIdx % 2 === 0 ? 1 : -1;
                v.state = 'main';
              } else {
                v.x += fx * step;
              }
            }
            v.mesh.rotation.y = fx > 0 ? Math.PI / 2 : -Math.PI / 2;
          }
        } else {
          const maxX = isPort ? 284 : 91;
          const minX = isPort ? 16 : 5;
          const lanes = isPort ? PORT_LANES_Y : FACTORY_LANES_Y;

          if (v.state === 'main') {
            const fx = v.dir;
            if (!this.isBlockedAhead(v, fx, 0)) {
              v.x += v.dir * step;
            }
            if (v.x >= maxX || v.x <= minX) {
              v.x = v.x >= maxX ? maxX : minX;
              v.state = 'turn';
              // Chuyển sang làn có chiều ngược lại
              const opp = lanes.map((_, idx) => idx).filter((idx) => idx % 2 !== v.laneIdx % 2);
              v.targetLane = opp[Math.floor(Math.random() * opp.length)] ?? (v.laneIdx + 1) % lanes.length;
              v.targetCoord = lanes[v.targetLane];
            }
            v.mesh.rotation.y = isPort ? (v.dir > 0 ? 0 : Math.PI) : v.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
          } else {
            const dy = v.targetCoord - v.y;
            const fy = Math.sign(dy) || 1;
            if (!this.isBlockedAhead(v, 0, fy)) {
              if (Math.abs(dy) <= step) {
                v.y = v.targetCoord;
                v.laneIdx = v.targetLane;
                v.dir = v.laneIdx % 2 === 0 ? 1 : -1;
                v.state = 'main';
              } else {
                v.y += fy * step;
              }
            }
            v.mesh.rotation.y = isPort ? (fy > 0 ? -Math.PI / 2 : Math.PI / 2) : fy > 0 ? 0 : Math.PI;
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

    while (this.linkGroup.children.length) this.linkGroup.remove(this.linkGroup.children[0]);

    // 2. CHẾ ĐỘ KHO CỨU SÓNG (T-017)
    if (this.scenario === 'rescue') {
      const rescueStats = this.rescueEngine.step(effDt, this.vehicles, simResult);
      const abNodes = antennas.filter((a) => a.type === 'aislebeam');
      const activeBeamsSet = new Set<number>();
      let activeLinks = 0;
      let sumSinr = 0;
      const flashOn = Math.sin(this.flashPhase) > 0;

      // Bật / tắt đúng beam trên từng nút (mặc định KHÔNG phát khi idle!)
      for (let n = 0; n < abNodes.length; n++) {
        const list = rescueStats.nodeActiveBeams[n] ?? [];
        antennaVisuals.setNodeActiveBeams(abNodes[n].id, list);
        for (const b of list) activeBeamsSet.add(b);
      }

      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const snap = rescueStats.robots[i];
        if (!snap) continue;
        sumSinr += snap.sinrEffDb;

        // Màu trạng thái robot: Bình thường = xanh lá, Mất sóng = đỏ nhấp nháy, Chờ FIFO = cam vàng, Đang cứu = xanh cyan
        const hex =
          snap.state === 'rescued'
            ? 0x22d3ee
            : snap.state === 'queued'
              ? 0xf59e0b
              : snap.state === 'lost'
                ? 0xef4444
                : 0x22c55e;
        const cssHex =
          snap.state === 'rescued'
            ? '#22d3ee'
            : snap.state === 'queued'
              ? '#f59e0b'
              : snap.state === 'lost'
                ? '#ef4444'
                : '#22c55e';

        v.ledMat.color.setHex(hex);
        v.haloMat.color.setHex(hex);
        v.haloMesh.visible = snap.state !== 'normal';
        v.badgeSprite.visible = snap.state !== 'normal';

        if (snap.state === 'lost') {
          v.haloMat.opacity = flashOn ? 0.95 : 0.2;
          v.haloMesh.scale.setScalar(flashOn ? 1.25 : 0.95);
          this.drawRobotBadge(v, `AGV-${v.id}`, `MẤT SÓNG ${snap.sinrEffDb.toFixed(1)} dB`, cssHex);
        } else if (snap.state === 'queued') {
          v.haloMat.opacity = 0.72;
          v.haloMesh.scale.setScalar(1.08);
          this.drawRobotBadge(v, `AGV-${v.id}`, 'CHỜ HÀNG ĐỢI FIFO', cssHex);
        } else if (snap.state === 'rescued' && snap.nodeIdx >= 0 && abNodes[snap.nodeIdx]) {
          v.haloMat.opacity = 0.85;
          v.haloMesh.scale.setScalar(1.1);
          const ant = abNodes[snap.nodeIdx];
          const port = ARRAY_SPEC.butlerPorts[snap.beamIdx] ?? '';
          this.drawRobotBadge(
            v,
            `AGV-${v.id} · N${snap.nodeIdx + 1}`,
            `${port} (${snap.sinrEffDb.toFixed(1)} dB)`,
            cssHex
          );

          const [ax, ay, az] = physToThree(ant.x, ant.y, ant.z);
          const [ux, uy, uz] = physToThree(v.x, v.y, 0.95);
          const startV = new THREE.Vector3(ax, ay, az);
          const endV = new THREE.Vector3(ux, uy, uz);
          this.linkGroup.add(
            new THREE.Line(
              new THREE.BufferGeometry().setFromPoints([startV, endV]),
              new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.92 })
            )
          );
          const pulse = new THREE.Mesh(this.pulseGeo, new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
          pulse.position.lerpVectors(startV, endV, this.pulsePhase);
          this.linkGroup.add(pulse);
          activeLinks++;
        }
      }

      const schedParts = rescueStats.nodes
        .filter((n) => n.activeSlots.length > 0)
        .map(
          (n) =>
            `N${n.nodeIdx + 1}: ` +
            n.activeSlots.map((s) => `${s.butlerPort}(${s.robotCount}/4)`).join(',')
        );

      return {
        activeLinks,
        pctGe5Mbps: 100 - rescueStats.pctUnder4Mbps,
        avgSinrDb: this.vehicles.length ? sumSinr / this.vehicles.length : 0,
        slotIndex: Math.floor(rescueStats.simTimeS),
        scheduledText: schedParts.join(' · ') || 'IDLE (không phát beam)',
        activeBeams: activeBeamsSet,
        rescueStats,
      };
    }

    // 3. CHẾ ĐỘ TIÊU CHUẨN (Kho / Phân xưởng / Cảng)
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

    if (this.liveIoTEnabled && this.liveRobots.length > 0) {
      const flashOn = Math.sin(this.flashPhase) > 0;
      for (let idx = 0; idx < this.vehicles.length; idx++) {
        const v = this.vehicles[idx];
        const live = this.liveRobots[idx];
        if (!live) {
          v.haloMesh.visible = false;
          v.badgeSprite.visible = false;
          continue;
        }
        v.haloMesh.visible = true;
        v.badgeSprite.visible = true;
        const st = live.effectiveStatus;
        const hex = st === 'STABLE' ? 0x22c55e : st === 'DEGRADED' ? 0xf59e0b : 0xef4444;
        const cssHex = st === 'STABLE' ? '#22c55e' : st === 'DEGRADED' ? '#f59e0b' : '#ef4444';
        v.ledMat.color.setHex(hex);
        v.haloMat.color.setHex(hex);
        if (st === 'UNSTABLE') {
          v.haloMat.opacity = flashOn ? 0.95 : 0.18;
          v.haloMesh.scale.setScalar(flashOn ? 1.28 : 0.95);
        } else {
          v.haloMat.opacity = 0.62;
          v.haloMesh.scale.setScalar(1.0);
        }
        const label2 = live.faultCause?.includes('Timeout')
          ? 'OFFLINE (>1.5s)'
          : `${live.data.throughput_mbps.toFixed(1)} Mbps · ${live.data.packet_loss_pct.toFixed(1)}%`;
        this.drawRobotBadge(v, live.id, label2, cssHex);
      }
    }

    this.slotTimer += effDt;
    const stepSlot = this.slotTimer >= 0.45;
    if (stepSlot) {
      this.slotTimer = 0;
      this.slotIndex++;
    }

    const schedLabels: string[] = [];
    const activeBeams = new Set<number>();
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
      if (ant.type === 'aislebeam') {
        activeBeams.add(target.srvBeamIdx);
        if (ant.activeBeam === -1) {
          antennaVisuals.highlightActiveBeam(ant.id, target.srvBeamIdx);
        }
      }

      const [ax, ay, az] = physToThree(ant.x, ant.y, ant.z);
      const [ux, uy, uz] = physToThree(target.x, target.y, isPort ? 3.6 : 0.95);
      const startV = new THREE.Vector3(ax, ay, az);
      const endV = new THREE.Vector3(ux, uy, uz);
      const color = target.sinrDb >= 10 ? 0x22c55e : target.sinrDb >= 3 ? 0xfacc15 : 0xef4444;
      this.linkGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([startV, endV]),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.92 })
        )
      );
      const pulse = new THREE.Mesh(this.pulseGeo, new THREE.MeshBasicMaterial({ color }));
      pulse.position.lerpVectors(startV, endV, this.pulsePhase);
      if (isPort) pulse.scale.setScalar(2.8);
      this.linkGroup.add(pulse);
      activeLinks++;

      const tag = isPort ? 'Xe' : this.scenario === 'factory' ? 'AMR' : 'AGV';
      if (ant.type === 'aislebeam') {
        const deg = getDisplayBeamAngleDeg(target.srvBeamIdx, useRealTam).toFixed(0);
        const port = ARRAY_SPEC.butlerPorts[target.srvBeamIdx] ?? '';
        schedLabels.push(`${ant.id}→${tag}#${target.id} (${port}:${deg}°)`);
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
      activeBeams,
    };
  }
}
