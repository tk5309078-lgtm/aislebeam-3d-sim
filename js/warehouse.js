import * as THREE from 'three';
import { WAREHOUSE, RACKS } from './config.js';

/** Tạo sprite chữ sắc nét từ Canvas2D */
export function makeTextSprite(text, {
  bg = 'rgba(15, 23, 42, 0.85)',
  border = '#38bdf8',
  color = '#f8fafc',
  fontSize = 36,
  scale = 2.4,
} = {}) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
  const textW = ctx.measureText(text).width;
  const padX = 20;
  const padY = 12;
  canvas.width = Math.ceil(textW + padX * 2);
  canvas.height = Math.ceil(fontSize + padY * 2);

  // Vẽ khung bo góc
  const r = 14;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, r);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = border;
  ctx.stroke();

  // Vẽ chữ
  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const sprite = new THREE.Sprite(mat);
  const aspect = canvas.width / canvas.height;
  sprite.scale.set(scale * aspect * 0.45, scale * 0.45, 1);
  sprite.renderOrder = 20;
  return sprite;
}

/** Tạo texture sàn bê tông có lưới nhẹ */
function createConcreteTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, size, size);

  // Nhiễu hạt nhẹ giống bê tông
  for (let i = 0; i < 6000; i++) {
    const x = (i * 73) % size;
    const y = (i * 137 + Math.floor(i / 7) * 19) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Lưới ô bê tông
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(WAREHOUSE.width / 4, WAREHOUSE.depth / 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Bộ sinh số giả ngẫu nhiên cố định để hàng trên kệ luôn đồng nhất */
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

/**
 * Dựng toàn bộ nhà kho 60 × 40 × 10 m, 12 dãy kệ, 11 lối đi
 * Trả về các group để main.js bật/tắt linh hoạt
 */
export function buildWarehouse(scene) {
  const root = new THREE.Group();
  root.name = 'Warehouse';

  const wallsGroup = new THREE.Group();
  const cargoGroup = new THREE.Group();
  const labelsGroup = new THREE.Group();

  // 1. Sàn bê tông (X: 0..60, Z_3d(Y_phys): 0..40)
  const floorGeo = new THREE.PlaneGeometry(WAREHOUSE.width, WAREHOUSE.depth);
  const floorMat = new THREE.MeshStandardMaterial({
    map: createConcreteTexture(),
    roughness: 0.88,
    metalness: 0.08,
  });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(WAREHOUSE.width / 2, 0, WAREHOUSE.depth / 2);
  floor.receiveShadow = true;
  root.add(floor);

  // Vạch kẻ an toàn cho 11 lối đi và hành lang đầu/cuối
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xeab308, transparent: true, opacity: 0.45 });
  const corridorLineGeo = new THREE.PlaneGeometry(WAREHOUSE.width - 2, 0.12);
  for (const yPos of [RACKS.yStart - 0.35, RACKS.yEnd + 0.35]) {
    const line = new THREE.Mesh(corridorLineGeo, lineMat);
    line.rotation.x = -Math.PI / 2;
    line.position.set(WAREHOUSE.width / 2, 0.015, yPos);
    root.add(line);
  }

  // Đánh số 11 lối đi ở hành lang trước (y = 3.2 m)
  const aisleStripGeo = new THREE.PlaneGeometry(RACKS.aisleWidth - 0.4, RACKS.yEnd - RACKS.yStart);
  const aisleStripMat = new THREE.MeshBasicMaterial({
    color: 0x0f172a,
    transparent: true,
    opacity: 0.28,
  });

  for (let i = 0; i < RACKS.count - 1; i++) {
    const aisleCenterX = RACKS.xStart + i * RACKS.xStep + RACKS.width + RACKS.aisleWidth / 2;
    const strip = new THREE.Mesh(aisleStripGeo, aisleStripMat);
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(aisleCenterX, 0.01, (RACKS.yStart + RACKS.yEnd) / 2);
    root.add(strip);

    const lbl = makeTextSprite(`L${i + 1}`, {
      bg: 'rgba(15, 23, 42, 0.72)',
      border: 'rgba(148, 163, 184, 0.5)',
      color: '#cbd5e1',
      fontSize: 28,
      scale: 1.5,
    });
    lbl.position.set(aisleCenterX, 0.55, RACKS.yStart - 1.6);
    labelsGroup.add(lbl);
  }

  // 2. 12 dãy kệ kim loại (1.2 × 28 × 8 m) bằng InstancedMesh để đạt 60 FPS
  const rackLen = RACKS.yEnd - RACKS.yStart; // 28 m
  const baysPerRack = 10; // mỗi khoang 2.8 m
  const bayLen = rackLen / baysPerRack;
  const shelfLevels = [0.25, 2.2, 4.15, 6.1, 7.85]; // 5 tầng (đỉnh 8 m)

  // Trụ đứng (uprights): mỗi dãy 2 hàng × (baysPerRack + 1) trụ
  const totalUprights = RACKS.count * 2 * (baysPerRack + 1);
  const uprightGeo = new THREE.BoxGeometry(0.11, RACKS.height, 0.11);
  const uprightMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.5,
    metalness: 0.65,
  });
  const uprightInst = new THREE.InstancedMesh(uprightGeo, uprightMat, totalUprights);
  uprightInst.castShadow = true;
  uprightInst.receiveShadow = true;

  // Thanh ngang cam (crossbeams): mỗi dãy 2 mặt × 5 tầng
  const totalBeams = RACKS.count * 2 * shelfLevels.length;
  const beamGeo = new THREE.BoxGeometry(0.08, 0.14, rackLen);
  const beamMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.45,
    metalness: 0.35,
  });
  const beamInst = new THREE.InstancedMesh(beamGeo, beamMat, totalBeams);

  // Sàn đợt kệ (decking): mỗi dãy × 5 tầng
  const totalDecks = RACKS.count * shelfLevels.length;
  const deckGeo = new THREE.BoxGeometry(RACKS.width - 0.06, 0.06, rackLen - 0.06);
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.7,
    metalness: 0.4,
  });
  const deckInst = new THREE.InstancedMesh(deckGeo, deckMat, totalDecks);

  // Hàng hoá trên kệ (pallet boxes)
  const rand = mulberry32(202612);
  const cargoTransforms = [];
  const cargoColors = [];
  const palette = [
    new THREE.Color(0x9a7b56), // thùng carton nâu
    new THREE.Color(0xb48a5a), // thùng carton sáng
    new THREE.Color(0x64748b), // kiện công nghiệp xám
    new THREE.Color(0x475569), // kiện tối
    new THREE.Color(0x3b82f6).multiplyScalar(0.55), // thùng xanh công nghiệp
  ];

  const dummy = new THREE.Object3D();
  let uIdx = 0;
  let bIdx = 0;
  let dIdx = 0;

  for (let r = 0; r < RACKS.count; r++) {
    const x0 = RACKS.xStart + r * RACKS.xStep;
    const xCenter = x0 + RACKS.width / 2;
    const yCenter = (RACKS.yStart + RACKS.yEnd) / 2;

    // Trụ đứng
    for (let b = 0; b <= baysPerRack; b++) {
      const zPos = RACKS.yStart + b * bayLen;
      for (const xSide of [x0 + 0.06, x0 + RACKS.width - 0.06]) {
        dummy.position.set(xSide, RACKS.height / 2, zPos);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        uprightInst.setMatrixAt(uIdx++, dummy.matrix);
      }
    }

    // Thanh ngang & đợt kệ
    for (const h of shelfLevels) {
      for (const xSide of [x0 + 0.04, x0 + RACKS.width - 0.04]) {
        dummy.position.set(xSide, h, yCenter);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        beamInst.setMatrixAt(bIdx++, dummy.matrix);
      }
      dummy.position.set(xCenter, h - 0.04, yCenter);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      deckInst.setMatrixAt(dIdx++, dummy.matrix);
    }

    // Kiện hàng trên 4 tầng (trừ nóc 7.85)
    for (let lvl = 0; lvl < shelfLevels.length - 1; lvl++) {
      const baseY = shelfLevels[lvl] + 0.05;
      const maxH = shelfLevels[lvl + 1] - shelfLevels[lvl] - 0.25;
      for (let b = 0; b < baysPerRack; b++) {
        if (rand() < 0.14) continue; // chừa vài ô trống tự nhiên
        const subBoxes = rand() < 0.55 ? 2 : 1;
        for (let s = 0; s < subBoxes; s++) {
          const w = RACKS.width * (0.76 + rand() * 0.16);
          const d = (bayLen / subBoxes) * (0.72 + rand() * 0.18);
          const h = maxH * (0.55 + rand() * 0.38);
          const zBayStart = RACKS.yStart + b * bayLen;
          const zPos = zBayStart + (s + 0.5) * (bayLen / subBoxes);
          cargoTransforms.push({ x: xCenter, y: baseY + h / 2, z: zPos, w, h, d });
          cargoColors.push(palette[Math.floor(rand() * palette.length)]);
        }
      }
    }
  }

  root.add(uprightInst, beamInst, deckInst);

  // InstancedMesh cho hàng hoá
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const boxMat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 });
  const cargoInst = new THREE.InstancedMesh(boxGeo, boxMat, cargoTransforms.length);
  cargoInst.castShadow = true;
  cargoInst.receiveShadow = true;
  cargoTransforms.forEach((c, idx) => {
    dummy.position.set(c.x, c.y, c.z);
    dummy.scale.set(c.w, c.h, c.d);
    dummy.updateMatrix();
    cargoInst.setMatrixAt(idx, dummy.matrix);
    cargoInst.setColorAt(idx, cargoColors[idx]);
  });
  cargoGroup.add(cargoInst);
  root.add(cargoGroup);

  // 3. Khung tường & trần kho 60 × 40 × 10 m
  const wallBoxGeo = new THREE.BoxGeometry(WAREHOUSE.width, WAREHOUSE.height, WAREHOUSE.depth);
  const wallEdges = new THREE.EdgesGeometry(wallBoxGeo);
  const wallLines = new THREE.LineSegments(
    wallEdges,
    new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.65 })
  );
  wallLines.position.set(WAREHOUSE.width / 2, WAREHOUSE.height / 2, WAREHOUSE.depth / 2);
  wallsGroup.add(wallLines);

  // Tường gắn AisleBeam (y = 0 -> Z_3d = 0) bán trong suốt màu xanh đậm để dễ định hướng
  const mountWallGeo = new THREE.PlaneGeometry(WAREHOUSE.width, WAREHOUSE.height);
  const mountWallMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    transparent: true,
    opacity: 0.32,
    side: THREE.DoubleSide,
    roughness: 0.9,
  });
  const mountWall = new THREE.Mesh(mountWallGeo, mountWallMat);
  mountWall.position.set(WAREHOUSE.width / 2, WAREHOUSE.height / 2, 0);
  wallsGroup.add(mountWall);

  // Dầm trần ngang tượng trưng (mỗi 10 m theo X)
  const trussMat = new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.45 });
  for (let x = 10; x < WAREHOUSE.width; x += 10) {
    const pts = [
      new THREE.Vector3(x, WAREHOUSE.height, 0),
      new THREE.Vector3(x, WAREHOUSE.height, WAREHOUSE.depth),
    ];
    wallsGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), trussMat));
  }

  root.add(wallsGroup);
  root.add(labelsGroup);
  scene.add(root);

  return { root, wallsGroup, cargoGroup, labelsGroup };
}
