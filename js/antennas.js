import * as THREE from 'three';
import { AISLEBEAM_NODES, CEILING_NODES, WAREHOUSE, RF_PARAMS, physToThree } from './config.js';
import { makeTextSprite } from './warehouse.js';

/** Tạo texture mặt trước mảng anten 2×8 patch dual-pol ±45° */
function createArrayFaceTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');

  // Nền tấm phản xạ
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Viền phát sáng nhẹ
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);

  // 2 hàng × 8 cột patch đồng
  const cols = 8;
  const rows = 2;
  const marginX = 24;
  const marginY = 22;
  const stepX = (canvas.width - marginX * 2) / cols;
  const stepY = (canvas.height - marginY * 2) / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = marginX + (c + 0.5) * stepX;
      const cy = marginY + (r + 0.5) * stepY;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.fillStyle = '#d97706';
      ctx.fillRect(-16, -16, 32, 32);
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 2;
      ctx.strokeRect(-16, -16, 32, 32);
      // Ký hiệu dual-pol ±45°
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-10, -10);
      ctx.lineTo(10, 10);
      ctx.moveTo(10, -10);
      ctx.lineTo(-10, 10);
      ctx.stroke();
      ctx.restore();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Dựng 3 nút AisleBeam trên tường đầu dãy kệ (cao 9.5 m, chúc 25°)
 * và 3 small cell trần (y = 19 m, cao 9.5 m)
 */
export function buildAntennas(scene) {
  const aislebeamGroup = new THREE.Group();
  aislebeamGroup.name = 'AisleBeamNodes';

  const ceilingGroup = new THREE.Group();
  ceilingGroup.name = 'CeilingNodes';

  const boresightGroup = new THREE.Group();
  boresightGroup.name = 'BoresightRays';

  const labelsGroup = new THREE.Group();
  labelsGroup.name = 'AntennaLabels';

  const arrayTex = createArrayFaceTexture();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.35,
    metalness: 0.7,
  });
  const faceMat = new THREE.MeshStandardMaterial({
    map: arrayTex,
    roughness: 0.35,
    metalness: 0.4,
    emissive: new THREE.Color(0x083344),
    emissiveIntensity: 0.5,
  });
  const bracketMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.5,
    metalness: 0.8,
  });

  // Kích thước hiển thị trực quan của hộp mảng 2×8 (phóng nhẹ so với 0.35m thật để dễ nhìn từ xa)
  const panelW = 1.55;
  const panelH = 0.52;
  const panelD = 0.22;
  const panelMats = [bodyMat, bodyMat, bodyMat, bodyMat, faceMat, bodyMat]; // +Z là mặt trước

  const rayMat = new THREE.LineDashedMaterial({
    color: 0x22d3ee,
    dashSize: 0.9,
    gapSize: 0.45,
    transparent: true,
    opacity: 0.85,
  });
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.65,
  });

  // --- 3 nút AisleBeam ---
  AISLEBEAM_NODES.forEach((node) => {
    const pos = physToThree(node.x, node.y, node.z);
    const holder = new THREE.Group();
    holder.position.set(pos.x, pos.y, pos.z);

    // Giá đỡ nối vào tường y = 0
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.38), bracketMat);
    arm.position.set(0, 0, -0.18);
    holder.add(arm);

    // Thân mảng anten chúc xuống 25° (+rotation.x đưa trục +Z xuống dưới theo -Y)
    const panel = new THREE.Mesh(new THREE.BoxGeometry(panelW, panelH, panelD), panelMats);
    panel.rotation.x = THREE.MathUtils.degToRad(node.tiltDeg);
    panel.castShadow = true;
    holder.add(panel);

    // Đèn LED trạng thái
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee })
    );
    led.position.set(panelW / 2 + 0.14, 0, 0);
    holder.add(led);

    aislebeamGroup.add(holder);

    // Tia boresight chúc 25° chạm cao độ anten AGV (0.5 m)
    const tiltRad = THREE.MathUtils.degToRad(node.tiltDeg);
    const dropZ = node.z - RF_PARAMS.agvAntennaHeight;
    const hitY = node.y + dropZ / Math.tan(tiltRad);
    const startVec = new THREE.Vector3(pos.x, pos.y, pos.z);
    const endVec = new THREE.Vector3(node.x, RF_PARAMS.agvAntennaHeight, hitY);

    const lineGeo = new THREE.BufferGeometry().setFromPoints([startVec, endVec]);
    const rayLine = new THREE.Line(lineGeo, rayMat);
    rayLine.computeLineDistances();
    boresightGroup.add(rayLine);

    // Vòng mục tiêu tại điểm chạm boresight trên lối đi
    const targetRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.65, 28), ringMat);
    targetRing.rotation.x = -Math.PI / 2;
    targetRing.position.set(node.x, 0.04, hitY);
    boresightGroup.add(targetRing);

    // Nhãn nổi
    const label = makeTextSprite(`${node.id} (${node.x}m)`, {
      bg: 'rgba(8, 51, 68, 0.9)',
      border: '#22d3ee',
      color: '#cffafe',
      fontSize: 30,
      scale: 2.3,
    });
    label.position.set(pos.x, pos.y + 1.05, pos.z + 0.2);
    label.userData.groupType = 'aislebeam';
    labelsGroup.add(label);
  });

  // --- 3 Small Cell gắn trần ---
  const domeMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.3,
    metalness: 0.15,
  });
  const scGlowMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
  const scRayMat = new THREE.LineDashedMaterial({
    color: 0xf97316,
    dashSize: 0.6,
    gapSize: 0.5,
    transparent: true,
    opacity: 0.7,
  });
  const scRingMat = new THREE.MeshBasicMaterial({
    color: 0xf97316,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.45,
  });

  CEILING_NODES.forEach((node) => {
    const pos = physToThree(node.x, node.y, node.z);
    const holder = new THREE.Group();
    holder.position.set(pos.x, pos.y, pos.z);

    // Ty treo lên trần z = 10 m
    const rodLen = WAREHOUSE.height - node.z;
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, rodLen, 10), bracketMat);
    rod.position.set(0, rodLen / 2, 0);
    holder.add(rod);

    // Vỏ AP dome
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.18, 24), domeMat);
    holder.add(base);

    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.045, 10, 28), scGlowMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.06;
    holder.add(ring);

    // Tia chiếu thẳng xuống sàn
    const vLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -0.1, 0),
      new THREE.Vector3(0, -node.z + 0.05, 0),
    ]);
    const vLine = new THREE.Line(vLineGeo, scRayMat);
    vLine.computeLineDistances();
    holder.add(vLine);

    // Vòng phủ tượng trưng trên sàn
    const floorRing = new THREE.Mesh(new THREE.RingGeometry(1.1, 1.35, 32), scRingMat);
    floorRing.rotation.x = -Math.PI / 2;
    floorRing.position.set(0, -node.z + 0.04, 0);
    holder.add(floorRing);

    ceilingGroup.add(holder);

    // Nhãn nổi
    const label = makeTextSprite(`${node.id} (trần)`, {
      bg: 'rgba(67, 20, 7, 0.9)',
      border: '#f97316',
      color: '#ffedd5',
      fontSize: 30,
      scale: 2.2,
    });
    label.position.set(pos.x, pos.y + 1.1, pos.z);
    label.userData.groupType = 'ceiling';
    labelsGroup.add(label);
  });

  scene.add(aislebeamGroup, ceilingGroup, boresightGroup, labelsGroup);

  return { aislebeamGroup, ceilingGroup, boresightGroup, labelsGroup };
}
