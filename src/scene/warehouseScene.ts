import * as THREE from 'three';
import { MATERIALS, physToThree, WAREHOUSE } from '../config';
import type { SceneBoxObject } from '../types';
import { makeLabelSprite } from './antennaVisuals';

function createConcreteTexture(w: number, d: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4500; i++) {
    const x = (i * 73) % size;
    const y = (i * 137 + Math.floor(i / 7) * 19) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.055)';
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(w / 4, d / 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class WarehouseSceneManager {
  public readonly root = new THREE.Group();
  public readonly floorMesh: THREE.Mesh;
  public readonly wallsGroup = new THREE.Group();
  public readonly objectsGroup = new THREE.Group();
  public readonly labelsGroup = new THREE.Group();
  public readonly objectHandles = new Map<string, THREE.Group>();

  private showCargo = true;

  constructor(scene: THREE.Scene) {
    this.root.name = 'WarehouseRoot';
    this.objectsGroup.name = 'EditableObjects';
    this.wallsGroup.name = 'WallsAndCeiling';
    this.labelsGroup.name = 'AisleLabels';

    // Sàn bê tông 60 × 40 m
    const floorGeo = new THREE.PlaneGeometry(WAREHOUSE.width, WAREHOUSE.depth);
    const floorMat = new THREE.MeshStandardMaterial({
      map: createConcreteTexture(WAREHOUSE.width, WAREHOUSE.depth),
      roughness: 0.88,
      metalness: 0.08,
    });
    this.floorMesh = new THREE.Mesh(floorGeo, floorMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.position.set(WAREHOUSE.width / 2, 0, WAREHOUSE.depth / 2);
    this.floorMesh.receiveShadow = true;
    this.floorMesh.name = 'WarehouseFloor';
    this.root.add(this.floorMesh);

    // Vạch hành lang đầu/cuối (y = 5 m, y = 33 m)
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xeab308, transparent: true, opacity: 0.42 });
    for (const yPos of [4.65, 33.35]) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(WAREHOUSE.width - 2, 0.12), lineMat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(WAREHOUSE.width / 2, 0.015, yPos);
      this.root.add(strip);
    }

    // Nhãn 11 lối đi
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

    // Khung tường & trần 60 × 40 × 10 m
    const boxEdges = new THREE.EdgesGeometry(
      new THREE.BoxGeometry(WAREHOUSE.width, WAREHOUSE.height, WAREHOUSE.depth)
    );
    const lines = new THREE.LineSegments(
      boxEdges,
      new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.65 })
    );
    lines.position.set(WAREHOUSE.width / 2, WAREHOUSE.height / 2, WAREHOUSE.depth / 2);
    this.wallsGroup.add(lines);

    const mountWall = new THREE.Mesh(
      new THREE.PlaneGeometry(WAREHOUSE.width, WAREHOUSE.height),
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        roughness: 0.9,
      })
    );
    mountWall.position.set(WAREHOUSE.width / 2, WAREHOUSE.height / 2, 0);
    this.wallsGroup.add(mountWall);

    const trussMat = new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.4 });
    for (let x = 10; x < WAREHOUSE.width; x += 10) {
      const g = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(x, WAREHOUSE.height, 0),
        new THREE.Vector3(x, WAREHOUSE.height, WAREHOUSE.depth),
      ]);
      this.wallsGroup.add(new THREE.Line(g, trussMat));
    }

    this.root.add(this.wallsGroup, this.objectsGroup, this.labelsGroup);
    scene.add(this.root);
  }

  public setShowCargo(v: boolean): void {
    this.showCargo = v;
  }

  public rebuildObjects(objects: SceneBoxObject[], selectedId: string | null): void {
    while (this.objectsGroup.children.length) {
      this.objectsGroup.remove(this.objectsGroup.children[0]);
    }
    this.objectHandles.clear();

    const beamMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45, metalness: 0.35 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.65 });
    const cargoMat = new THREE.MeshStandardMaterial({ color: 0x9a7b56, roughness: 0.85, metalness: 0.05 });

    for (const obj of objects) {
      const g = new THREE.Group();
      g.name = `object:${obj.id}`;
      g.userData = { entityType: 'object', entityId: obj.id };

      const [tx, ty, tz] = physToThree(obj.x, obj.y, obj.z + obj.height / 2);
      g.position.set(tx, ty, tz);
      g.rotation.y = THREE.MathUtils.degToRad(-obj.rotZDeg);

      const isSel = obj.id === selectedId;

      if (obj.kind === 'rack') {
        // Thân kệ bán trong suốt/lõi hàng để vừa nhẹ vừa dễ chọn bằng raycast
        const hitBox = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, obj.height, obj.depth),
          new THREE.MeshStandardMaterial({
            color: this.showCargo ? 0x8b6f4e : 0x334155,
            roughness: 0.85,
            metalness: 0.1,
            transparent: !this.showCargo,
            opacity: this.showCargo ? 0.88 : 0.25,
          })
        );
        hitBox.castShadow = true;
        hitBox.receiveShadow = true;
        hitBox.userData = { entityType: 'object', entityId: obj.id };
        g.add(hitBox);

        // Thanh ngang cam 4 tầng tạo nét công nghiệp rõ ràng
        const levels = [-0.36, -0.12, 0.12, 0.36];
        for (const f of levels) {
          const barL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, obj.depth + 0.04), beamMat);
          barL.position.set(-obj.width / 2, f * obj.height, 0);
          const barR = barL.clone();
          barR.position.x = obj.width / 2;
          g.add(barL, barR);
        }

        // Trụ đứng ở 2 đầu và giữa kệ
        const postCount = Math.max(2, Math.round(obj.depth / 5.5) + 1);
        for (let i = 0; i < postCount; i++) {
          const pz = -obj.depth / 2 + (obj.depth * i) / (postCount - 1);
          const pL = new THREE.Mesh(new THREE.BoxGeometry(0.11, obj.height + 0.05, 0.11), postMat);
          pL.position.set(-obj.width / 2, 0, pz);
          const pR = pL.clone();
          pR.position.x = obj.width / 2;
          g.add(pL, pR);
        }
      } else {
        const matSpec = MATERIALS[obj.material] ?? MATERIALS.concrete;
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(obj.width, obj.height, obj.depth),
          new THREE.MeshStandardMaterial({
            color: matSpec.color,
            roughness: 0.65,
            metalness: obj.material === 'steel' ? 0.65 : 0.15,
            transparent: obj.material === 'glass',
            opacity: obj.material === 'glass' ? 0.45 : 0.95,
          })
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData = { entityType: 'object', entityId: obj.id };
        g.add(mesh);
      }

      if (isSel) {
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(obj.width + 0.18, obj.height + 0.18, obj.depth + 0.18)),
          new THREE.LineBasicMaterial({ color: 0xfacc15 })
        );
        g.add(outline);
      }

      this.objectsGroup.add(g);
      this.objectHandles.set(obj.id, g);
    }

    void cargoMat;
  }
}
