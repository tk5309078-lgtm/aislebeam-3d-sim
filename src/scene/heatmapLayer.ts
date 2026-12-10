import * as THREE from 'three';
import { physToThree } from '../config';
import type { HeatmapMetric, PointInspectResult, SimResult } from '../types';

/** Thang màu RF kiểu HFSS / Turbo (xanh đậm → lục → vàng → cam → đỏ) */
function turboColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const r = Math.max(0, Math.min(1, 0.1357 + x * (4.6154 + x * (-42.6603 + x * (132.1311 + x * (-152.9424 + x * 59.2864))))));
  const g = Math.max(0, Math.min(1, 0.0914 + x * (2.2641 + x * (14.0268 + x * (-72.212 + x * (98.9539 + x * -43.0956))))));
  const b = Math.max(0, Math.min(1, 0.1067 + x * (12.6419 + x * (-60.582 + x * (110.3628 + x * (-89.9031 + x * 27.3482))))));
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

const CATEGORICAL_RGB: [number, number, number][] = [
  [34, 211, 238],
  [249, 115, 22],
  [52, 211, 153],
  [167, 139, 250],
  [250, 204, 21],
  [244, 114, 182],
  [96, 165, 250],
  [251, 146, 60],
];

export const METRIC_DEFAULTS: Record<HeatmapMetric, { min: number; max: number; unit: string; label: string }> = {
  sinr: { min: -5, max: 30, unit: 'dB', label: 'SINR (dB)' },
  rsrp: { min: -95, max: -45, unit: 'dBm', label: 'RSRP (dBm)' },
  throughput: { min: 0, max: 400, unit: 'Mbps', label: 'Thông lượng (Mbps)' },
  srv: { min: 0, max: 3, unit: '', label: 'Nút phục vụ' },
  beam: { min: 0, max: 7, unit: '', label: 'Beam Butler (0–7)' },
};

export class HeatmapLayer {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private texture: THREE.DataTexture | null = null;
  private rayGroup = new THREE.Group();
  private markerMesh: THREE.Mesh | null = null;

  constructor(scene: THREE.Scene) {
    this.group.name = 'HeatmapLayer';
    this.rayGroup.name = 'InspectRays';
    this.group.add(this.rayGroup);
    scene.add(this.group);
  }

  public setVisible(v: boolean): void {
    if (this.mesh) this.mesh.visible = v;
  }

  public render(
    result: SimResult,
    metric: HeatmapMetric,
    minVal: number,
    maxVal: number,
    ueHeightM: number,
    visible: boolean
  ): void {
    const { nx, ny, width, depth, inRack } = result;
    const data = new Uint8Array(nx * ny * 4);
    const span = Math.max(1e-6, maxVal - minVal);

    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const idx = iy * nx + ix;
        const p4 = idx * 4;
        if (inRack[idx]) {
          data[p4] = 15;
          data[p4 + 1] = 23;
          data[p4 + 2] = 42;
          data[p4 + 3] = 20;
          continue;
        }

        let rgb: [number, number, number];
        if (metric === 'srv') {
          const n = result.srvNode[idx];
          rgb = n >= 0 ? CATEGORICAL_RGB[n % CATEGORICAL_RGB.length] : [30, 41, 59];
        } else if (metric === 'beam') {
          const b = result.srvBeam[idx];
          rgb = b >= 0 ? CATEGORICAL_RGB[b % CATEGORICAL_RGB.length] : [30, 41, 59];
        } else {
          const arr =
            metric === 'sinr'
              ? result.sinr
              : metric === 'rsrp'
                ? result.rsrp
                : result.throughput;
          const t = (arr[idx] - minVal) / span;
          rgb = turboColor(t);
        }

        data[p4] = rgb[0];
        data[p4 + 1] = rgb[1];
        data[p4 + 2] = rgb[2];
        data[p4 + 3] = 205;
      }
    }

    if (this.texture) this.texture.dispose();
    this.texture = new THREE.DataTexture(data, nx, ny, THREE.RGBAFormat);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;

    if (!this.mesh) {
      const geo = new THREE.PlaneGeometry(width, depth);
      geo.rotateX(-Math.PI / 2);
      // PlaneGeometry sau rotateX(-PI/2) có V=0 ở -Z và V=1 ở +Z; flipY=false khớp iy=0..ny -> y=0..depth
      const mat = new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
      });
      this.mesh = new THREE.Mesh(geo, mat);
      this.mesh.position.set(width / 2, ueHeightM, depth / 2);
      this.mesh.renderOrder = 3;
      this.group.add(this.mesh);
    } else {
      const mat = this.mesh.material as THREE.MeshBasicMaterial;
      mat.map = this.texture;
      mat.needsUpdate = true;
      this.mesh.position.set(width / 2, ueHeightM, depth / 2);
    }
    this.mesh.visible = visible;
  }

  /** Vẽ các tia tới điểm người dùng vừa click */
  public showInspectRays(info: PointInspectResult | null): void {
    while (this.rayGroup.children.length) {
      const ch = this.rayGroup.children[0];
      this.rayGroup.remove(ch);
    }
    if (!info) return;

    const [mx, my, mz] = physToThree(info.x, info.y, info.z);
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0xfacc15 })
    );
    marker.position.set(mx, my, mz);
    this.rayGroup.add(marker);
    this.markerMesh = marker;

    for (let i = 0; i < info.rays.length; i++) {
      const ray = info.rays[i];
      const pts = ray.points.map(([x, y, z]) => {
        const [x3, y3, z3] = physToThree(x, y, z);
        return new THREE.Vector3(x3, y3, z3);
      });
      const color =
        i === 0 ? 0x22c55e : ray.nRackRef > 0 ? 0x38bdf8 : ray.nFloorRef > 0 ? 0xf59e0b : 0x94a3b8;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: i === 0 ? 0.95 : 0.65,
        })
      );
      this.rayGroup.add(line);
    }
    void this.markerMesh;
  }
}
