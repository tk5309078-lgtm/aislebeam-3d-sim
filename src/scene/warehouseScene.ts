import * as THREE from 'three';
import { MATERIALS, physToThree } from '../config';
import type { ScenarioId, SceneBoxObject } from '../types';
import { makeLabelSprite } from './antennaVisuals';

interface AnimatedRobotArm {
  turret: THREE.Group;
  upperArm: THREE.Group;
  spark: THREE.Mesh;
  phase: number;
}

interface AnimatedConveyorItem {
  mesh: THREE.Mesh;
  halfLen: number;
  speed: number;
}

interface AnimatedCraneTrolley {
  trolley: THREE.Group;
  halfSpan: number;
  phase: number;
}

function createConcreteTexture(w: number, d: number, outdoor: boolean): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = outdoor ? '#1c2431' : '#1e293b';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4000; i++) {
    const x = (i * 73) % size;
    const y = (i * 137 + Math.floor(i / 7) * 19) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.055)';
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  const tile = outdoor ? 15 : 4;
  tex.repeat.set(w / tile, d / tile);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class WarehouseSceneManager {
  public readonly root = new THREE.Group();
  public floorMesh!: THREE.Mesh;
  public readonly envGroup = new THREE.Group();
  public readonly wallsGroup = new THREE.Group();
  public readonly objectsGroup = new THREE.Group();
  public readonly labelsGroup = new THREE.Group();
  public readonly measureGroup = new THREE.Group();
  public readonly objectHandles = new Map<string, THREE.Group>();
  public readonly clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 100);

  private showCargo = true;
  private envKey = '';
  private animTime = 0;
  private robotArms: AnimatedRobotArm[] = [];
  private conveyorItems: AnimatedConveyorItem[] = [];
  private craneTrolleys: AnimatedCraneTrolley[] = [];

  constructor(scene: THREE.Scene) {
    this.root.name = 'WarehouseRoot';
    this.root.add(this.envGroup, this.wallsGroup, this.objectsGroup, this.labelsGroup, this.measureGroup);
    scene.add(this.root);
    this.rebuildEnvironment('warehouse', 60, 40, 10, false);
  }

  public setShowCargo(v: boolean): void {
    this.showCargo = v;
  }

  public setCutHeight(zMax: number): void {
    this.clipPlane.constant = zMax;
  }

  public rebuildEnvironment(
    scenario: ScenarioId,
    width: number,
    depth: number,
    height: number,
    outdoor: boolean
  ): void {
    const key = `${scenario}:${width}x${depth}x${height}:${outdoor}`;
    if (key === this.envKey) return;
    this.envKey = key;

    while (this.envGroup.children.length) this.envGroup.remove(this.envGroup.children[0]);
    while (this.wallsGroup.children.length) this.wallsGroup.remove(this.wallsGroup.children[0]);
    while (this.labelsGroup.children.length) this.labelsGroup.remove(this.labelsGroup.children[0]);

    const floorGeo = new THREE.PlaneGeometry(width, depth);
    const floorMat = new THREE.MeshStandardMaterial({
      map: createConcreteTexture(width, depth, outdoor),
      roughness: 0.9,
      metalness: 0.06,
    });
    this.floorMesh = new THREE.Mesh(floorGeo, floorMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.position.set(width / 2, 0, depth / 2);
    this.floorMesh.receiveShadow = true;
    this.floorMesh.name = 'WarehouseFloor';
    this.envGroup.add(this.floorMesh);

    const lineMat = new THREE.MeshBasicMaterial({ color: 0xeab308, transparent: true, opacity: 0.45 });

    if (scenario === 'warehouse' || scenario === 'rescue') {
      for (const yPos of [4.65, 33.35]) {
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(width - 2, 0.14), lineMat);
        strip.rotation.x = -Math.PI / 2;
        strip.position.set(width / 2, 0.015, yPos);
        this.envGroup.add(strip);
      }
      for (let i = 0; i < 11; i++) {
        const cx = 4.0 + i * 4.5 + 1.2 + 1.65;
        const lbl = makeLabelSprite(`L${i + 1}`, {
          bg: 'rgba(15, 23, 42, 0.72)',
          border: 'rgba(148, 163, 184, 0.45)',
          color: '#cbd5e1',
          fontSize: 26,
          scale: 1.4,
        });
        lbl.position.set(cx, 0.45, 3.4);
        this.labelsGroup.add(lbl);
      }
    } else if (scenario === 'factory') {
      // Vạch lối đi chính 4 m & phân khu 4 dây chuyền sản xuất
      for (const yPos of [22, 26, 4.5, 43.5]) {
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(width - 4, 0.2), lineMat);
        strip.rotation.x = -Math.PI / 2;
        strip.position.set(width / 2, 0.02, yPos);
        this.envGroup.add(strip);
      }
      // Sàn xanh epoxy nhẹ dưới 4 dây chuyền sản xuất
      const zoneMat = new THREE.MeshBasicMaterial({ color: 0x0f766e, transparent: true, opacity: 0.14 });
      for (const ly of [9, 17, 31, 39]) {
        const pad = new THREE.Mesh(new THREE.PlaneGeometry(63, 5.2), zoneMat);
        pad.rotation.x = -Math.PI / 2;
        pad.position.set(39, 0.012, ly);
        this.envGroup.add(pad);
      }
      for (const [txt, x, z] of [
        ['Dây chuyền 1–2 (Nhịp Nam)', 26, 13],
        ['Dây chuyền 3–4 (Nhịp Bắc)', 26, 35],
        ['Khu kệ vật tư', 81, 24],
      ] as [string, number, number][]) {
        const lbl = makeLabelSprite(txt, {
          bg: 'rgba(15, 23, 42, 0.8)',
          border: '#38bdf8',
          color: '#e0f2fe',
          fontSize: 26,
          scale: 2.2,
        });
        lbl.position.set(x, 0.7, z);
        this.labelsGroup.add(lbl);
      }
    } else if (scenario === 'port') {
      for (const yPos of [55, 76, 96, 117]) {
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(width - 10, 0.55), lineMat);
        strip.rotation.x = -Math.PI / 2;
        strip.position.set(width / 2, 0.04, yPos);
        this.envGroup.add(strip);
      }
      const sea = new THREE.Mesh(
        new THREE.PlaneGeometry(width + 60, 40),
        new THREE.MeshStandardMaterial({ color: 0x0c4a6e, roughness: 0.25, metalness: 0.4 })
      );
      sea.rotation.x = -Math.PI / 2;
      sea.position.set(width / 2, -0.4, -20);
      this.envGroup.add(sea);

      for (const [txt, x, z] of [
        ['Lối xe 25 m #1', 150, 65.5],
        ['Lối xe 25 m #2', 150, 106.5],
      ] as [string, number, number][]) {
        const lbl = makeLabelSprite(txt, {
          bg: 'rgba(15, 23, 42, 0.8)',
          border: '#f59e0b',
          color: '#fef3c7',
          fontSize: 34,
          scale: 5.5,
        });
        lbl.position.set(x, 2.5, z);
        this.labelsGroup.add(lbl);
      }
    }

    if (!outdoor) {
      const boxEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(width, height, depth));
      const lines = new THREE.LineSegments(
        boxEdges,
        new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.65 })
      );
      lines.position.set(width / 2, height / 2, depth / 2);
      this.wallsGroup.add(lines);

      const mountWall = new THREE.Mesh(
        new THREE.PlaneGeometry(width, height),
        new THREE.MeshStandardMaterial({
          color: 0x0f172a,
          transparent: true,
          opacity: 0.25,
          side: THREE.DoubleSide,
          roughness: 0.9,
          clippingPlanes: [this.clipPlane],
        })
      );
      mountWall.position.set(width / 2, height / 2, 0);
      this.wallsGroup.add(mountWall);

      const trussMat = new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.4 });
      const stepX = scenario === 'factory' ? 12 : 10;
      for (let x = stepX; x < width; x += stepX) {
        const g = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(x, height, 0),
          new THREE.Vector3(x, height, depth),
        ]);
        this.wallsGroup.add(new THREE.Line(g, trussMat));
      }
    } else {
      const borderPts = [
        new THREE.Vector3(0, 0.1, 0),
        new THREE.Vector3(width, 0.1, 0),
        new THREE.Vector3(width, 0.1, depth),
        new THREE.Vector3(0, 0.1, depth),
        new THREE.Vector3(0, 0.1, 0),
      ];
      this.wallsGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(borderPts),
          new THREE.LineBasicMaterial({ color: 0x64748b })
        )
      );
    }
  }

  public rebuildObjects(objects: SceneBoxObject[], selectedIds: Set<string>): void {
    while (this.objectsGroup.children.length) {
      this.objectsGroup.remove(this.objectsGroup.children[0]);
    }
    this.objectHandles.clear();
    this.robotArms = [];
    this.conveyorItems = [];
    this.craneTrolleys = [];

    const clip = [this.clipPlane];
    const beamMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45, metalness: 0.35, clippingPlanes: clip });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.65, clippingPlanes: clip });
    const craneMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.4, metalness: 0.55, clippingPlanes: clip });
    const cncShellMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.65, clippingPlanes: clip });
    const cncAccentMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.35, metalness: 0.4, clippingPlanes: clip });
    const cncGlassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.38, roughness: 0.15, clippingPlanes: clip });
    const hmiMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const greenLed = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    const robotOrange = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.35, metalness: 0.5, clippingPlanes: clip });
    const convBeltMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85, metalness: 0.15, clippingPlanes: clip });
    const convFrameMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5, metalness: 0.7, clippingPlanes: clip });
    const partMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.4, metalness: 0.3, clippingPlanes: clip });
    const containerPalette = [0x0369a1, 0xb91c1c, 0x0f766e, 0xc2410c, 0x4338ca, 0x15803d];

    let cIdx = 0;
    let armIdx = 0;
    let craneIdx = 0;

    for (const obj of objects) {
      const g = new THREE.Group();
      g.name = `object:${obj.id}`;
      g.userData = { entityType: 'object', entityId: obj.id };

      const [tx, ty, tz] = physToThree(obj.x, obj.y, obj.z + obj.height / 2);
      g.position.set(tx, ty, tz);
      g.rotation.y = THREE.MathUtils.degToRad(-obj.rotZDeg);

      const isSel = selectedIds.has(obj.id);

      if (obj.kind === 'rack') {
        const hitBox = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, obj.height, obj.depth),
          new THREE.MeshStandardMaterial({
            color: this.showCargo ? 0x8b6f4e : 0x334155,
            roughness: 0.85,
            metalness: 0.1,
            transparent: !this.showCargo,
            opacity: this.showCargo ? 0.88 : 0.25,
            clippingPlanes: clip,
          })
        );
        hitBox.castShadow = true;
        hitBox.receiveShadow = true;
        hitBox.userData = { entityType: 'object', entityId: obj.id };
        g.add(hitBox);

        for (const f of [-0.36, -0.12, 0.12, 0.36]) {
          const barL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, obj.depth + 0.04), beamMat);
          barL.position.set(-obj.width / 2, f * obj.height, 0);
          const barR = barL.clone();
          barR.position.x = obj.width / 2;
          g.add(barL, barR);
        }
        const postCount = Math.max(2, Math.round(obj.depth / 5.5) + 1);
        for (let i = 0; i < postCount; i++) {
          const pz = -obj.depth / 2 + (obj.depth * i) / (postCount - 1);
          const pL = new THREE.Mesh(new THREE.BoxGeometry(0.11, obj.height + 0.05, 0.11), postMat);
          pL.position.set(-obj.width / 2, 0, pz);
          const pR = pL.clone();
          pR.position.x = obj.width / 2;
          g.add(pL, pR);
        }
      } else if (obj.kind === 'machine') {
        // Máy CNC công nghiệp chi tiết: thân máy + cửa kính trượt + màn hình HMI + đèn tháp xanh
        const base = new THREE.Mesh(new THREE.BoxGeometry(obj.width, obj.height * 0.86, obj.depth), cncShellMat);
        base.position.y = -obj.height * 0.07;
        base.castShadow = true;
        base.userData = { entityType: 'object', entityId: obj.id };

        const cap = new THREE.Mesh(new THREE.BoxGeometry(obj.width + 0.06, obj.height * 0.14, obj.depth + 0.06), cncAccentMat);
        cap.position.y = obj.height * 0.43;

        const win = new THREE.Mesh(new THREE.BoxGeometry(obj.width * 0.52, obj.height * 0.46, 0.08), cncGlassMat);
        win.position.set(-obj.width * 0.1, 0.05, obj.depth / 2 + 0.02);

        const hmi = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.34, 0.08), hmiMat);
        hmi.position.set(obj.width * 0.34, 0.2, obj.depth / 2 + 0.03);

        const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.28, 10), greenLed);
        beacon.position.set(obj.width * 0.38, obj.height * 0.56, 0);

        g.add(base, cap, win, hmi, beacon);
      } else if (obj.kind === 'robot_cell') {
        // Lồng Robot hàn công nghiệp: hàng rào lưới an toàn + bàn gá + cánh tay robot 6 trục xoay + tia lửa hàn
        const cage = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(obj.width, obj.height, obj.depth)),
          new THREE.LineBasicMaterial({ color: 0xfacc15 })
        );
        const core = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, obj.height, obj.depth),
          new THREE.MeshStandardMaterial({
            color: 0xf59e0b,
            transparent: true,
            opacity: 0.08,
            clippingPlanes: clip,
          })
        );
        core.userData = { entityType: 'object', entityId: obj.id };

        // 4 trụ góc vàng an toàn
        for (const sx of [-obj.width / 2, obj.width / 2]) {
          for (const sz of [-obj.depth / 2, obj.depth / 2]) {
            const p = new THREE.Mesh(new THREE.BoxGeometry(0.12, obj.height, 0.12), craneMat);
            p.position.set(sx, 0, sz);
            g.add(p);
          }
        }

        // Bệ robot + cánh tay robot 6 trục hoạt ảnh
        const floorY = -obj.height / 2;
        const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.52, 0.45, 14), postMat);
        pedestal.position.set(-0.5, floorY + 0.22, 0);

        const turret = new THREE.Group();
        turret.position.set(-0.5, floorY + 0.45, 0);

        const shoulder = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.42), robotOrange);
        shoulder.position.y = 0.2;
        turret.add(shoulder);

        const upperArm = new THREE.Group();
        upperArm.position.set(0, 0.35, 0);
        const link1 = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.15, 0.24), robotOrange);
        link1.position.set(0.25, 0.5, 0);
        link1.rotation.z = -0.35;
        const link2 = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.18, 0.18), robotOrange);
        link2.position.set(0.95, 0.92, 0);
        link2.rotation.z = -0.25;
        const spark = new THREE.Mesh(
          new THREE.SphereGeometry(0.18, 10, 10),
          new THREE.MeshBasicMaterial({ color: 0x7dd3fc })
        );
        spark.position.set(1.45, 0.78, 0);
        upperArm.add(link1, link2, spark);
        turret.add(upperArm);

        // Bàn gá phôi đối diện robot
        const jig = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.85, 1.4), convFrameMat);
        jig.position.set(0.95, floorY + 0.42, 0);

        this.robotArms.push({ turret, upperArm, spark, phase: armIdx++ * 1.4 });
        g.add(core, cage, pedestal, turret, jig);
      } else if (obj.kind === 'conveyor') {
        // Băng tải chi tiết + các kiện linh kiện chạy liên tục trên băng
        const frame = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, 0.22, obj.depth),
          convFrameMat
        );
        frame.position.y = obj.height / 2 - 0.18;
        frame.userData = { entityType: 'object', entityId: obj.id };

        const belt = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width - 0.1, 0.08, obj.depth - 0.16),
          convBeltMat
        );
        belt.position.y = obj.height / 2 - 0.04;
        g.add(frame, belt);

        // Chân đỡ băng tải
        const legs = Math.max(3, Math.round(obj.width / 3.5));
        for (let i = 0; i < legs; i++) {
          const lx = -obj.width / 2 + 0.5 + ((obj.width - 1) * i) / (legs - 1);
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.12, obj.height - 0.2, obj.depth - 0.1), postMat);
          leg.position.set(lx, -0.1, 0);
          g.add(leg);
        }

        // 5 sản phẩm chạy trên băng tải
        const itemCount = 5;
        for (let k = 0; k < itemCount; k++) {
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.36, 0.65), k % 2 === 0 ? partMat : beamMat);
          const startX = -obj.width / 2 + ((obj.width * k) / itemCount);
          box.position.set(startX, obj.height / 2 + 0.18, 0);
          g.add(box);
          this.conveyorItems.push({ mesh: box, halfLen: obj.width / 2 - 0.4, speed: 1.8 });
        }
      } else if (obj.kind === 'crane') {
        // Cầu trục dầm đôi + xe con + cáp & móc cẩu di chuyển qua lại
        for (const ox of [-0.45, 0.45]) {
          const girder = new THREE.Mesh(new THREE.BoxGeometry(0.42, obj.height * 0.72, obj.depth), craneMat);
          girder.position.x = ox;
          girder.userData = { entityType: 'object', entityId: obj.id };
          g.add(girder);
        }
        const trolley = new THREE.Group();
        const car = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 1.6), postMat);
        car.position.y = 0.25;
        const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 3.2, 6), postMat);
        cable.position.y = -1.6;
        const hook = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, 0.45), craneMat);
        hook.position.y = -3.2;
        trolley.add(car, cable, hook);
        g.add(trolley);
        this.craneTrolleys.push({ trolley, halfSpan: obj.depth / 2 - 2.2, phase: craneIdx++ * 2.1 });
      } else if (obj.kind === 'container') {
        const col = containerPalette[cIdx++ % containerPalette.length];
        const block = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, obj.height, obj.depth),
          new THREE.MeshStandardMaterial({
            color: col,
            roughness: 0.6,
            metalness: 0.45,
            clippingPlanes: clip,
          })
        );
        block.castShadow = true;
        block.receiveShadow = true;
        block.userData = { entityType: 'object', entityId: obj.id };
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(obj.width + 0.1, obj.height + 0.1, obj.depth + 0.1)),
          new THREE.LineBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.55 })
        );
        g.add(block, edges);
      } else if (obj.kind === 'light_pole') {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.45, obj.height, 10), postMat);
        pole.userData = { entityType: 'object', entityId: obj.id };
        const head = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.6, 1.2), new THREE.MeshBasicMaterial({ color: 0xfef08a }));
        head.position.y = obj.height / 2;
        g.add(pole, head);
      } else if (obj.kind === 'rtg') {
        const legH = obj.height;
        for (const sx of [-obj.width / 2 + 0.6, obj.width / 2 - 0.6]) {
          for (const sz of [-obj.depth / 2 + 0.6, obj.depth / 2 - 0.6]) {
            const leg = new THREE.Mesh(new THREE.BoxGeometry(1.1, legH, 1.1), craneMat);
            leg.position.set(sx, 0, sz);
            leg.userData = { entityType: 'object', entityId: obj.id };
            g.add(leg);
          }
        }
        const topBeam = new THREE.Mesh(new THREE.BoxGeometry(obj.width, 2.2, obj.depth), craneMat);
        topBeam.position.y = legH / 2 - 1.1;
        topBeam.userData = { entityType: 'object', entityId: obj.id };
        g.add(topBeam);
      } else {
        const matSpec = MATERIALS[obj.material] ?? MATERIALS.concrete;
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, obj.height, obj.depth),
          new THREE.MeshStandardMaterial({
            color: matSpec.color,
            roughness: 0.6,
            metalness: obj.material === 'steel' ? 0.65 : 0.15,
            transparent: obj.material === 'glass',
            opacity: obj.material === 'glass' ? 0.45 : 0.95,
            clippingPlanes: clip,
          })
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData = { entityType: 'object', entityId: obj.id };
        g.add(mesh);
      }

      if (isSel) {
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(obj.width + 0.25, obj.height + 0.25, obj.depth + 0.25)),
          new THREE.LineBasicMaterial({ color: 0xfacc15 })
        );
        g.add(outline);
      }

      this.objectsGroup.add(g);
      this.objectHandles.set(obj.id, g);
    }
  }

  /** Cập nhật chuyển động sinh động cho dây chuyền sản xuất (robot hàn, băng tải, cầu trục) */
  public updateAnimations(dtSec: number, paused: boolean): void {
    if (paused) return;
    this.animTime += dtSec;

    for (const arm of this.robotArms) {
      const t = this.animTime * 1.4 + arm.phase;
      arm.turret.rotation.y = Math.sin(t) * 0.55;
      arm.upperArm.rotation.z = Math.sin(t * 2) * 0.14;
      // Tia lửa hàn nhấp nháy khi đầu mỏ hạ thấp
      arm.spark.visible = Math.sin(t * 9) > 0.35;
    }

    for (const item of this.conveyorItems) {
      item.mesh.position.x += item.speed * dtSec;
      if (item.mesh.position.x > item.halfLen) {
        item.mesh.position.x = -item.halfLen;
      }
    }

    for (const cr of this.craneTrolleys) {
      cr.trolley.position.z = Math.sin(this.animTime * 0.35 + cr.phase) * cr.halfSpan;
    }
  }

  public showMeasure(p1: [number, number, number] | null, p2: [number, number, number] | null): void {
    while (this.measureGroup.children.length) this.measureGroup.remove(this.measureGroup.children[0]);
    if (!p1) return;

    const mkDot = (p: [number, number, number]) => {
      const [x, y, z] = physToThree(p[0], p[1], p[2] + 0.25);
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.35, 14, 14),
        new THREE.MeshBasicMaterial({ color: 0xf43f5e })
      );
      m.position.set(x, y, z);
      return m;
    };

    this.measureGroup.add(mkDot(p1));
    if (!p2) return;
    this.measureGroup.add(mkDot(p2));

    const v1 = new THREE.Vector3(...physToThree(p1[0], p1[1], p1[2] + 0.25));
    const v2 = new THREE.Vector3(...physToThree(p2[0], p2[1], p2[2] + 0.25));
    this.measureGroup.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([v1, v2]),
        new THREE.LineBasicMaterial({ color: 0xf43f5e })
      )
    );

    const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const lbl = makeLabelSprite(`${dist.toFixed(2)} m`, {
      bg: 'rgba(136, 19, 55, 0.92)',
      border: '#fb7185',
      color: '#ffe4e6',
      fontSize: 32,
      scale: 2.5,
    });
    lbl.position.copy(v1).add(v2).multiplyScalar(0.5).add(new THREE.Vector3(0, 1.2, 0));
    this.measureGroup.add(lbl);
  }
}
