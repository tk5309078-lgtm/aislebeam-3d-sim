import * as THREE from 'three';
import { physToThree } from '../config';
import { BUTLER_ANGLES_DEG } from '../rf/pattern';
import type { EvaluatedRobot } from '../iot/watchdog';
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
}

const WAREHOUSE_AISLES = Array.from({ length: 11 }, (_, i) => 4.0 + i * 4.5 + 1.2 + 1.65);
const FACTORY_LANES_Y = [4.0, 24.0, 44.0];
const PORT_LANES_Y = [22.0, 65.5, 106.5, 152.0];

const CONTAINER_COLORS = [0x0284c7, 0xdc2626, 0x0d9488, 0xea580c, 0x4f46e5, 0x16a34a];

/** Dựng mô hình AGV / AMR chi tiết, chân thật */
function createRobotMesh(
  isFactory: boolean,
  ledMat: THREE.MeshBasicMaterial,
  shared: {
    darkMetal: THREE.Material;
    rubber: THREE.Material;
    rim: THREE.Material;
    headlight: THREE.Material;
    taillight: THREE.Material;
    bumper: THREE.Material;
    cardboard: THREE.Material;
    binBlue: THREE.Material;
    accentBody: THREE.Material;
    lidar: THREE.Material;
  }
): THREE.Group {
  const g = new THREE.Group();

  // 4 bánh xe cao su + la-zăng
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

  // Khung gầm công nghiệp + thân chính
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.24, 1.38), shared.darkMetal);
  chassis.position.y = 0.24;
  chassis.castShadow = true;
  g.add(chassis);

  // Tấm vỏ trên có màu đặc trưng (cam AGV / xanh AMR)
  const shell = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.12, 1.32), shared.accentBody);
  shell.position.y = 0.4;
  shell.castShadow = true;
  g.add(shell);

  // Cản an toàn vàng phía trước & sau
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.09, 0.08), shared.bumper);
  frontBumper.position.set(0, 0.19, 0.71);
  const rearBumper = frontBumper.clone();
  rearBumper.position.z = -0.71;
  g.add(frontBumper, rearBumper);

  // Đèn pha LED trắng phía trước (+Z) & đèn hậu đỏ phía sau (-Z)
  for (const lx of [-0.32, 0.32]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 0.04), shared.headlight);
    hl.position.set(lx, 0.34, 0.7);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.04), shared.taillight);
    tl.position.set(lx, 0.34, -0.7);
    g.add(hl, tl);
  }

  // Cảm biến LiDAR ở mũi xe
  const lidar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.1, 12), shared.lidar);
  lidar.position.set(0, 0.49, 0.52);
  g.add(lidar);

  // Hàng hoá chở trên lưng robot
  if (isFactory) {
    // Khay linh kiện công nghiệp AMR
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.26, 0.82), shared.binBlue);
    tray.position.set(0, 0.59, -0.05);
    tray.castShadow = true;
    g.add(tray);
  } else {
    // Pallet + thùng hàng carton AGV kho
    const pallet = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.07, 0.88), shared.darkMetal);
    pallet.position.set(0, 0.49, -0.04);
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.44, 0.78), shared.cardboard);
    crate.position.set(0, 0.74, -0.04);
    crate.castShadow = true;
    g.add(pallet, crate);
  }

  // Cột anten 5G + đèn tháp tín hiệu SINR
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.48, 8), shared.rim);
  mast.position.set(0.32, 0.68, -0.52);
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.14, 12), ledMat);
  beacon.position.set(0.32, 0.94, -0.52);
  g.add(mast, beacon);

  return g;
}

/** Dựng mô hình xe đầu kéo container 40 ft chân thật cho Cảng */
function createTruckMesh(
  idx: number,
  ledMat: THREE.MeshBasicMaterial,
  shared: {
    darkMetal: THREE.Material;
    rubber: THREE.Material;
    rim: THREE.Material;
    headlight: THREE.Material;
    taillight: THREE.Material;
    glass: THREE.Material;
    cabRed: THREE.Material;
  }
): THREE.Group {
  const g = new THREE.Group();
  // Lưu ý: hướng di chuyển trong cảng là dọc +X (rotation.y = 0 -> mũi xe hướng +X)

  // Sắt-xi rơ-moóc dài
  const flatbed = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.45, 2.55), shared.darkMetal);
  flatbed.position.set(-1.4, 1.05, 0);
  flatbed.castShadow = true;
  g.add(flatbed);

  // Thùng container 40 ft trên rơ-moóc (màu sắc đa dạng)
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
  g.add(container, cEdges);

  // Cabin đầu kéo phía trước (+X)
  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.65, 2.5), shared.cabRed);
  cab.position.set(5.3, 2.15, 0);
  cab.castShadow = true;
  g.add(cab);

  // Mũi ca-pô
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.45, 2.42), shared.cabRed);
  hood.position.set(7.15, 1.6, 0);
  g.add(hood);

  // Kính chắn gió đen bóng
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.05, 2.2), shared.glass);
  windshield.position.set(6.72, 2.65, 0);
  g.add(windshield);

  // Lưới tản nhiệt + đèn pha LED
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.95, 1.5), shared.rim);
  grille.position.set(7.72, 1.55, 0);
  g.add(grille);

  for (const lz of [-0.92, 0.92]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.32, 0.4), shared.headlight);
    hl.position.set(7.72, 1.28, lz);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.3, 0.4), shared.taillight);
    tl.position.set(-7.52, 1.1, lz);
    g.add(hl, tl);
  }

  // 5 trục bánh xe lớn (2 trục đầu kéo + 3 trục rơ-moóc)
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

  // Đèn tín hiệu 5G SINR trên nóc cabin
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 12), ledMat);
  beacon.position.set(5.3, 3.85, 0);
  g.add(beacon);

  return g;
}

