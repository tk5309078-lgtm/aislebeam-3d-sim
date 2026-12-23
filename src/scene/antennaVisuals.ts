import * as THREE from 'three';
import { ARRAY_SPEC, N_BEAMS, physToThree } from '../config';
import { BUTLER_ANGLES_DEG, gainAisleBeam, getDisplayBeamAngleDeg, makeFrame } from '../rf/pattern';
import type { AntennaNode, CustomHfssPattern, TaperMode } from '../types';

export interface AntennaMeshHandle {
  nodeId: string;
  group: THREE.Group;
  beamMeshes: THREE.Mesh[];
  boresightLine: THREE.Line | null;
}

export function makeLabelSprite(
  text: string,
  {
    bg = 'rgba(15, 23, 42, 0.88)',
    border = '#22d3ee',
    color = '#f8fafc',
    fontSize = 30,
    scale = 2.0,
  } = {}
): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  canvas.width = Math.ceil(w + 34);
  canvas.height = Math.ceil(fontSize + 20);

  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, 12);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = border;
  ctx.stroke();

  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const sp = new THREE.Sprite(mat);
  const aspect = canvas.width / canvas.height;
  sp.scale.set(scale * aspect * 0.42, scale * 0.42, 1);
  sp.renderOrder = 25;
  return sp;
}

function createArrayFaceTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 512, 160);
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, 504, 152);

  const stepX = (512 - 48) / 8;
  const stepY = (160 - 44) / 2;
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 8; c++) {
      const cx = 24 + (c + 0.5) * stepX;
      const cy = 22 + (r + 0.5) * stepY;
      ctx.fillStyle = '#d97706';
      ctx.fillRect(cx - 15, cy - 15, 30, 30);
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 15, cy - 15, 30, 30);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - 9, cy - 9);
      ctx.lineTo(cx + 9, cy + 9);
      ctx.moveTo(cx + 9, cy - 9);
      ctx.lineTo(cx - 9, cy + 9);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBeamLobeGeometry(
  azDeg: number,
  tiltDeg: number,
  beamIdx: number,
  taperMode: TaperMode,
  maxRadius: number,
  customPattern: CustomHfssPattern | null
): THREE.BufferGeometry {
  const fr = makeFrame(azDeg, tiltDeg);
  const nAz = 34;
  const nEl = 18;
  const positions: number[] = [];
  const indices: number[] = [];

  const isReal = Boolean(customPattern && customPattern.beamGainsDb.length >= N_BEAMS);
  const beamDeg = getDisplayBeamAngleDeg(beamIdx, isReal);
  const azMin = Math.max(-88, beamDeg - 38);
  const azMax = Math.min(88, beamDeg + 38);
  const elMin = -48;
  const elMax = 48;

  const minGainDb = -4;
  const maxGainDb = isReal ? 17 : 18;

  for (let ie = 0; ie <= nEl; ie++) {
    const thDeg = elMin + ((elMax - elMin) * ie) / nEl;
    const th = (thDeg * Math.PI) / 180;
    const cosTh = Math.cos(th);
    const sinTh = Math.sin(th);

    for (let ia = 0; ia <= nAz; ia++) {
      const phDeg = azMin + ((azMax - azMin) * ia) / nAz;
      const ph = (phDeg * Math.PI) / 180;
      const xl = cosTh * Math.cos(ph);
      const yl = cosTh * Math.sin(ph);
      const zl = sinTh;

      const dx = xl * fr.n.x + yl * fr.h.x + zl * fr.v.x;
      const dy = xl * fr.n.y + yl * fr.h.y + zl * fr.v.y;
      const dz = xl * fr.n.z + yl * fr.h.z + zl * fr.v.z;

      const gDb = gainAisleBeam(dx, dy, dz, fr, beamIdx, taperMode, customPattern);
      const norm = Math.max(0, (gDb - minGainDb) / (maxGainDb - minGainDb));
      const r = Math.pow(norm, 1.35) * maxRadius;
      positions.push(dx * r, dz * r, dy * r);
    }
  }

  const stride = nAz + 1;
  for (let ie = 0; ie < nEl; ie++) {
    for (let ia = 0; ia < nAz; ia++) {
      const a = ie * stride + ia;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const BEAM_COLORS = [
  0x38bdf8, 0x22d3ee, 0x2dd4bf, 0x34d399,
  0x2dd4bf, 0x22d3ee, 0x38bdf8,
];

export class AntennaVisualManager {
  public readonly root = new THREE.Group();
  public readonly handles = new Map<string, AntennaMeshHandle>();
  private readonly arrayTex = createArrayFaceTexture();
  private showBeams = true;
  private showBoresight = true;
  private showLabels = true;
  private taperMode: TaperMode = 'taperB';
  private outdoor = false;
  private roofHeight = 10;
  private rescueMode = false;
  private customPattern: CustomHfssPattern | null = null;

  constructor(scene: THREE.Scene) {
    this.root.name = 'AntennasRoot';
    scene.add(this.root);
  }

  public setOptions(opts: {
    showBeams?: boolean;
    showBoresight?: boolean;
    showLabels?: boolean;
    taperMode?: TaperMode;
    outdoor?: boolean;
    roofHeight?: number;
    rescueMode?: boolean;
    customPattern?: CustomHfssPattern | null;
  }): void {
    if (opts.showBeams !== undefined) this.showBeams = opts.showBeams;
    if (opts.showBoresight !== undefined) this.showBoresight = opts.showBoresight;
    if (opts.showLabels !== undefined) this.showLabels = opts.showLabels;
    if (opts.taperMode !== undefined) this.taperMode = opts.taperMode;
    if (opts.outdoor !== undefined) this.outdoor = opts.outdoor;
    if (opts.roofHeight !== undefined) this.roofHeight = opts.roofHeight;
    if (opts.rescueMode !== undefined) this.rescueMode = opts.rescueMode;
    if (opts.customPattern !== undefined) this.customPattern = opts.customPattern;
  }

  public rebuild(antennas: AntennaNode[], selectedIds: Set<string>): void {
    while (this.root.children.length) this.root.remove(this.root.children[0]);
    this.handles.clear();

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.7 });
    const faceMat = new THREE.MeshStandardMaterial({
      map: this.arrayTex,
      roughness: 0.35,
      metalness: 0.4,
      emissive: new THREE.Color(0x083344),
      emissiveIntensity: 0.5,
    });
    const bracketMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.5, metalness: 0.75 });
    const domeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3, metalness: 0.15 });
    const scaleFactor = this.outdoor ? 2.6 : 1.0;

    for (const ant of antennas) {
      if (!ant.enabled) continue;
      const g = new THREE.Group();
      g.name = `antenna:${ant.id}`;
      g.userData = { entityType: 'antenna', entityId: ant.id };

      const [tx, ty, tz] = physToThree(ant.x, ant.y, ant.z);
      g.position.set(tx, ty, tz);

      const beamMeshes: THREE.Mesh[] = [];
      let boresightLine: THREE.Line | null = null;
      const isSelected = selectedIds.has(ant.id);

      if (ant.type === 'aislebeam') {
        const panelHolder = new THREE.Group();
        panelHolder.rotation.y = THREE.MathUtils.degToRad(90 - ant.azimuthDeg);

        const panel = new THREE.Mesh(
          new THREE.BoxGeometry(1.55 * scaleFactor, 0.52 * scaleFactor, 0.22 * scaleFactor),
          [bodyMat, bodyMat, bodyMat, bodyMat, faceMat, bodyMat]
        );
        panel.rotation.x = THREE.MathUtils.degToRad(ant.downtiltDeg);
        panel.userData = { entityType: 'antenna', entityId: ant.id };
        panelHolder.add(panel);

        if (isSelected) {
          const selBox = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(1.9 * scaleFactor, 0.85 * scaleFactor, 0.55 * scaleFactor)),
            new THREE.LineBasicMaterial({ color: 0xfacc15 })
          );
          panelHolder.add(selBox);
        }
        g.add(panelHolder);

        if (this.showBeams) {
          const maxR = this.outdoor ? 55 : 16.0;
          for (let b = 0; b < N_BEAMS; b++) {
            const geo = createBeamLobeGeometry(
              ant.azimuthDeg,
              ant.downtiltDeg,
              b,
              this.taperMode,
              maxR,
              this.customPattern
            );
            const isManualActive = ant.activeBeam === b;
            // Ở chế độ Kho cứu sóng, mặc định tắt hoàn toàn beam (chỉ bật khi MCU kích hoạt)
            const initialOpacity = this.rescueMode
              ? isManualActive
                ? 0.34
                : 0
              : ant.activeBeam === -1
                ? 0.085
                : isManualActive
                  ? 0.36
                  : 0.025;
            const mat = new THREE.MeshBasicMaterial({
              color: isManualActive ? 0xfacc15 : BEAM_COLORS[b],
              transparent: true,
              opacity: initialOpacity,
              side: THREE.DoubleSide,
              depthWrite: false,
            });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.renderOrder = 5;
            mesh.visible = initialOpacity > 0.001;
            mesh.userData = { beamIdx: b, butlerPort: ARRAY_SPEC.butlerPorts[b] };
            g.add(mesh);
            beamMeshes.push(mesh);
          }
        }

        if (this.showBoresight && !this.rescueMode) {
          const fr = makeFrame(ant.azimuthDeg, ant.downtiltDeg);
          const len = ant.downtiltDeg > 2 ? (ant.z - 0.5) / Math.max(0.05, -fr.n.z) : 30;
          const endThree = new THREE.Vector3(fr.n.x * len, fr.n.z * len, fr.n.y * len);
          const lGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), endThree]);
          const lMat = new THREE.LineDashedMaterial({
            color: 0x22d3ee,
            dashSize: this.outdoor ? 2.5 : 0.85,
            gapSize: this.outdoor ? 1.5 : 0.45,
            transparent: true,
            opacity: 0.7,
          });
          boresightLine = new THREE.Line(lGeo, lMat);
          boresightLine.computeLineDistances();
          g.add(boresightLine);
        }

        if (this.showLabels) {
          const lbl = makeLabelSprite(ant.id, {
            bg: 'rgba(8, 51, 68, 0.9)',
            border: isSelected ? '#facc15' : '#22d3ee',
            color: '#cffafe',
            scale: this.outdoor ? 5.0 : 2.0,
          });
          lbl.position.set(0, 1.1 * scaleFactor, 0);
          g.add(lbl);
        }
      } else if (ant.type === 'macro') {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.75, ant.z, 10), bracketMat);
        tower.position.y = -ant.z / 2;
        g.add(tower);

        const head = new THREE.Mesh(
          new THREE.BoxGeometry(2.6, 3.8, 0.9),
          new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.4, metalness: 0.4 })
        );
        head.userData = { entityType: 'antenna', entityId: ant.id };
        g.add(head);

        if (this.showLabels) {
          const lbl = makeLabelSprite(`${ant.id} (Macro)`, {
            bg: 'rgba(67, 20, 7, 0.92)',
            border: isSelected ? '#facc15' : '#f97316',
            color: '#ffedd5',
            scale: 5.5,
          });
          lbl.position.set(0, 4.2, 0);
          g.add(lbl);
        }
      } else {
        const rodLen = Math.max(0.2, this.roofHeight - ant.z);
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, rodLen, 10), bracketMat);
        rod.position.set(0, rodLen / 2, 0);
        g.add(rod);

        const dome = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, 0.2, 24), domeMat);
        dome.userData = { entityType: 'antenna', entityId: ant.id };
        g.add(dome);

        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.48, 0.05, 10, 28),
          new THREE.MeshBasicMaterial({ color: isSelected ? 0xfacc15 : 0xf97316 })
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.y = -0.06;
        g.add(ring);

        if (this.showBeams && !this.rescueMode) {
          const cone = new THREE.Mesh(
            new THREE.ConeGeometry(8.5, ant.z - 0.5, 28, 1, true),
            new THREE.MeshBasicMaterial({
              color: 0xf97316,
              transparent: true,
              opacity: 0.07,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          cone.position.y = -(ant.z - 0.5) / 2;
          g.add(cone);
          beamMeshes.push(cone);
        }

        if (this.showLabels) {
          const lbl = makeLabelSprite(`${ant.id} (trần)`, {
            bg: 'rgba(67, 20, 7, 0.9)',
            border: isSelected ? '#facc15' : '#f97316',
            color: '#ffedd5',
            scale: 1.9,
          });
          lbl.position.set(0, 1.05, 0);
          g.add(lbl);
        }
      }

      this.root.add(g);
      this.handles.set(ant.id, { nodeId: ant.id, group: g, beamMeshes, boresightLine });
    }
  }

  public highlightActiveBeam(nodeId: string, activeBeamIdx: number): void {
    const h = this.handles.get(nodeId);
    if (!h || h.beamMeshes.length !== N_BEAMS) return;
    for (let b = 0; b < N_BEAMS; b++) {
      const m = h.beamMeshes[b];
      const mat = m.material as THREE.MeshBasicMaterial;
      if (b === activeBeamIdx) {
        m.visible = true;
        mat.color.setHex(0xfacc15);
        mat.opacity = 0.34;
      } else {
        m.visible = true;
        mat.color.setHex(BEAM_COLORS[b]);
        mat.opacity = 0.035;
      }
    }
  }

  /** Điều khiển nhiều beam đồng thời (dual-pol K=2) hoặc tắt toàn bộ beam (idle ở chế độ Kho cứu sóng) */
  public setNodeActiveBeams(nodeId: string, activeBeams: number[]): void {
    const h = this.handles.get(nodeId);
    if (!h || h.beamMeshes.length !== N_BEAMS) return;
    const activeSet = new Set(activeBeams);
    for (let b = 0; b < N_BEAMS; b++) {
      const m = h.beamMeshes[b];
      const mat = m.material as THREE.MeshBasicMaterial;
      if (activeSet.has(b)) {
        m.visible = true;
        mat.color.setHex(activeBeams.length > 1 && b === activeBeams[1] ? 0x22d3ee : 0xfacc15);
        mat.opacity = 0.36;
      } else {
        m.visible = false;
        mat.opacity = 0;
      }
    }
  }

  /** Xoay & làm nổi beam gần nhất theo góc độ thực tế từ Firebase /warehouse_kpi/beams */
  public applyLiveBeamAngle(nodeId: string, angleDeg: number): number {
    let bestIdx = 0;
    let bestDiff = 999;
    const refAngles = this.customPattern ? ARRAY_SPEC.tamPeakAnglesDeg : BUTLER_ANGLES_DEG;
    for (let b = 0; b < N_BEAMS; b++) {
      const d = Math.abs(refAngles[b] - angleDeg);
      if (d < bestDiff) {
        bestDiff = d;
        bestIdx = b;
      }
    }
    this.highlightActiveBeam(nodeId, bestIdx);
    return bestIdx;
  }
}