export class AgvSystem {
  public readonly root = new THREE.Group();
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

    for (const v of this.vehicles) this.root.remove(v.mesh);
    this.vehicles.length = 0;

    const isPort = scenario === 'port';
    const isFactory = scenario === 'factory';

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

    for (let i = 0; i < count; i++) {
      const ledMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
      const g = isPort
        ? createTruckMesh(i, ledMat, shared)
        : createRobotMesh(isFactory, ledMat, shared);

      // Vòng halo trạng thái 3D dưới chân robot (STABLE xanh / DEGRADED vàng / UNSTABLE đỏ nhấp nháy)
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

      // Nhãn KPI nổi phía trên robot (Mbps & Loss %)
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

  /** Cập nhật dữ liệu telemetry Live IoT từ Firebase / Watchdog vào 3D halo & floating KPI badges */
  public setLiveTelemetry(enabled: boolean, robots: EvaluatedRobot[]): void {
    this.liveIoTEnabled = enabled;
    this.liveRobots = robots;
    if (!enabled) {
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

  /** Trả về vị trí camera & mục tiêu để bám theo AGV/AMR/Xe #1 mượt mà */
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

  public update(
    dtSec: number,
    speedScale: number,
    paused: boolean,
    antennas: AntennaNode[],
    simResult: SimResult | null,
    antennaVisuals: AntennaVisualManager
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
          const maxX = this.scenario === 'port' ? 284 : 91;
          const minX = this.scenario === 'port' ? 16 : 5;
          const lanes = this.scenario === 'port' ? PORT_LANES_Y : FACTORY_LANES_Y;
          const isPort = this.scenario === 'port';

          if (v.state === 'main') {
            v.x += v.dir * step;
            if (v.x >= maxX || v.x <= minX) {
              v.x = v.x >= maxX ? maxX : minX;
              v.state = 'turn';
              v.targetLane = (v.laneIdx + 1 + Math.floor(Math.random() * (lanes.length - 1))) % lanes.length;
              v.targetCoord = lanes[v.targetLane];
            }
            // Truck model faces +X at rotY=0; Robot model faces +Z at rotY=0 -> +X at rotY=+PI/2
            v.mesh.rotation.y = isPort ? (v.dir > 0 ? 0 : Math.PI) : v.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
          } else {
            const dy = v.targetCoord - v.y;
            if (Math.abs(dy) <= step) {
              v.y = v.targetCoord;
              v.laneIdx = v.targetLane;
              v.dir = v.x > (minX + maxX) / 2 ? -1 : 1;
              v.state = 'main';
            } else {
              v.y += Math.sign(dy) * step;
              v.mesh.rotation.y = isPort ? (dy > 0 ? -Math.PI / 2 : Math.PI / 2) : dy > 0 ? 0 : Math.PI;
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

    // Ghi đè 3D status halo, màu đèn & nhãn KPI nổi cho các robot có dữ liệu Live IoT / Watchdog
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

        const label2 =
          live.faultCause?.includes('Timeout')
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

    while (this.linkGroup.children.length) this.linkGroup.remove(this.linkGroup.children[0]);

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
      const [ux, uy, uz] = physToThree(target.x, target.y, this.scenario === 'port' ? 3.6 : 0.95);
      const startV = new THREE.Vector3(ax, ay, az);
      const endV = new THREE.Vector3(ux, uy, uz);
      const color = target.sinrDb >= 10 ? 0x22c55e : target.sinrDb >= 3 ? 0xfacc15 : 0xef4444;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([startV, endV]),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.92 })
      );
      this.linkGroup.add(line);

      // Hiệu ứng gói sóng RF phát sáng truyền từ anten tới AGV/xe
      const pulse = new THREE.Mesh(
        this.pulseGeo,
        new THREE.MeshBasicMaterial({ color })
      );
      pulse.position.lerpVectors(startV, endV, this.pulsePhase);
      if (this.scenario === 'port') pulse.scale.setScalar(2.8);
      this.linkGroup.add(pulse);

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
      activeBeams,
    };
  }
}
